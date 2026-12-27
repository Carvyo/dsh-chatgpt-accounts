import assert from 'node:assert/strict'
import test from 'node:test'
import {PassThrough} from 'node:stream'
import {BlockAssembler, requestImageHandleText} from '@deepseek-ai/dsh-llm'
import {registerAdapters, providerId} from '../adapter.js'
import {dshUsage, rpcFailure} from '../adapter-rpc.js'
import {modelToolParameters} from '../adapter-tool-schema.js'
import {listenForResponseUsage} from '../codex-response-usage.js'

const text = value => ({type: 'text', text: value})
function harness(perform, attachments, supportsToolBatchBoundary = false) {
  const models = {slug: 'model', max_context_window: 1000000, context_window: 128000,
    supported_reasoning_levels: ['medium', 'high'], default_reasoning_level: 'medium'}
  const roster = ['a', 'b'].map(id => ({id, label: id, connected: true,
    models: [{...models, input_modalities: id === 'a' ? ['text', 'image'] : ['text'],
      service_tiers: id === 'a' ? ['fast'] : []}]}))
  const calls = [], sessions = [], usage = [], limits = [], accepted = [], rejected = [], exhausted = []
  const readings = []
  const preferences = {get() {return {enabled: true, window: null}}}
  const accounts = {
    list: () => roster, replayScope: id => 'login-' + id,
    recordRateLimits: (...v) => limits.push(v), recordAccepted: (...v) => accepted.push(v),
    recordLimit: (...v) => exhausted.push(v),
    async withChatPeer(id, gen, signal, callback, task, modelId) {
      assert.equal(modelId, 'model')
      assert.equal(gen, 'login-' + id)
      const threadId = 'thread-' + sessions.length, turnId = 'turn-1'
      let handler, notify
      const session = {id, threadId, closed: false}
      sessions.push(session)
      const peer = {
        supportsToolBatchBoundary,
        cwd: 'isolated', onRequest(fn) {handler = fn; return () => {handler = null}},
        onNotification(fn) {notify = fn; return () => {notify = null}},
        async request(method, params) {
          calls.push({id, method, params})
          if (method === 'thread/start') return {thread: {id: 'template-' + threadId}, model: 'model'}
          if (method === 'thread/resume') return {thread: {id: params.threadId}, model: 'model'}
          if (method === 'thread/fork') return {thread: {id: threadId}, model: 'model'}
          if (method === 'thread/inject_items') return {}
          if (method === 'turn/start') {
            const notice = (method, data) => notify?.(method, {threadId, turnId, ...data})
            const tool = (name, callId, args) => handler('item/tool/call', {
              threadId, turnId, namespace: 'dsh', tool: name, callId, arguments: args,
            })
            const finish = status => notice('turn/completed', {turn: {id: turnId, status}})
            perform?.({notice, tool, finish, session, params, signal})
            if (!perform) finish('completed')
            return {turn: {id: turnId}}
          }
          assert.fail(method)
        },
      }
      try { return await callback(peer, signal) } finally { session.closed = true }
    },
  }
  let adapter
  const ctx = {get: () => attachments, llm: {registerAdapter(_ids, value) {
    adapter = value
    return Object.assign(() => {}, {replace() {}})
  }}}
  const services = {accounts, preferences, isLocalDesktop: () => true, isFast: () => true,
    recordRequest: (account, model, outcome, reported) => readings.push([account.id, model.window, outcome, reported]),
    onFastRejected: (...v) => rejected.push(v), observeUsage: (...v) => usage.push(v)}
  registerAdapters(ctx, services)
  function stream(id, extra = {}) {
    return adapter.stream({sessionId: 'session', provider: providerId(id), model: 'model', reasoningEffort: 'high',
      messages: [{role: 'user', content: [text('请求')]}],
      tools: [{name: 'echo', description: '复述', parameters: {type: 'object'}}], ...extra})
  }
  return {adapter, accounts, calls, sessions, preferences, usage, accepted, limits, rejected, exhausted, stream, readings,
    call: (id, extra) => Array.fromAsync(stream(id, extra))}
}

