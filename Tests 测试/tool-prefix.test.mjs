import assert from 'node:assert/strict'
import test from 'node:test'
import {rpcInput} from '../adapter-rpc.js'
import {requestOf} from '../Upstream 参考实现/lib/convert/harness.js'

const model = 'gpt-6.3-astra', provider = 'chatgpt-fixture', generation = 'fixture-generation'
const text = text => ({type: 'text', text})
const user = (s, source) => ({role: 'user', source, content: [text(s)]})
const result = id => ({role: 'tool', toolCallId: id, content: [text('out-' + id)]})
const call = id => ({type: 'tool-call', id, name: 'echo', arguments: '{}'})
const answer = (content, afterToolV1, extra) => ({
  role: 'assistant', content, source: {kind: 'model', provider, model,
    replayState: {response: {accountGeneration: generation, afterToolV1}}, ...extra},
})
function send(messages, options = {}, turn) {
  const request = requestOf({sessionId: 'fixture', model, provider, messages, reasoningEffort: 'high', ...options})
  return rpcInput(request, {id: request.model}, turn, generation)
}
const first = [user('task'), answer([call('a'), call('b')]), result('a'), result('b')]
const next = [...first, answer([call('c')], 'b'), result('c')]
const users = payload => payload.history.filter(item => item.role === 'user').map(item => item.content[0].text)

test('Astra 多工具只续接一次，逐步重放连同上一步的输入，正常结束后新轮次仍保留前缀', () => {
  const before = structuredClone(next)
  const a = send(first), b = send(next)
  const prompt = a.input[0].text
  assert.equal(a.afterToolV1, 'b')
  assert.equal(b.afterToolV1, 'c')
  assert.deepEqual(b.history.slice(0, a.history.length), a.history)
  assert.deepEqual(users(b), ['task', prompt])
  const done = send([...next, answer([text('finished')], 'c'), user('new request')])
  assert.deepEqual(done.history.slice(0, b.history.length), b.history)
  assert.deepEqual(users(done), ['task', prompt, prompt])
  assert.equal(done.input[0].text, 'new request')
  assert.equal(done.afterToolV1, undefined)
  assert.deepEqual(done.history.filter(m => m.type === 'function_call_output').map(m => m.output),
    ['out-a', 'out-b', 'out-c'])
  assert.deepEqual(next, before)
})

test('旧包、其他来源、错位结果和没有回放标记的历史均不补发提示', () => {
  for (const extra of [{replayState: undefined}, {model: 'other'}, {kind: 'other'}, {provider: 'other'},
    {replayState: {response: {accountGeneration: 'old', afterToolV1: 'b'}}}]) {
    assert.deepEqual(users(send([...first, answer([call('c')], 'b', extra), result('c')])), ['task'])
  }
  assert.deepEqual(users(send([...first, answer([call('c')], 'a'), result('c')])), ['task'])
  const edited = [...first, user('supplement'), answer([call('c')], 'b'), result('c')]
  assert.deepEqual(users(send(edited)), ['task', 'supplement'])
  for (const overrides of [{sessionId: undefined}, {purpose: 'title'}, {model: 'other'}]) {
    const p = send(next, overrides)
    assert.equal(p.afterToolV1, undefined)
    assert.deepEqual(users(p), ['task'])
  }
})

test('真实用户补充、转发和快照各自独立，即使内容和继续提示完全一样', () => {
  const prompt = send(first).input[0].text
  for (const source of [{kind: 'user'}, {kind: 'agent-message', form: 'relay'}, {kind: 'time-context', form: 'snapshot'}]) {
    const messages = [...next, user(prompt, source)]
    const p = send(messages)
    assert.equal(p.input[0].text, prompt)
    assert.equal(p.afterToolV1, undefined)
    const again = send([...messages, answer([call('d')]), result('d')])
    assert.deepEqual(users(again), ['task', prompt, prompt])
    assert.equal(again.afterToolV1, 'd')
  }
})

test('持续预算不绑定到工具提示，丢失内存锚点后仍选择原任务，下一轮正确定位', () => {
  const persistent = {reasoningEffort: 'persistent'}
  const turn = {turn: 1}
  const a = send(first, persistent, turn)
  assert.deepEqual(send(next, persistent, turn).task, a.task)
  assert.deepEqual(send(next, persistent, {turn: 1}).task, a.task)
  const snapshot = user('time', {kind: 'time-context', form: 'snapshot'})
  assert.deepEqual(send([...next, snapshot], persistent, {turn: 1}).task, a.task)
  const newer = send([...next, answer([text('done')], 'c'), user('second'), snapshot], persistent, {turn: 2})
  assert.equal(newer.history[newer.task.at].content[0].text, 'second')
  assert.notEqual(newer.task.key, a.task.key)
})

test('模板只预设目录已列出的 Astra 普通档位，持续档和后台请求沿用原流程', () => {
  const meta = {id: model, efforts: [{id: 'high'}, {id: 'xhigh'}, {id: 'persistent'}]}
  const build = (reasoningEffort, opts) => rpcInput(requestOf({
    provider, model, sessionId: 'fixture', messages: first, reasoningEffort, ...opts,
  }), meta, undefined, generation)
  assert.equal(build('high').templateEffort, 'high')
  assert.equal(build('xhigh').templateEffort, 'xhigh')
  assert.deepEqual(build('high').thread, build('xhigh').thread)
  for (const level of [undefined, 'unknown', 'persistent']) assert.equal(build(level).templateEffort, undefined)
  assert.equal(build('high', {purpose: 'summary'}).templateEffort, undefined)
})
