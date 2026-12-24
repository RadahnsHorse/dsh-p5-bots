import { providerFault } from './errors.js'
import { protect, silent } from './host-guard.js'
import { cliIds, runtimeIds } from './homes.js'
import { authModes, cliCapabilities, isCliModelId, permissionModes } from './capabilities.js'
import { defaultProxyMode, proxyModes } from './network.js'
import { defaultTurnLimits, idleTurnOptions, maxTurnOptions } from './turn-watchdog.js'

const prefix = '/api/p5-bots/runtime'
const validId = id => typeof id === 'string' && /^[\w-]{1,100}$/.test(id)
const jsonError = (code, message, status) => Response.json({ error: { code, message } }, { status })

export function registerFetch(ctx, path, method, handler, report = silent) {
  return ctx.connection.fetch.register({
    path, methods: [method], requestBody: 'buffered',
    async fetch(request) {
      let body
      if (method === 'POST') {
        if (request.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') {
          return jsonError('invalid-content-type', '请求格式应为 JSON', 415)
        }
        try { body = await request.json() }
        catch { return jsonError('invalid-json', '请求无效', 400) }
        if (!body || Array.isArray(body) || typeof body !== 'object') {
          return jsonError('invalid-json', '请求无效', 400)
        }
      }
      try { return await handler(request, body) }
      catch (cause) {
        if (request.signal.aborted) return new Response(null, { status: 408 })
        const error = providerFault(cause)
        if (error === cause || error.code === 'runtime-failed') report(path, cause)
        return jsonError(error.code, error.message, 409)
      }
    }
  })
}

const invalid = () => jsonError('invalid-request', '参数无效', 400)

function localBrowser(request) {
  const host = request.headers.get('host')
  if (!host || !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/.test(host)) return false
  const origin = request.headers.get('origin')
  return !origin || new URL(origin).host === host
}

function validSelection(body) {
  return runtimeIds.includes(body.runtime)
    && ['provider', 'model', 'effort'].every(key =>
      body[key] === undefined || typeof body[key] === 'string' && body[key].length <= 256)
    && (body.runtime !== 'minimax' || body.botId === undefined || validId(body.botId))
    && (body.mode === undefined || ['chat', 'work'].includes(body.mode))
    && (body.authMode === undefined || authModes.includes(body.authMode))
    && (body.permission === undefined || permissionModes.includes(body.permission))
    && (body.agentPreset === undefined || body.runtime === 'dsh-agent' &&
      typeof body.agentPreset === 'string' && /^[a-z0-9][a-z0-9_./:@+-]{0,159}$/i.test(body.agentPreset))
    && (body.customModel === undefined || body.customModel === true && cliIds.includes(body.runtime) && isCliModelId(body.model))
}

const supportsApi = runtime => runtime !== 'minimax' && cliIds.includes(runtime) && cliCapabilities(runtime).auth.includes('api')

