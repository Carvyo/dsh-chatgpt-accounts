import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { findExecutable, onLines, processEnvironment } from './local-codex-image.js'
import { quotaFromEvent } from './quota.js'

const emailKey = value => typeof value === 'string' ? value.trim().toLowerCase() : ''
const personalPlan = /^(?:free|go|plus|pro|prolite|promax|pro[ _-](?:5x|20x))$/i
const workspaceId = account => account?.chatgptAccountId || account?.accountId
const knownPlan = plan => typeof plan === 'string' && plan && plan !== 'unknown' ? plan : null

export function matchAccount(expected, account) {
  if (!account || account.type !== 'chatgpt') return 'not_logged_in'
  const wanted = emailKey(expected.email), local = emailKey(account.email)
  if (wanted && local && wanted !== local) return 'mismatch'
  const localId = workspaceId(account)
  if (localId && expected.accountId && localId !== expected.accountId) return 'mismatch'
  if (!wanted || !local) return 'unverified'
  if (localId && expected.accountId === localId) return 'ok'
  // 邮箱只匹配个人账号。一个用户可以加入多个同邮箱的付费工作区。
  if (expected.ambiguousEmail || !personalPlan.test(account.planType) ||
      (knownPlan(expected.plan) && !personalPlan.test(expected.plan))) return 'unverified'
  return 'ok'
}

export function mapObservation(account, limits) {
  // 单桶兼容视图可能指向另一个模型。双圈只使用订阅默认桶。
  const single = limits?.rateLimits
  const bucket = limits?.rateLimitsByLimitId?.codex ??
    (single?.limitId == null || single.limitId === 'codex' ? single : null)
  if (limits?.accountId && workspaceId(account) && limits.accountId !== workspaceId(account)) return null
  if (bucket && ((bucket.limitId && bucket.limitId !== 'codex') ||
      (knownPlan(bucket.planType) && knownPlan(account.planType) && bucket.planType !== account.planType))) {
    return null
  }
  const windows = {}
  for (const name of ['primary', 'secondary']) {
    const item = bucket?.[name]
    if (item) windows[name] = { used_percent: item.usedPercent, window_minutes: item.windowDurationMins, reset_at: item.resetsAt }
  }
  const credits = bucket?.credits
  return quotaFromEvent({
    type: 'codex.rate_limits', plan_type: knownPlan(account.planType) || knownPlan(bucket?.planType),
    rate_limits: windows,
    credits: credits && { balance: credits.balance, has_credits: credits.hasCredits, unlimited: credits.unlimited }
  })
}

// 仅使用本机官方进程的 stdio。失败时只交回状态，原始 RPC 响应、诊断日志和身份字段不会离开本模块。
function query(command, expected, env, runtime) {
  return new Promise(resolve => {
    const args = [...(runtime.prefixArgs || []), 'app-server']
    const child = spawn(command, args, { env, cwd: tmpdir(), shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    let finished = false, first, limits, limitsError = false
    let requestId = 0, pendingMethod
    const timer = setTimeout(() => finish('error'), runtime.timeout ?? 20000)
    function finish(status, observation) {
      if (finished) return
      finished = true
      clearTimeout(timer)
      // 正常结束 stdio 会话，让 Codex 完成自己的清理。失去响应的旧版本不会常驻。
      child.stdin.end()
      if (child.exitCode === null && child.signalCode === null) {
        const stop = setTimeout(() => child.kill('SIGKILL'), 1000)
        stop.unref()
        child.once('close', () => clearTimeout(stop))
      }
      resolve(observation ? { status, observation } : { status })
    }
    function send(method, params, notification = false) {
      const message = { method, params }
      if (!notification) {
        message.id = ++requestId
        pendingMethod = method
      }
      child.stdin.write(JSON.stringify(message) + '\n')
    }
    child.once('error', error => finish(error.code === 'ENOENT' ? 'not_installed' : 'error'))
    child.once('close', () => finish('error'))
    child.stdin.on('error', () => finish('error'))
    onLines(child.stdout, line => {
      if (finished || !line) return
      const message = JSON.parse(line)
      if (message.method) {
        if (first && message.method === 'account/updated') finish('unverified')
        return
      }
      if (message.id !== requestId) return
      if (message.error && pendingMethod !== 'account/rateLimits/read') return finish('error')
      const result = message.result
      switch (pendingMethod) {
        case 'initialize':
          send('initialized', {}, true)
          send('account/read', { refreshToken: false })
          break
        case 'account/rateLimits/read':
          limits = result
          limitsError = Boolean(message.error || !result)
          send('account/read', { refreshToken: false })
          break
        case 'account/read': {
          const account = result?.account
          const status = matchAccount(expected, account)
          if (status !== 'ok') return finish(status)
          if (!first) {
            first = result
            send('account/rateLimits/read', {})
            break
          }
          if (first.userId !== result.userId || first.account.planType !== account.planType ||
              first.account.workspaceName !== account.workspaceName || workspaceId(first.account) !== workspaceId(account)) {
            return finish('unverified')
          }
          const observation = mapObservation(account, limits)
          finish(limitsError ? 'error' : observation ? 'ok' : 'not_reported', observation)
          break
        }
      }
    }, 1024 * 1024, () => finish('error'))
    send('initialize', { clientInfo: { name: 'dsh_chatgpt_accounts', title: 'DSH ChatGPT Accounts', version: '1' } })
  })
}

export async function readLocalCodexQuota(expected, runtime = {}) {
  const env = runtime.env ?? processEnvironment()
  let command = runtime.executable
  if (!command) {
    try { command = await findExecutable(env) } catch { return { status: 'not_installed' } }
  }
  try { return await query(command, expected, env, runtime) }
  catch { return { status: 'error' } }
}
