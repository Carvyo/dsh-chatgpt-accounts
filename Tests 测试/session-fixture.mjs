import { after } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { buildSessionHeader, checkSessionLog } from '@deepseek-ai/dsh-session'
import { ArraySessionData, SessionDataService } from '@deepseek-ai/dsh-session-data'
import { Session, SessionStore } from '@deepseek-ai/dsh-session-store'

// 只共享内存状态定义，真实请求头和消息投影各自按独立的事件日志构建。
const ctx = new Context()
new SessionDataService(ctx)
new SessionStore(ctx)
after(() => ctx.fiber.dispose())

export function createTestSession(id, events, header = buildSessionHeader(id)) {
  const log = checkSessionLog(id, header, events, undefined, 'snapshot')
  const data = new ArraySessionData(log, ctx.sessionData)
  return Session.fromData(data, {mode: events === undefined ? 'create' : 'restore'})
}
