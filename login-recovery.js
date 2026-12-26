import { randomUUID } from 'node:crypto'
import { maskedAccountLabel } from './account-label.js'

// 失败记录只在宿主内存中保存。可显示的按钮绑定到原请求和原授权，账号切换不会改写它。
export function createLoginRecovery(accounts) {
  const entries = new Map()
  function current(entry) {
    return accounts.recoveryGeneration(entry.id) === entry.generation
  }
  function find(sessionId, key) {
    const entry = entries.get(key)
    if (!entry || entry.sessionId !== sessionId) return
    try { if (current(entry)) return entry } catch { /* 账号已移除 */ }
    entries.delete(key)
  }
  return {
    record(kind, sessionId, id, generation, position = {}) {
      if (!sessionId || !id || !generation) return
      const entry = {kind, sessionId, id, generation, ...position}
      try { if (!current(entry)) return } catch { return }
      const key = randomUUID()
      entries.set(key, entry)
      if (entries.size > 1024) entries.delete(entries.keys().next().value)
      return key
    },
    read(sessionId) {
      const items = []
      let roster
      for (const key of entries.keys()) {
        const entry = find(sessionId, key)
        if (!entry) continue
        roster ??= accounts.list()
        const account = roster.find(a => a.id === entry.id)
        if (!account) continue
        const {kind, turn, step, callId, rootCallId} = entry
        items.push({key, kind, accountId:entry.id, generation:entry.generation, label:maskedAccountLabel(account),
          ...(kind === 'image' && {turn,step,callId,rootCallId})})
      }
      return {items, login:accounts.loginStatus()}
    },
    async begin(sessionId, key) {
      const entry = find(sessionId, key)
      if (!entry) throw new Error('这次登录提示已失效，请检查当前账号。')
      const result = await accounts.beginLogin(entry.id, entry.generation)
      return {...result, accountId:entry.id}
    },
  }
}
