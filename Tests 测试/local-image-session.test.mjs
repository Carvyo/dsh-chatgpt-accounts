import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { AgentRegistry } from '@deepseek-ai/dsh-agent'
import { AgentLoop } from '@deepseek-ai/dsh-agent-loop'
import { SessionStore } from '@deepseek-ai/dsh-session-store'
import { PersistedSessionDataService } from '@deepseek-ai/dsh-session-data-persisted'
import { createTestSession } from './session-fixture.mjs'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { SessionQueryEngine } from '@deepseek-ai/dsh-session-query'
import { LocalAttachmentStore } from '@deepseek-ai/dsh-attachment-local'
import { LlmRuntime, createUserMessage } from '@deepseek-ai/dsh-llm'
import { ToolsService } from '@deepseek-ai/dsh-tools'
import { SystemPrompt } from '@deepseek-ai/dsh-system-prompt'
import * as nativeTools from '@deepseek-ai/dsh-tool-registry-native'
import * as ptcTools from '@deepseek-ai/dsh-tool-registry-ptc'
import { TypertRegistry } from '@deepseek-ai/dsh-typert-registry'
import * as plugin from '../index.js'
import { openAccounts } from '../accounts.js'
import { createLoginRecovery } from '../login-recovery.js'
import { registerAdapters } from '../adapter.js'
import { isLocalDesktop, registerLocalImageTool } from '../local-image-session.js'

const toolName = 'codex_generate_image'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64')
const image = { bytes: png, mediaType: 'image/png', filename: 'codex-image.png' }

function functionCall(id, name, args) {
  return { type: 'function_call', namespace: 'dsh', id: 'fc_' + id, call_id: id, name, arguments: JSON.stringify(args) }
}

function reply(text) {
  return { type: 'message', id: 'msg_fixture', role: 'assistant', content: [{ type: 'output_text', text }] }
}

