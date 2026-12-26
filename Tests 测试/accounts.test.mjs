import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { LlmRuntime } from '@deepseek-ai/dsh-llm'
import { openAccounts, quotaFromHeaders } from '../accounts.js'
import { mergeObservation, noteCatalogCheck, quotaFromEvent, quotaView } from '../quota.js'
import { openPreferences } from '../preferences.js'
import { createService } from '../index.js'

const noLocalCodex = async () => ({ status: 'not_installed' })

function memoryCredentials(initial) {
  const records = new Map()
  let queue = Promise.resolve()
  return {
    readRecord: async key => structuredClone(records.get(key) ?? initial),
    modifyRecord(key, mutate) {
      const task = queue.then(async () => {
        const next = await mutate(structuredClone(records.get(key) ?? initial))
        if (next !== undefined) records.set(key, structuredClone(next))
        return structuredClone(records.get(key) ?? initial)
      })
      queue = task.catch(() => {})
      return task
    }
  }
}

async function waitFor(predicate) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return
    await new Promise(done => setTimeout(done, 10))
  }
  assert.fail('等待模拟目录更新超时')
}

function deferred() {
  let resolve, reject
  const promise = new Promise((ok, failed) => { resolve = ok; reject = failed })
  return { promise, resolve, reject }
}

function simulatedCodex() {
  const identities = new Map(), attempts = new Map(), reads = [], chats = [], images = []
  const catalog = [{ slug: 'fixture', display_name: 'Fixture', visibility: 'list', context_window: 1000000 }]
  return {
    identities, attempts, reads, chats, images, catalogRows: catalog,
    state: id => ({ status: identities.has(id) ? 'linked' : attempts.has(id) ? 'pending' : 'idle' }),
    async identify(id) { return identities.get(id) },
    async start(id, expected, signal) {
      const gate = deferred()
      const completed = gate.promise.then(identity => {
        signal.throwIfAborted()
        if (expected && (expected.email !== identity.email || (expected.accountId && expected.accountId !== identity.accountId))) throw new Error('模拟身份不匹配')
        identities.set(id, identity)
        return identity
      }).finally(() => attempts.delete(id))
      attempts.set(id, gate)
      return { url: 'https://auth.openai.com/oauth/authorize?state=fixture', completed }
    },
    async cancel(id) { attempts.get(id)?.reject(new Error('模拟取消')) },
    async disconnect(id) { identities.delete(id) },
    async dispose() { for (const gate of attempts.values()) gate.reject(new Error('模拟退出')) },
    async catalog(id, expected) { assert.equal(expected.email, identities.get(id).email); return catalog },
    async read(id, expected) {
      reads.push(id)
      assert.equal(expected.accountId, identities.get(id).accountId)
      return { status: 'ok', observation: { plan: 'pro', windows: [
        { name: 'secondary', minutes: 10080, usedPercent: 100, resetAt: null }],
        credits: { balance: '0', hasCredits: false, unlimited: false, unit: 'credits' } } }
    },
    async generateImage(id, expected, input) { images.push(id); assert.equal(expected.email, identities.get(id).email); return input.prompt },
    async withAccountPeer(id, expected, signal, fn) { chats.push(id); assert.equal(expected.email, identities.get(id).email); return fn(id, signal) },
  }
}

const person = (email, workspace) => ({ email, accountId: workspace, plan: 'pro', userId: email })
const record = rows => ({ kind: 'grant', payload: { version: 1, hostId: 'test', accounts: rows } })

async function enroll(repo, codex, identity, id) {
  const result = await repo.beginLogin(id)
  assert.deepEqual(Object.keys(result), ['url'])
  assert.equal(new URL(result.url).origin, 'https://auth.openai.com')
  assert.equal(repo.loginStatus().status, 'pending')
  const [[key, gate]] = codex.attempts
  gate.resolve(identity)
  await waitFor(() => repo.loginStatus().status !== 'pending')
  return key
}

