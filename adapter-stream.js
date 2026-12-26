import {LlmError} from '@deepseek-ai/dsh-llm'
import {createHash} from 'node:crypto'
import {requestOf} from './Upstream 参考实现/lib/convert/harness.js'
import {prepareImages} from './Upstream 参考实现/lib/convert/images.js'
import {rpcInput, rpcFailure, outputBlocks, dshUsage} from './adapter-rpc.js'

const unapprovedItems = new Set(['commandExecution', 'fileChange', 'mcpToolCall', 'collabAgentToolCall',
  'subAgentActivity', 'webSearch', 'imageView', 'imageGeneration', 'contextCompaction'])
const templates = new WeakMap()
const usageWaitMs = 1200
const toolDeliveryQuietMs = 40
const nativeToolWaitMs = 60_000

async function requestRpc(peer, method, params, tier) {
  try { return await peer.request(method, params) }
  catch (error) {
    if (error?.name === 'AbortError') throw error
    throw rpcFailure(error, tier, method)
  }
}

async function chatThread(peer, payload, model, account, generation, request, owner, signal) {
  const key = createHash('sha256').update(JSON.stringify([account.id, generation,
    request.sessionId ?? null, request.purpose ?? null, payload.thread])).digest('hex')
  // 让模板与本次 turn/start 使用同一档位，避免每步末尾追加 configuration_update。
  // 普通档位仍能共用模板，持续模式的预算模板继续独立。
  if (payload.templateEffort) payload.thread.config.model_reasoning_effort = payload.templateEffort
  if (!templates.has(owner)) templates.set(owner, new Map())
  const cache = templates.get(owner)
  let templateId = cache.get(key)
  if (templateId) {
    try {
      // 冷启动后重新载入同一模板。仅保存固定说明及工具声明，用户消息全在临时分支内。
      const saved = await peer.request('thread/resume', {threadId: templateId, cwd: peer.cwd,
        excludeTurns: true, runtimeWorkspaceRoots: [], sandbox: 'read-only', approvalPolicy: 'never',
        model: model.id, config: payload.thread.config, baseInstructions: payload.thread.baseInstructions})
      if (saved.thread?.id !== templateId || saved.model && saved.model !== model.id) templateId = null
    } catch (error) {
      signal.throwIfAborted()
      if (error?.issue !== 'thread_not_found' && error?.status !== 404) throw rpcFailure(error, null, 'thread/resume')
      templateId = null
    }
    cache.delete(key)
  }
  if (!templateId) {
    const source = await requestRpc(peer, 'thread/start', {...payload.thread, cwd: peer.cwd})
    templateId = source?.thread?.id
    if (!templateId || source.model && source.model !== model.id)
      throw new LlmError('Codex 未能启动所选模型。', 'UNKNOWN_MODEL')
    // 空模板尚未落盘，官方需要收到第一条信息才能创建临时分支。
    await requestRpc(peer, 'thread/inject_items', {threadId: templateId, items: [{type:'message', role:'developer',
      content:[{type:'input_text', text:'DeepSeek Harness supplies the conversation history for this request.'}]}]})
  }
  cache.set(key, templateId)
  if (cache.size > 128) cache.delete(cache.keys().next().value)
  signal.throwIfAborted()
  // 官方在此模式关闭独立的自动压缩。DSH 自己的窗口和历史管理始终生效。
  const result = await requestRpc(peer, 'thread/fork', {threadId:templateId, ephemeral:true,
    experimentalPredictionMode:true, excludeTurns:true})
  if (!result?.thread?.id || result.model && result.model !== model.id)
    throw new LlmError('Codex 未能创建使用所选模型的会话。', 'UNKNOWN_MODEL')
  return result.thread.id
}

