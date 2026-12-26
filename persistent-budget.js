import {createHash} from 'node:crypto'

// DSH 0.3 会在用户输入或工具结果之后以 user 角色追加宿主快照。保留这些消息，
// 仅在定位任务起点时跳过带有明确来源的快照，不按消息正文猜测。
function taskMessageIndex(messages, history) {
  let at = history.length - 1
  for (let i = messages.length - 1; i >= 0; i--) {
    const {role, source, content} = messages[i]
    // 转换器将每条含文本或图片的 user 消息对应到一个历史条目。
    if (role !== 'user' || !content.some(part => part.type === 'image' || (part.type === 'text' && part.text))) continue
    while (at >= 0 && (history[at].type !== 'message' || history[at].role !== 'user')) at--
    if (at < 0) return -1
    // 工具继续提示参与历史位置计算，但不会开启任务或重置预算。
    if (!messages[i].toolContinuation &&
        (source?.form !== 'snapshot' || !['runtime-context', 'time-context'].includes(source.kind))) return at
    at--
  }
  return -1
}

// Codex 每步都新开临时分支，DSH 同一轮却能在步骤之间送入通知、转发和用户补充。
// 保留首次预算的位置。历史被压缩或编辑后，以当前可见消息重新定位。
export function persistentTask(request, model, history, turn) {
  if (request.reasoningEffort !== 'persistent' || !request.sessionId || request.purpose) return
  function keyAt(at) {
    const hash = createHash('sha256').update(JSON.stringify([
      request.sessionId, request.provider, model.id, turn?.turn,
    ]))
    for (let i = 0; i <= at; i++) hash.update(JSON.stringify(history[i]))
    return hash.digest('hex')
  }
  const previous = turn?.anchor
  if (previous && previous.model === model.id && history[previous.at]?.role === 'user' &&
      previous.key === keyAt(previous.at)) return previous

  const at = taskMessageIndex(request.messages, history)
  const task = at < 0 ? undefined : {model: model.id, at, key: keyAt(at)}
  if (turn) turn.anchor = task
  return task
}

// 只在这个临时进程的模型副本中接管预算消息。正文、截止时间格式、时长和续期规则
// 仍取自当前账号目录。缺失或无法识别的格式交给官方组件原样处理。
export function persistentBudget(models, task, clocks, scope, now = Math.floor(Date.now() / 1000)) {
  if (!task) return
  const index = models.findIndex(m => m.slug === task.model)
  const model = models[index]
  const levels = model?.supported_reasoning_levels
  if (!Array.isArray(levels) || !levels.some(level => (level?.effort ?? level) === 'persistent')) return
  const messages = model.model_messages
  const budget = messages?.persistent_turn_budget
  if (!budget || typeof budget !== 'object') return
  const {instructions, deadline_template: template, budget_seconds: seconds, refresh_interval_seconds: interval} = budget
  if (typeof instructions !== 'string' || !instructions.trim() || typeof template !== 'string' ||
      !template.includes('{{ deadline }}') || !Number.isSafeInteger(seconds) || seconds <= 0 || seconds > 0xffffffff ||
      (interval != null && (!Number.isSafeInteger(interval) || interval < 0 || interval > 0xffffffff)) ||
      Object.keys(budget).some(k => !['instructions', 'deadline_template', 'budget_seconds', 'refresh_interval_seconds'].includes(k))) return
  // 只保留摘要和秒级起点。账号重新登录或预算规则改变后须重新计时。
  const key = createHash('sha256').update(JSON.stringify([scope, task.key, instructions, template, seconds, interval ?? 0])).digest('hex')
  let start = clocks.get(key)
  if (start === undefined || (interval > 0 && now - start >= interval)) start = now
  clocks.delete(key)
  clocks.set(key, start)
  if (clocks.size > 256) clocks.delete(clocks.keys().next().value)
  const deadline = new Date((start + seconds) * 1000).toISOString().slice(0, 19).replace('T', ' ') + ' UTC'
  const text = '<developer_instructions>' + instructions + '</developer_instructions>\n\n' +
    template.replaceAll('{{ deadline }}', deadline)
  const copy = {...messages}
  delete copy.persistent_turn_budget
  const next = models.slice()
  next[index] = {...model, model_messages: copy}
  return {models: next, item: {type: 'message', role: 'developer', content: [{type: 'input_text', text}]}}
}
