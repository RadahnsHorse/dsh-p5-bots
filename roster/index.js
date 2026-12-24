import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { z } from 'zod'
import { botId, avatarLimit, configuration, contextLimitInput, contextSettings, documentLimit, documents, parse, portraits, presets, record, RosterError, selection } from './contracts.js'
import { botHomes } from './home.js'
import { cropAvatar } from './images.js'
import { memberContextWindow } from './context-window.js'
import { assignPortraitMap, cliCapabilities, PORTRAIT_IDS, splitSavedModel } from '../src/runtime/capabilities.js'
import { applyConfig, updateMemberConfig } from './member-config.js'
import { rosterUnit, seedStarterCrew } from './starter-crew.js'

const prefix = '/api/p5-bots/roster'
const domainSpec = defineDomain({
  ...rosterUnit,
  tables: { bots: domainTable(record) }
})

// Keep the original roster domain schema intact for 0.2.8 rollback.
const contextDomainSpec = defineDomain({
  name: 'dsh_p5_bots_roster_settings',
  version: 1,
  tables: { settings: domainTable(contextSettings) }
})

const uploadField = z.string().max(Math.ceil(avatarLimit / 3) * 4).optional()
const createRequest = configuration.extend({
  contextLimit: contextLimitInput.optional(),
  portrait: z.enum(portraits).optional(),
  preset: z.enum(presets).optional(),
  upload: uploadField
}).refine(body => !(body.upload && (body.portrait || body.preset)))
const updateRequest = configuration.extend({
  contextLimit: contextLimitInput.nullable().optional(),
  portrait: z.enum(portraits).optional(),
  upload: uploadField
}).refine(body => !(body.upload && body.portrait))
const documentName = z.enum(documents)
const documentWrite = z.object({ content: z.string(), expectedHash: z.string().regex(/^[a-f0-9]{64}$/).nullable() })
const documentHash = bytes => bytes === undefined ? null : createHash('sha256').update(bytes).digest('hex')
const modelUpdate = z.object({ previous: selection, next: selection })
const sourceFields = ['runtime', 'provider', 'mode', 'authMode']
const modelFields = ['model', 'effort', 'customModel', 'agentPreset']
const sameFields = (fields, left, right) => fields.every(key => left[key] === right[key])

async function readBytes(request, limit) {
  const tooLarge = () => new RosterError(413, '请求超过大小限制')
  // The host closes routes with unread bodies. Drain small overflows to send a 413
  // without storing excess data, and stop reading when the extra bound is reached.
  const drainLimit = limit + 64 * 1024
  if (Number(request.headers.get('content-length')) > drainLimit) throw tooLarge()
  if (!request.body) return Buffer.alloc(0)
  const reader = request.body.getReader()
  const chunks = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > drainLimit) throw tooLarge()
      if (size <= limit) chunks.push(Buffer.from(value))
    }
  } finally {
    reader.releaseLock()
  }
  if (size > limit) throw tooLarge()
  return Buffer.concat(chunks, size)
}

async function readJson(request, limit = 32 * 1024) {
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
    throw new RosterError(415, '请求格式应为 JSON')
  }
  const bytes = await readBytes(request, limit)
  try {
    return JSON.parse(bytes.toString('utf8'))
  } catch {
    throw new RosterError(400, '请求 JSON 无效')
  }
}

function avatarBytes(upload) {
  const bytes = Buffer.from(upload, 'base64')
  if (bytes.toString('base64') !== upload) throw new RosterError(400, '头像数据无效')
  return bytes
}

function asset(body, type, cacheControl = 'no-store') {
  return new Response(body, { headers: {
    'Content-Type': type,
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff'
  } })
}

async function validateSelection(accounts, selection, previous, botId) {
  const { runtime, provider, model, effort, authMode, customModel } = selection
  if (customModel && !cliCapabilities(runtime).customModel) {
    throw new RosterError(422, '该 ACP 运行时只接受它公布的型号')
  }
  if (!model || (previous?.runtime === runtime && previous.provider === provider &&
    previous.model === model && previous.effort === effort && previous.authMode === authMode &&
    previous.customModel === customModel)) return
  if (customModel && !effort) return
  const catalog = await accounts.models(runtime, provider, undefined, authMode, { botId, ...(runtime === 'pi' ? { model } : {}) })
  const entry = catalog.providers.find(item => item.id === (provider ?? runtime))
  const normalized = splitSavedModel(selection, entry?.models ?? [])
  const match = entry?.models.find(item => item.id === normalized.model && item.available !== false)
  if ((!customModel && !match) || (normalized.effort && !match?.efforts.some(item => item.id === normalized.effort))) {
    throw new RosterError(422, catalog.reason?.message ?? '所选来源、型号或思考力度已不可用')
  }
  return normalized
}

