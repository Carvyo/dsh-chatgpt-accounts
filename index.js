import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { openAccounts } from './accounts.js'
import { maskedMailbox, maskedAccountLabel } from './account-label.js'
import { describeModel, providerId, registerAdapters } from './adapter.js'
import { openPreferences } from './preferences.js'
import { isLocalDesktop, registerLocalImageTool } from './local-image-session.js'
import { createManagedQuota } from './managed-codex-quota.js'
import { diagnosticReport, requestReading } from './diagnostics.js'
import { readSessionThreshold } from './compaction-threshold.js'
import { createLoginRecovery } from './login-recovery.js'

export const name = 'chatgpt-accounts'
export const inject = ['llm', 'credentials']

function stringArg(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) throw new Error('参数无效')
  return value
}

export function createService(accounts, preferences) {
  const recovery = createLoginRecovery(accounts)
  const usage = new Map()
  const rejected = new Set()
  const lastRequests = new Map()
  let adapters
  let runtime
  let compactionScope
  const accountFor = provider => accounts.list().find(account => providerId(account.id) === provider)
  const modelFor = (account, model) => account?.models.find(item => item.slug === model)
  const speedKey = (id, slug) => JSON.stringify([id, slug])
  function fastState(account, raw) {
    return Boolean(account?.connected && raw && describeModel(raw).fastTier &&
      !rejected.has(speedKey(account.id, raw.slug)))
  }
  function usageKey(account, session) { return JSON.stringify([account, session]) }

  async function snapshot(session) {
    const login = accounts.loginStatus()
    const quotaSource = preferences.getQuotaSource?.() ?? 'auto'
    const accountsView = await Promise.all(accounts.list().map(async account => {
      const provider = providerId(account.id)
      const models = await Promise.all(account.models.map(async raw => {
        const pref = preferences.get(raw.slug)
        const model = describeModel(raw, pref.window)
        const resolved = account.connected && runtime
          ? await runtime.resolveModelInfo(provider, raw.slug).catch(() => null) : null
        const supported = fastState(account, raw)
        const fastMultiplier = supported && ['gpt-6.2-astra', 'gpt-5.6'].includes(raw.slug) ? 1.5 : null
        return { id: model.id, label: model.name, enabled: pref.enabled, window: pref.window,
          autoWindow: model.reportedWindow ?? null, effectiveWindow: model.window ? resolved?.context?.contextWindow ?? null : null,
          fastSupported: supported, fastLabel: 'Fast', fastMultiplier }
      }))
      return { id: account.id, provider, label: account.label, email: account.email ?? null, plan: account.plan ?? '',
        maskedLabel: maskedAccountLabel(account), maskedEmail: maskedMailbox(account.email),
        quotaGeneration: account.quotaGeneration, recoveryGeneration:accounts.recoveryGeneration?.(account.id) ?? null,
        managedLogin: account.managedLogin, quotaReminder: preferences.quotaReminder?.(account.id) ?? true,
        connected: account.connected, syncedAt: account.syncedAt ?? null,
        quota: account.quota, sessionUsage: usage.get(usageKey(account.id, session)) ?? null, models }
    }))
    return {
      quotaSource, showThreshold: preferences.showThreshold?.() !== false,
      imageEnabled: preferences.imageEnabled?.() !== false, imageAccount: preferences.imageAccount?.() ?? null,
      allowPluginImageRequests: preferences.allowPluginImageRequests?.() === true,
      login: { pending: login.status === 'pending', status: login.status, message: login.message, accountId: login.accountId ?? null,
        error: login.status === 'error' ? login.message : null },
      accounts: accountsView
    }
  }

  async function call(op, args) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('请求参数无效')
    switch (op) {
      case 'recoveryRead': return recovery.read(stringArg(args.sessionId))
      case 'beginRecovery': return recovery.begin(stringArg(args.sessionId), stringArg(args.key))
      case 'snapshot': return snapshot(args.sessionId)
      case 'setImageEnabled': {
        preferences.setImageEnabled(args.enabled)
        break
      }
      case 'setAllowPluginImageRequests': {
        preferences.setAllowPluginImageRequests(args.enabled)
        break
      }
      case 'setImageAccount': {
        const id = args.id === undefined ? null : stringArg(args.id)
        if (id !== null && !accounts.list().some(account => account.id === id && account.connected))
          throw new Error('请先登录要用于生图的账号')
        preferences.setImageAccount(id)
        break
      }
      case 'setQuotaReminder': {
        const id = stringArg(args.id)
        if (typeof args.enabled !== 'boolean' || !accounts.list().some(row => row.id === id)) throw new Error('账号或开关无效')
        preferences.setQuotaReminder(id, args.enabled)
        break
      }
      case 'setShowThreshold': {
        if (typeof args.enabled !== 'boolean') throw new Error('开关无效')
        preferences.setShowThreshold(args.enabled)
        break
      }
      case 'threshold': {
        if (preferences.showThreshold?.() === false) return {status:'hidden'}
        if (!compactionScope) return {status:'unavailable'}
        return readSessionThreshold(compactionScope, stringArg(args.sessionId), stringArg(args.provider), stringArg(args.modelId), true)
      }
      case 'diagnostic': {
        const account = args.id == null ? null : accounts.list().find(row => row.id === stringArg(args.id))
        if (args.id != null && !account) throw new Error('所选账号已移除')
        const entry = account && lastRequests.get(account.id)
        return diagnosticReport(account, preferences.getQuotaSource?.() ?? 'auto',
          entry && entry.generation === account.quotaGeneration ? entry.reading : null)
      }
      case 'refreshQuota': {
        const source = preferences.getQuotaSource?.() ?? 'auto'
        if (args.source !== undefined && args.source !== source) throw new Error('账号数据来源已更改，请刷新')
        return accounts.refreshQuota(stringArg(args.id))
      }
      case 'setQuotaSource': {
        if (args.source !== preferences.getQuotaSource()) {
          preferences.setQuotaSource(args.source)
          accounts.quotaSourceChanged()
        }
        break
      }
      case 'beginLogin': return accounts.beginLogin(args.id == null ? undefined : stringArg(args.id))
      case 'cancelLogin': await accounts.cancelLogin(args.id == null ? undefined : stringArg(args.id)); break
      case 'sync': {
        const id = stringArg(args.id)
        const previous = new Set(accounts.list().find(account => account.id === id)?.models.map(model => model.slug))
        const models = await accounts.refreshModels(id)
        for (const model of models) rejected.delete(speedKey(id, model.slug))
        return { ok: true, total: models.length, added: models.filter(model => !previous.has(model.slug)).length }
      }
      case 'rename': await accounts.rename(stringArg(args.id), stringArg(args.label)); break
      case 'signOut': return { ok: true, ...await accounts.signOut(stringArg(args.id)) }
      case 'remove': {
        const id = stringArg(args.id)
        const result = await accounts.remove(id)
        lastRequests.delete(id)
        preferences.clearAccount?.(id)
        return {ok: true, ...result}
      }
      case 'model': {
        const model = stringArg(args.modelId)
        if (!accounts.list().some(account => modelFor(account, model))) throw new Error('当前目录中没有这个模型')
        preferences.update(model, args)
        adapters?.sync()
        break
      }
      case 'fastRead':
      case 'fastSet': {
        const session = stringArg(args.sessionId)
        const model = stringArg(args.modelId)
        const account = accountFor(stringArg(args.provider))
        const supported = fastState(account, modelFor(account, model))
        if (op === 'fastSet') {
          if (!account || typeof args.enabled !== 'boolean' || (args.enabled && !supported)) throw new Error('所选账号与模型无法使用快速模式')
          preferences.setFast(session, account.id, model, args.enabled)
        }
        return { supported, enabled: supported && preferences.isFast(session, account.id, model) }
      }
      default: throw new Error('未知操作')
    }
    return { ok: true }
  }
  return {
    call, recovery,
    connect(ctx) {
      runtime = ctx.llm
      ctx.inject(['sessions', 'llm'], scope => {
        scope.effect(() => {
          compactionScope = scope
          return () => { if (compactionScope === scope) compactionScope = undefined }
        }, 'chatgpt-accounts.threshold')
      })
      // 桌面信任信息可晚于账号服务挂载。每次发送时检查当前状态。
      let deployment
      ctx.inject(['webServer', 'connection'], scope => {
        scope.effect(() => {
          deployment = scope
          return () => { if (deployment === scope) deployment = undefined }
        }, 'chatgpt-accounts.desktop')
      })
      adapters = registerAdapters(ctx, {
        accounts, preferences, recovery,
        isLocalDesktop: () => isLocalDesktop(deployment),
        isFast: (session, id, model) => !rejected.has(speedKey(id, model)) && preferences.isFast(session, id, model),
        onFastRejected: (id, model) => rejected.add(speedKey(id, model)),
        recordRequest(account, model, outcome, reported) {
          lastRequests.set(account.id, { generation: account.quotaGeneration, reading: requestReading(model, outcome, reported) })
        },
        observeUsage(id, session, item) {
          if (!session || !item) return
          const key = usageKey(id, session)
          const old = usage.get(key) ?? { input: 0, cached: 0, output: 0, requests: 0 }
          const count = n => Number.isFinite(n) && n >= 0 ? n : 0
          const cached = count(item.cacheReadTokens)
          usage.delete(key)
          usage.set(key, {
            input: old.input + count(item.inputTokens) + cached + count(item.cacheWriteTokens),
            cached: old.cached + cached, output: old.output + count(item.outputTokens), requests: old.requests + 1
          })
          if (usage.size > 4096) usage.delete(usage.keys().next().value)
        }
      })
    },
    sync() { adapters?.sync() },
    dispose() { adapters?.dispose() }
  }
}

