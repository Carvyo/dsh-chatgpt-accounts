import { isIP } from 'node:net'
import { providerId } from './adapter-models.js'
import { maskedAccountLabel } from './account-label.js'
import { maxImageBytes } from './local-codex-image.js'
import { channelImageGuard } from './channel-image-task.js'

const toolName = 'codex_generate_image'
const referenceTypes = new Set(['image/png', 'image/jpeg', 'image/webp'])
// DSH 在普通轮次也会写入这些上下文消息，它们本身没有派发任务。
const hostContextSources = new Set(['runtime-context', 'time-context', 'skill-catalog'])
const dimensionsSchema = {
  type: 'object', additionalProperties: false, required: ['width', 'height'],
  properties: { width: { type: 'integer' }, height: { type: 'integer' } },
}
const imageSchema = {
  type: 'object', additionalProperties: false,
  required: ['attachmentId', 'mediaType', 'bytes', 'width', 'height'],
  properties: {
    attachmentId: { type: 'string' }, mediaType: { type: 'string' },
    bytes: { type: 'integer' }, width: { type: 'integer' }, height: { type: 'integer' },
    name: { type: 'string' },
    originalDimensions: dimensionsSchema,
    coordinateSpace: dimensionsSchema,
  },
}

export function isLocalDesktop(ctx) {
  const host = ctx?.webServer?.host?.toLowerCase()
  const loopback = host === 'localhost' || host === '::1' || (isIP(host || '') === 4 && host.startsWith('127.'))
  return loopback && ctx.connection?.allowsRemoteAuthorities === false
}

function localConversation(ctx, agent, allowPluginImageRequests) {
  return Boolean(isLocalDesktop(ctx) && agent?.session?.id &&
    (agent.session.header.origin !== 'subagent' || allowPluginImageRequests()))
}

function parseArguments(args) {
  if (!args || Object.keys(args).some(key => key !== 'prompt' && key !== 'reference_image_ids') ||
      typeof args.prompt !== 'string' || !args.prompt.trim() || args.prompt.length > 8000) {
    throw new Error('请给出 1 至 8000 字的生图或改图描述。')
  }
  const ids = args.reference_image_ids === undefined ? [] : args.reference_image_ids
  if (!Array.isArray(ids) || ids.length > 2 || ids.some(id => typeof id !== 'string' || !id.trim() || id.length > 256)) {
    throw new Error('最多可引用两张本会话中的图片，请使用图片附件编号或 latest。')
  }
  return { prompt: args.prompt.trim(), ids }
}

