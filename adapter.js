import {LlmAdapter, LlmError} from '@deepseek-ai/dsh-llm'
import {describeModel, hostModel, providerId} from './adapter-models.js'
import {streamAccount} from './adapter-stream.js'
import {maskedAccountLabel} from './account-label.js'
export {describeModel, providerId} from './adapter-models.js'

// 每个 provider 对应一个永久账号标识。改别名只影响选择器的显示。
export function registerAdapters(ctx, services) {
  const {accounts, preferences} = services
  let registration, disposed = false
  let routes = new Map()

  function accountFor(provider) {
    const account = routes.get(provider)
    if (!account) throw new LlmError('此来源的账号已退出或移除。', 'ACCOUNT_SIGN_IN_REQUIRED')
    return account
  }

  function lookup(provider, slug) {
    const account = accountFor(provider)
    const raw = account.models.find(model => (model.slug ?? model.id) === slug)
    if (!raw) throw new LlmError('账号目录中已找不到所选模型，请同步目录或切换模型。', 'UNKNOWN_MODEL')
    // 每次都从本机偏好读精确数值，供活动会话的 token 计量和压缩判断直接使用。
    return {account, model: describeModel(raw, preferences.get(slug).window)}
  }

  class AccountAdapter extends LlmAdapter {
    providerInfo(provider) {
      const account = accountFor(provider)
      const label = maskedAccountLabel(account) || '账号'
      const matches = [...routes.values()].filter(other => other.id !== account.id && (maskedAccountLabel(other) || '账号') === label)
      let name = 'ChatGPT · ' + label
      if (matches.length) {
        let length = 6
        while (length < account.id.length && matches.some(other => other.id.startsWith(account.id.slice(0, length)))) length++
        name += ' · ' + account.id.slice(0, length)
      }
      return {id: provider, name}
    }
    // 0.3 的附件服务分别校验字节上限和目标大小。显式实现以兼容残留旧 SDK 的配置目录。
    imageRequestTarget(_provider, _model, image) {
      return {width: image.width, height: image.height, maxImageBytes: image.bytes, imageTargetBytes: image.bytes}
    }
    async listModels(provider) {
      return accountFor(provider).models.flatMap(raw => {
        const pref = preferences.get(raw.slug ?? raw.id)
        const {id, name, inputModalities} = describeModel(raw, pref.window)
        return pref.enabled ? [{provider, id, name, inputModalities}] : []
      })
    }
    async resolveModel(provider, slug, signal) {
      signal?.throwIfAborted()
      return hostModel(provider, lookup(provider, slug).model)
    }
    async prepareCall(provider, slug, signal) {
      signal?.throwIfAborted()
      const {account, model} = lookup(provider, slug)
      const stream = async function* (options) {
        let outcome = 'cancelled', reported = false
        try {
          if (services.isLocalDesktop?.() !== true) throw new LlmError('订阅聊天仅供本机桌面使用。请将 DSH 设为仅监听本机并关闭远程访问，然后重试。', 'UNSUPPORTED_OPTION')
          for await (const chunk of streamAccount(ctx, streaming, account, model, options)) {
            if (chunk.type === 'usage') reported = true
            if (chunk.type === 'finish') outcome = 'completed'
            yield chunk
          }
        } catch (error) {
          outcome = options.signal?.aborted || error?.name === 'AbortError' ? 'cancelled' : 'failed'
          if (outcome === 'failed' && error?.loginExpired && !options.purpose) {
            const key = services.recovery?.record('chat', options.sessionId, account.id, account.quotaGeneration)
            if (key) throw LlmError.fromFailure({...error.failure, requestId:key})
          }
          throw error
        } finally {
          const owner = routes.get(provider)
          if (owner && owner.quotaGeneration === account.quotaGeneration) services.recordRequest?.(account, model, outcome, reported)
        }
      }
      return {model: hostModel(provider, model), stream}
    }
    async *stream(options) {
      const call = await this.prepareCall(options.provider, options.model, options.signal)
      yield* call.stream(options)
    }
  }

  // 与宿主的时间线插件一样，按 agent/request 的原始信号匹配一次 DSH 轮次。
  // 请求中途补充信息不会开启新轮次。只保留轮次和摘要，不持有 agent 或消息。
  const turns = new WeakMap()
  const streaming = {...services, persistentTurn(options) {
    const state = turns.get(options.signal)
    if (state && state.sessionId === options.sessionId && !options.signal.aborted) return state
  }}
  const adapter = new AccountAdapter()
  function sync() {
    if (disposed) return
    const previous = routes
    routes = new Map(accounts.list().filter(a => a.connected).map(a => [providerId(a.id), a]))
    const ids = [...routes.keys()]
    try {
      // 原子替换路由时同时通知模型目录刷新，包括同名模型的偏好变化。
      if (registration) registration.replace(ids)
      else if (ids.length) registration = ctx.llm.registerAdapter(ids, adapter)
    } catch (error) {
      routes = previous
      throw error
    }
  }
  function dispose() {
    disposed = true
    stopTracking?.()
    registration?.()
    routes.clear()
  }
  sync()
  const stopTracking = ctx.on?.('agent/request', ({agent, turn, signal}, next) => {
    const sessionId = agent?.session?.id
    if (signal && !signal.aborted && sessionId && Number.isSafeInteger(turn)) {
      const state = turns.get(signal)
      const current = state?.sessionId === sessionId && state.turn === turn ? state : {sessionId, turn}
      current.workspace = agent.session.header?.cwd
      current.preset = agent.session.header?.agentPreset
      turns.set(signal, current)
    }
    return next()
  }, {global: true})
  return {sync, dispose}
}
