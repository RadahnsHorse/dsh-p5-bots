import http from 'node:http'
import https from 'node:https'
import { isCliModelId } from './capabilities.js'
import { modelRow } from './models.js'

export async function listApiModels(runtime, { baseUrl, key, authHeader }, env, signal) {
  const limit = AbortSignal.any([signal, AbortSignal.timeout(6_000)].filter(Boolean))
  let agent
  try {
    const endpoint = new URL(baseUrl)
    endpoint.pathname = endpoint.pathname.replace(/\/+$/, '').replace(/\/v1$/, '') + '/v1/models'
    const headers = authHeader === 'x-api-key' && runtime === 'claude'
      ? { 'x-api-key': key } : { authorization: 'Bearer ' + key }
    if (runtime === 'claude') headers['anthropic-version'] = '2023-06-01'
    const transport = endpoint.protocol === 'https:' ? https : http
    agent = new transport.Agent({ proxyEnv: env })
    const response = await new Promise((resolve, reject) => {
      const request = transport.get(endpoint, { agent, headers, signal: limit }, resolve)
      request.once('error', reject)
    })
    if (response.statusCode !== 200) {
      response.destroy()
      return []
    }
    const chunks = []
    let size = 0
    for await (const chunk of response) {
      size += chunk.byteLength
      if (size > 512 * 1024) return []
      chunks.push(chunk)
    }
    const result = JSON.parse(Buffer.concat(chunks, size).toString('utf8'))
    if (!Array.isArray(result?.data)) return []
    const models = new Map()
    for (const item of result.data) {
      if (!isCliModelId(item?.id) || item.id.includes(key) || models.has(item.id)) continue
      const label = typeof item.display_name === 'string' && !item.display_name.includes(key)
        ? item.display_name.trim().slice(0, 160) : ''
      models.set(item.id, { ...modelRow(item.id, label || item.id), customModel: true })
      if (models.size === 200) break
    }
    return [...models.values()]
  } catch {
    signal?.throwIfAborted()
    return []
  } finally {
    agent?.destroy()
  }
}