test('旧缓存的模型保留原有勾选，新同步的模型自动启用且尊重手工窗口及关闭', async t => {
  const directory = mkdtempSync(join(resolve(process.env.DSH_TEST_DATA || '.'), 'model-defaults-'))
  const id = 'account-a', codex = simulatedCodex(), prefs = openPreferences(directory)
  const identity = person('a@example.test', 'space')
  const model = slug => ({ ...codex.catalogRows[0], slug })
  const cached = [model('already-on'), model('default-off'), model('manually-off')]
  const discovery = model('new')
  const noWindow = { ...model('missing-window'), context_window: null }
  codex.identities.set(id, identity)
  const credentials = memoryCredentials(record([{ id, label:'A', email:identity.email, userId:identity.userId,
    chatgptAccountId:identity.accountId, generation:'stored', authMode:'codex', models:cached }]))
  prefs.update('already-on', { enabled:true, window:512000 })
  prefs.update('manually-off', { enabled:false, window:128000 })
  let reads = 0, service
  codex.catalog = async () => { reads++; return [...cached, discovery, noWindow] }
  const accounts = await openAccounts(directory, () => service?.sync(), credentials, codex, () => 'auto',
    noLocalCodex, prefs.initializeModelDefaults)
  const ctx = new Context(), runtime = new LlmRuntime(ctx)
  service = createService(accounts, prefs)
  service.connect(ctx)
  t.after(async () => { service.dispose(); await accounts.dispose(); await ctx.fiber.dispose() })
  const list = async () => (await runtime.listModels('chatgpt-' + id)).map(row => row.id)
  assert.deepEqual(await list(), ['already-on'])
  assert.equal(reads, 0)
  await service.call('setQuotaReminder', { id, enabled:false })
  assert.equal((await service.call('snapshot', {})).accounts[0].quotaReminder,false)
  await assert.rejects(service.call('setQuotaReminder', { id:'unknown-account', enabled:true }), /账号/)
  assert.equal(reads, 0)
  assert.deepEqual(await service.call('sync', { id }), {ok:true,total:5,added:2})
  assert.equal(reads, 1)
  assert.deepEqual(await list(), ['already-on','new','missing-window'])
  const snapshot = async () => (await service.call('snapshot', {})).accounts[0]
  assert.equal((await snapshot()).models.find(m => m.id === 'missing-window').enabled, true)
  assert.deepEqual(prefs.get('already-on'), { enabled:true, window:512000 })
  assert.deepEqual(prefs.get('manually-off'), { enabled:false, window:128000 })
  assert.equal(prefs.get('default-off').enabled, false)
  await service.call('model', { modelId:'new', enabled:false })
  await service.call('model', { modelId:'missing-window', window:256000 })
  assert.deepEqual(await service.call('sync', { id }), {ok:true,total:5,added:0})
  assert.deepEqual(await list(), ['already-on','missing-window'])
  const astra = {...model('gpt-6.3-astra'), context_window:272000, max_context_window:872000}
  codex.catalog = async () => [astra, ...cached, discovery, noWindow, astra, {...model('private'), visibility:'hide'}]
  assert.deepEqual(await service.call('sync', { id }), {ok:true,total:6,added:1})
  assert.deepEqual(await list(), [astra.slug,'already-on','missing-window'])
  const before = await snapshot()
  assert.equal(before.models[0].effectiveWindow, 872000)
  codex.catalog = async () => { throw new Error('离线') }
  await assert.rejects(service.call('sync', { id }), /离线/)
  assert.deepEqual(await snapshot(), before)
  assert.deepEqual(await list(), [astra.slug,'already-on','missing-window'])
  const reopened = openPreferences(directory)
  reopened.initializeModelDefaults([...cached, discovery, noWindow].map(row => row.slug))
  assert.deepEqual(reopened.get('new'), { enabled:false, window:null })
  assert.deepEqual(reopened.get('missing-window'), { enabled:true, window:256000 })
  assert.equal(reopened.get('future').enabled, true)
})

test('账号提醒和压缩触发点默认开启，手动关闭后重启仍保留，删除账号只清理本账号设置', () => {
  const directory = mkdtempSync(join(resolve(process.env.DSH_TEST_DATA || '.'), 'quota-reminder-'))
  const prefs = openPreferences(directory)
  assert.equal(prefs.quotaReminder('a'),true)
  assert.equal(prefs.showThreshold(),true)
  prefs.setQuotaReminder('a',false)
  prefs.setQuotaReminder('b',false)
  prefs.setFast('session','b','model',true)
  prefs.setShowThreshold(true)
  const reopened = openPreferences(directory)
  assert.equal(reopened.quotaReminder('a'),false)
  assert.equal(reopened.quotaReminder('b'),false)
  assert.equal(reopened.quotaReminder('c'),true)
  assert.equal(reopened.showThreshold(),true)
  reopened.clearAccount('a')
  assert.equal(reopened.quotaReminder('a'),true)
  assert.equal(reopened.quotaReminder('b'),false)
  assert.equal(reopened.isFast('session','b','model'),true)
  reopened.setShowThreshold(false)
  assert.equal(openPreferences(directory).showThreshold(),false)
})

