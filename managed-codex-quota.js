import { execFile, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import manifest from './package.json' with { type: 'json' }
import { generateLocalCodexImage, onLines } from './local-codex-image.js'
import { mapObservation, matchAccount } from './local-codex-quota.js'
import { persistentBudget } from './persistent-budget.js'
import { listenForResponseUsage } from './codex-response-usage.js'

const codexVersion = manifest.dependencies['@openai/codex']
const exec = promisify(execFile)
const profileId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const failure = (reason = 'error') => Object.assign(new Error(reason === 'not_installed'
  ? '插件的官方 Codex 组件未安装，请重新安装完整插件。' : '订阅账号连接未完成，请重试。'), { reason })

// 官方错误可能夹带工具参数、网址、账号名或内部路径。只跨层转交固定分类和数字状态。
function stageFailure(stage, error, defaults = {}) {
  const detail = typeof error?.message === 'string' ? error.message.slice(0, 8192) : ''
  const statusValue = error?.data?.httpStatusCode ?? error?.status ??
    Number(detail.match(/\b(?:HTTP(?:\/\d(?:\.\d)?)?|status(?:\s+code)?)\s*[:=]?\s*([45]\d\d)\b/i)?.[1] ??
      detail.match(/\bunauthorized\s*\((401)\)/i)?.[1])
  const status = Number.isInteger(statusValue) && statusValue >= 400 && statusValue <= 599 ? statusValue : null
  const rpcCode = Number.isInteger(error?.code) && error.code >= -32768 && error.code <= -32000 ? error.code : null
  let reason = defaults.reason || 'error', issue = defaults.issue
  if (stage === 'thread/resume' && /no rollout found for thread id|thread not found|no (?:saved )?thread found|thread [^\n]{1,100}not found/i.test(detail)) issue = 'thread_not_found'
  else if (stage === 'thread/resume' && rpcCode === -32600 && /already has an active writer/i.test(detail)) issue = 'thread_busy'
  else if (/dynamic tool (?:name|namespace)|duplicate dynamic tool name/i.test(detail)) { reason = 'invalid_params'; issue = 'tool_name' }
  else if (/dynamic tool input schema/i.test(detail)) { reason = 'invalid_params'; issue = 'tool_schema' }
  else if (/workspace routing|routing discovery/i.test(detail)) { reason = 'network'; issue = 'workspace_routing' }
  else if (error?.code === 'ETIMEDOUT' || /\btime(?:d ?out|out)\b/i.test(detail)) { reason = 'timeout'; issue = 'timeout' }
  else if (/\bproxy\b/i.test(detail)) { reason = 'network'; issue = 'proxy' }
  else if (/\btls\b|certificate(?: validation| verify)|unknown issuer/i.test(detail)) { reason = 'network'; issue = 'tls' }
  else if (/connection (?:refused|reset|closed)|dns error|error sending request/i.test(detail)) reason = 'network'
  else if (rpcCode === -32602) reason = 'invalid_params'
  else if (rpcCode === -32600) reason = 'invalid_request'
  else if (rpcCode === -32601) reason = 'unsupported'
  if (status === 401 || status === 403) reason = 'auth'
  if (status === 429) reason = 'rate_limit'
  return Object.assign(failure(reason), { stage, ...(issue && { issue }), ...(rpcCode && { rpcCode }), ...(status && { status }) })
}

// 使用官方包固定版本的原生入口，避免 Electron 被当作 node 运行，以及退出时遗留孙进程。
function bundledExecutable() {
  try {
    const require = createRequire(import.meta.url)
    const pkg = require.resolve('@openai/codex/package.json')
    if (require(pkg).version !== codexVersion) throw failure()
    const platform = process.platform, arch = process.arch
    const os = { win32: 'pc-windows-msvc', linux: 'unknown-linux-musl', darwin: 'apple-darwin' }[platform]
    const cpu = { x64: 'x86_64', arm64: 'aarch64' }[arch]
    if (!os || !cpu) throw failure()
    const vendor = createRequire(pkg).resolve('@openai/codex-' + platform + '-' + arch + '/package.json')
    if (require(vendor).version !== [codexVersion, platform, arch].join('-')) throw failure()
    const file = join(dirname(vendor), 'vendor', cpu + '-' + os, 'bin', platform === 'win32' ? 'codex.exe' : 'codex')
    if (statSync(file).isFile()) return file
  } catch { /* 错误只报告组件缺失。 */ }
  throw failure('not_installed')
}

function environment(directory) {
  const env = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(?:SystemRoot|windir|SystemDrive|LANG|LC_ALL|LC_CTYPE|(?:HTTP|HTTPS|ALL|NO)_PROXY)$/i.test(key)) env[key] = value
  }
  return { ...env, HOME: directory, USERPROFILE: directory, CODEX_HOME: directory,
    LOCALAPPDATA: directory, APPDATA: directory, XDG_CONFIG_HOME: directory, XDG_CACHE_HOME: directory,
    XDG_DATA_HOME: directory, XDG_STATE_HOME: directory, TMP: directory, TEMP: directory, TMPDIR: directory }
}

function authorizationUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 16384) throw failure()
  const url = new URL(raw), params = url.searchParams
  if (url.origin !== 'https://auth.openai.com' || url.pathname !== '/oauth/authorize' || url.username || url.password || url.hash ||
      ['login_hint', 'id_token_hint', 'access_token', 'refresh_token', 'code'].some(name => params.has(name)) ||
      !params.get('state') || !params.get('code_challenge') || params.get('code_challenge_method') !== 'S256' ||
      params.getAll('redirect_uri').length !== 1) throw failure()
  const callback = new URL(params.get('redirect_uri'))
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(callback.hostname) || callback.protocol !== 'http:' || !callback.port ||
      callback.pathname !== '/auth/callback' || callback.search || callback.hash || callback.username || callback.password) throw failure()
  return url.href
}

// 单条连接只属于一个账号。聊天用空的工作目录，账号目录只通过 CODEX_HOME 交给官方程序。
function connect(directory, options, signal, chatDirectory, modelCatalog) {
  signal.throwIfAborted()
  const command = options.executable ?? bundledExecutable()
  const args = [...(options.prefixArgs || []), 'app-server', '--listen', 'stdio://',
    '-c', 'cli_auth_credentials_store="file"', '-c', 'chatgpt_base_url="https://chatgpt.com/backend-api/"',
    '-c', 'model_provider="openai"']
  if (chatDirectory) args.push('-c', 'web_search="disabled"', '-c', 'features.shell_tool=false',
    '-c', 'features.unified_exec=false', '-c', 'features.multi_agent=false', '-c', 'features.plugins=false')
  if (modelCatalog) args.push('-c', 'model_catalog_json=' + JSON.stringify(modelCatalog))
  const env = environment(directory)
  // 只给当前聊天子进程开启已有标准错误管道中的安全事件，沿用原生启动错误诊断。
  if (chatDirectory) Object.assign(env, {
    RUST_LOG: 'error,codex_otel.trace_safe=info,codex_core::session::turn[codex.tool_blocking]=trace',
    LOG_FORMAT: 'json',
  })
  const child = spawn(command, args, { env, cwd: chatDirectory || directory, windowsHide: true,
    shell: false, stdio: ['pipe', 'pipe', 'pipe'] })
  let seq = 0, ended = false, accountRevision = 0, loginWaiter
  let startupIssue, initialized = false
  child.stderr.on('data', chunk => {
    if (initialized) return
    const fragment = chunk.toString('utf8', 0, 8192)
    if (/model_catalog_json|invalid model catalog/i.test(fragment)) startupIssue = 'catalog'
    else if (/permission denied|access is denied|os error (?:5|206)\b/i.test(fragment)) startupIssue = 'filesystem'
  })
  const requests = new Map(), completed = new Map()
  const notifications = new Set(), handlers = new Set()
  function notify(method, params) {
    if (!ended) for (const listener of notifications) listener(method, params)
  }
  if (chatDirectory) listenForResponseUsage(child.stderr, sample => notify('dsh/responseUsage', sample), notify)
  const lifetime = new AbortController()
  const closed = new Promise(done => child.once('close', done))
  function stop(reason) {
    if (ended) return
    ended = true
    lifetime.abort(reason)
    signal.removeEventListener('abort', aborted)
    for (const waiter of requests.values()) waiter.reject(reason)
    requests.clear()
    loginWaiter?.reject(reason)
    child.stdin.end()
    const timer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') }, 550)
    timer.unref()
    closed.then(() => clearTimeout(timer))
  }
  const aborted = () => stop(signal.reason instanceof Error ? signal.reason : failure())
  signal.addEventListener('abort', aborted, { once: true })
  child.once('error', error => stop(stageFailure('process/start', error, { reason: error.code === 'ENOENT' ? 'not_installed' : 'error' })))
  child.once('close', () => stop(stageFailure('process/exit', null, { issue: startupIssue || 'stdio' })))
  child.stdin.on('error', () => stop(stageFailure('process/exit', null, { issue: 'stdio' })))
  onLines(child.stdout, line => {
    if (ended || !line) return
    const message = JSON.parse(line)
    if (message.method === 'account/updated' && message.params?.reason !== 'workspaceRoutingReady') accountRevision++
    if (message.method && message.id !== undefined) {
      const reply = body => { if (!ended) child.stdin.write(JSON.stringify({ id: message.id, ...body }) + '\n') }
      const handler = handlers.values().next().value
      Promise.resolve().then(() => {
        if (!handler) throw failure()
        return handler(message.method, message.params)
      }).then(result => reply({ result: result ?? null }), () => reply({ error: { code: -32601, message: 'Client request unavailable' } }))
      return
    }
    if (message.method === 'account/login/completed') {
      const info = message.params
      if (typeof info?.loginId !== 'string') return
      if (loginWaiter?.id === info.loginId) loginWaiter.resolve(info.success === true)
      else if (completed.size < 4) completed.set(info.loginId, info.success === true)
      return
    }
    if (message.method) {
      // dsh/ 为本机管道事件，不接受同名的组件 RPC 通知。
      if (!message.method.startsWith('dsh/')) notify(message.method, message.params)
      return
    }
    if (!requests.has(message.id)) return
    const waiter = requests.get(message.id)
    requests.delete(message.id)
    if (message.error || !Object.hasOwn(message, 'result')) waiter.reject(stageFailure(waiter.method, message.error))
    else waiter.resolve(message.result)
  }, (chatDirectory ? 384 : 4) * 1024 * 1024, () => stop(stageFailure('process/protocol', null, { issue: 'stdio' })),
    (chatDirectory ? 128 : 2) * 1024 * 1024)
  function request(method, params) {
    if (ended) return Promise.reject(lifetime.signal.reason)
    return new Promise((resolve, reject) => {
      const id = ++seq
      requests.set(id, { method, resolve, reject })
      child.stdin.write(JSON.stringify({ method, params, id }) + '\n')
    })
  }
  return {
    request,
    signal: lifetime.signal,
    supportsToolBatchBoundary: Boolean(chatDirectory),
    cwd: chatDirectory || directory,
    onNotification(listener) { notifications.add(listener); return () => notifications.delete(listener) },
    onRequest(handler) {
      if (handlers.size) throw new Error('当前 Codex 对话已有工具处理器')
      handlers.add(handler)
      return () => handlers.delete(handler)
    },
    get revision() { return accountRevision },
    async initialize() {
      await request('initialize', { clientInfo: { name: 'dsh_chatgpt_accounts', title: 'DSH ChatGPT Accounts', version: '1' },
        capabilities: { experimentalApi: true } })
      initialized = true
      startupIssue = undefined
      child.stdin.write('{"method":"initialized","params":{}}\n')
    },
    loginComplete(id) {
      if (completed.has(id)) return Promise.resolve(completed.get(id))
      if (ended) return Promise.reject(failure())
      return new Promise((resolve, reject) => { loginWaiter = { id, resolve, reject } })
    },
    async close() { stop(failure()); await closed }
  }
}