async function runTurn(peer, signal, args) {
  const {payload, request, model, tier, emit, onLimits, generation, afterClose} = args
  signal.throwIfAborted()
  // 先按持续档创建模板，预算只进临时分支，保留本轮首次确定的插入位置。
  if (payload.task && peer.persistentBudget) {
    payload.thread.config.model_reasoning_effort = 'persistent'
    payload.history.splice(payload.task.at, 0, peer.persistentBudget)
  }
  const threadId = await chatThread(peer, payload, model, args.account, generation, request, args.owner, signal)
  if (payload.history.length) await requestRpc(peer, 'thread/inject_items', {threadId, items: payload.history})
  signal.throwIfAborted()
  const terminal = Promise.withResolvers()
  // 事件可能早于 turn/start 的响应到达；先接上监听，再启动模型。
  let turnId, settled = false, hasTools = false, deadline, delivery, usage
  const earlyUsage = new Map()
  const earlyBatch = []
  const expected = new Set(), delivered = new Set()
  let batchReady = false, samplingEnded = false
  const blocks = outputBlocks(emit)
  function finish(reason) {
    if (settled) return
    settled = true
    terminal.resolve(reason)
  }
  function fail(error) { finish({error}) }
  function abort() { fail(signal.reason ?? new DOMException('Aborted', 'AbortError')) }
  function invalidTool() { return new LlmError('此工具未获当前 DSH 会话授权。', 'UNSUPPORTED_OPTION') }
  function scheduleToolDelivery() {
    if (settled) return
    if (peer.supportsToolBatchBoundary) {
      if (!hasTools && !batchReady && expected.size === 0) return
      const receivedAll = expected.size === delivered.size && [...expected].every(id => delivered.has(id))
      if (batchReady && hasTools && receivedAll) { finish({kind: 'tool-calls'}); return }
      // 第一份工具出现后，模型还可能继续生成很长的参数。不要对仍在采样的模型设置额外超时。
      if (!batchReady && !samplingEnded) return
      // 只有采样或整批工具已经结束，才为本机管道迟迟未完成交付设置保护。
      clearTimeout(deadline)
      deadline = setTimeout(() => {
        if (hasTools && [...expected].every(id => delivered.has(id))) finish({kind: 'tool-calls'})
        else fail(new LlmError('内置 Codex 未送达本轮的全部工具调用。', 'INVALID_RESPONSE'))
      }, nativeToolWaitMs)
      return
    }
    if (!hasTools) return
    // 组件在工具等待结束后才发 thread/tokenUsage；其早期采样事件走另一条本机管道。
    // 两条管道的顺序可能不同。收到计数后留出同批并行工具到达的时间。
    deadline ??= setTimeout(() => finish({kind: 'tool-calls'}), usageWaitMs)
    if (usage) {
      clearTimeout(delivery)
      delivery = setTimeout(() => finish({kind: 'tool-calls'}), toolDeliveryQuietMs)
    }
  }
  function recordBatch(method, params) {
    if (method === 'dsh/toolBatchReady') batchReady = true
    else if (typeof params.callId === 'string') expected.add(params.callId)
    scheduleToolDelivery()
  }
  // 两个本机通道报告同一次采样，明细可能分开到达。只在输入输出总数一致时补缺。
  function reconcileUsage(previous, sample) {
    if (!sample) return previous
    if (!previous || previous.inputTokens !== sample.inputTokens || previous.outputTokens !== sample.outputTokens) return sample
    const merged = { ...sample }
    for (const key of ['cachedInputTokens', 'cacheWriteInputTokens', 'reasoningOutputTokens', 'totalTokens']) {
      if (merged[key] == null && previous[key] != null) merged[key] = previous[key]
    }
    return dshUsage(merged) ? merged : sample
  }
  function recordUsage(sample, sampleTurn, completed = false) {
    if (!dshUsage(sample)) return
    const field = completed ? 'completed' : 'snapshot'
    if (sampleTurn && !turnId) {
      if (earlyUsage.size >= 8 && !earlyUsage.has(sampleTurn)) return
      const pending = earlyUsage.get(sampleTurn) ?? {}
      pending[field] = reconcileUsage(pending[field], sample)
      earlyUsage.set(sampleTurn, pending)
      return
    }
    usage ??= {}
    usage[field] = reconcileUsage(usage[field], sample)
    scheduleToolDelivery()
  }
  const offNotice = peer.onNotification((method, params) => {
    if (settled || !params) return
    if (method === 'account/rateLimits/updated') { onLimits(params); return }
    if (params.threadId !== threadId || turnId && (params.turnId ?? params.turn?.id) && (params.turnId ?? params.turn.id) !== turnId) return
    switch (method) {
      case 'item/agentMessage/delta': blocks.text(params.itemId, 'text', params.delta); break
      case 'item/reasoning/summaryTextDelta': blocks.text(params.itemId, 'reasoning', params.delta); break
      case 'item/completed': blocks.completed(params.item); break
      case 'item/started':
        if (unapprovedItems.has(params.item?.type)) fail(invalidTool())
        break
      case 'thread/tokenUsage/updated': recordUsage(params.tokenUsage?.last, params.turnId); break
      case 'dsh/responseUsage':
        samplingEnded = true
        recordUsage(params.tokenUsage, params.turnId, true)
        break
      case 'dsh/toolReceived':
      case 'dsh/toolBatchReady':
        if (!params.turnId) break
        if (turnId) recordBatch(method, params)
        else earlyBatch.push([method, params])
        break
      case 'model/rerouted': fail(new LlmError('服务端切换了本次请求的模型，请重新选择模型。', 'UNKNOWN_MODEL')); break
      case 'error':
        if (!params.willRetry) fail(rpcFailure(params.error, tier, 'turn/stream'))
        break
      case 'turn/completed':
        for (const item of params.turn?.items ?? []) blocks.completed(item)
        if (params.turn?.status === 'completed') finish({kind: hasTools ? 'tool-calls' : 'stop'})
        else if (params.turn?.status === 'interrupted') fail(new LlmError('Codex 已中断此轮对话。', 'INTERRUPTED'))
        else fail(rpcFailure(params.turn?.error, tier, 'turn/stream'))
        break
    }
  })
  const offRequest = peer.onRequest((method, params) => {
    if (method !== 'item/tool/call' || params?.threadId !== threadId || turnId && turnId !== params.turnId ||
        params.namespace !== 'dsh' || !payload.toolNames.has(params.tool) || typeof params.callId !== 'string' || !params.callId) {
      const err = invalidTool()
      fail(err)
      throw err
    }
    if (!settled) {
      blocks.call({...params, tool: payload.toolNames.get(params.tool)})
      hasTools = true
      delivered.add(params.callId)
      scheduleToolDelivery()
    }
    // 在隔离进程关闭前不回复，避免 Codex 误以为工具已经执行，擅自开启下一轮推理。
    return afterClose.then(() => ({contentItems: [], success: false}))
  })
  signal.addEventListener('abort', abort, {once: true})
  try {
    signal.throwIfAborted()
    const response = await requestRpc(peer, 'turn/start', {threadId, input: payload.input, environments: [],
      ...(request.reasoningEffort ? {effort: request.reasoningEffort} : {}),
      serviceTierForTurn: tier ?? 'default',
      ...(model.includeSummary ? {summary: 'auto'} : {}),
    }, tier)
    turnId = response?.turn?.id
    if (!turnId) throw new LlmError('Codex 未返回本轮会话编号。', 'INVALID_RESPONSE')
    if (earlyUsage.has(turnId)) {
      const pending = earlyUsage.get(turnId)
      usage = {completed:reconcileUsage(usage?.completed, pending.completed), snapshot:reconcileUsage(usage?.snapshot, pending.snapshot)}
    }
    for (const [method, params] of earlyBatch) if (params.turnId === turnId) recordBatch(method, params)
    scheduleToolDelivery()
    const result = await terminal.promise
    signal.throwIfAborted()
    const reported = dshUsage(reconcileUsage(usage?.snapshot, usage?.completed))
    if (result.error) {
      // 失败回合的线程快照可能沿用旧计数或全零占位，必须已有该次模型采样的完成账单。
      if (!usage?.completed) throw result.error
      // 返回工作结果，以便账号连接先完成原有的身份复核。复核失败时整份用量随结果丢弃。
      return {error: result.error, usage: reported}
    }
    blocks.endAll()
    const {afterToolV1} = payload
    const finish = {type: 'finish', reason: result, ...(result.kind === 'tool-calls' || afterToolV1 ? {
      replayState: {response: {accountGeneration: generation, ...(afterToolV1 && {afterToolV1})}},
    } : {})}
    return {finish, usage: reported}
  } finally {
    clearTimeout(deadline)
    clearTimeout(delivery)
    offNotice()
    offRequest()
    signal.removeEventListener('abort', abort)
    blocks.endAll()
  }
}