export function registerRuntimeRoutes(ctx, service, proxyMode = () => defaultProxyMode, report = silent) {
  const { accounts, runtime, snapshots, store, engine, testNetwork, turnLimits = () => defaultTurnLimits } = service
  const route = (path, method, handler) => registerFetch(ctx, prefix + path, method, handler, report)
  const settingsId = ctx.fiber?.entry?.options?.id ?? 'p5-bots'
  const readNetworkSettings = () => {
    const settings = ctx.get?.('settings')
    const entry = settings?.describe({ redactSecrets: true }).find(row => row.ns === settingsId)
    return { proxyMode: proxyMode(), ...turnLimits(), revision: entry?.revision, writable: Boolean(entry && settings.writable !== false) }
  }
  route('/network-settings', 'GET', () => Response.json(readNetworkSettings()))
  route('/save-network-settings', 'POST', async (request, body) => {
    const { proxyMode: mode, revision, maxTurnHours, idleTurnMinutes } = body
    if ((mode === undefined && maxTurnHours === undefined && idleTurnMinutes === undefined) ||
        (mode !== undefined && !proxyModes.includes(mode)) || !Number.isSafeInteger(revision) || revision < 0 ||
        (maxTurnHours !== undefined && !maxTurnOptions.includes(maxTurnHours)) ||
        (idleTurnMinutes !== undefined && !idleTurnOptions.includes(idleTurnMinutes))) return invalid()
    const patch = { ...(mode ? { proxyMode: mode } : {}), ...(maxTurnHours ? { maxTurnHours } : {}), ...(idleTurnMinutes ? { idleTurnMinutes } : {}) }
    if (!localBrowser(request)) return jsonError('local-only', '请在本机 DSH 页面修改设置', 403)
    if (!readNetworkSettings().writable) return jsonError('settings-unavailable', '宿主配置当前不可写', 409)
    try { await ctx.get('settings').update(settingsId, patch, revision) }
    catch { return jsonError('settings-conflict', '保存设置失败，请重新打开设置后再试', 409) }
    return Response.json(readNetworkSettings())
  })
  route('/network-test', 'POST', async (request, body) => {
    const mode = body.proxyMode ?? proxyMode()
    if (!proxyModes.includes(mode)) return invalid()
    if (!localBrowser(request)) return jsonError('local-only', '请在本机 DSH 页面测试连接', 403)
    return Response.json(await testNetwork(mode, request.signal))
  })
  route('/models', 'GET', async request => {
    const query = new URL(request.url).searchParams
    const id = query.get('runtime')
    const authMode = query.get('authMode') ?? undefined
    if (!runtimeIds.includes(id) || authMode && !authModes.includes(authMode)) return invalid()
    const botId = query.get('botId') ?? undefined
    if (botId !== undefined && !validId(botId)) return invalid()
    if (id === 'minimax' && !localBrowser(request)) return jsonError('local-only', '请在本机 DSH 页面查看型号', 403)
    const model = id === 'pi' ? query.get('model') ?? undefined : undefined
    if (model !== undefined && !isCliModelId(model)) return invalid()
    return Response.json(await accounts.models(id, query.get('provider'), request.signal, authMode, {
      fresh: query.get('fresh') === '1', botId, ...(model ? { model } : {})
    }),
      { headers: { 'Cache-Control': 'no-store' } })
  })
  route('/cli-inventory', 'GET', async request => Response.json(
    await accounts.inventory(request.signal), { headers: { 'Cache-Control': 'no-store' } }
  ))
  route('/status', 'POST', async (request, body) => {
    if (!validSelection(body) || body.fresh !== undefined && typeof body.fresh !== 'boolean') return invalid()
    if (body.runtime === 'minimax' && !localBrowser(request)) return jsonError('local-only', '请在本机 DSH 页面检查认证', 403)
    // fresh is the Retry button: ignore remembered preflight results and ask the CLI again.
    const { fresh, ...selection } = body
    return Response.json(await accounts.status(selection, request.signal, { fresh: fresh === true }),
      selection.runtime === 'minimax' ? { headers: { 'Cache-Control': 'no-store' } } : undefined)
  })
  route('/api-auth', 'GET', async request => {
    const id = new URL(request.url).searchParams.get('runtime')
    if (!supportsApi(id)) return invalid()
    return Response.json(await accounts.describeApi(id), { headers: { 'Cache-Control': 'no-store' } })
  })
  route('/save-api-auth', 'POST', async (request, { runtime: id, baseUrl, apiKey = '', model = '', authHeader }) => {
    if (!supportsApi(id) || typeof baseUrl !== 'string' || baseUrl.length > 2048
      || typeof apiKey !== 'string' || apiKey.length > 4096 || typeof model !== 'string'
      || model && !isCliModelId(model)
      || authHeader !== undefined && (id !== 'claude' || !['bearer', 'x-api-key'].includes(authHeader))) return invalid()
    if (!localBrowser(request)) return jsonError('local-only', '请在本机 DSH 页面保存 API 配置', 403)
    return Response.json(await accounts.saveApi(id, { baseUrl, apiKey, model, authHeader }), { headers: { 'Cache-Control': 'no-store' } })
  })
  route('/refresh-models', 'POST', async (request, body) => {
    if (!supportsApi(body.runtime) || body.authMode !== 'api') return invalid()
    if (!localBrowser(request)) return jsonError('local-only', '请在本机 DSH 页面刷新型号', 403)
    return Response.json(await accounts.refreshApiModels(body.runtime, request.signal), { headers: { 'Cache-Control': 'no-store' } })
  })
  route('/test-connection', 'POST', async (request, body) => {
    if (!validSelection(body) || !cliIds.includes(body.runtime)) return invalid()
    if (!localBrowser(request)) return jsonError('local-only', '请在本机 DSH 页面测试连接', 403)
    return Response.json(await accounts.testConnection(body, request.signal))
  })
  route('/minimax-setup', 'POST', async (request, { botId, authMode }) => {
    if (!validId(botId) || !['oauth', 'api'].includes(authMode)) return invalid()
    if (!localBrowser(request)) return jsonError('local-only', '请在本机 DSH 页面打开终端指引', 403)
    try {
      return Response.json(await accounts.minimaxSetup({ botId, authMode }, request.signal), { headers: { 'Cache-Control': 'no-store' } })
    } catch (cause) {
      const fault = providerFault(cause)
      return jsonError(fault.code, fault.code === 'runtime-failed' ? '无法准备 MiniMax Code 终端指引' : fault.message, 409)
    }
  })
  route('/login', 'POST', async (request, { runtime: id }) => {
    if (id === 'minimax' || id === 'pi' || !cliIds.includes(id)) return invalid()
    if (!localBrowser(request)) return jsonError('login-local-only', '请在本机 DSH 页面发起登录', 403)
    return Response.json(await accounts.login(id), { status: 202 })
  })
  route('/login-status', 'GET', request => {
    const id = new URL(request.url).searchParams.get('flowId')
    const flow = id && accounts.loginStatus(id)
    return flow ? Response.json(flow) : jsonError('flow-not-found', '登录流程不存在', 404)
  })
  route('/approval', 'POST', (_request, answer) => {
    if (!validId(answer.id) || !validId(answer.turnId) || !['allow-once', 'deny'].includes(answer.decision)) return invalid()
    return runtime.answer(answer) ? Response.json({ accepted: true })
      : jsonError('approval-closed', '审批已结束或与回合不匹配', 409)
  })

  const groupRequest = request => new URL(request.url).searchParams.get('group')
  const groupExists = id => validId(id) && store.getGroup(id)
  route('/snapshot', 'GET', request => {
    const groupId = groupRequest(request)
    return groupExists(groupId) ? Response.json(snapshots.read(groupId)) : jsonError('group-not-found', '群聊不存在', 404)
  })
  route('/events', 'GET', request => {
    const groupId = groupRequest(request)
    return groupExists(groupId) ? snapshots.stream(groupId, request.signal) : jsonError('group-not-found', '群聊不存在', 404)
  })
  route('/send', 'POST', (_request, { groupId, text }) => {
    if (!groupExists(groupId) || typeof text !== 'string' || !text.trim() || text.length > 6000) return invalid()
    try { return Response.json(engine.send(groupId, text.trim())) }
    catch (error) {
      if (error.code?.startsWith('groupMention')) return jsonError(error.code, error.message, 400)
      throw error
    }
  })
  route('/stop-turn', 'POST', (_request, { groupId, turnId }) => {
    if (!groupExists(groupId) || !validId(turnId)) return invalid()
    return engine.stopTurn(groupId, turnId) ? Response.json({ stopped: true })
      : jsonError('turn-finished', '回合已经结束', 409)
  })
  route('/stop-all', 'POST', (_request, { groupId }) =>
    groupExists(groupId) ? Response.json(engine.stopAll(groupId)) : invalid())
  route('/continue', 'POST', (_request, { groupId, rootSequence }) => {
    if (!groupExists(groupId) || !Number.isSafeInteger(rootSequence) || rootSequence < 1) return invalid()
    return engine.continueChain(groupId, rootSequence) ? Response.json({ continued: true })
      : jsonError('chain-unavailable', '待续接力不存在', 409)
  })
}

