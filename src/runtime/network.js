import { execFile } from 'node:child_process'
import { Agent, request } from 'node:https'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { RuntimeFault } from './errors.js'

export const defaultProxyMode = 'system'
export const proxyModes = [defaultProxyMode, 'domain-direct']
const chatGptEndpoint = new URL('https://chatgpt.com/backend-api/codex/responses')
const bypassDomains = ['chatgpt.com', 'auth.openai.com']
const execute = promisify(execFile)

const envValue = (env, name) => Object.keys(env)
  .find(key => key.toUpperCase() === name && env[key]?.trim())

export function childProxyEnvironment(env, mode = defaultProxyMode, system = {}) {
  const output = { ...env }
  const explicitAll = envValue(env, 'ALL_PROXY')
  const aliases = Object.keys(env).filter(key => /^no_proxy$/i.test(key))
  const entries = aliases.flatMap(key => env[key].split(/[\s,]+/u).filter(Boolean))
  let systemUsed = false
  for (const [name, value] of [['HTTPS_PROXY', system.https], ['HTTP_PROXY', system.http]]) {
    if (!envValue(env, name) && (explicitAll || value)) {
      const key = Object.keys(env).find(key => key.toUpperCase() === name) ?? name
      output[key] = explicitAll ? env[explicitAll] : value
      systemUsed ||= !explicitAll
    }
  }
  if (systemUsed) entries.push(...(system.bypass ?? []))
  if (mode === 'domain-direct') entries.push(...bypassDomains)
  if (entries.length && (systemUsed || mode === 'domain-direct')) {
    const bypass = [...new Set(entries)].join(',')
    for (const key of [...aliases, 'NO_PROXY']) output[key] = bypass
  }
  return output
}

export function proxyRoute(env, hostname, protocol = 'https') {
  if (!hostname) return '未知'
  const name = hostname.toLowerCase()
  const bypass = Object.keys(env).filter(key => /^no_proxy$/i.test(key))
    .flatMap(key => env[key].split(/[\s,]+/u)).some(part => {
      if (part === '*') return true
      const host = part.toLowerCase().replace(/^\*?\./u, '').replace(/:(?:443|80)$/u, '')
      return host && (name === host || name.endsWith('.' + host))
    })
  return !bypass && [protocol === 'http' ? 'HTTP_PROXY' : 'HTTPS_PROXY', 'ALL_PROXY'].some(key => envValue(env, key)) ? '代理' : '直连'
}

function normalizeProxy(value) {
  if (!value?.trim()) return
  try {
    const url = new URL(value.includes('://') ? value : 'http://' + value)
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.href
  } catch {}
}

function bypassed(value = '') {
  return value.split(/[\s,]+/u).some(part => {
    if (part === '*') return true
    const [, host, port] = /^\.?([^:]+)(?::(\d+))?$/.exec(part.toLowerCase()) ?? []
    return host && (!port || port === '443') &&
      (chatGptEndpoint.hostname === host || chatGptEndpoint.hostname.endsWith('.' + host))
  })
}

export async function windowsProxySettings(signal) {
  if (process.platform !== 'win32') return {}
  const command = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe')
  const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
  try {
    const { stdout } = await execute(command, ['query', key], { signal, windowsHide: true, encoding: 'utf8' })
    if (!/^\s*ProxyEnable\s+REG_DWORD\s+0x1\b/im.test(stdout)) return {}
    const spec = /^\s*ProxyServer\s+REG_\w+\s+(.+)$/im.exec(stdout)?.[1]
    const entries = spec?.split(';').map(part => part.trim()) ?? []
    const common = entries.find(part => !part.includes('='))
    const forScheme = scheme => normalizeProxy(entries.find(part => part.toLowerCase().startsWith(scheme + '='))
      ?.split('=').slice(1).join('=') ?? common)
    const bypass = /^\s*ProxyOverride\s+REG_\w+\s+(.+)$/im.exec(stdout)?.[1]?.trim().split(/[;\s]+/u) ?? []
    return { https: forScheme('https') ?? forScheme('http'), http: forScheme('http'),
      bypass: ['localhost', '127.0.0.1', '[::1]', ...bypass
        .filter(value => value && !value.startsWith('<')).map(value => value.replace(/^\*\./u, '.'))] }
  } catch (error) {
    signal?.throwIfAborted()
    if (error.name === 'AbortError') throw error
    return {}
  }
}

async function resolveProbeRoute(mode, env, signal) {
  if (mode === 'domain-direct') return { route: 'direct' }
  const dedicated = env.DSH_CODEX_SSE_PROXY?.trim()
  if (dedicated) {
    const proxy = normalizeProxy(dedicated)
    return { route: 'model-proxy', proxy, invalid: !proxy }
  }
  if (bypassed(env.NO_PROXY ?? env.no_proxy)) return { route: 'bypass' }
  const proxy = normalizeProxy(env.HTTPS_PROXY ?? env.https_proxy ?? env.ALL_PROXY ?? env.all_proxy)
  if (proxy) return { route: 'environment', proxy }
  const { https, bypass } = await windowsProxySettings(signal)
  if (bypassed(bypass?.join(','))) return { route: 'bypass' }
  return https ? { route: 'system', proxy: https } : { route: 'direct' }
}

async function head(proxy, signal) {
  const agent = new Agent(proxy ? { proxyEnv: { HTTPS_PROXY: proxy } } : {})
  try {
    return await new Promise((resolve, reject) => {
      const req = request(chatGptEndpoint, { method: 'HEAD', agent, signal }, response => {
        response.resume()
        resolve(response.statusCode)
      })
      req.once('error', reject)
      req.end()
    })
  } finally {
    agent.destroy()
  }
}

export async function probeChatGpt(mode = defaultProxyMode, env = process.env) {
  const signal = AbortSignal.timeout(9_000)
  let route
  try {
    const selected = await resolveProbeRoute(mode, env, signal)
    route = selected.route
    if (selected.invalid) return { mode, route, reachable: false, code: 'invalid-model-proxy' }
    const httpStatus = await head(selected.proxy, signal)
    return { mode, route, reachable: httpStatus >= 200 && httpStatus < 500 && httpStatus !== 407, httpStatus }
  } catch (error) {
    const failure = /^[A-Z0-9_]{2,50}$/.test(error.code ?? '') ? error.code : 'network'
    return { mode, route, reachable: false, code: signal.aborted ? 'timeout' : failure }
  }
}

export function probeInChild(jobs, root, mode, signal) {
  const passthrough = /^(?:https?_proxy|all_proxy|no_proxy|dsh_codex_sse_proxy|systemroot|windir|path|temp|tmp|userprofile|ssl_cert_file|node_extra_ca_certs)$/iu
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => passthrough.test(key)))
  return jobs.capture(process.execPath, [fileURLToPath(import.meta.url), mode], {
    cwd: root, env: { ...childProxyEnvironment(env, mode), ELECTRON_RUN_AS_NODE: '1' }
  }, { signal }).then(({ code, output }) => {
    const result = output.split(/\r?\n/).find(line => line.startsWith('{"mode":'))
    if (code !== 0 || !result) throw new RuntimeFault('network-probe-failed', '连接测试子进程未返回结果')
    return JSON.parse(result)
  })
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const mode = process.argv[2] ?? defaultProxyMode
  if (!proxyModes.includes(mode)) throw new Error('Unsupported proxy mode')
  console.log(JSON.stringify(await probeChatGpt(mode)))
}