test('DSH 和官方组件同步实际窗口；会话切账号采用独立进程、推理档和快速模式', async () => {
  const h = harness()
  assert.equal((await h.adapter.resolveModel('chatgpt-a', 'model')).context.contextWindow, 1000000)
  assert.equal((await h.adapter.resolveModel('chatgpt-a', 'model')).reasoning.defaultEffort, 'medium')
  h.preferences.get = () => ({enabled: true, window: 512000})
  assert.equal((await h.adapter.resolveModel('chatgpt-b', 'model')).context.contextWindow, 512000)
  await h.call('a')
  await h.call('b')
  assert.deepEqual(h.sessions.map(s => [s.id, s.closed]), [['a', true], ['b', true]])
  for (const {params} of h.calls.filter(c => c.method === 'thread/start')) {
    assert.equal(params.config.model_context_window, 512000)
    assert.equal(params.historyMode, 'paginated')
    assert.equal(params.cwd, 'isolated')
    assert.deepEqual(params.environments, [])
    assert.equal(params.approvalPolicy, 'never')
    assert.equal(params.dynamicTools[0].tools[0].name, 'echo')
    assert.equal(params.config.features.shell_tool, false)
  }
  const turns = h.calls.filter(c => c.method === 'turn/start')
  assert.deepEqual(turns.map(c => [c.id, c.params.effort, c.params.serviceTierForTurn]), [['a','high','fast'],['b','high','default']])
})

test('目录缺少窗口时仍能选择并请求模型，窗口交给 Codex 决定', async () => {
  const h = harness()
  const raw = h.accounts.list()[0].models[0]
  delete raw.context_window
  delete raw.max_context_window
  assert.deepEqual((await h.adapter.listModels('chatgpt-a')).map(m => m.id), ['model'])
  assert.equal((await h.adapter.resolveModel('chatgpt-a','model')).context, undefined)
  await h.call('a')
  const {params} = h.calls.find(c => c.method === 'thread/start')
  assert.equal(params.model, 'model')
  assert.equal(params.allowProviderModelFallback, false)
  assert.ok(!Object.hasOwn(params.config,'model_context_window'))
  assert.ok(!Object.hasOwn(params.config,'model_auto_compact_token_limit'))
})

test('流式输出与用量由原生通知还原；最终快照只结算一次，全部主机工具交回 DSH', async () => {
  const waiting = []
  const h = harness(({notice, tool, session}) => {
    notice('item/reasoning/summaryTextDelta', {itemId: 'thinking', delta: '摘要'})
    notice('item/agentMessage/delta', {itemId: 'msg', delta: '你好'})
    notice('item/completed', {item: {type: 'agentMessage', id: 'msg', text: '你好！'}})
    notice('account/rateLimits/updated', {rateLimits: {primary: {usedPercent: 13}}})
    notice('thread/tokenUsage/updated', {tokenUsage: {last: {inputTokens: 100, cachedInputTokens: 40, outputTokens: 10, totalTokens: 110}}})
    for (const id of ['first','second']) waiting.push(tool('echo', id, {s: id}).then(result => {
      assert.equal(session.closed, true)
      assert.equal(result.success, false)
    }))
  })
  const chunks = await h.call('a')
  await Promise.all(waiting)
  const assembler = new BlockAssembler()
  chunks.forEach(c => assembler.push(c))
  assert.deepEqual(assembler.blocks(), [{type: 'reasoning', text: '摘要'}, text('你好！'),
    ...['first','second'].map(id => ({type: 'tool-call', id, name: 'echo', arguments: JSON.stringify({s:id})}))])
  assert.equal(chunks.at(-1).reason.kind, 'tool-calls')
  assert.equal(chunks.at(-1).replayState.response.accountGeneration, 'login-a')
  assert.deepEqual(h.usage[0], ['a','session',{inputTokens:60,cacheReadTokens:40,outputTokens:10,totalTokens:110}])
  assert.equal(h.limits[0][2], 'login-a')
  assert.deepEqual(h.accepted, [['a','login-a']])
})