// 模拟网络、额度连接与图片产物，账号路由、会话和附件服务使用真实实现。
async function setup(t, generate, mode = 'native') {
  const root = await mkdtemp(join(resolve(process.env.DSH_TEST_DATA || '.'), 'image-tool-'))
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  ctx.provide('webServer', { host: '127.0.0.1' })
  ctx.provide('connection', { allowsRemoteAuthorities: false })
  new PersistedSessionDataService(ctx)
  new SessionStore(ctx)
  new LocalAttachmentStore(ctx, { dshHome: root })
  new SessionQueryEngine(ctx)
  for (const component of [SessionProjectionRegistry, AgentRegistry, SystemPrompt, ToolsService, LlmRuntime]) {
    await ctx.plugin(component)
  }
  if (mode === 'ptc') {
    // 模拟程序解释器；SDK 函数、子调用执行、工具结果和上下文注入均来自真实 PTC 实现。
    ctx.provide('workingDirectory', { ensure: () => root })
    ctx.provide('ptcRuntime', {
      language: 'typescript', programFormat: 'function-body', release() {},
      resolve: request => ({ ...request, cwd: root, timeoutMs: null }),
      async run(spec) {
        assert.equal(spec.program, 'return await tools.codex_generate_image({prompt:"星空"})')
        const value = await spec.bindings[0].functions[toolName]({prompt: '星空'})
        assert.deepEqual(Object.keys(value), ['image'], '工具程序只能看到附件，图片来源只供界面使用')
        return { output: [], outputTruncated: false }
      },
    })
  }
  await ctx.plugin(mode === 'ptc' ? ptcTools : nativeTools)
  await ctx.plugin(AgentLoop)
  const calls = [], outputs = []
  const settings = { enabled: true, fixed: null, allowPluginImageRequests: false }
  const labels = {fixture: '主账号', second: 'ab-测试订阅-xy@example.test'}
  const rows = ['fixture', 'second'].map(id => ({ id, label: labels[id], generation: 'grant-' + id, email: id + '@example.test',
    syncedAt: new Date().toISOString(), authMode: 'codex', chatgptAccountId: 'workspace-' + id,
    models: [{ slug: 'vision', display_name: 'Vision', context_window: 128000, input_modalities: ['text', 'image'] }] }))
  let record = { kind: 'grant', payload: { version: 1, hostId: 'fixture', accounts: rows } }
  const credentials = {
    readRecord: async () => structuredClone(record),
    async modifyRecord(_key, change) { record = await change(structuredClone(record)) ?? record; return structuredClone(record) },
  }
  // 模拟 Codex 协议对端，消息、工具分派和附件均走 DSH 实际入口。
  const templates = new Map()
  const managed = {
    state: () => ({ status: 'linked' }), async disconnect() {}, async dispose() {},
    async withAccountPeer(_id, _expected, signal, run) {
      let call, notify, tool, template
      const threadId = 'thread-fixture', turnId = 'turn-fixture'
      const peer = {
        cwd: root,
        supportsToolBatchBoundary: true,
        onNotification(fn) { notify = fn; return () => { notify = undefined } },
        onRequest(fn) { tool = fn; return () => {} },
        async request(method, params) {
          if (method === 'thread/start') {
            if (!params.ephemeral) {
              template = 'template-' + templates.size
              templates.set(template, params)
              return { thread: { id: template }, model: params.model }
            }
            call = { tools: params.dynamicTools, input: [] }
            calls.push(call)
            return { thread: { id: threadId }, model: params.model }
          }
          if (method === 'thread/resume') {
            template = params.threadId
            return { thread: { id: template }, model: templates.get(template).model }
          }
          if (method === 'thread/fork') {
            const config = templates.get(params.threadId)
            call = { tools: config.dynamicTools, input: [] }
            calls.push(call)
            return { thread: { id: threadId }, model: config.model }
          }
          if (method === 'thread/inject_items') {
            if (params.threadId === threadId) call.input.push(...params.items)
            return {}
          }
          assert.equal(method, 'turn/start')
          call.turnInput = params.input
          const next = outputs.shift()
          assert.ok(next, '模拟模型收到意外的额外请求')
          const item = typeof next === 'function' ? await next() : next
          const step = calls.length
          const last = { inputTokens: 100 + step, cachedInputTokens: 20, cacheWriteInputTokens: 3,
            outputTokens: step, reasoningOutputTokens: step - 1, totalTokens: 100 + 2 * step }
          const report = () => notify?.('thread/tokenUsage/updated', { threadId, turnId, tokenUsage: { last } })
          if (item.type === 'function_call') {
            notify('dsh/toolReceived', {threadId,turnId,callId:item.call_id})
            void tool('item/tool/call', { threadId, turnId, callId: item.call_id,
              namespace: 'dsh', tool: item.name, arguments: JSON.parse(item.arguments) })
            setTimeout(() => { report(); notify?.('dsh/toolBatchReady', {threadId,turnId}) }, 12)
          } else {
            report()
            notify('item/completed', { threadId, turnId,
              item: { id: item.id, type: 'agentMessage', text: item.content[0].text } })
            notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed' } })
          }
          return { turn: { id: turnId } }
        },
      }
      return run(peer, signal)
    },
    generateImage(id, expected, input) {
      if (!generate) throw new Error('请为此账号使用 ChatGPT 登录。')
      return generate(input, { id, expected })
    },
  }
  let accounts, recovery
  if (generate) {
    accounts = await openAccounts(root, undefined, credentials, managed)
    recovery = createLoginRecovery(accounts)
    t.after(() => accounts.dispose())
    registerAdapters(ctx, { accounts, recovery, isLocalDesktop: () => isLocalDesktop(ctx),
      preferences: { get: () => ({ enabled: true, window: null }) } })
    registerLocalImageTool(ctx, root, accounts, () => settings.enabled, () => settings.fixed, recovery,
      () => settings.allowPluginImageRequests)
  } else {
    ctx.provide('credentials', credentials)
    new TypertRegistry(ctx)
    await plugin.apply(ctx, { stateDir: root }, { managed })
  }
  async function create(id, meta) {
    const { agent } = await ctx.agents.create({ sessionId: id, meta, agentOptions: {provider: 'chatgpt-fixture', model: 'vision'} })
    return agent
  }
  return {ctx, calls, outputs, create, settings, accounts, recovery}
}