test('生图默认跟随会话；固定账号、启停与聊天来源独立，失效时保留原选择', async () => {
  const directory = mkdtempSync(join(resolve(process.env.DSH_TEST_DATA || '.'), 'image-account-'))
  const accounts = [{id:'A',connected:true,models:[]}, {id:'B',connected:true,models:[]}]
  const prefs = openPreferences(directory)
  const service = createService({list:()=>accounts, loginStatus:()=>({status:'idle'}), async remove(id) {
    accounts.splice(accounts.findIndex(row=>row.id===id),1)
  }}, prefs)
  const view = () => service.call('snapshot', {})
  assert.equal((await view()).imageEnabled,true)
  assert.equal((await view()).imageAccount,null)
  assert.equal((await view()).allowPluginImageRequests,false)
  await service.call('setImageAccount',{id:'B'})
  assert.equal(openPreferences(directory).allowPluginImageRequests(),false,'升级旧偏好时跨会话生图默认关闭')
  await service.call('setAllowPluginImageRequests',{enabled:true})
  await service.call('setImageEnabled',{enabled:false})
  assert.equal(openPreferences(directory).imageEnabled(),false)
  assert.equal(openPreferences(directory).imageAccount(),'B')
  assert.equal(openPreferences(directory).allowPluginImageRequests(),true)
  await assert.rejects(service.call('setAllowPluginImageRequests',{enabled:'true'}), /开关/)
  await assert.rejects(service.call('setImageEnabled',{enabled:'yes'}), /开关/)
  accounts[1].connected=false
  await assert.rejects(service.call('setImageAccount',{id:'B'}), /登录/)
  await service.call('remove',{id:'B'})
  assert.equal((await view()).imageAccount,'B','已移除的固定账号不可悄悄切回跟随')
  await assert.rejects(service.call('setImageAccount',{id:'removed'}), /登录/)
  await service.call('setImageAccount',{})
  await service.call('setImageEnabled',{enabled:true})
  assert.equal((await view()).imageAccount,null)
  assert.equal((await view()).imageEnabled,true)
  assert.equal((await view()).allowPluginImageRequests,true)
  await service.call('setAllowPluginImageRequests',{enabled:false})
  assert.equal(openPreferences(directory).allowPluginImageRequests(),false)
})

test('只读取账号额度窗口，普通 API 限流与缺失字段分别处理', () => {
  assert.equal(quotaFromHeaders({ 'x-ratelimit-remaining-tokens': '42' }), null)
  const result = quotaFromHeaders({ 'x-codex-primary-used-percent': '0',
    'x-codex-primary-window-minutes': '300', 'x-codex-secondary-used-percent': '123' }, 0)
  assert.deepEqual(result.windows, [{ name: 'primary', minutes: 300, usedPercent: 0, resetAt: null }])
})

test('额度的确数、缺失、限额分组、过期与不限量', () => {
  assert.equal(quotaFromHeaders({ 'x-codex-primary-used-percent': '0' }), null)
  assert.equal(quotaFromHeaders({ 'x-codex-credits-balance': '-2.2' }), null)
  const creditsOnly = quotaFromHeaders({ 'x-codex-credits-balance': '0.000' }, 1000)
  assert.equal(creditsOnly.credits.balance, '0.000')
  assert.equal(creditsOnly.credits.hasCredits, null)
  assert.equal(quotaFromEvent({ type: 'response.completed', credits: { balance: '5' } }), null)
  const scoped = quotaFromEvent({ type: 'codex.rate_limits', metered_limit_name: 'limited_model',
    rate_limits: { primary: { used_percent: 90 } }, credits: { unlimited: true }, plan_type: 'pro' }, 2000)
  assert.deepEqual(scoped.windows, [])
  const unlimited = quotaView(mergeObservation(mergeObservation({}, creditsOnly), scoped), 2100)
  assert.equal(unlimited.credits.balance, null)
  assert.equal(unlimited.credits.unlimited, true)
  assert.equal(unlimited.credits.stale, false)
  assert.equal(unlimited.plan, 'pro')
  assert.equal(quotaView(mergeObservation({}, creditsOnly), 1000 + 15 * 60000).credits.staleReason, 'expired')
})

