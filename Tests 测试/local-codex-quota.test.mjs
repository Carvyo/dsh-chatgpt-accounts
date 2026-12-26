import assert from 'node:assert/strict'
import test from 'node:test'
import { readLocalCodexQuota } from '../local-codex-quota.js'

const account = { type: 'chatgpt', email: 'user@example.test', planType: 'plus' }
const expected = { email: 'User@Example.Test' }
const snapshot = {
  limitId: 'codex',
  primary: { windowDurationMins: 300, usedPercent: 100, resetsAt: 1999999999 },
  secondary: { windowDurationMins: 10080, usedPercent: 0 },
  credits: { hasCredits: false, unlimited: false, balance: '0' }
}

// 使用真正的 stdin/stdout 管道，但子进程是断言 RPC 顺序的固定模拟程序。
function read(inputs = {}, desired = expected) {
  const fixture = { before: account, after: account, limits: { rateLimitsByLimitId: { codex: snapshot } }, ...inputs }
  const program = [
    "const assert = require('node:assert/strict')",
    "const rl = require('node:readline').createInterface({ input: process.stdin })",
    "const fixture = JSON.parse(process.argv[1])",
    "assert.deepEqual(process.argv.slice(2), ['app-server'])",
    "const expected = ['initialize', 'initialized', 'account/read', 'account/rateLimits/read', 'account/read']",
    "let step = 0",
    "const send = message => process.stdout.write(JSON.stringify(message) + '\\r\\n')",
    "rl.on('line', line => {",
    "  const { method, id, params } = JSON.parse(line)",
    "  assert.equal(method, expected[step++])",
    "  if (method === 'initialize') return send({ id, result: {} })",
    "  if (method === 'initialized') return",
    "  if (method === 'account/read') {",
    "    assert.deepEqual(params, { refreshToken: false })",
    "    return send({ id, result: { account: step === 3 ? fixture.before : fixture.after, userId: 'test-user' } })",
    "  }",
    "  if (fixture.notify) send({ method: 'account/updated', params: { authMode: 'chatgpt' } })",
    "  if (fixture.fail) return send({ id, error: { message: 'private-test-details' } })",
    "  send({ id, result: fixture.limits })",
    "})"
  ].join('\n')
  return readLocalCodexQuota(desired, { executable: (process.env.DSH_TEST_CHILD_NODE || process.execPath), prefixArgs: ['-e', program, '--', JSON.stringify(fixture)] })
}

test('同一账号读取套餐、真实零余额与双窗口，仅采用订阅默认桶', async () => {
  const { status, observation } = await read({ limits: {
    rateLimits: { limitId: 'other', primary: { usedPercent: 2, windowDurationMins: 15 } },
    rateLimitsByLimitId: { codex: snapshot }
  } })
  assert.equal(status, 'ok')
  assert.equal(observation.plan, 'plus')
  assert.deepEqual(observation.windows.map(w => [w.minutes, w.usedPercent]), [[300, 100], [10080, 0]])
  assert.equal(observation.windows[0].resetAt, new Date(1999999999000).toISOString())
  assert.equal(observation.credits.balance, '0')
  const partial = await read({ limits: { rateLimits: { limitId: 'spark', primary: snapshot.primary } } })
  assert.deepEqual(partial.observation.windows, [])
  assert.equal(partial.observation.credits, null)
})

test('未登录、邮箱不符以及不能区分的同邮箱账号均不回传资料', async () => {
  assert.deepEqual(await read({ before: null }), { status: 'not_logged_in' })
  assert.deepEqual(await read({ before: { type: 'apiKey' } }), { status: 'not_logged_in' })
  assert.deepEqual(await read({}, { email: 'somebody@example.test' }), { status: 'mismatch' })
  assert.deepEqual(await read({}, { ...expected, ambiguousEmail: true }), { status: 'unverified' })
  assert.deepEqual(await read({ before: { ...account, email: null } }), { status: 'unverified' })
  assert.deepEqual(await read({ before: { ...account, planType: 'business' } }), { status: 'unverified' })
  assert.deepEqual(await read({}, { ...expected, plan: 'enterprise' }), { status: 'unverified' })
})

test('查询过程中切换账号或工作区即舍弃先前的额度', async () => {
  assert.deepEqual(await read({ after: { ...account, email: 'other@example.test' } }), { status: 'mismatch' })
  assert.deepEqual(await read({ after: { ...account, workspaceName: 'new workspace' } }), { status: 'unverified' })
  assert.deepEqual(await read({ notify: true }), { status: 'unverified' })
})

test('额度查询出错仍可补充已复核的套餐，失败与缺失字段均不回显诊断内容', async () => {
  const partial = await read({ fail: true })
  assert.equal(partial.status, 'error')
  assert.equal(partial.observation.plan, 'plus')
  assert.deepEqual(partial.observation.windows, [])
  assert.ok(!JSON.stringify(partial).includes('private-test-details'))
  assert.deepEqual(await readLocalCodexQuota(expected, { executable: (process.env.DSH_TEST_CHILD_NODE || process.execPath) + '.missing' }), { status: 'not_installed' })
  assert.deepEqual(await readLocalCodexQuota(expected, {
    executable: (process.env.DSH_TEST_CHILD_NODE || process.execPath), prefixArgs: ['-e', 'setInterval(() => {}, 1000)', '--'], timeout: 100
  }), { status: 'error' })
})
