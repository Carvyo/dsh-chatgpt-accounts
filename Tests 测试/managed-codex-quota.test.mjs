import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import test from 'node:test'
import manifest from '../package.json' with { type: 'json' }
import { createManagedQuota } from '../managed-codex-quota.js'
import { openAccounts } from '../accounts.js'
import { createService } from '../index.js'

// 固定模拟进程仅通过 stdio 接收公开 RPC，模拟的独立目录也不含账号令牌。
function fakeCodex() {
  const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict')
  const [scenarioFile, logFile, ...args] = process.argv.slice(1)
  assert.equal(process.env.HOME, process.env.CODEX_HOME)
  assert.ok(!Object.keys(process.env).some(key => /api_key|base_url|node_options|access_token|ssl_cert|ca_bundle|CODEX_.*proxy/i.test(key)))
  assert.ok(Object.keys(process.env).filter(key => /proxy/i.test(key)).every(key => /^(HTTP|HTTPS|ALL|NO)_PROXY$/i.test(key)))
  if (args.includes('exec')) {
    const ownHome = process.env.CODEX_HOME
    const user = JSON.parse(fs.readFileSync(path.join(ownHome, 'mock-identity'), 'utf8'))
    const scenario = JSON.parse(fs.readFileSync(scenarioFile, 'utf8'))
    assert.notEqual(process.cwd(), ownHome)
    assert.ok(args.includes('forced_login_method="chatgpt"'))
    assert.ok(args.includes('forced_chatgpt_workspace_id=' + JSON.stringify(user.workspace)))
    assert.ok(args.includes('cli_auth_credentials_store="file"') && args.includes('--ignore-user-config'))
    assert.ok(args.includes('read-only') && args.includes('--ephemeral'))
    assert.ok(fs.readFileSync(0, 'utf8').includes('画一棵树'))
    const ref = args.indexOf('--image')
    if (ref >= 0) assert.equal(fs.readFileSync(args[ref + 1]).toString('base64'), scenario.png)
    fs.appendFileSync(logFile, JSON.stringify(['image/exec', ownHome, user.workspace]) + '\n')
    if (scenario.stopImage) { setInterval(() => {}, 1000); return }
    const thread = require('node:crypto').randomUUID()
    const dir = path.join(ownHome, 'generated_images', thread)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'generated.png'), Buffer.from(scenario.png, 'base64'))
    if (scenario.changeImageLogin) fs.writeFileSync(path.join(ownHome, 'mock-identity'), JSON.stringify({ ...user, workspace: 'changed' }))
    process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: thread }) + '\n' + JSON.stringify({ type: 'turn.completed' }) + '\n')
    return
  }
  const cache = path.join(process.env.CODEX_HOME, 'models_cache.json')
  if (args.includes('debug')) {
    assert.deepEqual(args.slice(-2), ['debug', 'models'])
    const scenario = JSON.parse(fs.readFileSync(scenarioFile, 'utf8'))
    if (scenario.catalogFailed) { process.stderr.write('private fixture diagnostic'); process.exitCode = 1; return }
    // 模拟仍在有效期内的磁盘缓存和离线时只向 stdout 输出内置模型的行为。
    if (scenario.bundledOnly) {
      fs.appendFileSync(logFile, JSON.stringify(['debug/bundled', process.cwd()]) + '\n')
      return process.stdout.write(JSON.stringify({ models: [{ slug: 'fixture', context_window: 128000 }] }))
    }
    if (fs.existsSync(cache)) return process.stdout.write(fs.readFileSync(cache))
    const catalog = { models: [{ slug: 'fixture', context_window: 128000, max_context_window: 1000000, base_instructions: 'private fixture' },
      { slug: 'absent', context_window: 200000 }, { slug: 'internal', visibility: 'hide' }] }
    if (scenario.astra) catalog.models.push({ slug: 'gpt-6.3-astra', visibility: 'list', context_window: scenario.astraWindow ?? 256000,
      supported_reasoning_levels: [{ effort: 'persistent' }],
      model_messages: { persistent_turn_budget: { instructions: 'Fixture budget', deadline_template: 'Until {{ deadline }}',
        budget_seconds: 86400, refresh_interval_seconds: 43200 } },
      shell_type: 'shell', supports_search_tool: true, experimental_supported_tools: ['example'] })
    if (scenario.clientVersion) catalog.client_version = scenario.clientVersion
    if (scenario.olderClient) catalog.client_version = '0.173.0'
    if (!scenario.offline) fs.writeFileSync(cache, JSON.stringify(catalog))
    process.stdout.write(JSON.stringify(catalog))
    return
  }
  const chat = args.includes('features.shell_tool=false')
  // app-server 启动时就确定目录，不能在收到 model/list 时重读。
  const arg = args.find(value => value.startsWith('model_catalog_json='))
  const catalogPath = arg && JSON.parse(arg.slice('model_catalog_json='.length))
  const models = catalogPath && JSON.parse(fs.readFileSync(catalogPath, 'utf8')).models
  if (chat && JSON.parse(fs.readFileSync(scenarioFile, 'utf8')).exitBeforeInitialize) {
    process.stderr.write('failed to parse model_catalog_json path private fixture diagnostic')
    process.exitCode = 1
    return
  }
  assert.equal(process.env.CODEX_HOME === process.cwd(), !chat)
  assert.deepEqual(args.slice(0, 9), ['app-server', '--listen', 'stdio://', '-c', 'cli_auth_credentials_store="file"',
    '-c', 'chatgpt_base_url="https://chatgpt.com/backend-api/"', '-c', 'model_provider="openai"'])
  const send = message => process.stdout.write(JSON.stringify(message) + '\n')
  const db = path.join(process.env.CODEX_HOME, 'mock-identity')
  let pending
  require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
    const { id, method, params, result: returned } = JSON.parse(line)
    if (!method && id === 'tool-1') {
      return send({id:pending,result:{answer:returned}})
    }
    const scenario = JSON.parse(fs.readFileSync(scenarioFile, 'utf8'))
    fs.appendFileSync(logFile, JSON.stringify([method, process.cwd()]) + '\n')
    const result = value => send({ id, result: value })
    if (scenario.denyRpc === method) return send({ id, error: scenario.responseError })
    if (method === 'initialize') return result({})
    if (method === 'initialized') return
    if (method === 'account/login/start') {
      assert.equal(params.type, 'chatgpt')
      fs.writeFileSync(db, JSON.stringify({ email: scenario.email, workspace: scenario.workspace }))
      const url = new URL(scenario.origin || 'https://auth.openai.com/oauth/authorize')
      url.search = new URLSearchParams({ redirect_uri: scenario.callback || 'http://127.0.0.1:1455/auth/callback',
        state: 'test-state', code_challenge: 'test-challenge', code_challenge_method: 'S256' })
      if (scenario.early) send({ method: 'account/login/completed', params: { loginId: 'attempt-1', success: true } })
      result({ type: 'chatgpt', loginId: 'attempt-1', authUrl: url.href })
      if (!scenario.early && !scenario.wait) setTimeout(() => send({ method: 'account/login/completed',
        params: { loginId: 'attempt-1', success: true } }), 8)
      return
    }
    if (method === 'account/logout') return result({})
    const user = JSON.parse(fs.readFileSync(db, 'utf8'))
    if (method === 'account/read') {
      if (scenario.broken) return send({ id, error: { message: 'private fixture diagnostic' } })
      return result({ userId: 'fixture-user', account: scenario.expired ? null : { type: 'chatgpt', email: user.email, planType: 'pro' } })
    }
    if (method === 'accountSession/list') {
      assert.equal(params.refreshWorkspaceMetadata, false)
      return result({ activeSessionId: 'active', sessions: [{ sessionId: 'active', isActive: true, userId: 'fixture-user',
        email: user.email, selectedWorkspaceAccountId: user.workspace }] })
    }
    if (method === 'model/list') {
      assert.equal(params.includeHidden, false)
      assert.ok(models && !chat)
      if (scenario.empty) return result({nextCursor:null, data:[]})
      if (params.cursor) {
        assert.equal(params.cursor, 'next')
        const data = [{model:'hidden',hidden:true},{model:'internal'},{model:'fixture'},{model:'next-model'}]
        if (models.some(m => m.slug === 'gpt-6.3-astra')) data.push({id:'astra-choice', model:'gpt-6.3-astra',
          displayName:'GPT-6.3 Astra', maxContextWindow:1000000, supportedReasoningEfforts:[{reasoningEffort:'high'}]})
        return result({nextCursor:scenario.repeatCursor ? 'next' : null, data})
      }
      return result({nextCursor:'next',data:[{id:'choice',model:'fixture',displayName:'Fixture',
        defaultReasoningEffort:'high',supportedReasoningEfforts:[{reasoningEffort:'high',description:'test'}],
        serviceTiers:[{id:'fast'}],inputModalities:['text','image']}]})
    }
    if (method === 'thread/start') {
      if (params.model) {
        assert.ok(chat && catalogPath !== cache)
        const selected = models.find(m => m.slug === params.model)
        assert.equal(selected.tool_mode, 'direct')
        assert.equal(selected.shell_type, 'disabled')
        assert.equal(selected.supports_search_tool, false)
        assert.deepEqual(selected.experimental_supported_tools, [])
        if (scenario.probeCatalog) return result({ model: selected.slug, window: selected.context_window,
          budget: selected.model_messages?.persistent_turn_budget?.budget_seconds })
        return result({ model: selected.slug })
      }
      pending = id
      if (scenario.switched) { send({ method: 'account/updated', params: {} }); return }
      send({method:'item/agentMessage/delta',params:{delta:'示例'}})
      send({id:'tool-1',method:'item/tool/call',params:{name:'tool'}})
      return
    }
    assert.equal(method, 'account/rateLimits/read')
    const limit = { limitId: 'codex', planType: 'pro', secondary: { usedPercent: 23, windowDurationMins: 10080, resetsAt: 1999999999 } }
    if (scenario.switched) send({ method: 'account/updated', params: {} })
    return result({ accountId: scenario.wrongQuota ? 'foreign-workspace' : user.workspace, rateLimitsByLimitId: { codex: limit } })
  })
}

