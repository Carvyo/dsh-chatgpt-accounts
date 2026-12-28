import assert from 'node:assert/strict'
import test from 'node:test'
import {chatThread} from '../chat-templates.js'
import {rpcInput} from '../adapter-rpc.js'

const message = (role, kind, text) => ({role, source:{kind}, content:[{type:'text', text}]})
function task(owner, sessionId = 'A') {
  const model = {id:'gpt-6.3-astra', window:872000, efforts:[{id:'high'}, {id:'ultra'}]}
  const request = {sessionId, provider:'local', model:model.id, reasoningEffort:'high', messages:[
    message('system','system-prompt','header'),
    message('user','agent-instructions','workspace instructions'),
    message('user','skill-catalog','skills'),
    message('user','user','private-'+sessionId),
    message('user','time-context','time-'+sessionId),
  ], tools:[{name:'search', description:'local', parameters:{type:'object', properties:{}}}]}
  const turn = {sessionId, workspace:'workspace', preset:'main', turn:1}
  return {owner, account:{id:'one'}, generation:1, model, request, turn, payload:rpcInput(request, model, turn, 1)}
}

// A peer represents one isolated Codex process. Only the router and synthetic RPC log span calls.
function harness() {
  const owner = {}, calls = []
  let parents = 0, forks = 0
  async function run(id, options = {}) {
    const args = task(owner, id)
    let notify
    const peer = {
      cwd:'work-'+id, modelStamp:'catalog',
      onNotification(fn) { notify = fn; return () => { notify = undefined } },
      async request(method, params) {
        calls.push({id, method, params})
        const reply = await options.rpc?.(method, params, notify)
        if (reply !== undefined) return reply
        if (method === 'thread/inject_items') return {}
        if (method === 'thread/unsubscribe') {
          notify('thread/closed', {threadId:params.threadId})
          return {status:'unsubscribed'}
        }
        const ephemeral = method === 'thread/fork'
        const threadId = ephemeral ? 'fork-'+ ++forks : method === 'thread/start' ? 'parent-'+ ++parents : params.threadId
        return {thread:{id:threadId, sessionId:threadId, ephemeral}, model:args.model.id}
      },
    }
    options.change?.(args, peer)
    try { return await chatThread(peer, args, options.signal ?? new AbortController().signal) }
    finally { assert.equal(notify, undefined) }
  }
  return {run, select:method => calls.filter(c => c.method === method).map(c => c.params),
    parentIds:() => calls.filter(c => c.method === 'thread/fork').map(c => c.params.threadId)}
}

test('独立会话共用固定父模板，历史、预算、工作区路径和调用内容不写入父线程', async () => {
  const h = harness()
  assert.deepEqual(await Promise.all(['A','B','C','D'].map(id => h.run(id))), ['fork-1','fork-2','fork-3','fork-4'])
  assert.equal(new Set(h.parentIds()).size, 1)
  assert.equal(h.select('thread/start').length, 1)
  assert.equal(h.select('thread/resume').length, 3)
  assert.equal(h.select('thread/unsubscribe').length, 4)
  assert.equal(h.select('thread/start')[0].config.thread_unload_delay_secs, 0)
  assert.equal(h.select('thread/inject_items').length, 1)
  assert.doesNotMatch(JSON.stringify(h.select('thread/inject_items')), /private-|workspace instructions|time-|skills/)
  assert.ok(h.select('thread/fork').every(f => f.ephemeral && f.experimentalPredictionMode))
})

test('共享域按登录代次、账号、工作区、预设、指令、模型、速度、权限与工具区分', async () => {
  const h = harness()
  await h.run('A')
  const changes = [
    a => a.account.id = 'two', a => a.generation++, a => a.request.provider = 'other',
    a => a.turn.workspace = 'other', a => a.turn.preset = 'other',
    a => a.request.messages[2].content[0].text += ' new',
    (a, peer) => peer.modelStamp = 'updated',
    a => a.payload.thread.config.model_context_window = 272000,
    a => a.payload.templateEffort = 'ultra', a => a.tier = 'priority',
    a => a.payload.thread.approvalPolicy = 'on-request',
    a => a.payload.thread.dynamicTools[0].tools[0].description = 'updated',
    a => a.owner = {},
  ]
  for (const change of changes) await h.run('B', {change})
  assert.equal(new Set(h.parentIds()).size, changes.length + 1)
  await h.run('C')
  assert.equal(h.parentIds()[0], h.parentIds().at(-1))
})

