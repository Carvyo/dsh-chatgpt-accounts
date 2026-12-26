import manifest from './package.json' with { type: 'json' }

// 只构造允许复制的字段。账号对象、错误原文及凭据都不进入诊断文本。
export function requestReading(model, outcome, usageReported) {
  const publicSlug = /^(?:gpt-[0-9]|o[1-9])[a-z0-9.-]{0,62}$/
  return {
    model: typeof model.id === 'string' && publicSlug.test(model.id) ? model.id : null,
    contextWindow: Number.isSafeInteger(model.window) && model.window > 0 ? model.window : null,
    outcome,
    usageReported: usageReported === true,
  }
}

export async function diagnosticReport(account, source, lastRequest) {
  let dshVersion = null
  try {
    const { getDshRuntimeVersion } = await import('@deepseek-ai/dsh-app-boot')
    dshVersion = getDshRuntimeVersion()
  } catch { /* 有的旧桌面加载布局未暴露宿主版本。 */ }
  const quotaStatus = account?.quota?.refreshOutcome
  return {
    pluginVersion: manifest.version, dshVersion,
    quotaSource: ['auto', 'codex_managed', 'local_codex'].includes(source) ? source : null,
    accountConnected: account ? account.connected === true : null,
    lastQuotaCheck: ['updated', 'not_reported', 'error'].includes(quotaStatus) ? quotaStatus : null,
    lastRequest: lastRequest ?? null,
  }
}