test('连续四个工具步和最终回复分别上报本轮用量，重复通知和缓存不会被重复计费', async () => {
  let current = 0
  const expected = []
  const h = harness(({notice, tool, finish}) => {
    const step = ++current
    const last = {inputTokens: 100 + step, cachedInputTokens: 40, outputTokens: step, totalTokens: 100 + step * 2}
    const standard = () => notice('thread/tokenUsage/updated', {tokenUsage: {
      // 总量包含先前回合。日志中的每一行只能使用本轮样本。
      total: {inputTokens: 9000, outputTokens: 1000, totalTokens: 10000}, last,
    }})
    const early = () => notice('dsh/responseUsage', {tokenUsage: last})
    expected.push({inputTokens: last.inputTokens - 40, cacheReadTokens: 40, outputTokens: step, totalTokens: last.totalTokens})
    if (step === 5) {
      early()
      standard()
      finish('completed')
      return
    }
    if (step === 1) early()
    tool('echo', 'tool-' + step, {})
    if (step === 2) tool('echo', 'parallel', {})
    if (step === 1) standard()
    else setTimeout(() => {
      if (step !== 4) early()
      if (step !== 3) standard()
    }, 12)
  })
  for (let step = 1; step <= 5; step++) {
    const chunks = await h.call('a')
    const finish = chunks.at(-1)
    assert.equal(finish.reason.kind, step === 5 ? 'stop' : 'tool-calls')
    const reports = chunks.filter(c => c.type === 'usage')
    assert.deepEqual(reports.map(c => c.usage), [expected[step - 1]], '第 ' + step + ' 次请求应有且只有一个本轮样本')
    assert.deepEqual(h.usage.at(-1), ['a','session',expected[step - 1]])
    assert.equal(h.usage.length, step)
    assert.deepEqual(h.readings.at(-1), ['a',1000000,'completed',true])
    const tools = chunks.filter(c => c.type === 'block-end' && c.block.type === 'tool-call')
    assert.equal(tools.length, step === 5 ? 0 : step === 2 ? 2 : 1)
  }
})

test('缺少本轮用量时不会采用其他线程、回合或总计，也不会伪造零', async () => {
  const other = {inputTokens: 400, outputTokens: 70, totalTokens: 470}
  const h = harness(({notice, tool}) => {
    tool('echo', 'missing', {})
    setTimeout(() => {
      notice('thread/tokenUsage/updated', {threadId: 'different', tokenUsage: {last: other}})
      notice('dsh/responseUsage', {threadId: 'different', tokenUsage: other})
      notice('thread/tokenUsage/updated', {turnId: 'different', tokenUsage: {last: other}})
      notice('thread/tokenUsage/updated', {tokenUsage: {total: other}})
    }, 8)
  })
  const chunks = await h.call('a')
  assert.equal(chunks.at(-1).reason.kind, 'tool-calls')
  assert.deepEqual(chunks.filter(chunk => chunk.type === 'usage'), [])
  assert.deepEqual(h.usage, [])
  assert.deepEqual(h.readings, [['a',1000000,'completed',false]])
})

test('同一次采样两个通知可以互补，非零推理与缓存写入保留且只上报一次', async () => {
  for (const reverse of [false, true]) {
    const h = harness(({notice, finish}) => {
      const basic = {inputTokens:120, outputTokens:19, totalTokens:139}
      const early = () => notice('dsh/responseUsage',{turnId:undefined,tokenUsage:{...basic,cachedInputTokens:41,reasoningOutputTokens:8}})
      const rpc = () => notice('thread/tokenUsage/updated',{tokenUsage:{last:{...basic,cacheWriteInputTokens:7}}})
      if (reverse) { rpc(); early() } else { early(); rpc() }
      finish('completed')
    })
    const chunks = await h.call('a')
    assert.deepEqual(chunks.filter(row=>row.type==='usage').map(row=>row.usage),[
      {inputTokens:72,outputTokens:19,totalTokens:139,cacheReadTokens:41,cacheWriteTokens:7,reasoningTokens:8}])
  }
  const zero = {inputTokens:1,outputTokens:0,cacheWriteInputTokens:0,reasoningOutputTokens:0}
  assert.deepEqual(dshUsage(zero),{inputTokens:1,outputTokens:0,totalTokens:1,cacheWriteTokens:0,reasoningTokens:0})
  assert.deepEqual(dshUsage({inputTokens:1,outputTokens:2,totalTokens:22}),{inputTokens:1,outputTokens:2})
})

