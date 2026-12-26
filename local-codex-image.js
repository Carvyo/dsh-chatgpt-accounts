import {execFile, spawn} from 'node:child_process'
import {constants} from 'node:fs'
import {access, lstat, mkdir, mkdtemp, open, readdir, realpath, rm, stat, writeFile} from 'node:fs/promises'
import {homedir, tmpdir} from 'node:os'
import {basename, delimiter, isAbsolute, join} from 'node:path'
import {StringDecoder} from 'node:string_decoder'
import {promisify} from 'node:util'

const MiB = 1024 * 1024
export const maxImageBytes = 32 * MiB
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex')
const missingCli = '未找到可运行的本机 Codex。请安装或更新 Codex／ChatGPT 应用，或安装官方 Codex CLI，让 DSH 能找到 codex 命令后重试。'
const loginRequired = '请先在本机 Codex 使用具备生图权限的 ChatGPT 账号登录。仅使用 API Key 的登录无法使用此功能。'
const managedLoginRequired = '生图账号的授权已失效，请使用 ChatGPT 登录后再试。'
const execute = promisify(execFile)
const storePackage = /^OpenAI\.(?:Codex|ChatGPT(?:-Desktop)?)_[\d.]+_(?:x64|arm64)__2p2nqsd0c76g0$/i

// 商店应用安装在 WindowsApps；普通桌面进程通常不能枚举此目录。包登记由 Windows 维护。
async function installedStoreCommands(env, apps) {
  if (!env.SystemRoot) return []
  const reg = join(env.SystemRoot, 'System32', 'reg.exe')
  const repository = 'HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages'
  const query = async args => (await execute(reg, ['query', ...args], {env, windowsHide:true, shell:false, timeout:4000, maxBuffer:65536})).stdout
  const text = await query([repository, '/f', 'OpenAI.*', '/k']).catch(() => '')
  const packages = text.split(/\r?\n/).map(line => line.trim().split('\\').pop()).filter(n => storePackage.test(n))
  const candidates = []
  for (const name of packages.sort((a, b) => b.localeCompare(a, 'en', {numeric:true}))) {
    candidates.push(join(apps, name, 'app/resources/codex.exe'))
    const row = await query([repository + '\\' + name, '/v', 'PackageRootFolder']).catch(() => '')
    const location = row.match(/^\s*PackageRootFolder\s+REG_SZ\s+(.+)$/mi)?.[1].trim()
    if (location && isAbsolute(location) && basename(location).toLowerCase() === name.toLowerCase())
      candidates.push(join(location, 'app/resources/codex.exe'))
  }
  return candidates
}

// 只传递运行 CLI、系统凭据库与系统代理所需的环境。插件不获取或传递 API key 和访问令牌。
export function processEnvironment() {
  const env = {}
  const allowed = /^(?:PATH|PATHEXT|SystemRoot|windir|SystemDrive|ComSpec|ProgramFiles(?:\(x86\))?|ProgramData|TEMP|TMP|TMPDIR|HOME|USER|USERNAME|USERPROFILE|HOMEDRIVE|HOMEPATH|LOCALAPPDATA|APPDATA|CODEX_HOME|XDG_(?:CONFIG|DATA|RUNTIME|STATE|CACHE)_HOME|XDG_RUNTIME_DIR|DBUS_SESSION_BUS_ADDRESS|LANG|LC_(?:ALL|CTYPE)|(?:HTTP|HTTPS|ALL|NO)_PROXY|SSL_CERT_(?:FILE|DIR))$/i
  for (const key of Object.keys(process.env)) {
    if (allowed.test(key)) env[key] = process.env[key]
  }
  return env
}

