import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { createTestSession } from './session-fixture.mjs'
import { PersistedSessionDataService } from '@deepseek-ai/dsh-session-data-persisted'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import { readSessionThreshold } from '../compaction-threshold.js'

function setup(config, modelInfo, session = createTestSession('threshold-fixture')) {
  const ctx = new Context()
  const signal = new AbortController().signal
  let measured = 0, pruned = 0, queries = 0
  ctx.provide('sessions', {get: id => id === session.id ? session : undefined})
  ctx.provide('llm', {resolveModelInfo: async () => {
    queries++
    return typeof modelInfo === 'function' ? modelInfo() : modelInfo
  }})
  ctx.provide('tokenMeter', {measure: () => ({totalTokens: measured, nodes: []})})
  ctx.provide('toolResultPruner', {pruneSession: () => { pruned++; measured = 0 }})
  new PersistedSessionDataService(ctx)
  new SessionProjectionRegistry(ctx)
  const engine = new BasicCompactionEngine(ctx, config)
  function select(provider, model, maxTokens, fromAdapter = false) {
    const config = {provider, model}
    if (maxTokens != null) config.maxTokens = maxTokens
    session.append('request/header', {header: {config, ...(fromAdapter && {adapterDefaults:{maxTokens:true}})}, reason: 'change'})
  }
  return {ctx,session,queries: () => queries,pruned: () => pruned,select,
    read: (provider,model) => readSessionThreshold(ctx,session.id,provider,model),
    async switchStep(tokens, provider, model) {
      measured = tokens
      await ctx.waterfall('agent/pre-step', {agent:{session}, modelSelection:{provider, model}, signal}, async () => ({kind:'enter'}))
    },
    async step(tokens) {
      measured = tokens
      await engine.compactIfNeeded({session}, 'pressure', signal)
    }}
}

// 两个独立的 Cordis 上下文各持有真实 basic 引擎。宿主引擎始终可用，
// 但策略与预设不同；误读 host 不能碰巧通过阈值或 unavailable 断言。
function withPreset(t, info) {
  const host = setup({thresholdRatio:.5,headroomTokens:1000}, info)
  t.after(() => host.ctx.fiber.dispose())
  const preset = setup({}, info, host.session)
  t.after(() => preset.ctx.fiber.dispose())
  const agent = {ctx:preset.ctx, session:host.session}
  const binding = {agent, engine:preset.ctx.compaction, session:host.session}
  const calls = []
  const services = {
    agents: {get: id => id === host.session.id ? binding.agent : undefined},
    agentPresets: {serviceFor(candidate, key) {
      calls.push([candidate, key])
      if (candidate && candidate === binding.agent && key === 'compaction') return binding.engine
    }},
    sessions: {get: id => id === host.session.id ? binding.session : undefined},
    compaction: host.ctx.compaction,
    llm: host.ctx.llm,
  }
  // 可选的 registry 只通过 get 暴露，如无 registry，宿主兼容路径由下方独立测试覆盖。
  const ctx = {get: key => services[key], sessions:services.sessions, llm:services.llm, compaction:services.compaction}
  return {host, preset, binding, agent, calls,
    read: (provider, model, preview) => readSessionThreshold(ctx,host.session.id,provider,model,preview)}
}

test('有预设时只按该 Agent 的引擎读取 256k / 1M 窗口，对照真实压力裁剪边界', async t => {
  const info = {context:{contextWindow:256000},defaultMaxTokens:32000}
  const {host, preset, agent, calls, read} = withPreset(t, info)
  assert.deepEqual(await read('account','model'), {status:'unavailable'}, '请求头尚未提交')
  host.select('account','model')
  for (const [window, expected] of [[256000,158464], [1000000,800000]]) {
    // 256k: 256000 − 32000 − 65536；1M: 1000000 × 0.8。
    info.context.contextWindow = window
    const before = preset.pruned()
    assert.deepEqual(await read('account','model'), {status:'ready',tokens:expected})
    assert.equal(preset.pruned(), before, '只读查询不裁剪')
    await preset.step(expected - 1)
    assert.equal(preset.pruned(), before)
    await preset.step(expected)
    assert.equal(preset.pruned(), before + 1)
  }
  assert.ok(calls.some(([candidate, key]) => candidate === agent && key === 'compaction'))
  assert.equal(host.pruned(), 0)
  assert.deepEqual(await read('account','pending-model'), {status:'unavailable'}, '未提交的切换目标不是精确读数')
})

test('切到 256K 时先按新模型的默认输出预留预估，发出请求后读取实际值', async t => {
  const {host, read} = withPreset(t, {context:{contextWindow:256000}, defaultMaxTokens:32000})
  host.select('a','old',96000,true)
  assert.deepEqual(await read('a','small',true), {status:'preview',tokens:158464})
  host.select('a','small',16000)
  assert.deepEqual(await read('a','small',true), {status:'ready',tokens:174464})
})

test('切模型预估与新版 pre-step 一致，显式输出上限沿用，适配器默认值重算', async t => {
  const {host, preset, read} = withPreset(t, {context:{contextWindow:256000}, defaultMaxTokens:32000})
  for (const [fromAdapter, threshold] of [[false,94464], [true,158464]]) {
    host.select('a','old',96000,fromAdapter)
    const before = preset.pruned()
    assert.deepEqual(await read('b','new',true), {status:'preview',tokens:threshold})
    await preset.switchStep(threshold - 1, 'b', 'new')
    assert.equal(preset.pruned(), before)
    await preset.switchStep(threshold, 'b', 'new')
    assert.equal(preset.pruned(), before + 1)
  }
})