test('官方完成事件只转交分支和计数，分包、无关诊断、畸形值与超长行均不影响后面的有效样本', () => {
  const stream = new PassThrough(), received = []
  listenForResponseUsage(stream, item => received.push(item))
  const fields = {'event.name':'codex.sse_event', 'event.kind':'response.completed', 'conversation.id':'thread-a',
    input_token_count:'100', output_token_count:3, cached_token_count:0, tool_token_count:103, unrelated:'模拟私有字段'}
  function line(change = {}, target = 'codex_otel.trace_safe') { return JSON.stringify({target, fields:{...fields,...change}}) + '\n' }
  const bad = [line({}, 'other'), line({'event.kind':'response.started'}), line({input_token_count:-1}),
    line({output_token_count:1.5}), line({output_token_count:'NaN'}), line({'conversation.id':''}),
    line({extra:'x'.repeat(40000)}), '{ invalid json }\n'].join('')
  stream.write(Buffer.from(bad + line().slice(0, 20)))
  stream.end(Buffer.from(line().slice(20) + line({cached_token_count:undefined})))
  assert.deepEqual(received, [
    {threadId:'thread-a', tokenUsage:{inputTokens:100, outputTokens:3, totalTokens:103, cachedInputTokens:0}},
    {threadId:'thread-a', tokenUsage:{inputTokens:100, outputTokens:3, totalTokens:103}},
  ])
})

test('已收到本轮用量后失败，经账号复核先上报用量再抛出原错误；归属变化不传递计数', async () => {
  for (const changedIdentity of [false,true]) {
    const h = harness(({notice, finish}) => {
      notice('dsh/responseUsage', {tokenUsage:{inputTokens:12,outputTokens:3,reasoningOutputTokens:2}})
      notice('thread/tokenUsage/updated', {tokenUsage:{last:{inputTokens:0,outputTokens:0}}})
      finish('failed')
    })
    const run = h.accounts.withChatPeer
    h.accounts.withChatPeer = async (...args) => {
      const result = await run(...args)
      if (changedIdentity) throw new Error('模拟账号复核失败')
      return result
    }
    const output = []
    await assert.rejects(async()=>{for await (const chunk of h.stream('a')) output.push(chunk)})
    assert.equal(output.some(c=>c.type==='finish'),false)
    assert.deepEqual(output.filter(c=>c.type==='usage').map(c=>c.usage),changedIdentity?[]:[
      {inputTokens:12,outputTokens:3,totalTokens:15,reasoningTokens:2}])
    assert.equal(h.usage.length,changedIdentity?0:1)
    assert.deepEqual(h.readings[0],['a',1000000,'failed',!changedIdentity])
  }
})

test('失败回合仅有线程快照时保留缺失，其他回合的完成账单也不能用于确认', async () => {
  for (const inputTokens of [0,91]) {
    const h = harness(({notice, finish}) => {
      notice('dsh/responseUsage', {turnId:'unrelated',tokenUsage:{inputTokens,outputTokens:3}})
      notice('thread/tokenUsage/updated', {tokenUsage:{last:{inputTokens,outputTokens:0},total:{inputTokens:91,outputTokens:3}}})
      finish('failed')
    })
    const chunks = []
    await assert.rejects(async()=>{for await (const chunk of h.stream('a')) chunks.push(chunk)})
    assert.equal(chunks.some(chunk=>chunk.type==='usage'),false)
    assert.equal(h.usage.length,0)
  }
})

test('工具调用后取消，迟到的用量不会写入已结束的请求', async () => {
  const controller = new AbortController()
  const h = harness(({tool, notice}) => {
    tool('echo', 'cancelled', {})
    queueMicrotask(() => {
      controller.abort()
      notice('thread/tokenUsage/updated', {tokenUsage: {last: {inputTokens: 5, outputTokens: 1, totalTokens: 6}}})
    })
  })
  await assert.rejects(h.call('a', {signal: controller.signal}), {name: 'AbortError'})
  assert.equal(h.sessions[0].closed, true)
  assert.equal(h.usage.length, 0)
  assert.deepEqual(h.readings, [['a',1000000,'cancelled',false]])
})