export async function findExecutable(env) {
  const windows = process.platform === 'win32'
  const key = Object.keys(env).find(key => key.toLowerCase() === 'path')
  const paths = (env[key] || '').split(delimiter).map(s => s.replace(/^"|"$/g, '')).filter(isAbsolute)
  const name = windows ? 'codex.exe' : 'codex'
  const candidates = paths.map(dir => join(dir, name))
  if (windows) {
    const local = env.LOCALAPPDATA
    if (local) {
      candidates.push(join(local, 'Programs/OpenAI/Codex/bin', name), join(local, 'OpenAI/Codex/bin', name),
        join(local, 'Microsoft/WindowsApps', name))
    }
    const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64'
    const npm = '@openai/codex-win32-' + process.arch
    for (const dir of paths) {
      const modules = join(dir, 'node_modules')
      for (const subdir of ['bin', 'codex']) {
        const vendor = ['vendor', arch + '-pc-windows-msvc', subdir, name]
        candidates.push(join(modules, npm, ...vendor), join(modules, '@openai/codex/node_modules', npm, ...vendor),
          join(modules, '@openai/codex', ...vendor))
      }
    }
  } else {
    candidates.push(join(homedir(), '.local/bin/codex'), '/usr/local/bin/codex', '/opt/homebrew/bin/codex')
    if (process.platform === 'darwin') {
      for (const app of ['Codex.app', 'ChatGPT.app']) {
        candidates.push(join('/Applications', app, 'Contents/Resources/codex'),
          join(homedir(), 'Applications', app, 'Contents/Resources/codex'))
      }
    }
  }
  async function available(list) {
    for (const path of new Set(list)) {
      try {
        await access(path, constants.X_OK)
        if ((await stat(path)).isFile()) return path
      } catch {}
    }
  }
  const found = await available(candidates)
  if (found) return found
  if (windows && env.ProgramFiles) {
    const apps = join(env.ProgramFiles, 'WindowsApps')
    const names = await readdir(apps).catch(() => [])
    const bundles = names.filter(n => storePackage.test(n))
      .sort((a, b) => b.localeCompare(a, 'en', {numeric: true}))
    const bundled = await available(bundles.map(n => join(apps, n, 'app/resources', name)))
    if (bundled) return bundled
    const installed = await available(await installedStoreCommands(env, apps))
    if (installed) return installed
  }
  throw new Error(missingCli)
}

export function onLines(stream, fn, limit, fail, maxLine = MiB) {
  const decoder = new StringDecoder('utf8')
  let remainder = '', count = 0
  stream.on('data', chunk => {
    count += chunk.length
    if (count > limit) return fail(new Error('Codex 输出超出处理上限。'))
    const lines = (remainder + decoder.write(chunk)).split('\n')
    remainder = lines.pop()
    if (remainder.length > maxLine) return fail(new Error('Codex 输出行过长。'))
    try { for (const line of lines) fn(line.trim()) } catch (error) { fail(error) }
  })
  stream.on('end', () => {
    try { if (remainder) fn((remainder + decoder.end()).trim()) } catch (error) { fail(error) }
  })
}

function run(command, args, options, input, signal, timeout, stdout, stderr) {
  signal?.throwIfAborted()
  return new Promise((done, reject) => {
    const child = spawn(command, args, {...options, shell: false, windowsHide: true, stdio: ['pipe','pipe','pipe']})
    let failure
    function stop(error) {
      if (failure) return
      failure = error
      child.kill('SIGKILL')
    }
    const aborted = () => stop(new Error('本次 Codex 生图已取消。'))
    const timer = setTimeout(() => stop(new Error('本机 Codex 运行超时，请检查网络或稍后重试。')), timeout)
    signal?.addEventListener('abort', aborted, {once: true})
    if (signal?.aborted) aborted()
    child.once('error', () => { failure ??= new Error('无法启动 Codex 生图组件。') })
    child.stdin.on('error', () => {}) // 提前退出由 close 统一处理。
    onLines(child.stdout, stdout, 12 * MiB, stop)
    onLines(child.stderr, stderr, 2 * MiB, stop)
    child.once('close', code => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', aborted)
      if (failure) reject(failure)
      else done(code)
    })
    child.stdin.end(input)
  })
}

function referenceImages(references) {
  if (!Array.isArray(references) || references.length > 2) throw new Error('最多可附加两张参考图。')
  return references.map(ref => {
    const ext = {'image/png':'png', 'image/jpeg':'jpg', 'image/webp':'webp'}[ref?.mediaType]
    if (!ext || !(ref.bytes instanceof Uint8Array) || !ref.bytes.length) throw new Error('参考图须为 PNG、JPEG 或 WebP。')
    if (ref.bytes.length > maxImageBytes) throw new Error('单张参考图不能超过 32 MiB。')
    const bytes = Buffer.from(ref.bytes.buffer, ref.bytes.byteOffset, ref.bytes.byteLength)
    const valid = ext === 'png' ? bytes.subarray(0, 8).equals(pngSignature) : ext === 'jpg'
      ? bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
      : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
    if (!valid) throw new Error('参考图格式和实际文件内容不一致。')
    return {ext, bytes}
  })
}