const expected = { email: 'a@test.example', accountId: 'workspace-a', ambiguousEmail: true }
function fixture(t, extra = {}) {
  const directory = mkdtempSync(join(resolve(process.env.DSH_TEST_DATA || '.'), 'managed-quota-'))
  const file = join(directory, 'scenario.json'), log = join(directory, 'rpc.log')
  function scenario(patch = {}) { writeFileSync(file, JSON.stringify({ email: expected.email, workspace: expected.accountId, clientVersion: manifest.dependencies['@openai/codex'], ...patch })) }
  scenario()
  const options = { executable: process.env.DSH_TEST_CHILD_NODE || process.execPath,
    prefixArgs: ['-e', '(' + fakeCodex.toString() + ')()', '--', file, log], ...extra }
  const service = createManagedQuota(directory, options)
  t.after(() => service.dispose())
  const rpc = () => readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  return { directory, service, scenario, rpc, options }
}
async function settle(service, id) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const state = service.state(id)
    if (state.status !== 'pending') return state
    await new Promise(done => setTimeout(done, 10))
  }
  assert.fail('模拟订阅授权没有结束')
}

test('失效授权重连前保留旧目录；取消和错工作区不覆盖原绑定，同一身份成功后再替换', async t => {
  const {directory, service, scenario} = fixture(t)
  await (await service.start('a', expected)).completed
  const files = root => readdirSync(root, {withFileTypes:true})
  const root = join(directory,'managed-quota')
  const binding = () => files(root).find(item=>item.isDirectory())?.name
  const first = binding()
  scenario({wait:true})
  const pending = await service.start('a',expected,undefined,true)
  assert.equal(service.state('a').status,'linked')
  await assert.rejects(service.start('a',expected,undefined,true))
  await service.cancel('a')
  await assert.rejects(pending.completed)
  assert.equal(binding(),first)
  scenario({workspace:'another-workspace'})
  const wrong = await service.start('a',expected,undefined,true)
  await assert.rejects(wrong.completed)
  assert.equal(binding(),first)
  scenario()
  assert.equal((await service.read('a',expected)).status,'ok')
  const rollback = await service.start('a',expected,undefined,true,async (_identity,activate) => {
    activate()
    throw new Error('模拟账号登记提交失败')
  })
  await assert.rejects(rollback.completed,/模拟账号登记提交失败/)
  assert.equal(binding(),first)
  await (await service.start('a',expected,undefined,true)).completed
  for (let attempt=0; attempt<100 && files(root).filter(item=>item.isDirectory()).length>1; attempt++)
    await new Promise(done=>setTimeout(done,10))
  assert.equal(files(root).filter(item=>item.isDirectory()).length,1)
  assert.notEqual(binding(),first)
  assert.equal((await service.read('a',expected)).status,'ok')
})