async function resolveImages(ctx, exec, ids, signal, allowPluginImageRequests) {
  const cut = await ctx.sessionQuery.observeSession(exec.agent.session.id, { projectionMode: 'none', signal })
  const found = new Map()
  let origin, verifyRequest
  try {
    const events = cut.events
    let directInput = false
    let hasInput = false
    let previous
    let inCurrentTurn = true
    // 查询日志而非当前模型上下文，压缩前和 fork 所继承的图片也属于该会话。
    for (let n = events.length - 1; n >= 0; n--) {
      const event = events[n]
      if (event.type === 'turn/start' || event.type === 'turn/end' || event.seq < cut.inheritedEventCount) inCurrentTurn = false
      // 根调用来自已经落盘的模型消息。run_code 子调用也继承同一个根调用编号。
      if (inCurrentTurn && !origin && event.type === 'assistant/message' && !event.data.interrupted) {
        const { message } = event.data
        if (message.content.some(block => block.type === 'tool-call' && block.id === exec.rootCallId &&
            block.name === (exec.parent ? 'run_code' : toolName))) origin = { seq: event.seq, turn: event.data.turn, step: event.data.step, source: message.source }
      }
      if (inCurrentTurn && event.type === 'user/message') {
        const source = event.data.source
        if (source?.kind === 'schedule' || (source?.principal && source.principal.kind !== 'owner')) {
          throw new Error('定时任务或非本机所有者的请求无法使用此生图账号。')
        }
        if (source?.kind && !hostContextSources.has(source.kind)) hasInput = true
        if ((source?.kind === 'user' || source?.kind === 'retry') && source.contextKind !== 'group-channel-context') directInput = true
      }
      const nested = event.type === 'tool/ptc-dispatch'
      const message = event.type === 'user/message' || nested ? event.data :
        event.type === 'tool/result' ? event.data.message : null
      if (!message || message.isError) continue
      const blocks = message.content
      const resultId = nested && event.data.name === toolName ? event.data.subCallId :
        event.type === 'tool/result' ? message.toolCallId : undefined
      for (let k = blocks.length - 1; k >= 0; k--) {
        const ref = blocks[k].type === 'image' && blocks[k].attachment
        if (!ref?.attachmentId) continue
        if (inCurrentTurn && !origin && event.seq >= cut.inheritedEventCount && event.data.meta?.localCodexImage &&
            resultId === exec.callId && !previous) {
          previous = { image: ref }
          const label = event.data.meta.localCodexImageAccount
          if (typeof label === 'string' && label) previous.sourceAccount = maskedAccountLabel({label})
        }
        if (ids.includes('latest') && !found.has('latest')) found.set('latest', ref)
        if (ids.includes(ref.attachmentId) && !found.has(ref.attachmentId)) found.set(ref.attachmentId, ref)
      }
    }
    if (origin?.source?.kind !== 'model' || !origin.source.provider || !origin.source.replayState?.response?.accountGeneration) {
      throw new Error('无法确认发起生图的 ChatGPT 会话账号，请用已连接的订阅账号重新发送消息。')
    }
    if (!directInput || exec.agent.session.header.origin === 'subagent') {
      if (allowPluginImageRequests()) {
        if (!hasInput) throw new Error('当前回合缺少可执行的生图请求。')
        // 其他插件无需实现专用协议；读取参考图后再次核对用户的额度授权。
        verifyRequest = () => {
          if (!allowPluginImageRequests()) throw new Error('允许跨会话生图已关闭。')
        }
      } else {
        if (exec.agent.session.header.origin === 'subagent') throw new Error('请在订阅设置开启「允许跨会话生图」。')
        verifyRequest = channelImageGuard(ctx, exec, origin.turn)
      }
    }
    if (previous) {
      if (verifyRequest) await verifyRequest()
      return { previous }
    }
  } finally { cut[Symbol.dispose]() }
  const refs = new Map()
  for (const id of ids) {
    const ref = found.get(id)
    if (!ref) throw new Error('本会话找不到指定的参考图。请用户在消息中上传该图片后再编辑。')
    if (!referenceTypes.has(ref.mediaType) || ref.bytes > maxImageBytes) throw new Error('参考图须为 32 MiB 以内的 PNG、JPEG 或 WebP 图片。')
    refs.set(ref.attachmentId, ref)
  }
  return { seq: origin.seq, turn: origin.turn, step: origin.step, provider: origin.source.provider,
    generation: origin.source.replayState.response.accountGeneration, refs: refs.values(), verifyRequest }
}