async function say(agent, text) {
  agent.followup(createUserMessage({ content: [{type: 'text', text}], source: {kind: 'user'} }))
  await agent.whenIdle()
}

function events(agent, type) { return agent.session.snapshotEvents().filter(event => event.type === type) }
function resultOf(agent) { return events(agent, 'tool/result').at(-1)?.data.message }

test('真实会话结束事件保留原请求的匿名重登标记，403 与额度错误不生成登录入口', async t => {
  const {calls, outputs, create, recovery} = await setup(t, async () => image)
  const agent = await create('recovery-chat')
  for (const status of [401,403,429]) {
    outputs.push(() => { throw Object.assign(new Error('模拟请求失败'), {status}) })
    await say(agent,'你好')
    const reason = events(agent,'turn/end').at(-1).data.reason
    assert.equal(reason.kind,'error')
    if (status === 401) {
      assert.equal(reason.error.code,'ACCOUNT_SIGN_IN_REQUIRED')
      const {items} = recovery.read(agent.session.id)
      assert.equal(items.length,1)
      assert.deepEqual(items[0],{key:reason.error.requestId, kind:'chat', label:'主账号', accountId:'fixture', generation:'grant-fixture'})
      assert.equal(recovery.read('another-thread').items.length,0)
      assert.doesNotMatch(JSON.stringify(reason.error),/workspace-fixture|grant-fixture|@example|主账号/)
    } else assert.equal(reason.error.requestId,undefined)
  }
  assert.equal(calls.length,3)
  assert.equal(recovery.read(agent.session.id).items.length,1)
})

for (const mode of ['native','ptc']) {
  test(mode + ' 失败的图片工具仅给所有者提供原生图账号的重新登录动作', async t => {
    const {outputs, create, settings, recovery} = await setup(t, async () => {
      throw Object.assign(new Error('生图账号需要重新登录。'), {reason:'not_logged_in'})
    }, mode)
    settings.fixed = 'second'
    const agent = await create('recovery-image-' + mode)
    const id = 'requested-image'
    outputs.push(mode === 'native' ? functionCall(id,toolName,{prompt:'星空'}) :
      functionCall(id,'run_code',{code:'return await tools.codex_generate_image({prompt:"星空"})',description:'测试'}),reply('需要重新登录'))
    await say(agent,'画一张星空')
    settings.fixed = 'fixture'
    const item = recovery.read(agent.session.id).items[0]
    assert.equal(item.kind,'image')
    assert.equal(item.rootCallId,id)
    const event = events(agent,mode === 'native' ? 'tool/result':'tool/ptc-dispatch').at(-1)
    assert.equal(item.callId,mode === 'native' ? event.data.message.toolCallId : event.data.subCallId)
    assert.ok(Number.isInteger(item.turn) && Number.isInteger(item.step))
    assert.equal(item.label,'ab***')
    assert.doesNotMatch(JSON.stringify(event.data),/ab-测试订阅|grant-second|workspace-second|ab\*\*\*/)
    assert.ok(!JSON.stringify(event.data).includes(item.key))
  })
}

for (const mode of ['native','ptc']) {
  test(mode + ' 生图开关实时控制工具可见性，已发送的模型请求也不能在关闭后启动工具', async t => {
    let runs = 0
    const {ctx, outputs, create, settings} = await setup(t, async () => { runs++; return image }, mode)
    const agent = await create('gate-' + mode)
    async function visible(provider = 'chatgpt-fixture') {
      agent.model.select({provider, model: 'vision'})
      const tool = ctx.tools.getRegistration(toolName, agent)
      if (tool) assert.equal(tool, ctx.tools.getRegistration(toolName))
      if (mode === 'native') {
        assert.equal(ctx.tools.getAll(agent).includes(tool), Boolean(tool))
      } else {
        // PTC 根绑定注册项供程序调用，但只把 run_code 作为根工具暴露给模型。
        assert.equal(ctx.tools.get(toolName, agent), undefined)
        assert.ok(!ctx.tools.getAll(agent).some(entry => entry.name === toolName))
      }
      return Boolean(tool)
    }
    function draw(id) {
      return mode === 'native' ? functionCall(id,toolName,{prompt:'星空'}) :
        functionCall(id,'run_code',{code:'return await tools.codex_generate_image({prompt:"星空"})',description:'星空'})
    }
    assert.equal(await visible(),true)
    outputs.push(() => {settings.enabled=false;return draw('stale')}, reply('已关闭'))
    await say(agent,'画星空')
    assert.equal(runs,0)
    assert.equal(resultOf(agent).isError,true)
    assert.equal(await visible(),false)
    settings.enabled=true
    settings.fixed='second'
    assert.equal(await visible('unrelated'),false)
    assert.equal(await visible(),true)
    outputs.push(draw('restored'),reply('完成'))
    await say(agent,'画星空')
    assert.equal(runs,1)
    const entry = mode==='native' ? events(agent,'tool/result').at(-1) : events(agent,'tool/ptc-dispatch').at(-1)
    assert.equal(entry.data.meta.localCodexImageAccount,'ab***')
  })
}