test('官方边界到达后等待全部并行工具；慢于旧超时的回报仍归这一轮', async () => {
  const h = harness(({notice, tool}) => {
    notice('dsh/toolReceived', {callId:'foreign',turnId:'another-turn'})
    notice('dsh/toolBatchReady', {turnId:'another-turn'})
    tool('echo','first',{})
    notice('dsh/toolReceived', {callId:'first'})
    notice('dsh/toolReceived', {callId:'second'})
    setTimeout(() => {
      notice('dsh/responseUsage', {turnId:undefined,tokenUsage:{inputTokens:9, cachedInputTokens:0, outputTokens:2, totalTokens:11}})
      notice('dsh/toolBatchReady', {})
      setTimeout(() => tool('echo','second',{}), 10)
    }, 1250)
  }, undefined, true)
  const chunks = await h.call('a')
  assert.deepEqual(chunks.filter(c=>c.type==='block-end').map(c=>c.block.id), ['first','second'])
  assert.deepEqual(chunks.filter(c=>c.type==='usage').map(c=>c.usage),
    [{inputTokens:9,cacheReadTokens:0,outputTokens:2,totalTokens:11}])
  assert.equal(chunks.at(-1).reason.kind, 'tool-calls')
})

test('批次边界可以先于或晚于工具 RPC，官方缺少计数时也应正常交接', async () => {
  for (const before of [true, false]) {
    const h = harness(({tool,notice}) => {
      notice('dsh/toolReceived', {callId:'one'})
      if (before) notice('dsh/toolBatchReady', {})
      tool('echo','one',{})
      if (!before) setTimeout(() => notice('dsh/toolBatchReady', {}), 10)
    }, undefined, true)
    const chunks = await h.call('a')
    assert.equal(chunks.at(-1).reason.kind,'tool-calls')
    assert.deepEqual(h.usage,[])
  }
})

test('声明了未送达的第二个工具时，取消仍可终止且不会交付半个批次', async () => {
  const ready = Promise.withResolvers(), controller = new AbortController()
  const h = harness(({tool,notice}) => {
    notice('dsh/toolReceived', {callId:'one'})
    notice('dsh/toolReceived', {callId:'missing'})
    notice('dsh/toolBatchReady', {})
    tool('echo','one',{})
    setTimeout(ready.resolve,15)
  }, undefined, true)
  const stream=h.call('a',{signal:controller.signal})
  await ready.promise
  controller.abort()
  await assert.rejects(stream,{name:'AbortError'})
  assert.equal(h.sessions[0].closed,true)
  assert.deepEqual(h.accepted,[])
})

test('首个工具到达后模型仍在采样，超过一分钟也不应提前交接', async t => {
  t.mock.timers.enable({apis:['setTimeout']})
  const ready = Promise.withResolvers()
  const h = harness(({notice,tool}) => {
    notice('dsh/toolReceived',{callId:'one'})
    tool('echo','one',{})
    ready.resolve({notice,tool})
  }, undefined, true)
  let finished = false
  const stream = h.call('a').finally(() => { finished = true })
  const {notice,tool} = await ready.promise
  await new Promise(next=>setImmediate(next))
  t.mock.timers.tick(61000)
  await new Promise(next=>setImmediate(next))
  assert.equal(finished,false)
  notice('dsh/toolReceived',{callId:'two'})
  tool('echo','two',{})
  notice('dsh/toolBatchReady',{})
  const chunks=await stream
  assert.deepEqual(chunks.filter(c=>c.type==='block-end').map(c=>c.block.id),['one','two'])
  assert.equal(chunks.at(-1).reason.kind,'tool-calls')
})

