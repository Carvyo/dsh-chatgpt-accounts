const effortLabels = {
  none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium',
  high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra', persistent: 'Persistent',
}

function positiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

export function providerId(accountId) {
  return 'chatgpt-' + accountId
}

export function describeModel(raw, override = null) {
  const id = raw.slug ?? raw.id
  const name = raw.display_name || raw.displayName || id
  const catalogWindows = [raw.max_context_window, raw.context_window, raw.default_context_window]
  for (const option of Array.isArray(raw.context_window_options) ? raw.context_window_options : []) {
    catalogWindows.push(typeof option === 'number' ? option : option?.context_window ?? option?.contextWindow)
  }
  const reportedWindow = Math.max(0, ...catalogWindows.map(positiveInteger)) || null
  const window = positiveInteger(override) ?? reportedWindow
  const tiers = Array.isArray(raw.service_tiers) && raw.service_tiers.length ? raw.service_tiers
    : Array.isArray(raw.additional_speed_tiers) ? raw.additional_speed_tiers : []
  const ids = tiers.filter(tier => tier && tier.available !== false && tier.enabled !== false)
    .map(tier => typeof tier === 'string' ? tier : tier.id)
  const fastTier = ids.find(tier => tier === 'fast' || tier === 'priority') ?? null
  const efforts = []
  const options = raw.supported_reasoning_levels ?? raw.supported_reasoning_efforts
  for (const option of Array.isArray(options) ? options : []) {
    const effort = typeof option === 'string' ? option : option?.effort ?? option?.reasoning_effort
    if (typeof effort !== 'string' || !effort || efforts.some(entry => entry.id === effort)) continue
    efforts.push({ id: effort, name: effortLabels[effort] ?? effort,
      ...(option.description ? {description: option.description} : {}) })
  }
  const recommended = raw.default_reasoning_level ?? raw.default_reasoning_effort
  const defaultEffort = efforts.find(entry => entry.id === recommended)?.id ?? null
  const inputModalities = ['text']
  if (raw.input_modalities?.includes('image')) inputModalities.push('image')
  const defaultMaxTokens = positiveInteger(raw.max_output_tokens) ?? positiveInteger(raw.max_output)
  const includeSummary = raw.supports_reasoning_summaries !== false
  return { id, name, reportedWindow, window, fastTier, efforts, defaultEffort, inputModalities, defaultMaxTokens, includeSummary }
}

export function hostModel(provider, model) {
  const {id, name, window, inputModalities, defaultMaxTokens, defaultEffort, efforts} = model
  return {
    provider, id, name, inputModalities, systemPromptUpdate: 'in-history',
    ...(window ? {context: {contextWindow: window}} : {}),
    ...(defaultMaxTokens && defaultMaxTokens < window ? {defaultMaxTokens} : {}),
    ...(efforts.length ? {reasoning: {efforts, ...(defaultEffort ? {defaultEffort} : {})}} : {}),
  }
}