test('自动目录查询不抹掉仍然有效的对话额度，不延长其采样时间', () => {
  const sampled = Date.now() - 60000
  const event = quotaFromEvent({ type: 'codex.rate_limits', plan_type: 'pro',
    rate_limits: { primary: { used_percent: 0, window_minutes: 10080 } }, credits: { balance: '0' } }, sampled)
  const stored = mergeObservation({}, event)
  for (const failure of [null, new Error('模拟目录断网')]) {
    const checked = noteCatalogCheck(stored, null, false, failure, sampled + 1000)
    const shown = quotaView(checked)
    assert.equal(shown.refreshOutcome, failure ? 'error' : 'not_reported')
    for (const row of [shown.windows[0], shown.credits]) {
      assert.equal(row.stale, false)
      assert.equal(row.updatedAt, new Date(sampled).toISOString())
    }
    assert.equal(quotaView(checked, sampled + 15 * 60000).windows[0].stale, true)
  }
})

test('一次登录立即同步当前账号的模型和额度，对话与生图均复用同一账号', async t => {
  const codex = simulatedCodex(), credentials = memoryCredentials()
  const repo = await openAccounts(process.cwd(), undefined, credentials, codex, () => 'auto', noLocalCodex)
  t.after(() => repo.dispose())
  const id = await enroll(repo, codex, person('a@example.test', 'workspace-a'))
  await waitFor(() => repo.list()[0]?.models.length && repo.list()[0].quota.credits)
  const [a] = repo.list()
  assert.equal(a.id, id)
  assert.equal(repo.loginStatus().accountId, id)
  assert.equal(a.connected, true)
  assert.equal(a.models[0].context_window, 1000000)
  assert.equal(a.quota.credits.balance, '0')
  assert.equal(a.quota.windows[0].usedPercent, 100)
  assert.ok(repo.ownsImageProvider('chatgpt-' + id))
  const signal = new AbortController().signal
  assert.equal(await repo.withChatPeer(id, a.quotaGeneration, signal, async peer => peer), id)
  assert.equal(await repo.generateImage('chatgpt-' + id, a.quotaGeneration, { prompt: '树', signal }), '树')
  assert.deepEqual(codex.chats, [id]); assert.deepEqual(codex.images, [id])
  await repo.rename(id, '个人账号')
  const reopened = await openAccounts(process.cwd(), undefined, credentials, codex, () => 'auto', noLocalCodex)
  t.after(() => reopened.dispose())
  assert.equal(reopened.list()[0].label, '个人账号')
  assert.equal(reopened.list()[0].quotaGeneration, a.quotaGeneration)
})

test('原地重登按失败的会话和账号授权打开；并发、选错工作区和取消均不换号，成功后旧按钮失效', async t => {
  const codex = simulatedCodex()
  const accounts = await openAccounts(process.cwd(), undefined, memoryCredentials(), codex, () => 'auto', noLocalCodex)
  t.after(() => accounts.dispose())
  const service = createService(accounts,{})
  const identity = person('recover@example.test','original-space')
  const id = await enroll(accounts,codex,identity)
  const other = await enroll(accounts,codex,person('chat@example.test','other-space'))
  const generation = accounts.replayScope(id)
  const key = service.recovery.record('image','thread',id,generation,{callId:'call', rootCallId:'call', turn:1,step:1})
  const begin = () => service.call('beginRecovery',{sessionId:'thread',key})
  assert.equal((await service.call('recoveryRead',{sessionId:'elsewhere'})).items.length,0)
  await assert.rejects(service.call('beginRecovery',{sessionId:'other',key}))
  assert.equal((await begin()).accountId,id)
  await assert.rejects(begin())
  await assert.rejects(service.call('cancelLogin',{id:other}))
  assert.equal(accounts.loginStatus().accountId,id)
  await service.call('cancelLogin',{id})
  assert.equal(accounts.replayScope(id),generation)
  assert.equal((await begin()).accountId,id)
  codex.attempts.get(id).resolve({...identity,accountId:'wrong-space'})
  await waitFor(()=>accounts.loginStatus().status === 'error')
  assert.deepEqual(codex.identities.get(id),identity)
  assert.equal(accounts.replayScope(id),generation)
  await begin()
  codex.attempts.get(id).resolve(identity)
  await waitFor(()=>accounts.loginStatus().status === 'complete')
  assert.notEqual(accounts.replayScope(id),generation)
  assert.equal(accounts.list().length,2)
  assert.equal(accounts.loginStatus().accountId,id)
  await assert.rejects(begin())
  assert.deepEqual((await service.call('recoveryRead',{sessionId:'thread'})).items,[])
  assert.deepEqual(codex.images,[])
  assert.deepEqual(codex.chats,[])
})