test('固定生图账号按请求绑定，账号退出后不会回退；旧图片保存生成时的脱敏来源', async t => {
  const charged = []
  const {outputs, create, settings, accounts} = await setup(t, async (_input,account) => {charged.push(account.id);return image})
  const agent = await create('fixed-image-account')
  settings.fixed='second'
  outputs.push(() => {settings.fixed='fixture';return functionCall('fixed',toolName,{prompt:'星空'})},reply('已画好'))
  await say(agent,'画星空')
  assert.deepEqual(charged,['second'])
  await accounts.rename('second','另一个名字')
  const restored = createTestSession(agent.session.id, JSON.parse(JSON.stringify(agent.session.snapshotEvents())), agent.session.header)
  const meta = restored.snapshotEvents().find(e=>e.type==='tool/result').data.meta
  assert.deepEqual(meta,{localCodexImage:true,localCodexImageAccount:'ab***'})
  settings.fixed='second'
  outputs.push(async () => {await accounts.signOut('second');return functionCall('logged-out',toolName,{prompt:'改图',reference_image_ids:['latest']})},reply('需重新登录'))
  await say(agent,'改成雪天')
  assert.equal(resultOf(agent).isError,true)
  // 0.3 在执行前重新查询声明。固定账号退出后整项撤回，派发层直接拒绝。
  assert.match(JSON.stringify(resultOf(agent).content), /unknown tool.*codex_generate_image/i)
  assert.equal(agent.ctx.tools.getRegistration(toolName, agent), undefined)
  assert.deepEqual(charged,['second'])
})

test('固定账号在模型响应前退出并改回跟随时，新工具不能代扣原请求', async t => {
  const charged = []
  const {ctx, outputs, create, settings, accounts} = await setup(t, async (_input, account) => {
    charged.push(account.id)
    return image
  })
  const agent = await create('fixed-image-fallback')
  settings.fixed = 'second'
  outputs.push(async () => {
    await accounts.signOut('second')
    settings.fixed = null
    assert.ok(ctx.tools.getRegistration(toolName, agent))
    return functionCall('stale', toolName, {prompt: '星空'})
  }, reply('需要重新确认账号'))
  await say(agent, '画星空')
  assert.equal(resultOf(agent).isError, true)
  assert.match(JSON.stringify(resultOf(agent).content), /固定的生图账号/)
  assert.deepEqual(charged, [])
  outputs.push(functionCall('new-call', toolName, {prompt: '星空'}), reply('完成'))
  await say(agent, '确认用当前账号重画')
  assert.equal(resultOf(agent).isError, false)
  assert.deepEqual(charged, ['fixture'])
})

test('已启动的生图在关闭开关后可完成并继续使用原账号', async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  const {outputs, create, settings} = await setup(t, async (input, account) => {
    entered.resolve([input.signal,account.id]);await release.promise;return image
  })
  settings.fixed='second'
  const agent=await create('already-generating')
  outputs.push(functionCall('in-progress',toolName,{prompt:'画图'}),reply('完成'))
  const job=say(agent,'画图')
  const [signal,id]=await Promise.race([entered.promise,job.then(()=>{throw new Error('未启动生图')})])
  settings.enabled=false;settings.fixed=null;release.resolve()
  await job
  assert.equal(signal.aborted,false)
  assert.equal(id,'second')
  assert.equal(resultOf(agent).isError,false)
  assert.equal(events(agent,'tool/result')[0].data.meta.localCodexImageAccount,'ab***')
})

