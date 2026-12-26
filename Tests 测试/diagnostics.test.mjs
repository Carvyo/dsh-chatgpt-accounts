import test from 'node:test'
import assert from 'node:assert/strict'
import { diagnosticReport, requestReading } from '../diagnostics.js'
import { createService } from '../index.js'
import manifest from '../package.json' with { type: 'json' }
import runtimeManifest from '@deepseek-ai/dsh/package.json' with { type: 'json' }

test('诊断只复制列明的技术字段，并读取实际 DSH 版本', async () => {
  const sensitive = 'private-fixture@example.test'
  const unsafe = { id: sensitive, email: sensitive, label: sensitive, connected: true,
    quota: { refreshOutcome: 'updated', url: sensitive, message: sensitive, balance: '198.7' } }
  const reading = requestReading({id: 'gpt-6.3', window: 1000000, name: sensitive}, 'completed', true)
  const report = await diagnosticReport(unsafe, 'codex_managed', reading)
  assert.deepEqual(report, {pluginVersion:manifest.version, dshVersion:runtimeManifest.version, quotaSource:'codex_managed',
    accountConnected:true, lastQuotaCheck:'updated', lastRequest:{model:'gpt-6.3',contextWindow:1000000,outcome:'completed',usageReported:true}})
  assert.equal(requestReading({id: sensitive, window: -1}, 'failed', false).model, null)
  assert.equal((await diagnosticReport(null, 'auto', null)).accountConnected, null)
})

test('一次失败的模型请求仅影响当前账号的诊断，重新登录后不沿用旧读数', async () => {
  const model = {slug:'gpt-6.3', display_name:'private nickname', context_window:512000}
  const rows = ['a','b'].map(id => ({id, connected:true, models:[model], quotaGeneration:'first'}))
  let adapter
  const service = createService({list:()=>rows}, {get:()=>({enabled:true, window:null})})
  service.connect({llm:{registerAdapter(_ids, item) { adapter = item; return Object.assign(()=>{}, {replace(){}}) }}, inject(){}})
  try {
    await assert.rejects(Array.fromAsync(adapter.stream({provider:'chatgpt-a', model:model.slug})), /本机桌面/)
    const read = id => service.call('diagnostic', {id}).then(report=>report.lastRequest)
    assert.deepEqual(await read('a'), {model:'gpt-6.3',contextWindow:512000,outcome:'failed',usageReported:false})
    assert.equal(await read('b'), null)
    rows[0].quotaGeneration='next'
    assert.equal(await read('a'), null)
    await assert.rejects(read('removed'), /已移除/)
  } finally { service.dispose() }
})