test('取消不会留下账号；重复身份拒绝且释放新绑定，同邮箱不同工作区分别保存', async t => {
  const codex = simulatedCodex()
  const repo = await openAccounts(process.cwd(), undefined, memoryCredentials(), codex, () => 'auto', noLocalCodex)
  t.after(() => repo.dispose())
  await repo.beginLogin()
  assert.deepEqual(repo.list(), [])
  await assert.rejects(repo.beginLogin(), /完成或取消/)
  await repo.cancelLogin()
  assert.deepEqual(repo.list(), [])
  const email = 'same@example.test'
  const one = await enroll(repo, codex, person(email, 'a'))
  await enroll(repo, codex, person(email, 'a'))
  assert.equal(repo.loginStatus().status, 'error')
  assert.match(repo.loginStatus().message, /已在列表/)
  assert.deepEqual([...codex.identities.keys()], [one])
  const two = await enroll(repo, codex, person(email, 'b'))
  assert.deepEqual(repo.list().map(row => row.id), [one, two])
  assert.notEqual(repo.list()[0].label, repo.list()[1].label)
  const previous = repo.replayScope(two)
  await repo.signOut(two)
  assert.equal(repo.list()[1].connected, false)
  assert.ok(codex.identities.has(one))
  await enroll(repo, codex, person(email, 'a'), two)
  assert.equal(repo.loginStatus().status, 'error')
  assert.ok(!codex.identities.has(two))
  await enroll(repo, codex, person(email, 'b'), two)
  assert.equal(repo.loginStatus().status, 'complete')
  assert.notEqual(repo.replayScope(two), previous)
})

test('准备登录地址时取消能重试，原请求不能再打开登录页', async t => {
  const codex = simulatedCodex(), started = deferred(), release = deferred()
  const original = codex.start
  codex.start = async (id, expected, signal) => {
    started.resolve()
    await release.promise
    signal.throwIfAborted()
    return original(id, expected, signal)
  }
  const repo = await openAccounts(process.cwd(), undefined, memoryCredentials(), codex, () => 'auto', noLocalCodex)
  t.after(() => repo.dispose())
  const waiting = assert.rejects(repo.beginLogin(), { name: 'AbortError' })
  await started.promise
  const cancelled = repo.cancelLogin()
  release.resolve()
  await Promise.all([waiting, cancelled])
  assert.equal(repo.loginStatus().status, 'idle')
  assert.deepEqual(repo.list(), [])
  await enroll(repo, codex, person('retry@example.test', 'work'))
  assert.equal(repo.loginStatus().status, 'complete')
})

test('0.8 已有绑定可以复用，旧订阅授权需要重新登录，目录更换后才重新登记', async t => {
  const codex = simulatedCodex(), identity = person('one@example.test', 'workspace')
  const rows = ['active', 'unbound'].map(id => ({ id, email: identity.email, chatgptAccountId: 'workspace', label: id,
    generation: 'old-' + id, tokens: { accessToken: 'fixture', scopes: ['chatgpt.tokens.use.direct'] }, models: [{ slug: 'old' }] }))
  codex.identities.set('active', identity)
  const repo = await openAccounts(process.cwd(), undefined, memoryCredentials(record(rows)), codex)
  t.after(() => repo.dispose())
  assert.deepEqual(repo.list().map(a => a.connected), [true, false])
  assert.deepEqual(repo.list()[0].models, [])
  assert.notEqual(repo.replayScope('active'), 'old-active')
  await repo.refreshModels('active')
  assert.equal(repo.list()[0].models[0].slug, 'fixture')
  assert.equal(JSON.stringify(repo.list()).includes('accessToken'), false)
  assert.equal(repo.ownsImageProvider('chatgpt-unbound'), false)
  await assert.rejects(repo.withChatPeer('unbound', 'old-unbound', null, () => '不应执行'), /登录/)
})

test('重启能恢复官方已经确认的登录，但不展示未完成的账号', async t => {
  const codex = simulatedCodex()
  codex.identities.set('done', person('done@example.test', 'w'))
  codex.identities.set('duplicate', person('done@example.test', 'w'))
  codex.identities.set('returning', person('returning@example.test', 'w'))
  const rows = ['done', 'waiting'].map(id => ({ id, generation: null, registering: Date.now() }))
  rows.push({ id: 'duplicate', generation: null, registering: Date.now() },
    { id: 'returning', generation: null, label: '旧账号', email: 'returning@example.test', chatgptAccountId: 'w', authMode: 'codex' })
  const repo = await openAccounts(process.cwd(), undefined, memoryCredentials(record(rows)), codex)
  t.after(() => repo.dispose())
  assert.deepEqual(repo.list().map(a => [a.id, a.connected]), [['done', true], ['returning', true]])
  assert.deepEqual([...codex.identities.keys()], ['done', 'returning'])
})

