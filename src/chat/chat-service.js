import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { extname, join, resolve, win32 } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { GroupEngine, MentionError, SqliteStore } from '../engine/index.js'
import { handoffReader, handoffWriter } from '../engine/handoff.js'
import { ownerCommandTarget } from '../engine/mentions.js'
import { assignPortraitMap, isToolFailure, toolCategory } from '../runtime/capabilities.js'
import { commandText, parseCliCommand, unsupportedCliCommands } from '../runtime/cli-commands.js'
import { availableDshSkill, isDshRuntime } from '../runtime/dsh-slash.js'
import { workspaceDir } from '../runtime/host.js'
import { clearChatSessionHistory } from '../runtime/journal.js'
import { detectedImageMime } from '../runtime/turn-attachments.js'
import { protect, silent } from '../runtime/host-guard.js'
import { normalizeRosterBot } from './roster-defaults.js'
import { chooseTurnEffort } from '../runtime/task-effort.js'
import { createTasks } from './tasks.js'
import { processEntries, turnDetails, upgradeTurnMeta } from './turn-meta.js'

const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024
const PAGE_SIZE = 40

const MIME_MAP = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.json': 'application/json; charset=utf-8'
}

function safeAttachmentName(name) {
  return win32.basename(name).replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 160) || '附件'
}

