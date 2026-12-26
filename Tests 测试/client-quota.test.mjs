import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

test('统一登录通过本插件的严格网关操作，不接受外部额度数据', async () => {
  let plugin, schema
  const fromHost = createRequire(process.env.DSH_TEST_RUNTIME ? resolve(process.env.DSH_TEST_RUNTIME, 'package.json') : import.meta.url)
  const { z } = fromHost('zod')
  const loader = { load({ factory }) { plugin = factory(name => name === 'zod' ? { z } : {}) } }
  runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), { window: { __ModuleLoader__: loader } })
  const dispose = await plugin.apply({
    remote: { async $mount(value) { [schema] = value.descriptors; return () => {} } },
    inject() { return { dispose: async () => {} } }
  })
  try {
    assert.deepEqual([...plugin.inject], ['remote', 'slots', 'locale'])
    const [op, args] = schema.parameters.map(item => item.codec.create())
    for (const name of ['beginLogin', 'cancelLogin', 'refreshQuota', 'setImageEnabled', 'setImageAccount', 'setAllowPluginImageRequests']) assert.ok(op.safeParse(name).success)
    for (const name of ['beginQuotaLogin', 'cancelQuotaLogin', 'disconnectQuota']) assert.equal(op.safeParse(name).success, false)
    assert.ok(args.safeParse({ id: 'account-a', source: 'codex_managed' }).success)
    assert.equal(args.safeParse({ id: 'account-a', cache: { email: 'old@example.test' } }).success, false)
    assert.equal(args.safeParse({ source: 'subscriptions_cache' }).success, false)
    assert.equal(args.safeParse({ source: 'official' }).success, false)
  } finally { await dispose() }
})