test('在原账号登记事务内完成生图失效重登，额度查询先将其转为未登录也能恢复', async t => {
  const {directory,service:managed,scenario,rpc} = fixture(t)
  let stored, tail = Promise.resolve()
  const credentials = {readRecord:async()=>structuredClone(stored), modifyRecord(_key,change) {
    const task = tail.then(async() => {
      stored = await change(structuredClone(stored)) ?? stored
      return structuredClone(stored)
    })
    tail = task.catch(()=>{})
    return task
  }}
  const accounts = await openAccounts(directory,undefined,credentials,managed,()=> 'codex_managed')
  t.after(()=>accounts.dispose())
  const owner = createService(accounts,{})
  async function ready() {
    for (let n=0;n<300;n++) {
      if (accounts.loginStatus().status === 'complete' && accounts.list()[0]?.models.length) return
      await new Promise(done=>setTimeout(done,10))
    }
    assert.fail('登录后的模型目录没有恢复')
  }
  await accounts.beginLogin()
  await ready()
  const [{id,quotaGeneration}] = accounts.list()
  scenario({expired:true})
  const err = await accounts.generateImage('chatgpt-' + id,quotaGeneration,
    {prompt:'画一棵树',workRoot:join(directory,'jobs')}).then(()=>null,e=>e)
  assert.equal(err.reason,'not_logged_in')
  const key = owner.recovery.record('image','current',id,quotaGeneration,{turn:1,step:1,callId:'draw',rootCallId:'draw'})
  await accounts.refreshQuota(id)
  assert.equal(accounts.list()[0].connected,false)
  assert.equal((await owner.call('recoveryRead',{sessionId:'current'})).items[0].key,key)
  scenario()
  assert.equal((await owner.call('beginRecovery',{sessionId:'current',key})).accountId,id)
  await ready()
  assert.equal(accounts.list()[0].id,id)
  assert.notEqual(accounts.list()[0].quotaGeneration,quotaGeneration)
  assert.equal((await owner.call('recoveryRead',{sessionId:'current'})).items.length,0)
  assert.equal(rpc().filter(row=>row[0]==='image/exec').length,0)
})