function safeAttachmentMime(mime, ext) {
  const type = typeof mime === 'string' ? mime.split(';', 1)[0].trim().toLowerCase() : ''
  return /^[a-z0-9!#$&^_.+-]{1,60}\/[a-z0-9!#$&^_.+-]{1,60}$/.test(type)
    ? type : (MIME_MAP[ext] ?? 'application/octet-stream')
}

function summarizeSettledTools(tools) {
  const list = Array.isArray(tools) ? tools : []
  if (!list.length) return { count: 0, text: ' ✓', failed: false }
  const finished = { command: 0, read: 0, write: 0, other: 0 }
  let failures = 0
  for (const tool of list) {
    const count = tool.fileCount ?? 1
    finished[toolCategory(tool.name, tool.kind)] += count
    if (isToolFailure(tool.status)) failures++
  }
  const parts = [
    finished.command && `已运行 ${finished.command} 条命令`,
    finished.read && `已读取 ${finished.read} 个文件`,
    finished.write && `已修改 ${finished.write} 个文件`,
    finished.other && `调用了 ${finished.other} 个工具`
  ].filter(Boolean).join(' 和 ')
  const suffix = failures ? ` · ${failures} 个失败` : ' ✓'
  return { count: list.length, text: parts + suffix, failed: failures > 0 }
}

function trimClosedTask(task) {
  if (!task || (task.status !== 'done' && task.status !== 'cancelled')) return task
  const { description, doneMeans, latestProgress, ...summary } = task
  return { ...summary, partial: true }
}

function createMetaTables(db) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS p5_chat_turn_meta (
      operation_id TEXT PRIMARY KEY,
      started_at INTEGER,
      ended_at INTEGER,
      tools_json TEXT NOT NULL DEFAULT '[]',
      reasoning TEXT,
      reasoning_form TEXT,
      process TEXT
    );
    CREATE TABLE IF NOT EXISTS p5_chat_handoffs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      group_id TEXT NOT NULL,
      root_sequence INTEGER NOT NULL,
      message_sequence INTEGER NOT NULL,
      source_bot_id TEXT NOT NULL,
      target_bot_ids_json TEXT NOT NULL,
      hop INTEGER NOT NULL,
      used INTEGER NOT NULL,
      max_hops INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS p5_chat_handoffs_group_idx
      ON p5_chat_handoffs (group_id, message_sequence, id);
    CREATE TABLE IF NOT EXISTS p5_chat_attachments (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL,
      message_sequence INTEGER,
      name TEXT NOT NULL,
      mime TEXT NOT NULL,
      size INTEGER NOT NULL,
      is_image INTEGER NOT NULL,
      rel_path TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS p5_chat_attachments_msg_idx
      ON p5_chat_attachments (group_id, message_sequence);
    CREATE TABLE IF NOT EXISTS p5_chat_attachment_cleanup (
      rel_path TEXT PRIMARY KEY
    );
    CREATE TABLE IF NOT EXISTS p5_sidebar_order (
      list_key TEXT PRIMARY KEY,
      ids_json TEXT NOT NULL
    );
  `)
}

export function createChatService({
  dshHome,
  store: injectedStore,
  runtime: injectedRuntime,
  engine: injectedEngine,
  tasks: injectedTasks,
  rosterService,
  skills,
  cliCommands,
  demo,
  report = silent
}) {
  const root = dshHome ? join(dshHome, 'storages', 'dsh-p5-bots') : null
  const attachDir = root ? resolve(root, 'attachments') : null
  if (root) mkdirSync(root, { recursive: true })
  if (attachDir) mkdirSync(attachDir, { recursive: true })

  const store = injectedStore ?? SqliteStore.fromDshHome(dshHome)
  const storeDb = store.database
  // Conversation metadata and engine history share the same deletion transaction.
  const metaDb = storeDb ?? new DatabaseSync(':memory:')
  createMetaTables(metaDb)
  upgradeTurnMeta(metaDb)

  const stmtUpsertTurnMeta = metaDb.prepare(`
    INSERT INTO p5_chat_turn_meta (operation_id, started_at, ended_at, tools_json)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(operation_id) DO UPDATE SET
      started_at = COALESCE(excluded.started_at, p5_chat_turn_meta.started_at),
      ended_at = COALESCE(excluded.ended_at, p5_chat_turn_meta.ended_at),
      tools_json = excluded.tools_json
  `)
  const stmtGetTurnMeta = metaDb.prepare('SELECT operation_id, started_at, ended_at, tools_json FROM p5_chat_turn_meta WHERE operation_id = ?')
  const stmtListTurnMetaByOps = metaDb.prepare(`
    SELECT operation_id, started_at, ended_at, tools_json
    FROM p5_chat_turn_meta
    WHERE operation_id IN (SELECT value FROM json_each(?))
  `)
  const stmtSaveTurnDetails = metaDb.prepare(`
    INSERT INTO p5_chat_turn_meta (operation_id, ended_at, reasoning, reasoning_form, process, process_trace)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(operation_id) DO UPDATE SET
      ended_at = excluded.ended_at,
      reasoning = excluded.reasoning,
      reasoning_form = excluded.reasoning_form,
      process = excluded.process,
      process_trace = excluded.process_trace
  `)
  const stmtGetProcess = metaDb.prepare(`
    SELECT reasoning, reasoning_form, process, process_trace, tools_json FROM p5_chat_turn_meta WHERE operation_id = ?
  `)
  const stmtAddHandoff = metaDb.prepare(`
    INSERT INTO p5_chat_handoffs (group_id, root_sequence, message_sequence, source_bot_id, target_bot_ids_json, hop, used, max_hops)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const stmtListHandoffsBySeqs = metaDb.prepare(`
    SELECT id, group_id, root_sequence, message_sequence, source_bot_id, target_bot_ids_json, hop, used, max_hops
    FROM p5_chat_handoffs
    WHERE group_id = ? AND message_sequence IN (SELECT value FROM json_each(?))
    ORDER BY message_sequence ASC, id ASC
  `)
  const stmtInsertAttachment = metaDb.prepare(`
    INSERT INTO p5_chat_attachments (id, group_id, message_sequence, name, mime, size, is_image, rel_path, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const stmtBindAttachment = metaDb.prepare('UPDATE p5_chat_attachments SET message_sequence = ? WHERE id = ? AND group_id = ? AND message_sequence IS NULL')
  const stmtGetAttachment = metaDb.prepare('SELECT * FROM p5_chat_attachments WHERE id = ?')
  const stmtTurnAttachments = metaDb.prepare('SELECT * FROM p5_chat_attachments WHERE group_id = ? AND message_sequence = ? ORDER BY rowid')
  const stmtListGroupAttachmentsBySeqs = metaDb.prepare(`
    SELECT * FROM p5_chat_attachments
    WHERE group_id = ? AND message_sequence IN (SELECT value FROM json_each(?))
    ORDER BY created_at ASC
  `)
  const stmtDeleteTurnMeta = metaDb.prepare('DELETE FROM p5_chat_turn_meta WHERE operation_id = ?')
  const stmtDeleteHandoffs = metaDb.prepare('DELETE FROM p5_chat_handoffs WHERE group_id = ?')
  const stmtDeleteAttachments = metaDb.prepare('DELETE FROM p5_chat_attachments WHERE group_id = ? RETURNING rel_path')
  const stmtQueueAttachmentCleanup = metaDb.prepare('INSERT OR IGNORE INTO p5_chat_attachment_cleanup VALUES (?)')
  const stmtPendingAttachmentCleanup = metaDb.prepare('SELECT rel_path FROM p5_chat_attachment_cleanup')
  const stmtFinishAttachmentCleanup = metaDb.prepare('DELETE FROM p5_chat_attachment_cleanup WHERE rel_path = ?')
  const stmtListSidebarOrder = metaDb.prepare('SELECT list_key, ids_json FROM p5_sidebar_order')
  const stmtSaveSidebarOrder = metaDb.prepare(`
    INSERT INTO p5_sidebar_order (list_key, ids_json) VALUES (?, ?)
    ON CONFLICT(list_key) DO UPDATE SET ids_json = excluded.ids_json
  `)

  const liveTurns = new Map() // operationId -> { text, tools: Map, startedAt, endedAt }
  const approvals = new Map() // approvalId -> approval object
  const subscribers = new Set()
  const streamInstance = randomUUID()
  let pendingTextBroadcast = null
  const dirtyTextOps = new Map() // operationId -> latest turn-text event

  const onApprovalChange = (approval) => {
    if (!approval?.id || approval.state === 'auto-allowed') return
    if (approval.state !== 'pending') {
      const groupId = approval.groupId ?? approvals.get(approval.id)?.groupId
      approvals.delete(approval.id)
      if (groupId) broadcast('approval', approval.groupId ? approval : { ...approval, groupId })
      return
    }
    const groupId = approval.groupId ?? engine.activeLanes().find(lane => lane.turnId === approval.turnId)?.groupId
    if (!groupId) return
    const next = approval.groupId === groupId ? approval : { ...approval, groupId }
    approvals.set(next.id, next)
    broadcast('approval', next)
  }

  const runtime = injectedRuntime ?? demo?.createRuntime(onApprovalChange)
  if (!runtime) throw new Error('The chat service requires a BotRuntime')
  const engine = injectedEngine ?? new GroupEngine({
    store, runtime, ...(root ? { writeHandoff: handoffWriter(root), readHandoff: handoffReader(root) } : {})
  })
  const demoEffort = {
    levels: [{ id: 'low', label: '低' }, { id: 'medium', label: '中' }, { id: 'high', label: '高' }],
    defaultEffort: 'medium', cap: 'high'
  }
  const tasks = injectedTasks ?? (storeDb && createTasks({
    store, recordActivity: engine.recordTaskActivity.bind(engine),
    ...(demo ? { memberPolicy: () => demoEffort } : {})
  }))
  engine.setTaskReader(tasks?.list, tasks?.opening)
  if (demo && tasks && typeof runtime.useTurnEffort === 'function') {
    runtime.useTurnEffort((botId, groupId) => chooseTurnEffort({
      selection: { runtime: 'cursor', mode: 'work', model: 'demo', effort: demoEffort.defaultEffort },
      levels: demoEffort.levels, defaultEffort: demoEffort.defaultEffort, cap: demoEffort.cap,
      tasks: tasks.openEfforts(groupId, botId), manual: tasks.manualEffort(groupId, botId)
    }))
  }
  const detachTurnMeta = engine.setTurnMetaWriter((operationId, event) => {
    const { reasoning, reasoningForm, process, traceJson } = turnDetails(event)
    if (reasoning !== null || process !== null || traceJson !== null) {
      stmtSaveTurnDetails.run(operationId, Date.now(), reasoning, reasoningForm, process, traceJson)
    }
  })
  engine.setAttachmentReader(readTurnAttachments)
  protect(report, 'attachment/cleanup', cleanDeletedAttachments)()

  function attachmentPath(relative) {
    if (!attachDir || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?:\.[a-z0-9.]{1,11})?$/i.test(relative)) return null
    return join(attachDir, relative)
  }

  function existingAttachmentPath(relative) {
    const path = attachmentPath(relative)
    if (!path) return null
    try {
      if (lstatSync(path).isFile() && realpathSync(path) === path) return path
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    return null
  }

  function readTurnAttachments(groupId, sequence) {
    return stmtTurnAttachments.all(groupId, sequence).map(row => ({
      name: safeAttachmentName(row.name),
      mime: safeAttachmentMime(row.mime, extname(row.name).toLowerCase()),
      size: row.size,
      path: attachmentPath(row.rel_path)
    }))
  }

  function cleanDeletedAttachments() {
    if (!attachDir || realpathSync(attachDir) !== attachDir) return
    for (const { rel_path } of stmtPendingAttachmentCleanup.all()) {
      const path = attachmentPath(rel_path)
      try {
        if (path) rmSync(path, { force: true })
        stmtFinishAttachmentCleanup.run(rel_path)
      } catch {
        // Keep a durable cleanup entry if the file is locked or the host is interrupted.
      }
    }
  }

  function broadcast(eventName, payload) {
    const chunk = `data: ${JSON.stringify({ type: eventName, payload })}\n\n`
    for (const sub of subscribers) sub.send(chunk)
  }

  function flushTextBroadcast() {
    pendingTextBroadcast = null
    if (dirtyTextOps.size === 0) return
    const batch = [...dirtyTextOps.values()]
    dirtyTextOps.clear()
    broadcast('text-batch', { items: batch })
  }

  function ensureLive(operationId) {
    let entry = liveTurns.get(operationId)
    if (!entry) {
      const saved = stmtGetTurnMeta.get(operationId)
      const tools = new Map()
      if (saved?.tools_json) {
        for (const item of JSON.parse(saved.tools_json)) tools.set(item.callId, item)
      }
      entry = {
        text: '',
        textRevision: 0,
        tools,
        startedAt: saved?.started_at ?? null,
        endedAt: saved?.ended_at ?? null
      }
      liveTurns.set(operationId, entry)
    }
    return entry
  }

  function persistTurnMeta(operationId, entry) {
    stmtUpsertTurnMeta.run(
      operationId,
      entry.startedAt,
      entry.endedAt,
      JSON.stringify([...entry.tools.values()])
    )
  }

  const unsubscribe = engine.subscribe((event) => {
    if (event.privateHandoff && event.type !== 'approval') {
      if (event.type === 'turn-ended') {
        for (const [id, approval] of approvals) {
          if (approval.turnId === event.turnId || approval.operationId === event.operationId) {
            approvals.delete(id)
            broadcast('approval', { ...approval, state: 'withdrawn' })
          }
        }
      }
      return
    }
    if (event.type === 'turn-started') {
      const entry = ensureLive(event.operationId)
      entry.text = ''
      entry.startedAt ??= Date.now()
      persistTurnMeta(event.operationId, entry)
      broadcast('engine', { ...event, startedAt: entry.startedAt })
      return
    }
    if (event.type === 'turn-text') {
      const entry = ensureLive(event.operationId)
      entry.text = event.text
      dirtyTextOps.set(event.operationId, {
        groupId: event.groupId,
        operationId: event.operationId,
        botId: event.botId,
        text: event.text,
        revision: ++entry.textRevision
      })
      if (!pendingTextBroadcast) pendingTextBroadcast = setTimeout(protect(report, 'chat/text-broadcast', flushTextBroadcast), 28)
      return
    }
    if (event.type === 'tool') {
      const entry = ensureLive(event.operationId)
      const tool = event.data ?? {}
      const callId = tool.callId ?? tool.id ?? randomUUID()
      const prev = entry.tools.get(callId)
      const autoAllowed = Boolean(tool.autoAllowed || prev?.autoAllowed)
      const permissionLabel = tool.permissionLabel ?? prev?.permissionLabel ?? ''
      const rawStatus = tool.status ?? tool.state ?? 'running'
      const kind = tool.kind ?? prev?.kind
      const fileCount = tool.fileCount ?? prev?.fileCount
      entry.tools.set(callId, {
        callId,
        name: tool.name ?? tool.tool ?? prev?.name ?? 'tool',
        detail: tool.detail || prev?.detail || '',
        status: autoAllowed && rawStatus === 'running' ? 'auto-allowed' : rawStatus,
        ...(kind ? { kind } : {}),
        ...(Number.isSafeInteger(fileCount) && fileCount > 0 ? { fileCount } : {}),
        ...(autoAllowed ? { autoAllowed: true, permissionLabel } : {}),
        elapsedMs: tool.elapsedMs ?? prev?.elapsedMs ?? null
      })
      persistTurnMeta(event.operationId, entry)
      broadcast('engine', { ...event, tools: [...entry.tools.values()] })
      return
    }
    if (event.type === 'approval') {
      const data = event.data
      if (data?.state === 'auto-allowed') return
      if (data?.id) onApprovalChange({ ...data, groupId: event.groupId, operationId: event.operationId })
      broadcast('engine', event)
      return
    }
    if (event.type === 'turn-ended') {
      flushTextBroadcast()
      const entry = ensureLive(event.operationId)
      entry.endedAt = Date.now()
      persistTurnMeta(event.operationId, entry)
      for (const [id, appr] of [...approvals.entries()]) {
        if (appr.turnId === event.turnId || appr.operationId === event.operationId) {
          approvals.delete(id)
          broadcast('approval', { ...appr, state: 'withdrawn' })
        }
      }
      broadcast('engine', { ...event, endedAt: entry.endedAt, startedAt: entry.startedAt, tools: [...entry.tools.values()] })
      return
    }
    if (event.type === 'handoff') {
      stmtAddHandoff.run(
        event.groupId,
        event.rootSequence,
        event.messageSequence,
        event.botId,
        JSON.stringify(event.targetBotIds),
        event.hop,
        event.used,
        event.maxHops
      )
      broadcast('engine', event)
      return
    }
    if (event.type === 'stopped') {
      flushTextBroadcast()
      for (const [id, appr] of [...approvals.entries()]) {
        if (appr.groupId === event.groupId) {
          approvals.delete(id)
          broadcast('approval', { ...appr, state: 'withdrawn' })
        }
      }
      broadcast('engine', event)
      return
    }
    broadcast('engine', event)
    if (event.type === 'group-deleted') {
      for (const sub of subscribers) sub.snapshot()
    }
  })

  let activeRosterService = rosterService
  async function listBots() {
    const list = activeRosterService?.listBots ? await activeRosterService.listBots() : demo?.bots
    const raw = Array.isArray(list) ? list : []
    const map = assignPortraitMap(raw)
    return raw.map(bot => normalizeRosterBot(bot, map.get(bot.id)))
  }

  let demoGroupsInitialized = false
  function listGroups() {
    const existing = store.listGroups()
    if (!demo || demoGroupsInitialized) return existing
    demoGroupsInitialized = true
    return existing.length > 0 ? existing : demo.groups.map((group) => engine.configureGroup(group))
  }

  function readMetaForOps(operationIds) {
    const map = new Map()
    if (!operationIds.length) return map
    for (const row of stmtListTurnMetaByOps.all(JSON.stringify(operationIds))) {
      map.set(row.operation_id, {
        startedAt: row.started_at,
        endedAt: row.ended_at,
        tools: JSON.parse(row.tools_json || '[]')
      })
    }
    return map
  }

  function readHandoffsForSequences(groupId, sequences) {
    if (!sequences.length) return []
    return stmtListHandoffsBySeqs.all(groupId, JSON.stringify(sequences)).map((row) => ({
      id: row.id,
      groupId: row.group_id,
      rootSequence: row.root_sequence,
      messageSequence: row.message_sequence,
      sourceBotId: row.source_bot_id,
      targetBotIds: JSON.parse(row.target_bot_ids_json),
      hop: row.hop,
      used: row.used,
      maxHops: row.max_hops
    }))
  }

  function readAttachmentsBySequence(groupId, sequences) {
    const bySeq = new Map()
    if (!sequences.length) return bySeq
    for (const row of stmtListGroupAttachmentsBySeqs.all(groupId, JSON.stringify(sequences))) {
      const list = bySeq.get(row.message_sequence) ?? []
      list.push({
        id: row.id,
        name: row.name,
        mime: row.mime,
        size: row.size,
        isImage: Boolean(row.is_image),
        url: `/api/p5-bots/chat/attachment?id=${encodeURIComponent(row.id)}`
      })
      bySeq.set(row.message_sequence, list)
    }
    return bySeq
  }

  function shapeTurn(turn, metaMap, rounds) {
    const live = liveTurns.get(turn.operationId)
    const saved = metaMap.get(turn.operationId)
    const active = turn.status === 'queued' || turn.status === 'running'
    const rawTools = live ? [...live.tools.values()] : (saved?.tools ?? [])
    const base = {
      ...turn,
      streamText: live?.text ?? '',
      streamRevision: live?.textRevision ?? 0,
      startedAt: live?.startedAt ?? saved?.startedAt ?? null,
      endedAt: live?.endedAt ?? saved?.endedAt ?? null,
      round: rounds.get(turn.operationId) ?? null
    }
    if (active) {
      return { ...base, tools: rawTools }
    }
    return { ...base, toolSummary: summarizeSettledTools(rawTools) }
  }

  function readGroupView(groupId, limit = PAGE_SIZE) {
    const group = store.getGroup(groupId)
    if (!group) return null
    const raw = store.readMessages(groupId, { limit: limit + 1 })
    const hasMore = raw.length > limit
    const slice = hasMore ? raw.slice(raw.length - limit) : raw
    const sequences = slice.map((m) => m.sequence)
    const attBySeq = readAttachmentsBySequence(groupId, sequences)
    const messages = slice.map((m) => ({
      ...m,
      attachments: attBySeq.get(m.sequence) ?? []
    }))
    const minTimeline = hasMore ? (slice[0]?.timelineSequence ?? 0) : 0
    const opIds = slice.map((m) => m.operationId).filter(Boolean)
    const windowTurns = store.listWindowTurns(groupId, { minTimeline, operationIds: opIds })
    const metaMap = readMetaForOps(windowTurns.map((turn) => turn.operationId))
    const rounds = store.turnRounds(groupId, windowTurns)
    const turns = windowTurns.map((turn) => shapeTurn(turn, metaMap, rounds))
    const handoffs = readHandoffsForSequences(groupId, sequences)
    const pausedChains = store.listPaused(groupId)
    const groupApprovals = [...approvals.values()].filter((a) => a.groupId === groupId)
    const rawTasks = group.kind === 'dm'
      ? []
      : (tasks?.listSummaries ? tasks.listSummaries(groupId) : (tasks?.list(groupId) ?? []).map(trimClosedTask))
    return {
      group: { ...group, members: group.members.map(member => ({
        ...member, ...sessionRotationState(groupId, member.id)
      })) },
      messages,
      hasMore,
      turns,
      handoffs,
      pausedChains,
      approvals: groupApprovals,
      tasks: rawTasks,
      effortOverrides: tasks?.manualEfforts?.(groupId) ?? {}
    }
  }

  function readSidebarOrder() {
    const order = { groups: [], bots: [] }
    for (const row of stmtListSidebarOrder.all()) {
      if (row.list_key !== 'groups' && row.list_key !== 'bots') continue
      let parsed
      try { parsed = JSON.parse(row.ids_json) } catch { continue }
      if (!Array.isArray(parsed)) continue
      order[row.list_key] = parsed.filter(id => typeof id === 'string' && id)
    }
    return order
  }

  function saveSidebarOrder(listKey, ids) {
    if (listKey !== 'groups' && listKey !== 'bots') {
      throw Object.assign(new Error('排序列表无效'), { status: 400 })
    }
    if (!Array.isArray(ids) || ids.length > 200 || ids.some(id => typeof id !== 'string' || !id.trim() || id.length > 80)) {
      throw Object.assign(new Error('排序内容无效'), { status: 400 })
    }
    const clean = []
    const seen = new Set()
    for (const id of ids) {
      const trimmed = id.trim()
      if (seen.has(trimmed)) continue
      seen.add(trimmed)
      clean.push(trimmed)
    }
    stmtSaveSidebarOrder.run(listKey, JSON.stringify(clean))
    return readSidebarOrder()
  }

  function buildBotLoad(groupById) {
    const lanes = typeof engine.activeLanes === 'function' ? engine.activeLanes() : []
    const pendingOps = new Set()
    const pendingGroupBots = new Set()
    for (const approval of approvals.values()) {
      if (approval.state !== 'pending') continue
      if (approval.operationId) pendingOps.add(approval.operationId)
      if (approval.turnId) pendingOps.add(approval.turnId)
      if (approval.groupId && approval.botId) pendingGroupBots.add(`${approval.groupId}\0${approval.botId}`)
    }
    const botLoad = {}
    for (const lane of lanes) {
      const group = groupById.get(lane.groupId)
      if (!group) continue
      const isApproval = pendingOps.has(lane.operationId)
        || pendingOps.has(lane.turnId)
        || pendingGroupBots.has(`${lane.groupId}\0${lane.botId}`)
      const entry = {
        groupId: lane.groupId,
        groupName: group.kind === 'dm' ? '单独对话' : group.name,
        state: isApproval ? 'approval' : 'running'
      }
      ;(botLoad[lane.botId] ??= []).push(entry)
    }
    return botLoad
  }

  async function getState(requestedGroupId) {
    const bots = await listBots()
    const allGroups = listGroups()
    const groupById = new Map(allGroups.map((g) => [g.id, g]))
    const activeCounts = store.listActiveTurnCounts()
    const runningByGroup = new Map()
    const queuedByGroup = new Map()
    for (const row of activeCounts) {
      if (row.status === 'running') {
        const list = runningByGroup.get(row.groupId) ?? []
        list.push(row)
        runningByGroup.set(row.groupId, list)
      } else if (row.status === 'queued') {
        queuedByGroup.set(row.groupId, (queuedByGroup.get(row.groupId) ?? 0) + row.count)
      }
    }
    const groups = []
    const dms = []
    for (const g of allGroups) {
      const pendingApprovals = [...approvals.values()].filter((a) => a.groupId === g.id && a.state === 'pending')
      const pendingBots = new Set(pendingApprovals.map((a) => a.botId))
      let working = 0
      for (const row of runningByGroup.get(g.id) ?? []) {
        if (!pendingBots.has(row.botId)) working += row.count
      }
      const queued = queuedByGroup.get(g.id) ?? 0
      const summaries = g.kind === 'dm' ? dms : groups
      summaries.push({
        ...g,
        workingCount: working,
        queuedCount: queued,
        approvalCount: pendingApprovals.length
      })
    }
    const activeGroupId = requestedGroupId && store.getGroup(requestedGroupId)
      ? requestedGroupId
      : groups[0]?.id ?? dms[0]?.id ?? null
    return {
      bots,
      contextLimitDefault: activeRosterService?.getContextLimitDefault?.(),
      groups,
      dms,
      botLoad: buildBotLoad(groupById),
      sidebarOrder: readSidebarOrder(),
      streamInstance,
      activeGroupId,
      active: activeGroupId ? readGroupView(activeGroupId) : null
    }
  }

  function readOlderMessages(groupId, before, limit = 20) {
    const group = store.getGroup(groupId)
    if (!group) throw Object.assign(new Error('群聊不存在'), { status: 404 })
    const cursor = Number.isFinite(before) ? before : Infinity
    const safeLimit = Math.max(1, Math.min(100, Number(limit) || 20))
    const raw = store.readMessages(groupId, { before: cursor, limit: safeLimit + 1 })
    const hasMore = raw.length > safeLimit
    const slice = hasMore ? raw.slice(raw.length - safeLimit) : raw
    const sequences = slice.map((m) => m.sequence)
    const attBySeq = readAttachmentsBySequence(groupId, sequences)
    const messages = slice.map((m) => ({ ...m, attachments: attBySeq.get(m.sequence) ?? [] }))
    if (!slice.length) {
      return { messages, hasMore, turns: [], handoffs: [] }
    }
    const minTimeline = slice[0].timelineSequence
    const boundary = Number.isFinite(cursor) ? store.getMessage(cursor) : null
    const maxTimeline = boundary?.groupId === groupId
      ? boundary.timelineSequence - 1
      : slice.at(-1).timelineSequence
    const opIds = slice.map((m) => m.operationId).filter(Boolean)
    const pageTurns = store.listPageTurns(groupId, { minTimeline, maxTimeline, operationIds: opIds })
    const metaMap = readMetaForOps(pageTurns.map((turn) => turn.operationId))
    const rounds = store.turnRounds(groupId, pageTurns)
    const turns = pageTurns.map((turn) => shapeTurn(turn, metaMap, rounds))
    const handoffs = readHandoffsForSequences(groupId, sequences)
    return { messages, hasMore, turns, handoffs }
  }

  function readTurnProcess(groupId, operationId) {
    const turn = operationId && store.getTurn(operationId)
    if (!turn || turn.groupId !== groupId || turn.kind === 'session-handoff' || !store.getGroup(groupId)) {
      throw Object.assign(new Error('回合不存在'), { status: 404 })
    }
    const live = liveTurns.get(operationId)
    const row = stmtGetProcess.get(operationId)
    const tools = live ? [...live.tools.values()] : (row?.tools_json ? JSON.parse(row.tools_json) : [])
    return { entries: processEntries(row), noPublicReply: turn.noPublicReply === true, tools }
  }

  async function configureGroup({ id, name, memberIds, members: rawMembers, replyMode, maxHops }) {
    const cleanName = typeof name === 'string' ? name.trim() : ''
    if (!cleanName) throw Object.assign(new Error('请输入群聊名称'), { status: 400 })
    const bots = await listBots()
    const byId = new Map(bots.map((b) => [b.id, b]))
    const members = Array.isArray(rawMembers) && rawMembers.length > 0
      ? rawMembers
      : (Array.isArray(memberIds) ? memberIds : []).map((mid) => {
          const found = byId.get(mid)
          if (!found) throw Object.assign(new Error('未知成员：' + mid), { status: 400 })
          return { id: found.id, name: found.name, paused: found.paused }
        })
    if (members.length === 0) throw Object.assign(new Error('请至少选择一名成员'), { status: 400 })
    const groupId = typeof id === 'string' && id.trim() ? id.trim() : ('group-' + randomUUID().slice(0, 8))
    if (groupId.startsWith('dm:')) throw Object.assign(new Error('单独对话不能修改群设置'), { status: 400 })
    if (id != null && !store.getGroup(groupId)) throw Object.assign(new Error('群聊不存在'), { status: 404 })
    try {
      return engine.configureGroup({ id: groupId, name: cleanName, members, replyMode, maxHops })
    } catch (error) {
      if (error instanceof TypeError) error.status = 400
      throw error
    }
  }

  async function openDm(botId) {
    if (typeof botId !== 'string' || !botId.trim()) {
      throw Object.assign(new Error('成员 ID 无效'), { status: 400 })
    }
    const bot = (await listBots()).find(({ id }) => id === botId)
    if (!bot) throw Object.assign(new Error('成员不存在'), { status: 404 })
    const id = `dm:${bot.id}`
    const previous = store.getGroup(id)
    const member = previous?.members[0]
    if (previous?.kind === 'dm' && previous.name === bot.name && member?.paused === bot.paused) return previous
    return engine.configureGroup({
      id,
      kind: 'dm',
      dmBotId: bot.id,
      name: bot.name,
      members: [{ id: bot.id, name: bot.name, paused: bot.paused }],
      replyMode: { kind: 'bot', botId: bot.id },
      maxHops: 1
    })
  }

  async function deleteGroup(groupId) {
    if (typeof groupId !== 'string' || !groupId.trim() || groupId.startsWith('dm:')) {
      throw Object.assign(new Error('群聊 ID 无效'), { status: 400 })
    }
    let operationIds
    const deleted = await engine.deleteGroup(groupId, () => {
      const turns = store.listTurns(groupId)
      operationIds = turns.map(({ operationId }) => operationId)
      clearChatSessionHistory(metaDb, turns)
      for (const id of operationIds) stmtDeleteTurnMeta.run(id)
      stmtDeleteHandoffs.run(groupId)
      for (const { rel_path } of stmtDeleteAttachments.all(groupId)) stmtQueueAttachmentCleanup.run(rel_path)
    })
    if (!deleted) throw Object.assign(new Error('群聊不存在'), { status: 404 })
    for (const id of operationIds) {
      liveTurns.delete(id)
      dirtyTextOps.delete(id)
    }
    cleanDeletedAttachments()
    return { deleted, groupId }
  }

  function cleanSkills(value, groupId, text) {
    if (value == null) return undefined
    if (!Array.isArray(value) || value.length > 8) {
      throw Object.assign(new Error('一次最多带 8 个技能'), { status: 400 })
    }
    return value.map(item => {
      const name = typeof item?.name === 'string' ? item.name.trim() : ''
      const path = typeof item?.path === 'string' ? item.path : ''
      const token = typeof item?.token === 'string' && /^[/$][^\s<>]{1,80}$/.test(item.token) ? item.token : ''
      if (item?.path === '' && availableDshSkill({ name }) && token === '/' + name) {
        const group = store.getGroup(groupId)
        const target = group && ownerCommandTarget(text, group)
        const bot = target && activeRosterService?.getBot?.(target.id)
        if (bot && !bot.paused && isDshRuntime(bot.selection?.runtime)) return { name, path, token }
      }
      if (!name || name.length > 80 || /[\r\n<>]/.test(name) || !path || path.length > 600) {
        throw Object.assign(new Error('技能参数无效'), { status: 400 })
      }
      return { name, path, ...(token ? { token } : {}), ...(typeof item.source === 'string' ? { source: item.source.slice(0, 40) } : {}) }
    })
  }

  async function sendCliCommand(groupId, text, raw, attachmentIds, picked) {
    const bad = message => Object.assign(new Error(message), { status: 400 })
    if (attachmentIds.length || (picked !== undefined && (!Array.isArray(picked) || picked.length))) {
      throw bad('CLI 命令不能附带附件或技能')
    }
    const command = parseCliCommand(raw)
    const group = store.getGroup(groupId)
    const target = group && ownerCommandTarget(text, group)
    const bot = target && activeRosterService?.getBot?.(target.id)
    if (!bot || bot.paused) throw bad('CLI 命令必须发给一位明确的成员')
    const authorized = await cliCommands?.authorize(groupId, bot, target.sessionId, command)
    if (!authorized) throw bad('当前成员或会话不支持此 CLI 命令或参数')
    const latest = activeRosterService?.getBot?.(bot.id)
    if (!latest || latest.paused || JSON.stringify(latest.selection) !== JSON.stringify(bot.selection)) {
      throw bad('成员配置已变化，请重新选择 CLI 命令')
    }
    const message = engine.send(groupId, text.trim() || commandText(command), undefined, undefined,
      { command: authorized, botId: bot.id, sessionId: target.sessionId })
    return { ...message, attachments: [] }
  }

  function sendMessage({ groupId, text = '', attachmentIds = [], skills: picked, cliCommand } = {}) {
    if (!Array.isArray(attachmentIds) || attachmentIds.some(id => typeof id !== 'string' || !id)
        || new Set(attachmentIds).size !== attachmentIds.length) {
      throw Object.assign(new Error('附件参数无效'), { status: 400 })
    }
    if (typeof text !== 'string' || (!text.trim() && !attachmentIds.length && cliCommand === undefined)) {
      throw Object.assign(new Error('请输入消息内容'), { status: 400 })
    }
    if (cliCommand !== undefined) return sendCliCommand(groupId, text, cliCommand, attachmentIds, picked)
    try {
      const bind = attachmentIds.length ? sequence => {
        for (const aid of attachmentIds) {
          const row = stmtGetAttachment.get(aid)
          if (!row || row.group_id !== groupId || row.message_sequence !== null || !existingAttachmentPath(row.rel_path)) {
            throw Object.assign(new Error('附件不存在、已发送或不属于当前对话'), { status: 400 })
          }
        }
        for (const aid of attachmentIds) {
          if (stmtBindAttachment.run(sequence, aid, groupId).changes !== 1) {
            throw Object.assign(new Error('附件已发送'), { status: 409 })
          }
        }
      } : undefined
      const message = engine.send(groupId, text.trim(), bind, cleanSkills(picked, groupId, text))
      const attBySeq = readAttachmentsBySequence(groupId, [message.sequence])
      const enriched = { ...message, attachments: attBySeq.get(message.sequence) ?? [] }
      if (enriched.attachments.length > 0) broadcast('message-attachments', { groupId, sequence: message.sequence, attachments: enriched.attachments })
      return enriched
    } catch (error) {
      if (error instanceof MentionError) {
        const msg = error.code === 'groupMentionAmbiguous'
          ? `提及存在歧义：${error.mention}，请补全完整成员名`
          : `成员不可用或不在当前群内：${error.mention}`
        throw Object.assign(new Error(msg), { status: 400, code: error.code })
      }
      throw error
    }
  }

  function stopAll(groupId) {
    return engine.stopAll(groupId)
  }

  function stopBot(groupId, botId) {
    const group = store.getGroup(groupId)
    if (!group) throw Object.assign(new Error('群聊不存在'), { status: 404 })
    const target = group.members.find((m) => m.id === botId)
    if (!target) throw Object.assign(new Error('成员不在该群中'), { status: 404 })
    const pending = store.listTurns(groupId).filter(turn =>
      turn.botId === botId && (turn.status === 'running' || turn.status === 'queued'))
    for (const turn of pending) engine.stopTurn(groupId, turn.turnId)
    return { stopped: true, botId }
  }

  function continueChain(groupId, rootSequence) {
    const ok = engine.continueChain(groupId, Number(rootSequence))
    if (!ok) throw Object.assign(new Error('接力链已不在暂停状态'), { status: 409 })
    return { continued: true }
  }

  function sessionRotationState(groupId, botId) {
    const state = engine.sessionRotationState(groupId, botId)
    if (state.canRotate && [...approvals.values()].some(approval =>
      approval.groupId === groupId && approval.botId === botId && approval.state === 'pending')) {
      return { ...state, canRotate: false, rotateBlockedReason: '这一轮结束后再换' }
    }
    return state
  }

  function requireSessionChange(groupId, botId) {
    if (typeof groupId !== 'string' || !groupId.trim() || typeof botId !== 'string' || !botId.trim()) {
      throw Object.assign(new Error('请指定会话和成员'), { status: 400 })
    }
    const state = sessionRotationState(groupId, botId)
    if (!state.canRotate) throw Object.assign(new Error(state.rotateBlockedReason), { status: 409 })
  }

  function rotateSession(groupId, botId, mode) {
    requireSessionChange(groupId, botId)
    return engine.rotateSession(groupId, botId, { mode })
  }

  function restoreSession(groupId, botId, sessionId) {
    requireSessionChange(groupId, botId)
    if (typeof sessionId !== 'string' || !sessionId.trim()) {
      throw Object.assign(new Error('请选择旧会话'), { status: 400 })
    }
    return engine.restoreSession(groupId, botId, sessionId)
  }

  function answerApproval({ id, decision }) {
    if (typeof id !== 'string' || !['allow-once', 'deny', 'cancel-for-steer'].includes(decision)) {
      throw Object.assign(new Error('审批参数无效'), { status: 400 })
    }
    const pending = approvals.get(id)
    if (decision === 'cancel-for-steer') {
      if (pending?.state !== 'pending' || !engine.cancelForSteer(pending.groupId, pending.botId, pending.turnId, id)) {
        throw Object.assign(new Error('审批已结束或当前没有暂存插话'), { status: 409 })
      }
      return { accepted: true }
    }
    const ok = pending && (runtime.answer
      ? runtime.answer({ id, turnId: pending.turnId, decision })
      : runtime.answerApproval(id, decision))
    if (!ok) throw Object.assign(new Error('审批已结束或不存在'), { status: 409 })
    return { accepted: true }
  }

  function saveAttachment({ groupId, name, mime, dataBase64 }) {
    if (typeof groupId !== 'string' || !groupId || typeof name !== 'string' || !name.trim() || typeof dataBase64 !== 'string') {
      throw Object.assign(new Error('附件参数无效'), { status: 400 })
    }
    if (!store.getGroup(groupId)) throw Object.assign(new Error('群聊不存在'), { status: 404 })
    const cleanBase64 = dataBase64.includes(',') ? dataBase64.split(',').pop() : dataBase64
    const tooLarge = () => Object.assign(new Error('单个附件不能超过 20 MiB'), { status: 413 })
    if (cleanBase64.length > Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4) throw tooLarge()
    const buf = Buffer.from(cleanBase64, 'base64')
    if (buf.length > MAX_ATTACHMENT_BYTES) throw tooLarge()
    if (!buf.length || buf.toString('base64').replace(/=+$/, '') !== cleanBase64.replace(/=+$/, '')) {
      throw Object.assign(new Error('附件数据无效或文件为空'), { status: 400 })
    }
    if (!attachDir || realpathSync(attachDir) !== attachDir) {
      throw Object.assign(new Error('附件存储目录不可用'), { status: 503 })
    }
    name = safeAttachmentName(name)
    const id = randomUUID()
    const ext = extname(name).toLowerCase().replace(/[^a-z0-9.]/g, '').slice(0, 12)
    const relPath = id + ext
    const imageMime = detectedImageMime(buf)
    const resolvedMime = imageMime ?? safeAttachmentMime(mime, ext)
    const isImage = Boolean(imageMime)
    const path = attachmentPath(relPath)
    writeFileSync(path, buf, { flag: 'wx' })
    try {
      stmtInsertAttachment.run(id, groupId, null, name, resolvedMime, buf.length, isImage ? 1 : 0, relPath, Date.now())
    } catch (error) {
      rmSync(path, { force: true })
      throw error
    }
    return {
      id,
      name,
      mime: resolvedMime,
      size: buf.length,
      isImage,
      url: `/api/p5-bots/chat/attachment?id=${encodeURIComponent(id)}`
    }
  }

  function readAttachment(id) {
    const row = stmtGetAttachment.get(id)
    if (!row || !attachDir) return null
    const full = existingAttachmentPath(row.rel_path)
    if (!full) return null
    const buffer = readFileSync(full)
    const imageMime = detectedImageMime(buffer)
    return {
      buffer, imageMime, mime: safeAttachmentMime(row.mime, extname(row.name).toLowerCase()),
      name: safeAttachmentName(row.name)
    }
  }

  function stream(signal, requestedGroupId) {
    const encoder = new TextEncoder()
    let sub
    return new Response(new ReadableStream({
      start(controller) {
        sub = {
          send(text) {
            try { controller.enqueue(encoder.encode(text)) } catch {}
          },
          snapshot() {
            void getState(requestedGroupId).then((snap) => {
              if (subscribers.has(sub)) sub.send(`data: ${JSON.stringify({ type: 'snapshot', payload: snap })}\n\n`)
            }).catch(error => report('chat/snapshot', error))
          },
          close() {
            signal.removeEventListener('abort', sub.close)
            subscribers.delete(sub)
            try { controller.close() } catch {}
          }
        }
        if (signal.aborted) { sub.close(); return }
        signal.addEventListener('abort', sub.close, { once: true })
        subscribers.add(sub)
        sub.snapshot()
      },
      pull() {},
      cancel() {
        subscribers.delete(sub)
        signal.removeEventListener('abort', sub.close)
      }
    }), {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store'
      }
    })
  }

  if (!injectedEngine) engine.recover()

  return {
    engine,
    store,
    runtime,
    setRosterService(svc) { activeRosterService = svc },
    getState,
    saveSidebarOrder,
    tasks,
    readOlderMessages,
    readTurnProcess,
    configureGroup,
    deleteGroup,
    openDm,
    rotateSession,
    restoreSession,
    sendMessage,
    async listSkills(groupId, botId, { fresh = false } = {}) {
      if (!skills && !cliCommands) return { supported: false, reason: '技能目录未启用', skills: [], ...unsupportedCliCommands }
      const group = store.getGroup(groupId)
      if (!group) throw Object.assign(new Error('群聊不存在'), { status: 404 })
      const bot = activeRosterService?.getBot?.(botId)
      if (!bot) throw Object.assign(new Error('成员不存在'), { status: 404 })
      const member = group.members.find(member => member.id === botId)
      if (!member) {
        throw Object.assign(new Error('成员不在该群中'), { status: 404 })
      }
      const cwd = root ? workspaceDir(root, groupId, bot.id, bot.selection?.authMode) : ''
      const [catalog, commands] = await Promise.all([
        skills?.list({ selection: bot.selection ?? {}, cwd, fresh, bot }) ?? { supported: false, reason: '技能目录未启用', skills: [] },
        cliCommands?.list(groupId, bot, member.sessionId) ?? unsupportedCliCommands
      ])
      return { ...catalog, ...commands }
    },
    retryTurn: (groupId, operationId) => engine.retryTurn(groupId, operationId),
    stopAll,
    stopBot,
    cancelQueued: groupId => engine.cancelQueued(groupId),
    continueChain,
    answerApproval,
    saveAttachment,
    readAttachment,
    stream,
    ...(demo ? { seedDemoShowcase(groupId) {
      listGroups()
      return demo.seedShowcase({ engine, store, getState }, groupId)
    } } : {}),
    async close() {
      clearTimeout(pendingTextBroadcast)
      unsubscribe()
      detachTurnMeta()
      for (const sub of [...subscribers]) sub.close()
      subscribers.clear()
      if (!injectedEngine) engine.close()
      if (!storeDb) metaDb.close()
      if (!injectedStore) store.close()
    }
  }
}