test('压缩、切号与工具回传只重放 DSH 本次给出的历史；用户和工具图片均由附件库读取', async () => {
  const data = Buffer.from([1,2,3])
  const ref = {attachmentId: 'img', mediaType:'image/png', width:1, height:1, bytes:3}
  const image = {type:'image', attachment:ref}
  const h = harness(undefined, {async readImage() { return {ref,data} }})
  const history = [{role:'developer',content:[text('已压缩的上下文')]},
    {role:'assistant', content:[{type:'reasoning',text:'不重放的推理'}, {type:'tool-call',id:'call-1',name:'echo',arguments:'{}'}]},
    {role:'tool',toolCallId:'call-1',content:[text('图片完成'),image]}]
  await h.call('a', {messages:history})
  const injected = h.calls.find(c=>c.method==='thread/inject_items' && c.params.threadId==='thread-0').params.items
  assert.deepEqual(injected.map(i=>i.type), ['message','function_call','function_call_output'])
  assert.equal(injected[1].namespace, 'dsh')
  assert.equal(injected[1].call_id, injected[2].call_id)
  assert.equal(injected[2].output.at(-1).image_url, 'data:image/png;base64,AQID')
  await h.call('a',{messages:[{role:'user',content:[image]}]})
  assert.equal(h.calls.at(-1).params.input.at(-1).url, 'data:image/png;base64,AQID')
  await assert.rejects(h.call('b',{messages:[{role:'user',content:[image]}]}),{code:'UNSUPPORTED_CONTENT'})
  assert.equal(h.sessions.length, 2)
  const forks = h.calls.filter(c => c.method === 'thread/fork')
  assert.equal(forks.length, 2)
  assert.equal(forks[0].params.threadId, forks[1].params.threadId)
  assert.ok(forks.every(c => c.params.experimentalPredictionMode && c.params.ephemeral))
})

test('用户截图和工具截图按各次引用标注坐标系，同一附件只读取一次', async () => {
  const ref = {attachmentId:'screen-7',mediaType:'image/png',width:800,height:450,bytes:3}
  const image = coordinateSpace => ({type:'image',attachment:{...ref,coordinateSpace,name:'private.png'}})
  let reads = 0
  const h = harness(undefined,{async readImage(){reads++;return {ref,data:Buffer.from([1,2,3])}}})
  const tool = image({width:1600,height:900})
  const user = image({width:1200,height:675})
  await h.call('a',{messages:[
    {role:'assistant',content:[{type:'tool-call',id:'call-1',name:'echo',arguments:'{}'}]},
    {role:'tool',toolCallId:'call-1',content:[tool]},
    {role:'user',content:[user]},
  ]})
  assert.equal(reads,1)
  const prior = h.calls.find(c=>c.method==='thread/inject_items' && c.params.threadId==='thread-0').params.items
  const output = prior.find(row=>row.type==='function_call_output').output
  const input = h.calls.find(c=>c.method==='turn/start').params.input
  for (const [parts,block] of [[output,tool],[input,user]]) {
    const descriptor = parts.find(part=>part.text?.includes('screen-7')).text
    assert.equal(descriptor,requestImageHandleText({
      attachmentId:'"screen-7"',coordinateSpace:block.attachment.coordinateSpace,
    },ref))
    assert.doesNotMatch(descriptor,/private\.png/)
    assert.equal(parts.at(-1).image_url ?? parts.at(-1).url,'data:image/png;base64,AQID')
  }
})

test('同尺寸、缺失或无效坐标信息不改变既有图片前缀，原图尺寸不能充当坐标系', async () => {
  const ref = {attachmentId:'still',mediaType:'image/png',width:16,height:10,bytes:3}
  const h = harness(undefined,{async readImage(){return {ref,data:Buffer.from([1,2,3])}}})
  const sizes = [undefined,{width:16,height:10},{width:-1,height:20},{width:'32',height:20},
    {width:32,height:0},{width:32,height:20.5},{width:32,height:2**53}]
  for (const coordinateSpace of sizes) {
    const image = {type:'image',attachment:{...ref,originalDimensions:{width:32,height:20},coordinateSpace}}
    await h.call('a',{messages:[{role:'user',content:[image]}]})
    const input = h.calls.at(-1).params.input
    assert.equal(input.at(-2).text,'DSH image attachment "still" (16x10).')
  }
})

