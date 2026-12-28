import {createHash} from 'node:crypto'
import {LlmError} from '@deepseek-ai/dsh-llm'
import {toResponsesBody} from './Upstream 参考实现/lib/convert/request.js'
import {persistentTask} from './persistent-budget.js'
import {modelToolParameters} from './adapter-tool-schema.js'

// 聊天进程只接受 DSH 提供的工具。生图组件由 DSH 的工具执行器单独启动。
const disabledFeatures = [
  'shell_tool', 'unified_exec', 'apply_patch_freeform', 'view_image', 'computer_use',
  'browser_use', 'in_app_browser', 'code_mode', 'code_mode_only', 'js_repl', 'multi_agent', 'multi_agent_v2',
  'apps', 'plugins', 'hooks', 'plugin_hooks', 'web_search', 'web_search_request',
  'standalone_web_search', 'search_tool', 'tool_search', 'tool_suggest', 'image_generation',
  'imagegenext', 'memory_tool', 'memories', 'goals', 'sleep_tool', 'request_permissions_tool',
  'default_mode_request_user_input', 'skill_search', 'remote_plugin', 'personality',
  'deferred_executor', 'current_time_reminder', 'send_message_to_user_async', 'token_budget',
  'multi_env_copy_file', 'agent_message_board', 'async_compaction',
]
const features = {...Object.fromEntries(disabledFeatures.map(key => [key, false])), skip_host_skill_discovery: true}
const instructions = 'Respond to the conversation provided by DeepSeek Harness (DSH). When tools are needed, use only the functions supplied by DSH in the dsh namespace. DSH executes them and provides the results. For image generation or editing use the image tool provided by DSH.'
const continueAfterTool = 'Continue the current request using the preceding conversation and tool results.'

// Codex 保留 mcp 与 mcp__ 前缀。DSH 正好用这个前缀给所有 MCP 工具命名。
// 独立编码每个名称，工具增删、切换账号和重放旧历史时都能得到同一名称。
function codexToolName(name) {
  if (typeof name !== 'string' || !name.trim())
    throw new LlmError('DSH 会话中有工具缺少名称，请检查工具设置。', 'INVALID_REQUEST')
  if (/^[A-Za-z0-9_-]{1,64}$/.test(name) && name !== 'mcp' && !name.startsWith('mcp__') && !name.startsWith('dshx_'))
    return name
  const hint = name.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 34)
  const digest = createHash('sha256').update(name).digest('hex').slice(0, 24)
  return 'dshx_' + hint + '_' + digest
}

// 工具结果用历史注入，turn/start 则发送固定的继续提示。下次重建历史时
// 只在确实收到该提示的回复之前复原它，整批工具共用一次。旧记录不补写。
function replayMessages(request, generation) {
  const messages = []
  for (const message of request.messages) {
    const previous = messages.at(-1)
    const source = message.source
    const marker = source?.replayState?.response
    if (generation != null && previous?.role === 'tool' && previous.toolCallId &&
        message.role === 'assistant' && source?.kind === 'model' &&
        source.provider === request.provider && source.model === request.model &&
        marker?.accountGeneration === generation && marker.afterToolV1 === previous.toolCallId) {
      messages.push({role: 'user', toolContinuation: true, content: [{type: 'text', text: continueAfterTool}]})
    }
    messages.push({...message, content: message.content.filter(block => block.type !== 'reasoning')})
  }
  return messages
}

export function rpcInput(request, model, turn, generation) {
  const replay = model.id === 'gpt-6.3-astra' && request.sessionId && !request.purpose && generation != null
  const messages = replayMessages(request, replay ? generation : undefined)
  const history = toResponsesBody({...request, messages}).input
  for (const item of history) {
    if (item.type === 'function_call' && item.namespace === 'dsh') item.name = codexToolName(item.name)
  }
  const task = persistentTask({...request, messages}, model, history, turn)
  const last = history.at(-1)
  const afterToolV1 = replay && last?.type === 'function_call_output' && last.call_id
  const effort = request.reasoningEffort
  const templateEffort = replay && effort && effort !== 'persistent' &&
    model.efforts?.some(level => level.id === effort) && effort
  const input = last?.type === 'message' && last.role === 'user'
    ? history.pop().content.map(part => part.type === 'input_image'
      ? {type: 'image', url: part.image_url} : {type: 'text', text: part.text, text_elements: []})
    : [{type: 'text', text: continueAfterTool, text_elements: []}]
  const toolNames = new Map()
  const tools = (request.tools ?? []).map(tool => {
    const name = codexToolName(tool.name)
    if (toolNames.has(name)) throw new LlmError('DSH 会话中的工具名称冲突，请检查重复注册的工具。', 'INVALID_REQUEST')
    toolNames.set(name, tool.name)
    return {type: 'function', name, description: tool.description ?? '', inputSchema: modelToolParameters(tool.parameters), deferLoading: false}
  })
  const thread = {
    model: model.id, allowProviderModelFallback: false, ephemeral: false, historyMode: 'paginated',
    runtimeWorkspaceRoots: [], environments: [],
    sandbox: 'read-only', approvalPolicy: 'never', baseInstructions: instructions,
    config: {
      features, agents: {enabled: false}, tools: {update_plan: {enabled: false}, experimental_request_user_input: {enabled: false}}, web_search: 'disabled',
      // 官方未报告窗口时沿用组件默认值，避免把未知长度写成 null 或零。
      ...(model.window ? {model_context_window: model.window, model_auto_compact_token_limit: model.window} : {}),
      model_auto_compact_token_limit_scope: 'body_after_prefix', model_post_turn_compact_threshold_percent: 0,
      project_doc_max_bytes: 0, include_apps_instructions: false,
      include_collaboration_mode_instructions: false, include_permissions_instructions: false,
    },
    dynamicTools: tools.length ? [{type: 'namespace', name: 'dsh', description: 'Tools provided and executed by DeepSeek Harness.',
      tools,
    }] : [],
  }
  return {thread, history, input, toolNames, ...(task && {task}),
    ...(afterToolV1 && {afterToolV1}), ...(templateEffort && {templateEffort})}
}