function validatePermission(config) {
  if (config.selection.runtime === 'pi' && !cliCapabilities('pi').permissions[config.permission]?.supported) {
    throw new RosterError(422, 'Pi 只支持完全权限与只读（没有沙箱或逐次审批）')
  }
}

export async function registerRoster(ctx, dshHome, { accounts, store }, { signal, own, report }) {
  const files = botHomes(dshHome)
  await seedStarterCrew(dshHome, files, signal)
  const domain = await ctx.storage.domain.open(domainSpec)
  let pending = Promise.resolve()
  own('roster-close', async () => {
    await pending
    await domain.close()
  })
  const contextDomain = await ctx.storage.domain.open(contextDomainSpec)
  own('roster-settings-close', async () => {
    await pending
    await contextDomain.close()
  })
  const settings = contextDomain.table('settings')
  const table = domain.table('bots')
  // Resolve legacy defaults on read; loading an existing roster never writes it.
  const legacyPortraits = assignPortraitMap(Array.from(table.entries(), ([, bot]) => bot))

  function serialize(operation) {
    const job = pending.then(operation)
    pending = job.catch(() => {})
    return job
  }

  function stored(id, bot) {
    if (!bot) return undefined
    if (bot.id !== id) throw new RosterError(409, '成员记录与 ID 不匹配')
    const copy = structuredClone(bot)
    if (copy.selection.runtime === 'dsh-agent') copy.selection.agentPreset ??= 'standard'
    if (copy.avatar?.kind !== 'upload' && copy.avatar?.kind !== 'portrait') {
      copy.avatar = { kind: 'portrait', id: PORTRAIT_IDS[legacyPortraits.get(id) ?? 0] }
    }
    return copy
  }
  const service = {
    async readProfile(id) {
      const [soul, memory] = await Promise.all(documents.map(name => files.read(id, name, documentLimit)))
      return { soul: soul?.toString('utf8'), memory: memory?.toString('utf8') }
    },
    getContextLimitDefault: () => settings.get('global')?.contextLimitDefault,
    listBots: () => Array.from(table.entries(), ([id, bot]) => stored(id, bot)),
    getBot: id => botId.safeParse(id).success ? stored(id, table.get(id)) : undefined
  }
  signal.throwIfAborted()
  ctx.provide('p5BotsRoster', service)

  function requireBot(query) {
    const id = parse(botId, query.get('id'), '成员 ID 无效')
    const bot = service.getBot(id)
    if (!bot) throw new RosterError(404, '成员不存在')
    return bot
  }

  function route(path, method, handle) {
    ctx.connection.fetch.register({
      path: prefix + path,
      methods: [method],
      requestBody: method === 'GET' ? 'buffered' : 'streaming',
      async fetch(request) {
        try {
          const result = await handle(request, new URL(request.url).searchParams)
          if (result instanceof Response) return result
          return Response.json(result, { headers: { 'Cache-Control': 'no-store' } })
        } catch (error) {
          if (error instanceof RosterError) return Response.json({ error: error.message }, { status: error.status })
          report('roster' + path, error)
          return Response.json({ error: '宿主无法完成名册操作' }, { status: 500 })
        }
      }
    })
  }

  route('/bots', 'GET', () => service.listBots())
  route('/context-settings', 'GET', () => settings.get('global') ?? {})
  route('/context-window', 'GET', (_request, query) => memberContextWindow(store, requireBot(query)))
  route('/write-context-settings', 'PUT', async request => {
    const config = parse(contextSettings, await readJson(request), '请输入 32–1000 之间的整数（k）')
    return serialize(async () => {
      await settings.put('global', config)
      return config
    })
  })
  route('/create', 'POST', async request => {
    const body = parse(createRequest, await readJson(request, Math.ceil(avatarLimit / 3) * 4 + 8192))
    const config = parse(configuration, body)
    validatePermission(config)
    const cropped = body.upload ? await cropAvatar(avatarBytes(body.upload)) : undefined
    config.selection = await validateSelection(accounts, config.selection) ?? config.selection
    if (config.selection.runtime === 'dsh-agent') config.selection.agentPreset ??= 'standard'
    return serialize(async () => {
      const id = randomUUID()
      const existing = service.listBots()
      const assignedIndex = assignPortraitMap([...existing, { id }]).get(id) ?? 0
      const avatar = cropped
        ? { kind: 'upload', id }
        : { kind: 'portrait', id: body.portrait ?? PORTRAIT_IDS[assignedIndex] }
      const bot = applyConfig({ id, paused: false }, config, { avatar })
      await files.write(id, 'SOUL.md', `# ${bot.name}\n\n${bot.role}\n`)
      await files.write(id, 'MEMORY.md', '')
      if (cropped) await files.write(id, 'avatar.png', cropped)
      await table.put(id, bot)
      return bot
    })
  })
  route('/bot', 'GET', (_request, query) => requireBot(query))
  route('/update', 'PATCH', async (request, query) => {
    const body = parse(updateRequest, await readJson(request, Math.ceil(avatarLimit / 3) * 4 + 8192))
    const { portrait, upload, ...config } = body
    validatePermission(config)
    const cropped = upload ? await cropAvatar(avatarBytes(upload)) : undefined
    return serialize(async () => {
      const current = requireBot(query)
      config.selection = await validateSelection(accounts, config.selection, current.selection, current.id) ?? config.selection
      if (config.selection.runtime === 'dsh-agent') config.selection.agentPreset ??= current.selection.agentPreset ?? 'standard'
      if (cropped) await files.write(current.id, 'avatar.png', cropped)
      const nextAvatar = cropped
        ? { kind: 'upload', id: current.id }
        : portrait
          ? { kind: 'portrait', id: portrait }
          : current.avatar
      return updateMemberConfig(table, current.id, config, nextAvatar)
    })
  })
  route('/model', 'PATCH', async (request, query) => {
    const { previous, next } = parse(modelUpdate, await readJson(request))
    if (!sameFields(sourceFields, previous, next)) throw new RosterError(400, '请在名册修改运行方式或来源')
    return serialize(async () => {
      const current = requireBot(query)
      if (!sameFields(sourceFields, current.selection, previous) || !sameFields(modelFields, current.selection, previous)) {
        throw new RosterError(409, '成员运行设置已更新，请重新打开面板')
      }
      const updated = await validateSelection(accounts, next, current.selection, current.id) ?? next
      if (updated.runtime === 'dsh-agent') updated.agentPreset ??= current.selection.agentPreset ?? 'standard'
      return table.update(current.id, row => ({ ...row, selection: updated }))
    })
  })
  route('/delete', 'DELETE', (_request, query) => serialize(async () => ({ deleted: await table.delete(requireBot(query).id) })))
  route('/pause', 'POST', async (request, query) => {
    const { paused } = parse(z.object({ paused: z.boolean() }), await readJson(request))
    return serialize(() => table.update(requireBot(query).id, row => ({ ...row, paused })))
  })
  route('/doc', 'GET', async (_request, query) => {
    const bot = requireBot(query)
    const name = parse(documentName, query.get('name'), '文档名称无效')
    const content = await files.read(bot.id, name, documentLimit)
    return { name, content: content?.toString('utf8') ?? '', hash: documentHash(content) }
  })
  route('/write-doc', 'PUT', async (request, query) => {
    const { content, expectedHash } = parse(documentWrite, await readJson(request, documentLimit * 6 + 128))
    if (Buffer.byteLength(content) > documentLimit) throw new RosterError(413, '文档不得超过 128 KB')
    const name = parse(documentName, query.get('name'), '文档名称无效')
    return serialize(async () => {
      const { id } = requireBot(query)
      const current = await files.read(id, name, documentLimit)
      if (documentHash(current) !== expectedHash) {
        throw new RosterError(409, '档案已在别处更新。草稿未丢失；请先复制草稿，再重新打开档案核对修改。')
      }
      await files.write(id, name, content)
      return { name, content, hash: documentHash(content) }
    })
  })
  route('/avatar-preview', 'POST', async request => {
    const cropped = await cropAvatar(await readBytes(request, avatarLimit))
    return asset(cropped, 'image/png')
  })
  route('/avatar', 'GET', async (_request, query) => {
    const bot = requireBot(query)
    const cropped = bot.avatar?.kind === 'upload' && await files.read(bot.id, 'avatar.png', avatarLimit)
    if (!cropped) throw new RosterError(404, '头像不存在')
    return asset(cropped, 'image/png')
  })
  route('/style', 'GET', async () =>
    asset(await readFile(new URL('./style.css', import.meta.url)), 'text/css; charset=utf-8'))
  route('/groups', 'GET', (_request, query) => {
    const bot = requireBot(query)
    return store.listGroups()
      .filter(group => group.kind !== 'dm' && group.members.some(member => member.id === bot.id))
      .map(({ id, name }) => ({ id, name }))
  })
}