test('速率、无额度、快速模式不可用与窗口错误返回给 DSH', async () => {
  for (const [error,code] of [[{codexErrorInfo:'contextWindowExceeded'},'CONTEXT_WINDOW_EXCEEDED'],
      [{codexErrorInfo:'rateLimitExceeded'},'RATE_LIMIT'], [{codexErrorInfo:'usageLimitExceeded'},'ACCOUNT_QUOTA'],
      [{codexErrorInfo:'badRequest',message:'unsupported service_tier'},'UNSUPPORTED_OPTION']]) {
    const h = harness(({notice}) => notice('turn/completed',{turn:{id:'turn-1',status:'failed',error}}))
    await assert.rejects(h.call('a'),{code})
    assert.equal(h.exhausted.length, Number(code==='ACCOUNT_QUOTA'))
    assert.equal(h.rejected.length, Number(code==='UNSUPPORTED_OPTION'))
  }
})

test('中止、丢失订阅连接和意外的其他工具不会继续执行', async () => {
  const ready = Promise.withResolvers()
  const h = harness(()=>ready.resolve())
  const controller = new AbortController()
  const turn = h.call('a',{signal:controller.signal})
  await ready.promise
  controller.abort()
  await assert.rejects(turn,{name:'AbortError'})
  assert.equal(h.sessions[0].closed, true)
  const foreign = harness(({tool})=>assert.throws(()=>tool('unregistered','bad',{}),{code:'UNSUPPORTED_OPTION'}))
  await assert.rejects(foreign.call('b'), {code:'UNSUPPORTED_OPTION'})
  const local = harness(({notice})=>notice('item/started',{item:{type:'commandExecution'}}))
  await assert.rejects(local.call('a'), {code:'UNSUPPORTED_OPTION'})
})

test('DSH 的 MCP 与特殊工具名双向映射，下一轮使用同名，即使工具已禁用', async () => {
  const names = ['run_code','echo','mcp', 'mcp__demo__search', 'docs:search.files','docs.search:files',
    '上游工具','task_' + 'x'.repeat(180), 'dshx_reserved']
  const tools = names.map(name => ({name, description:'查找资料', parameters:{type:'object',
    properties:{q:{anyOf:[{type:'string'},{type:'null'}]}}}}))
  let aliases, callCount = 0
  const h = harness(({tool,finish}) => {
    if (callCount++) return finish('completed')
    aliases = h.calls.find(c => c.method === 'thread/start').params.dynamicTools[0].tools.map(t => t.name)
    assert.equal(new Set(aliases).size, names.length)
    assert.ok(aliases.every(name => /^[a-zA-Z0-9_-]{1,64}$/.test(name) && !/^mcp(?:__|$)/.test(name)))
    assert.deepEqual(aliases.slice(0,2), ['run_code','echo'])
    for (let index = 1; index < names.length; index++) tool(aliases[index], 'id-' + index, {q:'hi'})
  })
  const chunks = await h.call('a',{tools, reasoningEffort:'low'})
  const calls = chunks.filter(c => c.type === 'block-end').map(c => c.block)
  assert.deepEqual(calls.map(c => c.name),names.slice(1))
  assert.ok(calls.every(c => c.arguments === '{"q":"hi"}'))
  const messages = [{role:'assistant', content:calls}, ...calls.map(c => ({
    role:'tool',toolCallId:c.id,content:[text('结果')],
  }))]
  await h.call('b',{tools:[],messages})
  const history = h.calls.findLast(c => c.method === 'thread/inject_items').params.items
  assert.deepEqual(history.filter(item => item.type === 'function_call').map(item => item.name), aliases.slice(1))
  assert.deepEqual(history.filter(item => item.type === 'function_call_output').map(item => item.call_id), calls.map(c => c.id))
})