async function identity(peer, expected) {
  const { account, userId, workspaceRouting } = await peer.request('account/read', { refreshToken: false })
  if (account?.type !== 'chatgpt') throw stageFailure('account/read', null, { reason: 'not_logged_in' })
  const routed = workspaceRouting?.chatgptAccountId
  const declared = account.chatgptAccountId || account.accountId
  if (declared && routed && declared !== routed) throw stageFailure('account/read', null, { reason: 'unverified' })
  let workspace = routed || declared
  if (!workspace) {
    const list = await peer.request('accountSession/list', { refreshWorkspaceMetadata: false }).catch(() => null)
    const active = list?.sessions?.filter(row => row.isActive && list.activeSessionId === row.sessionId)
    if (active?.length === 1 && (!userId || !active[0].userId || active[0].userId === userId) &&
        (!active[0].email || active[0].email.toLowerCase() === account.email?.toLowerCase())) {
      workspace = active[0].selectedWorkspaceAccountId
    }
    if (!workspace && (!expected || expected.accountId)) throw stageFailure('accountSession/list', null, { reason: 'unverified' })
  }
  const verified = { ...account, accountId: workspace }
  if (expected?.userId && userId && expected.userId !== userId) throw stageFailure('account/read', null, { reason: 'mismatch' })
  if (!expected && (!workspace || typeof account.email !== 'string' || !account.email.trim())) throw stageFailure('account/read', null, { reason: 'unverified' })
  const status = expected ? matchAccount(expected, verified) : 'ok'
  if (status !== 'ok') throw stageFailure('account/read', null, { reason: status })
  return { account: verified, identity: { userId: userId || null, email: account.email.trim(), accountId: workspace || null,
    plan: typeof account.planType === 'string' ? account.planType : null },
    key: JSON.stringify([userId, account.email, workspace, account.workspaceName, account.planType]) }
}

