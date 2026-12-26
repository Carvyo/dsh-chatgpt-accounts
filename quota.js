// 只显示响应明确报告的额度、周期、点数与套餐。
export const usageUrl = 'https://chatgpt.com/settings/usage'
const freshFor = 15 * 60 * 1000
const iso = ms => new Date(ms).toISOString()
const millis = text => typeof text === 'string' ? Date.parse(text) : NaN
const when = value => Number.isFinite(millis(value)) ? millis(value) : -Infinity

function number(raw) {
  if (typeof raw !== 'number' && (typeof raw !== 'string' || !/^\d+(?:\.\d+)?$/.test(raw.trim()))) return null
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? n : null
}

function bool(raw) {
  if (raw === true || /^(true|1)$/i.test(raw ?? '')) return true
  if (raw === false || /^(false|0)$/i.test(raw ?? '')) return false
  return null
}

function readWindow(name, percent, interval, epoch, delay, now) {
  const usedPercent = number(percent)
  if (usedPercent == null || usedPercent > 100) return null
  const minutes = number(interval)
  const absolute = number(epoch), relative = number(delay)
  const stamp = absolute > 0 ? absolute * 1000 : relative != null ? now + relative * 1000 : null
  const resetAt = stamp != null && Number.isFinite(new Date(stamp).getTime()) ? iso(stamp) : null
  // Codex 源码把无周期、无重置时间的孤立 0 视为占位值。
  if (!usedPercent && !minutes && !resetAt) return null
  return { name, usedPercent, minutes: minutes > 0 && Number.isSafeInteger(minutes) ? minutes : null, resetAt }
}

function readCredits(rawBalance, rawUnlimited, rawAvailable) {
  const unlimited = bool(rawUnlimited), hasCredits = bool(rawAvailable)
  // 保留官方十进制文本，避免大余额、精细小数经过浮点换算。
  const text = typeof rawBalance === 'string' ? rawBalance.trim() : null
  const balance = text && text.length <= 128 && /^\d+(?:\.\d+)?$/.test(text) ? text : null
  return balance !== null || unlimited !== null || hasCredits !== null
    ? { balance, unlimited, hasCredits, unit: 'credits' } : null
}

function snapshot(windows, credits, plan, now) {
  return windows.length || credits || plan
    ? { windows, credits, plan, status: windows.length || credits ? 'available' : 'unavailable', updatedAt: iso(now), url: usageUrl }
    : null
}

export function quotaFromHeaders(headers, now = Date.now()) {
  const h = new Headers(headers)
  const windows = ['primary', 'secondary'].map(name => {
    const k = 'x-codex-' + name + '-'
    return readWindow(name, h.get(k + 'used-percent'), h.get(k + 'window-minutes'), h.get(k + 'reset-at'), h.get(k + 'reset-after-seconds'), now)
  }).filter(Boolean)
  const credits = readCredits(h.get('x-codex-credits-balance'), h.get('x-codex-credits-unlimited'), h.get('x-codex-credits-has-credits'))
  return snapshot(windows, credits, null, now)
}

export function quotaFromEvent(event, now = Date.now()) {
  if (event?.type !== 'codex.rate_limits') return null
  const group = event.metered_limit_name ?? event.limit_name
  const windows = []
  if (group == null || group === 'codex') {
    for (const name of ['primary', 'secondary']) {
      const row = event.rate_limits?.[name]
      const window = row && readWindow(name, row.used_percent, row.window_minutes, row.reset_at, null, now)
      if (window) windows.push(window)
    }
  }
  const credits = event.credits && readCredits(event.credits.balance, event.credits.unlimited, event.credits.has_credits)
  const plan = typeof event.plan_type === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(event.plan_type) ? event.plan_type : null
  return snapshot(windows, credits || null, plan, now)
}

export function mergeObservation(previous, observation) {
  const next = { ...previous }
  if (!observation) return next
  const { updatedAt, plan, credits, windows } = observation
  const time = when(updatedAt)
  const rows = new Map((next.windows || []).map(item => [item.name, item]))
  for (const item of windows) {
    if (time >= when(rows.get(item.name)?.updatedAt)) rows.set(item.name, { ...item, updatedAt })
  }
  next.windows = [...rows.values()].sort((a, b) => a.name.localeCompare(b.name))
  if (credits && time >= when(next.credits?.updatedAt)) {
    const previous = next.credits
    const retainBalance = credits.balance === null && previous?.balance != null && credits.unlimited !== true && credits.hasCredits !== false
    next.credits = retainBalance
      ? { ...credits, balance: previous.balance, balanceAt: previous.balanceAt || previous.updatedAt, missingReason: 'not_reported', updatedAt }
      : { ...credits, ...(credits.balance !== null ? {balanceAt: updatedAt} : {}), updatedAt }
  }
  if (plan && time >= when(next.planAt)) { next.plan = plan; next.planAt = updatedAt }
  return next
}