test('来源、工作区或稳定前缀不完整及辅助任务按原会话隔离', async () => {
  for (const change of [
    a => a.turn = undefined, a => a.turn.sessionId = 'another', a => a.turn.workspace = '',
    a => a.turn.preset = null, a => a.request.purpose = 'title', a => a.request.model = 'other',
    a => a.request.messages[1].source.kind = 'user', (a, peer) => peer.modelStamp = undefined,
    a => a.request.reasoningEffort = 'persistent',
  ]) {
    const h = harness()
    for (const session of ['A','B','B']) await h.run(session, {change})
    assert.deepEqual(h.parentIds(), ['parent-1','parent-2','parent-2'])
    assert.equal(h.select('thread/unsubscribe').length, 0)
  }
})

test('同键等待可独立取消，持有者和下一位仍然可以正常分叉', async () => {
  const h = harness(), started = Promise.withResolvers(), barrier = Promise.withResolvers()
  const first = h.run('A', {async rpc(method) {
    if (method === 'thread/start') { started.resolve(); await barrier.promise }
  }})
  await started.promise
  const abort = new AbortController()
  const second = h.run('B', {signal:abort.signal})
  const third = h.run('C')
  abort.abort()
  await assert.rejects(second,{name:'AbortError'})
  assert.equal(h.select('thread/start').length, 1)
  barrier.resolve()
  assert.deepEqual(await Promise.all([first,third]), ['fork-1','fork-2'])
  assert.deepEqual(h.parentIds(), ['parent-1','parent-1'])
})

test('首次创建失败不会污染等待者，重新创建后恢复复用', async () => {
  const h = harness()
  const first = h.run('A', {rpc(method) {
    if (method === 'thread/inject_items') throw new Error('fixture')
  }})
  const second = h.run('B')
  await assert.rejects(first)
  await second
  await h.run('C')
  assert.deepEqual(h.parentIds(), ['parent-2','parent-2'])
})

test('失效或写锁冲突可创建新父线程，其他恢复错误不能吞掉', async () => {
  const h = harness()
  await h.run('A')
  const fail = issue => ({rpc(method) {
    if (method === 'thread/resume') throw Object.assign(new Error(),{issue})
  }})
  await h.run('B',fail('thread_not_found'))
  await h.run('C',fail('thread_busy'))
  await assert.rejects(h.run('D',fail('stdio')))
  assert.deepEqual(h.parentIds(), ['parent-1','parent-2','parent-3'])
})

test('分叉返回父线程、持久分支或缺少会话身份时拒绝发送历史', async () => {
  for (const invalid of [{id:'parent-1'}, {sessionId:'parent-1'}, {ephemeral:false}, {sessionId:undefined}]) {
    const h = harness()
    await assert.rejects(h.run('A', {rpc(method) {
      if (method === 'thread/fork') return {thread:{id:'branch',sessionId:'branch',ephemeral:true,...invalid}}
    }}), {code:'INVALID_RESPONSE'})
    await h.run('B')
    assert.deepEqual(h.parentIds(), ['parent-1','parent-2'])
  }
})

test('释放失败或只收到别的线程的关闭事件时，当前分支可用，父线程不复用', async () => {
  const h = harness()
  await h.run('A', {rpc(method) {
    if (method === 'thread/unsubscribe') throw new Error('fixture')
  }})
  await h.run('B', {rpc(method, _, notify) {
    if (method === 'thread/unsubscribe') {
      notify('thread/closed',{threadId:'other'})
      return new Promise(() => {})
    }
  }})
  await h.run('C')
  assert.deepEqual(h.parentIds(), ['parent-1','parent-2','parent-3'])
})