test('内置额度按账号隔离登录，重启可读，未连接的账号不启动程序', async t => {
  const { directory, options, service, scenario, rpc } = fixture(t)
  assert.deepEqual(service.state('a'), { status: 'idle' })
  assert.deepEqual(await service.read('a', expected), { status: 'not_logged_in' })
  assert.ok(!readdirSync(directory).includes('managed-quota'))
  scenario({ early: true })
  const { url } = await service.start('a', expected)
  assert.equal(new URL(url).origin, 'https://auth.openai.com')
  assert.equal((await settle(service, 'a')).status, 'linked')
  const expectedB = { ...expected, accountId: 'workspace-b' }
  scenario({ workspace: 'workspace-b' })
  await service.start('b', expectedB)
  assert.equal((await settle(service, 'b')).status, 'linked')
  assert.equal(new Set(rpc().filter(row => row[0] === 'account/login/start').map(row => row[1])).size, 2)
  const reopened = createManagedQuota(directory, options)
  t.after(() => reopened.dispose())
  assert.equal(reopened.state('a').status, 'linked')
  const usage = await reopened.read('a', expected)
  assert.equal(usage.status, 'ok')
  assert.equal(usage.observation.plan, 'pro')
  assert.equal(usage.observation.windows[0].usedPercent, 23)
  assert.deepEqual(await reopened.read('b', expected), { status: 'mismatch' })
  await reopened.disconnect('a')
  assert.equal(reopened.state('a').status, 'idle')
  assert.equal(reopened.state('b').status, 'linked')
  assert.ok(rpc().some(row => row[0] === 'account/logout'))
})