test('真实 AgentLoop 将四个连续工具步骤与最终回复的独立用量写入各自的会话事件', {timeout: 12000}, async t => {
  const {outputs, calls, create} = await setup(t, async () => image)
  const agent = await create('four-tool-steps')
  for (let step = 1; step <= 4; step++) outputs.push(functionCall('draw-' + step, toolName, { prompt: '图案 ' + step }))
  outputs.push(reply('完成'))
  await say(agent, '分四步画四张图')
  const messages = events(agent, 'assistant/message')
  assert.equal(calls.length, 5)
  assert.equal(events(agent, 'tool/result').length, 4)
  assert.equal(messages.length, 5)
  for (const [index,event] of messages.entries()) {
    const step = index + 1
    assert.deepEqual(event.data.usage, {inputTokens: 77 + step, cacheReadTokens: 20, cacheWriteTokens: 3,
      outputTokens: step, reasoningTokens: step - 1, totalTokens: 100 + 2 * step})
  }
})

test('从插件正式入口挂载后提供生图，未授权时引导登录当前账号', async t => {
  const {ctx, create, calls, outputs} = await setup(t)
  const agent = await create('image-discovery')
  const visible = () => (calls.at(-1).tools ?? []).flatMap(group => group.tools ?? []).some(tool => tool.name === toolName)
  outputs.push(reply('你好'))
  await say(agent, '你好')
  assert.equal(visible(), true)
  outputs.push(functionCall('no-link', toolName, { prompt: '画图' }), reply('请使用 ChatGPT 登录'))
  await say(agent, '画图')
  assert.ok(resultOf(agent).isError)
  assert.match(JSON.stringify(resultOf(agent).content), /使用 ChatGPT 登录/u)
  agent.model.select({provider: 'unrelated', model: 'vision'})
  assert.equal(ctx.tools.getRegistration(toolName, agent), undefined)
  agent.model.select({provider: 'chatgpt-fixture', model: 'vision'})
  assert.ok(ctx.tools.getRegistration(toolName, agent))
  ctx.connection.allowsRemoteAuthorities = true
  assert.equal(ctx.tools.getRegistration(toolName, agent), undefined)
  const before = calls.length
  await say(agent, '你好')
  assert.equal(calls.length, before, '开启远程访问后，聊天也不能动用本机订阅')
})

