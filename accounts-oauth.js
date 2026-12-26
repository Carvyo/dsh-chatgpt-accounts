import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto'
import { createServer } from 'node:http'

const issuer = 'https://auth.openai.com'
export const resource = 'https://api.openai.com/v1'
const scope = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct'
const random = size => randomBytes(size).toString('base64url')

export async function request(url, init = {}) {
  return fetch(url, { signal: AbortSignal.timeout(25000), ...init, redirect: 'error' })
}

export async function exchange(fields) {
  const response = await request(issuer + '/api/accounts/oauth/token', {
    method: 'POST', body: new URLSearchParams({ ...fields, resource })
  })
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    const invalidGrant = body.error === 'invalid_grant' || body.error?.code === 'invalid_grant'
    const error = new Error(invalidGrant ? '授权已失效，请重新登录' : 'OpenAI 授权服务返回 HTTP ' + response.status)
    if (invalidGrant) error.code = 'INVALID_GRANT'
    throw error
  }
  return response.json()
}

function parsePart(part) {
  if (!/^[A-Za-z0-9_-]+$/.test(part)) throw new Error('无效的身份令牌')
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))
}

export async function verifyIdentity(token, clientId, nonce) {
  if (typeof token !== 'string' || token.length > 32768) throw new Error('缺少可验证的身份令牌')
  const parts = token.split('.')
  if (parts.length !== 3) throw new Error('无效的身份令牌')
  const [head, payload, signature] = parts
  const header = parsePart(head)
  if (header.alg !== 'RS256' || !header.kid) throw new Error('不支持的身份签名')
  const response = await request(issuer + '/.well-known/jwks.json')
  if (!response.ok) throw new Error('无法获取 OpenAI 身份公钥')
  const { keys } = await response.json()
  const jwk = keys.find(key => key.kid === header.kid && key.kty === 'RSA' && (!key.use || key.use === 'sig'))
  if (!jwk || !verify('RSA-SHA256', Buffer.from(head + '.' + payload),
    createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(signature, 'base64url'))) {
    throw new Error('OpenAI 身份签名校验失败')
  }
  const claims = parsePart(payload)
  const now = Math.floor(Date.now() / 1000)
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
  if (claims.iss !== issuer || !audiences.includes(clientId) ||
    ((audiences.length > 1 || claims.azp) && claims.azp !== clientId) ||
    !Number.isSafeInteger(claims.exp) || claims.exp <= now ||
    !Number.isSafeInteger(claims.iat) || claims.iat > now + 60 ||
    (claims.nbf !== undefined && (!Number.isSafeInteger(claims.nbf) || claims.nbf > now + 60)) ||
    claims.nonce !== nonce || !claims.sub || typeof claims.sub !== 'string') {
    throw new Error('OpenAI 身份与本次登录不匹配')
  }
  return claims
}

export async function revoke(account) {
  if (!account.tokens?.refreshToken) return false
  const discovery = await request(issuer + '/.well-known/openid-configuration')
  if (!discovery.ok) return false
  const oidc = await discovery.json()
  if (oidc.issuer !== issuer || new URL(oidc.revocation_endpoint).origin !== issuer) return false
  const body = new URLSearchParams({ token: account.tokens.refreshToken, token_type_hint: 'refresh_token', client_id: account.clientId })
  let response = await request(oidc.revocation_endpoint, { method: 'POST', body }).catch(() => null)
  if (!response || response.status >= 500) {
    await new Promise(resolve => setTimeout(resolve, 500))
    response = await request(oidc.revocation_endpoint, { method: 'POST', body })
  }
  return response.status === 200
}

export async function listenForLogin({ hostId, account, signal, accept, report }) {
  const state = random(32), nonce = random(32), verifier = random(48), startToken = random(24)
  let host, redirectUri, authUrl, timer
  let used = false
  const server = createServer({ maxHeaderSize: 24576, requestTimeout: 15000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'")
    res.setHeader('Content-Type', 'text/plain; charset=utf-8')
    const reply = (status, message) => { res.writeHead(status); res.end(message) }
    if (req.method !== 'GET' || req.headers.host !== host) return reply(400, '请求无效')
    let addr
    try { addr = new URL(req.url, 'http://' + host) } catch { return reply(400, '请求无效') }
    if (addr.host !== host || addr.protocol !== 'http:') return reply(400, '请求无效')
    if (addr.pathname === '/start/' + startToken && !used) {
      res.writeHead(302, { Location: authUrl }); res.end(); return
    }
    if (addr.pathname !== '/auth/callback') return reply(404, '找不到页面')
    const args = addr.searchParams
    if (used || signal.aborted || args.getAll('state').length !== 1 || args.get('state') !== state) {
      return reply(400, '授权请求已过期或来源不匹配，请返回 DSH')
    }
    used = true
    try {
      if (args.has('error')) throw new Error('授权未完成，请返回 DSH 重试')
      const clientId = args.get('client_id') || account?.clientId
      if (!clientId || clientId === 'dynamic_agent_client' || (account && clientId !== account.clientId)) {
        throw new Error('OpenAI 返回的客户端注册不匹配')
      }
      const code = args.get('code')
      if (!code || args.getAll('code').length !== 1) throw new Error('登录回调缺少授权码')
      const token = await exchange({ client_id: clientId, code, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: redirectUri })
      const identity = await verifyIdentity(token.id_token, clientId, nonce)
      if (account && account.subject !== identity.sub) throw new Error('登录身份与所选账号不同')
      if (signal.aborted) throw new Error('登录已取消')
      await accept({ clientId, identity, token })
      reply(200, '登录已完成。可以关闭此页并返回 DSH。')
    } catch (error) {
      // 身份令牌解析错误可能含有输入片段，一律不回传第三方原始异常。
      report(error.code === 'INVALID_GRANT' ? '授权已过期，请重新登录' : '授权或身份校验未完成，请重新登录')
      reply(400, '登录未完成。请返回 DSH 查看状态并重试。')
    } finally {
      close()
    }
  })
  function close() {
    signal.removeEventListener('abort', close)
    clearTimeout(timer)
    if (server.listening) server.close()
    server.closeIdleConnections()
  }
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  if (signal.aborted) { close(); throw new Error('登录已取消') }
  server.unref()
  host = '127.0.0.1:' + server.address().port
  redirectUri = 'http://' + host + '/auth/callback'
  const params = new URLSearchParams({
    client_id: account?.clientId || 'dynamic_agent_client',
    ext_agent_host_id: hostId, response_type: 'code', redirect_uri: redirectUri, scope, resource, state, nonce,
    code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url')
  })
  if (!account) params.set('agent_name_hint', 'DSH ChatGPT Accounts')
  if (account?.tokens && !account.tokens.scopes.includes('chatgpt.tokens.use.direct')) params.set('prompt', 'consent')
  if (account?.email) params.set('login_hint', account.email)
  if (account?.tokens?.idToken) params.set('id_token_hint', account.tokens.idToken)
  authUrl = issuer + '/api/accounts/authorize?' + params
  signal.addEventListener('abort', close, { once: true })
  timer = setTimeout(() => { report('登录超时，请重新登录'); close() }, 10 * 60 * 1000)
  timer.unref()
  // 重登时把含身份提示的 URL 留在宿主，仅在系统浏览器中转向官方授权页。
  const hasIdentityHint = params.has('login_hint') || params.has('id_token_hint')
  return { url: hasIdentityHint ? 'http://' + host + '/start/' + startToken : authUrl }
}