test('内置额度拒绝错误账号、跳转域名和回调，取消和超时不保留授权', async t => {
  const { service, scenario, directory } = fixture(t, { loginTimeout: 800 })
  scenario({ email: 'different@example.test' })
  await service.start('a', expected)
  assert.deepEqual(await settle(service, 'a'), { status: 'error', reason: 'mismatch' })
  for (const invalid of [{ origin: 'https://example.test/oauth/authorize' }, { callback: 'https://example.test/auth/callback' }]) {
    scenario(invalid)
    await assert.rejects(service.start('a', expected), /连接未完成/u)
    await settle(service, 'a')
  }
  scenario({ wait: true })
  await service.start('a', expected)
  await service.cancel('a')
  assert.deepEqual(service.state('a'), { status: 'idle' })
  await service.start('a', expected)
  assert.deepEqual(await settle(service, 'a'), { status: 'error', reason: 'error' })
  assert.deepEqual(readdirSync(join(directory, 'managed-quota')), [])
})

test('内置额度读取中变号、不同归属与连接失效分别处理', async t => {
  const { service, scenario } = fixture(t)
  await service.start('a', expected)
  await settle(service, 'a')
  scenario({ switched: true })
  assert.deepEqual(await service.read('a', expected), { status: 'unverified' })
  scenario({ wrongQuota: true })
  assert.deepEqual(await service.read('a', expected), { status: 'mismatch' })
  scenario({ broken: true })
  assert.deepEqual(await service.read('a', expected), { status: 'error' })
  assert.equal(service.state('a').status, 'linked')
  scenario({ expired: true })
  assert.deepEqual(await service.read('a', expected), { status: 'not_logged_in' })
  assert.equal(service.state('a').status, 'idle')
})

test('内置组件复用各自的额度账号生成与编辑，前后身份不符不会交付图片', async t => {
  const { service, scenario, rpc, directory } = fixture(t)
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX1kAAAAASUVORK5CYII='
  const b = { ...expected, accountId: 'workspace-b' }
  const input = { prompt: '画一棵树', workRoot: join(directory, 'jobs') }
  await assert.rejects(service.generateImage('a', expected, input), /使用 ChatGPT 登录/u)
  await service.start('a', expected)
  await settle(service, 'a')
  scenario({ workspace: b.accountId })
  await service.start('b', b)
  await settle(service, 'b')
  await assert.rejects(service.generateImage('a', b, input), /账号和工作区/u)
  assert.ok(!rpc().some(row => row[0] === 'image/exec'))
  scenario({ png })
  const image = await service.generateImage('a', expected, input)
  assert.equal(image.mediaType, 'image/png')
  assert.equal(image.bytes.toString('base64'), png)
  const edit = await service.generateImage('b', b, { ...input, references: [image] })
  assert.deepEqual(edit.bytes, image.bytes)
  const renders = rpc().filter(row => row[0] === 'image/exec')
  assert.deepEqual(renders.map(row => row[2]), ['workspace-a', 'workspace-b'])
  assert.notEqual(renders[0][1], renders[1][1])
  scenario({ png, changeImageLogin: true })
  await assert.rejects(service.generateImage('b', b, input), /账号和工作区/u)
  assert.deepEqual(readdirSync(input.workRoot), [])
})