export function createManagedQuota(stateDir, options = {}) {
  const root = resolve(stateDir, 'managed-quota')
  const logins = new Map(), errors = new Map(), active = new Set()
  const catalogs = new Map()
  const catalogLocks = new Map()
  const taskClocks = new Map()
  const retired = new Map()
  let disposed = false
  const keyOf = id => createHash('sha256').update(id).digest('hex')
  const marker = id => join(root, keyOf(id) + '.linked')
  function profile(id) {
    try {
      const file = marker(id)
      if (!lstatSync(root).isDirectory()) return null
      const info = lstatSync(file)
      if (!info.isFile() || info.nlink !== 1 || info.size !== 36) return null
      const value = readFileSync(file, 'utf8')
      if (!profileId.test(value)) return null
      const dir = join(root, keyOf(id) + '-' + value)
      return lstatSync(dir).isDirectory() ? dir : null
    } catch { return null }
  }
  async function erase(directory) {
    if (!directory || !existsSync(directory)) return
    if (!lstatSync(root).isDirectory() || !lstatSync(directory).isDirectory() ||
        !/^[a-f0-9]{64}-/.test(basename(directory)) || !profileId.test(basename(directory).slice(65)) ||
        dirname(realpathSync(directory)) !== realpathSync(root)) throw failure()
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  }
  function state(id) {
    if (logins.has(id) && !logins.get(id).replace) return { status: 'pending' }
    if (profile(id)) return {status:'linked'}
    if (logins.has(id)) return { status: 'pending' }
    if (errors.has(id)) return { status: 'error', reason: errors.get(id) }
    return { status:'idle' }
  }
  function operation(id, timeout, signal, work) {
    const controller = new AbortController()
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    const timer = setTimeout(() => controller.abort(), timeout)
    timer.unref()
    const item = { id, controller, done: null }
    active.add(item)
    item.done = Promise.resolve().then(() => {
      combined.throwIfAborted()
      if (disposed) throw failure()
      return work(combined)
    }).finally(() => { clearTimeout(timer); active.delete(item) })
    return item
  }
  function start(id, expected, signal, replace = false, admit) {
    const original = profile(id)
    if (disposed || logins.size || (original && !(replace && expected))) return Promise.reject(new Error('已有订阅授权，或另一个登录正在进行。'))
    errors.delete(id)
    let show, refuse
    const url = new Promise((resolve, reject) => { show = resolve; refuse = reject })
    let cancelled = false
    const preparing = setTimeout(() => run.controller.abort(), options.timeout ?? 20000)
    preparing.unref()
    const run = operation(id, options.loginTimeout ?? 600000, signal, async activeSignal => {
      const suffix = randomUUID()
      const home = join(root, keyOf(id) + '-' + suffix)
      let peer, saved = false
      try {
        mkdirSync(root, { recursive: true, mode: 0o700 })
        if (!lstatSync(root).isDirectory()) throw failure()
        mkdirSync(home, { mode: 0o700 })
        peer = connect(home, options, activeSignal)
        await peer.initialize()
        const result = await peer.request('account/login/start', { type: 'chatgpt' })
        if (result.type !== 'chatgpt' || !result.loginId) throw failure()
        const valid = authorizationUrl(result.authUrl)
        clearTimeout(preparing)
        show({ url: valid, completed })
        if (!await peer.loginComplete(result.loginId)) throw failure()
        const verified = await identity(peer, expected)
        activeSignal.throwIfAborted()
        await peer.close()
        peer = null
        const stageMarker = value => {
          const staged = join(home, 'next-profile')
          writeFileSync(staged, value, {encoding:'utf8', mode:0o600, flag:'wx'})
          renameSync(staged, marker(id))
        }
        const activate = () => {
          activeSignal.throwIfAborted()
          if (profile(id) !== original) throw failure('unverified')
          if (original) stageMarker(suffix)
          else writeFileSync(marker(id), suffix, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
          saved = true
        }
        try {
          // 恢复时，账号存储事务复核旧代次和身份后，才在同一事务内调用 activate。
          if (admit) await admit(verified.identity,activate)
          else activate()
        } catch (error) {
          if (saved && profile(id) === home) {
            if (original) stageMarker(basename(original).slice(65))
            else unlinkSync(marker(id))
            saved = false
          }
          throw error
        }
        if (original) {
          const oldJobs = [...active].filter(job => job.id === id && job !== run)
          for (const job of oldJobs) job.controller.abort()
          catalogs.delete(original)
          // 旧任务可能仍在释放文件句柄；清理结果不改变已经成功的授权，也不阻塞新登录。
          const cleanup = Promise.allSettled(oldJobs.map(job => job.done)).then(() => erase(original))
          retired.set(original,cleanup)
          cleanup.then(() => retired.delete(original), () => {})
        }
        return verified.identity
      } finally {
        if (peer) await peer.close()
        if (!saved) await erase(home)
      }
    })
    logins.set(id, { run, replace, cancel() { cancelled = true; run.controller.abort() } })
    const completed = run.done.finally(() => { clearTimeout(preparing); logins.delete(id) })
    completed.catch(error => {
      const reason = error?.reason || 'error'
      if (!disposed && !cancelled && !signal?.aborted) errors.set(id, reason)
      refuse(failure(reason))
    })
    return url
  }
  // 同一登录下，聊天读取目录和手动刷新不能同时改写 Codex 的磁盘缓存。
  // 锁只覆盖目录操作，已经开始的聊天和其他账号不受影响。
  async function lockCatalog(directory, signal) {
    while (catalogLocks.has(directory)) await catalogLocks.get(directory)
    signal.throwIfAborted()
    const {promise, resolve} = Promise.withResolvers()
    catalogLocks.set(directory, promise)
    return () => { catalogLocks.delete(directory); resolve() }
  }
  // 0.177.1 的 debug models 也会命中磁盘缓存。只暂存本插件该登录的模型缓存，
  // 等 model/list 全部分页与账号复核通过后再提交。登录文件始终交给 Codex 管理。
  function stageCatalog(directory) {
    const file = join(directory, 'models_cache.json')
    let previous
    try {
      if (existsSync(file)) {
        if (!lstatSync(file).isFile()) throw new Error()
        previous = join(directory, 'models_cache.' + randomUUID() + '.bak')
        renameSync(file, previous)
      }
    } catch { throw new Error('无法刷新该账号的模型缓存，请检查目录是否可写。') }
    return {
      file,
      finish(accepted) {
        try {
          if (accepted) {
            if (previous) unlinkSync(previous)
          } else if (previous) renameSync(previous, file)
          else if (existsSync(file) && lstatSync(file).isFile()) unlinkSync(file)
        } catch {
          if (!accepted && existsSync(directory)) throw new Error('未能恢复原有模型缓存，请重新同步。')
        }
      }
    }
  }
  // debug models 在离线或目录刷新失败时也可能成功退出并返回内置清单。
  // 只使用本登录目录中 Codex 写下的模型，不让通用定义悄悄替换账号元数据。
  function readCatalog(file) {
    const info = lstatSync(file)
    if (!info.isFile() || info.size > 32 * 1024 * 1024) throw new Error('invalid catalog')
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    if (raw.client_version !== codexVersion || !Array.isArray(raw.models) || !raw.models.length ||
        raw.models.some(model => typeof model?.slug !== 'string' || !model.slug.trim())) throw new Error('invalid catalog')
    return raw.models
  }
  async function fullCatalog(directory, signal, refresh) {
    signal.throwIfAborted()
    const file = refresh?.file ?? join(directory, 'models_cache.json')
    // 聊天沿用当前登录的目录。仅显式同步并校验成功后替换，退出或重新登录会清理。
    if (!refresh) {
      const cached = catalogs.get(directory)
      if (cached) return cached
      try {
        const models = readCatalog(file)
        catalogs.set(directory, models)
        return models
      } catch { /* 冷启动时本地目录不可用，交给官方组件重新获取。 */ }
    }
    const command = options.executable ?? bundledExecutable()
    const args = [...(options.prefixArgs || []), '-c', 'cli_auth_credentials_store="file"', '-c', 'model_provider="openai"', 'debug', 'models']
    try {
      await exec(command, args, { env: environment(directory), cwd: directory, shell: false, windowsHide: true,
        maxBuffer: 32 * 1024 * 1024, timeout: options.timeout ?? 20000, signal })
      signal.throwIfAborted()
      const models = readCatalog(file)
      if (!refresh) catalogs.set(directory, models)
      return models
    } catch (error) {
      signal.throwIfAborted()
      if (refresh) throw new Error('未能从 Codex 获取最新模型，已保留原列表。请检查网络后重新同步。')
      throw stageFailure('models/load', {code:error.code}, {
        reason: error.killed ? 'timeout' : error.code === 'ENOENT' ? 'not_installed' : 'error', issue: 'catalog',
      })
    }
  }
  async function withPeer(id, expected, signal, mode, work, task, modelId) {
    const chat = mode === 'chat'
    const directory = profile(id)
    if (!directory || disposed) throw stageFailure('account/read', null, { reason: 'not_logged_in' })
    return operation(id, chat ? options.chatTimeout ?? 60 * 60 * 1000 : options.timeout ?? 30000, signal, async running => {
      let peer, cwd, scratch, modelCatalog, modelStamp, budget, refreshed, staged, unlock, accepted = false
      const workspace = resolve(stateDir, 'codex-chat-work')
      try {
        // app-server 在启动时选定目录。先拉取，再让 model/list 和后续聊天使用同一份数据。
        if (mode === 'catalog') {
          unlock = await lockCatalog(directory, running)
          staged = stageCatalog(directory)
          refreshed = await fullCatalog(directory, running, staged)
          modelCatalog = staged.file
        } else if (chat) {
          mkdirSync(workspace, { recursive: true, mode: 0o700 })
          if (!lstatSync(workspace).isDirectory()) throw stageFailure('chat/prepare', null, { issue: 'filesystem' })
          scratch = await mkdtemp(join(realpathSync(workspace), 'turn-'))
          cwd = join(scratch, 'work')
          mkdirSync(cwd, { mode: 0o700 })
          const release = await lockCatalog(directory, running)
          let models
          try { models = await fullCatalog(directory, running) }
          finally { release() }
          // 在启动聊天组件和注入历史之前核对实际型号，包含 Ultra 和普通聊天。
          const selected = modelId ?? task?.model
          const entry = selected && models.find(model => model.slug === selected && (!model.visibility || model.visibility === 'list'))
          if (selected && !entry) {
            throw stageFailure('models/load', null, { issue: 'missing_model' })
          }
          // 在临时副本移除预算模板之前取摘要。目录变化时不能沿用旧的模型说明。
          if (entry) modelStamp = createHash('sha256').update(JSON.stringify(entry)).digest('hex')
          budget = persistentBudget(models, task, taskClocks, directory)
          if (budget) models = budget.models
          // 将官方目录的宿主工具切换成 DSH 的函数调用。保留账号窗口、有效预算、速度、推理及可见性字段。
          modelCatalog = join(scratch, 'models.json')
          writeFileSync(modelCatalog, JSON.stringify({ models: models.map(model => ({ ...model,
            tool_mode: 'direct', multi_agent_version: 'disabled', experimental_supported_tools: [],
            shell_type: 'disabled', apply_patch_tool_type: null, supports_search_tool: false })) }), { flag: 'wx', mode: 0o600 })
        }
        peer = connect(directory, options, running, cwd, modelCatalog)
        if (modelStamp) peer.modelStamp = modelStamp
        if (budget) peer.persistentBudget = budget.item
        await peer.initialize()
        const before = await identity(peer, expected)
        const changed = new AbortController()
        const connection = AbortSignal.any([running, changed.signal, peer.signal])
        const unsubscribe = peer.onNotification((method, params) => {
          if (method === 'account/updated' && params?.reason !== 'workspaceRoutingReady') changed.abort(failure('unverified'))
        })
        let interrupt
        try {
          connection.throwIfAborted()
          if (profile(id) !== directory) throw failure('unverified')
          const interrupted = new Promise((_, reject) => {
            interrupt = () => reject(connection.reason)
            connection.addEventListener('abort', interrupt, { once: true })
          })
          const value = await Promise.race([interrupted, work(peer, connection, before.identity, refreshed)])
          const after = await identity(peer, expected || before.identity)
          connection.throwIfAborted()
          if (before.key !== after.key || profile(id) !== directory) throw failure('unverified')
          if (refreshed) {
            catalogs.set(directory, refreshed)
            accepted = true
          }
          return value
        } finally {
          unsubscribe()
          if (interrupt) connection.removeEventListener('abort', interrupt)
        }
      } catch (error) {
        if (!peer && chat && ['ENOENT','EACCES','EPERM','ENAMETOOLONG','ENOSPC','EEXIST','ENOTDIR'].includes(error?.code)) {
          throw stageFailure('chat/prepare', null, { issue: 'filesystem' })
        }
        throw error
      } finally {
        if (peer) await peer.close()
        try { staged?.finish(accepted) }
        finally { unlock?.() }
        if (scratch && existsSync(scratch) && lstatSync(scratch).isDirectory() && dirname(realpathSync(scratch)) === realpathSync(workspace)) {
          await rm(scratch, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
        }
      }
    }).done
  }
  function identify(id, expected, signal) {
    return withPeer(id, expected, signal, 'identify', (_peer, _signal, verified) => verified)
  }
  function withAccountPeer(id, expected, signal, work, task, modelId) {
    return withPeer(id, expected, signal, 'chat', (peer, running) => work(peer, running), task, modelId)
  }
  async function catalog(id, expected, signal) {
    return withPeer(id, expected, signal, 'catalog', async (peer, running, _identity, refreshed) => {
      const full = new Map(refreshed.map(model => [model.slug, model]))
      const models = new Map(), cursors = new Set()
      let cursor
      do {
        const page = await peer.request('model/list', { ...(cursor && { cursor }), limit: 100, includeHidden: false })
        if (!Array.isArray(page?.data)) throw new Error('Codex 模型目录格式无效')
        for (const model of page.data) {
          const slug = model.model || model.id
          if (!slug || typeof slug !== 'string' || model.hidden || models.has(slug)) continue
          const info = full.get(slug) || full.get(model.id) || {}
          if (info.visibility && info.visibility !== 'list') continue
          const raw = { slug, visibility: 'list', display_name: model.displayName || info.display_name || slug,
            supported_reasoning_levels: (model.supportedReasoningEfforts || []).map(item => ({ effort: item.reasoningEffort, description: item.description })),
            default_reasoning_level: model.defaultReasoningEffort, input_modalities: model.inputModalities,
            service_tiers: model.serviceTiers, additional_speed_tiers: model.additionalSpeedTiers,
            default_service_tier: model.defaultServiceTier, is_default: model.isDefault === true }
          for (const field of ['context_window', 'max_context_window', 'context_window_options', 'default_context_window',
            'effective_context_window_percent', 'max_output_tokens', 'max_output', 'supports_reasoning_summaries']) {
            const camel = field.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase())
            const value = info[field] ?? model[camel] ?? model[field]
            if (value != null) raw[field] = value
          }
          models.set(slug, raw)
        }
        cursor = page.nextCursor
        if (cursor != null && (typeof cursor !== 'string' || !cursor || cursors.has(cursor))) throw new Error('Codex 模型目录分页无效')
        if (cursor) cursors.add(cursor)
      } while (cursor)
      if (!models.size) throw new Error('Codex 未返回可选的聊天模型，已保留原列表。请稍后再试。')
      return [...models.values()]
    })
  }
  async function read(id, expected) {
    const directory = profile(id)
    if (disposed || !directory) return { status: 'not_logged_in' }
    try {
      return await operation(id, options.timeout ?? 20000, null, async signal => {
        const peer = connect(directory, options, signal)
        try {
          await peer.initialize()
          const before = await identity(peer, expected)
          const revision = peer.revision
          const limits = await peer.request('account/rateLimits/read', { excludeResetCreditDetails: true }).catch(() => null)
          const after = await identity(peer, expected)
          if (before.key !== after.key || revision !== peer.revision || profile(id) !== directory) throw failure('unverified')
          if (limits?.accountId && after.account.accountId && limits.accountId !== after.account.accountId) throw failure('mismatch')
          const observation = mapObservation(after.account, limits)
          return { status: !limits ? 'error' : observation ? 'ok' : 'not_reported', ...(observation && { observation }) }
        } finally { await peer.close() }
      }).done
    } catch (error) {
      const status = error.reason || 'error'
      // 正常 account/read 确认已退出，允许重新连接。网络故障保留原有授权。
      if (status === 'not_logged_in' && profile(id) === directory && !logins.has(id)) await disconnect(id)
      return { status }
    }
  }
  async function generateImage(id, expected, input) {
    const directory = profile(id)
    const connectFirst = () => Object.assign(new Error('生图账号需要重新授权，请使用 ChatGPT 登录后再试。'), {reason:'not_logged_in'})
    if (!directory) throw connectFirst()
    input.signal?.throwIfAborted()
    try {
      return await operation(id, options.imageTimeout ?? 13 * 60 * 1000, input.signal, async signal => {
        // 每次都从同一份专属登录发起新的核验，避免复用已缓存的身份。
        async function verifiedIdentity() {
          if (profile(id) !== directory) throw failure('unverified')
          const timeout = AbortSignal.timeout(options.timeout ?? 20000)
          const peer = connect(directory, options, AbortSignal.any([signal, timeout]))
          try { await peer.initialize(); return await identity(peer, expected) }
          finally { await peer.close() }
        }
        const before = await verifiedIdentity()
        signal.throwIfAborted()
        if (profile(id) !== directory) throw failure('unverified')
        const image = await generateLocalCodexImage({ ...input, signal }, {
          executable: options.executable ?? bundledExecutable(), prefixArgs: options.prefixArgs,
          env: environment(directory), managed: true, workspaceId: before.account.accountId,
        })
        const after = await verifiedIdentity()
        signal.throwIfAborted()
        if (before.key !== after.key || profile(id) !== directory) throw failure('unverified')
        return image
      }).done
    } catch (error) {
      if (error.reason === 'not_logged_in' || error.status === 401) throw connectFirst()
      if (error.reason === 'unverified' || error.reason === 'mismatch') {
        throw new Error('无法核实本次生图的账号和工作区，请在设置中核对当前会话账号的登录信息。')
      }
      if (input.signal?.aborted || error.name === 'AbortError') throw new Error('本次 Codex 生图已取消。')
      throw error
    }
  }
  async function cancel(id) {
    const login = logins.get(id)
    if (login) { login.cancel(); await login.run.done.catch(() => {}) }
    errors.delete(id)
  }
  async function disconnect(id) {
    const directory = profile(id)
    const file = marker(id)
    if (existsSync(root) && lstatSync(root).isDirectory() && existsSync(file) && lstatSync(file).isFile()) unlinkSync(file)
    const stopped = [...active].filter(task => task.id === id)
    const login = cancel(id)
    for (const task of stopped) task.controller.abort()
    await Promise.allSettled([login, ...stopped.map(task => task.done)])
    if (!directory) return
    catalogs.delete(directory)
    try {
      await operation(id, options.timeout ?? 20000, null, async signal => {
        const peer = connect(directory, options, signal)
        try { await peer.initialize(); await peer.request('account/logout', {}) }
        finally { await peer.close() }
      }).done
    } catch { /* 无网络时也清理该账号在本插件里的本地授权。 */ }
    await erase(directory)
  }
  async function dispose() {
    disposed = true
    const stopped = [...active]
    for (const task of stopped) task.controller.abort()
    await Promise.allSettled(stopped.map(task => task.done))
    await Promise.allSettled(retired.values())
    await Promise.allSettled([...retired.keys()].map(erase))
    catalogs.clear()
    taskClocks.clear()
  }
  return { state, start, identify, catalog, withAccountPeer, read, generateImage, cancel, disconnect, dispose }
}
