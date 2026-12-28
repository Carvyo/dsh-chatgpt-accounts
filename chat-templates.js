import {createHash} from 'node:crypto'
import {LlmError} from '@deepseek-ai/dsh-llm'
import {requestRpc, rpcFailure} from './adapter-rpc.js'

// 只在同一账号管理器生命周期内索引由本插件创建的父线程，不扫描用户的 Codex 历史。
const owners = new WeakMap()
const capacity = 128
const closeTimeoutMs = 1200
const prefixKinds = ['system-prompt', 'agent-instructions', 'skill-catalog']
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')

// 工作区和预设只取自宿主事件。稳定消息参与分组，但连同用户历史都只在分叉后发送。
function sharedPrefix(request, turn) {
  if (request.model !== 'gpt-6.3-astra' || request.purpose != null || !request.provider ||
      !request.sessionId || request.sessionId !== turn?.sessionId ||
      typeof turn.workspace !== 'string' || !turn.workspace || typeof turn.preset !== 'string' || !turn.preset) return
  const prefix = request.messages.slice(0, prefixKinds.length)
  if (!prefixKinds.every((kind, i) => {
    const item = prefix[i]
    return item?.source?.kind === kind && item.role === (i ? 'user' : 'system') &&
      item.content.length && item.content.every(part => part.type === 'text' && typeof part.text === 'string')
  })) return
  return digest([turn.workspace, turn.preset, prefix.map(item => item.content),
    new Date().toDateString(), Intl.DateTimeFormat().resolvedOptions().timeZone])
}

// 每个键只串行准备父线程。排队方独立响应取消，不会关闭持有者的进程。
async function exclusive(locks, key, signal, run) {
  signal.throwIfAborted()
  let queue = locks.get(key)
  if (!queue) {
    queue = new Set()
    locks.set(key, queue)
  } else {
    const {promise, resolve, reject} = Promise.withResolvers()
    const cancel = () => { queue.delete(resolve); reject(signal.reason) }
    queue.add(resolve)
    signal.addEventListener('abort', cancel, {once:true})
    try { await promise } finally { signal.removeEventListener('abort', cancel) }
  }
  try {
    signal.throwIfAborted()
    return await run()
  } finally {
    const next = queue.values().next().value
    if (next) { queue.delete(next); next() }
    else locks.delete(key)
  }
}

// 分叉不会自行释放父线程的写锁。监听必须先于 RPC，且只认这个父线程的关闭通知。
// 释放超时或不支持时继续使用已确认的临时分支，但不把父线程交给下一次请求。
async function releaseParent(peer, threadId, signal) {
  const closed = Promise.withResolvers()
  const off = peer.onNotification((method, params) => {
    if (method === 'thread/closed' && params?.threadId === threadId) closed.resolve(true)
  })
  const interrupted = Promise.withResolvers()
  const stop = () => interrupted.resolve(false)
  signal.addEventListener('abort', stop, {once:true})
  const timer = setTimeout(stop, closeTimeoutMs)
  try {
    const response = peer.request('thread/unsubscribe', {threadId})
      .then(result => result?.status === 'notLoaded' || closed.promise, () => false)
    return await Promise.race([response, interrupted.promise])
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
    off()
  }
}

async function fork(peer, {payload, model}, signal, cache, key, shared) {
  signal.throwIfAborted()
  const {thread} = payload
  let templateId = cache.get(key)
  if (templateId) {
    cache.delete(key)
    try {
      const saved = await peer.request('thread/resume', {threadId: templateId, cwd: peer.cwd,
        excludeTurns: true, runtimeWorkspaceRoots: [], sandbox: 'read-only', approvalPolicy: 'never',
        model: model.id, config: thread.config, baseInstructions: thread.baseInstructions})
      if (saved.thread?.id !== templateId || (saved.model && saved.model !== model.id) ||
          (shared && saved.thread.sessionId !== templateId)) templateId = null
    } catch (error) {
      signal.throwIfAborted()
      if (error?.issue !== 'thread_not_found' && error?.issue !== 'thread_busy' && error?.status !== 404)
        throw rpcFailure(error, null, 'thread/resume')
      templateId = null
    }
  }
  if (!templateId) {
    signal.throwIfAborted()
    const source = await requestRpc(peer, 'thread/start', {...thread, cwd: peer.cwd})
    templateId = source?.thread?.id
    if (!templateId || (source.model && source.model !== model.id) || (shared && source.thread.sessionId !== templateId))
      throw new LlmError('Codex 未能启动所选模型。', 'UNKNOWN_MODEL')
    // 空模板尚未落盘，官方需要收到第一条固定说明才能创建临时分支。
    await requestRpc(peer, 'thread/inject_items', {threadId: templateId, items: [{type:'message', role:'developer',
      content:[{type:'input_text', text:'DeepSeek Harness supplies the conversation history for this request.'}]}]})
  }
  signal.throwIfAborted()
  const result = await requestRpc(peer, 'thread/fork', {threadId:templateId, ephemeral:true,
    experimentalPredictionMode:true, excludeTurns:true})
  const branch = result?.thread
  if (!branch?.id || branch.id === templateId || branch.ephemeral === false ||
      (shared && (branch.ephemeral !== true || !branch.sessionId || branch.sessionId === templateId)))
    throw new LlmError('Codex 未能确认独立的临时会话，已停止发送历史。', 'INVALID_RESPONSE')
  if (result.model && result.model !== model.id)
    throw new LlmError('Codex 未能创建使用所选模型的会话。', 'UNKNOWN_MODEL')
  signal.throwIfAborted()
  if (key && (!shared || await releaseParent(peer, templateId, signal))) {
    signal.throwIfAborted()
    cache.set(key, templateId)
    if (cache.size > capacity) cache.delete(cache.keys().next().value)
  }
  return branch.id
}

export function chatThread(peer, args, signal) {
  const {owner, account, generation, request, payload, tier, turn} = args
  if (!owners.has(owner)) owners.set(owner, {cache:new Map(), locks:new Map()})
  const {cache, locks} = owners.get(owner)
  const {thread, templateEffort} = payload
  const knownBudget = request.reasoningEffort !== 'persistent' || peer.persistentBudget
  const prefix = account.id && generation && peer.modelStamp && knownBudget && sharedPrefix(request, turn)
  if (!prefix) {
    // 保留原会话内普通档位的复用方式。没有会话编号的请求不复用父模板。
    const key = request.sessionId && digest([account.id, generation, request.sessionId, request.purpose ?? null, thread])
    if (templateEffort) thread.config.model_reasoning_effort = templateEffort
    return fork(peer, args, signal, cache, key, false)
  }
  // 共享键包含实际生效的配置（含权限、工具、窗口）、目录版本和本轮速度档位。
  if (templateEffort) thread.config.model_reasoning_effort = templateEffort
  thread.config.thread_unload_delay_secs = 0
  const key = digest([account.id, generation, request.provider, prefix, peer.modelStamp,
    request.reasoningEffort, tier ?? 'default', thread])
  return exclusive(locks, key, signal, () => fork(peer, args, signal, cache, key, true))
}