test('组件阶段和已知错误保留诊断，但目录错误、本机未知原因和无权访问不会被当成临时服务故障', () => {
  const privateText = 'private@example.invalid ?access_token=private'
  for (const [raw,code,words] of [
    [{reason:'invalid_params',stage:'thread/start',rpcCode:-32602,issue:'tool_schema'},'INVALID_REQUEST',['创建会话模板','工具参数声明','RPC -32602']],
    [{reason:'auth',stage:'account/read',status:403},'AUTH',['核对账号','HTTP 403']],
    [{reason:'error',stage:'models/load',issue:'catalog'},'UNKNOWN',['加载模型目录','未发送对话','同步模型']],
    [{reason:'error',stage:'models/load',issue:'missing_model'},'UNKNOWN_MODEL',['未发送对话','同步模型']],
    [{reason:'not_installed',stage:'process/start'},'COMPONENT_UNAVAILABLE',['启动内置组件']],
    [{codexErrorInfo:{httpConnectionFailed:{httpStatusCode:400}}},'INVALID_REQUEST',['HTTP 400']],
    [{codexErrorInfo:'responseTooManyFailedAttempts'},'UPSTREAM_RETRIES_EXHAUSTED',['重试次数']],
    [{codexErrorInfo:'serverOverloaded'},'SERVER',['模型服务']],
    [{stage:privateText, reason:privateText, issue:privateText, codexErrorInfo:privateText},'UNKNOWN',['准备聊天']],
  ]) {
    const error = rpcFailure({...raw,message:privateText},null)
    assert.equal(error.code,code)
    for (const word of words) assert.ok(error.message.includes(word))
    assert.ok(!error.message.includes('private'))
  }
})

test('DSH 参数表保留全部字段、必填与开放 JSON 值，完整 JSON Schema 保留原有约束', () => {
  assert.deepEqual(modelToolParameters({}), {type:'object',properties:{}})
  const shorthand = {
    type:{type:'string',required:true}, description:{type:'string',required:false},
    choice:{anyOf:[{type:'string'},{type:'null'}],description:'可选值'},
    data:{description:'任意 JSON 值'}, list:{type:'array',items:{type:'boolean'}},
    control:{type:'object', properties:{limit:{type:'integer',required:true}}, additionalProperties:false},
  }
  const copy = structuredClone(shorthand)
  const schema = modelToolParameters(shorthand)
  assert.deepEqual(shorthand,copy)
  assert.equal(schema.type,'object')
  assert.deepEqual(Object.keys(schema.properties),Object.keys(shorthand))
  assert.deepEqual(schema.required,['type'])
  assert.deepEqual(schema.properties.type,{type:'string'})
  assert.deepEqual(schema.properties.description,{type:'string'})
  assert.deepEqual(schema.properties.choice,shorthand.choice)
  assert.equal(schema.properties.data.description,shorthand.data.description)
  const ref = '#/$defs/dsh_any_json'
  assert.equal(schema.properties.data.$ref,ref)
  const kinds = schema.$defs.dsh_any_json.anyOf
  assert.deepEqual(kinds.map(item=>item.type).sort(),['array','boolean','null','number','object','string'])
  assert.equal(kinds.find(item=>item.type==='object').additionalProperties,true)
  assert.equal(kinds.find(item=>item.type==='array').items.$ref,ref)
  assert.deepEqual(schema.properties.control,{type:'object',properties:{limit:{type:'integer'}},additionalProperties:false,required:['limit']})
  const compiled = {type:'object',additionalProperties:false,properties:{delta:{type:'array',items:{type:'number'}}},required:['delta']}
  assert.deepEqual(modelToolParameters(compiled),compiled)
  assert.deepEqual(modelToolParameters({properties:compiled.properties,required:compiled.required}),
    {type:'object',properties:compiled.properties,required:compiled.required})
  assert.deepEqual(modelToolParameters({additionalProperties:{type:'string'}}),{type:'object',additionalProperties:{type:'string'}})
})

test('组件未接管预算时沿用原始模板，turn/start 仍选持续且没有额外消息', async () => {
  const h = harness()
  await h.call('a', {reasoningEffort: 'persistent'})
  const select = method => h.calls.filter(row => row.method === method).map(row => row.params)
  assert.equal(select('thread/start')[0].config.model_reasoning_effort, undefined)
  assert.equal(select('turn/start')[0].effort, 'persistent')
  assert.equal(select('thread/inject_items').length, 1)
  assert.equal(select('thread/inject_items')[0].threadId, 'template-thread-0')
})
