import assert from 'node:assert/strict'
import test from 'node:test'
import {rpcInput} from '../adapter-rpc.js'
import {persistentBudget} from '../persistent-budget.js'

const model = {id: 'gpt-6.3-astra'}
const policy = {instructions: 'Keep working.', deadline_template: 'Due {{ deadline }}',
  budget_seconds: 86400, refresh_interval_seconds: 43200}
const catalog = (budget = policy) => [{slug: 'other'}, {slug: model.id, supported_reasoning_levels: [{effort: 'persistent'}],
  model_messages: {persistent_instructions: 'Keep.', persistent_turn_budget: budget}}]
const user = text => ({role: 'user', content: [{type: 'text', text}]})
const task = user('fixture-private-question')
const system = {role: 'system', content: [{type: 'text', text: 'Fixture system.'}]}
const tool = {role: 'assistant', content: [{type: 'tool-call', id: '1', name: 'echo', arguments: '{}'}]}
const result = {role: 'tool', toolCallId: '1', content: [{type: 'text', text: 'fixture-result'}]}
const options = {model: model.id, reasoningEffort: 'persistent', sessionId: 'fixture-private-session', messages: [system, task]}
const start = rpcInput(options, model).task
const time = Date.UTC(2026, 11, 12, 0, 0, 0) / 1000
function render(clocks, delta, task = start, scope = 'first', budget = policy) {
  return persistentBudget(catalog(budget), task, clocks, scope, time + delta).item.content[0].text
}

test('持续任务在取走尾部用户输入前定位，追加工具和结果不改变计时键', () => {
  const first = rpcInput(options, model)
  assert.equal(first.task.at, first.history.length)
  assert.equal(first.input[0].text, task.content[0].text)
  const more = rpcInput({...options, messages: [...options.messages, tool, result]}, model)
  assert.deepEqual(more.task, first.task)
  assert.equal(more.history[more.task.at].role, 'user')
  assert.equal(more.history.at(-1).output, 'fixture-result')
  assert.match(start.key, /^[0-9a-f]{64}$/)
  assert.doesNotMatch(JSON.stringify(start), /fixture-private/)
})

test('DSH 0.3 追加时间和运行环境快照不会重置持续任务，也不会隐藏真实用户输入', () => {
  const snapshot = (kind, value) => ({...user(value), source: {kind, form: 'snapshot'}})
  const runtime = snapshot('runtime-context', 'runtime')
  const time = snapshot('time-context', 'time 1')
  const first = rpcInput({...options, messages: [system, task, runtime, time]}, model)
  const next = rpcInput({...options, messages: [system, task, runtime, time, tool, result,
    snapshot('time-context', 'time 2'), user('')]}, model)
  assert.deepEqual(first.task, start)
  assert.deepEqual(next.task, start)
  assert.equal(first.input[0].text, 'time 1')
  assert.equal(next.input[0].text, 'time 2')
  assert.equal(next.history[start.at + 1].content[0].text, 'runtime')
  assert.equal(rpcInput({...options, messages: [system, runtime, time]}, model).task, undefined)
  const manual = rpcInput({...options, messages: [system, task, runtime, time, tool, result, user('time 2')]}, model)
  assert.notEqual(manual.task.key, start.key)
})

test('新用户、同文追问、编辑历史、切换会话、模型或登录目录均隔离', () => {
  const clocks = new Map()
  const original = render(clocks, 0)
  for (const input of [
    {...options, messages: [system, user('other')]},
    {...options, messages: [system, task, tool, result, task]},
    {...options, messages: [task]},
    {...options, sessionId: 'other'},
  ]) {
    const other = rpcInput(input, model).task
    assert.notEqual(other.key, start.key)
    assert.notEqual(render(clocks, 5, other), original)
  }
  assert.notEqual(rpcInput(options, {id: 'other'}).task.key, start.key)
  assert.notEqual(render(clocks, 5, start, 'new-login'), original)
  assert.equal(render(clocks, 10), original)
  for (const [key, value] of clocks) {
    assert.match(key, /^[0-9a-f]{64}$/)
    assert.ok(Number.isSafeInteger(value))
  }
})

test('同轮接收电脑通知、转发、任务结果和用户补充时，完整历史按原顺序保留且预算不移动', () => {
  const turn = {turn: 613}, clocks = new Map()
  const messages = [...options.messages]
  const first = rpcInput({...options, messages}, model, turn).task
  const deadline = render(clocks, 0, first)
  for (const [kind, form] of [['cua-activity','notice'], ['agent-message','relay'], ['subagent-settled','notice'],
    ['tool-jobs','notice'], ['user'], ['future-event','notice']]) {
    messages.push(tool, result, {...user(kind), source: {kind, form}})
    const payload = rpcInput({...options, messages}, model, turn)
    assert.deepEqual(payload.task, first)
    assert.equal(render(clocks, messages.length, payload.task), deadline)
    assert.equal(payload.input[0].text, kind)
    assert.equal(payload.history[first.at].content[0].text, task.content[0].text)
    assert.equal(payload.history.at(-1).output, 'fixture-result')
  }
  assert.doesNotMatch(JSON.stringify(turn), /fixture-private|fixture-result|future-event/)
  assert.notEqual(rpcInput({...options, messages}, model, {turn: 614}).task.key, first.key)
  assert.notEqual(rpcInput(options, model, {turn: 614}).task.key, first.key)
})

