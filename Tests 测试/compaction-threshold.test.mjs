import test from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { createTestSession } from './session-fixture.mjs'
import { PersistedSessionDataService } from '@deepseek-ai/dsh-session-data-persisted'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import { readSessionThreshold } from '../compaction-threshold.js'
import { getDshRuntimeVersion } from '@deepseek-ai/dsh-app-boot'

const legacy = getDshRuntimeVersion().split('+')[0] === '0.4.0-alpha.1'

function setup(config, modelInfo, session = createTestSession('threshold-fixture')) {
  const ctx = new Context()
  const signal = new AbortController().signal
  let measured = 0, checks = 0, queries = 0
  ctx.provide('sessions', {get: id => id === session.id ? session : undefined})
  ctx.provide('llm', {resolveModelInfo: async () => {
    queries++
    return typeof modelInfo === 'function' ? modelInfo() : modelInfo
  }})
  // 新版达到阈值才枚举压缩范围。空列表避免生成真实摘要。
  ctx.provide('tokenMeter', {measure: () => ({
    totalTokens: measured,
    get nodes() { checks++; return [] },
  })})
  if (legacy) ctx.provide('toolResultPruner', {pruneSession: () => { checks++; measured = 0 }})
  new PersistedSessionDataService(ctx)
  new SessionProjectionRegistry(ctx)
  const engine = new BasicCompactionEngine(ctx, config)
  function select(provider, model, maxTokens, fromAdapter = false) {
    const config = {provider, model}
    if (maxTokens != null) config.maxTokens = maxTokens
    session.append('request/header', {header: {config, ...(fromAdapter && {adapterDefaults:{maxTokens:true}})}, reason: 'change'})
  }
  return {ctx,session,queries: () => queries,checks: () => checks,select,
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

test('有预设时只按该 Agent 的引擎读取 256k / 1M 窗口，对照真实自动压缩边界', async t => {
  const info = {context:{contextWindow:256000},defaultMaxTokens:32000}
  const {host, preset, agent, calls, read} = withPreset(t, info)
  assert.deepEqual(await read('account','model'), {status:'unavailable'}, '请求头尚未提交')
  host.select('account','model')
  for (const [window, expected] of [[256000,legacy ? 158464 : 223232], [1000000,legacy ? 800000 : 900000]]) {
    // rc.1 分别受 32768 余量和 90% 窗口比例限制。
    info.context.contextWindow = window
    const before = preset.checks()
    assert.deepEqual(await read('account','model'), {status:'ready',tokens:expected})
    assert.equal(preset.checks(), before, '只读查询不裁剪')
    await preset.step(expected - 1)
    assert.equal(preset.checks(), before)
    await preset.step(expected)
    assert.equal(preset.checks(), before + 1)
  }
  assert.ok(calls.some(([candidate, key]) => candidate === agent && key === 'compaction'))
  assert.equal(host.checks(), 0)
  assert.deepEqual(await read('account','pending-model'), {status:'unavailable'}, '未提交的切换目标不是精确读数')
})

test('切到 256K 时先显示预估，提交请求头后使用精确读数', async t => {
  const {host, read} = withPreset(t, {context:{contextWindow:256000}, defaultMaxTokens:32000})
  host.select('a','old',96000,true)
  assert.deepEqual(await read('a','small',true), {status:'preview',tokens:legacy ? 158464 : 223232})
  host.select('a','small',16000)
  assert.deepEqual(await read('a','small',true), {status:'ready',tokens:legacy ? 174464 : 223232})
})

test('切模型预估与真实 pre-step 一致，新版不从触发点扣除显式或默认输出上限', async t => {
  const {host, preset, read} = withPreset(t, {context:{contextWindow:256000}, defaultMaxTokens:32000})
  for (const [fromAdapter, threshold] of [[false,legacy ? 94464 : 223232], [true,legacy ? 158464 : 223232]]) {
    host.select('a','old',96000,fromAdapter)
    const before = preset.checks()
    assert.deepEqual(await read('b','new',true), {status:'preview',tokens:threshold})
    await preset.switchStep(threshold - 1, 'b', 'new')
    assert.equal(preset.checks(), before)
    const atLimit = preset.switchStep(threshold, 'b', 'new')
    if (legacy) await atLimit
    else await assert.rejects(atLimit, {code:'MODEL_SWITCH_COMPACTION_FAILED',message:/no safe compaction range/})
    assert.equal(preset.checks(), before + 1)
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
  for (const change of ['provider', 'model', 'maxTokens', 'adapterDefaults', 'session', 'agent', 'engine', 'retainTail', 'minSummaryTokens', 'summarizationProvider']) {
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
      } else if (['retainTail','minSummaryTokens','summarizationProvider'].includes(change)) {
        class BasicCompactionEngine {
          config = {...binding.engine.config, [change]:{
            retainTail:true, minSummaryTokens:8192, summarizationProvider:'another',
          }[change]}
        }
        binding.engine = new BasicCompactionEngine()
      } else {
        host.select(change === 'provider' ? 'b' : 'a', change === 'model' ? 'n' : 'm', change === 'maxTokens' ? 64000 : 32000)
      }
      release({context:{contextWindow:256000}})
      assert.deepEqual(await pending, {status:'unavailable'})
    })
  }
})