class AccountsController extends TypertRemoteService {
  constructor(ctx, service) {
    super(ctx, 'chatgptAccountsController', { namespace: 'chatgptAccounts' })
    this.backend = service
    // 使用宿主的标准 Remote 初始化器，免去 TypeScript 装饰器编译步骤。
    Remote(this.call, { name: 'call', addInitializer: init => init.call(this) })
  }

  async call(op, args) {
    if (this.ctx.invocation?.peer?.principal?.kind !== 'owner') throw new Error('仅宿主所有者可管理订阅账号')
    return this.backend.call(op, args)
  }
}

export async function apply(ctx, config = {}, dependencies = {}) {
  const directory = resolve(config.stateDir || join(process.env.DSH_PROFILE_DIR ||
    process.env.DSH_HOME || join(homedir(), '.dsh'), 'chatgpt-accounts'))
  const preferences = openPreferences(directory)
  let service
  const accounts = await openAccounts(directory, () => service?.sync(), ctx.credentials,
    dependencies.managed ?? createManagedQuota(directory), preferences.getQuotaSource, undefined, preferences.initializeModelDefaults)
  ctx.effect(() => () => accounts.dispose(), 'chatgpt-accounts.login')
  service = createService(accounts, preferences)
  ctx.effect(() => () => service.dispose(), 'chatgpt-accounts.models')
  service.connect(ctx)
  ctx.inject(['tools', 'attachments', 'sessionQuery', 'webServer', 'connection'], scope => {
    registerLocalImageTool(scope, join(directory, 'local-codex-images'), accounts, preferences.imageEnabled,
      preferences.imageAccount, service.recovery, preferences.allowPluginImageRequests)
  })
  new AccountsController(ctx, service)

}