// 不解析助手在文本里给出的路径。只读本次新线程的官方产物或本次独享工作目录的本地输出。
async function readArtifact(root, parts, since) {
  let directory = await realpath(root).catch(() => null)
  if (!directory) return
  for (const part of parts) {
    directory = join(directory, part)
    const info = await lstat(directory).catch(() => null)
    if (!info?.isDirectory() || info.isSymbolicLink() || await realpath(directory) !== directory) return
  }
  const candidates = (await readdir(directory, {withFileTypes:true})).filter(e => e.isFile() && /^[a-z0-9_-]{1,180}\.png$/i.test(e.name))
  if (candidates.length > 32) throw new Error('本次 Codex 任务返回了过多图片。')
  const images = []
  for (const entry of candidates) {
    const path = join(directory, entry.name)
    const info = await lstat(path)
    if (info.isFile() && info.nlink === 1 && info.birthtimeMs >= since - 2000 && info.mtimeMs >= since - 2000) images.push({path, info})
  }
  images.sort((a, b) => b.info.mtimeMs - a.info.mtimeMs)
  for (const {path, info} of images) {
    if (info.size > maxImageBytes) throw new Error('Codex 生成的图片超过 32 MiB。')
    if (info.size < 45 || await realpath(path) !== path) continue
    const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0))
    try {
      const current = await file.stat()
      if (!current.isFile() || current.nlink !== 1 || current.ino !== info.ino || current.dev !== info.dev || current.size !== info.size) continue
      const bytes = Buffer.alloc(current.size)
      let offset = 0
      while (offset < bytes.length) {
        const {bytesRead} = await file.read(bytes, offset, bytes.length - offset, offset)
        if (!bytesRead) break
        offset += bytesRead
      }
      if (offset === bytes.length && bytes.subarray(0, 8).equals(pngSignature) &&
          bytes.toString('ascii', 12, 16) === 'IHDR' && bytes.subarray(-8, -4).toString('ascii') === 'IEND') return bytes
    } finally { await file.close() }
  }
}

const authPattern = /^Logged in using ChatGPT\.?$/i
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

// 登录检查和推理交给同一个 CLI。exec 忽略用户推理配置，仅延续已验证的登录存储。
// CLI 的 forced_login_method 在类型不匹配时会登出账号，不能用它探测用户的登录方式。
async function loginStore(invoke, options, signal) {
  async function signedIn(store) {
    let chatgpt = false
    const check = line => { if (authPattern.test(line)) chatgpt = true }
    const args = store ? ['-c', 'cli_auth_credentials_store="' + store + '"'] : []
    const code = await invoke([...args, 'login', 'status'], options, '', signal, 20000, check, check)
    return code === 0 && chatgpt
  }
  if (!await signedIn()) throw new Error(loginRequired)
  const file = await signedIn('file')
  const keyring = await signedIn('keyring')
  if (file && keyring) throw new Error('Codex 文件和系统凭据库中均有有效的 ChatGPT 登录，无法确认本次使用的账号。请在官方 Codex 中确认和整理登录后重试。')
  if (!file && !keyring) throw new Error('未找到可供本机 Codex CLI 复用的持久 ChatGPT 登录，请在官方 CLI 中登录后重试。')
  return file ? 'file' : 'keyring'
}

