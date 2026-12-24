// Group delivery, handoff and FIFO scheduling adapted from the Orca sources in THIRD_PARTY_NOTICES.
// Copyright (c) 2026 Lovecast Inc. Licensed under the MIT License.

import { randomUUID } from 'node:crypto'
import { buildTurnText } from './context.js'
import { cleanHandoffCard, handoffPrompt } from './handoff.js'
import { ownerAudience, ownerCommandTarget, replyAudience } from './mentions.js'
import { finalReplyText, visibleStreamText } from './quiet.js'
import { contextLimit } from '../runtime/context-limit.js'
import { normalizeTurnUsage } from '../runtime/usage.js'
import { commandText } from '../runtime/cli-commands.js'

export const ENGINE_API_VERSION = 1
export const DEFAULT_MAX_HOPS = 8
// A group whose maxHops is 0 never pauses a relay chain; any positive integer pauses after that many hops.
export const UNLIMITED_HOPS = 0

const messageOf = (error) => error instanceof Error ? error.message : String(error)
const nonempty = (value) => typeof value === 'string' && Boolean(value.trim())
const laneKey = (botId, groupId) => groupId + '\u0000' + botId
const handoffTurn = (turn) => turn.kind === 'session-handoff'
const positiveInt = value => Number.isSafeInteger(value) && value > 0

function steerBatches(entries, ...states) {
  const batches = []
  let previous
  for (const entry of entries) {
    if (!states.includes(entry.state)) previous = undefined
    else if (entry.plain && previous?.[0].plain) previous.push(entry)
    else batches.push(previous = [entry])
  }
  return batches
}

function turnEvent(type, turn, extra = {}) {
  const { groupId, rootSequence, botId, operationId, turnId, hop } = turn
  return { type, groupId, rootSequence, botId, operationId, turnId, hop,
    ...(handoffTurn(turn) ? { privateHandoff: true } : {}), ...extra }
}

function memberIsActive(group, target) {
  return group.members.some(({ id, sessionId, paused }) =>
    id === target.botId && sessionId === target.sessionId && !paused)
}

function mergeMentions(current = [], incoming) {
  return [...new Map([...current, ...incoming].map(mention => [mention.sequence, mention])).values()]
    .sort((left, right) => left.sequence - right.sequence)
}

/** One active engine per store. State transitions are synchronous and never call a runtime. */
export class GroupEngine {
  #store
  #runtime
  #reportListenerError
  #listeners = new Set()
  #active = new Map()
  #retryHeld = new Set()
  #deleting = new Set()
  #idleWaiters = new Set()
  #ready = false
  #scheduled = false
  #closed = false

  #readAttachments
  #listTasks
  #taskOpening
  #cancelWaitMs
  #slotLimit
  #writeHandoff
  #readHandoff
  #contextLimitFor
  #contextLimitDefault
  #writeTurnMeta

  /**
   * A lane is one bot in one group (one provider session). Lanes run strictly in order;
   * different groups' lanes of the same bot may run together, up to slotLimit(botId).
   * The default limit of 1 keeps the historic "one turn per bot" behaviour.
   */
  constructor({ store, runtime, onListenerError = () => {}, cancelWaitMs = 5_000, slotLimit = () => 1,
    writeHandoff, readHandoff, contextLimitFor = () => undefined, contextLimitDefault = () => undefined }) {
    this.#store = store
    this.#runtime = runtime
    this.#reportListenerError = onListenerError
    this.#cancelWaitMs = cancelWaitMs
    this.#slotLimit = slotLimit
    this.#writeHandoff = writeHandoff
    this.#readHandoff = readHandoff
    this.#contextLimitFor = contextLimitFor
    this.#contextLimitDefault = contextLimitDefault
  }

