import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const dictionary = () => Object.create(null)
const quotaSources = new Set(['auto', 'local_codex', 'codex_managed'])
const modelDefaults = () => ({ enabled: true, window: null })

export function openPreferences(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const filename = join(directory, 'preferences.json')
  function load() {
    if (!existsSync(filename)) return { version: 1, models: dictionary(), fast: dictionary() }
    const data = JSON.parse(readFileSync(filename, 'utf8'))
    if (data.version !== 1 || !data.models || !data.fast) throw new Error('无法读取此版本的模型偏好')
    if (['subscriptions_cache', 'official'].includes(data.quotaSource)) data.quotaSource = 'codex_managed'
    return { ...data, models: Object.assign(dictionary(), data.models), fast: Object.assign(dictionary(), data.fast) }
  }
  let current = load()

  function change(update) {
    const next = load()
    update(next)
    const temp = filename + '.' + randomUUID() + '.tmp'
    try {
      writeFileSync(temp, JSON.stringify(next), { mode: 0o600, flag: 'wx', flush: true })
      renameSync(temp, filename)
      current = next
    } finally {
      if (existsSync(temp)) unlinkSync(temp)
    }
  }

  return {
    initializeModelDefaults(cachedModels) {
      if (current.newModelsEnabled === true) return
      change(next => {
        if (next.newModelsEnabled === true) return
        // 旧版未写过偏好的已缓存模型原来处于关闭状态。仅在第一次升级时保留这些选择。
        for (const id of cachedModels) {
          if (typeof id === 'string' && id && !Object.hasOwn(next.models, id))
            next.models[id] = { enabled: false, window: null }
        }
        next.newModelsEnabled = true
      })
    },
    showThreshold() {
      return current.showThreshold !== false
    },
    setShowThreshold(enabled) {
      if (typeof enabled !== 'boolean') throw new Error('压缩触发点显示设置无效')
      change(next => { next.showThreshold = enabled })
    },
    imageEnabled() {
      return current.imageEnabled !== false
    },
    setImageEnabled(enabled) {
      if (typeof enabled !== 'boolean') throw new Error('会话生图开关无效')
      change(next => { next.imageEnabled = enabled })
    },
    allowPluginImageRequests() {
      return current.allowPluginImageRequests === true
    },
    setAllowPluginImageRequests(enabled) {
      if (typeof enabled !== 'boolean') throw new Error('跨会话生图开关无效')
      change(next => { next.allowPluginImageRequests = enabled })
    },
    imageAccount() {
      return current.imageAccount ?? null
    },
    setImageAccount(id) {
      if (id !== null && (typeof id !== 'string' || !id || id.length > 256)) throw new Error('生图账号无效')
      change(next => { next.imageAccount = id })
    },
    quotaReminder(account) {
      return !current.mutedQuotaAccounts?.includes(account)
    },
    setQuotaReminder(account, enabled) {
      if (typeof account !== 'string' || !account || typeof enabled !== 'boolean') throw new Error('账号额度提醒设置无效')
      change(next => {
        const muted = new Set(next.mutedQuotaAccounts)
        if (enabled) muted.delete(account)
        else muted.add(account)
        next.mutedQuotaAccounts = [...muted]
      })
    },
    clearAccount(account) {
      change(next => {
        if (next.mutedQuotaAccounts) next.mutedQuotaAccounts = next.mutedQuotaAccounts.filter(id => id !== account)
        for (const key of Object.keys(next.fast)) {
          if (JSON.parse(key)[1] === account) delete next.fast[key]
        }
      })
    },
    getQuotaSource() {
      return quotaSources.has(current.quotaSource) ? current.quotaSource : 'auto'
    },
    setQuotaSource(source) {
      if (!quotaSources.has(source)) throw new Error('账号数据来源无效')
      change(next => { next.quotaSource = source })
    },
    get(model) {
      return current.models[model] ?? modelDefaults()
    },
    update(model, patch) {
      if (typeof model !== 'string' || !model || model.length > 256) throw new Error('模型 ID 无效')
      if (Object.hasOwn(patch, 'enabled') && typeof patch.enabled !== 'boolean') throw new Error('启用状态无效')
      if (Object.hasOwn(patch, 'window') && patch.window !== null &&
          (!Number.isSafeInteger(patch.window) || patch.window < 1024)) throw new Error('窗口应为至少 1024 的整数')
      change(next => {
        const row = next.models[model] ?? modelDefaults()
        next.models[model] = {
          enabled: patch.enabled ?? row.enabled,
          window: Object.hasOwn(patch, 'window') ? patch.window : row.window
        }
      })
    },
    isFast(session, account, model) {
      return current.fast[JSON.stringify([session, account, model])] === true
    },
    setFast(session, account, model, enabled) {
      const key = JSON.stringify([session, account, model])
      change(next => {
        if (enabled) next.fast[key] = true
        else delete next.fast[key]
      })
    }
  }
}