test('普通聊天请求在真实 AgentLoop 中触发生图并继续回复，同一会话可以直接改上一张图', {timeout: 12000}, async t => {
  const runs = []
  const {ctx, calls, outputs, create} = await setup(t, async options => { runs.push(options); return image })
  const agent = await create('image-conversation')
  outputs.push(functionCall('draw1', toolName, {prompt: '一张星空图'}), reply('画好了'))
  await say(agent, '给我画一张星空图')
  assert.equal(calls.length, 2, JSON.stringify(agent.session.snapshotEvents().slice(-4)))
  assert.ok(calls[0].tools.flatMap(tool => tool.tools ?? []).some(tool => tool.name === toolName))
  assert.equal(runs.length, 1)
  assert.equal(runs[0].references.length, 0)
  const result = resultOf(agent)
  assert.equal(result.isError, false, JSON.stringify(result))
  const drawing = events(agent, 'tool/result')[0]
  assert.equal(drawing.data.meta.localCodexImage, true)
  assert.deepEqual(drawing.data.meta, {localCodexImage: true, localCodexImageAccount: '主账号'})
  assert.equal(drawing.surfaceOp, 'append')
  const ref = result.content.find(block => block.type === 'image').attachment
  assert.equal(events(agent, 'tool/call')[0].data.callId, 'draw1')
  assert.equal(result.toolCallId, 'draw1')
  assert.deepEqual(events(agent, 'user/message').map(event => event.data.source.kind), ['user'])
  const wireResult = calls[1].input.find(item => item.type === 'function_call_output')
  assert.equal(wireResult.call_id, 'draw1')
  assert.ok(!JSON.stringify(wireResult).includes('主账号'), '原生工具返回给模型的内容应省略账号标签')
  assert.ok(wireResult.output.some(block => block.type === 'input_image' && block.image_url.startsWith('data:image/')))
  assert.ok(wireResult.output.some(block => block.text?.includes(ref.attachmentId)))
  const saved = await ctx.attachments.readImage(ref)
  const target = ctx.llm.imageRequestTarget('chatgpt-fixture', 'vision', ref)
  assert.deepEqual(target, {width: ref.width, height: ref.height, maxImageBytes: ref.bytes, imageTargetBytes: ref.bytes})
  const prepared = await ctx.attachments.readImageRequest(ref, target, new AbortController().signal)
  assert.deepEqual(Buffer.from(prepared.data), Buffer.from(saved.data))
  outputs.push(functionCall('edit1', toolName, {prompt: '换成紫色天空', reference_image_ids: ['latest']}), reply('已改好'))
  await say(agent, '把上一张图的天空改成紫色')
  assert.equal(calls.length, 4)
  assert.equal(runs.length, 2)
  assert.deepEqual(Buffer.from(runs[1].references[0].bytes), Buffer.from(saved.data))
  assert.equal(events(agent, 'tool/result').length, 2)
  assert.equal(events(agent, 'user/message').length, 2)
  const restored = createTestSession(agent.session.id, JSON.parse(JSON.stringify(agent.session.snapshotEvents())), agent.session.header)
  const attachment = restored.snapshotEvents().find(e => e.type === 'tool/result').data.message.content.find(b => b.type === 'image').attachment
  assert.equal((await ctx.attachments.readImage(attachment)).data.byteLength, attachment.bytes)

  const other = await create('different-conversation')
  outputs.push(functionCall('edit2', toolName, {prompt: '改图', reference_image_ids: [ref.attachmentId]}), reply('请在这里发图'))
  await say(other, '修改这张图')
  assert.equal(resultOf(other)?.isError, true)
  assert.equal(runs.length, 2, '其他会话的附件不能交给本机 Codex')
  outputs.push(reply('你好'))
  await say(other, '你好')
  assert.equal(runs.length, 2, '普通文本回复不会启动 Codex')

  outputs.push(functionCall('upload1', toolName, {prompt: '调亮这张图', reference_image_ids: ['latest']}), reply('已调亮'))
  other.followup(createUserMessage({source: {kind: 'user'}, content: [
    {type: 'text', text: '把我上传的这张图调亮'}, {type: 'image', attachment: ref},
  ]}))
  await other.whenIdle()
  assert.equal(resultOf(other).isError, false)
  assert.equal(runs.length, 3)
  assert.deepEqual(Buffer.from(runs[2].references[0].bytes), Buffer.from(saved.data))

  outputs.push(functionCall('scheduled1', toolName, {prompt: '后台绘图'}), reply('未执行'))
  other.followup(createUserMessage({source: {kind: 'schedule'}, content: [{type: 'text', text: '后台触发'}]}))
  await other.whenIdle()
  assert.equal(resultOf(other).isError, true)
  assert.equal(runs.length, 3, '先前的人类消息不能授权新的后台回合消耗额度')
})