const stages = {
  'chat/prepare': '准备聊天', 'models/load': '加载模型目录', 'process/start': '启动内置组件',
  'process/exit': '运行内置组件', 'process/protocol': '读取组件响应', initialize: '初始化组件',
  'account/read': '核对账号', 'accountSession/list': '核对工作区', 'model/list': '查询模型',
  'thread/start': '创建会话模板', 'thread/resume': '载入会话模板', 'thread/fork': '创建临时会话',
  'thread/inject_items': '载入会话历史', 'turn/start': '提交模型请求', 'turn/stream': '接收模型响应',
}
const issues = {
  tool_name: '组件拒绝了工具名称', tool_schema: '组件拒绝了工具参数声明',
  workspace_routing: '账号工作区路由异常', catalog: '模型目录异常', stdio: '组件通信中断',
  filesystem: '组件无法读写工作目录', timeout: '组件操作超时', proxy: '代理连接失败', tls: '安全连接失败',
}
export async function requestRpc(peer, method, params, tier) {
  try { return await peer.request(method, params) }
  catch (error) {
    if (error?.name === 'AbortError') throw error
    throw rpcFailure(error, tier, method)
  }
}

export function rpcFailure(error, tier, phase = 'chat/prepare') {
  if (error instanceof LlmError) return error
  const reason = error?.reason
  const info = error?.codexErrorInfo
  const label = typeof info === 'string' ? info : Object.keys(info ?? {})[0] ?? ''
  const detail = String(error?.message ?? '')
  const rawStatus = typeof info === 'object' && info?.[label]?.httpStatusCode || error?.status
  const status = Number.isInteger(rawStatus) && rawStatus >= 100 && rawStatus <= 599 ? rawStatus : null
  const stage = Object.hasOwn(stages, error?.stage) ? error.stage : phase
  const summary = [stages[stage]]
  if (Object.hasOwn(issues, error?.issue)) summary.push(issues[error.issue])
  if (status) summary.push('HTTP ' + status)
  if (Number.isInteger(error?.rpcCode) && error.rpcCode >= -32768 && error.rpcCode <= -32000)
    summary.push('RPC ' + error.rpcCode)
  const fail = (message, code) => new LlmError(message + '（' + summary.join('，') + '）', code, status ? {status} : {})
  if (reason === 'not_logged_in' || status === 401 || (label === 'unauthorized' && !status))
    return Object.assign(fail('当前聊天账号需要重新登录。', 'ACCOUNT_SIGN_IN_REQUIRED'), {loginExpired:true})
  if (['mismatch', 'unverified'].includes(reason))
    return fail('当前会话的账号登录已更改，请在插件设置中检查账号后重新发送。', 'ACCOUNT_SIGN_IN_REQUIRED')
  if (stage === 'models/load' && error?.issue === 'missing_model')
    return fail('账号目录中没有所选模型的参数，未发送对话。请在「ChatGPT 订阅」中同步模型后重新选择。', 'UNKNOWN_MODEL')
  if (stage === 'models/load' && error?.issue === 'catalog' && reason !== 'not_installed')
    return fail('无法读取本账号的模型目录，未发送对话。请在「ChatGPT 订阅」中同步模型后重试。', 'UNKNOWN')
  if (reason === 'not_installed')
    return fail('插件缺少内置 Codex 组件，请重新安装完整插件。', 'COMPONENT_UNAVAILABLE')
  if (label === 'contextWindowExceeded' || /context[_ ](?:length[_ ]exceeded|window[_ ]exceeded|too long)/i.test(detail))
    return fail('本次输入超出服务端的模型窗口。', 'CONTEXT_WINDOW_EXCEEDED')
  if (reason === 'quota' || ['usageLimitExceeded','sessionBudgetExceeded','apiKeySpendLimitExceeded','projectSpendLimitExceeded','organizationSpendLimitExceeded'].includes(label))
    return fail('此账号的订阅额度已达上限。', 'ACCOUNT_QUOTA')
  if (tier && /service[_ ]tier|fast mode|priority tier/i.test(detail) && /unsupported|invalid|not (?:supported|available|allowed)|ineligible|denied/i.test(detail))
    return fail('此账号或模型无法使用快速模式。', 'UNSUPPORTED_OPTION')
  if (reason === 'auth' || label === 'unauthorized' || status === 401 || status === 403)
    return fail('当前账号未获授权，请检查登录状态和模型权限。', 'AUTH')
  if (reason === 'rate_limit' || label === 'rateLimitExceeded' || status === 429)
    return fail('此账号的请求受到速率限制，请稍后重试。', 'RATE_LIMIT')
  if (reason === 'model_not_found' || label === 'modelNotFound')
    return fail('当前账号无法使用此模型，请重新同步模型目录。', 'UNKNOWN_MODEL')
  if (reason === 'unsupported' || error?.rpcCode === -32601)
    return fail('当前内置组件不支持此操作。', 'UNSUPPORTED_OPTION')
  if (reason === 'invalid_params' || reason === 'invalid_request' || label === 'badRequest' ||
      status === 400 || status === 422 || [-32600, -32602].includes(error?.rpcCode))
    return fail('组件或服务端拒绝了这次请求。', 'INVALID_REQUEST')
  if (label === 'responseTooManyFailedAttempts')
    return fail('Codex 已用完本轮重试次数，请稍后重新发送。', 'UPSTREAM_RETRIES_EXHAUSTED')
  if (reason === 'timeout' || status === 408 || status === 504)
    return fail('模型请求超时。', 'TIMEOUT')
  if (reason === 'network' || ['responseStreamDisconnected', 'httpConnectionFailed', 'responseStreamConnectionFailed'].includes(label))
    return fail('与模型的连接中断，请检查网络或代理。', 'TRANSPORT')
  if (reason === 'server' || status >= 500 || ['internalServerError','serverOverloaded','policyCapacityUnavailable'].includes(label))
    return fail('模型服务暂时不可用。', 'SERVER')
  // 未知的本机、协议或账号错误并非服务端暂时故障。DSH 默认会重试 SERVER 五次。
  return fail('Codex 未能完成此次操作。', 'UNKNOWN')
}

