window.__ModuleLoader__.load({
  id: 'dsh-chatgpt-accounts',
  factory(require) {
    const React = require('react')
    const { z } = require('zod')
    const { createElement: h, useEffect, useState, useRef, useSyncExternalStore } = React
    const NS = 'chatgptAccounts'
    const operations = ['snapshot', 'beginLogin', 'cancelLogin', 'sync', 'refreshQuota', 'setQuotaSource', 'setQuotaReminder',
      'setShowThreshold', 'setImageEnabled', 'setImageAccount', 'setAllowPluginImageRequests',
      'threshold', 'diagnostic', 'rename', 'signOut', 'remove', 'model', 'fastRead', 'fastSet',
      'recoveryRead', 'beginRecovery']
    const quotaSources = ['auto', 'codex_managed', 'local_codex']
    const field = z.string().min(1).max(256)
    const callArguments = z.object({
      id: field.optional(), label: field.optional(), modelId: field.optional(), provider: field.optional(),
      sessionId: field.optional(), enabled: z.boolean().optional(), window: z.number().int().min(1024).nullable().optional(),
      source: z.enum(quotaSources).optional(), key: field.optional(),
    }).strict()
    function parameter(name, schema) {
      return { name, wire: name, source: 'json', codec: { mode: 'strict', typeSymbol: NS + '.' + name, create: () => schema } }
    }
    const contribution = {
      package: 'dsh-chatgpt-accounts',
      descriptors: [{
        id: 'chatgptAccounts/call', service: 'chatgptAccountsController', namespace: NS, method: 'call',
        invocation: { kind: 'direct' }, result: { mode: 'src-json' },
        parameters: [parameter('op', z.enum(operations)), parameter('args', callArguments)],
      }],
    }
    const dictionaries = {
      zh: {
        settingsGroup: '设置分类', images: '生图设置', preferences: '偏好设置',
        searchModels: '搜索模型名称或 ID', onlyEnabled: '仅已启用', noMatches: '没有符合条件的模型', clearFilters: '清除筛选',
        enabledCount: '已启用', clearSearch: '清空搜索',
        recoverChat: '聊天账号', recoverImage: '生图账号', needsLogin: '需要重新登录',
        recoverButton: '重新登录此账号', recovered: '已重新登录，可以手动重试。', loginBusy: '请先完成或取消正在进行的登录。',
        imageOrigin: '图片来源', bundledImageSource: '内置 Codex', editImage: '用这张继续改', addingImage: '正在加入草稿…',
        imageDraftFailed: '未能将这张图加入草稿，请检查图片是否可读取，以及当前会话是否允许添加图片。',
        diagnostics: '诊断', copyDiagnostics: '复制脱敏诊断', copiedDiagnostics: '已复制脱敏诊断',
        diagnosticsHelp: '复制插件与 DSH 版本、额度来源，以及所选账号本次运行中最近一次请求的模型、窗口和用量返回状态。',
        diagnosticsFallback: '剪贴板不可用，可以从这里手动复制。', diagnosticsError: '暂时无法读取诊断，请重试。',
        title: 'ChatGPT 订阅', add: '使用 ChatGPT 登录', login: '重新登录', launch: '在浏览器中授权', copyUrl: '手动复制授权链接',
        waiting: '等待浏览器授权…', preparing: '正在准备授权…', cancel: '取消', retry: '重试', accounts: '账号', models: '会话模型',
        noAccounts: '用 ChatGPT 账号登录一次，即可聊天、自动查额度和生图。', connected: '已连接', disconnected: '已退出',
        sync: '同步模型', syncing: '正在同步…', syncTime: '上次同步', rename: '改名', alias: '账号别名', save: '保存', signOut: '退出登录',
        remove: '移除账号', confirmRemove: '确认移除', confirmLogout: '确认退出', removeHelp: '从本机移除此账号？',
        logoutHelp: '结束此账号的登录？', enable: '启用', auto: '账号报告（自动最大）', custom: '自定义', context: '上下文窗口',
        preference: '新同步的模型默认启用。勾选和窗口设置在本机所有账号间共享。', empty: '暂无模型。连接账号后可重新同步。',
        limit: '账号报告', effective: 'DSH 窗口', unknown: '未提供', unavailable: '暂不可读',
        thresholdSetting: '在会话上下文面板显示自动压缩触发点', thresholdLabel: '自动压缩触发点',
        thresholdPreview: '发送前预估', thresholdDisabled: 'DSH 已关闭自动压缩', thresholdUnavailable: '本机会话暂未提供',
        mustEnter: '请输入至少 1,024 的整数 token 数。', quota: '订阅额度', left: '剩余', resets: '重置',
        manage: '查看官方用量', limited: '已达用量限制', updated: '更新于', sessionUsage: '本次运行 · 本会话',
        quotaReminder: '此账号的低额度提醒', quotaReminderHint: '剩余 10% 或更少时，在侧栏额度圈显示标记。', lowQuota: '额度偏低',
        accountDetails: '账号详情', plan: '套餐', email: '邮箱', weekly: '每周', fiveHour: '5 小时', credits: '点数余额',
        creditsUnit: '点', unlimitedCredits: '不限', noBalance: '该订阅接口未返回余额', noWindow: '该订阅接口未返回此周期额度', lastReading: '上次读数',
        notReported: '官方未提供', stale: '已过期', refreshing: '正在刷新…', refreshed: '刷新完成',
        noQuotaReturned: '该订阅接口未返回额度', refreshError: '刷新失败', lastUpdated: '上次额度更新', lastChecked: '上次查询',
        codexDetails: '从本机 Codex 补全', codexGuide: 'Codex CLI 安装指南',
        codexSetup: '如需补全账号信息，请安装 Codex CLI，用当前 DSH 账号登录 Codex，再点「刷新」。',
        codexMissing: '未找到本机 Codex CLI。请安装后用当前 DSH 账号登录，再点「刷新」。',
        codexSignIn: '请在本机 Codex 中用当前 DSH 的 ChatGPT 账号登录，再点「刷新」。',
        codexMismatch: '本机 Codex 登录的是另一个账号。请在 Codex 中切换到当前 DSH 账号，再点「刷新」。',
        codexUnverified: '无法确认本机 Codex 与当前 DSH 账号及工作区一致。请核对后再刷新。',
        codexError: '本机 Codex 查询失败。请确认 Codex CLI 已更新并登录，然后重试。',
        codexEmpty: '已核对本机 Codex 账号，Codex 没有返回所缺的账号信息。',
        codexUpdated: '已从本机 Codex 补充账号信息', codexPartial: '本机 Codex 已返回部分账号信息。',
        sidebarAccount: '账号', showEmail: '显示邮箱', hideEmail: '隐藏邮箱', quotaSource: '账号数据来源', autoSource: '自动获取', codex_managedSource: 'ChatGPT 订阅额度', local_codexSource: '本机 Codex',
        autoHelp: '优先读取当前登录账号的订阅额度，必要时用本机已登录的同账号 Codex 补充。',
        codex_managedHelp: '通过当前账号的 ChatGPT 订阅连接查询套餐和剩余额度。',
        local_codexHelp: '通过本机 Codex 获取套餐和额度。请用当前 DSH 来源对应的 ChatGPT 账号登录 Codex。',
        quotaSettings: '请在「ChatGPT 订阅」设置中重新登录当前账号。', quotaWrong: '登录的账号与当前账号不匹配，请选择同一个账号和工作区。',
        quotaIdentity: '无法确认账号及工作区，请核对后重新登录。', quotaIssue: '查询订阅额度失败，请重试。', quotaMissing: '未找到插件的内置 Codex 组件。', noSourceData: '此来源未提供',
        inner: '内圈', outer: '外圈',
        days: '天', hours: '小时', minutes: '分钟', period: '当前周期', fast: '快速模式',
        unsupported: '当前账号或模型未提供快速模式', fastHint: '启用后可能更快消耗额度', approx: '约', refresh: '刷新',
        loading: '正在读取…', invalidLink: '授权地址无效。', failed: '操作未完成。', model: '模型',
        missing: '使用 Codex 默认窗口', synced: '已同步模型', added: '新增', signedOut: '请重新登录以使用此账号。', accountSelect: '选择账号',
        rollback: '取消修改', apply: '应用', over: '手动值高于账号报告的窗口，实际请求仍受服务端限制。',
        imageToggle: '启用会话生图', imageSource: '插件内置 Codex · 使用所选生图账号的订阅额度',
        pluginImageToggle: '允许跨会话生图', pluginImageHelp: '其他插件可以让目标会话或子会话使用生图工具。插件自动发起的生图也会消耗所选账号的额度。',
        imageAccount: '生图账号', imageFollow: '跟随当前会话账号', imageUnavailable: '不可用', imageRemoved: '已移除的账号',
        weekRemaining: '周剩', fiveHourRemaining: '5h 剩', quotaPending: '待更新', sampledAt: '采样时间',
      },
      en: {
        settingsGroup: 'Settings categories', images: 'Images', preferences: 'Preferences',
        searchModels: 'Search name or ID', onlyEnabled: 'Enabled only', noMatches: 'No matching models', clearFilters: 'Clear filters',
        enabledCount: 'Enabled', clearSearch: 'Clear search',
        recoverChat: 'Chat account', recoverImage: 'Image account', needsLogin: 'needs to sign in again',
        recoverButton: 'Sign this account in again', recovered: 'Signed in. You can retry now.', loginBusy: 'Finish or cancel the current sign-in first.',
        imageOrigin: 'Image source', bundledImageSource: 'Bundled Codex', editImage: 'Edit this image', addingImage: 'Adding to draft…',
        imageDraftFailed: 'Could not attach this image. Check that the image is available and this chat can accept images.',
        diagnostics: 'Diagnostics', copyDiagnostics: 'Copy redacted diagnostics', copiedDiagnostics: 'Redacted diagnostics copied',
        diagnosticsHelp: 'Copy the plugin and DSH versions, quota source, and the model, context window and usage reporting status of the selected account’s latest request in this run.',
        diagnosticsFallback: 'Clipboard unavailable. Copy the report below.', diagnosticsError: 'Could not read diagnostics. Try again.',
        title: 'ChatGPT subscription', add: 'Sign in with ChatGPT', login: 'Sign in again', launch: 'Authorize in browser', copyUrl: 'Copy the authorization link manually',
        waiting: 'Waiting for authorization…', preparing: 'Preparing sign-in…', cancel: 'Cancel', retry: 'Retry', accounts: 'Accounts', models: 'Models',
        noAccounts: 'Sign in once to chat, track usage and generate images.', connected: 'Connected', disconnected: 'Signed out',
        sync: 'Sync models', syncing: 'Syncing…', syncTime: 'Last synced', rename: 'Rename', alias: 'Account label', save: 'Save', signOut: 'Sign out',
        remove: 'Remove account', confirmRemove: 'Confirm removal', confirmLogout: 'Confirm sign out', removeHelp: 'Remove this account from this device?',
        logoutHelp: 'Sign out of this account?', enable: 'Enable', auto: 'Account maximum (automatic)', custom: 'Custom', context: 'Context window',
        preference: 'Newly synced models are enabled by default. Selections and window sizes apply across accounts on this device.', empty: 'No models yet. Connect an account and sync again.',
        limit: 'Account window', effective: 'DSH window', unknown: 'Unavailable', unavailable: 'Usage unavailable',
        thresholdSetting: 'Show the auto-compaction threshold in the session context panel', thresholdLabel: 'Auto-compaction threshold',
        thresholdPreview: 'pre-send estimate', thresholdDisabled: 'Auto-compaction is off in DSH', thresholdUnavailable: 'Unavailable for this session',
        mustEnter: 'Enter a whole number of at least 1,024 tokens.', quota: 'Plan usage', left: 'remaining', resets: 'Resets',
        manage: 'Open usage settings', limited: 'Usage limit reached', updated: 'Updated', sessionUsage: 'This run · This session',
        quotaReminder: 'Low quota reminder for this account', quotaReminderHint: 'Mark the sidebar ring when 10% or less remains.', lowQuota: 'Low quota',
        accountDetails: 'Account details', plan: 'Plan', email: 'Email', weekly: 'Weekly', fiveHour: '5 hours', credits: 'Credit balance',
        creditsUnit: 'credits', unlimitedCredits: 'Unlimited', noBalance: 'The subscription endpoint did not return a balance', noWindow: 'Usage for this window was not returned', lastReading: 'Last reading',
        notReported: 'Not reported', stale: 'Expired', refreshing: 'Refreshing…', refreshed: 'Refresh complete',
        noQuotaReturned: 'The subscription endpoint did not return usage', refreshError: 'Refresh failed', lastUpdated: 'Last usage update', lastChecked: 'Last checked',
        codexDetails: 'Check local Codex', codexGuide: 'Codex CLI installation guide',
        codexSetup: 'For missing account details, install Codex CLI, sign in with the ChatGPT account selected in DSH, then select Refresh.',
        codexMissing: 'Codex CLI was not found. Install it, sign in with the ChatGPT account selected in DSH, then select Refresh.',
        codexSignIn: 'Sign in to local Codex with the ChatGPT account selected in DSH, then select Refresh.',
        codexMismatch: 'Local Codex is using a different account. Switch it to the account selected in DSH, then select Refresh.',
        codexUnverified: 'The local Codex account or workspace could not be matched. Check both before refreshing.',
        codexError: 'The local Codex query failed. Check that Codex CLI is up to date and signed in, then retry.',
        codexEmpty: 'The local Codex account matched, but Codex did not return the missing account details.',
        codexUpdated: 'Account details updated from local Codex', codexPartial: 'Local Codex returned some account details.',
        sidebarAccount: 'Account', showEmail: 'Show email', hideEmail: 'Hide email', quotaSource: 'Account data source', autoSource: 'Automatic', codex_managedSource: 'ChatGPT subscription usage', local_codexSource: 'Local Codex',
        autoHelp: 'Use the signed-in account’s quota first, then local Codex with a matching account for missing readings.',
        codex_managedHelp: 'Check the plan and remaining usage through the selected account’s ChatGPT subscription connection.',
        local_codexHelp: 'Read the plan and usage from local Codex. Sign in there with the ChatGPT account selected in DSH.',
        quotaSettings: 'Sign in to this account again in ChatGPT subscription settings.', quotaWrong: 'Select the same ChatGPT account and workspace.',
        quotaIdentity: 'Could not verify the account and workspace. Check both and sign in again.', quotaIssue: 'Could not read subscription usage. Please retry.', quotaMissing: 'The bundled Codex component could not be found.', noSourceData: 'Unavailable from this source',
        inner: 'inner ring', outer: 'outer ring',
        days: 'd', hours: 'h', minutes: 'min', period: 'Current window', fast: 'Fast mode',
        unsupported: 'Unavailable for this account or model', fastHint: 'May use plan allowance faster', approx: 'about ', refresh: 'Refresh',
        loading: 'Loading…', invalidLink: 'Invalid authorization address.', failed: 'The operation did not complete.', model: 'Model',
        missing: 'Use the Codex default window', synced: 'Models synced', added: 'Added', signedOut: 'Sign in again to use this account.', accountSelect: 'Select account',
        rollback: 'Discard', apply: 'Apply', over: 'This override exceeds the account catalog window. Server limits still apply.',
        imageToggle: 'Enable image generation in chat', imageSource: 'Bundled Codex · Uses the selected image account’s subscription allowance',
        pluginImageToggle: 'Allow cross-chat image generation', pluginImageHelp: 'Other plugins can ask a chat or subagent to use its image tool. Images requested automatically also use the selected account’s allowance.',
        imageAccount: 'Image account', imageFollow: 'Follow the current chat account', imageUnavailable: 'Unavailable', imageRemoved: 'Removed account',
        weekRemaining: 'Week remaining', fiveHourRemaining: '5h remaining', quotaPending: 'Awaiting update', sampledAt: 'Sampled at',
      },
    }
    const css = `
      .dca-page,.dca-usage,.dca-fast{
        --dca-ink:var(--dsw-alias-label-primary,CanvasText);--dca-paper:var(--dsw-alias-bg-base,Canvas);
        --dca-muted:var(--dsw-alias-label-secondary,color-mix(in srgb,var(--dca-ink) 66%,var(--dca-paper)));
        --dca-line:var(--dsw-alias-border-l3,color-mix(in srgb,var(--dca-ink) 17%,transparent));
        --dca-wash:color-mix(in srgb,var(--dca-ink) 4%,var(--dca-paper));
        --dca-accent:light-dark(#21685b,#79c5b3);--dca-second:light-dark(#92652c,#dfb777);
        color:var(--dca-ink);font-family:inherit;line-height:1.45
      }
      .dca-page{container-type:inline-size;box-sizing:border-box;display:grid;grid-template-columns:minmax(0,1fr);gap:14px;max-width:780px;width:100%;min-width:0;padding:4px 1px 22px;font-size:14px;overflow-wrap:anywhere}
      .dca-page [hidden]{display:none!important}
      .dca-page :is(section,div,label,details,form,select,input,span){min-width:0}
      .dca-page svg{flex:none}
      .dca-panel{display:grid;gap:12px;grid-template-columns:minmax(0,1fr)}
      .dca-page *,.dca-usage *{box-sizing:border-box}
      .dca-page :is(h2,h3,p),.dca-usage p{margin:0}
      .dca-page h2{font:inherit;font-size:clamp(21px,3.5vw,26px);font-weight:650;letter-spacing:-.035em}
      .dca-page h3{font:inherit;font-size:15px;font-weight:650}
      .dca-head,.dca-row,.dca-actions,.dca-select-account,.dca-status,.dca-model-label{display:flex;align-items:center}
      .dca-head{gap:11px;padding:2px 0 3px}
      .dca-mark{display:grid;place-items:center;width:38px;height:38px;flex:none;border-radius:11px;color:var(--dca-accent);background:color-mix(in srgb,var(--dca-accent) 12%,transparent)}
      .dca-box{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;min-width:0;border:1px solid var(--dca-line);border-radius:14px;padding:16px 18px;background:var(--dca-paper)}
      .dca-page .dca-account{gap:10px;padding-bottom:10px}
      .dca-page .dca-status{text-transform:capitalize;border-radius:20px;color:var(--dca-muted);font-size:12px;font-weight:500;background:var(--dca-wash);padding:3px 9px}
      .dca-page .dca-status:has([data-on=true]){background:color-mix(in srgb,var(--dca-accent) 11%,transparent);color:var(--dca-accent)}
      .dca-page .dca-meter{background:color-mix(in srgb,var(--meter) 6%,var(--dca-paper));border:0;padding:10px 14px;gap:6px}
      .dca-page .dca-meter-track{background:color-mix(in srgb,var(--meter) 16%,transparent);height:5px}
      .dca-page .dca-meter[data-low=true]{--meter:light-dark(#ae4215,#ff9771)}
      .dca-page .dca-meter[data-state=known] strong{font-size:21px;letter-spacing:-.03em;line-height:1.2;color:var(--meter)}
      .dca-page .dca-meter-line{font-size:13px;flex-wrap:wrap}
      .dca-page .dca-meter .dca-muted{font-variant-numeric:tabular-nums}
      .dca-page .dca-manage{position:relative;min-height:30px}
      .dca-page .dca-manage>button{position:absolute;inset-inline-end:0;top:0}
      .dca-page .dca-account-detail>summary{line-height:31px;width:fit-content;max-width:56%}
      .dca-page .dca-account-detail>.dca-actions{margin:10px 0 6px}
      .dca-page button.dca-quiet{background:transparent;border-color:transparent;color:var(--dca-accent);font-weight:550}
      .dca-page button{display:inline-flex;align-items:center;justify-content:center;gap:6px}
      .dca-page .dca-nav{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:3px;padding:4px;border-radius:11px;background:var(--dca-wash)}
      .dca-page .dca-nav button{background:transparent;min-width:0;padding:6px 3px;border:1px solid transparent;color:var(--dca-muted);font-weight:550}
      .dca-page .dca-nav button[aria-pressed=true]{background:var(--dca-paper);border-color:var(--dca-line);box-shadow:0 1px 3px #0000000d;color:var(--dca-accent);font-weight:650}
      .dca-page .dca-nav button[aria-pressed=false]:hover{color:var(--dca-ink)}
      .dca-page .dca-filter{display:flex;align-items:center;gap:10px 14px;flex-wrap:wrap}
      .dca-page .dca-filter label{color:var(--dca-muted);font-size:13px;cursor:pointer}
      .dca-page .dca-filter input[type=checkbox]{margin:0;accent-color:var(--dca-accent)}
      .dca-page .dca-search{display:flex;align-items:center;gap:7px;border:1px solid var(--dca-line);border-radius:8px;color:var(--dca-muted);flex:1 1 156px;padding:0 8px}
      .dca-page .dca-search input[type=text]{flex:1;width:100%;background:none;border:0;padding-inline:0;outline:none;color:var(--dca-ink)}
      .dca-page .dca-search:focus-within{outline:2px solid var(--dca-accent);outline-offset:1px}
      .dca-page .dca-search button{padding:4px;min-height:0;border:0;background:transparent}
      .dca-page .dca-search input::placeholder{color:var(--dca-muted)}
      .dca-page .dca-search input{text-overflow:ellipsis}
      .dca-row,.dca-actions,.dca-select-account{flex-wrap:wrap;gap:8px}
      .dca-row{justify-content:space-between}.dca-stack{display:grid;gap:5px;min-width:0;overflow-wrap:anywhere}
      .dca-status{gap:7px;font-size:13px;font-weight:550}.dca-dot{width:7px;height:7px;flex:none;border-radius:50%;background:var(--dca-muted)}.dca-dot[data-on=true]{background:var(--dca-accent)}
      .dca-muted{color:var(--dca-muted);font-size:12px;line-height:1.5}.dca-error{color:var(--dsw-alias-state-warn-label,light-dark(#964917,#edac76));font-size:13px;overflow-wrap:anywhere}
      .dca-page :is(button,select,input,a),.dca-usage :is(button,a){font:inherit;color:inherit}
      .dca-page :is(button,select,input:where(:not([type=checkbox]))),.dca-usage button{max-width:100%;min-height:31px;border:1px solid var(--dca-line);background:var(--dca-wash);border-radius:7px;padding:4px 9px;font-size:13px}
      .dca-page :is(button,select),.dca-usage button,.dca-fast,.dca-page summary,.dca-usage summary{cursor:pointer}
      .dca-page button:not(:disabled):hover,.dca-usage button:not(:disabled):hover,.dca-fast:not(:disabled):hover{background:color-mix(in srgb,var(--dca-accent) 13%,var(--dca-paper))}
      .dca-page button.dca-primary,.dca-page button.dca-primary:not(:disabled):hover{background:var(--dca-ink);color:var(--dca-paper);border-color:transparent;font-weight:600}
      .dca-page :disabled,.dca-usage :disabled,.dca-fast:disabled{opacity:.52;cursor:default}
      :is(.dca-page,.dca-usage,.dca-fast) :focus-visible,.dca-fast:focus-visible{outline:2px solid var(--dca-accent);outline-offset:2px}
      .dca-page .dca-select-account{flex-wrap:nowrap}.dca-page .dca-select-account select{flex:1;width:0;text-overflow:ellipsis;font-weight:600;min-height:34px}
      .dca-page .dca-image-account{flex-wrap:wrap}.dca-page .dca-image-account select{max-width:min(36ch,100%);text-overflow:ellipsis}
      .dca-page .dca-eye,.dca-usage .dca-eye{display:inline-grid;place-items:center;min-width:30px;min-height:30px;padding:4px}
      .dca-page input[type=number]{width:10em}.dca-page a,.dca-usage a{text-decoration:underline;text-underline-offset:2px}
      .dca-page .dca-models{gap:10px}
      .dca-page .dca-model-label{cursor:pointer}
      .dca-page .dca-models>.dca-row .dca-stack{gap:1px}
      .dca-page .dca-model .dca-actions select{max-width:min(100%,240px);text-overflow:ellipsis}
      .dca-page .dca-panel .dca-stack+label,.dca-page .dca-box>.dca-muted+.dca-stack{border-top:1px solid var(--dca-line);padding-top:12px}
      .dca-model{display:grid;gap:4px;border-top:1px solid var(--dca-line);padding:13px 0}.dca-model:last-child{padding-bottom:0}
      .dca-page label{display:inline-flex;align-items:center;gap:7px;max-width:100%}.dca-model-label{font-weight:560;word-break:break-word}
      .dca-page input[role=switch]{appearance:none;position:relative;width:30px;height:18px;flex:none;border:1px solid var(--dca-line);border-radius:100px;margin:0;background:color-mix(in srgb,var(--dca-ink) 19%,var(--dca-paper));cursor:pointer}
      .dca-page input[role=switch]::after{content:"";position:absolute;top:2px;left:2px;width:12px;height:12px;border-radius:50%;background:var(--dca-paper)}
      .dca-page input[role=switch]:checked{background:var(--dca-accent);border-color:var(--dca-accent)}
      .dca-page input[role=switch]:checked::after{transform:translateX(12px)}
      .dca-model-note{font-size:12px;color:var(--dca-muted);padding-inline-start:37px}
      .dca-model-note strong{font-weight:500;color:var(--dca-muted);font-variant-numeric:tabular-nums}
      .dca-report{width:100%;resize:vertical;color:var(--dca-ink);background:var(--dca-wash);border:1px solid var(--dca-line);border-radius:7px;padding:8px;font:12px/1.5 monospace}
      .dca-meters{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(140px,100%),1fr));gap:10px}
      .dca-meter{display:grid;gap:4px;min-width:0;padding:9px 11px;border:1px solid var(--dca-line);border-radius:9px;background:var(--dca-paper);--meter:var(--dca-accent)}
      .dca-meter[data-period=five-hour]{--meter:var(--dca-second)}
      .dca-meter-line{display:flex;justify-content:space-between;align-items:baseline;gap:6px;font-size:12px}
      .dca-meter-line strong{font-size:16px;font-weight:650;font-variant-numeric:tabular-nums}
      .dca-meter[data-state=stale] .dca-meter-line{flex-wrap:wrap}.dca-meter[data-state=stale] strong{font-size:12px;font-weight:500;color:var(--dca-muted)}
      .dca-meter-track{height:4px;border-radius:4px;background:var(--dca-wash);overflow:hidden}
      .dca-meter-track>span{display:block;height:100%;border-radius:inherit;background:var(--meter)}
      .dca-account-detail>summary{font-size:13px;color:var(--dca-muted)}.dca-account-detail[open]>summary{color:var(--dca-ink)}
      .dca-account-detail>.dca-detail{padding-top:10px}
      .dca-usage{position:relative;min-width:0;max-width:100%;font-size:12px}
      .dca-usage details{overflow-wrap:anywhere}.dca-usage summary{display:inline-flex;align-items:center;list-style:none;border-radius:8px}
      .dca-usage summary::-webkit-details-marker{display:none}
      .dca-detail{display:grid;gap:10px;overflow-wrap:anywhere}.dca-usage .dca-detail{padding:10px 0;max-height:58vh;overflow:auto}
      .dca-compact .dca-detail{position:fixed;inset-inline-start:48px;bottom:24px;width:min(300px,calc(100vw - 64px));max-height:70vh;overflow:auto;z-index:50;padding:14px;border:1px solid var(--dca-line);border-radius:12px;background:var(--dca-paper);box-shadow:0 7px 24px #0002}
      .dca-rings{flex:none;display:block;width:38px;height:38px}
      .dca-ring-track{stroke:var(--dca-line)}.dca-ring-weekly{stroke:var(--dca-accent)}.dca-ring-five-hour{stroke:var(--dca-second)}
      .dca-ring-unknown{stroke:var(--dca-muted);opacity:.6}
      .dca-usage{--dca-warning:var(--dsw-alias-state-warn-label,light-dark(#985019,#f0aa65))}
      .dca-rings [data-low=true] circle:not(.dca-ring-track){stroke:var(--dca-warning)}
      .dca-reminder-mark{fill:var(--dca-warning);stroke:var(--dca-paper);stroke-width:1.4}
      .dca-reminder-mark path{fill:none;stroke:var(--dca-paper);stroke-linecap:round}
      .dca-account-reminder{font-size:13px;cursor:pointer}.dca-account-reminder input{accent-color:var(--dca-accent)}
      .dca-quota-rows{display:grid;grid-template-columns:minmax(0,auto) minmax(0,1fr);gap:6px 12px;margin:0;font-size:12px}
      .dca-quota-rows dt{color:var(--dca-muted)}.dca-quota-rows dd{margin:0;text-align:end;font-variant-numeric:tabular-nums}
      .dca-fast{width:100%;display:flex;align-items:center;justify-content:space-between;gap:8px;text-align:start;background:transparent;border:0;border-radius:6px;padding:7px}
      .dca-fast svg{flex:none}.dca-fast[aria-checked=true] svg{color:var(--dca-accent)}
      [data-ds-dark-theme] :is(.dca-page,.dca-usage,.dca-fast){--dca-accent:#79c5b3;--dca-second:#dfb777}
      .dca-theme-quota-seat{min-width:0;flex:none;padding-inline:10px}
      .dca-theme-quota-seat:empty{display:none}
      .dca-theme-quota-seat .dca-usage summary{min-height:40px}
      .dca-theme-quota-seat .dca-usage:not(.dca-compact) .dca-detail{position:absolute;bottom:calc(100% + 4px);inset-inline:0;z-index:5;padding:12px;border:1px solid var(--dca-line);border-radius:12px;background:var(--dca-paper);box-shadow:0 6px 20px #0002}
      [data-dsh-claude-part~="sidebar-collapsed"] .dca-theme-quota-seat{display:grid;justify-content:center;padding-inline:0}
      .dsh-claude-effort-popover .dca-fast{border-top:1px solid var(--dca-line);border-radius:0;padding:8px 12px;font-size:13px}
      @container (max-width:465px){
        .dca-page .dca-box{padding:12px}.dca-page .dca-account{padding-bottom:8px}
        .dca-page .dca-nav button{flex-direction:column;gap:3px;font-size:12px}
        .dca-page .dca-model .dca-row{align-items:flex-start;flex-direction:column}
        .dca-page .dca-model .dca-actions{width:100%;max-width:100%;gap:5px}
        .dca-page .dca-model .dca-actions select{max-width:100%;flex:1}
        .dca-page .dca-model-note{padding-inline-start:0}
        .dca-page .dca-actions{gap:5px}.dca-page .dca-meter{padding:10px}
        .dca-page .dca-meters{grid-template-columns:repeat(2,minmax(0,1fr))}
        .dca-page .dca-meter:only-child{grid-column:1/-1}
        .dca-page .dca-meter-line{flex-direction:column;gap:3px}
        .dca-page .dca-image-account{width:100%}.dca-page .dca-image-account select{width:100%}
      }
      @container (max-width:330px){
        .dca-page .dca-meters{grid-template-columns:1fr;gap:7px}
        .dca-page .dca-meter-line{flex-direction:row}.dca-page .dca-filter{gap:8px}
        .dca-page .dca-nav button{line-height:1.3}
      }
      @media (forced-colors:active){.dca-page input[role=switch]{appearance:auto}.dca-page input[role=switch]::after{display:none}.dca-meter-track>span{background:Highlight}}
    `
    const style = () => h('style', null, css)
    const number = value => Number.isSafeInteger(value) && value > 0 ? value.toLocaleString() : null
    function time(value) {
      if (!value) return ''
      const date = new Date(value)
      return Number.isNaN(date.getTime()) ? '' : date.toLocaleString()
    }
    function link(raw, purpose) {
      try {
        const url = new URL(raw)
        if (url.username || url.password) return null
        if (purpose === 'login') {
          if (url.origin === 'https://auth.openai.com' && url.pathname === '/oauth/authorize' && !url.hash) return url.href
        } else if (url.origin === 'https://chatgpt.com') return url.href
      } catch { /* 地址由服务端提供，拒绝解析失败的地址。 */ }
      return null
    }
    function external(url, title) {
      return h('a', { href: url, target: '_blank', rel: 'noreferrer noopener' }, title)
    }
    function openAuthorization(url) {
      try {
        if (window.top === window && window.location?.protocol === 'dsh-app:' && window.location.hostname === 'app') {
          window.location.assign(url)
        } else {
          window.open(url, '_blank', 'noopener,noreferrer')
        }
      } catch { /* 页面保留同一地址，可手动打开。 */ }
    }
    const button = (label, onClick, disabled = false) => h('button', { type: 'button', onClick, disabled }, label)
    const note = text => h('span', { className: 'dca-muted' }, text)
    const notice = text => text && h('p', { role: 'alert', className: 'dca-error' }, text)

    function accountPlan(account) {
      return [account.quota?.plan, account.plan].find(plan => plan && !/^unknown$/i.test(plan))
    }
    // 历史图片和热更新前的快照可能仍带有旧版掩码，只保留当时可见的前缀。
    function privateLabel(value) {
      if (typeof value !== 'string') return ''
      const masked = value.replace(/([^\s<>()\[\],;，；·:：@＠/]+)[@＠][^\s<>()\[\],;，；·:：@＠/]+/gu,
        (_email, local) => Array.from(local.split('***')[0]).slice(0, 2).join('') + '***')
      return /[@＠]/u.test(masked) ? '***' : masked
    }
    function displayAccountName(account, fallback, revealed = false) {
      if (revealed) return account.label || account.email || fallback
      return privateLabel(account.maskedLabel || (account.label && !/[@＠]/u.test(account.label) ? account.label : fallback))
    }

    const icons = {
      models: 'M12 3 2 8l10 5 10-5z M3 12l9 4.5 9-4.5 M3 16l9 4.5 9-4.5',
      images: 'M6 3h12q3 0 3 3v12q0 3-3 3H6q-3 0-3-3V6q0-3 3-3z M3 17l6-6 4 4 3-3 5 5 M16 7a1.3 1.3 0 1 0 .01 0',
      preferences: 'M4 7h4m6 0h6M4 17h9m6 0h1M8 7a3 3 0 1 0 6 0 3 3 0 1 0-6 0M13 17a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
      sync: 'M20 10a8 8 0 0 0-14-3L4 9m0-5v5h5m-5 5a8 8 0 0 0 14 3l2-2m0 5v-5h-5',
      search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
      clear: 'M6 6l12 12M18 6 6 18',
    }
    function icon(name) {
      return h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false },
        h('path', { d: icons[name] }))
    }
    function ImageSettings({ data, busy, update, t }) {
      const fixed = data?.imageAccount || ''
      const helpId = React.useId()
      const quotaTimes = React.useMemo(() => ({
        windows: (data?.accounts || []).filter(a => a.connected).flatMap(a => a.quota?.windows || []),
      }), [data?.accounts])
      const now = useQuotaTime(quotaTimes)
      const choices = (data?.accounts || []).map((account, index) => ({
        id: account.id, connected: account.connected, index: index + 1,
        label: displayAccountName(account, t('sidebarAccount') + ' ' + (index + 1)),
        usage: account.connected ? imageQuotaLabel(account, now, t) : t('imageUnavailable'),
      })).filter(account => account.connected || account.id === fixed)
      return h('section', { className: 'dca-box' },
        h('div', { className: 'dca-row' },
          h('label', null, h('input', { type: 'checkbox', role: 'switch', checked: data?.imageEnabled === true, disabled: busy,
            onChange: e => void update('setImageEnabled', { enabled: e.target.checked }) }), t('imageToggle')),
          h('label', { className: 'dca-image-account' }, t('imageAccount'), h('select', { value: fixed, disabled: busy, 'aria-label': t('imageAccount'),
            onChange: e => { const id = e.target.value; void update('setImageAccount', id ? { id } : {}) } },
            h('option', { value: '' }, t('imageFollow')),
            choices.map(account => {
              const duplicate = choices.some(other => other.id !== account.id && other.label === account.label)
              const label = account.label + (duplicate ? ' · ' + t('sidebarAccount') + ' ' + account.index : '')
              return h('option', { key: account.id, value: account.id, disabled: !account.connected }, label + ' · ' + account.usage)
            }),
            fixed && !choices.some(account => account.id === fixed) &&
              h('option', { value: fixed, disabled: true }, t('imageRemoved') + ' · ' + t('imageUnavailable'))))),
        note(t('imageSource')),
        h('div', { className: 'dca-stack' },
          h('label', null, h('input', { type: 'checkbox', role: 'switch', 'aria-describedby': helpId,
            checked: data?.allowPluginImageRequests === true, disabled: busy || data?.imageEnabled !== true,
            onChange: e => void update('setAllowPluginImageRequests', { enabled: e.target.checked }) }), t('pluginImageToggle')),
          h('span', { id: helpId, className: 'dca-muted' }, t('pluginImageHelp'))))
    }
    function useMailbox(account) {
      const key = account && JSON.stringify([account.id, account.quotaGeneration, account.email])
      const [shown, setShown] = useState(null)
      React.useLayoutEffect(() => { setShown(null) }, [key])
      const revealed = Boolean(key && shown === key)
      return { revealed, toggle: () => setShown(revealed ? null : key), hide: () => setShown(null) }
    }
    function EmailToggle({ account, mailbox, t }) {
      if (!account || !(account.email || /[@＠]/u.test(account.label || ''))) return null
      const text = t(mailbox.revealed ? 'hideEmail' : 'showEmail')
      return h('button', { type: 'button', className: 'dca-eye', 'aria-label': text, title: text,
        'aria-pressed': mailbox.revealed, onClick: mailbox.toggle },
        h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
          strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false },
          h('path', { d: 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z' }),
          h('circle', { cx: 12, cy: 12, r: 3 }),
          mailbox.revealed && h('path', { d: 'm3 3 18 18' })))
    }
    function isPro(account) {
      return /^(?:chatgpt[ _-]+)?pro(?:[ _-]?(?:lite|max|5x|20x))?$/i.test(accountPlan(account)?.trim() || '')
    }
    function quotaExpired(item, quota, now) {
      return Boolean(item && (item.staleReason || (item.stale ?? quota.stale) || [item.expiresAt, item.resetAt].some(value => Date.parse(value) <= now)))
    }
    function useQuotaTime(quota) {
      const [tick, setTick] = useState(0)
      const now = Date.now()
      useEffect(() => {
        if (!quota) return
        const deadlines = [...(quota.windows || []), quota.credits].filter(Boolean)
          .flatMap(item => [Date.parse(item.expiresAt), Date.parse(item.resetAt)]).filter(value => value > now)
        if (!deadlines.length) return
        const timer = setTimeout(() => setTick(n => n + 1), Math.min(Math.max(1, Math.min(...deadlines) - Date.now()), 2147483647))
        return () => clearTimeout(timer)
      }, [quota, tick])
      return now
    }
    const hasPercent = w => Number.isFinite(w?.usedPercent) && w.usedPercent >= 0 && w.usedPercent <= 100
    const percentLeft = w => (100 - w.usedPercent).toLocaleString(undefined, { maximumFractionDigits: 1 }) + '%'
    function usagePeriods(account, now, t) {
      const quota = account.quota || {}
      const windows = quota.windows || []
      const periods = [{ name: 'weekly', label: t('weekly'), window: windows.find(w => w.minutes === 10080) }]
      if (!isPro(account)) periods.push({ name: 'five-hour', label: t('fiveHour'), window: windows.find(w => w.minutes === 300) })
      for (const w of windows) {
        if (w.minutes === 10080 || w.minutes === 300) continue
        const n = w.minutes
        const label = n > 0 && n % 1440 === 0 ? n / 1440 + t('days') : n > 0 && n % 60 === 0 ? n / 60 + t('hours') : n > 0 ? n + t('minutes') : t('period')
        periods.push({ name: 'other', label, window: w })
      }
      for (const period of periods) {
        const w = period.window
        period.state = !hasPercent(w) ? 'unknown' : quotaExpired(w, quota, now) ? 'stale' : 'known'
        period.low = account.connected && account.quotaReminder !== false && period.name !== 'other' &&
          period.state === 'known' && w.usedPercent >= 90
      }
      return periods
    }
    function needsCodexDetails(account, periods) {
      return account.connected && (!accountPlan(account) ||
        periods.some(period => period.name !== 'other' && period.state !== 'known'))
    }
    function imageQuotaLabel(account, now, t) {
      const periods = usagePeriods(account, now, t).filter(p => p.name !== 'other')
      const fresh = periods.filter(p => p.state === 'known')
      if (!fresh.length) return t(periods.some(p => p.state === 'stale') ? 'quotaPending' : 'unknown')
      return fresh.map(p => t(p.name === 'weekly' ? 'weekRemaining' : 'fiveHourRemaining') + ' ' + percentLeft(p.window)).join(' · ')
    }
    // OpenAI 开发者素材包中的 ChatGPT 20px 用量图标。保留原路径并继承宿主文字颜色。
    const chatgptUsagePath =
      'M11.2465 18.2582C10.6959 18.2582 10.1728 18.1536 9.67725 17.9444C9.18171 17.7352 8.74123 17.4433 8.35581 17.0689C7.93735 17.2121 7.50238 17.2837 7.05088 17.2837C6.31308 17.2837 5.63034 17.102 5.00265 16.7386C4.37497 16.3752 3.86842 15.8796 3.483 15.252C3.10859 14.6243 2.92138 13.925 2.92138 13.1542C2.92138 12.8348 2.96543 12.4879 3.05353 12.1135C2.61305 11.7061 2.27168 11.2381 2.02941 10.7095C1.78715 10.1699 1.66602 9.60831 1.66602 9.02467C1.66602 8.43003 1.79265 7.8574 2.04593 7.3068C2.29921 6.7562 2.65159 6.28269 3.10308 5.88625C3.56559 5.47881 4.09967 5.198 4.70533 5.04383C4.82646 4.41615 5.07974 3.85454 5.46516 3.359C5.86159 2.85245 6.34612 2.45601 6.91874 2.1697C7.49136 1.88339 8.10253 1.74023 8.75224 1.74023C9.30284 1.74023 9.82591 1.84485 10.3215 2.05408C10.817 2.2633 11.2575 2.55512 11.6429 2.92953C12.0613 2.78637 12.4963 2.7148 12.9478 2.7148C13.6856 2.7148 14.3684 2.89649 14.996 3.25989C15.6237 3.62329 16.1248 4.11883 16.4992 4.74651C16.8846 5.37419 17.0773 6.07346 17.0773 6.8443C17.0773 7.16365 17.0333 7.51052 16.9452 7.88493C17.3856 8.29238 17.727 8.76589 17.9693 9.30548C18.2115 9.83406 18.3327 10.3902 18.3327 10.9738C18.3327 11.5684 18.206 12.1411 17.9528 12.6917C17.6995 13.2423 17.3416 13.7213 16.8791 14.1287C16.4276 14.5252 15.899 14.8005 15.2934 14.9546C15.1722 15.5823 14.9135 16.1439 14.517 16.6395C14.1316 17.146 13.6526 17.5425 13.08 17.8288C12.5073 18.1151 11.8962 18.2582 11.2465 18.2582Z' +
      'M7.19955 16.0118C7.71711 16.0118 8.17411 15.8962 8.57054 15.6649L11.5603 13.947C11.6814 13.87 11.742 13.7653 11.742 13.6332V12.4769L8.05848 14.5912C7.71711 14.7895 7.37574 14.7895 7.03437 14.5912L4.19327 12.956C4.19327 12.967 4.19327 12.9835 4.19327 13.0055C4.19327 13.0275 4.19327 13.0551 4.19327 13.0881C4.19327 13.6277 4.31991 14.1232 4.57318 14.5747C4.83747 15.0152 5.20087 15.3621 5.66337 15.6154C6.12588 15.8796 6.63793 16.0118 7.19955 16.0118Z' +
      'M7.34821 13.3194C7.41428 13.3634 7.47485 13.3854 7.52991 13.3854C7.58497 13.3744 7.64553 13.3524 7.71161 13.3194L8.7192 12.7577L5.05221 10.6104C4.71083 10.4232 4.54015 10.1259 4.54015 9.71843V6.46438C4.05562 6.71766 3.6702 7.07555 3.38389 7.53805C3.10859 7.98955 2.97094 8.49059 2.97094 9.04119C2.97094 9.55876 3.09758 10.0543 3.35085 10.5278C3.61514 10.9903 3.95651 11.3427 4.37497 11.585L7.34821 13.3194Z' +
      'M11.2299 16.9698C11.7916 16.9698 12.2981 16.8432 12.7496 16.5899C13.2011 16.3366 13.5535 15.9898 13.8067 15.5493C14.071 15.1088 14.2032 14.6188 14.2032 14.0792V10.6434C14.2032 10.5003 14.1426 10.3957 14.0215 10.3296L13.0139 9.71843V13.9801C13.0139 14.3875 12.8432 14.6848 12.5018 14.872L9.67725 16.5073C10.1618 16.8157 10.6793 16.9698 11.2299 16.9698Z' +
      'M11.742 11.0399V8.9586L10.0076 7.96752L8.2567 8.9586V11.0399L10.0076 12.031L11.742 11.0399Z' +
      'M6.98481 6.0184C6.98481 5.61095 7.1555 5.31363 7.49687 5.12643L10.3215 3.49114C9.83692 3.18281 9.31936 3.02864 8.76876 3.02864C8.21816 3.02864 7.71711 3.15528 7.26562 3.40855C6.81413 3.66183 6.45624 4.00871 6.19195 4.44919C5.93867 4.88967 5.81203 5.3797 5.81203 5.91929V9.33852C5.81203 9.47066 5.8726 9.58078 5.99373 9.66888L6.98481 10.28V6.0184Z' +
      'M15.4751 13.5341C15.9486 13.2918 16.323 12.9394 16.5983 12.4769C16.8846 12.0144 17.0278 11.5079 17.0278 10.9573C17.0278 10.4397 16.8956 9.94968 16.6313 9.48718C16.3781 9.01366 16.0422 8.65577 15.6237 8.41351L12.6505 6.69564C12.5844 6.65159 12.5238 6.63507 12.4688 6.64608C12.4137 6.64608 12.3532 6.6626 12.2871 6.69564L11.2795 7.24073L14.963 9.40459C15.1392 9.5037 15.2658 9.62483 15.3429 9.76798C15.431 9.90013 15.4751 10.0708 15.4751 10.28V13.5341Z' +
      'M11.9402 5.3742C12.2816 5.16497 12.623 5.16497 12.9643 5.3742L15.8054 7.04251C15.8054 7.00948 15.8054 6.97644 15.8054 6.94341C15.8054 6.43685 15.6788 5.95783 15.4255 5.50634C15.1832 5.04384 14.8309 4.67493 14.3684 4.39963C13.9169 4.12433 13.3938 3.98668 12.7991 3.98668C12.2816 3.98668 11.8246 4.10231 11.4282 4.33356L8.4384 6.05143C8.31727 6.12852 8.2567 6.23313 8.2567 6.36527V7.52154L11.9402 5.3742Z'
    function QuotaRings({ periods }) {
      const rings = periods.filter(period => period.name !== 'other')
      return h('svg', { className: 'dca-rings', viewBox: '0 0 40 40', 'aria-hidden': true, focusable: false },
        ...rings.map(({ name, state, low, window: w }) => {
          const circle = { cx: 20, cy: 20, r: name === 'weekly' ? 14 : 18, fill: 'none', strokeWidth: 2.2, pathLength: 100 }
          const readable = state === 'known'
          return h('g', { key: name, 'data-window': name, 'data-state': state, 'data-low': low || undefined, transform: 'rotate(-90 20 20)' },
            h('circle', { ...circle, className: readable ? 'dca-ring-track' : 'dca-ring-unknown',
              strokeDasharray: readable ? undefined : '4 5' }),
            readable && w.usedPercent < 100 && h('circle', { ...circle, className: 'dca-ring-' + name,
              strokeDasharray: (100 - w.usedPercent) + ' ' + w.usedPercent }))
        }),
        h('path', { d: chatgptUsagePath, transform: 'translate(10 10)', fill: 'currentColor' }),
        rings.some(p => p.low) && h('g', { className: 'dca-reminder-mark' },
          h('circle', { cx: 33.5, cy: 6.5, r: 5.5 }), h('path', { d: 'M33.5 3.7v3.1m0 2.1v.1' })))
    }
    function QuotaMeters({ periods, t }) {
      return h('div', { className: 'dca-meters' }, periods.filter(p => p.name !== 'other').map(p => {
        const known = p.state === 'known'
        const stale = p.state === 'stale'
        const reset = time(p.window?.resetAt)
        const stamp = stale && time(p.window?.updatedAt)
        const reading = stale ? t('lastReading') + ' ' + percentLeft(p.window) + ' · ' + t('quotaPending')
          : known ? percentLeft(p.window) : t('unknown')
        return h('div', { key: p.name, className: 'dca-meter', 'data-low': p.low, 'data-period': p.name, 'data-state': p.state },
          h('div', { className: 'dca-meter-line' }, h('span', null, p.label + ' · ' + t('left')),
            h('strong', null, reading)),
          known && h('div', { className: 'dca-meter-track', 'aria-hidden': true },
            h('span', { style: { width: (100 - p.window.usedPercent) + '%' } })),
          known && reset && h('span', { className: 'dca-muted' }, t('resets') + ' ' + reset),
          stamp && h('span', { className: 'dca-muted' }, t('sampledAt') + ' ' + stamp))
      }))
    }
    function QuotaDetails({ account, source, t, periods, now, check, onRefresh, measured, heading, error, sidebar, mailbox }) {
      const quota = account.quota || {}
      const credits = quota.credits
      const checking = check?.status === 'checking'
      const outcome = check?.status || quota.refreshOutcome
      const outcomeKey = { checking: 'refreshing', updated: 'refreshed', not_reported: 'noQuotaReturned', error: 'refreshError' }[outcome]
      const needsDetails = needsCodexDetails(account, periods)
      const allowsCodex = source === 'auto' || source === 'local_codex'
      const localStatus = quota.localCodexStatus
      const usingLocal = quota.planSource === 'local_codex' || credits?.source === 'local_codex' ||
        periods.some(period => period.window?.source === 'local_codex')
      const localHint = {
        not_installed: 'codexMissing', not_logged_in: 'codexSignIn', mismatch: 'codexMismatch',
        unverified: 'codexUnverified', error: 'codexError', not_reported: 'codexEmpty', ok: usingLocal ? 'codexPartial' : 'codexEmpty',
      }[localStatus] || 'codexSetup'
      const allowsManaged = source === 'auto' || source === 'codex_managed'
      const managedHint = { mismatch: 'quotaWrong', unverified: 'quotaIdentity', error: 'quotaIssue',
        not_installed: 'quotaMissing', not_logged_in: 'quotaSettings' }[quota.managedCodexStatus]
      const showInstall = allowsCodex && needsDetails && (!localStatus || localStatus === 'not_installed')
      const rows = []
      function row(key, label, value, detail) {
        rows.push(h(React.Fragment, { key }, h('dt', null, label), h('dd', null, value, detail && h('div', { className: 'dca-muted' }, detail))))
      }
      function reading(key, label, value, item, missing, extra) {
        const stamp = time(item?.updatedAt)
        const expired = quotaExpired(item, quota, now)
        if (!value) return row(key, label, t(missing), extra)
        if (source === 'auto' && item?.source) extra = [t(item.source + 'Source'), extra].filter(Boolean).join(' · ')
        if (!expired) return row(key, label, value, extra)
        const staleReason = item.staleReason || quota.refreshOutcome
        const reason = staleReason === 'not_reported' ? missing : staleReason === 'error' ? 'unavailable' : 'stale'
        row(key, label, t(reason), [t('lastReading') + ' · ' + value, stamp, extra].filter(Boolean).join(' · '))
      }
      row('source', t('quotaSource'), t(source + 'Source'))
      row('plan', t('plan'), accountPlan(account) || t('noSourceData'), source === 'auto' && quota.planSource && t(quota.planSource + 'Source'))
      const email = mailbox.revealed ? account.email : privateLabel(account.maskedEmail)
      if (email && email !== heading) row('email', t('email'), email)
      for (const [i, period] of periods.entries()) {
        if (period.name !== 'other' && period.state === 'known') continue
        const w = period.window
        const amount = hasPercent(w) ? t('left') + ' ' + percentLeft(w) : null
        const reset = time(w?.resetAt)
        reading('window-' + i, period.label, amount, w, 'noWindow', reset && t('resets') + ' ' + reset)
      }
      let balance = null
      if (credits?.unlimited === true) balance = t('unlimitedCredits') + ' · ' + t('creditsUnit')
      else if (credits && credits.balance != null && String(credits.balance).trim() && credits.unit === 'credits') balance = credits.balance + ' ' + t('creditsUnit')
      reading('credits', t('credits'), balance, credits, 'noBalance')
      if (quota.updatedAt) row('updated', t('lastUpdated'), time(quota.updatedAt))
      if (quota.checkedAt) row('checked', t('lastChecked'), time(quota.checkedAt))
      const url = link(quota.url, 'usage') || 'https://chatgpt.com/settings/usage'
      return h('div', { className: 'dca-detail' },
        heading && h('div', { className: 'dca-actions' }, h('strong', null, heading), h(EmailToggle, { account, mailbox, t })),
        sidebar && h(QuotaMeters, { periods, t }),
        h('dl', { className: 'dca-quota-rows' }, rows),
        measured && note(measured),
        !checking && allowsManaged && needsDetails && managedHint && note(t(managedHint)),
        allowsCodex && needsDetails && !checking && h('p', { className: 'dca-muted' }, t(localHint),
          showInstall && ' ', showInstall && external('https://developers.openai.com/codex/cli/', t('codexGuide'))),
        h('div', { className: 'dca-actions' },
          sidebar && h('button', { type: 'button', disabled: !account.connected || checking, 'aria-busy': checking, onClick: onRefresh }, t(checking ? 'refreshing' : 'refresh')),
          external(url, t('manage'))),
        h('div', { role: 'status', 'aria-live': 'polite', className: outcome === 'error' ? 'dca-error' : 'dca-muted' },
          !check && localStatus === 'ok' && usingLocal ? !needsDetails && t('codexUpdated')
            : outcomeKey && t(outcomeKey),
          !sidebar && outcome === 'error' && check?.message && ' · ' + check.message),
        notice(sidebar && error ? t('refreshError') : error))
    }

    const contextPresets = new Map([[128000, '128K'], [256000, '256K'], [512000, '512K'], [1000000, '1M']])
    function ModelRow({ model, t, update, busy }) {
      const [editing, setEditing] = useState(false)
      const [draft, setDraft] = useState('')
      const [problem, setProblem] = useState('')
      const label = model.label || model.id
      const override = model.window != null
      const custom = override && !contextPresets.has(model.window)
      const choice = editing || custom ? 'custom' : override ? String(model.window) : 'auto'
      const effective = number(model.effectiveWindow)
      const finish = async value => {
        setProblem('')
        if (await update('model', { modelId: model.id, window: value })) setEditing(false)
      }
      const edit = () => { setProblem(''); setDraft(String(model.window ?? model.autoWindow ?? '')); setEditing(true) }
      const selectWindow = value => {
        if (value === 'custom') edit()
        else if (value === 'auto') void finish(null)
        else if (contextPresets.has(Number(value))) void finish(Number(value))
      }
      const submit = event => {
        event.preventDefault()
        const value = Number(draft)
        if (!/^\d+$/.test(draft) || !Number.isSafeInteger(value) || value < 1024) setProblem(t('mustEnter'))
        else void finish(value)
      }
      return h('div', { className: 'dca-model' },
        h('div', { className: 'dca-row' },
          h('label', { className: 'dca-model-label' }, h('input', { type: 'checkbox', role: 'switch', checked: Boolean(model.enabled),
            disabled: busy, title: t('enable'),
            onChange: e => void update('model', { modelId: model.id, enabled: e.target.checked }) }), label),
          h('div', { className: 'dca-actions' },
            h('select', { disabled: busy, value: choice, 'aria-label': label + ' · ' + t('context'),
              onChange: e => selectWindow(e.target.value) },
            h('option', { value: 'auto' }, t(model.autoWindow ? 'auto' : 'missing')),
            ...Array.from(contextPresets, ([value, name]) => h('option', { key: value, value: String(value) },
              name + ' · ' + number(value) + ' tokens')),
            h('option', { value: 'custom' }, t('custom'))),
            custom && !editing && button(number(model.window), edit, busy))),
        editing && h('form', { className: 'dca-actions', onSubmit: submit },
          h('label', null, t('context'), h('input', { type: 'number', autoFocus: true, min: 1024, step: 1,
            required: true, value: draft, disabled: busy, onChange: e => setDraft(e.target.value) }), 'token'),
          h('button', { type: 'submit', disabled: busy }, t('apply')), button(t('cancel'), () => { setProblem(''); setEditing(false) }, busy)),
        h('div', { className: 'dca-model-note' },
          (override || !effective || model.autoWindow !== model.effectiveWindow) &&
            t('limit') + ' ' + (number(model.autoWindow) ?? t('unknown')) + ' · ',
          h('strong', null, t('effective') + ' ' + (effective ?? t('unknown')))),
        override && model.autoWindow && model.window > model.autoWindow ? note(t('over')) : null, notice(problem))
    }

    function Account({ account: a, source, t, busy, update, begin, preparing, check, onRefresh, mailbox }) {
      const [action, setAction] = useState('')
      const [alias, setAlias] = useState('')
      const now = useQuotaTime(a.quota)
      const periods = usagePeriods(a, now, t)
      const done = async (op, args) => { if (await update(op, args)) setAction('') }
      const checking = check?.status === 'checking'
      return h(React.Fragment, null,
        a.connected && h(QuotaMeters, { periods, t }),
        a.connected && (check?.status === 'error' || check?.status === 'not_reported') &&
          h('p', { role: 'status', className: 'dca-error' }, t(check.status === 'error' ? 'refreshError' : 'noQuotaReturned')),
        h('div', { className: 'dca-manage' },
          a.connected
            ? h('button', { className: 'dca-quiet', type: 'button', disabled: busy || checking, 'aria-busy': checking, onClick: onRefresh },
              icon('sync'), t(checking ? 'refreshing' : 'refresh'))
            : button(t(preparing === a.id ? 'preparing' : 'login'), () => void begin(a.id), busy),
          h('details', { className: 'dca-account-detail' }, h('summary', null, t('accountDetails')),
            h(QuotaDetails, { account: a, source, t, periods, now, check, onRefresh, mailbox }),
            h('div', { className: 'dca-actions' },
              button(t('rename'), () => { setAlias(''); setAction('rename') }, busy),
              a.connected && button(t('signOut'), () => setAction('signOut'), busy),
              button(t('remove'), () => setAction('remove'), busy)),
            action === 'rename' && h('form', { className: 'dca-actions', onSubmit: e => { e.preventDefault(); void done('rename', { id: a.id, label: alias.trim() }) } },
              h('input', { value: alias, type: !mailbox.revealed && /[@＠]/u.test(alias) ? 'password' : 'text',
                placeholder: displayAccountName(a, '', mailbox.revealed), autoFocus: true, maxLength: 80, required: true,
                'aria-label': t('alias'), onChange: e => setAlias(e.target.value) }),
              h('button', { type: 'submit', disabled: !alias.trim() || busy }, t('save')), button(t('cancel'), () => setAction(''), busy)),
            (action === 'remove' || action === 'signOut') && h('div', { className: 'dca-actions' },
              h('span', null, t(action === 'remove' ? 'removeHelp' : 'logoutHelp')),
              button(t(action === 'remove' ? 'confirmRemove' : 'confirmLogout'), () => void done(action, { id: a.id }), busy),
              button(t('cancel'), () => setAction(''), busy)))))
    }

    function Models({ account: a, t, busy, syncing, update }) {
      const [query, setQuery] = useState('')
      const [onlyEnabled, setOnlyEnabled] = useState(false)
      const search = useRef(null)
      const models = a.models || []
      const term = query.trim().toLowerCase()
      const visible = models.filter(row => (!onlyEnabled || row.enabled) &&
        (!term || [row.label, row.id].some(value => value?.toLowerCase().includes(term))))
      function clear() { setQuery(''); search.current?.focus() }
      return h('section', { className: 'dca-box dca-models' },
        h('div', { className: 'dca-row' },
          h('div', { className: 'dca-stack' },
            h('h3', null, t('enabledCount'), ' ', models.filter(row => row.enabled).length + ' / ' + models.length),
            a.syncedAt && note(t('syncTime') + ' ' + time(a.syncedAt))),
          a.connected && h('button', { type: 'button', className: 'dca-primary', disabled: busy, 'aria-busy': syncing,
            onClick: () => void update('sync', { id: a.id }) }, icon('sync'), t(syncing ? 'syncing' : 'sync'))),
        !a.connected && note(t('signedOut')),
        !!models.length && h('div', { className: 'dca-filter' },
          h('div', { className: 'dca-search' }, icon('search'),
            h('input', { type: 'text', ref: search, value: query, 'aria-label': t('searchModels'), placeholder: t('searchModels'),
              onChange: e => setQuery(e.target.value), onKeyDown: e => {
                if (e.key === 'Escape' && query) { e.stopPropagation(); clear() }
              } }),
            query && h('button', { type: 'button', 'aria-label': t('clearSearch'), onClick: clear }, icon('clear'))),
          h('label', null, h('input', { type: 'checkbox', checked: onlyEnabled, onChange: e => setOnlyEnabled(e.target.checked) }), t('onlyEnabled'))),
        models.length ? note(t('preference')) : note(t('empty')),
        !!models.length && !visible.length && h('div', { className: 'dca-row', role: 'status' },
          note(t('noMatches')), button(t('clearFilters'), () => { setOnlyEnabled(false); clear() })),
        h('div', null, visible.map(model => h(ModelRow, { key: model.id, model, t, busy, update }))))
    }


    function createViews(ctx, t) {
      let current = { data: null, error: '', checks: {} }
      let revision = 0
      let active = true
      let loginUrl = ''
      let loginAttempt = 0
      let startingLogin = false
      let recoveryLogin = null
      const recoveryReads = new Map()
      let usageSession = null
      let sidebarAccount = null
      let updateTimer = null
      let loginTimer = null
      const lastAutoRead = new Map()
      let sourceEpoch = 0
      const listeners = new Set()
      function publish(value) {
        if (!active) return
        current = value
        for (const listener of listeners) listener()
      }
      const subscribe = listener => { listeners.add(listener); return () => listeners.delete(listener) }
      // 两个设置入口共用进行中的操作，换页不会重复发起同步或登录。
      let settingsAction = ''
      const getSettingsAction = () => settingsAction
      function setSettingsAction(op) {
        settingsAction = op
        if (active) for (const listener of listeners) listener()
      }
      const getCurrent = () => current
      const useData = () => useSyncExternalStore(subscribe, getCurrent, getCurrent)
      async function call(op, args = {}) {
        const result = await ctx.remote.chatgptAccounts.call(op, args)
        if (!result.ok) throw new Error(result.error?.message || t('failed'))
        return result.value
      }
      function pollLogin() {
        if (loginTimer !== null || !active) return
        loginTimer = setTimeout(() => { loginTimer = null; void refresh() }, 1700)
      }
      async function authorize(operation, args, stillHere, recovery) {
        if (startingLogin || current.data?.login?.pending) throw new Error(t('loginBusy'))
        const attempt = ++loginAttempt
        startingLogin = true
        recoveryLogin = null
        try {
          const result = await call(operation, args)
          if (!active || attempt !== loginAttempt) return
          const url = link(result.url, 'login')
          if (!url) {
            await call('cancelLogin')
            throw new Error(t('invalidLink'))
          }
          loginUrl = url
          if (recovery) recoveryLogin = { ...recovery, accountId: result.accountId }
          revision++
          publish({ ...current, data: { accounts: [], ...current.data,
            login: { pending: true, status: 'pending', accountId: result.accountId ?? args.id } } })
          pollLogin()
          if (stillHere()) openAuthorization(url)
        } finally {
          startingLogin = false
        }
      }
      async function cancelAuthorization(accountId) {
        loginAttempt++
        await call('cancelLogin', accountId ? {id:accountId} : {})
        loginUrl = ''
        recoveryLogin = null
      }
      async function refresh() {
        const id = ++revision
        try {
          const sessionId = usageSession
          const data = await call('snapshot', sessionId ? { sessionId } : {})
          if (id === revision) {
            if (!data.login?.pending) loginUrl = ''
            if (data.login?.pending) pollLogin()
            else { clearTimeout(loginTimer); loginTimer = null }
            const changed = current.data && current.data.quotaSource !== data.quotaSource
            if (changed) { sourceEpoch++; lastAutoRead.clear() }
            const checks = changed ? {} : Object.fromEntries(Object.entries(current.checks).filter(([accountId, check]) =>
              check && data.accounts.some(a => a.connected && a.id === accountId && a.quotaGeneration === check.generation)))
            publish({ ...current, data, sessionId, error: '', checks })
          }
        } catch (error) {
          if (id === revision) publish({ ...current, error: error.message || t('failed') })
          if (active && current.data?.login?.pending) pollLogin()
        }
      }
      async function refreshQuota(id) {
        if (!active || current.checks[id]?.status === 'checking') return
        const data = current.data
        const account = data?.accounts.find(a => a.id === id)
        if (!account?.connected) return
        const source = data.quotaSource || 'auto'
        const epoch = sourceEpoch
        const valid = () => active && epoch === sourceEpoch && current.data?.accounts.some(a =>
          a.id === id && a.connected && a.quotaGeneration === account.quotaGeneration)
        function setCheck(check) {
          publish({ ...current, checks: { ...current.checks, [id]: check && { ...check, generation: account.quotaGeneration } } })
        }
        setCheck({ status: 'checking' })
        try {
          await call('refreshQuota', { id, source })
          if (!valid()) return
          await refresh()
        } catch (e) {
          if (!valid()) return
          await refresh()
          if (!valid()) return
          setCheck({ status: 'error', message: e.message || t('failed') })
          return
        }
        if (valid()) setCheck(null)
      }
      function automaticRead(account, source) {
        if (!active || document.hidden || !account?.connected) return
        const key = JSON.stringify([account.id, account.quotaGeneration, source])
        const now = Date.now()
        if (now - (lastAutoRead.get(key) ?? -Infinity) < 1500) return
        // 设置和侧栏可以同时挂载，也会收到同一回合的状态通知。
        lastAutoRead.set(key, now)
        for (const [oldKey, started] of lastAutoRead) if (now - started > 60000) lastAutoRead.delete(oldKey)
        void refreshQuota(account.id)
      }
      function useAutoQuota(account, source) {
        const id = account?.connected ? account.id : null
        const generation = account?.quotaGeneration
        useEffect(() => {
          if (!id) return
          const read = () => {
            const data = current.data
            const row = data?.accounts.find(a => a.id === id && a.quotaGeneration === generation)
            if ((data?.quotaSource || 'auto') === source) automaticRead(row, source)
          }
          read()
          const timer = setInterval(read, 60000)
          document.addEventListener('visibilitychange', read)
          return () => {
            clearInterval(timer)
            document.removeEventListener('visibilitychange', read)
          }
        }, [id, generation, source])
      }
      function onAccountRecord(key) {
        if (!active || document.hidden || typeof key !== 'string' ||
            !key.startsWith('dsh-chatgpt-accounts/profile-') || updateTimer !== null) return
        // 一回合可能连续写入响应头和额度事件。只取宿主已保存的结果，不再向数据来源发请求。
        updateTimer = setTimeout(() => {
          updateTimer = null
          if (active && !document.hidden) void refresh()
        }, 100)
      }
      function recoveryItems(sessionId) {
        if (!recoveryReads.has(sessionId)) {
          const read = call('recoveryRead', { sessionId }).then(result => result.items || [])
            .finally(() => recoveryReads.delete(sessionId))
          recoveryReads.set(sessionId, read)
        }
        return recoveryReads.get(sessionId)
      }
      function RecoveryRow({ sessionId, node }) {
        const anchor = node.data
        const { data } = useData()
        const login = data?.login
        const [item, setItem] = useState(null)
        const [error, setError] = useState('')
        const [busy, setBusy] = useState(false)
        const mounted = useRef(false)
        React.useLayoutEffect(() => {
          mounted.current = true
          return () => { mounted.current = false }
        }, [])
        const sameFailure = row => row && row.kind === anchor.kind && (row.kind === 'chat'
          ? row.key === anchor.key
          : row.callId === anchor.callId && row.rootCallId === anchor.rootCallId &&
            row.turn === anchor.turn && row.step === anchor.step)
        useEffect(() => {
          let alive = true
          if (sessionId) recoveryItems(sessionId).then(rows => {
            if (alive) setItem(rows.find(sameFailure) || null)
          }).catch(() => {})
          return () => { alive = false }
        }, [sessionId, anchor.kind, anchor.key, anchor.callId, anchor.rootCallId, anchor.turn, anchor.step])
        const mine = recoveryLogin && recoveryLogin.sessionId === sessionId && sameFailure(recoveryLogin.item) &&
          login?.accountId === recoveryLogin.accountId ? recoveryLogin : null
        const target = mine?.item || item
        const binding = target && data?.accounts?.find(account => account.id === target.accountId)
        if (!binding || !target.generation) return null
        if (mine && login?.status === 'complete' && binding.connected && binding.recoveryGeneration !== target.generation)
          return h('p', { role:'status', className:'dca-muted' }, t('recovered'))
        if (binding.recoveryGeneration !== target.generation) return null
        const pending = Boolean(login?.pending)
        async function act(begin) {
          setBusy(true); setError('')
          try {
            if (begin) await authorize('beginRecovery', {sessionId, key: target.key}, () => mounted.current, {sessionId, item:target})
            else if (mine) { await cancelAuthorization(mine.accountId); await refresh() }
          } catch (cause) {
            if (mounted.current) setError(cause.message || t('failed'))
          } finally {
            if (mounted.current) setBusy(false)
          }
        }
        return h('div', { className:'dca-recovery', style:{display:'flex', flexWrap:'wrap', alignItems:'center', gap:'8px',
          fontSize:'13px', color:'var(--dsw-alias-label-secondary, inherit)'} },
          h('span', null, t(target.kind === 'image' ? 'recoverImage' : 'recoverChat'), ' · ',
            displayAccountName(binding, target.label), ' · ', t('needsLogin')),
          mine && pending ? h('div', {className:'dca-actions', role:'status'}, t('waiting'),
            loginUrl && external(loginUrl, t('launch')), button(t('cancel'), () => void act(false), busy)) :
            h('button', {type:'button', disabled:busy || pending, title:pending ? t('loginBusy') : undefined,
              style:{color:'inherit', border:'1px solid var(--dsw-alias-border-l3, currentColor)', borderRadius:'6px',
                padding:'3px 8px', cursor:busy || pending ? 'default' : 'pointer'}, onClick:() => void act(true)},
            t(busy ? 'preparing' : 'recoverButton')),
          notice(error || (mine && login?.error)))
      }
      function Diagnostics({ accountId }) {
        const [status, setStatus] = useState('')
        const [fallback, setFallback] = useState('')
        const mounted = useRef(false)
        React.useLayoutEffect(() => {
          mounted.current = true
          return () => { mounted.current = false }
        }, [])
        async function copy() {
          setStatus('loading'); setFallback('')
          let text
          try {
            const report = await call('diagnostic', accountId ? { id: accountId } : {})
            if (!mounted.current) return
            text = JSON.stringify(report, null, 2)
          } catch {
            if (mounted.current) setStatus('diagnosticsError')
            return
          }
          try {
            await navigator.clipboard.writeText(text)
            if (mounted.current) setStatus('copiedDiagnostics')
          } catch {
            if (mounted.current) { setFallback(text); setStatus('diagnosticsFallback') }
          }
        }
        return h('section', { className: 'dca-box' },
          h('div', { className: 'dca-row' }, h('h3', null, t('diagnostics')),
            button(t('copyDiagnostics'), () => void copy(), status === 'loading')),
          note(t('diagnosticsHelp')),
          status && h('span', { role: 'status', className: 'dca-muted' }, t(status)),
          fallback && h('textarea', { className: 'dca-report', rows: 6, readOnly: true, value: fallback,
            'aria-label': t('copyDiagnostics'), onFocus: e => e.currentTarget.select() }))
      }

      function Settings({ embedded = false } = {}) {
        const [panel, setPanel] = useState('models')
        const { data, checks, error: remoteError } = useData()
        const [selected, setSelected] = useState('')
        const [error, setError] = useState('')
        const [message, setMessage] = useState('')
        const operation = useSyncExternalStore(subscribe, getSettingsAction, getSettingsAction)
        const working = Boolean(operation)
        const [preparing, setPreparing] = useState(null)
        const mounted = useRef(false)
        React.useLayoutEffect(() => {
          mounted.current = true
          return () => { mounted.current = false }
        }, [])
        useEffect(() => { void refresh() }, [])
        const pending = Boolean(data?.login?.pending)
        const accounts = data?.accounts || []
        const a = accounts.find(row => row.id === selected) ?? accounts[0]
        useEffect(() => {
          if (data?.login?.status === 'complete' && data.login.accountId) setSelected(data.login.accountId)
        }, [data?.login?.status, data?.login?.accountId])
        const action = async (op, fn) => {
          if (settingsAction) return false
          setSettingsAction(op); setError(''); setMessage('')
          try {
            const result = await fn()
            if (mounted.current && result?.message) setMessage(result.message)
            if (active) await refresh()
            return true
          }
          catch (e) { if (mounted.current) setError(e.message || t('failed')); return false }
          finally { setSettingsAction('') }
        }
        const update = (op, args) => action(op, async () => {
          if (op === 'cancelLogin') return cancelAuthorization()
          const result = await call(op, args)
          if (op === 'sync' && Number.isInteger(result?.total))
            return { message: t('synced') + ' ' + result.total + ' · ' + t('added') + ' ' + result.added }
          return result
        })
        const begin = id => action('beginLogin', async () => {
          setPreparing(id ?? '')
          try {
            await authorize('beginLogin', id ? { id } : {}, () => mounted.current)
          } finally {
            if (mounted.current) setPreparing(null)
          }
        })
        const mailbox = useMailbox(a)
        const source = data?.quotaSource || 'auto'
        useAutoQuota(a, source)
        async function changeSource(next) {
          if (source === next) return
          await update('setQuotaSource', { source: next })
        }
        return h('section', { className: 'dca-page' }, style(),
          !embedded && h('header', { className: 'dca-head' }, h('span', { className: 'dca-mark', 'aria-hidden': true },
            h('svg', { viewBox: '0 0 20 20', width: 28, height: 28, focusable: false }, h('path', { d: chatgptUsagePath, fill: 'currentColor' }))),
            h('h2', null, t('title'))),
          notice(error || remoteError || data?.login?.error),
          (message || data?.login?.status === 'complete' && data.login.message) &&
            h('p', { role: 'status', className: 'dca-muted' }, message || data.login.message),
          remoteError && button(t('retry'), () => void refresh(), working),
          h('section', { className: 'dca-box dca-account' },
            h('div', { className: 'dca-row' },
              h('div', { className: 'dca-actions' }, h('h3', null, t('accounts')),
                a && h('span', { className: 'dca-status' },
                  h('span', { className: 'dca-dot', 'data-on': a.connected, 'aria-hidden': true }),
                  [a.connected ? t('connected') : t('disconnected'), accountPlan(a)].filter(Boolean).join(' · '))),
              h('button', { type: 'button', className: a ? 'dca-quiet' : 'dca-primary', disabled: !data || working || pending, onClick: () => void begin() },
                t(preparing === '' ? 'preparing' : 'add'))),
            pending && h('div', { role: 'status', className: 'dca-actions' }, t('waiting'),
              loginUrl && external(loginUrl, t('launch')), button(t('cancel'), () => void update('cancelLogin', {}), working)),
            pending && loginUrl && h('details', null, h('summary', null, t('copyUrl')),
              h('input', { type: 'url', readOnly: true, value: loginUrl, 'aria-label': t('copyUrl'),
                onFocus: e => e.currentTarget.select() })),
            !a && (data ? note(t('noAccounts')) : !remoteError && note(t('loading'))),
            a && h('div', { className: 'dca-select-account' },
              h('select', { value: a.id, disabled: working, 'aria-label': t('accountSelect'),
                onChange: e => { setMessage(''); setSelected(e.target.value) } },
                accounts.map((row, index) => h('option', { key: row.id, value: row.id },
                  displayAccountName(row, t('sidebarAccount') + ' ' + (index + 1), row.id === a.id && mailbox.revealed)))),
              h(EmailToggle, { account: a, mailbox, t })),
            a && h(Account, { key: a.id, account: a, source, t, busy: working || pending, update, begin, preparing,
              check: checks[a.id], onRefresh: () => void refreshQuota(a.id), mailbox })),
          h('div', { className: 'dca-nav', role: 'group', 'aria-label': t('settingsGroup') },
            ['models', 'images', 'preferences'].map(key => h('button', { key, type: 'button',
              'aria-pressed': panel === key, onClick: () => setPanel(key) }, icon(key), t(key)))),
          h('div', { className: 'dca-panel', hidden: panel !== 'models' },
            a ? h(Models, { key: a.id, account: a, t, busy: working || pending, syncing: operation === 'sync', update })
              : data && note(t('empty'))),
          h('div', { className: 'dca-panel', hidden: panel !== 'images' },
            h(ImageSettings, { data, busy: !data || working, update, t })),
          h('div', { className: 'dca-panel', hidden: panel !== 'preferences' },
            h('section', { className: 'dca-box' },
              h('div', { className: 'dca-row' }, h('h3', null, t('quotaSource')),
                h('select', { value: source, 'aria-label': t('quotaSource'), disabled: !data || working,
                  onChange: e => void changeSource(e.target.value) },
                quotaSources.map(value => h('option', { key: value, value }, t(value + 'Source'))))),
              note(t(source + 'Help'))),
            h('section', { className: 'dca-box' },
              a && h('div', { className: 'dca-stack' },
                h('label', { className: 'dca-account-reminder' }, h('input', { type: 'checkbox', role: 'switch',
                  checked: a.quotaReminder !== false, disabled: working || pending, 'aria-label': t('quotaReminder'),
                  onChange: e => void update('setQuotaReminder', { id: a.id, enabled: e.target.checked }) }), t('quotaReminder')),
                note(t('quotaReminderHint'))),
              h('label', null, h('input', { type: 'checkbox', role: 'switch', checked: data?.showThreshold === true, disabled: !data || working,
                onChange: event => void update('setShowThreshold', { enabled: event.target.checked }) }), t('thresholdSetting'))),
            h(Diagnostics, { key: 'diagnostics:' + (a?.id || ''), accountId: a?.id })))
      }

      const noDirectory = { subscribe: () => () => {}, getSnapshot: () => null }
      function useRoute(sessionId, scope) {
        const binding = sessionId && scope.sessions.binding(sessionId)
        const directory = binding ? scope.modelDirectories.directoryFor(sessionId) : null
        const store = directory?.store ?? noDirectory
        const route = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)?.current
        useEffect(() => {
          if (directory && !scope.sessions.subagentAddress(sessionId)) void directory.load().catch(() => {})
        }, [directory, sessionId])
        return route
      }
      // DSH 0.3 的 ContextMeter 可以挂在独立的 DocumentPortal 内，按锚点匹配输入框。
      // Claude Style 扩充的仍是该原生面板；按锚点配对可避免两个会话弹窗串号。
      function ThresholdAnchor({ sessionId, provider, model, window }) {
        const point = useRef(null)
        const [panel, setPanel] = useState(null)
        useEffect(() => {
          const dock = point.current?.closest('[data-composer-dock]')
          if (!dock) return
          const doc = dock.ownerDocument
          const portals = new Map()
          function findPanel() {
            const anchor = dock.querySelector('[style*="--dsh-context-"]')?.style.anchorName
            if (anchor?.startsWith('--dsh-context-')) {
              for (const layer of [doc.body, ...portals.keys()]) {
                const panel = Array.from(layer.children).find(node =>
                  node.getAttribute('role') === 'dialog' && node.style.positionAnchor === anchor)
                if (panel) { setPanel(panel); return }
              }
            }
            setPanel(null)
          }
          // 只监听弹窗层的直接子项。流式消息更新不应触发全页搜索。
          function trackPortals() {
            for (const [layer, observer] of portals) {
              if (layer.parentElement !== doc.body) { observer.disconnect(); portals.delete(layer) }
            }
            for (const node of doc.body.children) {
              if (!node.hasAttribute('data-document-portal') || portals.has(node)) continue
              const observer = new MutationObserver(findPanel)
              observer.observe(node, { childList: true })
              portals.set(node, observer)
            }
            findPanel()
          }
          const watcher = new MutationObserver(trackPortals)
          watcher.observe(doc.body, { childList: true })
          trackPortals()
          return () => {
            watcher.disconnect()
            for (const observer of portals.values()) observer.disconnect()
          }
        }, [])
        return h(React.Fragment, null, h('i', { hidden: true, ref: point }),
          panel && require('react-dom').createPortal(h(ThresholdReading, { key: window, sessionId, provider, model }), panel))
      }
      function ThresholdReading({ sessionId, provider, model }) {
        const [value, setValue] = useState(null)
        useEffect(() => {
          let active = true, pending = false
          async function read() {
            if (document.hidden || pending) return
            pending = true
            try {
              const result = await call('threshold', { sessionId, provider, modelId: model })
              if (active) setValue(result)
            } catch { if (active) setValue({ status: 'unavailable' }) }
            finally { pending = false }
          }
          void read()
          // 仅在用户打开的面板内复核本地运行配置；关闭、切换会话或关开关即停止。
          const timer = setInterval(read, 15000)
          document.addEventListener('visibilitychange', read)
          return () => { active = false; clearInterval(timer); document.removeEventListener('visibilitychange', read) }
        }, [sessionId, provider, model])
        if (!value || value.status === 'hidden') return null
        const numeric = (value.status === 'ready' || value.status === 'preview') && Number.isSafeInteger(value.tokens)
        const reading = numeric ? value.tokens.toLocaleString() + ' tokens' + (value.status === 'preview' ? ' · ' + t('thresholdPreview') : '')
          : t(value.status === 'disabled' ? 'thresholdDisabled' : 'thresholdUnavailable')
        return h('div', { className: 'dca-threshold', style: { display: 'flex', justifyContent: 'space-between',
          alignItems: 'baseline', gap: '8px', paddingTop: '7px', fontSize: '12px', fontVariantNumeric: 'tabular-nums' } },
          h('span', null, t('thresholdLabel')), h('strong', null, reading))
      }
      function ThresholdSelection({ sessionId, useProjection, data }) {
        const route = useProjection('modelSelection')?.next
        if (!route?.provider || !route.model) return null
        const account = data.accounts.find(row => row.connected && row.provider === route?.provider)
        const model = account?.models.find(row => row.id === route?.model)
        return h(ThresholdAnchor, { key: JSON.stringify([sessionId, route.provider, route.model]), sessionId,
          provider: route.provider, model: route.model, window: model?.effectiveWindow ?? null })
      }
      function ThresholdDock({ sessionId, useProjection }) {
        const { data } = useData()
        return data?.showThreshold && sessionId ? h(ThresholdSelection, { sessionId, useProjection, data }) : null
      }
      function FastOption({ sessionId, locked, reportFailure, scope }) {
        const route = useRoute(sessionId, scope)
        const { data } = useData()
        const account = data?.accounts.find(row => row.provider === route?.provider)
        const model = account?.models.find(row => row.id === route?.model)
        const [result, setResult] = useState(null)
        const [working, setWorking] = useState(false)
        const [sequence, setSequence] = useState(0)
        const owner = useRef(null)
        const key = JSON.stringify([sessionId, route?.provider, route?.model])
        const args = { sessionId, provider: route?.provider, modelId: route?.model }
        useEffect(() => {
          let live = true
          owner.current = key
          setWorking(false)
          if (model) call('fastRead', args).then(r => { if (live) setResult({ ...r, key }) },
            e => { if (live) { setResult({ enabled: false, supported: false, key }); reportFailure(e.message) } })
          return () => { live = false; owner.current = null }
        }, [key, Boolean(model), model?.fastSupported, sequence])
        if (!model) return null
        const checked = result?.key === key && result.enabled
        const supported = result?.key === key && result.supported
        async function toggle() {
          setWorking(true)
          try {
            await call('fastSet', { ...args, enabled: !checked })
            if (owner.current === key) setSequence(n => n + 1)
          } catch (e) { if (owner.current === key) reportFailure(e.message) }
          finally { if (owner.current === key) setWorking(false) }
        }
        const label = model.fastMultiplier > 1 ? t('fast') + ' · ' + t('approx') + model.fastMultiplier + '×' : t('fast')
        return h(React.Fragment, null, style(), h('button', { type: 'button', className: 'dca-fast', role: 'switch',
          disabled: locked || working || !supported, 'aria-checked': Boolean(checked), title: supported ? t('fastHint') : t('unsupported'),
          onClick: () => void toggle() }, label,
          h('svg', { 'aria-hidden': true, focusable: false, viewBox: '0 0 24 24', width: 19, height: 19 },
            h('path', { d: 'M13.8 2.8 4.9 13h6.3l-1.1 8.2L19.3 10h-6.4l.9-7.2Z',
              fill: checked ? 'currentColor' : 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinejoin: 'round' }))))
      }
      function Usage({ sessionId, wide, scope }) {
        const route = useRoute(sessionId, scope)
        const { data, checks, error, sessionId: snapshotSession } = useData()
        const a = data?.accounts.find(row => row.provider === route?.provider)
        const mailbox = useMailbox(a)
        const detailsRef = useRef(null)
        const now = useQuotaTime(a?.quota)
        const source = data?.quotaSource || 'auto'
        useAutoQuota(a, source)
        useEffect(() => {
          const details = detailsRef.current
          if (!details) return
          const doc = details.ownerDocument
          function closeOutside(event) {
            if (details.open && !event.composedPath().includes(details)) {
              details.open = false
              mailbox.hide()
            }
          }
          const options = { capture: true }
          doc.addEventListener('click', closeOutside, options)
          return () => doc.removeEventListener('click', closeOutside, options)
        }, [a?.id])
        useEffect(() => {
          sidebarAccount = a?.id
          return () => { if (sidebarAccount === a?.id) sidebarAccount = null }
        }, [a?.id])
        useEffect(() => {
          usageSession = sessionId
          void refresh()
          return () => { if (usageSession === sessionId) usageSession = null }
        }, [sessionId, route?.provider])
        if (!a) return null
        const periods = usagePeriods(a, now, t)
        const fallback = t('sidebarAccount') + ' ' + (data.accounts.indexOf(a) + 1)
        const nickname = displayAccountName(a, fallback)
        const hasReading = periods.some(p => p.state === 'known')
        const limited = a.quota?.status === 'limited' && !a.quota.stale && !periods.some(p => p.state === 'stale')
        const total = snapshotSession === sessionId && a.sessionUsage ? a.sessionUsage.input + a.sessionUsage.output : null
        const measured = Number.isFinite(total) && total >= 0 ? t('sessionUsage') + ' ' + total.toLocaleString() + ' tokens' : ''
        const ringHint = periods.filter(p => p.name !== 'other').map(p => {
          const reset = p.low && time(p.window.resetAt)
          const state = p.state === 'known'
            ? [p.low && t('lowQuota'), t('left') + ' ' + percentLeft(p.window), reset && t('resets') + ' ' + reset,
              p.window?.source && t(p.window.source + 'Source')].filter(Boolean).join(' · ')
            : t(p.state === 'stale' ? 'stale' : 'unavailable')
          return t(p.name === 'weekly' ? 'inner' : 'outer') + ' · ' + p.label + ' · ' + state
        }).join(' / ')
        const label = [nickname, t('quota'), limited && t('limited'), ringHint, !hasReading && measured].filter(Boolean).join(' · ')
        return h('aside', { className: 'dca-usage' + (wide ? '' : ' dca-compact'), 'aria-label': t('quota') }, style(),
          h('details', { key: a.id, ref: detailsRef, onToggle: e => { if (e.currentTarget.open) void refresh(); else mailbox.hide() } },
            h('summary', { title: label, 'aria-label': label }, h(QuotaRings, { periods })),
            h(QuotaDetails, { account: a, source, sidebar: true, t, periods, now, check: checks[a.id], onRefresh: () => void refreshQuota(a.id),
              measured, heading: displayAccountName(a, fallback, mailbox.revealed), error, mailbox })))
      }
      function ThemeFast({ sessionId, scope, locked }) {
        const [failure, setFailure] = useState('')
        return h(React.Fragment, null, h(FastOption, { sessionId, scope, locked, reportFailure: setFailure }),
          failure && h('span', { role: 'alert', className: 'dca-error' }, failure))
      }
      const mainSession = state => Object.values(state.byId).find(row => row.retainedBy?.mainView > 0)?.id
      function Sidebar({ useSessions, wide, scope, placement }) {
        const sessionId = useSessions(mainSession)
        const theme = useSyncExternalStore(placement.subscribe, placement.snapshot, placement.snapshot)
        return sessionId && !theme.sidebar ? h(Usage, { key: sessionId, sessionId, wide, scope }) : null
      }
      function ThemeViews({ scope, placement }) {
        const { list } = scope.sessions
        const theme = useSyncExternalStore(placement.subscribe, placement.snapshot, placement.snapshot)
        const sessionId = useSyncExternalStore(list.subscribe, () => mainSession(list.getSnapshot()))
        if (!sessionId || !theme.active) return null
        const { createPortal } = require('react-dom')
        return h(React.Fragment, null,
          theme.sidebar ? createPortal(h(Usage, { key: sessionId, sessionId, wide: theme.wide, scope }), theme.sidebar) : null,
          theme.effort ? createPortal(h(ThemeFast, { key: sessionId, sessionId, scope, locked: theme.locked }), theme.effort) : null)
      }
      function onSessionStatus(id, running) {
        if (id !== usageSession || running !== false || document.hidden) return
        void refresh()
        const data = current.data
        automaticRead(data?.accounts.find(a => a.id === sidebarAccount), data?.quotaSource || 'auto')
      }
      const imageEnabled = () => current.data?.imageEnabled === true
      const useImageEnabled = () => useSyncExternalStore(subscribe, imageEnabled, imageEnabled)
      return { Settings, Sidebar, ThemeViews, ThresholdDock, FastOption, RecoveryRow, useImageEnabled, refresh, onSessionStatus, onAccountRecord, close() {
        active = false; revision++; listeners.clear(); loginUrl = ''
        clearTimeout(updateTimer); clearTimeout(loginTimer); lastAutoRead.clear()
      } }
    }

    const generatedImageKind = 'chatgpt-accounts.generated-image'
    const recoveryKind = 'chatgpt-accounts.recovery'
    // 会话失败只带请求编号或工具调用编号，实际账号由宿主按原会话核实。
    const recoveryDefinition = {
      kind: recoveryKind, target: 'chat',
      match: {
        'turn/end'(event) {
          const reason = event.data.reason
          return reason?.kind === 'error' && typeof reason.error?.requestId === 'string' &&
            reason.error.code === 'ACCOUNT_SIGN_IN_REQUIRED' ? {id:'chat:' + event.seq, role:'start'} : null
        },
        'tool/call'(event) {
          return event.data.name === 'codex_generate_image' ? {id:'tool:' + event.data.callId, role:'start'} : null
        },
        'tool/result'(event) {
          const message = event.data.message
          return message?.isError && event.surfaceOp === 'append' ? {id:'tool:' + message.toolCallId, role:'update'} : null
        },
        'tool/ptc-dispatch'(event) {
          return event.data.isError && event.data.name === 'codex_generate_image'
            ? {id:'ptc:' + event.seq, role:'start'} : null
        },
      },
      start(_context, {event, location}) {
        if (event.type === 'turn/end') return {kind:'chat', key:event.data.reason.error.requestId}
        if (event.type === 'tool/ptc-dispatch') return {kind:'image', callId:event.data.subCallId,
          rootCallId:event.data.rootCallId, turn:location.turn?.turn, step:location.step?.step}
        return null
      },
      update(context, {event}) {
        if (event.type !== 'tool/result' || context.start?.event.type !== 'tool/call') return context.state
        const {turn, step, message} = event.data
        return {kind:'image', callId:message.toolCallId, rootCallId:message.toolCallId, turn, step, seq:event.seq}
      },
      buildViewNode(context) {
        if (!context.start || !context.state) return null
        return {key:context.key, id:context.id, kind:recoveryKind, target:'chat', anchorSeq:context.state.seq ?? context.start.event.seq,
          location:context.start.location, visibility:'visible', groupTree:'turn', data:context.state}
      },
    }

    // 一次结果生成一个独立聊天节点，工具过程收起后图片仍在本轮可见。
    // 两种事件分别由 DSH 原生工具执行器和 PTC 子调用写入。
    function matchGeneratedImage(event) {
      const data = event.data
      if (data.meta?.localCodexImage !== true) return null
      const result = event.type === 'tool/result' ? data.message : data
      if (result?.isError || !Array.isArray(result?.content)) return null
      if (event.type === 'tool/result' && event.surfaceOp !== 'append') return null
      return result.content.some(part => part.type === 'image' && part.attachment?.attachmentId)
        ? { id: String(event.seq), role: 'start' } : null
    }
    const generatedImageDefinition = {
      kind: generatedImageKind, target: 'chat',
      match: { 'tool/result': matchGeneratedImage, 'tool/ptc-dispatch': matchGeneratedImage },
      start(_context, { event }) {
        const content = event.type === 'tool/result' ? event.data.message.content : event.data.content
        return content.filter(part => part.type === 'image' && part.attachment?.attachmentId)
          .map(part => ({ attachment: part.attachment }))
      },
      update: context => context.state,
      buildViewNode(context) {
        if (!context.start || !context.state) return null
        const account = privateLabel(context.start.event.data.meta?.localCodexImageAccount)
        return { key: context.key, kind: generatedImageKind, id: context.id, target: 'chat',
          anchorSeq: context.start.event.seq, location: context.start.location,
          visibility: 'visible', groupTree: 'turn', data: { images: context.state, account } }
      },
    }
    // 同一会话可能同时出现主视图及侧栏。只向图片所属会话的编辑器递交所选文件。
    const draftSources = new WeakMap()
    async function addGeneratedImage(sessions, sessionId, attachment, live) {
      const binding = sessions.binding(sessionId)
      const input = binding?.ctx.get('conversation')?.input.for(binding.ctx)
      const editor = input?.editor?.getRootElement()
      if (!editor?.isConnected || !editor.isContentEditable) return false
      let sources = draftSources.get(input)
      if (!sources) { sources = new Map(); draftSources.set(input, sources) }
      const alreadyAdded = () => {
        const ids = input.state.getSnapshot().attachmentIds
        for (const [id, draft] of sources) if (!ids.includes(draft)) sources.delete(id)
        return sources.has(attachment.attachmentId)
      }
      if (alreadyAdded()) { input.focus(); return true }
      const result = await binding.session.readAttachment(attachment)
      if (!result.ok || !live() || sessions.binding(sessionId) !== binding ||
          input.editor.getRootElement() !== editor || !editor.isConnected || !editor.isContentEditable) return false
      if (alreadyAdded()) { input.focus(); return true }
      const canonical = result.value.attachment
      if (canonical.attachmentId !== attachment.attachmentId || !['image/png','image/jpeg','image/webp'].includes(canonical.mediaType)) return false
      const transfer = new DataTransfer()
      const bytes = Uint8Array.from(result.value.data)
      if (!bytes.length || bytes.length !== canonical.bytes) return false
      const file = new File([bytes], canonical.name || 'image.' + canonical.mediaType.split('/')[1], {type: canonical.mediaType})
      transfer.items.add(file)
      const before = input.state.getSnapshot().attachmentIds
      // 使用 DSH 原生的图片粘贴入口，沿用尺寸、权限、缩略图和移除逻辑。事件不冒泡到其他输入框。
      editor.dispatchEvent(new ClipboardEvent('paste', {clipboardData: transfer, bubbles: false, cancelable: true}))
      const added = input.state.getSnapshot().attachmentIds.find(id => !before.includes(id))
      if (!added) return false
      sources.set(attachment.attachmentId, added)
      input.focus()
      return true
    }
    function EditImage({ sessions, sessionId, attachment, t }) {
      const [pending, setPending] = useState(false), [failed, setFailed] = useState(false)
      const busy = useRef(false), mounted = useRef(true)
      useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
      async function edit() {
        if (busy.current) return
        busy.current = true
        setPending(true); setFailed(false)
        try {
          const ok = await addGeneratedImage(sessions, sessionId, attachment, () => mounted.current)
          if (mounted.current) setFailed(!ok)
        } catch { if (mounted.current) setFailed(true) }
        finally { busy.current = false; if (mounted.current) setPending(false) }
      }
      return h('div', { style: { marginBlock: '4px', fontSize: '12px' } },
        h('button', { type:'button', onClick: edit, disabled: pending, style: {
          font: 'inherit', color: 'inherit', background: 'transparent', border: 0, padding: '2px 0', textDecoration: 'underline', cursor: 'pointer',
        } }, t(pending ? 'addingImage' : 'editImage')),
        failed && h('span', { role:'alert', style:{ marginInlineStart:'8px' } }, t('imageDraftFailed')))
    }
    function GeneratedImage({ node, loadImage, renderFactorySlot, t, sessions, sessionId, useImageEnabled }) {
      const images = Array.isArray(node.data) ? node.data : node.data.images
      const enabled = useImageEnabled()
      const account = privateLabel(node.data.account)
      return h(React.Fragment, null, images.map(image => h('div', { key: image.attachment.attachmentId },
        renderFactorySlot('conversation.images.content', { images: [image], loadImage, align: 'start' }),
        enabled && sessionId && h(EditImage, { key: sessionId, sessions, sessionId, attachment: image.attachment, t }))),
        account && h('details', { style: { marginBlockStart: '4px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary, inherit)' } },
          h('summary', { style: { cursor: 'pointer' } }, t('imageOrigin')),
          h('span', null, t('bundledImageSource') + ' · ' + account)))
    }

    // Claude Style 0.22.6 的推理卡片没有扩展插槽。按主题及面板所有者定位，所有账号状态仍由 DSH 提供。
    function claudePlacement(doc) {
      const sidebarFoot = '[data-slot="sidebar"] [data-dsh-claude-part~="foot-area"]'
      const effortPanel = '.dsh-claude-effort-popover[data-dsh-claude-model-owner="composer"]'
      let current = { active: false, sidebar: null, effort: null, locked: false, wide: true }, seat = null, frame = 0
      const listeners = new Set()
      function sync() {
        frame = 0
        const active = doc.body.hasAttribute('data-dsh-claude-style')
        const foot = active && doc.querySelector(sidebarFoot)
        if (foot?.parentElement) {
          if (!seat) { seat = doc.createElement('div'); seat.className = 'dca-theme-quota-seat' }
          if (seat.nextSibling !== foot) foot.parentElement.insertBefore(seat, foot)
        } else { seat?.remove(); seat = null }
        const effort = active ? doc.querySelector(effortPanel + '[data-open="true"]') : null
        const locked = Boolean(effort && doc.querySelector('[data-slot="conversation.input.model"] .dsh-claude-effort-btn:disabled'))
        const wide = !foot?.closest?.('[data-dsh-claude-part~="sidebar-collapsed"]')
        if (active === current.active && seat === current.sidebar && effort === current.effort && locked === current.locked && wide === current.wide) return
        current = { active, sidebar: seat, effort, locked, wide }
        for (const notify of listeners) notify()
      }
      sync()
      const observer = new MutationObserver(changes => {
        if (frame || (!current.active && !doc.body.hasAttribute('data-dsh-claude-style'))) return
        if (changes.some(change => change.type === 'attributes' || [...change.addedNodes, ...change.removedNodes].some(node => node.nodeType === 1))) {
          frame = requestAnimationFrame(sync)
        }
      })
      observer.observe(doc.body, { subtree: true, childList: true, attributes: true,
        attributeFilter: ['data-dsh-claude-style', 'data-dsh-claude-part', 'data-open', 'disabled'] })
      return { snapshot: () => current, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
        close() { observer.disconnect(); cancelAnimationFrame(frame); listeners.clear(); seat?.remove() } }
    }

    function mountViews(ctx) {
      ctx.effect(() => ctx.locale.register(NS, dictionaries), 'chatgpt-accounts: locale')
      const t = ctx.locale.bind(NS)
      const views = createViews(ctx, t)
      ctx.effect(() => () => views.close(), 'chatgpt-accounts: cleanup')
      const register = (scope, name, Component, extra = {}) => scope.slots.inject(name, () => scope.slots.register({
        name, id: 'dsh-chatgpt-accounts', locale: NS, ...extra,
      }, Component))
      register(ctx, 'settings.section', views.Settings, { order: 58, label: () => t('title') })
      register(ctx, 'plugins.bundle.config', () => h(views.Settings, { embedded: true }), { key: contribution.package })
      register(ctx, 'conversation.composer.dock', views.ThresholdDock, { order: 30 })
      ctx.inject(['uiConversation'], scope => {
        scope.uiConversation.events.register(recoveryDefinition)
        register(scope, 'conversation.chat.node', (props) => h(views.RecoveryRow, { ...props,
          key: JSON.stringify([props.sessionId, props.node.key]) }), {id:'dsh-chatgpt-accounts-recovery', key:recoveryKind})
      })
      ctx.inject(['uiConversation', 'sessions'], scope => {
        scope.uiConversation.events.register(generatedImageDefinition)
        register(scope, 'conversation.chat.node', props => h(GeneratedImage, { ...props, t, sessions: scope.sessions, useImageEnabled: views.useImageEnabled }),
          { key: generatedImageKind })
      })
      ctx.inject(['sessions', 'modelDirectories'], scope => {
        const placement = claudePlacement(document)
        scope.effect(() => {
          let root
          function sync() {
            if (placement.snapshot().active) {
              if (!root) {
                // 独立的 portal 所有者，收起或卸载整个侧栏时推理面板仍可使用。
                root = require('react-dom/client').createRoot(document.createElement('div'))
                root.render(h(views.ThemeViews, { scope, placement }))
              }
            } else if (root) { root.unmount(); root = null }
          }
          sync()
          const stop = placement.subscribe(sync)
          return () => { stop(); root?.unmount(); placement.close() }
        }, 'chatgpt-accounts: theme placement')
        register(scope, 'sidebar.footer.action', props => h(views.Sidebar, { ...props, scope, placement }), { order: 30 })
        scope.slots.inject('conversation.input.model.options', () => {
          let removeOption
          function update() {
            if (placement.snapshot().active) {
              removeOption?.()
              removeOption = undefined
            } else if (!removeOption) {
              removeOption = scope.slots.register({ name: 'conversation.input.model.options', id: 'dsh-chatgpt-accounts',
                locale: NS, order: 30 }, props => h(views.FastOption, { ...props, scope }))
            }
          }
          update()
          const stop = placement.subscribe(update)
          return () => { stop(); removeOption?.() }
        })
      })
      ctx.on('connection/reset', () => { void views.refresh() })
      ctx.remote.$on('api-session/status', views.onSessionStatus)
      ctx.remote.$on('credentials/record-updated', views.onAccountRecord)
      for (const event of ['llm/adapters-updated', 'llm/models-updated']) {
        ctx.remote.$on(event, () => { void views.refresh() })
      }
      void views.refresh()
    }

    return {
      inject: ['remote', 'slots', 'locale'],
      async apply(ctx) {
        const unmount = await ctx.remote.$mount(contribution)
        // 命名空间由网关动态提供，只有声明它的子作用域才能调用该远程服务。
        const ui = ctx.inject(['remote:chatgptAccounts'], mountViews)
        async function dispose() {
          try { await ui.dispose() }
          finally { await unmount() }
        }
        try { await ui } catch (error) { await dispose(); throw error }
        return dispose
      },
    }
  },
})
