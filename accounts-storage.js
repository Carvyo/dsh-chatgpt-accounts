import { createHash, randomUUID } from 'node:crypto'
import { isAbsolute, resolve } from 'node:path'

// 记录键使用宿主规定的 <scope>/<id>。同一凭据服务可由多个 profile 共用。
export async function openAccountStore(stateDir, credentials) {
  if (typeof stateDir !== 'string' || !isAbsolute(stateDir)) throw new Error('账号存储需要独立的绝对目录')
  if (!credentials?.modifyRecord || !credentials?.readRecord) throw new Error('缺少 DSH 凭据服务')
  const path = resolve(stateDir)
  const namespace = createHash('sha256').update(process.platform === 'win32' ? path.toLowerCase() : path).digest('hex')
  const key = 'dsh-chatgpt-accounts/profile-' + namespace
  function unpack(record) {
    const state = record?.payload
    if (record?.kind !== 'grant' || state?.version !== 1 || !state.hostId || !Array.isArray(state.accounts)) throw new Error('账号存储格式无法识别')
    return state
  }
  const existing = await credentials.readRecord(key)
  const initial = existing || await credentials.modifyRecord(key, async current => current ? undefined : {
    kind: 'grant', payload: { version: 1, hostId: 'urn:uuid:' + randomUUID(), accounts: [] }
  })
  async function transaction(work) {
    const record = await credentials.modifyRecord(key, async current => {
      const replacement = await work(unpack(current))
      if (replacement) return { kind: 'grant', payload: replacement }
    })
    return unpack(record)
  }
  return { initial: unpack(initial), transaction, read: async () => unpack(await credentials.readRecord(key)) }
}