test('解除额度连接立即取消当前账号生图并清理参考图', async t => {
  const { service, scenario, rpc, directory } = fixture(t)
  await service.start('a', expected)
  await settle(service, 'a')
  scenario({ stopImage: true })
  const workRoot = join(directory, 'jobs')
  const stopped = assert.rejects(service.generateImage('a', expected, { prompt: '画一棵树', workRoot }), /取消/u)
  for (let i = 0; i < 200 && !rpc().some(row => row[0] === 'image/exec'); i++) {
    await new Promise(done => setTimeout(done, 15))
  }
  assert.ok(rpc().some(row => row[0] === 'image/exec'))
  await service.disconnect('a')
  await stopped
  assert.equal(service.state('a').status, 'idle')
  assert.deepEqual(readdirSync(workRoot), [])
})

test('首次登录只确认一次，完成时可读取真实身份、分页模型和各模型对应窗口', async t => {
  const { service, scenario } = fixture(t)
  const { completed } = await service.start('new', null)
  const owner = await completed
  assert.equal(service.state('new').status, 'linked')
  assert.deepEqual(owner, { userId: 'fixture-user', email: expected.email, accountId: expected.accountId, plan: 'pro' })
  assert.deepEqual(await service.identify('new'), owner)
  const models = await service.catalog('new', owner)
  assert.deepEqual(models.map(m => m.slug), ['fixture','next-model'])
  assert.equal(models[0].max_context_window, 1000000)
  assert.equal(models[0].context_window, 128000)
  assert.equal(models[0].supported_reasoning_levels[0].effort, 'high')
  assert.equal(models[0].service_tiers[0].id, 'fast')
  assert.deepEqual(models[0].input_modalities, ['text','image'])
  assert.equal(models[1].context_window, undefined)
  assert.ok(!JSON.stringify(models).includes('private fixture'))
  scenario({ repeatCursor: true })
  await assert.rejects(service.catalog('new', owner), /分页无效/u)
  await assert.rejects(service.identify('new', { ...owner, userId: 'another-user' }), { reason: 'mismatch' })
  scenario({ workspace: '' })
  await assert.rejects((await service.start('other', null)).completed, { reason: 'unverified' })
  assert.equal(service.state('other').status, 'error')
})

test('连续同步绕过未过期的目录，分页取得 Astra；同步失败保留磁盘和聊天目录', async t => {
  const { service, scenario, rpc } = fixture(t)
  const owner = await (await service.start('a', expected)).completed
  const sync = () => service.catalog('a', owner)
  const slug = 'gpt-6.3-astra'
  const chat = () => service.withAccountPeer('a', owner, undefined, peer => peer.request('thread/start', {model:slug}))
  const home = rpc().find(([method]) => method === 'account/login/start')[1]
  const cache = () => readFileSync(join(home, 'models_cache.json'), 'utf8')
  assert.deepEqual((await sync()).map(m => m.slug), ['fixture','next-model'])
  assert.ok(!cache().includes(slug))
  scenario({astra:true})
  const models = await sync()
  assert.deepEqual(models.map(m => m.slug), ['fixture','next-model',slug])
  assert.equal(models[2].context_window, 256000)
  assert.equal(models[2].max_context_window, 1000000)
  assert.equal(models[2].supported_reasoning_levels[0].effort, 'high')
  const accepted = cache()
  assert.equal(JSON.parse(accepted).models.find(m => m.slug === slug).shell_type, 'shell')
  assert.deepEqual(await chat(), {model:slug})
  for (const [patch, error] of [[{catalogFailed:true}, /获取最新模型/u], [{offline:true}, /获取最新模型/u],
    [{olderClient:true}, /获取最新模型/u], [{repeatCursor:true}, /分页无效/u], [{empty:true}, /未返回可选/u]]) {
    scenario(patch)
    await assert.rejects(sync(), error)
    assert.equal(cache(), accepted)
    assert.ok(!readdirSync(home).some(name => name.endsWith('.bak')))
    assert.deepEqual(await chat(), {model:slug})
  }
})

