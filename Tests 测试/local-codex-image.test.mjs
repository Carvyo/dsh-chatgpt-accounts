import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {link, mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {crc32} from 'node:zlib'
import {generateLocalCodexImage, maxImageBytes} from '../local-codex-image.js'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX1kAAAAASUVORK5CYII=', 'base64')
const base = () => resolve(process.env.DSH_TEST_DATA || tmpdir())
async function temp(t) {
  const dir = await mkdtemp(join(base(), 'codex-test-'))
  t.after(() => rm(dir, {recursive:true, force:true}))
  return dir
}
function trusted(id) { return JSON.stringify({type:'thread.started', thread_id:id}) }
const end = JSON.stringify({type:'turn.completed'})
const signed = 'Logged in using ChatGPT'

test('真实子进程管道把本次内置生图产物带回，参考图与特殊提示词走文件和 stdin', async t => {
  const root = await temp(t), thread = randomUUID()
  const secret = '模拟提示：--model example & exit; $(fake) 中文'
  const mock = `
    const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict')
    const args = process.argv.slice(1)
    if (args.includes('login')) {
      assert.deepEqual(args.slice(-2), ['login','status'])
      if (args.includes('cli_auth_credentials_store="keyring"')) process.exit(1)
      process.stderr.write('Logged in using ChatGPT\\n')
    } else {
      assert.ok(args.includes('exec') && args.includes('--ephemeral'))
      assert.ok(args.includes('model_provider="openai"') && args.includes('features.shell_tool=false') &&
        args.includes('--ignore-user-config') && args.includes('cli_auth_credentials_store="file"'))
      assert.ok(!args.includes(${JSON.stringify(secret)}) && args.includes('read-only'))
      assert.ok(args.includes('--image'))
      assert.equal(fs.readFileSync(args[args.indexOf('--image')+1]).toString('base64'), ${JSON.stringify(png.toString('base64'))})
      assert.ok(fs.readFileSync(0, 'utf8').includes(${JSON.stringify(secret)}))
      const dir = path.join(process.env.CODEX_HOME, 'generated_images', ${JSON.stringify(thread)})
      fs.mkdirSync(dir, {recursive: true})
      fs.writeFileSync(path.join(dir, 'call-1.png'), Buffer.from(${JSON.stringify(png.toString('base64'))}, 'base64'))
      process.stdout.write(${JSON.stringify(trusted(thread) + '\r\n' + end + '\n')})
    }`
  const env = {CODEX_HOME:root, ...(process.env.SystemRoot ? {SystemRoot:process.env.SystemRoot} : {})}
  const image = await generateLocalCodexImage({prompt:secret, references:[{mediaType:'image/png', bytes:png}], workRoot:root},
    {env, executable:process.env.DSH_TEST_CHILD_NODE || process.execPath, prefixArgs:['-e', mock, '--']})
  assert.equal(image.mediaType, 'image/png')
  assert.deepEqual(image.bytes, png)
  assert.deepEqual(await readdir(root), ['generated_images'])
})

test('拒绝 API 登录且不回显状态或密钥片段；执行环境不携带 API 凭据、注入命令或服务地址', async t => {
  const root = await temp(t)
  let count = 0
  const run = async (_command, args, {env}, _input, _signal, _timeout, out) => {
    count++
    assert.ok(args.includes('status'))
    for (const name of ['OPENAI_API_KEY', 'CODEX_API_KEY', 'OPENAI_BASE_URL', 'CODEX_ACCESS_TOKEN', 'NODE_OPTIONS']) {
      assert.ok(!(name in env))
    }
    out('API key configured - sk-fixture-redacted')
    return 0
  }
  await assert.rejects(generateLocalCodexImage({prompt:'测试', workRoot:root}, {executable:'mock', run}),
    e => e.message.includes('ChatGPT') && !e.message.includes('fixture'))
  assert.equal(count, 1)
  assert.deepEqual(await readdir(root), [])
})

test('沿用系统凭据库登录，无从辨别两个有效账号时停止，首次运行可创建独享工作目录', async t => {
  const root = await temp(t), firstUse = join(root, 'image-jobs')
  let duplicate = true, executions = 0
  const run = async (_cmd, args, _opts, _input, _signal, _timeout, out) => {
    if (args.includes('status')) {
      if (!duplicate && args.includes('cli_auth_credentials_store="file"')) return 1
      out(signed)
      return 0
    }
    executions++
    assert.ok(args.includes('cli_auth_credentials_store="keyring"') && args.includes('--ignore-user-config'))
    assert.ok(!args.some(arg => /https?:/.test(arg) || arg.includes('forced_login_method')))
    return 1
  }
  const render = () => generateLocalCodexImage({prompt:'测试', workRoot:firstUse}, {executable:'mock', run})
  await assert.rejects(render(), /无法确认/)
  assert.equal(executions, 0)
  duplicate = false
  await assert.rejects(render(), /没有完成/)
  assert.equal(executions, 1)
  assert.deepEqual(await readdir(firstUse), [])
})

test('只认本次线程或独享目录产物，忽略文本路径、历史图片与硬链接', async t => {
  const root = await temp(t), id = randomUUID()
  const oldDir = join(root, 'generated_images', randomUUID())
  await mkdir(oldDir, {recursive:true})
  const old = join(oldDir, 'old-403-429.png')
  await writeFile(old, png)
  let local = false
  const run = async (_command, args, {cwd}, _input, _signal, _timeout, out) => {
    if (args.includes('status')) { if (args.includes('cli_auth_credentials_store="keyring"')) return 1; out(signed); return 0 }
    out(trusted(id))
    out(JSON.stringify({type:'item.completed', item:{type:'agent_message', text:old}}))
    const dir = join(cwd, 'generated_images')
    await mkdir(dir)
    await link(old, join(dir, 'link.png'))
    await writeFile(join(dir, 'expired.png'), png)
    await utimes(join(dir, 'expired.png'), new Date(0), new Date(0))
    if (local) await writeFile(join(dir, 'new.png'), png)
    out(end)
    return 0
  }
  const options = {executable:'mock', env:{CODEX_HOME:root}, run}
  await assert.rejects(generateLocalCodexImage({prompt:'测试', workRoot:root}, options), /未返回/)
  local = true
  const image = await generateLocalCodexImage({prompt:'测试', workRoot:root}, options)
  assert.deepEqual(image.bytes, png)
  assert.deepEqual(await readFile(old), png)
})

test('Codex 失败与额度反馈不含原始日志，错误任务编号和无效参考图被拒绝', async t => {
  const root = await temp(t)
  let invalid = true
  const runtime = {executable:'mock', run:async (_cmd, args, _opts, _input, _signal, _timeout, out) => {
    if (args.includes('status')) { if (args.includes('cli_auth_credentials_store="keyring"')) return 1; out(signed); return 0 }
    if (invalid) { out(trusted('../old')); return 0 }
    out(trusted(randomUUID()))
    out(JSON.stringify({type:'turn.failed', error:{message:'429 quota exceeded: sensitive-private-data'}}))
    return 1
  }}
  await assert.rejects(generateLocalCodexImage({prompt:'测试', workRoot:root}, runtime), /任务编号无效/)
  invalid = false
  await assert.rejects(generateLocalCodexImage({prompt:'测试', workRoot:root}, runtime),
    e => e.message.includes('额度') && !e.message.includes('private'))
  await assert.rejects(generateLocalCodexImage({prompt:'测试', references:[{mediaType:'image/png', bytes:Buffer.from('invalid')}], workRoot:root}, runtime), /格式/)
})

test('本机生图返回的大图可以继续作为会话编辑参考', async t => {
  const root = await temp(t)
  const thread = randomUUID()
  // 插入合法的 PNG 文本块，覆盖旧表单 6 MiB 上限，像素保持 1×1。
  const data = Buffer.concat([Buffer.from('tEXtDescription\0'), Buffer.alloc(7 * 1024 * 1024, 65)])
  const length = Buffer.alloc(4), checksum = Buffer.alloc(4)
  length.writeUInt32BE(data.length - 4)
  checksum.writeUInt32BE(crc32(data))
  const original = Buffer.concat([png.subarray(0, -12), length, data, checksum, png.subarray(-12)])
  const run = async (_command, args, {cwd}, _input, _signal, _time, out) => {
    if (args.includes('status')) {
      if (args.includes('cli_auth_credentials_store="keyring"')) return 1
      out(signed)
      return 0
    }
    assert.deepEqual(await readFile(args[args.indexOf('--image') + 1]), original)
    await mkdir(join(cwd, 'generated_images'))
    await writeFile(join(cwd, 'generated_images', 'edited.png'), png)
    out(trusted(thread))
    out(end)
    return 0
  }
  const options = {executable:'mock', env:{CODEX_HOME:root}, run}
  const edit = bytes => generateLocalCodexImage({prompt:'保留主体，改为雪天', workRoot:root,
    references:[{mediaType:'image/png', bytes}]}, options)
  assert.deepEqual((await edit(original)).bytes, png)
  await assert.rejects(edit(Buffer.alloc(maxImageBytes + 1)), /32 MiB/)
})

test('取消正在等待的本机子进程，清理本次独享目录', async t => {
  const root = await temp(t)
  const controller = new AbortController()
  const pending = generateLocalCodexImage({prompt:'测试', workRoot:root, signal:controller.signal},
    {executable:process.env.DSH_TEST_CHILD_NODE || process.execPath, prefixArgs:['-e', 'setInterval(() => {}, 1000)', '--']})
  const timer = setTimeout(() => controller.abort(), 400)
  try { await assert.rejects(pending, /取消|aborted/i) } finally { clearTimeout(timer) }
  assert.deepEqual(await readdir(root), [])
})