test('同轮历史重写、裁剪和模型变更重新定位，辅助请求与 Ultra 不污染原任务', () => {
  const turn = {turn: 11}
  const original = rpcInput(options, model, turn).task
  const more = [...options.messages, tool, result, user('mid-turn')]
  for (const change of [{reasoningEffort:'ultra'}, {purpose:'compaction'}, {sessionId:undefined}]) {
    assert.equal(rpcInput({...options, messages: more, ...change}, model, turn).task, undefined)
  }
  assert.deepEqual(rpcInput({...options, messages:more}, model, turn).task, original)
  const edited = rpcInput({...options, messages:[user('edited'), ...more.slice(1)]}, model, turn).task
  assert.notEqual(edited.key, original.key)
  assert.equal(edited.at, more.length-1)
  const smaller = rpcInput({...options, messages:[user('summary')]}, model, turn).task
  assert.equal(smaller.at, 0)
  assert.notEqual(smaller.key, edited.key)
  assert.notEqual(rpcInput({...options, messages:[user('summary')]}, {id:'other'}, turn).task.key, smaller.key)
  assert.equal(rpcInput({...options, messages:[system, tool, result]}, model, turn).task, undefined)
  assert.equal(turn.anchor, undefined)
})

test('仅当前聊天进程的目标模型副本移除自动预算，原始目录和其余字段完整', () => {
  const models = catalog(), original = structuredClone(models)
  const next = persistentBudget(models, start, new Map(), 'first', time)
  assert.deepEqual(models, original)
  assert.equal(next.models[0], models[0])
  assert.deepEqual(next.models[1].model_messages, {persistent_instructions: 'Keep.'})
  assert.deepEqual(next.item, {type: 'message', role: 'developer', content: [{type: 'input_text',
    text: '<developer_instructions>Keep working.</developer_instructions>\n\nDue 2026-12-13 00:00:00 UTC'}]})
})

test('按目录指定的间隔在首个到期请求续期，刷新模型目录不重置同一预算', () => {
  const clocks = new Map()
  const original = render(clocks, 0)
  const reordered = Object.fromEntries(Object.entries(policy).reverse())
  assert.equal(render(clocks, 43199, start, 'first', reordered), original)
  assert.match(render(clocks, 43200), /2026-12-13 12:00:00 UTC$/)
  assert.match(render(clocks, 86399), /2026-12-13 12:00:00 UTC$/)
  assert.match(render(clocks, 86410), /2026-12-14 00:00:10 UTC$/)
  assert.match(render(clocks, 86420, start, 'first', {...policy, budget_seconds: 60}), /2026-12-13 00:01:20 UTC$/)
})

test('缺省、空值和零续期间隔固定截止时间', () => {
  for (const interval of [null, 0, undefined]) {
    const budget = {...policy, refresh_interval_seconds: interval}
    if (interval === undefined) delete budget.refresh_interval_seconds
    const clocks = new Map()
    const initial = render(clocks, 0, start, 'first', budget)
    assert.equal(render(clocks, 90000, start, 'first', budget), initial)
  }
})

test('Ultra、辅助调用、缺会话及无用户历史都沿用原版组件处理', () => {
  for (const patch of [{reasoningEffort: 'ultra'}, {reasoningEffort: undefined}, {sessionId: undefined},
    {purpose: 'compaction'}, {purpose: 'auto-review'}, {messages: [system, tool, result]}]) {
    const payload = rpcInput({...options, ...patch}, model)
    assert.equal(payload.task, undefined)
    assert.equal(payload.thread.config.model_reasoning_effort, undefined)
    assert.equal(persistentBudget(catalog(), payload.task, new Map(), 'first', time), undefined)
  }
})

test('缺模型、未声明持续档、未知格式和异常时间字段均不接管预算', () => {
  const clocks = new Map()
  const models = catalog()
  for (const rows of [[], [{slug: model.id}], [{...models[1], supported_reasoning_levels: ['high']}],
    [{...models[1], model_messages: {}}], catalog(null),
    ...[{instructions: ''}, {deadline_template: 'unknown'}, {budget_seconds: -1}, {budget_seconds: 2 ** 32},
      {refresh_interval_seconds: 0.5}, {refresh_interval_seconds: -1}, {new_setting: 'other'}].map(change=>catalog({...policy, ...change}))]) {
    assert.equal(persistentBudget(rows, start, clocks, 'first', time), undefined)
  }
  assert.equal(clocks.size, 0)
})

test('计时表只保留最近使用的 256 个任务，淘汰后按新任务初始化', () => {
  const clocks = new Map()
  const initial = render(clocks, 0)
  for (let n = 1; n < 256; n++) render(clocks, n, start, 'branch-' + n)
  assert.equal(render(clocks, 300), initial)
  render(clocks, 301, start, 'branch-256')
  assert.equal(clocks.size, 256)
  assert.equal(render(clocks, 302), initial)
  assert.match(render(clocks, 303, start, 'branch-1'), /00:05:03 UTC$/)
})