// 模型选择器只展示部分字段，另从模拟的 thread/start 核对聊天进程拿到的完整模型。
async function astraCatalogFixture(t) {
  const { directory, service, scenario, options, rpc } = fixture(t)
  const owner = await (await service.start('a', expected)).completed
  const slug = 'gpt-6.3-astra'
  const home = rpc().find(([method]) => method === 'account/login/start')[1]
  const file = join(home, 'models_cache.json')
  const sync = async (astra = true, astraWindow = 256000) => {
    scenario({ astra, astraWindow })
    const rows = await service.catalog('a', owner)
    const selected = rows.find(row => row.slug === slug)
    if (astra) assert.equal(selected?.context_window, astraWindow)
    else assert.equal(selected, undefined)
    scenario({ bundledOnly: true, probeCatalog: true })
  }
  const chat = (manager = service) => manager.withAccountPeer('a', owner, undefined,
    peer => peer.request('thread/start', { model: slug }), undefined, slug)
  const reopen = async () => {
    await service.dispose()
    const manager = createManagedQuota(directory, options)
    t.after(() => manager.dispose())
    return manager
  }
  await sync()
  return { file, sync, chat, reopen, rpc, slug }
}

test('已同步的 Astra 在 15 分钟后仍用完整目录，下一次手动同步可以更新窗口', async t => {
  const { chat, rpc, slug, sync } = await astraCatalogFixture(t)
  const initial = { model: slug, window: 256000, budget: 86400 }
  assert.deepEqual(await chat(), initial)
  const later = Date.now() + 16 * 60 * 1000
  t.mock.method(Date, 'now', () => later)
  assert.deepEqual(await chat(), initial)
  assert.ok(!rpc().some(([method]) => method === 'debug/bundled'), '聊天不应隐式刷新已确认的目录')
  await sync(true, 512000)
  assert.deepEqual(await chat(), { ...initial, window: 512000 })
})

test('冷启动优先使用本登录同版本的磁盘目录，保留 Astra 的窗口和持续预算', async t => {
  const { file, reopen, chat, rpc, slug } = await astraCatalogFixture(t)
  const saved = readFileSync(file, 'utf8')
  assert.equal(JSON.parse(saved).client_version, manifest.dependencies['@openai/codex'])
  const manager = await reopen()
  assert.deepEqual(await chat(manager), { model: slug, window: 256000, budget: 86400 })
  assert.ok(!rpc().some(([method]) => method === 'debug/bundled'), '有效磁盘目录无需再次启动 debug models')
  assert.equal(readFileSync(file, 'utf8'), saved)
})

test('手动同步移除 Astra 后，聊天在发送前拒绝该模型，不沿用旧目录', async t => {
  const { chat, rpc, slug, sync, file } = await astraCatalogFixture(t)
  await sync(false)
  assert.ok(!JSON.parse(readFileSync(file, 'utf8')).models.some(row => row.slug === slug))
  await assert.rejects(chat(), { stage: 'models/load', issue: 'missing_model' })
  assert.ok(!rpc().some(([method]) => method === 'thread/start'))
})

test('冷启动不使用旧版磁盘里的 Astra，CLI 仅返回内置列表时禁止替换模型发送', async t => {
  const { file, chat, reopen, rpc } = await astraCatalogFixture(t)
  const stale = JSON.parse(readFileSync(file, 'utf8'))
  stale.client_version = '0.173.0'
  writeFileSync(file, JSON.stringify(stale))
  const manager = await reopen()
  await assert.rejects(chat(manager), { stage: 'models/load', issue: 'catalog' })
  assert.ok(rpc().some(([method]) => method === 'debug/bundled'))
  assert.ok(!rpc().some(([method]) => method === 'thread/start'))
})

