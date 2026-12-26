// @local/dsh-group-mode 0.3.3-rc.4 的成员会话用任务通知唤醒。来源须由正在运行的频道服务确认。
const unavailable = '生图需要由本机用户发起，或由频道成员先用 channel_read 领取本轮派工。'

export function channelImageGuard(ctx, exec, turn) {
  const group = ctx.get('groupMode')
  const entry = group?.current?.(exec.agent)
  if (!entry) throw new Error('如需通过其他插件派发生图任务，请在「ChatGPT 订阅 → 生图设置」开启「允许跨会话生图」。')
  if (entry.turn !== turn || entry.claims?.size !== 1 || !group.store?.read) throw new Error(unavailable)
  const [claim] = entry.claims.values()
  const ref = claim.ref
  const rootName = exec.parent ? 'run_code' : 'codex_generate_image'
  const live = () => {
    const route = group.routes.get(exec.agent.id)
    return ctx.get('groupMode')?.current?.(exec.agent) === entry &&
      entry.claims.size === 1 && entry.claims.get(ref.taskId) === claim && claim.read &&
      !claim.cancelled && !claim.settled && !ref.leaderNoticeId && group.notices.get(ref.noticeId) === ref &&
      route && !route.removed && route.channelId === ref.channelId && route.memberId === ref.memberId && route.cwd === ref.cwd &&
      ref.sessionId === exec.agent.session.id && entry.calls.get(exec.rootCallId) === rootName
  }
  if (!live()) throw new Error(unavailable)

  return async () => {
    // 转交后的子任务沿用 requestId，交办人可以是组长。仅使用频道服务保存的路径、成员和任务标识。
    if (!live()) throw new Error(unavailable)
    let channel
    try { channel = await group.store.read(ref.cwd, ref.channelId) }
    catch { throw new Error('暂时无法读取当前频道的任务记录，请在频道中检查任务状态后重试。') }
    const task = channel.tasks.find(row => row.id === ref.taskId)
    const receipt = task?.receipts.find(row => row.noticeId === ref.noticeId)
    const member = channel.members.find(row => row.id === ref.memberId && !row.removedAt)
    const userRequest = channel.messages.some(row => row.id === ref.requestId &&
      row.kind === 'message' && row.author?.kind === 'user')
    if (!live() || !userRequest || channel.sessionId !== ref.anchorId || member?.sessionId !== ref.sessionId ||
      task?.status !== 'delivering' || task.memberId !== ref.memberId || task.noticeId !== ref.noticeId ||
      task.requestId !== ref.requestId || !receipt?.receiptId || receipt.settledTool ||
      receipt.sessionId !== ref.sessionId || receipt.turn !== turn) throw new Error(unavailable)
  }
}