test('registry 存在但 Agent、Session 身份或预设引擎无效时不回退到可用宿主', async t => {
  const {host, preset, binding, agent, read} = withPreset(t, {context:{contextWindow:256000}})
  host.select('a','m')
  assert.deepEqual(await host.read('a','m'), {status:'ready',tokens:128000}, '宿主兼容路径本身有效')
  const other = createTestSession(host.session.id)
  other.append('request/header', {header:{config:{provider:'a',model:'m'}},reason:'change'})
  for (const [label, candidate, engine] of [
    ['缺 Agent', undefined, preset.ctx.compaction],
    ['同 ID、同请求头但不是同一 Session', {...agent,session:other}, preset.ctx.compaction],
    ['缺预设引擎', agent, undefined],
    ['非 basic 引擎', agent, {config:preset.ctx.compaction.config}],
  ]) {
    binding.agent = candidate
    binding.engine = engine
    // 同 ID 错对象仍能通过 registry 解析；不能靠查不到引擎来拒绝它。
    assert.deepEqual(await read('a','m'), {status:'unavailable'}, label)
  }
})

test('异步查询期间切换路由、输出预留、会话或预设绑定，不发布过期精确读数', async t => {
  for (const change of ['provider', 'model', 'maxTokens', 'adapterDefaults', 'session', 'agent', 'engine']) {
    await t.test(change, async t => {
      let markEntered, release
      const entered = new Promise(resolve => { markEntered = resolve })
      const delayedInfo = new Promise(resolve => { release = resolve })
      const {host, binding, agent, read} = withPreset(t, () => {
        markEntered(true)
        return delayedInfo
      })
      host.select('a','m',32000)
      const pending = read('a','m')
      assert.equal(await Promise.race([entered, pending.then(() => false)]), true, '模型查询已开始但尚未返回')
      if (change === 'session') {
        const replacement = createTestSession(host.session.id)
        replacement.append('request/header', {header:host.session.requestHeader(),reason:'change'})
        binding.session = agent.session = replacement
      } else if (change === 'adapterDefaults') {
        host.select('a','m',32000,true)
      } else if (change === 'agent') {
        binding.agent = {...agent}
      } else if (change === 'engine') {
        binding.engine = host.ctx.compaction
      } else {
        host.select(change === 'provider' ? 'b' : 'a', change === 'model' ? 'n' : 'm', change === 'maxTokens' ? 64000 : 32000)
      }
      release({context:{contextWindow:256000}})
      assert.deepEqual(await pending, {status:'unavailable'})
    })
  }
})

test('registry 缺失时保留宿主兼容：逐一与宿主在边界前后的真实裁剪判定对照', async () => {
  const info = {context:{contextWindow:600000},defaultMaxTokens:20000}
  const f = setup({thresholdRatio:.63,headroomTokens:17000,retainRatio:.11,modelPolicies:[
    {provider:'B',model:'shared',thresholdRatio:.92,headroomTokens:75000,retainTokens:20000}
  ]}, info)
  try {
    for (const [provider,maxTokens,window,expected] of [
      ['A',undefined,600000,378000], ['B',160000,600000,365000], ['B',undefined,800000,705000]
    ]) {
      info.context.contextWindow = window
      f.select(provider,'shared',maxTokens)
      const before = f.pruned()
      assert.deepEqual(await f.read(provider,'shared'), {status:'ready',tokens:expected})
      assert.equal(f.pruned(),before,'只读取值时不应触发引擎裁剪')
      await f.step(expected - 1)
      assert.equal(f.pruned(),before)
      await f.step(expected)
      assert.equal(f.pruned(),before + 1)
    }
    assert.deepEqual(await f.read('A','shared'),{status:'unavailable'},'新选择还没有实际请求头时不能显示之前的路由')
    info.context.contextWindow=60000
    assert.deepEqual(await f.read('B','shared'),{status:'unavailable'},'预留已超过窗口')
  } finally { await f.ctx.fiber.dispose() }
})

test('关闭自动压缩、未知引擎、无有效保留预算、会话或路由不符时不返回虚构的阈值', async () => {
  const f = setup({auto:false},{})
  try {
    assert.deepEqual(await f.read('x','y'),{status:'disabled'})
    assert.equal(f.queries(),0)
    assert.deepEqual(await readSessionThreshold({compaction:{config:{auto:true}}},'s','x','y'),{status:'unavailable'})
    assert.deepEqual(await readSessionThreshold(null,'s','x','y'),{status:'unavailable'})
  } finally { await f.ctx.fiber.dispose() }
  const info = {context:{contextWindow:100000},defaultMaxTokens:10000}
  const f2 = setup({thresholdRatio:.55,headroomTokens:20000,retainTokens:58000}, info)
  try {
    assert.deepEqual(await f2.read('x','y'),{status:'unavailable'})
    assert.equal(f2.queries(),0)
    f2.select('x','y')
    assert.deepEqual(await f2.read('x','y'),{status:'unavailable'})
  } finally { await f2.ctx.fiber.dispose() }
})
