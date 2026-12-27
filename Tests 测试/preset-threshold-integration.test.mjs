import test from 'node:test'
import assert from 'node:assert/strict'
import { Context, symbols } from '@deepseek-ai/cordis'
import { Loader } from '@deepseek-ai/cordis-plugin-loader'
import { AgentRegistry } from '@deepseek-ai/dsh-agent'
import { AgentPresetRegistry } from '@deepseek-ai/dsh-agent-preset-registry'
import { PersistedSessionDataService } from '@deepseek-ai/dsh-session-data-persisted'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import { createScope } from '@deepseek-ai/dsh-scope'
import { SessionStore } from '@deepseek-ai/dsh-session-store'
import { getDshRuntimeVersion } from '@deepseek-ai/dsh-app-boot'
import { createService } from '../index.js'

const legacy = getDshRuntimeVersion().split('+')[0] === '0.4.0-alpha.1'

test('threshold 经真实预设注册表跨作用域读取隔离引擎，而不是宿主引擎', async () => {
  const host = new Context()
  const service = createService({list: () => []}, {showThreshold: () => true})
  try {
    new PersistedSessionDataService(host)
    new SessionStore(host)
    new SessionProjectionRegistry(host)
    new AgentRegistry(host)
    host.provide('llm', {resolveModelInfo: async () => ({context:{contextWindow:256000}, defaultMaxTokens:32000})})
    new BasicCompactionEngine(host, {thresholdRatio:.5, headroomTokens:1000})
    // 预设树完全在内存中；用本地 builtin 避免插件导入、安装或持久化。
    host.baseUrl = import.meta.url
    const loader = new Loader(host)
    let rawEngine
    loader.builtins['fixture-basic'] = ctx => { rawEngine = new BasicCompactionEngine(ctx, {}) }
    new AgentPresetRegistry(host, {default:'fixture'})
    await host.agentPresets.register({id:'fixture', plugins:[
      {id:'basic', name:'cordis:fixture-basic', isolate:{compaction:true}},
    ]})
    const scope = createScope(host, {})
    await host.agentPresets.mount(scope.ctx, 'fixture')
    const data = await scope.ctx.sessionData.create('fixture-agent')
    const session = scope.ctx.sessions.prepare(data, {mode:'create'})
    const leave = scope.ctx.sessions.enter(session)
    scope.ctx.sessions.announce(session)
    const agent = {id:session.id, session, ctx:scope.ctx}
    const detach = scope.ctx.agents.enter(agent)
    try {
      const resolveEngine = () => host.agentPresets.serviceFor(host.agents.get(agent.id), 'compaction')
      assert.strictEqual(host.agents.get(agent.id).session, host.sessions.get(session.id))
      assert.strictEqual(host.agents.get(agent.id), agent)
      assert.ok(rawEngine)
      const first = resolveEngine(), second = resolveEngine()
      assert.ok(first !== second, 'Cordis 每次跨域返回新的追踪代理')
      assert.ok(first[symbols.original] === rawEngine && second[symbols.original] === rawEngine,
        '两次返回的代理指向同一个预设引擎')
      assert.equal(scope.ctx.compaction.config.thresholdRatio, .5, '普通查找只看见宿主策略')
      // 等待消费方 fiber 完成挂载后再发 RPC，和宿主发布服务的顺序一致。
      await host.inject(['llm'], ctx => service.connect(ctx)).await()
      const args = {sessionId:session.id, provider:'fixture', modelId:'model'}
      assert.deepEqual(await service.call('threshold', args), {status:'preview', tokens:legacy ? 158464 : 223232})
      session.append('request/header', {header:{config:{provider:'fixture',model:'model',maxTokens:16000}},reason:'initial'})
      assert.deepEqual(await service.call('threshold', args), {status:'ready', tokens:legacy ? 174464 : 223232})
    } finally { detach(); leave(); await scope.dispose() }
  } finally { service.dispose(); await host.fiber.dispose() }
})

test('threshold 兼容继承官方压缩引擎的扩展引擎，例如 Live Compact 接管后的预设服务', async () => {
  class ExtendedCompactionEngine extends BasicCompactionEngine {}
  const host = new Context()
  const service = createService({list: () => []}, {showThreshold: () => true})
  try {
    new PersistedSessionDataService(host)
    new SessionStore(host)
    new SessionProjectionRegistry(host)
    new AgentRegistry(host)
    host.provide('llm', {resolveModelInfo: async () => ({context:{contextWindow:256000}, defaultMaxTokens:32000})})
    host.baseUrl = import.meta.url
    const loader = new Loader(host)
    let rawEngine
    loader.builtins['fixture-extended'] = ctx => { rawEngine = new ExtendedCompactionEngine(ctx, {}) }
    new AgentPresetRegistry(host, {default:'fixture'})
    await host.agentPresets.register({id:'fixture', plugins:[
      {id:'extended', name:'cordis:fixture-extended', isolate:{compaction:true}},
    ]})
    const scope = createScope(host, {})
    await host.agentPresets.mount(scope.ctx, 'fixture')
    const data = await scope.ctx.sessionData.create('fixture-agent')
    const session = scope.ctx.sessions.prepare(data, {mode:'create'})
    const leave = scope.ctx.sessions.enter(session)
    scope.ctx.sessions.announce(session)
    const agent = {id:session.id, session, ctx:scope.ctx}
    const detach = scope.ctx.agents.enter(agent)
    try {
      assert.ok(rawEngine instanceof BasicCompactionEngine)
      const engine = host.agentPresets.serviceFor(host.agents.get(agent.id), 'compaction')
      assert.equal(engine.constructor.name, 'ExtendedCompactionEngine')
      assert.equal(engine[symbols.original], rawEngine)
      await host.inject(['llm'], ctx => service.connect(ctx)).await()
      const args = {sessionId:session.id, provider:'fixture', modelId:'model'}
      assert.deepEqual(await service.call('threshold', args), {status:'preview', tokens:legacy ? 158464 : 223232})
      session.append('request/header', {header:{config:{provider:'fixture',model:'model',maxTokens:16000}},reason:'initial'})
      assert.deepEqual(await service.call('threshold', args), {status:'ready', tokens:legacy ? 174464 : 223232})
    } finally { detach(); leave(); await scope.dispose() }
  } finally { service.dispose(); await host.fiber.dispose() }
})
