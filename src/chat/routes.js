import { readFile } from 'node:fs/promises'
import { silent } from '../runtime/host-guard.js'

const chatPrefix = '/api/p5-bots/chat'
// 预告信任务卡素材：只放行这三个精确文件名，其余（含任何路径穿越）一律 404。
const callingCardAssets = new Map([
  ['base.png', 'image/png'],
  ['logo.png', 'image/png'],
  ['KoreanKRSM.ttf', 'font/ttf']
])
const callingCardRoot = new URL('../../assets/calling-card/', import.meta.url)
const callingCardCache = new Map()
const jsonError = (message, status = 400, code) => Response.json(
  code ? { error: message, code } : { error: message },
  { status }
)

export function registerChatRoutes(ctx, chat, report = silent) {
  const route = (path, method, handler) => ctx.connection.fetch.register({
    path: chatPrefix + path,
    methods: [method],
    requestBody: 'buffered',
    async fetch(request) {
      try {
        return await handler(request)
      } catch (error) {
        const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 ? error.status : 500
        if (status >= 500) report('chat' + path, error)
        return jsonError(status >= 500 ? '操作失败，请查看 DSH 日志。' : error.message, status, error?.code)
      }
    }
  })

  const registerJson = (path, method, handler) => route(path, method, async request => {
    if (method === 'GET') return handler(request)
    if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/json') return jsonError('请求格式应为 JSON', 415)
    const body = await request.json().catch(() => null)
    if (!body || Array.isArray(body) || typeof body !== 'object') return jsonError('请求体无效', 400)
    return handler(body, request)
  })

  registerJson('/state', 'GET', async (request) => {
    const url = new URL(request.url, 'http://127.0.0.1')
    return Response.json(await chat.getState(url.searchParams.get('groupId')))
  })

  registerJson('/messages', 'GET', async (request) => {
    const url = new URL(request.url, 'http://127.0.0.1')
    const groupId = url.searchParams.get('groupId')
    const beforeRaw = url.searchParams.get('before')
    const limitRaw = url.searchParams.get('limit')
    const before = beforeRaw ? Number(beforeRaw) : Infinity
    const limit = limitRaw ? Number(limitRaw) : 20
    return Response.json(chat.readOlderMessages(groupId, before, limit))
  })

  registerJson('/turn-process', 'GET', request => {
    const params = new URL(request.url, 'http://127.0.0.1').searchParams
    return Response.json(chat.readTurnProcess(params.get('groupId'), params.get('operationId')), {
      headers: { 'Cache-Control': 'no-store' }
    })
  })

  route('/stream', 'GET', request => {
    const url = new URL(request.url, 'http://127.0.0.1')
    return chat.stream(request.signal, url.searchParams.get('groupId'))
  })

  registerJson('/groups', 'POST', async (body) => {
    const group = await chat.configureGroup(body)
    return Response.json({ group, state: await chat.getState(group.id) })
  })

  registerJson('/sidebar-order', 'POST', async ({ listKey, ids }) => {
    return Response.json({ sidebarOrder: chat.saveSidebarOrder(listKey, ids) })
  })

  registerJson('/groups/delete', 'POST', async ({ groupId }) => {
    const receipt = await chat.deleteGroup(groupId)
    return Response.json({ ...receipt, state: await chat.getState() })
  })

  registerJson('/open-dm', 'POST', async ({ botId }) => {
    const group = await chat.openDm(botId)
    return Response.json({ group, state: await chat.getState(group.id) })
  })

  registerJson('/skills', 'GET', async (request) => {
    const url = new URL(request.url, 'http://127.0.0.1')
    return Response.json(await chat.listSkills(url.searchParams.get('groupId'), url.searchParams.get('botId'), {
      fresh: url.searchParams.get('fresh') === '1'
    }))
  })

  registerJson('/send', 'POST', async (body) => {
    const message = await chat.sendMessage(body)
    return Response.json({ message })
  })

  if (chat.tasks) {
    registerJson('/tasks/detail', 'GET', request => {
      const params = new URL(request.url, 'http://127.0.0.1').searchParams
      return Response.json(chat.tasks.detail(params.get('groupId'), Number(params.get('number'))))
    })
    registerJson('/effort-override', 'POST', ({ groupId, botId, effort }) => {
      if (!chat.tasks?.setManualEffort) return jsonError('任务服务未启用', 404)
      return Response.json(chat.tasks.setManualEffort(groupId, botId, effort))
    })
    registerJson('/tasks/action', 'POST', async ({ groupId, ...action }) => {
      if (typeof groupId !== 'string' || !groupId.trim()) return jsonError('群聊 ID 无效')
      await chat.tasks.prepare?.(groupId, action)
      return Response.json(chat.tasks.call(groupId, action))
    })
  }

  registerJson('/retry', 'POST', async ({ groupId, operationId }) => Response.json({ turn: chat.retryTurn(groupId, operationId) }))

  registerJson('/stop-all', 'POST', async ({ groupId }) => Response.json(chat.stopAll(groupId)))

  registerJson('/stop-bot', 'POST', async ({ groupId, botId }) => Response.json(chat.stopBot(groupId, botId)))

  registerJson('/cancel-queued', 'POST', async ({ groupId }) => Response.json(chat.cancelQueued(groupId)))

  registerJson('/rotate-session', 'POST', ({ groupId, botId, mode }) => Response.json(chat.rotateSession(groupId, botId, mode)))

  registerJson('/restore-session', 'POST', ({ groupId, botId, sessionId }) =>
    Response.json(chat.restoreSession(groupId, botId, sessionId)))

  registerJson('/continue', 'POST', async ({ groupId, rootSequence }) => Response.json(chat.continueChain(groupId, rootSequence)))

  registerJson('/approve', 'POST', async (body) => Response.json(chat.answerApproval(body)))

  registerJson('/attachments', 'POST', async (body) => Response.json({ attachment: chat.saveAttachment(body) }))

  route('/attachment', 'GET', request => {
    const id = new URL(request.url, 'http://127.0.0.1').searchParams.get('id')
    const file = id ? chat.readAttachment(id) : null
    if (!file) return jsonError('附件不存在', 404)
    return new Response(file.buffer, { headers: {
      'Content-Type': file.imageMime ?? 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      ...(file.imageMime ? {} : { 'Content-Disposition': 'attachment' }),
      'Cache-Control': 'private, max-age=3600'
    } })
  })

  route('/calling-card-asset', 'GET', async request => {
    const name = new URL(request.url, 'http://127.0.0.1').searchParams.get('name') ?? ''
    const type = callingCardAssets.get(name)
    if (!type) return jsonError('素材不存在', 404)
    let body = callingCardCache.get(name)
    if (!body) {
      body = await readFile(new URL(name, callingCardRoot))
      callingCardCache.set(name, body)
    }
    return new Response(body, { headers: {
      'Content-Type': type,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'public, max-age=31536000, immutable'
    } })
  })

  // Demo-only endpoint strictly gated by P5_BOTS_CHAT_DEMO=1 (never exposed in production UI)
  if (chat.seedDemoShowcase) {
    registerJson('/demo/showcase', 'POST', async ({ groupId }) => Response.json(await chat.seedDemoShowcase(groupId)))
  }
}