export function createSnapshots({ store, journal, runtime, engine, report = silent }) {
  const subscribers = new Set()
  const encoder = new TextEncoder()
  const unsubscribe = engine.subscribe(event => {
    for (const entry of subscribers) if (event.groupId === entry.groupId) entry.changed()
  })
  function read(groupId) {
    const group = store.getGroup(groupId)
    const messages = group ? store.readMessages(groupId) : []
    const turns = group ? store.listTurns(groupId).slice(-80).map(turn => ({
      ...turn, ...(turn.status === 'running' ? { liveText: runtime.activeText(turn.operationId) ?? '' } : {})
    })) : []
    const approvals = journal.approvalsFor(turns.map(turn => turn.turnId))
    return { group, messages, turns, approvals, paused: group ? store.listPaused(groupId) : [] }
  }
  function stream(groupId, signal, project = snapshot => snapshot) {
    let entry
    let timer
    let dirty = false
    const data = new ReadableStream({
      start(controller) {
        entry = {
          groupId,
          flush: protect(report, 'runtime/snapshot', () => {
            if (!dirty || controller.desiredSize <= 0) return
            dirty = false
            controller.enqueue(encoder.encode('data: ' + JSON.stringify(project(read(groupId))) + '\n\n'))
          }),
          changed() {
            dirty = true
            timer ??= setTimeout(() => {
              timer = undefined
              entry.flush()
            }, 55)
          },
          detach() {
            signal.removeEventListener('abort', entry.close)
            clearTimeout(timer)
            subscribers.delete(entry)
          },
          close: protect(report, 'runtime/stream-close', () => {
            if (!subscribers.has(entry) && !signal.aborted) return
            entry.detach()
            controller.close()
          })
        }
        if (signal.aborted) { entry.close(); return }
        subscribers.add(entry)
        signal.addEventListener('abort', entry.close, { once: true })
        dirty = true
        entry.flush()
      },
      pull() { entry.flush() },
      cancel() { entry.detach() }
    })
    return new Response(data, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-store' } })
  }
  return { read, stream, close() {
    unsubscribe()
    for (const entry of subscribers) entry.close()
  } }
}
