import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { openAccountStore } from './accounts-storage.js'
import { readLocalCodexQuota, mapObservation } from './local-codex-quota.js'
import { providerId } from './adapter-models.js'
import { mergeObservation, needsLocalQuota, noteResponse, quotaView } from './quota.js'

export { quotaFromHeaders } from './quota.js'

// 工作区编号可以由多个用户共用；同一邮箱也可以加入多个工作区。
function sameIdentity(a, b) {
  const matchUser = a.userId && b.userId ? a.userId === b.userId : a.email && a.email.toLowerCase() === b.email?.toLowerCase()
  return Boolean(matchUser && (a.accountId || null) === (b.accountId || null))
}

function publicModels(rows) {
  if (!Array.isArray(rows)) throw new Error('模型目录格式无法识别，请稍后重新同步')
  const allowed = ['slug', 'display_name', 'visibility', 'context_window', 'max_context_window', 'context_window_options',
    'default_context_window', 'effective_context_window_percent', 'max_output_tokens', 'max_output',
    'input_modalities', 'supported_reasoning_levels', 'supported_reasoning_efforts', 'default_reasoning_level', 'default_reasoning_effort',
    'service_tiers', 'default_service_tier', 'additional_speed_tiers', 'is_default', 'supports_reasoning_summaries']
  const seen = new Set()
  const models = []
  for (const row of rows) {
    if (row?.visibility !== 'list' || typeof row.slug !== 'string' || !row.slug || seen.has(row.slug)) continue
    seen.add(row.slug)
    models.push(Object.fromEntries(allowed.filter(key => Object.hasOwn(row, key)).map(key => [key, row[key]])))
  }
  return models
}