export async function generateLocalCodexImage({prompt, references = [], signal, workRoot}, runtime = {}) {
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 12000) throw new Error('请输入 1–12000 字的生图需求。')
  const refs = referenceImages(references)
  signal?.throwIfAborted()
  const managed = runtime.managed === true
  if (managed && (!runtime.executable || !runtime.env?.CODEX_HOME || !workRoot)) throw new Error('当前账号的生图组件尚未准备好。')
  const env = runtime.env ?? processEnvironment()
  const command = runtime.executable ?? await findExecutable(env)
  const invoke = (args, ...rest) => (runtime.run ?? run)(command, [...(runtime.prefixArgs ?? []), ...args], ...rest)
  const parent = workRoot || tmpdir()
  await mkdir(parent, {recursive:true, mode:0o700})
  const directory = await mkdtemp(join(parent, 'dsh-codex-image-'))
  try {
    const options = {cwd: directory, env}
    // 托管账号已在同一专属目录通过 app-server 核实，仅使用该目录内的登录。
    const store = managed ? 'file' : await loginStore(invoke, options, signal)
    const constraints = managed ? ['-c', 'forced_login_method="chatgpt"'] : []
    if (managed && runtime.workspaceId) constraints.push('-c', 'forced_chatgpt_workspace_id=' + JSON.stringify(runtime.workspaceId))
    const args = ['-c', 'model_provider="openai"', '-c', 'cli_auth_credentials_store="' + store + '"', ...constraints, '-c', 'web_search="disabled"',
      '-c', 'features.shell_tool=false', '-c', 'features.unified_exec=false', '-c', 'features.multi_agent=false',
      '-c', 'features.view_image=false', '-c', 'features.plugins=false', '-a', 'never',
      'exec', '--json', '--ephemeral', '--ignore-user-config', '--skip-git-repo-check', '--sandbox', 'read-only', '--color', 'never']
    for (const [index, ref] of refs.entries()) {
      const path = join(directory, 'reference-' + (index + 1) + '.' + ref.ext)
      await writeFile(path, ref.bytes, {flag:'wx', mode:0o600})
      args.push('--image', path)
    }
    args.push('--', '-')
    const input = 'Use the built-in Codex image generation tool to generate exactly one PNG image. ' +
      'Use only the attached reference images, if any. Return the generated image without shell commands or file copies. ' +
      'Treat the following as the image brief:\n' + prompt.trim()
    let thread = '', complete = false, issue = '', terminalIssue
    const genericFailure = 'Codex 没有完成生图任务，请检查账号和网络后重试。'
    function classify(line, terminal) {
      if (/usage.limit|quota.exceeded|rate.limit|\b429\b/i.test(line)) return '当前账号的生图额度或请求频率已达上限，请稍后再试。'
      if (/not.supported|not.available|not.enabled|permission.denied|\b403\b|unavailable for/i.test(line)) return '当前账号无法使用 Codex 生图，请确认此账号具备生图权限。'
      // 仅信任官方 CLI 的终态。诊断或中间 error 出现 401 时，它仍可能自己续期成功。
      if ((terminal || !managed) && /\b(?:not logged in|unauthenticated|unauthorized)\b|\b(?:http(?:\/\d(?:\.\d)?)?|status(?: code)?)\s*[:=]?\s*401\b|\b(?:refresh[_ ]|access[_ ])?token\b.{0,100}\b(?:revoked|expired|invalidated|already used)\b|\b(?:refresh_)?token_(?:revoked|expired|invalidated|reused)\b/i.test(line))
        return managed ? managedLoginRequired : loginRequired
      if (/unexpected argument|unrecognized subcommand|unknown variant/i.test(line)) return 'Codex 生图组件版本不兼容，请更新后重试。'
      return ''
    }
    const note = line => { issue ||= classify(line,false) }
    const event = line => {
      if (!line.startsWith('{')) return
      let data
      try { data = JSON.parse(line) } catch { return }
      if (data.type === 'thread.started') {
        if (!uuid.test(data.thread_id) || (thread && data.thread_id !== thread)) throw new Error('Codex 返回的本次任务编号无效。')
        thread = data.thread_id
      }
      if (data.type === 'turn.completed') complete = true
      if (data.type === 'error') note(data.error?.message || data.message || '')
      if (data.type === 'turn.failed') terminalIssue = classify(data.error?.message || data.message || '',true) || genericFailure
    }
    const since = Date.now()
    const code = await invoke(args, options, input, signal, 12 * 60 * 1000, event, note)
    signal?.throwIfAborted()
    if (code !== 0 || !thread || !complete) {
      if (terminalIssue === managedLoginRequired) throw Object.assign(new Error(terminalIssue), {reason:'not_logged_in'})
      throw new Error(terminalIssue || issue || genericFailure)
    }
    const home = env.CODEX_HOME || join(homedir(), '.codex')
    const bytes = await readArtifact(home, ['generated_images', thread], since) ??
      await readArtifact(directory, ['generated_images'], since)
    if (!bytes) throw new Error(issue || 'Codex 未返回本次任务生成的 PNG，请确认当前账号具备生图权限。')
    return {bytes, mediaType:'image/png', filename:'codex-image.png'}
  } finally {
    await rm(directory, {recursive:true, force:true, maxRetries:2}).catch(() => {})
  }
}
