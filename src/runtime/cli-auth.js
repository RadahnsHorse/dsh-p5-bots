import { randomUUID } from 'node:crypto'
import { RuntimeFault } from './errors.js'

const maskedKey = '••••••••'
const recordKey = runtime => 'dsh-p5-bots/' + runtime + '-api'

function apiSettings(record) {
  if (record?.kind !== 'api-key' || !record.key) return undefined
  return {
    key: record.key,
    baseUrl: record.env?.P5_BOTS_BASE_URL,
    model: record.env?.P5_BOTS_MODEL,
    authHeader: record.env?.P5_BOTS_AUTH_HEADER ?? 'bearer',
    revision: record.env?.P5_BOTS_REVISION
  }
}

function publicSettings(settings, runtime) {
  if (!settings) return { configured: false }
  return { configured: true, keyMask: maskedKey, baseUrl: settings.baseUrl, model: settings.model,
    ...(runtime === 'claude' ? { authHeader: settings.authHeader } : {}) }
}

export function createCliAuth(credentials) {
  async function read(runtime) {
    if (!credentials) return undefined
    return apiSettings(await credentials.readRecord(recordKey(runtime)))
  }
  return {
    read,
    async describe(runtime) {
      return publicSettings(await read(runtime), runtime)
    },
    async save(runtime, { baseUrl, apiKey, model, authHeader = 'bearer' }) {
      if (!credentials) throw new RuntimeFault('credentials-unavailable', '宿主凭据库不可用')
      let target
      try { target = new URL(baseUrl) } catch {}
      if (!target || !['http:', 'https:'].includes(target.protocol) || target.username ||
        target.password || target.search || target.hash) {
        throw new RuntimeFault('configuration-invalid', '请填写无用户信息、查询串和片段的 HTTP(S) Base URL')
      }
      const trimmedKey = apiKey.trim()
      if (trimmedKey && !/^[\x21-\x7e]+$/.test(trimmedKey)) {
        throw new RuntimeFault('configuration-invalid', 'Key 不能包含空白或控制字符')
      }
      if (runtime === 'claude') target.pathname = target.pathname.replace(/\/+$/, '').replace(/\/v1$/, '')
      const record = await credentials.modifyRecord(recordKey(runtime), async current => {
        const old = apiSettings(current)
        const key = trimmedKey || old?.key
        if (!key) throw new RuntimeFault('needs-config', '请先填写 API Key')
        const url = target.href
        if (url.includes(key) || model?.includes(key)) {
          throw new RuntimeFault('configuration-invalid', '请只在 Key 字段填写凭据')
        }
        if (key === old?.key && url === old.baseUrl && (model || undefined) === old.model && authHeader === old.authHeader) return current
        return { kind: 'api-key', key, env: {
          P5_BOTS_BASE_URL: url,
          ...(model ? { P5_BOTS_MODEL: model } : {}),
          ...(runtime === 'claude' ? { P5_BOTS_AUTH_HEADER: authHeader } : {}),
          P5_BOTS_REVISION: randomUUID()
        } }
      })
      return publicSettings(apiSettings(record), runtime)
    }
  }
}

export function createRedactionStream(pattern, replacement, cutoff) {
  const replace = value => typeof value === 'string' ? value.replace(pattern, (...args) => replacement(args)) : value
  let pending = ''
  let privateCarry = 0
  let origins = []
  function pushParts(value, complete = false, order) {
    if (order !== undefined && value) {
      if (origins.at(-1)?.order === order) origins.at(-1).length += value.length
      else origins.push({ order, length: value.length })
    }
    const input = pending + value
    const end = complete ? input.length : cutoff(input, pattern)
    const boundary = Math.min(privateCarry, end)
    let privateLength = boundary
    let raw = 0
    let out = 0
    let origin = 0
    let consumed = 0
    const spans = []
    function emit(length, mask = 0) {
      const owner = origins[origin]?.order
      const start = out
      let remaining = length
      while (remaining && origin < origins.length) {
        const span = origins[origin]
        const size = Math.min(remaining, span.length - consumed)
        if (!mask) spans.push({ order: span.order, start: out, end: out + size })
        out += mask ? 0 : size
        remaining -= size
        consumed += size
        if (consumed === span.length) { origin++; consumed = 0 }
      }
      if (mask && owner !== undefined) {
        out += mask
        spans.push({ order: owner, start, end: out })
      }
    }
    const text = input.slice(0, end).replace(pattern, (...args) => {
      const match = args[0]
      const offset = args.at(-2)
      const masked = replacement(args)
      // A mask that straddles the boundary is attributed to the process side.
      if (offset < boundary) privateLength += masked.length - Math.min(match.length, boundary - offset)
      if (origins.length) {
        emit(offset - raw)
        emit(match.length, masked.length)
        raw = offset + match.length
      }
      return masked
    })
    if (origins.length) {
      // Preserve arrival order when another channel emitted while this prefix was held.
      emit(end - raw)
      origins = origins.slice(origin)
      if (consumed) origins[0].length -= consumed
    }
    pending = input.slice(end)
    privateCarry -= boundary
    return { text, privateLength, spans }
  }
  return {
    replace,
    markBoundary: () => { privateCarry = pending.length },
    pushParts,
    push: (value, complete) => pushParts(value, complete).text
  }
}

export function redactApiOutput(...keys) {
  const ordered = [...new Set(keys)].sort((a, b) => b.length - a.length)
  const pattern = new RegExp(ordered.map(key => RegExp.escape(key)).join('|'), 'g')
  const stream = createRedactionStream(pattern, () => '[已隐藏]', input => {
    let carry = Math.min(ordered[0].length - 1, input.length)
    while (carry && !ordered.some(key => key.length > carry && key.startsWith(input.slice(-carry)))) carry--
    let end = input.length - carry
    // Do not hold a suffix already consumed by a complete match.
    if (carry) for (const match of input.matchAll(pattern)) {
      if (match.index >= end) break
      end = Math.max(end, match.index + match[0].length)
    }
    return end
  })
  return { ...stream, fork: () => redactApiOutput(...ordered), withKey: key => redactApiOutput(...ordered, key) }
}

export function apiEnvironment(runtime, { key, baseUrl, model, authHeader }) {
  switch (runtime) {
    case 'claude':
      return {
        [authHeader === 'x-api-key' ? 'ANTHROPIC_API_KEY' : 'ANTHROPIC_AUTH_TOKEN']: key,
        ANTHROPIC_BASE_URL: baseUrl.replace(/\/+$/, '').replace(/\/v1$/, ''),
        ...(model ? { ANTHROPIC_MODEL: model } : {})
      }
    case 'codex':
      return { OPENAI_API_KEY: key, OPENAI_BASE_URL: baseUrl }
    case 'cursor':
      return { CURSOR_API_KEY: key, CURSOR_API_BASE_URL: baseUrl }
    default:
      throw new RuntimeFault('configuration-unsupported', '该 CLI 不支持自定义 API 凭据')
  }
}