  #limitFor(botId) {
    try {
      const limit = this.#slotLimit(botId)
      return Number.isSafeInteger(limit) && limit >= 1 ? limit : 1
    } catch (error) {
      this.#reportListenerError(error)
      return 1
    }
  }

  #load(botId) {
    let count = 0
    for (const { turn } of this.#active.values()) if (turn.botId === botId) count++
    return count
  }

  /** Live lanes, for the UI: which bot is working in which group right now. */
  activeLanes() {
    return [...this.#active.values()].map(({ turn }) => ({
      botId: turn.botId, groupId: turn.groupId, operationId: turn.operationId, turnId: turn.turnId
    }))
  }

  setAttachmentReader(readAttachments) {
    this.#readAttachments = readAttachments
  }

  setTaskReader(listTasks, taskOpening) {
    this.#listTasks = listTasks
    this.#taskOpening = taskOpening
  }

  /** Persist terminal details with the turn, without putting them on the public event stream. */
  setTurnMetaWriter(write) {
    this.#writeTurnMeta = write
    return () => {
      if (this.#writeTurnMeta === write) this.#writeTurnMeta = undefined
    }
  }

  #checkOpen() {
    if (this.#closed) throw new Error('Group engine is closed')
  }

  #requireGroup(id) {
    this.#checkNotDeleting(id)
    const group = this.#store.getGroup(id)
    if (!group) throw Object.assign(new Error('Unknown group: ' + id), { status: 404 })
    return group
  }

  #checkNotDeleting(id) {
    if (this.#deleting.has(id)) throw Object.assign(new Error('正在删除群聊'), { status: 409 })
  }

  subscribe(listener) {
    this.#checkOpen()
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  #publish(events) {
    if (events.length === 0) return
    queueMicrotask(() => {
      for (const event of events) {
        for (const listener of [...this.#listeners]) {
          try {
            listener(event)
          } catch (error) {
            this.#reportListenerError(error)
          }
        }
      }
    })
  }

  /** Create or update the roster, preserving a session identity for continuous membership. */
  configureGroup({ id, name, members, replyMode, maxHops, kind, dmBotId }) {
    this.#checkOpen()
    this.#checkNotDeleting(id)
    if (!nonempty(id) || !nonempty(name) || !Array.isArray(members)) throw new TypeError('Invalid group')
    const events = []
    const stopped = []
    const group = this.#store.transaction(() => {
      const previous = this.#store.getGroup(id)
      const previousMembers = new Map(previous?.members.map((member) => [member.id, member]))
      const seen = new Set()
      const roster = members.map(({ id: botId, name: botName, paused = false }) => {
        if (!nonempty(botId) || !nonempty(botName) || seen.has(botId) || typeof paused !== 'boolean') {
          throw new TypeError('Invalid or duplicate group member')
        }
        seen.add(botId)
        return { ...previousMembers.get(botId), id: botId, name: botName, paused,
          sessionId: previousMembers.get(botId)?.sessionId ?? randomUUID() }
      })
      let mode = replyMode ?? previous?.replyMode ?? { kind: 'mentions' }
      if (mode.kind === 'bot' && !seen.has(mode.botId) &&
          previous?.replyMode?.kind === 'bot' && previous.replyMode.botId === mode.botId) {
        mode = { kind: 'mentions' }
      }
      if (!['all', 'bot', 'mentions'].includes(mode.kind) || (mode.kind === 'bot' && !seen.has(mode.botId))) {
        throw new TypeError('Invalid group reply mode')
      }
      const hopLimit = maxHops ?? previous?.maxHops ?? DEFAULT_MAX_HOPS
      if (!Number.isSafeInteger(hopLimit) || hopLimit < UNLIMITED_HOPS) {
        throw new TypeError('maxHops must be a positive integer, or 0 for no limit')
      }
      const previousKind = previous?.kind ?? 'group'
      const groupKind = kind ?? previousKind
      const privateBotId = dmBotId ?? previous?.dmBotId
      if (!['group', 'dm'].includes(groupKind) || (previous && previousKind !== groupKind)) {
        throw new TypeError('Invalid group kind')
      }
      if (groupKind === 'dm' && (
        id !== `dm:${privateBotId}` || roster.length !== 1 || !seen.has(privateBotId) ||
        mode.kind !== 'bot' || mode.botId !== privateBotId || hopLimit !== 1
      )) throw new TypeError('Invalid direct message group')
      const record = {
        id, name, members: roster, kind: groupKind,
        ...(groupKind === 'dm' ? { dmBotId: privateBotId } : {}),
        replyMode: mode.kind === 'bot' ? { kind: 'bot', botId: mode.botId } : { kind: mode.kind },
        maxHops: hopLimit, stoppedThroughSequence: previous?.stoppedThroughSequence ?? 0
      }
      this.#store.putGroup(record)
      events.push({ type: 'group-configured', groupId: id, group: record })
      const inactive = this.#store.listOwedTurns(id).filter((turn) => !memberIsActive(record, turn))
      this.#stopTurns(inactive, stopped, events, 'member-unavailable')
      return record
    })
    this.#publish(events)
    this.#invalidate(stopped)
    this.#schedule()
    return group
  }

  #rotationBlock(groupId, member, settling) {
    if (member.paused) return '成员已暂停'
    const active = this.#active.get(laneKey(member.id, groupId))
    if ((active && active.turn.operationId !== settling) ||
        this.#store.listOwedTurns(groupId).some(turn => turn.botId === member.id && turn.operationId !== settling)) {
      return '这一轮结束后再换'
    }
    return null
  }

  sessionRotationState(groupId, botId) {
    const member = this.#requireGroup(groupId).members.find(person => person.id === botId)
    if (!member) throw Object.assign(new Error('成员不在该对话'), { status: 404 })
    const rotateBlockedReason = this.#rotationBlock(groupId, member)
    return { canRotate: !rotateBlockedReason, rotateBlockedReason, previousSessions: member.previousSessions ?? [] }
  }

  #idleMember(group, botId) {
    const member = group.members.find(person => person.id === botId)
    if (!member) throw Object.assign(new Error('成员不在该对话'), { status: 404 })
    const blocked = this.#rotationBlock(group.id, member)
    if (blocked) throw Object.assign(new Error(blocked), { status: 409 })
    return member
  }

  #lastSessionTurn(groupId, member) {
    return this.#store.listTurns(groupId).findLast(turn =>
      turn.botId === member.id && turn.sessionId === member.sessionId && !handoffTurn(turn) &&
      turn.status !== 'stopped')
  }

  rotateSession(groupId, botId, { mode = 'handoff' } = {}) {
    this.#checkOpen()
    if (mode !== 'handoff' && mode !== 'direct') throw Object.assign(new Error('切换方式无效'), { status: 400 })
    const events = []
    const result = this.#store.transaction(() => {
      const group = this.#requireGroup(groupId)
      const member = this.#idleMember(group, botId)
      const last = this.#lastSessionTurn(groupId, member)
      if (mode === 'direct' || !last) {
        const next = this.#switchSession(group, member, { tokens: last?.usage?.contextTokens }, events)
        return { status: 'rotated', sessionId: next.sessionId }
      }
      if (!this.#writeHandoff) throw Object.assign(new Error('交接卡存储不可用'), { status: 503 })
      const turn = this.#queueHandoff(group.id, member, last.rootSequence, last.usage?.contextTokens)
      return { status: 'queued', operationId: turn.operationId }
    })
    this.#publish(events)
    this.#schedule()
    return result
  }

  restoreSession(groupId, botId, sessionId) {
    this.#checkOpen()
    const events = []
    const result = this.#store.transaction(() => {
      const group = this.#requireGroup(groupId)
      const member = this.#idleMember(group, botId)
      const restored = member.previousSessions?.find(previous => previous.sessionId === sessionId)
      if (!restored) throw Object.assign(new Error('旧会话不存在'), { status: 404 })
      const tokens = this.#lastSessionTurn(groupId, member)?.usage?.contextTokens
      const next = this.#switchSession(group, member, { restored, tokens }, events)
      return { status: 'restored', sessionId: next.sessionId }
    })
    this.#publish(events)
    this.#schedule()
    return result
  }

  #queueHandoff(groupId, member, rootSequence, tokens, attempt = 1) {
    const operationId = randomUUID()
    const turn = { groupId, rootSequence, botId: member.id, botName: member.name, sessionId: member.sessionId,
      operationId, turnId: operationId, hop: 0, addressed: false, status: 'queued',
      kind: 'session-handoff', attempt, requestedAt: Date.now(), ...(positiveInt(tokens) ? { tokens } : {}) }
    this.#store.addTurn(turn)
    this.#store.putReservation(operationId, { phase: 'delivery', text: handoffPrompt() })
    return turn
  }

  #sessionNotice(groupId, member, notice, events) {
    const message = this.#store.addMessage({ groupId, author: { kind: 'notice', name: member.name },
      text: '', runtimeNotice: { botId: member.id, botName: member.name, ...notice } })
    events.push({ type: 'message', groupId, message })
  }

  #switchSession(group, member, { restored, tokens, handoffPath }, events) {
    const sessionId = restored?.sessionId ?? randomUUID()
    const previous = { sessionId: member.sessionId, rotatedAt: Date.now(),
      ...(positiveInt(tokens) ? { tokens } : {}), ...(handoffPath ? { handoffPath } : {}),
      ...(member.sessionHandoffPath ? { openingHandoffPath: member.sessionHandoffPath } : {}) }
    const { sessionHandoffPath: _old, sessionOpening: _oldOpening, ...original } = member
    const openingPath = restored ? restored.openingHandoffPath : handoffPath
    const next = { ...original, sessionId, ...(openingPath ? { sessionHandoffPath: openingPath } : {}),
      ...(!restored ? { sessionOpening: true } : {}),
      previousSessions: [previous, ...(member.previousSessions ?? []).filter(entry => entry.sessionId !== sessionId)].slice(0, 5) }
    const updated = { ...group, members: group.members.map(person => person.id === member.id ? next : person) }
    this.#store.putGroup(updated)

    // Messages can arrive while a card is being written. Their queued normal turns
    // have never been admitted to the runtime; deliver them in the new session.
    for (const turn of this.#store.listOwedTurns(group.id)) {
      if (!handoffTurn(turn) && turn.status === 'queued' && turn.botId === member.id &&
          turn.sessionId === member.sessionId) this.#store.putTurn({ ...turn, sessionId })
    }
    for (const chain of this.#store.listPaused(group.id)) {
      const rebind = actor => actor.botId === member.id && actor.sessionId === member.sessionId
        ? { ...actor, sessionId } : actor
      this.#store.putChain({ ...chain, pending: chain.pending.map(entry => ({
        ...entry, source: rebind(entry.source), targets: entry.targets.map(rebind)
      })) })
    }
    events.push({ type: 'group-configured', groupId: group.id, group: updated })
    this.#sessionNotice(group.id, member, {
      kind: restored ? 'session-restored' : 'session-rotated', sessionId,
      ...(positiveInt(tokens) ? { tokens } : {}), ...(handoffPath ? { handoffPath } : {})
    }, events)
    return next
  }

  /**
   * Stop owed turns, then erase the group. Cancellation is best-effort:
   * stopAll already persists status "stopped", so a late reply cannot commit,
   * and a failed or stuck cancel must not leave the group in place.
   */
  async deleteGroup(groupId, deleteMetadata) {
    this.#checkOpen()
    this.#checkNotDeleting(groupId)
    if (!this.#store.getGroup(groupId)) return false
    this.stopAll(groupId)
    this.#deleting.add(groupId)
    try {
      const owed = this.#store.listOwedTurns(groupId)
      const results = await Promise.allSettled(owed.map(({ turnId }) => this.#cancelOwed(turnId)))
      for (const result of results) {
        if (result.status === 'rejected') this.#reportListenerError(result.reason)
      }
      this.#checkOpen()
      this.#store.transaction(() => {
        deleteMetadata?.()
        this.#store.deleteGroup(groupId)
      })
      this.#publish([{ type: 'group-deleted', groupId }])
      return true
    } finally {
      this.#deleting.delete(groupId)
      this.#schedule()
      this.#notifyIdle()
    }
  }

  #cancelOwed(turnId) {
    let timer
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(Object.assign(new Error('取消回合超时'), { code: 'cancel-timeout' }))
      }, this.#cancelWaitMs)
      timer.unref?.()
    })
    return Promise.race([
      Promise.resolve().then(() => this.#runtime.cancel(turnId)),
      timeout
    ]).finally(() => clearTimeout(timer))
  }

  #usageFor(raw, previous) {
    // The latest context sample is not the turn's cumulative input usage.
    const usage = normalizeTurnUsage(raw)
    const observed = positiveInt(raw?.contextTokens)
    if (!usage && !observed) return null
    const sample = observed ? raw : previous
    const next = {
      ...(usage ?? previous),
      ...(positiveInt(sample?.contextTokens) ? { contextTokens: sample.contextTokens } : {}),
      ...(positiveInt(sample?.contextWindow) ? { contextWindow: sample.contextWindow } : {}),
      ...(!usage && typeof raw?.source === 'string' ? { source: raw.source } : {})
    }
    // Remember whether the window was reported or assumed, so the settings page never shows an estimate as real.
    if (positiveInt(sample?.contextWindow) && sample?.contextWindowEstimated === true) next.contextWindowEstimated = true
    else delete next.contextWindowEstimated
    return next
  }

  /** Persist the owner post and all the initial reservations before any runtime admission. */
  send(groupId, text, bindAttachments, skills, cli) {
    this.#checkOpen()
    if (typeof text !== 'string' || (!nonempty(text) && !bindAttachments)) throw new TypeError('Pass a non-empty owner message or attachments')
    const picked = Array.isArray(skills) ? skills.slice(0, 8) : []
    const events = []
    const message = this.#store.transaction(() => {
      const group = this.#requireGroup(groupId)
      const target = cli && ownerCommandTarget(text, group)
      if (cli && (target?.id !== cli.botId || target?.sessionId !== cli.sessionId)) {
        throw Object.assign(new Error('CLI 命令的目标会话已变化'), { status: 400 })
      }
      const { ids, addressed } = cli ? { ids: [target.id], addressed: true } : group.kind === 'dm'
        ? { ids: group.members.filter((member) => !member.paused).map((member) => member.id), addressed: true }
        : ownerAudience(text, group)
      const root = this.#store.addMessage({ groupId, author: { kind: 'owner' }, text, createdAt: Date.now(),
        ...(cli ? { commandMessage: true } : {}), ...(picked.length ? { skills: picked } : {}) })
      bindAttachments?.(root.sequence)
      events.push({ type: 'message', groupId, rootSequence: root.sequence, message: root })
      this.#store.putChain({
        groupId, rootSequence: root.sequence, maxHops: group.maxHops,
        hop: 0, used: 0, window: 1, paused: false, pending: []
      })
      for (const botId of ids) {
        const member = group.members.find(({ id }) => id === botId)
        if (cli) {
          this.#reserve(groupId, root.sequence, member, 0, null, true, events,
            undefined, undefined, undefined, undefined, cli.command)
          continue
        }
        if (this.#holdSteer(group, member, root, !bindAttachments && !picked.length, events)) continue
        if (group.kind !== 'dm' && addressed && this.#deferMentions(group.id, botId, [{ sequence: root.sequence }])) continue
        this.#reserve(groupId, root.sequence, member, 0, null, addressed, events)
      }
      return root
    })
    this.#publish(events)
    for (const run of this.#active.values()) {
      if (run.turn.groupId === groupId) this.#wakeSteer(run)
    }
    this.#schedule()
    return message
  }

  #holdSteer(group, member, message, plain, events) {
    if (!this.#runtime.steerState || !this.#runtime.steer) return false
    const run = this.#active.get(laneKey(member.id, group.id))
    if (!run || handoffTurn(run.turn) || run.turn.cliCommand || run.turn.sessionId !== member.sessionId) return false
    const current = this.#store.getTurn(run.turn.operationId)
    if (current?.status !== 'running') return false
    const waiting = this.#runtime.steerState(run.turn.turnId) === 'approval'
    const entries = current.steer ?? []
    this.#store.putTurn({ ...current, steer: [...entries, { sequence: message.sequence, plain, state: 'held' }],
      steerWaitingNoticed: current.steerWaitingNoticed || waiting })
    if (waiting && !current.steerWaitingNoticed) {
      this.#sessionNotice(group.id, member, { kind: 'steer-waiting', operationId: current.operationId }, events)
    }
    if (waiting) {
      for (const data of this.#runtime.pendingApprovals?.() ?? []) {
        if (data.turnId === current.turnId && this.#runtime.canCancelForSteer?.(current.turnId, data.id)) {
          events.push(turnEvent('approval', current, { data: { ...data, canCancelForSteer: true } }))
        }
      }
    }
    return true
  }

  cancelForSteer(groupId, botId, turnId, approvalId) {
    const run = this.#active.get(laneKey(botId, groupId))
    if (run?.turn.turnId !== turnId || run.terminal || run.forcedSteer ||
        !this.#runtime.canCancelForSteer?.(turnId, approvalId)) return false
    const turn = this.#store.getTurn(turnId)
    if (turn?.status !== 'running' || !turn.steer?.some(entry => entry.state === 'held')) return false
    if (this.#runtime.steer(turnId, { approvalId }) === 'restart') {
      run.forcedSteer = true
      this.#steerNotice(turn, 'steer-restart')
    }
    return true
  }

  #wakeSteer(run) {
    if (run.steerWake || run.terminal || run.steerSending) return
    run.steerWake = true
    queueMicrotask(() => {
      run.steerWake = false
      try { this.#dispatchSteer(run) }
      catch (error) { this.#reportListenerError(error) }
    })
  }

  #steerNotice(turn, kind) {
    const group = this.#requireGroup(turn.groupId)
    const member = group.members.find(({ id }) => id === turn.botId)
    if (!member) return
    const events = []
    this.#sessionNotice(group.id, member, { kind, operationId: turn.operationId }, events)
    this.#publish(events)
  }

  #dispatchSteer(run) {
    if (!this.#current(run) || run.terminal || run.steerSending || run.forcedSteer || run.hiddenSteerWait ||
        !this.#runtime.steerState) return
    const current = this.#store.getTurn(run.turn.operationId)
    if (current?.status !== 'running' || current.steer?.some(entry => entry.state === 'next')) return false
    const batch = steerBatches(current.steer ?? [], 'held')[0]
    if (!batch) return false
    const live = this.#runtime.steerState(current.turnId)
    if (live === 'approval') {
      if (!current.steerWaitingNoticed) {
        this.#store.putTurn({ ...current, steerWaitingNoticed: true })
        this.#steerNotice(current, 'steer-waiting')
      }
      return false
    }
    if (live !== 'ready') return false
    const sequences = batch.map(entry => entry.sequence)
    const text = sequences.map(sequence => this.#store.getMessage(sequence).text).join('\n\n')
    this.#setSteerState(current, sequences, 'sending')
    let result
    try {
      result = this.#runtime.steer(current.turnId, {
        id: current.turnId + ':' + sequences[0], text, plain: batch[0].plain
      })
    } catch {
      result = 'uncertain'
    }
    let retryLater = false
    run.steerSending = Promise.resolve(result).catch(() => 'uncertain').then(outcome => {
      if (!this.#current(run)) return
      const latest = this.#store.getTurn(current.operationId)
      if (latest?.status !== 'running') return
      retryLater = outcome === 'held' || outcome === 'waiting'
      this.#setSteerState(latest, sequences, outcome === 'restart' ? 'next'
        : retryLater ? 'held' : ['accepted', 'next'].includes(outcome) ? outcome : 'uncertain')
      if (outcome === 'restart') this.#steerNotice(current, 'steer-restart')
      if (outcome === 'waiting') {
        run.hiddenSteerWait = true
        if (!latest.steerWaitingNoticed) this.#steerNotice(current, 'steer-waiting')
      }
    }).catch(this.#reportListenerError).finally(() => {
      run.steerSending = undefined
      if (!retryLater || run.steerAgain) this.#wakeSteer(run)
      run.steerAgain = false
    })
    return true
  }

  #setSteerState(turn, sequences, state) {
    const affected = new Set(sequences)
    this.#store.putTurn({ ...turn, steer: turn.steer.map(entry => affected.has(entry.sequence) ? { ...entry, state } : entry) })
  }

  /** Commit the task change, its chat marker, and any follow-up reservation together. */
  recordTaskActivity(groupId, update) {
    this.#checkOpen()
    const events = []
    const result = this.#store.transaction(() => {
      const group = this.#requireGroup(groupId)
      const { value, event, followUp, saveEvent } = update(group)
      if (!event) return value
      const member = followUp && group.members.find(person => person.id === followUp.botId && !person.paused)
      if (followUp && !member) {
        throw Object.assign(new Error('负责人已暂停或已移出群，无法派发回合'), { status: 409 })
      }
      const message = this.#store.addMessage({
        groupId, author: { kind: 'task', name: event.actor.name },
        text: followUp?.text ?? `任务 #${event.number}「${event.title}」：${event.text}`,
        taskEvent: event
      })
      saveEvent(message.sequence)
      events.push({ type: 'message', groupId, rootSequence: message.sequence, message })
      if (member) {
        this.#store.putChain({
          groupId, rootSequence: message.sequence, maxHops: group.maxHops,
          hop: 0, used: 0, window: 1, paused: false, pending: []
        })
        this.#reserve(groupId, message.sequence, member, 0, null, true, events, undefined, true)
      }
      return value
    })
    this.#publish(events)
    this.#schedule()
    return result
  }

  #reserve(groupId, rootSequence, member, hop, trigger, addressed, events, retryOf, taskFollowUp, followUp, steerFrom, cliCommand) {
    const operationId = randomUUID()
    const turn = {
      groupId, rootSequence, botId: member.id, botName: member.name, sessionId: member.sessionId,
      operationId, turnId: operationId, hop, trigger, addressed, status: 'queued',
      ...(retryOf ? { retryOf } : {}),
      ...(taskFollowUp ? { taskFollowUp: true } : {}),
      ...(followUp ? { followUp } : {}),
      ...(steerFrom ? { steerFrom } : {}),
      ...(cliCommand ? { cliCommand } : {})
    }
    this.#store.addTurn(turn)
    this.#store.putReservation(operationId, { phase: 'delivery', text: cliCommand ? commandText(cliCommand) : null })
    events.push(turnEvent('turn-queued', turn))
    return turn
  }

  #deferMentions(groupId, botId, mentions) {
    const busy = this.#store.listOwedTurns(groupId).filter(turn =>
      turn.botId === botId && !turn.cliCommand && !handoffTurn(turn) && ['queued', 'running'].includes(turn.status))
    const followUp = busy.find(turn => turn.followUp && this.#store.getReservation(turn.operationId)?.text === null)
    if (followUp) {
      this.#store.putTurn({ ...followUp, followUp: {
        ...followUp.followUp, mentions: mergeMentions(followUp.followUp.mentions, mentions)
      } })
    } else if (busy.length) {
      const [turn] = busy
      this.#store.putTurn({ ...turn, deferredMentions: mergeMentions(turn.deferredMentions, mentions) })
    }
    return busy.length > 0
  }

  #queueFollowUp(group, chain, turn, reply, status) {
    const previous = { sequence: reply?.sequence, status }
    const target = { botId: turn.botId, sessionId: turn.sessionId }
    for (const pendingChain of [chain, ...this.#store.listPaused(group.id).filter(row => row.rootSequence !== chain.rootSequence)]) {
      const queued = pendingChain.pending.find(entry => entry.followUp &&
        entry.targets.some(item => item.botId === turn.botId && item.sessionId === turn.sessionId))
      if (!queued) continue
      queued.followUp = { previous, mentions: mergeMentions(queued.followUp.mentions, turn.deferredMentions) }
      this.#store.putChain(pendingChain)
      return
    }
    const { deferredMentions, followUp: _previous, ...source } = turn
    chain.pending.push({
      source, sequence: reply?.sequence ?? deferredMentions[0].sequence, targets: [target],
      followUp: { previous, mentions: deferredMentions }
    })
  }

  #relay(group, chain, events) {
    while (!chain.paused && chain.pending.length > 0) {
      const { source, sequence, targets, followUp } = chain.pending.shift()
      if (!memberIsActive(group, source)) continue
      const eligible = targets.filter(target => memberIsActive(group, target) &&
        !this.#deferMentions(group.id, target.botId, followUp?.mentions ?? [{ sequence, start: target.start, end: target.end }]))
      if (eligible.length === 0) continue
      chain.hop++
      chain.used++
      events.push(turnEvent('handoff', source, {
        sourceHop: source.hop, hop: chain.hop, window: chain.window, used: chain.used, maxHops: chain.maxHops,
        messageSequence: sequence, targetBotIds: eligible.map(({ botId }) => botId)
      }))
      for (const target of eligible) {
        const member = group.members.find(({ id }) => id === target.botId)
        const trigger = followUp ? null : { sequence, start: target.start, end: target.end, sourceTurnId: source.turnId }
        this.#reserve(group.id, chain.rootSequence, member, chain.hop, trigger, true, events, undefined, undefined, followUp)
      }
      if (chain.maxHops !== UNLIMITED_HOPS && chain.used === chain.maxHops) {
        chain.paused = true
        events.push({
          type: 'hop-paused', groupId: group.id, rootSequence: chain.rootSequence,
          hop: chain.hop, window: chain.window, used: chain.used, maxHops: chain.maxHops
        })
      }
    }
    this.#store.putChain(chain)
  }

  continueChain(groupId, rootSequence) {
    this.#checkOpen()
    const events = []
    const continued = this.#store.transaction(() => {
      const group = this.#requireGroup(groupId)
      const chain = this.#store.getChain(rootSequence)
      if (chain?.groupId !== group.id || !chain.paused || rootSequence <= group.stoppedThroughSequence) return false
      chain.paused = false
      chain.used = 0
      chain.window++
      events.push({
        type: 'chain-continued', groupId, rootSequence,
        hop: chain.hop, window: chain.window, used: chain.used, maxHops: chain.maxHops
      })
      this.#relay(group, chain, events)
      return true
    })
    this.#publish(events)
    this.#schedule()
    return continued
  }

  retryTurn(groupId, operationId) {
    this.#checkOpen()
    const events = []
    const retry = this.#store.transaction(() => {
      const group = this.#requireGroup(groupId)
      const source = this.#store.getTurn(operationId)
      if (!source || source.groupId !== groupId) throw Object.assign(new Error('回合不存在'), { status: 404 })
      if (handoffTurn(source) || source.cliCommand || source.status !== 'error' || source.retriedBy) {
        throw Object.assign(new Error('这条回合已重试或不可重试'), { status: 409 })
      }
      const member = group.members.find(({ id, paused }) => id === source.botId && !paused)
      if (!member) throw Object.assign(new Error('成员已暂停或离开对话'), { status: 409 })
      if (source.steerFrom && member.sessionId !== source.sessionId) {
        throw Object.assign(new Error('插话原会话已切换，无法在当前会话中重试'), { status: 409 })
      }
      const next = this.#reserve(groupId, source.rootSequence, member, source.hop, source.trigger, source.addressed, events,
        source.operationId, source.taskFollowUp, source.followUp, source.steerFrom)
      this.#store.putTurn({ ...source, retriedBy: next.operationId })
      return next
    })
    this.#publish(events)
    this.#schedule()
    return retry
  }

  stopTurn(groupId, turnId) {
    this.#checkOpen()
    const events = []
    const stopped = []
    this.#store.transaction(() => {
      this.#requireGroup(groupId)
      const turn = this.#store.getTurn(turnId)
      if (turn?.groupId !== groupId || !['queued', 'running'].includes(turn.status)) return
      this.#clearPendingFollowUps(groupId, turn.botId)
      this.#stopTurns([turn], stopped, events, 'owner-stop')
    })
    if (stopped.length === 0) return false
    this.#publish(events)
    this.#invalidate(stopped)
    this.#schedule()
    return true
  }

  cancelQueued(groupId) {
    this.#checkOpen()
    const events = []
    const stopped = []
    this.#store.transaction(() => {
      this.#requireGroup(groupId)
      this.#clearPendingFollowUps(groupId)
      const queued = []
      for (const turn of this.#store.listOwedTurns(groupId)) {
        if (turn.status === 'queued') queued.push(turn)
        else if (turn.status === 'running' && !handoffTurn(turn)) {
          this.#store.putTurn({ ...turn, deferredMentions: undefined, suppressHandoff: true })
        }
      }
      this.#stopTurns(queued, stopped, events, 'owner-cancel-queued')
    })
    this.#publish(events)
    this.#invalidate(stopped)
    this.#schedule()
    return { turnIds: stopped.map(({ turnId }) => turnId) }
  }

  #clearPendingFollowUps(groupId, botId) {
    for (const chain of this.#store.listPaused(groupId)) {
      const pending = chain.pending.filter(entry => !entry.followUp ||
        (botId !== undefined && !entry.targets.some(target => target.botId === botId)))
      if (pending.length !== chain.pending.length) this.#store.putChain({ ...chain, pending })
    }
  }

  stopAll(groupId) {
    this.#checkOpen()
    const events = []
    const stopped = []
    const receipt = this.#store.transaction(() => {
      const group = this.#requireGroup(groupId)
      const stoppedThroughSequence = this.#store.latestSequence(groupId)
      this.#store.putGroup({ ...group, stoppedThroughSequence })
      for (const chain of this.#store.listPaused(groupId)) {
        this.#store.putChain({ ...chain, paused: false, pending: [] })
      }
      const turns = this.#store.listOwedTurns(groupId).filter((turn) => turn.rootSequence <= stoppedThroughSequence)
      this.#stopTurns(turns, stopped, events, 'owner-stop')
      const turnIds = stopped.map(({ turnId }) => turnId)
      events.unshift({ type: 'stopped', groupId, stoppedThroughSequence, turnIds })
      return { stoppedThroughSequence, turnIds }
    })
    this.#publish(events)
    this.#invalidate(stopped)
    this.#schedule()
    return receipt
  }

  #stopTurns(turns, stopped, events, reason) {
    for (const turn of turns) {
      if (turn.status === 'stopped') continue
      const reservation = this.#store.getReservation(turn.operationId)
      if (reservation.text === null) this.#store.deleteReservation(turn.operationId)
      else this.#store.putReservation(turn.operationId, { phase: 'cancel' })
      this.#store.putTurn({ ...turn, deferredMentions: undefined, status: 'stopped', reason,
        ...(turn.steer ? { steer: turn.steer.map(entry => ({ ...entry, state: entry.state === 'sending' ? 'uncertain'
          : ['held', 'next'].includes(entry.state) ? 'stopped' : entry.state })) } : {}) })
      stopped.push(turn)
      events.push(turnEvent('turn-ended', turn, { status: 'stopped', reason }))
    }
  }

  #invalidate(stopped) {
    for (const turn of stopped) {
      this.#retryHeld.delete(turn.operationId)
      const lane = laneKey(turn.botId, turn.groupId)
      const run = this.#active.get(lane)
      if (run?.turn.operationId !== turn.operationId) continue
      this.#active.delete(lane)
      run.controller.abort()
    }
  }

  /** Release retry holds and scan durable reservations; repeated calls share the same lanes. */
  recover() {
    this.#checkOpen()
    this.#ready = true
    this.#retryHeld.clear()
    this.#schedule()
  }

  #schedule() {
    if (!this.#ready || this.#closed || this.#scheduled) return
    this.#scheduled = true
    queueMicrotask(() => {
      this.#scheduled = false
      if (this.#closed) return
      try {
        // A private handoff (or its one retry) finishes before any normal turn
        // queued during it. Otherwise retain the original global FIFO order.
        const owed = this.#store.listOwedTurns()
        const handoffs = new Set(owed.filter(turn => handoffTurn(turn) && turn.status !== 'stopped')
          .map(turn => laneKey(turn.botId, turn.groupId)))
        const seen = new Set()
        for (const turn of owed) {
          const lane = laneKey(turn.botId, turn.groupId)
          if (handoffs.has(lane) && !handoffTurn(turn)) continue
          if (seen.has(lane)) continue
          seen.add(lane)
          if (this.#active.has(lane) || this.#retryHeld.has(turn.operationId) || this.#deleting.has(turn.groupId)) continue
          if (this.#load(turn.botId) >= this.#limitFor(turn.botId)) continue
          const run = { turn, controller: new AbortController(), shown: '' }
          this.#active.set(lane, run)
          void this.#run(run)
        }
      } catch (error) {
        this.#publish([{ type: 'engine-error', stage: 'schedule', error: messageOf(error) }])
      }
      this.#notifyIdle()
    })
  }

  #current(run) {
    return !this.#closed && this.#active.get(laneKey(run.turn.botId, run.turn.groupId)) === run
  }

  async #run(run) {
    const { turn, controller } = run
    let stage = 'prepare'
    try {
      // Let the scheduler install every lane before calling an adapter that may reenter the engine.
      await Promise.resolve()
      if (!this.#current(run)) return
      const reservation = this.#store.getReservation(turn.operationId)
      if (!reservation) return
      if (reservation.phase === 'cancel') {
        stage = 'cancel'
        await this.#runtime.cancel(turn.turnId)
        if (this.#current(run)) this.#store.deleteReservation(turn.operationId)
        return
      }

      const group = this.#requireGroup(turn.groupId)
      if ((!handoffTurn(turn) && !turn.retryOf && turn.rootSequence <= group.stoppedThroughSequence) ||
          !memberIsActive(group, turn)) {
        const events = []
        this.#store.transaction(() => this.#stopTurns([turn], [], events, 'inactive'))
        this.#publish(events)
        return
      }
      if (reservation.text === null) {
        this.#store.transaction(() => {
          const readAttachments = sequence => this.#readAttachments?.(group.id, sequence) ?? []
          const current = this.#store.getTurn(turn.operationId)
          const owed = this.#store.listOwedTurns(group.id)
          const tasks = this.#listTasks?.(group.id) ?? []
          const members = group.members.map(member => ({
            name: member.name,
            state: owed.some(row => row.botId === member.id && (row.status === 'running' || row.operationId === turn.operationId))
              ? '在跑' : owed.some(row => row.botId === member.id && row.status === 'queued') ? '排队' : '空闲',
            tasks: tasks.filter(task => task.assigneeId === member.id && task.status === 'in-progress').map(task => task.number)
          }))
          const member = group.members.find(person => person.id === turn.botId)
          const finishedTurns = this.#store.listTurns(group.id).filter(row =>
            row.botId === turn.botId && !handoffTurn(row) && !row.cliCommand && ['completed', 'quiet', 'error'].includes(row.status))
          const previous = finishedTurns.at(-1)
          const first = Boolean(member.sessionOpening || member.sessionHandoffPath) &&
            !finishedTurns.some(row => row.sessionId === turn.sessionId)
          const taskOpening = this.#taskOpening?.(group.id, turn.botId, previous?.operationId, first)
          let card
          if (first && member.sessionHandoffPath) {
            try { card = this.#readHandoff?.({ botId: turn.botId, groupId: group.id, path: member.sessionHandoffPath }) }
            catch (error) { this.#reportListenerError(error) }
          }
          reservation.text = buildTurnText(this.#store, group, current, readAttachments, members,
            { first, card, ...taskOpening, noPublicReply: previous?.noPublicReply })
          const attachments = current.followUp
            ? current.followUp.mentions.flatMap(({ sequence }) => readAttachments(sequence))
            : readAttachments(turn.rootSequence)
          if (attachments.length) reservation.attachments = attachments
          if (current.followUp) {
            const skills = current.followUp.mentions.flatMap(({ sequence }) => this.#store.getMessage(sequence)?.skills ?? [])
            const unique = [...new Map(skills.map(skill => [JSON.stringify(skill), skill])).values()]
            if (unique.length) reservation.skills = unique.slice(-8)
          }
          this.#store.putReservation(turn.operationId, reservation)
        })
      }
      stage = 'start'
      const delivery = turn.status === 'running' ? 'attach-only' : 'start-or-attach'
      const metadata = {
        delivery, operationId: turn.operationId, turnId: turn.turnId, groupId: turn.groupId,
        rootSequence: turn.rootSequence, sessionId: turn.sessionId, hop: turn.hop,
        ...(turn.steerFrom ? { continuationOf: turn.steerFrom.turnId } : {})
      }
      const payload = { text: reservation.text, metadata }
      if (turn.cliCommand) payload.cliCommand = turn.cliCommand
      if (reservation.attachments) payload.attachments = reservation.attachments
      const spoken = this.#store.getMessage(turn.rootSequence)
      const skills = turn.followUp ? reservation.skills : spoken?.skills
      if (!handoffTurn(turn) && skills?.length) payload.skills = skills
      const stream = await this.#runtime.startTurn(turn.botId, payload, controller.signal)
      if (!this.#current(run)) return
      if (typeof stream?.[Symbol.asyncIterator] !== 'function') throw new Error('Runtime did not return an async stream')
      stage = 'confirm'
      if (turn.status === 'queued') this.#store.putTurn({ ...this.#store.getTurn(turn.operationId), status: 'running' })
      this.#publish([turnEvent('turn-started', turn, { delivery })])
      stage = 'stream'
      let text = ''
      for await (const event of stream) {
        if (!this.#current(run)) return
        switch (event.type) {
          case 'text':
            if (typeof event.delta !== 'string') throw new TypeError('Invalid runtime text delta')
            text += event.delta
            if (!handoffTurn(turn)) this.#show(run, visibleStreamText(text))
            break
          case 'model': {
            if (typeof event.model?.id !== 'string' || typeof event.model?.runtime !== 'string') {
              throw new TypeError('Invalid runtime model event')
            }
            this.#store.putTurn({ ...this.#store.getTurn(turn.operationId), model: event.model })
            this.#publish([turnEvent('turn-model', turn, { model: event.model })])
            break
          }
          case 'usage': {
            try {
              const existing = this.#store.getTurn(turn.operationId)
              const usage = this.#usageFor(event.usage, existing?.usage)
              if (!usage) break
              if (existing) this.#store.putTurn({ ...existing, usage })
              this.#publish([turnEvent('turn-usage', turn, { usage })])
            } catch (error) {
              this.#reportListenerError(error)
            }
            break
          }
          case 'notice': {
            if (handoffTurn(turn)) break
            const message = this.#store.addMessage({
              groupId: turn.groupId, author: { kind: 'notice', name: turn.botName }, text: '',
              runtimeNotice: { ...event.data, operationId: turn.operationId }
            })
            this.#publish([{ type: 'message', groupId: turn.groupId, rootSequence: turn.rootSequence, message }])
            break
          }
          case 'tool':
            this.#publish([turnEvent(event.type, turn, { data: event.data })])
            break
          case 'approval': {
            const data = event.data?.state === 'pending' &&
              this.#store.getTurn(turn.operationId)?.steer?.some(entry => entry.state === 'held') &&
              this.#runtime.canCancelForSteer?.(turn.turnId, event.data.id)
              ? { ...event.data, canCancelForSteer: true } : event.data
            this.#publish([turnEvent('approval', turn, { data })])
            this.#wakeSteer(run)
            break
          }
          case 'steer-ready':
            if (run.steerSending) run.steerAgain = true
            this.#wakeSteer(run)
            break
          case 'end':
          case 'error':
            stage = 'settle'
            run.terminal = true
            if (run.steerSending) await run.steerSending
            if (!this.#current(run)) return
            if (handoffTurn(turn)) this.#finishHandoff(run, event.type === 'end' ? event.text ?? text : '')
            else this.#finish(run, event, event.text ?? text)
            return
          default:
            throw new Error('Unknown runtime event: ' + event.type)
        }
      }
      if (this.#current(run)) throw new Error('Runtime stream closed without a terminal event')
    } catch (error) {
      if (this.#current(run) && handoffTurn(turn) && stage !== 'settle' && stage !== 'cancel') {
        try {
          this.#finishHandoff(run, '')
          controller.abort()
          return
        } catch (settleError) {
          error = settleError
        }
      }
      if (this.#current(run) && this.#storeStillOwes(turn, stage)) {
        this.#retryHeld.add(turn.operationId)
        this.#publish([turnEvent('delivery-error', turn, { stage, error: messageOf(error) })])
        controller.abort()
      }
    } finally {
      if (this.#current(run)) {
        this.#active.delete(laneKey(turn.botId, turn.groupId))
        this.#schedule()
      }
    }
  }

  #storeStillOwes(turn, stage) {
    // Iterator cleanup can fail after a committed terminal event. Report retry errors only for owed work.
    if (stage !== 'settle') return true
    try {
      return Boolean(this.#store.getReservation(turn.operationId))
    } catch {
      return true
    }
  }

  #show(run, text) {
    if (run.shown === text) return
    const replace = !text.startsWith(run.shown)
    const delta = replace ? text : text.slice(run.shown.length)
    run.shown = text
    this.#publish([turnEvent('turn-text', run.turn, { text, delta, replace })])
  }

  #finishHandoff({ turn }, rawText) {
    const events = []
    this.#store.transaction(() => {
      const current = this.#store.getTurn(turn.operationId)
      const group = this.#requireGroup(turn.groupId)
      if (!['running', 'queued'].includes(current?.status) || !memberIsActive(group, turn)) return
      const member = group.members.find(person => person.id === turn.botId)
      const card = cleanHandoffCard(rawText)
      let handoffPath
      if (card && this.#writeHandoff) {
        try { handoffPath = this.#writeHandoff({ ...turn, card }) }
        catch (error) { this.#reportListenerError(error) }
      }
      const status = handoffPath ? 'completed' : 'error'
      this.#store.putTurn({ ...current, status })
      this.#store.deleteReservation(turn.operationId)
      events.push(turnEvent('turn-ended', turn, { status }))
      if (handoffPath) this.#switchSession(group, member, { handoffPath, tokens: turn.tokens }, events)
      else if (turn.attempt === 1 && this.#writeHandoff) {
        this.#queueHandoff(group.id, member, turn.rootSequence, turn.tokens, 2)
      } else {
        this.#sessionNotice(group.id, member, { kind: 'session-handoff-failed' }, events)
      }
    })
    this.#publish(events)
  }

  #finish(run, event, rawText) {
    const { turn } = run
    const events = []
    const settled = this.#store.transaction(() => {
      const current = this.#store.getTurn(turn.operationId)
      const group = this.#requireGroup(turn.groupId)
      if (current.status !== 'running' || (!turn.retryOf && turn.rootSequence <= group.stoppedThroughSequence) ||
          !memberIsActive(group, turn)) return undefined
      const split = event.type === 'end' && (event.usedTools || typeof event.publicText === 'string')
      const text = event.type === 'end' ? finalReplyText(split ? (event.publicText ?? '') : rawText) : null
      const status = event.type === 'error' ? 'error' : text === null ? 'quiet' : 'completed'
      const error = status === 'error' ? messageOf(event.error) : null
      const reply = text === null ? null : this.#store.addMessage({
        groupId: group.id, rootSequence: turn.rootSequence, operationId: turn.operationId, text, createdAt: Date.now(),
        ...(turn.cliCommand ? { commandMessage: true } : {}),
        author: { kind: 'bot', id: turn.botId, name: turn.botName, sessionId: turn.sessionId }
      })
      const handedOff = reply && !turn.cliCommand && !current.suppressHandoff && turn.rootSequence > group.stoppedThroughSequence
        ? replyAudience(text, group, turn.botId, event.handledPeerIds) : []
      const usage = this.#usageFor(event.usage, current.usage) ?? current.usage
      const result = { status, messageSequence: reply?.sequence ?? null, error,
        ...(split && text === null ? { noPublicReply: true } : {}),
        ...(event.model ? { model: event.model } : {}),
        ...(usage ? { usage } : {}) }
      const steerEvents = []
      const steer = this.#finishSteer(group, current, steerEvents)
      this.#store.putTurn({ ...current, deferredMentions: undefined, ...result, ...(steer ? { steer } : {}),
        handoffBotIds: handedOff.map(({ botId }) => botId) })
      this.#writeTurnMeta?.(turn.operationId, event)
      this.#store.deleteReservation(turn.operationId)
      if (reply) events.push({ type: 'message', groupId: group.id, rootSequence: turn.rootSequence, message: reply })
      events.push(turnEvent('turn-ended', turn, result))
      events.push(...steerEvents)
      const followUp = current.deferredMentions?.length && turn.rootSequence > group.stoppedThroughSequence
      if (handedOff.length > 0 || followUp) {
        const chain = this.#store.getChain(turn.rootSequence)
        if (handedOff.length) {
          const targets = handedOff.filter(target => !this.#deferMentions(group.id, target.botId,
            [{ sequence: reply.sequence, start: target.start, end: target.end }]))
          if (targets.length) chain.pending.push({ source: turn, sequence: reply.sequence, targets })
        }
        if (followUp) this.#queueFollowUp(group, chain, current, reply, status)
        this.#relay(group, chain, events)
      }
      const sourceRuntime = (event.model ?? current.model)?.runtime ?? usage?.source
      if (!turn.cliCommand && status !== 'error' && this.#writeHandoff && positiveInt(usage?.contextTokens) && sourceRuntime !== 'cursor') {
        const member = group.members.find(person => person.id === turn.botId)
        let override, globalDefault
        try {
          override = this.#contextLimitFor(turn.botId)
          globalDefault = this.#contextLimitDefault()
        }
        catch (error) { this.#reportListenerError(error) }
        const threshold = contextLimit(usage.contextWindow, override, globalDefault)
        if (usage.contextTokens >= threshold && !this.#rotationBlock(group.id, member, turn.operationId)) {
          this.#queueHandoff(group.id, member, turn.rootSequence, usage.contextTokens)
        }
      }
      return { status, text }
    })
    if (!settled) return
    if (settled.status !== 'error') this.#show(run, settled.text ?? '')
    this.#publish(events)
  }

  #finishSteer(group, turn, events) {
    if (!turn.steer?.length) return undefined
    const member = group.members.find(({ id }) => id === turn.botId)
    const pending = turn.steer.filter(entry => ['held', 'next'].includes(entry.state))
    const canContinue = pending.length && this.#runtime.canContinueSteer?.(turn.turnId, turn.botId, turn.sessionId)
    if (canContinue) {
      for (const batch of steerBatches(turn.steer, 'held', 'next')) {
        const sequences = batch.map(entry => entry.sequence)
        this.#reserve(group.id, sequences[0], member, 0, null, true, events, undefined, undefined, undefined,
          { turnId: turn.turnId, sequences })
      }
    } else if (pending.length) {
      this.#sessionNotice(group.id, member, { kind: 'steer-blocked', operationId: turn.operationId }, events)
    }
    if (turn.steer.some(entry => ['sending', 'uncertain'].includes(entry.state))) {
      this.#sessionNotice(group.id, member, { kind: 'steer-uncertain', operationId: turn.operationId }, events)
    }
    return turn.steer.map(entry => ({ ...entry, state: entry.state === 'sending' ? 'uncertain'
      : ['held', 'next'].includes(entry.state) ? (canContinue ? 'queued' : 'blocked') : entry.state }))
  }

  whenIdle() {
    return this.#scheduled || this.#active.size > 0 || this.#deleting.size > 0
      ? new Promise((resolve) => this.#idleWaiters.add(resolve))
      : Promise.resolve()
  }

  #notifyIdle() {
    if (this.#scheduled || this.#active.size > 0 || this.#deleting.size > 0) return
    for (const resolve of this.#idleWaiters) resolve()
    this.#idleWaiters.clear()
  }

  /** Detach this process and leave the durable state available for another engine. */
  close() {
    if (this.#closed) return
    this.#closed = true
    this.#scheduled = false
    this.#listeners.clear()
    const runs = [...this.#active.values()]
    this.#active.clear()
    for (const run of runs) run.controller.abort()
    this.#notifyIdle()
  }
}
