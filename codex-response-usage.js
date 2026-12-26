// 固定版官方组件在上游 response.completed 到达时发出这个 OTel 事件，早于工具等待。
// 每个聊天进程的标准错误管道只在内存中读取。只转交关联标识、工具批次结束及计数。
const eventName = /"event\.name"\s*:\s*"codex\.sse_event"/
const eventKind = /"event\.kind"\s*:\s*"response\.completed"/
const toolReceipt = /"event\.name"\s*:\s*"codex\.tool_call_received"/
const toolBoundary = /"name"\s*:\s*"codex\.tool_blocking"/
const maxLine = 32 * 1024
const isId = value => typeof value === 'string' && value.length > 0 && value.length <= 512

function count(raw) {
  const value = typeof raw === 'string' && /^\d{1,16}$/.test(raw) ? Number(raw) : raw
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function readEvent(line, receive, batch) {
  if (!(eventName.test(line) && eventKind.test(line)) && !toolReceipt.test(line) && !toolBoundary.test(line)) return
  let event
  try { event = JSON.parse(line) } catch { return }
  const fields = event?.fields
  if (event?.span?.name === 'codex.tool_blocking' && event.span['codex.turn.phase'] === 'tool_blocking' &&
      event.target === 'codex_core::session::turn' && fields?.message === 'new') {
    const threadId = event.span['conversation.id'], turnId = event.span['turn.id']
    if (isId(threadId) && isId(turnId)) batch?.('dsh/toolBatchReady', {threadId, turnId})
    return
  }
  if (event?.target === 'codex_otel.trace_safe' && fields?.['event.name'] === 'codex.tool_call_received') {
    const threadId = fields['conversation.id'], turnId = fields.turn_id, callId = fields.call_id
    if (fields.tool_source === 'direct' && fields.tool_namespace === 'dsh' && [threadId, turnId, callId].every(isId))
      batch?.('dsh/toolReceived', {threadId, turnId, callId})
    return
  }
  if (event?.target !== 'codex_otel.trace_safe' || fields?.['event.name'] !== 'codex.sse_event' ||
      fields['event.kind'] !== 'response.completed') return
  const threadId = fields['conversation.id']
  if (typeof threadId !== 'string' || !threadId || threadId.length > 128) return
  const tokenUsage = {}
  // 0.173.0 的 sse_event_completed 将上游 usage.total_tokens 写在 tool_token_count 中。
  for (const [source, name] of [['input_token_count', 'inputTokens'], ['output_token_count', 'outputTokens'],
    ['tool_token_count', 'totalTokens'], ['cached_token_count', 'cachedInputTokens'],
    ['cache_write_token_count', 'cacheWriteInputTokens'], ['reasoning_token_count', 'reasoningOutputTokens']]) {
    if (fields[source] == null) continue
    const value = count(fields[source])
    if (value == null) return
    tokenUsage[name] = value
  }
  if (tokenUsage.inputTokens == null || tokenUsage.outputTokens == null) return
  receive({threadId, tokenUsage})
}

export function listenForResponseUsage(stream, receive, batch) {
  // 超长或无法解析的诊断行只丢本行，避免影响后续计数或阻塞聊天。
  let parts = [], size = 0
  stream.on('data', chunk => {
    let start = 0
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start)
      const fragment = chunk.subarray(start, end < 0 ? chunk.length : end)
      size += fragment.length
      if (size <= maxLine) parts.push(fragment)
      else parts.length = 0
      if (end < 0) break
      if (size <= maxLine) {
        readEvent(Buffer.concat(parts, size).toString('utf8'), receive, batch)
      }
      start = end + 1
      size = 0
      parts = []
    }
  })
}