test('取消和退出立即终止会话或生图，重新登录不能复用旧会话代次', async t => {
  const codex = simulatedCodex(), repo = await openAccounts(process.cwd(), undefined, memoryCredentials(), codex)
  t.after(() => repo.dispose())
  const identity = person('a@example.test', 'work'), id = await enroll(repo, codex, identity)
  const gen = repo.replayScope(id), started = deferred()
  const peer = repo.withChatPeer(id, gen, null, async (_peer, signal) => {
    started.resolve()
    await new Promise((_ok, fail) => signal.addEventListener('abort', () => fail(signal.reason), { once: true }))
  })
  await started.promise
  const stopped = assert.rejects(peer, /退出/)
  await repo.signOut(id)
  await stopped
  await enroll(repo, codex, identity, id)
  await assert.rejects(repo.generateImage('chatgpt-' + id, gen, { prompt: '树' }), /登录/)
  await repo.remove(id)
  assert.deepEqual(repo.list(), [])
})

test('不同额度来源分别读取，切换时迟到的旧请求不覆盖新来源', async t => {
  const codex = simulatedCodex(), credentials = memoryCredentials()
  let source = 'codex_managed', localReads = 0
  const repo = await openAccounts(process.cwd(), undefined, credentials, codex, () => source, async () => {
    localReads++
    return { status: 'ok', observation: { plan: 'plus', windows: [{ name: 'primary', usedPercent: 14, minutes: 300 }] } }
  })
  t.after(() => repo.dispose())
  const id = await enroll(repo, codex, person('c@example.test', 'ws'))
  await waitFor(() => repo.list()[0].quota.credits)
  const gate = deferred(), started = deferred()
  codex.read = async () => { started.resolve(); return gate.promise }
  const pending = repo.refreshQuota(id)
  await started.promise
  source = 'local_codex'; repo.quotaSourceChanged()
  assert.equal((await repo.refreshQuota(id)).plan, 'plus')
  gate.resolve({ status: 'ok', observation: { plan: 'stale', windows: [] } })
  assert.equal((await pending).source, 'local_codex')
  source = 'codex_managed'; repo.quotaSourceChanged()
  assert.equal(repo.list()[0].quota.credits.balance, '0')
  assert.equal(repo.list()[0].plan, 'pro')
  assert.equal(localReads, 1)
  const generation = repo.replayScope(id)
  assert.equal(await repo.recordRateLimits(id, { rateLimits: { limitId:'codex', secondary: { usedPercent: 40, windowDurationMins: 10080 } } }, generation), true)
  assert.equal(repo.list()[0].quota.windows[0].usedPercent, 40)
  assert.equal(await repo.recordRateLimits(id, { rateLimits: {} }, 'expired'), false)
  await repo.recordLimit(id, generation)
  assert.equal(repo.list()[0].quota.status, 'limited')
  await repo.recordAccepted(id, generation)
  assert.equal(repo.list()[0].quota.status, 'available')
  codex.read = async () => {
    codex.identities.delete(id)
    return { status: 'not_logged_in' }
  }
  await repo.refreshQuota(id)
  assert.equal(repo.replayScope(id), null)
  assert.equal(repo.ownsImageProvider('chatgpt-' + id), false)
})

test('账号层将持续任务摘要交给绑定的登录，原样转发回调与返回值', async t => {
  const codex = simulatedCodex()
  const repo = await openAccounts(process.cwd(), undefined, memoryCredentials(), codex, () => 'auto', noLocalCodex)
  t.after(() => repo.dispose())
  const id = await enroll(repo, codex, person('a@example.test', 'workspace-a'))
  const task = {model: 'fixture', at: 1, key: 'a'.repeat(64)}
  codex.withAccountPeer = async (account, expected, signal, fn, received, modelId) => {
    assert.equal(modelId, task.model)
    assert.equal(account, id)
    assert.equal(expected.accountId, 'workspace-a')
    assert.equal(received, task)
    return fn('isolated', signal)
  }
  const result = await repo.withChatPeer(id, repo.list()[0].quotaGeneration, null, async peer => peer, task, task.model)
  assert.equal(result, 'isolated')
})