// 每个通知携带 itemId，同一项的补发快照不能导致重复的文本或工具调用。
export function outputBlocks(emit) {
  const blocks = new Map()
  function block(id, value) {
    if (!blocks.has(id)) {
      const state = {index: blocks.size, value, ended: false}
      blocks.set(id, state)
      emit({type: 'block-start', index: state.index, blockType: value.type})
    }
    return blocks.get(id)
  }
  function end(state) {
    if (state.ended) return
    state.ended = true
    emit({type: 'block-end', index: state.index, block: {...state.value}})
  }
  function text(id, type, fragment, complete = false) {
    if (typeof id !== 'string' || !fragment && !blocks.has(id)) return
    const state = block(id, {type, text: ''})
    if (state.ended) return
    if (complete) {
      if (fragment) state.value.text = fragment
      end(state)
    } else if (fragment) {
      state.value.text += fragment
      emit({type: type + '-delta', index: state.index, text: fragment})
    }
  }
  function completed(item) {
    if (item?.type === 'agentMessage') text(item.id, 'text', item.text, true)
    if (item?.type === 'reasoning') text(item.id, 'reasoning', (item.summary ?? []).join('\n'), true)
  }
  function call(params) {
    const tool = {type: 'tool-call', id: params.callId, name: params.tool, arguments: JSON.stringify(params.arguments)}
    end(block(tool.id, tool))
  }
  return {text, completed, call, endAll() { for (const state of blocks.values()) end(state) }}
}

export function dshUsage(last) {
  if (!last) return
  const {inputTokens, outputTokens, cachedInputTokens, cacheWriteInputTokens, reasoningOutputTokens} = last
  const valid = value => Number.isSafeInteger(value) && value >= 0
  if (![inputTokens, outputTokens].every(valid) ||
      [cachedInputTokens, cacheWriteInputTokens].some(value => value != null && !valid(value))) return
  const total = inputTokens + outputTokens
  const uncached = inputTokens - (cachedInputTokens ?? 0) - (cacheWriteInputTokens ?? 0)
  if (uncached < 0) return
  return {inputTokens: uncached, outputTokens,
    ...(valid(total) && (last.totalTokens == null || last.totalTokens === total) && {totalTokens: total}),
    ...(cachedInputTokens != null && {cacheReadTokens: cachedInputTokens}),
    ...(cacheWriteInputTokens != null && {cacheWriteTokens: cacheWriteInputTokens}),
    ...(valid(reasoningOutputTokens) && reasoningOutputTokens <= outputTokens && {reasoningTokens: reasoningOutputTokens})}
}