export function registerLocalImageTool(ctx, workRoot, accounts, imageEnabled = () => true, imageAccount = () => null,
  recovery, allowPluginImageRequests = () => false) {
  const lifetime = new AbortController()
  const sessions = new WeakMap()
  const sources = new WeakMap()
  const presentation = new WeakMap()
  // DSH 用同一份冻结的参数对象分别调用 execute 和 presentationMeta。
  // 图片归属只进展示元数据；PTC 程序收到的值沿用 { image }。
  function imageResult(input, generated) {
    if (generated.sourceAccount) presentation.set(input, {attachmentId: generated.image.attachmentId, label: generated.sourceAccount})
    return {image: generated.image}
  }
  function requireEnabled() {
    if (!imageEnabled()) throw new Error('会话生图已关闭。')
  }
  // 模型请求发出前固定本步骤的生图账号；切换设置只会影响后续步骤。
  const stopCapturing = ctx.on('agent/pre-step', ({ agent, modelSelection, turn, step }, next) => {
    if (imageEnabled() && localConversation(ctx, agent, allowPluginImageRequests) && accounts.ownsImageProvider(modelSelection.provider)) {
      const id = imageAccount()
      sources.set(agent.session, {turn, step, chatProvider: modelSelection.provider, id,
        generation: id === null ? null : accounts.imageGeneration(id)})
    } else sources.delete(agent.session)
    return next()
  })
  async function run(args, selection, source, signal, exec) {
    const references = []
    for (const ref of selection.refs) {
      const { data } = await ctx.attachments.readImage(ref, signal)
      references.push({ mediaType: ref.mediaType, bytes: data })
    }
    if (selection.verifyRequest) await selection.verifyRequest()
    signal.throwIfAborted()
    requireEnabled()
    const provider = source.id === null ? selection.provider : providerId(source.id)
    const generation = source.id === null ? selection.generation : source.generation
    const account = accounts.list().find(row => providerId(row.id) === provider)
    const label = account && maskedAccountLabel(account)
    const sourceAccount = label && ![account.id, account.chatgptAccountId].some(id => id && label.includes(id)) ? label : null
    let image
    try {
      image = await accounts.generateImage(provider, generation, { prompt: args.prompt, references, signal, workRoot })
    } catch (error) {
      if (!signal.aborted && error?.reason === 'not_logged_in' && account) {
        recovery?.record('image', exec.agent.session.id, account.id, generation,
          {turn:selection.turn, step:selection.step, callId:exec.callId, rootCallId:exec.rootCallId})
      }
      throw error
    }
    signal.throwIfAborted()
    const [attachment] = await ctx.attachments.saveImages([{ data: image.bytes, mediaType: image.mediaType, name: image.filename }])
    return sourceAccount ? { image: attachment, sourceAccount } : { image: attachment }
  }

  const definition = {
    name: toolName,
    description: 'Generate or edit one image in this conversation using bundled Codex and the ChatGPT subscription selected for image generation in DSH. When the user asks to draw, generate or edit an image, call this tool instead of just writing a prompt. '
      + 'For edits, pass the supplied DSH image attachment ID(s), or latest for the most recent image. If a reference is missing, ask for it; do not regenerate from text. '
      + 'Use only for a user-requested image. On failure explain the issue instead of automatically retrying. '
      + 'When invoked through run_code, set its timeoutMs to the runtime maximum if offered (normally 600000).',
    parameters: { type: 'object', additionalProperties: false, required: ['prompt'], properties: {
      prompt: { type: 'string', description: 'Describe the image to generate or the specific changes to make.' },
      reference_image_ids: { type: 'array', items: { type: 'string' },
        description: 'For editing or using reference images, pass up to two attachment IDs from this conversation or "latest" for its most recent image. Omit for a new image.' },
    } },
    output: {
      schema: { type: 'object', additionalProperties: false, required: ['image'],
        properties: { image: imageSchema } },
      render: (_args, { image }) => [{ type: 'text', text: '图片已生成。DSH 图片附件编号：' + image.attachmentId },
        { type: 'image', attachment: image }],
      presentationMeta(input, value) {
        const source = presentation.get(input)
        return source && source.attachmentId === value.image.attachmentId
          ? { localCodexImage: true, localCodexImageAccount: source.label } : { localCodexImage: true }
      },
    },
    presentCall: () => ({ card: 'generic', title: '使用内置 Codex 生图' }),
    timeoutMs: 13 * 60 * 1000,
    async execute(input, exec) {
      requireEnabled()
      if (!localConversation(ctx, exec.agent, allowPluginImageRequests)) throw new Error('请使用本机 DSH 桌面会话，子会话需先在订阅设置开启「允许跨会话生图」。')
      const args = parseArguments(input)
      const signal = AbortSignal.any([exec.signal, lifetime.signal])
      signal.throwIfAborted()
      const session = exec.agent.session
      const selection = await resolveImages(ctx, exec, args.ids, signal, allowPluginImageRequests)
      if (selection.previous) return imageResult(input, selection.previous)
      let calls = sessions.get(session)
      if (!calls) {
        calls = { pending: new Map(), completed: new Map() }
        sessions.set(session, calls)
      }
      // 不同账号或模型可以重复使用同一编号，重入仅按原模型消息合并。
      const key = JSON.stringify([selection.seq, exec.callId])
      if (calls.completed.has(key)) return imageResult(input, calls.completed.get(key))
      if (calls.pending.has(key)) return imageResult(input, await calls.pending.get(key))
      const source = sources.get(session)
      if (!source || source.turn !== selection.turn || source.step !== selection.step || source.chatProvider !== selection.provider)
        throw new Error('无法确认本次请求的生图账号，请重新发送生图需求。')
      if (source.id !== null && (!source.generation || accounts.imageGeneration(source.id) !== source.generation))
        throw new Error('固定的生图账号已退出或登录已变更，请检查生图来源后再试。')
      const promise = run(args, selection, source, signal, exec)
      calls.pending.set(key, promise)
      try {
        const value = await promise
        calls.completed.set(key, value)
        if (calls.completed.size > 64) calls.completed.delete(calls.completed.keys().next().value)
        return imageResult(input, value)
      } finally { calls.pending.delete(key) }
    },
  }
  // 0.3 的工具注册表在 pre-step 前捕获声明，执行时再次按同一实例确认可见性。
  // 无作用域的查询只用于全局目录与名称冲突检查，实际执行仍要求本机授权会话。
  function visible(agent) {
    if (agent === undefined) return true
    if (!imageEnabled() || !localConversation(ctx, agent, allowPluginImageRequests)) return false
    const provider = agent.model?.current?.()?.provider
    if (!provider || !accounts.ownsImageProvider(provider)) return false
    const id = imageAccount()
    return id === null || Boolean(accounts.imageGeneration(id))
  }
  const unregister = ctx.tools.include({
    get: (name, agent) => name === toolName && visible(agent) ? definition : undefined,
    getAll: agent => visible(agent) ? [definition] : [],
  })
  return ctx.effect(() => () => { lifetime.abort(); unregister(); stopCapturing() }, 'chatgpt-accounts.local-image-tool')
}