for (const mode of ['native', 'ptc']) {
  test(mode + ' 其他插件跨会话转交生图，图片返回接单会话，支持跟随或固定账号', {timeout: 12000}, async t => {
    const charged = []
    const {ctx, outputs, create, settings} = await setup(t, async (_input, account) => {
      charged.push(account.id)
      return image
    }, mode)
    const sender = await create('studio-inbox')
    const subagent = mode === 'ptc'
    const receiver = await create('studio-artist', subagent ? {origin: 'subagent', parentSession: sender.session.id} : undefined)
    receiver.model.select({provider: 'chatgpt-second', model: 'vision'})

    // 用独立插件的正式会话事件与 followup 入口转交，不依赖频道插件。
    const source = {kind: 'studio-relay'}
    await ctx.plugin({name: 'studio-relay-fixture', apply(pluginCtx) {
      let request
      pluginCtx.on('session/event', (session, event) => {
        if (session.id !== sender.session.id) return
        if (event.type === 'user/message') request = event.data.content
        if (event.type === 'turn/end' && request) {
          receiver.followup(createUserMessage({source, content: request}))
          request = undefined
        }
      })
    }})

    async function delegate(callId) {
      const transfers = () => events(receiver, 'user/message').filter(event => event.data.source.kind === source.kind).length
      const before = transfers()
      const draw = mode === 'native' ? functionCall(callId, toolName, {prompt: '星空'}) :
        functionCall(callId, 'run_code', {code: 'return await tools.codex_generate_image({prompt:"星空"})', description: '绘制星空'})
      outputs.push(reply('已转交'), draw, reply('画好了'))
      await say(sender, '请让画图会话绘制星空')
      await receiver.whenIdle()
      assert.equal(transfers(), before + 1)
    }
    if (!subagent) {
      await delegate('studio-default-off')
      assert.equal(resultOf(receiver)?.isError, true)
      assert.deepEqual(charged, [])
    }
    settings.allowPluginImageRequests = true
    for (const [index, fixed] of [null, 'fixture'].entries()) {
      settings.fixed = fixed
      await delegate('studio-draw-' + index)
      assert.equal(resultOf(receiver)?.isError, false, JSON.stringify(resultOf(receiver)))
      const result = mode === 'native' ? events(receiver, 'tool/result').at(-1).data :
        events(receiver, 'tool/ptc-dispatch').at(-1).data
      const blocks = mode === 'native' ? result.message.content : result.content
      const attachment = blocks.find(block => block.type === 'image')?.attachment
      assert.ok(attachment?.attachmentId)
      const stored = await ctx.attachments.readImage(attachment)
      assert.equal(stored.data.byteLength, attachment.bytes)
      assert.ok(attachment.bytes > 0)
      assert.deepEqual([attachment.width, attachment.height], [1, 1])
      assert.equal(result.meta.localCodexImageAccount, fixed ? '主账号' : 'ab***')
      assert.equal(events(sender, 'tool/result').length, 0)
      assert.ok(!JSON.stringify(sender.session.snapshotEvents()).includes(attachment.attachmentId))
    }
    assert.deepEqual(charged, ['second', 'fixture'])
    if (!subagent) {
      settings.allowPluginImageRequests = false
      await delegate('studio-turned-off')
      assert.equal(resultOf(receiver)?.isError, true)
      assert.deepEqual(charged, ['second', 'fixture'])
    } else {
      receiver.ctx.tools.restrict({deny: [toolName]})
      await delegate('child-tool-disabled')
      assert.equal(resultOf(receiver)?.isError, true)
      assert.deepEqual(charged, ['second', 'fixture'])
    }
  })
}

test('来宾和后台触发不能动用生图额度', async t => {
  let charges = 0
  const {outputs, create, settings} = await setup(t, async () => { charges++; return image })
  settings.allowPluginImageRequests = true
  const agent = await create('unbound-channel')
  for (const [index,source] of [
    {kind:'schedule'},
    {kind:'user',principal:{kind:'guest'}},
    {kind:'studio-relay',principal:{kind:'guest'}},
  ].entries()) {
    outputs.push(functionCall('uncharged-'+index,toolName,{prompt:'一张星空图'}),reply('停止'))
    agent.followup(createUserMessage({source,content:[{type:'text',text:'请制作配图'}]}))
    await agent.whenIdle()
    assert.equal(resultOf(agent).isError,true)
    assert.equal(charges,0)
  }
})

