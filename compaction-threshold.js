// basic 引擎及其兼容子类公开已解析的 config，按其 compactPressure 的同一规则读取会话。
// 从未向压缩器提交测算请求：查询不裁剪工具结果，也不会发起摘要。
function isBasicCompactionEngine(engine) {
  for (let constructor = engine?.constructor, depth = 0; constructor && depth < 16; constructor = Object.getPrototypeOf(constructor), depth++) {
    if (constructor.name === 'BasicCompactionEngine') return true
  }
  return false
}

export async function readSessionThreshold(ctx, sessionId, provider, model, allowPreview = false) {
  const unavailable = { status: 'unavailable' }
  try {
    const session = ctx.sessions.get(sessionId)
    if (!session) return unavailable
    // Web 预设持有隔离的引擎。必须查这个 agent 绑定的版本，不能取最新预设或另一个会话。
    const registry = ctx.get?.('agentPresets')
    const agents = registry && ctx.get('agents')
    const agent = agents?.get(sessionId)
    if (registry && (!agent || agent.session !== session)) return unavailable
    const resolveEngine = () => registry ? registry.serviceFor(agent, 'compaction') : ctx.compaction
    const engine = resolveEngine()
    if (!isBasicCompactionEngine(engine) || !engine.config) return unavailable
    // Cordis may return a fresh wrapper for the same preset service on every lookup.
    // Compare the resolved policy values, never the wrapper's object identity.
    const policyStamp = config => JSON.stringify([config.auto, config.thresholdRatio, config.headroomTokens,
      config.retainTokens, config.retainRatio, config.modelPolicies?.find(p => p.provider === provider && p.model === model)])
    const config = engine.config
    const stamp = policyStamp(config)
    if (config.auto === false) return { status: 'disabled' }
    if (config.auto !== true || !Array.isArray(config.modelPolicies)) return unavailable
    const request = session.requestHeader()
    const header = request?.config
    const defaultOutput = request?.adapterDefaults?.maxTokens === true
    const committed = header?.provider === provider && header.model === model
    // 与 DSH 的 switchedHeader 一致，切模型时保留显式上限，只移除旧适配器填入的默认值。
    if (!committed && !allowPreview) return unavailable
    const info = await ctx.llm.resolveModelInfo(provider, model)
    // 模型切换/会话卸载期间丢弃先前请求头的读数。
    if (ctx.sessions.get(sessionId) !== session || (registry && agents.get(sessionId) !== agent)) return unavailable
    const latest = resolveEngine()
    if (!isBasicCompactionEngine(latest) || policyStamp(latest.config) !== stamp) return unavailable
    const currentRequest = session.requestHeader()
    const current = currentRequest?.config
    if ((currentRequest?.adapterDefaults?.maxTokens === true) !== defaultOutput) return unavailable
    if (current?.provider !== header?.provider || current?.model !== header?.model || current?.maxTokens !== header?.maxTokens) return unavailable
    const window = info?.context?.contextWindow
    const output = (!committed && defaultOutput ? undefined : header?.maxTokens) ?? info?.defaultMaxTokens ?? 0
    if (!Number.isSafeInteger(window) || window <= 0 || !Number.isSafeInteger(output) || output < 0) return unavailable
    const policy = config.modelPolicies.find(item => item.provider === provider && item.model === model)
    const ratio = policy?.thresholdRatio ?? config.thresholdRatio
    const headroom = policy?.headroomTokens ?? config.headroomTokens
    if (!Number.isFinite(ratio) || ratio <= 0 || ratio > 1 || !Number.isSafeInteger(headroom) || headroom < 0) return unavailable
    const budget = window - output
    const tokens = Math.floor(Math.min(window * ratio, budget - headroom))
    const retention = policy?.retainTokens != null || policy?.retainRatio != null ? policy : config
    const retained = retention.retainTokens ?? Math.floor(budget * retention.retainRatio)
    return Number.isSafeInteger(retained) && retained >= 0 && retained < tokens
      ? { status: committed ? 'ready' : 'preview', tokens } : unavailable
  } catch {
    return unavailable
  }
}