test('冷启动无法确认目录版本或模型已隐藏时不发送历史', async t => {
  const { file, chat, reopen, rpc, slug } = await astraCatalogFixture(t)
  const data = JSON.parse(readFileSync(file, 'utf8'))
  const manager = await reopen()
  writeFileSync(file, JSON.stringify({ models: data.models }))
  await assert.rejects(chat(manager), { stage: 'models/load', issue: 'catalog' })
  data.models.find(row => row.slug === slug).visibility = 'hide'
  writeFileSync(file, JSON.stringify(data))
  await assert.rejects(chat(manager), { stage: 'models/load', issue: 'missing_model' })
  assert.ok(!rpc().some(([method]) => method === 'thread/start'))
})

test('冷启动时聊天与手动同步并发，聊天等到同一账号的新目录完成校验', async t => {
  const {service, scenario} = fixture(t)
  const owner = await (await service.start('a', expected)).completed
  const slug = 'gpt-6.3-astra'
  scenario({astra:true})
  const [models, chat] = await Promise.all([
    service.catalog('a', owner),
    service.withAccountPeer('a', owner, undefined, peer => peer.request('thread/start', {model:slug})),
  ])
  assert.ok(models.some(model => model.slug === slug))
  assert.deepEqual(chat, {model:slug})
})

test('同账号的独立对话目录支持双向工具请求、增量消息和账号变更中止', async t => {
  const { service, scenario } = fixture(t)
  const owner = await (await service.start('test', null)).completed
  const notes = []
  const go = () => service.withAccountPeer('test', owner, undefined, async (peer, signal) => {
    assert.ok(!signal.aborted)
    peer.onNotification((method, params) => notes.push([method,params]))
    peer.onRequest((method, params) => {
      assert.equal(method,'item/tool/call')
      return { success: params.name === 'tool' }
    })
    return peer.request('thread/start', {})
  })
  assert.deepEqual(await go(), {answer:{success:true}})
  assert.deepEqual(notes, [['item/agentMessage/delta',{delta:'示例'}]])
  scenario({ switched: true })
  await assert.rejects(go(), { reason:'unverified' })
  assert.equal(service.state('test').status, 'linked')
})

test('聊天按实际阶段报告错误码和固定分类，不包含进程输出、工具名或内部路径', async t => {
  const { service, scenario } = fixture(t)
  const owner = await (await service.start('case', null)).completed
  const call = method => service.withAccountPeer('case', owner, undefined, peer => peer.request(method, {}))
  function check(expected) {
    return error => {
      for (const [key, value] of Object.entries(expected)) assert.equal(error[key], value)
      assert.doesNotMatch(error.message + JSON.stringify(error), /private fixture|mcp__example|stdio.*\.exe/i)
      assert.equal(error.cause, undefined)
      return true
    }
  }
  scenario({catalogFailed:true})
  await assert.rejects(call('thread/start'),check({stage:'models/load',issue:'catalog'}))
  scenario({exitBeforeInitialize:true})
  await assert.rejects(call('thread/start'),check({stage:'process/exit',issue:'catalog'}))
  scenario({denyRpc:'thread/start',responseError:{code:-32602,message:'dynamic tool name is reserved: mcp__example'}})
  await assert.rejects(call('thread/start'),check({stage:'thread/start',reason:'invalid_params',issue:'tool_name',rpcCode:-32602}))
  scenario({denyRpc:'thread/resume',responseError:{code:-32600,message:'no rollout found for thread id private fixture'}})
  await assert.rejects(call('thread/resume'),check({stage:'thread/resume',issue:'thread_not_found'}))
  scenario({denyRpc:'account/read',responseError:{code:-32603,message:'workspace routing discovery unauthorized (401) private fixture'}})
  await assert.rejects(call('thread/start'),check({stage:'account/read',reason:'auth',status:401}))
  scenario({catalogFailed:true})
  await assert.rejects(service.catalog('case',owner), /获取最新模型/u)
  const result = await service.withAccountPeer('case',owner,undefined,peer => peer.request('thread/start',{model:'fixture'}))
  assert.deepEqual(result, {model:'fixture'})
})
