import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { LlmRuntime, createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { PersistedSessionDataService } from '@deepseek-ai/dsh-session-data-persisted'
import { createTestSession } from './session-fixture.mjs'
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import { openPreferences } from '../preferences.js'
import { apply, createService } from '../index.js'
import { TypertRegistry } from '@deepseek-ai/dsh-typert-registry'
import { TypertGatewayService } from '@deepseek-ai/dsh-api-gateway'
import { providerId, registerAdapters } from '../adapter.js'
import { agentEvents } from '@deepseek-ai/dsh-agent'
import { maskedMailbox, maskedAccountLabel } from '../account-label.js'

const raw = { slug: 'example', display_name: 'Example', context_window: 872000,
  max_output_tokens: 8000, supported_reasoning_levels: [{ effort: 'high' }], default_reasoning_level: 'high' }
const first = { id: 'sample-a', label: 'Personal', connected: true, models: [raw] }
const second = { id: 'sample-b', label: 'Work', connected: true, models: [raw] }

test('触发点开关经过宿主入口，对当前会话选用的其他模型来源也能从运行中引擎取得结果', async () => {
  const ctx = new Context()
  const session = createTestSession('local-pressure')
  const args = {sessionId:session.id, provider:'another-provider', modelId:'other-model'}
  let enabled = false, queries = 0
  const service = createService({list:()=>[],loginStatus:()=>({status:'idle'})},
    {showThreshold:()=>enabled, setShowThreshold:value=>{enabled=value}})
  ctx.provide('sessions', {get:id=>id === session.id ? session : null})
  ctx.provide('llm', {resolveModelInfo:async()=>{queries++;return {context:{contextWindow:600000},defaultMaxTokens:20000}}})
  new PersistedSessionDataService(ctx)
  new SessionProjectionRegistry(ctx)
  new BasicCompactionEngine(ctx, {thresholdRatio:.63,headroomTokens:17000,retainRatio:.11})
  try {
    session.append('request/header',{header:{config:{provider:args.provider, model:args.modelId}},reason:'initial'})
    service.connect(ctx)
    assert.deepEqual(await service.call('threshold',args), {status:'hidden'})
    assert.equal(queries,0)
    await service.call('setShowThreshold',{enabled:true})
    assert.equal((await service.call('snapshot',{})).showThreshold,true)
    assert.deepEqual(await service.call('threshold',args), {status:'ready',tokens:378000})
    await service.call('setShowThreshold',{enabled:false})
    assert.deepEqual(await service.call('threshold',args), {status:'hidden'})
    assert.equal(queries,1)
  } finally { service.dispose(); await ctx.fiber.dispose() }
})

test('邮箱仅显示前两位，历史掩码保留原先可见的前缀', () => {
  for (const [email, expected] of [
    ['a@work.test','a***'], ['ab@work.test','ab***'], ['abc+work＠公司.测试','ab***'],
    ['图像组@工作.测试','图像***'], ['a***c@work.test','a***'], ['***@work.test','***'],
  ]) {
    assert.equal(maskedMailbox(email),expected)
    assert.equal(maskedAccountLabel({label:email}),expected)
    assert.equal(maskedAccountLabel({label:expected}),expected)
  }
  assert.equal(maskedAccountLabel({label:'一组 <abc@work.test>/二组 <backup＠公司.测试>'}),'一组 <ab***>/二组 <ba***>')
  assert.equal(maskedAccountLabel({label:'出差用'}),'出差用')
})

test('原生会话模型选择器遮盖所有邮箱、区分同名来源，重命名或重排不改变模型与来源 ID', async () => {
  const emails = ['ab-personal-xy@example.test','ab-team-xy@example.test',
    'primary-mail@example.test','backup-post@example.test','hidden-address@example.test']
  const ids = ['abcdef01-1111-4111-8111-111111111111','abcdef02-2222-4222-8222-222222222222',
    'c0ffee03-3333-4333-8333-333333333333','f00baa04-4444-4444-8444-444444444444']
  const labels = [emails[0],emails[1],'协作 <'+emails[2]+'> / 备份 <'+emails[3]+'>','出差用']
  const native = {...raw,slug:'gpt-fixture',display_name:'GPT Fixture'}
  const records = ids.map((id,i)=>({id,email:i===3?emails[4]:emails[i],label:labels[i],connected:true,models:[native]}))
  const ctx = new Context(), llm = new LlmRuntime(ctx)
  const service = createService({list:()=>records,loginStatus:()=>({status:'idle'}),
    rename:async (id,label)=>{records.find(account=>account.id===id).label=label;service.sync()}},
    {get:()=>({enabled:true,window:null})})
  async function sourceNames() {
    const providers = await llm.listProviders()
    const expected = ids.map(providerId)
    assert.deepEqual(providers.map(provider=>provider.id).sort(),[...expected].sort())
    for (const id of expected) {
      const models = await llm.listModels(id)
      assert.deepEqual(models.map(model=>[model.id,model.name,model.provider]),[[native.slug,native.display_name,id]])
      const model = await llm.resolveModelInfo(id,native.slug)
      assert.equal(model.id,native.slug)
      for (const address of emails) {
        assert.ok(!JSON.stringify([providers,models,model]).includes(address),'公开的模型数据不应含完整邮箱')
      }
    }
    return ids.map(id=>providers.find(provider=>provider.id===providerId(id)).name)
  }
  try {
    service.connect(ctx)
    const names = await sourceNames()
    assert.ok(names[0].includes('ab***') && names[1].includes('ab***'))
    assert.ok(names.every(name=>!name.includes('example.test')))
    assert.equal(names[2],'ChatGPT · 协作 <pr***> / 备份 <ba***>')
    assert.equal(names[3],'ChatGPT · 出差用')
    records.reverse()
    service.sync()
    assert.deepEqual(await sourceNames(),names)
    await service.call('rename',{id:ids[0],label:'家庭账号'})
    const renamed = await sourceNames()
    assert.equal(renamed[0],'ChatGPT · 家庭账号')
    assert.equal(renamed[2],names[2])
    assert.equal(renamed[3],names[3])
    assert.notEqual(names[0],names[1])
  } finally {service.dispose();await ctx.fiber.dispose()}
})

test('设置和侧栏用所选账号刷新额度，数值零可与未报告区分', async () => {
  const received = []
  const quota = { status: 'available', refreshOutcome: 'updated',
    windows: [{ name: 'secondary', minutes: 10080, usedPercent: 100 }],
    credits: { balance: '0', unit: 'credits', hasCredits: false, unlimited: false } }
  const accounts = {
    list: () => [{ ...first, quota, plan: 'plus', email: 'one@example.test' }, second],
    loginStatus: () => ({ status: 'idle' }),
    async refreshQuota(id) { received.push(id); return quota }
  }
  const service = createService(accounts, { get: () => ({ enabled: true, window: null }) })
  assert.deepEqual(await service.call('refreshQuota', { id: first.id }), quota)
  await assert.rejects(service.call('refreshQuota', {}))
  assert.deepEqual(received, [first.id])
  const view = await service.call('snapshot', {})
  assert.equal(view.accounts[0].email, 'one@example.test')
  assert.equal(view.accounts[0].plan, 'plus')
  assert.equal(view.accounts[0].quota.credits.balance, '0')
  assert.equal(view.accounts[1].quota, undefined)
})

test('原生网关允许所有者读取账号、发起和取消登录，拒绝其他调用身份', async () => {
  const ctx = new Context()
  const directory = mkdtempSync(join(resolve(process.env.DSH_TEST_DATA || '.'), 'gateway-'))
  const records = new Map()
  ctx.provide('remoteAccess', { decide: () => ({ kind: 'allow' }) })
  ctx.provide('credentials', {
    readRecord: async key => records.get(key),
    async modifyRecord(key, change) {
      const updated = await change(records.get(key))
      if (updated) records.set(key, updated)
      return records.get(key)
    }
  })
  try {
    new LlmRuntime(ctx)
    new TypertRegistry(ctx)
    const gateway = new TypertGatewayService(ctx, {})
    let release
    const managed = {
      state: () => ({ status: 'idle' }),
      start: async () => ({ url: 'https://auth.openai.com/oauth/authorize?test=1',
        completed: new Promise((_ok, fail) => { release = fail }) }),
      async cancel() { release?.(new Error('模拟取消')) },
      async dispose() {}
    }
    await apply(ctx, { stateDir: directory }, { managed })
    const request = {
      namespace: 'chatgptAccounts', method: 'call', args: { op: 'snapshot', args: {} },
      peer: { principal: { kind: 'owner' }, signal: new AbortController().signal }
    }
    const result = await gateway.invoke(request)
    assert.deepEqual(result.accounts, [])
    assert.equal(result.login.pending, false)
    assert.equal(result.quotaSource, 'auto')
    const setSource = source => gateway.invoke({ ...request, args: { op: 'setQuotaSource', args: { source } } })
    const old = mkdtempSync(join(directory, 'older-'))
    writeFileSync(join(old, 'preferences.json'), JSON.stringify({ version: 1, quotaSource: 'subscriptions_cache', models: {}, fast: {} }))
    assert.equal(openPreferences(old).getQuotaSource(), 'codex_managed')
    for (const source of ['codex_managed', 'local_codex', 'auto']) {
      await setSource(source)
      assert.equal((await gateway.invoke(request)).quotaSource, source)
      assert.equal(openPreferences(directory).getQuotaSource(), source)
    }
    await assert.rejects(setSource('unknown'), /来源无效/)
    await assert.rejects(gateway.invoke({ ...request, args: { op: 'refreshQuota',
      args: { id: first.id, source: 'official' } } }), /来源已更改/)
    await assert.rejects(gateway.invoke({
      ...request, peer: { ...request.peer, principal: { kind: 'external', id: 'fixture' } }
    }), /仅宿主所有者/)
    await assert.rejects(ctx.get('chatgptAccountsController').call('snapshot', {}), /仅宿主所有者/)
    const call = op => gateway.invoke({ ...request, args: { op, args: {} } })
    const login = new URL((await call('beginLogin')).url)
    assert.equal(login.origin, 'https://auth.openai.com')
    assert.equal(login.pathname, '/oauth/authorize')
    assert.equal((await call('snapshot')).login.pending, true)
    await call('cancelLogin')
    assert.equal((await call('snapshot')).login.pending, false)
  } finally { await ctx.fiber.dispose() }
})

test('宿主 agent/request 与 prepareCall 使用同一个轮信号，两个并行会话和下轮各自计时', async () => {
  const ctx = new Context(), llm = new LlmRuntime(ctx)
  const account = {...first, models: [{...raw, supported_reasoning_levels: [{effort: 'persistent'}]}]}
  const tasks = []
  const accounts = {
    list: () => [account], replayScope: () => 'fixture',
    async withChatPeer(_id, _gen, _signal, _send, task) {
      tasks.push(task)
      throw new Error('fixture stop before model')
    },
  }
  const adapters = registerAdapters(ctx, {accounts, preferences: {get: () => ({enabled:true})}, isLocalDesktop: () => true})
  const config = {provider:providerId(account.id), model:raw.slug, reasoningEffort:'persistent'}
  const message = (text, kind='user') => createUserMessage({source:{kind}, content:[{type:'text', text}]})
  const base = [message('initial')], more = [...base, message('notification','cua-activity')]
  const a = new AbortController().signal, b = new AbortController().signal
  async function call(sessionId, signal, turn, messages, step = 1) {
    const dispatch = agentEvents(ctx, {session: {id:sessionId}})
    const proposal = await dispatch.waterfall('agent/request', {signal, turn, step}, async () => config)
    const prepared = await llm.prepareCall(proposal, signal)
    const output = await Array.fromAsync(prepared.stream(Object.freeze({...prepared.config, sessionId, signal, messages})))
    assert.equal(output.at(-1).reason.kind, 'error')
  }
  try {
    await call('left', a, 8, base)
    await call('right', b, 8, more)
    await call('left', a, 8, more, 2)
    await call('right', b, 8, [...more,message('more')], 2)
    await call('left', a, 9, more)
    await call('left', new AbortController().signal, 10, more)
    assert.equal(tasks.length, 6)
    assert.deepEqual(tasks.map(t=>t.at), [0,1,0,1,1,1])
    assert.deepEqual(tasks[0], tasks[2])
    assert.deepEqual(tasks[1], tasks[3])
    assert.notEqual(tasks[0].key, tasks[1].key)
    assert.notEqual(tasks[4].key, tasks[5].key)
  } finally { adapters.dispose(); await ctx.fiber.dispose() }
})

test('普通模型请求仅在可核实的本机桌面发送，设置和模型目录始终可打开', async () => {
  const ctx = new Context(), llm = new LlmRuntime(ctx)
  let connections = 0
  const accounts = {
    list: () => [first], loginStatus: () => ({ status: 'idle' }), replayScope: () => 'fixture',
    async withChatPeer() { connections++; throw new Error('模拟组件已收到聊天请求') }
  }
  const service = createService(accounts, { get: () => ({ enabled: true, window: null }) })
  const call = async () => {
    const chunks = await Array.fromAsync(llm.stream({ provider: providerId(first.id), model: raw.slug,
      messages: [{ role: 'user', content: [{ type: 'text', text: '你好' }] }] }))
    return chunks.at(-1).reason.failure
  }
  async function blocked() { assert.match((await call()).message, /仅供本机桌面/) }
  try {
    service.connect(ctx)
    assert.equal((await service.call('snapshot', {})).accounts[0].id, first.id)
    assert.equal((await llm.listModels(providerId(first.id))).length, 1)
    await blocked()
    const server = { host: '0.0.0.0' }, connection = { allowsRemoteAuthorities: false }
    ctx.provide('webServer', server)
    ctx.provide('connection', connection)
    await new Promise(next => setImmediate(next))
    await blocked()
    server.host = '127.0.0.1'
    connection.allowsRemoteAuthorities = true
    await blocked()
    assert.equal(connections, 0)
    connection.allowsRemoteAuthorities = false
    await call()
    assert.equal(connections, 1)
    server.host = '::'
    await blocked()
    assert.equal(connections, 1)
  } finally { service.dispose(); await ctx.fiber.dispose() }
})

test('DSH 0.4 同一会话按用户窗口触发并提交压缩记录', async () => {
  const directory = mkdtempSync(join(resolve(process.env.DSH_TEST_DATA || '.'), 'context-'))
  const preferences = openPreferences(directory)
  const accounts = { list: () => [first, second], loginStatus: () => ({ status: 'idle', message: '' }) }
  const service = createService(accounts, preferences)
  const ctx = new Context()
  const llm = new LlmRuntime(ctx)
  const provider = providerId(first.id)
  const session = createTestSession('context-check')
  const header = { config: { provider, model: raw.slug, maxTokens: 8000 } }
  const signal = new AbortController().signal

  // 固定节点价格，摘要请求也使用模拟结果。计算触发点、选择历史和写入摘要均由 DSH 完成。
  const meter = {
    measure(target) {
      const nodes = target.surface.nodes.map(seq => {
        const msg = target.eventAt(seq)
        const tokens = msg.data.source?.kind === 'fixture' ? 25000 : 40
        return { seq, tokens, heuristicTokens: tokens }
      })
      return { nodes, totalTokens: 15000 + nodes.reduce((sum, item) => sum + item.tokens, 0) }
    },
    estimateMessage: () => 40
  }
  ctx.provide('tokenMeter', meter)
  new PersistedSessionDataService(ctx)
  new SessionProjectionRegistry(ctx)
  class TestEngine extends BasicCompactionEngine {
    async summarize() { return { provider, model: raw.slug, summary: [{ type: 'text', text: '历史摘要' }] } }
  }

  try {
    service.connect(ctx)
    await service.call('model', { modelId: raw.slug, enabled: true, window: 128000 })
    assert.equal((await llm.resolveModelInfo(provider, raw.slug)).context.contextWindow, 128000)
    assert.equal((await llm.listModels(providerId(second.id)))[0].id, raw.slug)
    assert.equal((await llm.listProviders()).find(p => p.id === providerId(second.id)).name, 'ChatGPT · Work')

    session.append('turn/start', { turn: 1 })
    session.append('request/header', { header, reason: 'initial' })
    for (let i = 0; i < 8; i++) {
      const input = createUserMessage({ source: { kind: 'fixture' }, content: [{ type: 'text', text: '记录 ' + i }] })
      session.append('user/message', input, { surfaceOp: 'append' })
    }
    // DSH 0.4 只压缩已有 assistant 回复的历史；补一条已答复的消息，保持下面的断言不变。
    session.append('assistant/message', {
      turn: 1,
      step: 1,
      message: createAssistantMessage({
        source: { provider, model: raw.slug },
        content: [{ type: 'text', text: '已记录全部历史' }],
      }),
      stream: [],
    }, { surfaceOp: 'append' })
    const engine = new TestEngine(ctx, {auto:false})
    const agent = { session, options: header.config }
    for (const window of [256000, 512000]) {
      await service.call('model', { modelId: raw.slug, window })
      assert.equal((await llm.resolveModelInfo(provider, raw.slug)).context.contextWindow, window)
    }
    await service.call('model', { modelId: raw.slug, window: 1000000 })
    assert.equal((await llm.resolveModelInfo(provider, raw.slug)).context.contextWindow, 1000000)
    assert.equal((await llm.resolveModelInfo(providerId(second.id), raw.slug)).context.contextWindow, 1000000)
    const view = await service.call('snapshot', { sessionId: session.id })
    assert.equal(view.accounts[0].models[0].effectiveWindow, 1000000)
    assert.equal(openPreferences(directory).get(raw.slug).window, 1000000)
    const before = session.surface.nodes.slice()
    assert.equal(await engine.compactIfNeeded(agent, 'pressure', signal), null)
    assert.deepEqual(session.surface.nodes, before)
    const restored = createTestSession(session.id, session.snapshotEvents(), session.header)
    assert.equal(restored.requestHeader().config.provider, provider)
    assert.equal(await engine.compactIfNeeded({ ...agent, session: restored }, 'pressure', signal), null)

    await service.call('model', { modelId: raw.slug, window: 128000 })
    const result = await engine.compactIfNeeded(agent, 'pressure', signal)
    assert.ok(result)
    assert.ok(session.snapshotEvents().some(e => e.type === 'compaction/summary'))
    assert.ok(session.surface.nodes.length < before.length)
    await service.call('model', { modelId: raw.slug, window: null, enabled: false })
    assert.deepEqual(await llm.listModels(provider), [])
    assert.equal((await llm.resolveModelInfo(provider, raw.slug)).context.contextWindow, 872000)
  } finally {
    service.dispose()
    await ctx.fiber.dispose()
  }
})
