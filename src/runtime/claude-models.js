import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isCliModelId } from './capabilities.js'

const modelVariables = {
  default: 'ANTHROPIC_MODEL',
  opus: 'ANTHROPIC_DEFAULT_OPUS_MODEL',
  sonnet: 'ANTHROPIC_DEFAULT_SONNET_MODEL',
  haiku: 'ANTHROPIC_DEFAULT_HAIKU_MODEL'
}
const modelKeys = new Set(Object.values(modelVariables))

function readSettings(text, rootProperty, envProperty) {
  // Visit only top-level settings and direct members of env. The caller
  // chooses which value ranges to decode; other values are skipped.
  const whitespace = /\s*/y
  const token = /"(?:[^"\\]|\\[\s\S])*"|[{}\[\],:]|[^\s{}\[\],:"]+/y
  let offset = 0
  function next() {
    whitespace.lastIndex = offset
    whitespace.test(text)
    const start = whitespace.lastIndex
    token.lastIndex = start
    if (!token.test(text)) throw new SyntaxError('Incomplete settings JSON')
    offset = token.lastIndex
    return start
  }
  function skip(start) {
    let depth = '{['.includes(text[start]) ? 1 : 0
    while (depth) {
      const kind = text[next()]
      if ('{['.includes(kind)) depth++
      if ('}]'.includes(kind)) depth--
    }
  }
  function members(start, visit) {
    if (text[start] !== '{') { skip(start); return }
    let key = next()
    if (text[key] === '}') return
    for (;;) {
      if (text[key] !== '"') throw new SyntaxError('Invalid settings key')
      const name = JSON.parse(text.slice(key, offset))
      if (text[next()] !== ':') throw new SyntaxError('Invalid settings property')
      visit(name, next())
      const separator = text[next()]
      if (separator === '}') return
      if (separator !== ',') throw new SyntaxError('Invalid settings separator')
      key = next()
    }
  }
  function property(visit, key, start) {
    if (text[start] === '"') {
      visit(key, text, start, offset)
    } else {
      visit(key)
      skip(start)
    }
  }
  members(next(), (name, start) => {
    if (name === 'env') {
      rootProperty(name)
      members(start, (key, value) => property(envProperty, key, value))
    } else property(rootProperty, name, start)
  })
}

function settingText(env) {
  const directory = env.CLAUDE_CONFIG_DIR || join(env.USERPROFILE || env.HOME || homedir(), '.claude')
  return readFileSync(join(directory, 'settings.json'), 'utf8')
}

export function claudeModelAliases(env) {
  let configured = {}
  let model
  try {
    readSettings(settingText(env),
      (key, text, start, end) => {
        if (key === 'env') configured = {}
        if (key === 'model') model = text && JSON.parse(text.slice(start, end))
      },
      (key, text, start, end) => {
        if (modelKeys.has(key)) configured[key] = text && JSON.parse(text.slice(start, end))
      })
  } catch {
    configured = {}
    model = undefined
  }
  const aliases = {}
  for (const [alias, name] of Object.entries(modelVariables)) {
    const variable = Object.keys(env).find(key => key.toUpperCase() === name)
    const id = configured[name] || (variable && env[variable]) || (alias === 'default' && model)
    if (isCliModelId(id)) aliases[alias] = id
  }
  return aliases
}

export function claudeRouteMetadata(env) {
  let endpointHost
  let protocol
  let hasBase = false
  let bearer = false
  let apiKey = false
  // Only project the hostname and which authentication settings exist.
  const hostname = /"?(https?):\/\/([a-z0-9.-]+|\[[a-f0-9:]+\])(?=(?::\d+)?(?:[\/?#"]|$))/iy
  function identify(text, start) {
    hostname.lastIndex = start
    const match = hostname.exec(text)
    protocol = match?.[1].toLowerCase()
    endpointHost = match?.[2].toLowerCase()
  }
  try {
    readSettings(settingText(env), key => {
      if (key === 'env') { endpointHost = undefined; protocol = undefined; hasBase = false; bearer = false; apiKey = false }
    }, (key, text, start, end) => {
      if (key === 'ANTHROPIC_BASE_URL') {
        hasBase = Boolean(text && end > start + 2)
        if (hasBase) identify(text, start)
      } else if (key === 'ANTHROPIC_AUTH_TOKEN') bearer = Boolean(text && end > start + 2)
      else if (key === 'ANTHROPIC_API_KEY') apiKey = Boolean(text && end > start + 2)
    })
  } catch {}
  const names = Object.keys(env)
  const base = names.find(key => key.toUpperCase() === 'ANTHROPIC_BASE_URL')
  if (!hasBase && base) {
    hasBase = true
    identify(env[base], 0)
  }
  return {
    endpointHost: endpointHost ?? (hasBase ? undefined : 'api.anthropic.com'), protocol: protocol ?? 'https',
    authHeader: bearer || names.some(key => /^ANTHROPIC_AUTH_TOKEN$/i.test(key)) ? 'Bearer'
      : apiKey || names.some(key => /^ANTHROPIC_API_KEY$/i.test(key)) ? 'x-api-key' : '未知'
  }
}