export async function openAccounts(stateDir, onChange = () => {}, credentials, managed, getQuotaSource = () => 'auto',
  localQuotaReader = readLocalCodexQuota, initializeModelDefaults) {
  const store = await openAccountStore(stateDir, credentials)
  let state = store.initial
  initializeModelDefaults?.(state.accounts.flatMap(row => (row.models || []).map(model => model.slug ?? model.id)))
  let staged = null
  let tail = Promise.resolve()
  let closed = false
  let login = null
  let status = { status: 'idle', message: '' }
  const syncs = new Map()
  const quotaSyncs = new Map()
  let sourceEpoch = 0
  const signingOut = new Set()
  const pendingLimits = new Map()
  const jobs = new Set()
  const enrolled = row => !row.registering && row.authMode === 'codex' && Boolean(row.generation)
  const connected = row => enrolled(row) && managed.state(row.id).status === 'linked'
  function catalogChanged(before, after) {
    const previous = before.accounts.filter(enrolled), next = after.accounts.filter(enrolled)
    return previous.length !== next.length || previous.some((a, index) => {
      const b = next[index]
      return a.id !== b.id || a.label !== b.label || a.generation !== b.generation || !isDeepStrictEqual(a.models, b.models)
    })
  }
  function checkOpen() { if (closed) throw new Error('账号服务已关闭') }
  function serial(work) {
    const task = tail.then(async () => {
      checkOpen()
      let value, failure, notify = false
      state = await store.transaction(async latest => {
        state = latest
        staged = null
        try { value = await work() } catch (error) { failure = error }
        if (staged) notify = catalogChanged(latest, staged)
        for (const job of jobs) {
          const row = (staged || latest).accounts.find(row => row.id === job.id)
          if (!sameGrant(row, job.generation)) job.controller.abort(new Error('会话账号授权已更改'))
        }
        return staged
      })
      if (notify && !closed) Promise.resolve().then(() => onChange()).catch(() => {})
      if (failure) throw failure
      return value
    })
    tail = task.catch(() => {})
    return task
  }
  function get(id) {
    const item = state.accounts.find(a => a.id === id)
    if (!item) throw new Error('找不到所选账号')
    return item
  }
  async function saveRows(rows) {
    staged = { ...state, accounts: rows }
  }
  async function update(account, patch) {
    await saveRows(state.accounts.map(row => row.id === account.id ? { ...row, ...patch } : row))
  }
  function localIdentity(account, rows = state.accounts) {
    const email = account.email?.trim().toLowerCase() || ''
    return { email, userId: account.userId || null, accountId: account.chatgptAccountId || null, plan: account.plan || null,
      generation: account.generation, ambiguousEmail: Boolean(email && rows.some(row => !row.registering && row.id !== account.id && row.email?.trim().toLowerCase() === email)) }
  }
  function accountQuota(account, source = getQuotaSource(), useLocal = true) {
    if (!connected(account)) return quotaView({}, Date.now(), null, null, null, source)
    const data = account.quota || {}
    let local = useLocal ? data.localCodex : null
    if (local?.data && !local.ambiguousEmail && localIdentity(account).ambiguousEmail) local = { status: 'unverified' }
    const view = quotaView(data, Date.now(), null, local, data.managedCodex, source)
    if (!view.plan && source !== 'local_codex' && account.plan) {
      view.plan = account.plan
      view.planSource = 'codex_managed'
    }
    return view
  }
  function list() {
    return state.accounts.filter(a => !a.registering).map(a => {
      const active = connected(a), quota = accountQuota(a)
      return { id: a.id, label: a.label, email: a.email || null, plan: quota.plan,
        quotaGeneration: active ? a.generation : null, chatgptAccountId: a.chatgptAccountId || null, managedLogin: managed.state(a.id),
        connected: active, signedIn: active, models: active ? structuredClone(a.models || []) : [], syncedAt: a.syncedAt || null, quota }
    })
  }
  function sameGrant(row, generation) {
    return row && generation && !closed && !signingOut.has(row.id) && row.generation === generation && connected(row)
  }
  function ownsImageProvider(provider) {
    return state.accounts.some(row => connected(row) && providerId(row.id) === provider)
  }
  function imageGeneration(id) {
    const row = state.accounts.find(account => account.id === id)
    return row && connected(row) ? row.generation : null
  }
  async function accountOperation(id, generation, signal, run) {
    const controller = new AbortController()
    const stop = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    const job = { id, generation, controller }
    async function verify() {
      const { accounts } = await store.read()
      stop.throwIfAborted()
      const row = accounts.find(a => a.id === id)
      if (generation && row?.expiredGeneration === generation && !row.generation)
        throw Object.assign(new Error('账号需要使用 ChatGPT 重新登录。'), {reason:'not_logged_in'})
      if (!sameGrant(row, generation)) throw new Error('所选账号的登录已更改，请使用 ChatGPT 重新登录或重新发送请求。')
      return localIdentity(row, accounts)
    }
    jobs.add(job)
    try {
      const expected = await verify()
      const result = await run(expected, stop)
      const after = await verify()
      if (!sameIdentity(expected, after) || (!after.accountId && after.ambiguousEmail)) throw new Error('账号身份已更改，请重试。')
      return result
    } finally { jobs.delete(job) }
  }
  function withChatPeer(id, generation, signal, callback, task, modelId) {
    return accountOperation(id, generation, signal, (expected, stop) => managed.withAccountPeer(id, expected, stop, callback, task, modelId))
  }
  async function generateImage(provider, generation, input) {
    const row = state.accounts.find(account => providerId(account.id) === provider)
    if (!row) throw new Error('找不到当前会话的 ChatGPT 账号。')
    return accountOperation(row.id, generation, input.signal, (expected, signal) =>
      managed.generateImage(row.id, expected, { ...input, signal }))
  }
  function refreshCatalog(id) {
    checkOpen()
    const row = get(id), generation = row.generation
    const key = JSON.stringify([id, generation])
    if (syncs.has(key)) return syncs.get(key)
    const task = accountOperation(id, generation, null, async (expected, signal) => {
      const models = publicModels(await managed.catalog(id, expected, signal))
      await serial(async () => {
        const account = get(id)
        if (!sameGrant(account, generation)) throw new Error('账号已更改，请重新同步')
        await update(account, { models, syncedAt: new Date().toISOString() })
      })
      return models
    }).finally(() => syncs.delete(key))
    syncs.set(key, task)
    return task
  }
  async function refreshModels(id) {
    return structuredClone(await refreshCatalog(id))
  }
  function refreshQuota(id) {
    const generation = get(id).generation
    const source = getQuotaSource(), epoch = sourceEpoch
    const activeSource = () => epoch === sourceEpoch && source === getQuotaSource()
    const key = JSON.stringify([id, generation, source, epoch])
    if (quotaSyncs.has(key)) return quotaSyncs.get(key)
    const task = (async () => {
      function current() {
        const row = get(id)
        if (!sameGrant(row, generation)) throw new Error('账号已更改，请重新查询')
        return row
      }
      current()
      if (source === 'auto' || source === 'codex_managed') {
        await readCodex('managedCodex', expected => managed.read(id, expected))
        const row = get(id)
        if (!sameGrant(row, generation) || !activeSource() || source === 'codex_managed' || !needsLocalQuota(accountQuota(row, 'auto', false))) return accountQuota(row)
      }
      if (activeSource()) await readCodex('localCodex', localQuotaReader)
      return accountQuota(get(id))

      async function readCodex(field, reader) {
        const startedAt = Date.now()
        const identity = localIdentity(current())
        let result = { status: 'unverified' }
        if (identity.accountId || (identity.email && !identity.ambiguousEmail)) {
          try { result = await reader(identity) } catch { result = { status: 'error' } }
        }
        await serial(async () => {
          const row = get(id)
          if (field === 'managedCodex' && result.status === 'not_logged_in' && row.generation === generation && managed.state(id).status === 'idle') {
            await update(row, { generation: null, expiredGeneration:generation, models: [], syncedAt: null, quota: null })
            return
          }
          if (!sameGrant(row, generation) || !activeSource()) return
          const quota = row.quota || {}
          if (quota[field]?.startedAt > startedAt) return
          const currentIdentity = localIdentity(row)
          if (!sameIdentity(identity, currentIdentity) || identity.ambiguousEmail !== currentIdentity.ambiguousEmail) result = { status: 'unverified' }
          const checkedAt = new Date().toISOString()
          const reading = { startedAt, checkedAt, status: result.status, ambiguousEmail: identity.ambiguousEmail }
          if (['ok', 'error', 'not_reported'].includes(result.status)) {
            const prior = quota[field]?.ambiguousEmail === identity.ambiguousEmail ? quota[field].data : null
            if (prior || result.observation) {
              const observation = result.observation ? { windows: [], ...result.observation, updatedAt: checkedAt } : null
              reading.data = noteResponse(prior || {}, observation, result.status === 'error' ? 'error' : 'not_reported', startedAt)
              // 套餐需由当前查询确认，历史窗口则保留原采样时间。
              if (!observation?.plan) { delete reading.data.plan; delete reading.data.planAt }
            }
          }
          const plan = field === 'managedCodex' && reading.data?.plan
          await update(row, { ...(plan && { plan }), quota: { ...quota, [field]: reading } })
        })
      }
    })().finally(() => quotaSyncs.delete(key))
    quotaSyncs.set(key, task)
    return task
  }
  async function removePending(id) {
    await serial(async () => {
      if (state.accounts.some(row => row.id === id && row.registering)) await saveRows(state.accounts.filter(row => row.id !== id))
    })
  }
  async function cancelLogin(expectedId) {
    if (!login) return
    if (expectedId !== undefined && login.id !== expectedId) throw new Error('正在登录的账号已经改变。')
    const attempt = login
    attempt.controller.abort()
    try {
      await managed.cancel(attempt.id)
      await attempt.ready?.catch(() => {})
      await attempt.done
    } finally {
      if (login === attempt) {
        login = null
        status = { status: 'idle', message: '' }
      }
      if (!closed && attempt.fresh) await removePending(attempt.id)
    }
  }
  function syncAfterLogin(id) {
    const completion = { status: 'complete', accountId: id, message: '已登录，正在读取模型和额度。' }
    status = completion
    refreshQuota(id).catch(() => {})
    refreshModels(id).then(() => {
      if (status === completion) completion.message = '已登录，模型已同步。'
    }, () => {
      if (status === completion) completion.message = '已登录，模型同步失败，可在设置中重试。'
    })
  }
  async function enroll(id, generation, identity, signal, activate) {
    await serial(async () => {
      signal?.throwIfAborted()
      const row = get(id)
      if (row.generation !== generation || signingOut.has(id) || (!activate && managed.state(id).status !== 'linked')) throw new Error('本次登录已取消。')
      if (!identity?.email || !identity.accountId) throw new Error('无法确认登录的账号与工作区。')
      if (row.chatgptAccountId && !sameIdentity(localIdentity(row),identity)) throw new Error('请使用原来的 ChatGPT 账号和工作区重新登录。')
      const duplicate = state.accounts.find(other => !other.registering && other.id !== id && sameIdentity(localIdentity(other), identity))
      if (duplicate) throw Object.assign(new Error('这个账号和工作区已在列表中，请选择已有账号。'), { code: 'DUPLICATE_ACCOUNT' })
      const name = row.label || identity.email
      const label = state.accounts.some(other => other.id !== id && other.label === name) ? name + ' · ' + id.slice(0, 5) : name
      activate?.()
      await update(row, { authMode: 'codex', registering: null, expiredGeneration:null, label, email: identity.email, chatgptAccountId: identity.accountId,
        userId: identity.userId || null, plan: identity.plan || null, generation: randomUUID(), models: [], syncedAt: null, quota: null })
    })
  }
  async function beginLogin(existingId, recoveryGeneration) {
    checkOpen()
    if (login) throw new Error('请先完成或取消当前登录。')
    const prior = existingId ? get(existingId) : null
    if (prior?.registering) throw new Error('这个账号尚在登录，请稍后重试。')
    const recovering = typeof recoveryGeneration === 'string' && Boolean(recoveryGeneration)
    if (recovering && (!prior || signingOut.has(existingId) || (prior.generation ?? prior.expiredGeneration) !== recoveryGeneration))
      throw new Error('原账号的授权已更改，请刷新后再试。')
    if (!recovering && prior && connected(prior)) throw new Error('这个账号已登录。')
    const id = prior?.id || randomUUID()
    const attempt = { id, fresh: !prior, controller: new AbortController(), ready: null, done: null }
    let rebound = false
    login = attempt
    status = { status: 'pending', accountId:id, message: '等待浏览器完成登录。' }
    async function failed(error) {
      if (login === attempt && !attempt.controller.signal.aborted) {
        login = null
        const message = ['mismatch','unverified'].includes(error.reason) ? '请使用原来的 ChatGPT 账号和工作区重新登录。' : error.message
        status = { status: 'error', accountId:id, message: message || '账号登录未完成，请重试。' }
      }
      if (!closed && attempt.fresh) await removePending(id)
    }
    try {
      attempt.ready = (async () => {
        await serial(async () => {
          attempt.controller.signal.throwIfAborted()
          if (!prior) return saveRows([...state.accounts, { id, generation: null, registering: Date.now() }])
          const current = get(id)
          if (signingOut.has(id) || current.generation !== prior.generation) throw new Error('这个账号的登录已更改，请刷新。')
          if (recovering) {
            if ((current.generation ?? current.expiredGeneration) !== recoveryGeneration) throw new Error('原账号的授权已更改。')
            return
          }
          if (connected(current)) throw new Error('这个账号的登录已更改，请刷新。')
          await update(current, { generation: null, models: [], syncedAt: null, quota: null })
        })
        attempt.controller.signal.throwIfAborted()
        const admit = recovering ? async (identity, activate) => {
          await enroll(id, prior.generation, identity, attempt.controller.signal, activate)
          rebound = true
        } : undefined
        return managed.start(id, prior ? localIdentity(prior) : null, attempt.controller.signal, recovering, admit)
      })()
      const { url, completed } = await attempt.ready
      attempt.done = (async () => {
        let bound = false
        try {
          const identity = await completed
          bound = true
          if (!rebound) await enroll(id, recovering ? prior.generation : null, identity, attempt.controller.signal)
          if (login === attempt) { login = null; syncAfterLogin(id) }
        } catch (error) {
          try { if (bound && !closed) await managed.disconnect(id) }
          finally { await failed(error) }
        }
      })()
      attempt.done.catch(() => {})
      attempt.controller.signal.throwIfAborted()
      return { url }
    } catch (error) {
      await failed(error)
      throw error
    }
  }
  async function rename(id, label) {
    if (typeof label !== 'string' || !label.trim() || label.trim().length > 100 || /[\u0000-\u001f\u007f]/.test(label)) throw new Error('请输入 1–100 个字符的账号名称')
    await serial(async () => {
      const name = label.trim()
      if (state.accounts.some(a => a.id !== id && a.label === name)) throw new Error('此账号名称已存在')
      await update(get(id), { label: name })
    })
  }
  async function end(id, remove) {
    checkOpen(); get(id)
    if (signingOut.has(id)) throw new Error('账号退出中')
    signingOut.add(id)
    try {
      if (login?.id === id) await cancelLogin()
      for (const job of jobs) if (job.id === id) job.controller.abort(new Error('账号已退出。'))
      await managed.disconnect(id)
      await serial(async () => {
        const a = get(id)
        if (remove) await saveRows(state.accounts.filter(row => row.id !== id))
        else await update(a, { generation: null, expiredGeneration:null, models: [], syncedAt: null, quota: null })
      })
      return { message: remove ? '已移除账号。' : '已在本插件退出账号。' }
    } finally { signingOut.delete(id) }
  }
  function writeObserved(id, generation, transform) {
    const current = state.accounts.find(a => a.id === id)
    if (!sameGrant(current, generation)) return Promise.resolve(false)
    // 迟到的响应必须在提交时再次核对授权代次。旧请求不能写进重新登录的账号。
    return serial(async () => {
      const account = state.accounts.find(a => a.id === id)
      if (!sameGrant(account, generation)) return false
      const quota = transform(account.quota || {})
      if (!quota) return false
      await update(account, { quota })
      return true
    }).catch(() => false)
  }
  function recordRateLimits(id, params, generation) {
    const row = state.accounts.find(a => a.id === id)
    if (!sameGrant(row, generation) || !params?.rateLimits) return Promise.resolve(false)
    const observation = mapObservation({ planType: params.rateLimits.planType || row.plan, accountId: row.chatgptAccountId }, params)
    if (!observation) return Promise.resolve(false)
    return writeObserved(id, generation, previous => {
      const prior = previous.managedCodex || {}
      return { ...previous, managedCodex: { ...prior, startedAt: Date.parse(observation.updatedAt), checkedAt: observation.updatedAt, status: 'ok',
        ambiguousEmail: localIdentity(row).ambiguousEmail, data: mergeObservation(prior.data || {}, observation) } }
    })
  }
  function recordLimit(id, generation) {
    const limitAt = new Date().toISOString()
    const key = id + ':' + generation
    const task = writeObserved(id, generation, last => ({ ...last, limitAt, acceptedAt: null })).finally(() => {
      if (pendingLimits.get(key) === task) pendingLimits.delete(key)
    })
    pendingLimits.set(key, task)
    return task
  }
  function recordAccepted(id, generation) {
    const row = state.accounts.find(a => a.id === id)
    if (!sameGrant(row, generation)) return Promise.resolve(false)
    if (!(row.quota?.limitAt && !row.quota.acceptedAt) && !pendingLimits.has(id + ':' + generation)) return Promise.resolve(false)
    const acceptedAt = new Date().toISOString()
    return writeObserved(id, generation, last => last.limitAt && !last.acceptedAt ? { ...last, acceptedAt } : null)
  }
  async function dispose() {
    if (closed) return tail
    closed = true
    login?.controller.abort()
    for (const job of jobs) job.controller.abort()
    await Promise.allSettled([tail, managed.dispose(), login?.done])
  }

  // 旧版对话授权不能用于统一登录。保留账号、名称和原来已经独立绑定的 Codex 目录。
  if (state.accounts.some(row => !row.registering && row.authMode !== 'codex')) await serial(async () => {
    await saveRows(state.accounts.map(row => {
      if (row.registering || row.authMode === 'codex') return row
      const bound = managed.state(row.id).status === 'linked'
      return { id: row.id, label: row.label, email: row.email, chatgptAccountId: row.chatgptAccountId || null,
        authMode: 'codex', plan: bound ? row.plan : null, generation: bound ? randomUUID() : null,
        quota: bound && row.quota?.managedCodex ? { managedCodex: row.quota.managedCodex } : null,
        models: [], syncedAt: null }
    }))
  })
  // 登录目录有自己的原子提交；中途退出后仅恢复 Codex 已经成功建立的绑定。
  for (const row of state.accounts.filter(row => row.registering || !row.generation)) {
    if (managed.state(row.id).status === 'linked') {
      try { await enroll(row.id, row.generation, await managed.identify(row.id, row.registering ? null : localIdentity(row))) }
      catch (error) {
        if (error.code === 'DUPLICATE_ACCOUNT') {
          await managed.disconnect(row.id)
          await removePending(row.id)
        }
        // 短暂的身份读取故障留待下次启动。
      }
    } else if (row.registering && Date.now() - row.registering > 15 * 60000) await removePending(row.id)
  }
  return { list, beginLogin, cancelLogin, loginStatus: () => ({ ...status }), refreshModels, refreshQuota, ownsImageProvider, imageGeneration, generateImage,
    recoveryGeneration(id) { const row = get(id); return row.generation ?? row.expiredGeneration ?? null },
    quotaSourceChanged() { sourceEpoch++ }, withChatPeer, rename, signOut: id => end(id, false), remove: id => end(id, true),
    recordRateLimits, recordLimit, recordAccepted, replayScope: id => get(id).generation, dispose }
}
