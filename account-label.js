// 模型目录的来源名称会交给其他前端插件。离开宿主前统一遮盖邮箱。
export function maskedMailbox(value) {
  const parts = /^([^\s@＠]+)[@＠]([^\s@＠]+)$/u.exec(value || '')
  if (!parts) return ''
  // 旧版记录可能已遮掉部分字符，例如 a***c@…；只使用仍可见的前缀。
  return Array.from(parts[1].split('***')[0]).slice(0, 2).join('') + '***'
}

export function maskedAccountLabel(account) {
  const label = account.label || ''
  const fallback = () => maskedMailbox(account.email)
  if (!/[@＠]/u.test(label)) return label || fallback()
  if (label === account.email) return fallback()
  const pattern = /[^\s<>()\[\],;，；·:：@＠/]+[@＠][^\s<>()\[\],;，；·:：@＠/]+/gu
  if (/[@＠]/u.test(label.replace(pattern, ''))) return fallback()
  return label.replace(pattern, maskedMailbox)
}