export function noteResponse(previous, observation, missingReason, startedAt, preserveFresh = false) {
  const next = mergeObservation(previous, observation)
  const returned = new Set((observation?.windows || []).map(row => row.name))
  function markMissing(row) {
    if (when(row.updatedAt) > startedAt) return false
    // 模型目录常省略额度。保留刚从对话或目录取得的有效观测，时间戳仍是原始采样时间。
    const until = Math.min(when(row.balanceAt || row.updatedAt) + freshFor, row.resetAt ? when(row.resetAt) : Infinity)
    return !preserveFresh || row.missingReason || Date.now() >= until
  }
  next.windows = (next.windows || []).map(row => !returned.has(row.name) && markMissing(row)
    ? { ...row, missingReason } : row)
  if (next.credits && !observation?.credits && markMissing(next.credits)) next.credits = { ...next.credits, missingReason }
  return next
}

export function noteCatalogCheck(previous, observation, reached, failed, startedAt) {
  const next = noteResponse(previous, observation, failed ? 'error' : 'not_reported', startedAt, true)
  const checkedAt = iso(Date.now())
  if (reached) { next.limitAt = checkedAt; next.acceptedAt = null }
  next.checkedAt = checkedAt
  next.refreshOutcome = observation || reached ? 'updated' : failed ? 'error' : 'not_reported'
  return next
}

export function needsLocalQuota(view) {
  if (!view.plan || /^unknown$/i.test(view.plan)) return true
  const fresh = minutes => view.windows.some(row => row.minutes === minutes && !row.stale)
  const isPro = /^(?:chatgpt[ _-]+)?pro(?:[ _-]?(?:lite|max|5x|20x))?$/i.test(view.plan)
  return !fresh(10080) || (!isPro && !fresh(300))
}

export function quotaView(data = {}, now = Date.now(), accountPlan = null, local = data.localCodex, managed = null, source = 'auto') {
  const officialEnabled = source === 'auto' || source === 'official'
  if (!officialEnabled) {
    data = source === 'codex_managed' ? { limitAt: data.limitAt, acceptedAt: data.acceptedAt } : {}
    accountPlan = null
  }
  if (source !== 'auto' && source !== 'local_codex') local = null
  if (source !== 'auto' && source !== 'codex_managed') managed = null
  function displayed(row) {
    const { missingReason, balanceAt, ...item } = row
    if (balanceAt) item.updatedAt = balanceAt
    const until = Math.min(when(item.updatedAt) + freshFor, row.resetAt ? when(row.resetAt) : Infinity)
    const staleReason = missingReason || (now >= until ? 'expired' : null)
    return { ...item, expiresAt: Number.isFinite(until) ? iso(until) : null, stale: Boolean(staleReason), staleReason }
  }
  const windows = (data.windows || []).map(displayed)
  function prefer(existing, candidate) {
    return !existing || (existing.stale && (!candidate.stale || when(candidate.updatedAt) > when(existing.updatedAt)))
  }
  let credits = data.credits ? displayed(data.credits) : null
  let plan = [data.plan, accountPlan].find(value => value && !/^unknown$/i.test(value)) || null
  let planSource = null
  const alternatives = [['codex_managed', managed], ['local_codex', local]]
  for (const [name, reading] of alternatives) {
    const fallback = reading?.data
    if (!fallback) continue
    if (!plan && fallback.plan && !/^unknown$/i.test(fallback.plan)) { plan = fallback.plan; planSource = name }
    for (const row of fallback.windows || []) {
      const candidate = { ...displayed(row), source: name }
      // 两个接口的 primary/secondary 顺序可能不同，按窗口时长对齐。
      const index = windows.findIndex(item => item.minutes === row.minutes && (row.minutes || item.name === row.name))
      if (index < 0) windows.push(candidate)
      else if (prefer(windows[index], candidate)) windows[index] = candidate
    }
    if (fallback.credits) {
      const candidate = { ...displayed(fallback.credits), source: name }
      if (prefer(credits, candidate)) credits = candidate
      else if (!candidate.stale && credits.balance == null && candidate.balance != null &&
          credits.unlimited !== true && credits.hasCredits !== false) {
        credits = { ...candidate, unlimited: credits.unlimited ?? candidate.unlimited, hasCredits: credits.hasCredits ?? candidate.hasCredits }
      }
    }
  }
  const facts = credits ? [...windows, credits] : windows
  const limited = when(data.limitAt) > when(data.acceptedAt)
  const last = Math.max(...facts.map(row => when(row.updatedAt)), limited ? when(data.limitAt) : -Infinity)
  const stale = limited ? now >= when(data.limitAt) + freshFor : facts.some(row => row.stale)
  const checked = Math.max(when(data.checkedAt), when(local?.checkedAt), when(managed?.checkedAt))
  let outcome = data.refreshOutcome || null
  if (alternatives.some(([name, reading]) => reading?.status === 'ok' && when(reading.checkedAt) >= when(data.checkedAt) &&
      (planSource === name || facts.some(item => item.source === name && !item.stale)))) outcome = 'updated'
  if (!officialEnabled && !outcome) {
    const status = (managed || local)?.status
    if (status) outcome = status === 'error' ? 'error' : 'not_reported'
  }
  return {
    status: limited ? 'limited' : facts.length ? 'available' : 'unavailable',
    windows, credits, plan, planSource, source, stale,
    updatedAt: Number.isFinite(last) ? iso(last) : null,
    checkedAt: Number.isFinite(checked) ? iso(checked) : null, refreshOutcome: outcome,
    localCodexStatus: local?.status || null, managedCodexStatus: managed?.status || null, url: usageUrl
  }
}