test('registry 缺失时保留宿主兼容：逐一与宿主在边界前后的真实压缩判定对照', async () => {
  const info = {context:{contextWindow:600000},defaultMaxTokens:20000}
  const f = setup({thresholdRatio:.63,headroomTokens:17000,retainRatio:.11,modelPolicies:[
    {provider:'B',model:'shared',thresholdRatio:.92,headroomTokens:75000,retainTokens:20000}
  ]}, info)
  try {
    for (const [provider,maxTokens,window,expected] of [
      ['A',undefined,600000,378000], ['B',160000,600000,legacy ? 365000 : 525000], ['B',undefined,800000,legacy ? 705000 : 725000]
    ]) {
      info.context.contextWindow = window
      f.select(provider,'shared',maxTokens)
      const before = f.checks()
      assert.deepEqual(await f.read(provider,'shared'), {status:'ready',tokens:expected})
      assert.equal(f.checks(),before,'只读取值时不应触发引擎裁剪')
      await f.step(expected - 1)
      assert.equal(f.checks(),before)
      await f.step(expected)
      assert.equal(f.checks(),before + 1)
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
  const f2 = setup({thresholdRatio:.55,headroomTokens:20000,retainTail:true,retainTokens:58000}, info)
  try {
    assert.deepEqual(await f2.read('x','y'),{status:'unavailable'})
    assert.equal(f2.queries(),0)
    f2.select('x','y')
    assert.deepEqual(await f2.read('x','y'),{status:'unavailable'})
  } finally { await f2.ctx.fiber.dispose() }
})

test('同模型摘要需要可用输出预算，独立摘要路由不受此限制', {skip:legacy}, async t => {
  const f = setup({thresholdRatio:.99, headroomTokens:20000, minSummaryTokens:15001,
    modelPolicies:[
      {provider:'a',model:'enough',minSummaryTokens:15000},
      {provider:'a',model:'external',summarizationProvider:'b',summarizationModel:'summary'},
    ]}, {context:{contextWindow:256000},defaultMaxTokens:64000})
  t.after(() => f.ctx.fiber.dispose())
  f.select('a','short')
  assert.deepEqual(await f.read('a','short'),{status:'unavailable'})
  await assert.rejects(f.step(236000), /minSummaryTokens/)
  for (const model of ['enough','external']) {
    f.select('a',model)
    assert.deepEqual(await f.read('a',model),{status:'ready',tokens:236000})
    const before = f.checks()
    await f.step(236000)
    assert.equal(f.checks(),before+1)
  }
})

test('只有启用按比例保留尾部时才需要扣除请求输出预算', {skip:legacy}, async t => {
  const f = setup({retainTail:true,retainRatio:.1,modelPolicies:[
    {provider:'a',model:'fixed',retainTokens:5000},
    {provider:'a',model:'off',retainTail:false,retainTokens:255000},
  ]}, {context:{contextWindow:256000},defaultMaxTokens:256000})
  t.after(() => f.ctx.fiber.dispose())
  f.select('a','ratio')
  assert.deepEqual(await f.read('a','ratio'),{status:'unavailable'})
  await assert.rejects(f.step(223232), /retainRatio/)
  for (const model of ['fixed','off']) {
    f.select('a',model)
    assert.deepEqual(await f.read('a',model),{status:'ready',tokens:223232})
    const before = f.checks()
    await f.step(223232)
    assert.equal(f.checks(),before+1)
  }
})
