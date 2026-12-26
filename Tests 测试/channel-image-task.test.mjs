import assert from 'node:assert/strict'
import test from 'node:test'
import { channelImageGuard } from '../channel-image-task.js'

function dispatch() {
  const ref = {taskId:'child', noticeId:'delivery', memberId:'artist', sessionId:'artist-session', requestId:'human-post',
    channelId:'channel', anchorId:'anchor', cwd:'workspace'}
  const receipt = {receiptId:'read', noticeId:ref.noticeId, sessionId:ref.sessionId, turn:3}
  const task = {id:ref.taskId, memberId:ref.memberId, noticeId:ref.noticeId, requestId:ref.requestId, status:'delivering',
    assignedBy:{kind:'member', id:'leader'}, receipts:[receipt]}
  const member = {id:ref.memberId, sessionId:ref.sessionId}
  const post = {id:ref.requestId, kind:'message', author:{kind:'user'}}
  const channel = {sessionId:ref.anchorId, tasks:[task], members:[member], messages:[post]}
  const agent = {id:ref.sessionId, session:{id:ref.sessionId}}
  const exec = {agent, rootCallId:'root'}
  const claim = {read:true, ref}
  const entry = {turn:3, claims:new Map([[ref.taskId,claim]]), calls:new Map([['root','codex_generate_image']])}
  const group = {current:caller => caller===agent ? entry : null, store:{read:async()=>channel},
    routes:new Map([[agent.id,ref]]), notices:new Map([[ref.noticeId,ref]])}
  const ctx = {get:name=>name==='groupMode' ? group : undefined}
  return {ctx, exec, entry, ref, receipt, claim, task, member, post, group, check:()=>channelImageGuard(ctx,exec,3)}
}

test('频道子任务可追溯到用户首帖，领取者和根工具必须与本轮一致', async () => {
  const x = dispatch()
  await x.check()()
  x.exec.parent = {name:'run_code'}
  assert.throws(x.check)
  x.entry.calls.set('root','run_code')
  await x.check()()
  for (const invalidate of [
    x=>{x.claim.read=false}, x=>{x.ref.leaderNoticeId='blocked'}, x=>{x.entry.claims.set('other',x.claim)},
    x=>{x.receipt.turn--}, x=>{x.member.removedAt=1}, x=>{x.task.noticeId='previous'},
    x=>{x.post.author.kind='member'}, x=>{x.task.requestId='other'}, x=>{x.group.notices.clear()},
  ]) {
    const sample=dispatch()
    invalidate(sample)
    await assert.rejects(async()=>sample.check()(), /领取本轮派工/)
  }
})

test('读取收据或参考图期间失效的频道任务不能启动生图', async () => {
  const x = dispatch()
  const verify = x.check()
  const read = x.group.store.read
  x.group.store.read = async () => {x.claim.cancelled=true; return read()}
  await assert.rejects(verify, /领取本轮派工/)
  x.claim.cancelled=false
  x.ctx.get=()=>undefined
  await assert.rejects(verify, /领取本轮派工/)
})