test('从历史结果重新附上第一张图后，编辑使用该图的原始内容及本轮选定的生图账号', async t => {
  const newerImage = {...image, bytes:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DAwPAfAAcAAf9+CLHQAAAAAElFTkSuQmCC','base64')}
  const edits = []
  const {ctx, create, outputs, settings} = await setup(t, async (input, account) => {
    edits.push({account:account.id, references:input.references})
    return edits.length === 2 ? newerImage : image
  })
  const agent = await create('edit-selected-history-image')
  async function draw(id) {
    outputs.push(functionCall(id,toolName,{prompt:'生成一个方案'}),reply('已完成'))
    await say(agent,'生成一个方案')
    return resultOf(agent).content.find(block => block.type === 'image').attachment
  }
  const selected = await draw('first')
  const moreRecent = await draw('second')
  assert.notEqual(selected.attachmentId,moreRecent.attachmentId)
  settings.fixed = 'second'
  outputs.push(functionCall('edit',toolName,{prompt:'改成夜景',reference_image_ids:['latest']}),reply('已改好'))
  agent.followup(createUserMessage({source:{kind:'user'},content:[
    {type:'text',text:'改成夜景'}, {type:'image',attachment:selected},
  ]}))
  await agent.whenIdle()
  assert.equal(resultOf(agent).isError,false)
  assert.deepEqual(edits.map(edit => edit.account),['fixture','fixture','second'])
  assert.equal(edits[2].references.length,1)
  assert.deepEqual(Buffer.from(edits[2].references[0].bytes), Buffer.from((await ctx.attachments.readImage(selected)).data))
})

test('PTC 会话通过 run_code 的工具 SDK 生图，附件随同一回合回到模型', {timeout: 12000}, async t => {
  let runs = 0
  const {calls, outputs, create} = await setup(t, async (_input, {id}) => {
    assert.equal(id, 'fixture'); runs++; return image
  }, 'ptc')
  const agent = await create('image-ptc')
  outputs.push(() => {
    agent.model.select({ provider: 'chatgpt-second', model: 'vision' })
    return functionCall('ptc1', 'run_code', {code:'return await tools.codex_generate_image({prompt:"星空"})', description:'绘制星空'})
  }, reply('画好了'))
  await say(agent, '帮我画一片星空')
  assert.equal(calls.length, 2, JSON.stringify(agent.session.snapshotEvents().slice(-5)))
  assert.ok(JSON.stringify(calls[0]).includes(toolName))
  assert.equal(runs, 1, JSON.stringify(events(agent, 'tool/result')))
  const nested = events(agent, 'tool/ptc-dispatch').find(event => event.data.name === toolName)
  assert.equal(nested?.data.meta?.localCodexImage, true)
  assert.equal(nested.data.meta.localCodexImageAccount, '主账号')
  assert.ok(nested?.data.content.some(b => b.type === 'image'))
  assert.ok(calls[1].turnInput.some(block => block.type === 'image' && block.url.startsWith('data:image/')))
})

test('在模型回复期间切号，生图仍使用请求时的账号，之后的改图使用新账号', async t => {
  const charges = []
  const { outputs, create } = await setup(t, async (input, { id, expected }) => {
    charges.push([id, expected.generation, input.references.length])
    return image
  })
  const first = await create('binding-source')
  const other = await create('separate-chat')
  outputs.push(() => {
    first.model.select({ provider: 'chatgpt-second', model: 'vision' })
    return functionCall('switching', toolName, { prompt: '画星星' })
  }, reply('画好了'))
  await say(first, '画星星')
  assert.equal(resultOf(first).isError, false)
  outputs.push(functionCall('switching', toolName, { prompt: '调亮', reference_image_ids: ['latest'] }), reply('改好了'))
  await say(first, '调亮上一张图片')
  outputs.push(functionCall('other-chat', toolName, { prompt: '画云' }), reply('画好了'))
  await say(other, '画云')
  assert.deepEqual(charges, [['fixture', 'grant-fixture', 0], ['second', 'grant-second', 1], ['fixture', 'grant-fixture', 0]])
})

test('在对话中取消会中止正在运行的 Codex 工具', {timeout: 10000}, async t => {
  const entered = Promise.withResolvers()
  const {outputs, create} = await setup(t, async ({signal}) => {
    entered.resolve(signal)
    return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once: true}))
  })
  const agent = await create('cancel-image')
  outputs.push(functionCall('cancel1', toolName, {prompt: '星空'}))
  const pending = say(agent, '画星空')
  const signal = await Promise.race([entered.promise, pending.then(() => { throw new Error('Agent 未调用生图工具') })])
  agent.cancel({kind: 'user'})
  await pending
  assert.equal(signal.aborted, true)
  assert.ok(!events(agent, 'tool/result').some(e => e.data.message.content.some(b => b.type === 'image')))
})