export async function* streamAccount(ctx, services, account, model, options) {
  const {accounts, isFast, observeUsage, onFastRejected} = services
  const {sessionId} = options
  const local = new AbortController()
  const signal = options.signal ? AbortSignal.any([options.signal, local.signal]) : local.signal
  signal.throwIfAborted()
  const generation = account.quotaGeneration ?? accounts.replayScope(account.id)
  const tier = sessionId && isFast?.(sessionId, account.id, model.id) ? model.fastTier : null
  const request = await prepareImages(requestOf({...options, signal}), {
    resolveModel: async () => model, resolveAttachments: () => ctx.get('attachments'),
  })
  const payload = rpcInput(request, model, services.persistentTurn?.(options), generation)
  const queue = [], writes = new Set()
  let wake, ended = false, failure
  function emit(chunk) { queue.push(chunk); wake?.() }
  function track(save) {
    const pending = Promise.resolve().then(save).catch(() => {})
    writes.add(pending)
    pending.then(() => writes.delete(pending))
  }
  const closed = Promise.withResolvers()
  const run = async () => {
    try {
      const {finish, usage, error} = await accounts.withChatPeer(account.id, generation, signal, (peer, bound) =>
        runTurn(peer, bound, {payload, request, model, tier, emit, generation, account, owner: accounts, afterClose: closed.promise,
          onLimits: params => track(() => accounts.recordRateLimits?.(account.id, params, generation)),
        }), payload.task, model.id)
      signal.throwIfAborted()
      if (usage) {
        observeUsage?.(account.id, sessionId, usage)
        emit({type: 'usage', usage})
      }
      if (error) throw error
      track(() => accounts.recordAccepted?.(account.id, generation))
      await Promise.allSettled(writes)
      signal.throwIfAborted()
      emit(finish)
    } catch (error) {
      failure = signal.aborted ? signal.reason : error instanceof LlmError || error?.name === 'AbortError' ? error : rpcFailure(error, tier)
      if (failure?.code === 'ACCOUNT_QUOTA') track(() => accounts.recordLimit?.(account.id, generation))
      if (tier && failure?.code === 'UNSUPPORTED_OPTION' && /快速模式/.test(failure.message)) onFastRejected?.(account.id, model.id)
      await Promise.allSettled(writes)
    } finally {
      closed.resolve()
      ended = true
      wake?.()
    }
  }
  const running = run()
  try {
    for (;;) {
      while (queue.length) {
        const batch = queue.splice(0)
        for (const chunk of batch) { signal.throwIfAborted(); yield chunk }
      }
      if (ended) break
      await new Promise(resolve => { wake = resolve })
      wake = undefined
    }
    if (failure) throw failure
  } finally {
    local.abort()
    await running
  }
}
