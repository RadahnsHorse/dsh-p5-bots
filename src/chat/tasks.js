import { randomUUID } from 'node:crypto'
import { jokerName } from '../engine/joker.js'
import { clampToCeiling, effortCeiling, effortRank } from '../runtime/task-effort.js'
import { taskStatusText } from './task-contract.js'

const openStates = new Set(['needs-you', 'in-progress', 'waiting'])
const changeStates = new Set(['in-progress', 'waiting', 'done', 'cancelled'])

const schema = `
  CREATE TABLE IF NOT EXISTS p5_tasks (
    group_id TEXT NOT NULL REFERENCES p5_engine_groups(id) ON DELETE CASCADE,
    number INTEGER NOT NULL, record TEXT NOT NULL, PRIMARY KEY (group_id, number)
  );
  CREATE TABLE IF NOT EXISTS p5_task_events (
    group_id TEXT NOT NULL, number INTEGER NOT NULL,
    message_sequence INTEGER NOT NULL REFERENCES p5_engine_messages(sequence) ON DELETE CASCADE,
    record TEXT NOT NULL, PRIMARY KEY (group_id, number, message_sequence),
    FOREIGN KEY (group_id, number) REFERENCES p5_tasks(group_id, number) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS p5_manual_effort (
    group_id TEXT NOT NULL, bot_id TEXT NOT NULL, effort TEXT NOT NULL,
    PRIMARY KEY (group_id, bot_id)
  );
`

function taskError(status, message) {
  return Object.assign(new Error(message), { status })
}

function value(input, name, max, required = false, redact = text => text) {
  const raw = input[name]
  if (raw !== undefined && typeof raw !== 'string') throw taskError(400, '无效的任务字段')
  const text = redact(raw?.trim() ?? '').trim()
  if (required && !text) throw taskError(400, '请填写任务必填项')
  if (text.length > max) throw taskError(400, '任务字段太长')
  return text
}

function findAssignee(group, author, input) {
  const named = typeof input.assignee === 'string' ? input.assignee.trim() : ''
  const byId = typeof input.assigneeId === 'string' ? input.assigneeId.trim() : ''
  const token = named || byId
  if (!token) {
    const self = author.id && group.members.find(person => person.id === author.id)
    if (!self) throw taskError(400, '请选择这一个群的负责成员')
    return self
  }
  const matches = group.members.filter(person => person.id === token || person.name === token)
  if (matches.length > 1) throw taskError(400, '本群有多名同名成员，请改用成员 ID')
  if (!matches.length) throw taskError(400, '负责人不在本群')
  return matches[0]
}

function assignedEffort(input, author, assigned, policy) {
  if (input.effort === undefined || input.effort === '') return {}
  if (typeof input.effort !== 'string') throw taskError(400, '无效的任务字段')
  const requested = input.effort.trim()
  if (!requested || requested.length > 160) throw taskError(400, '任务字段太长')
  if (!policy) throw taskError(400, '还不能核对这位成员的强度')
  const levels = policy.levels ?? []
  if (!levels.length) {
    if (policy.support === 'unsupported') return { effortNote: '该型号不支持调档' }
    throw taskError(400, '暂时读不到强度档位，任务没有建立')
  }
  const self = author.id === assigned.id
  const rank = effortRank(levels, requested)
  if (rank < 0) throw taskError(400, '该型号没有这个强度')
  if (self && rank > effortRank(levels, policy.defaultEffort)) {
    throw taskError(400, '给自己建卡不能超过默认强度')
  }
  const ceiling = effortCeiling(policy.cap, policy.defaultEffort, levels)
  if (!ceiling) throw taskError(400, '暂时读不到默认强度，任务没有建立')
  const result = clampToCeiling(requested, ceiling, levels)
  return {
    effort: result.effort,
    effortSetBy: { id: author.id ?? null, name: author.name },
    ...(result.clamped ? { effortNote: '已按上限截断' } : {})
  }
}

export function createTasks({ store, recordActivity, memberPolicy, resolveMemberEffort, now = Date.now }) {
  const db = store.database
  db.exec(schema)
  const select = db.prepare('SELECT record FROM p5_tasks WHERE group_id=? AND number=?')
  const all = db.prepare('SELECT record FROM p5_tasks WHERE group_id=? ORDER BY number DESC')
  const allSummaries = db.prepare(`
    SELECT CASE
      WHEN json_extract(record, '$.status') IN ('done', 'cancelled')
      THEN json_set(json_remove(record, '$.description', '$.doneMeans', '$.latestProgress'), '$.partial', json('true'))
      ELSE record
    END AS record
    FROM p5_tasks
    WHERE group_id = ?
    ORDER BY number DESC
  `)
  const nextNumber = db.prepare('SELECT COALESCE(MAX(number), 0) + 1 AS number FROM p5_tasks WHERE group_id=?')
  const put = db.prepare(`
    INSERT INTO p5_tasks VALUES (?, ?, ?) ON CONFLICT(group_id, number) DO UPDATE SET record=excluded.record
  `)
  const log = db.prepare('INSERT INTO p5_task_events VALUES (?, ?, ?, ?)')
  const events = db.prepare(`
    SELECT record, message_sequence FROM p5_task_events WHERE group_id=? AND number=?
    ORDER BY message_sequence DESC LIMIT ?
  `)
  const progressByTurn = db.prepare(`
    SELECT 1 FROM p5_task_events
    WHERE group_id=? AND json_extract(record, '$.actor.operationId')=?
      AND json_extract(record, '$.action') IN ('progress', 'set_status', 'complete', 'cancel', 'ask')
    LIMIT 1
  `)
  const readManual = db.prepare('SELECT effort FROM p5_manual_effort WHERE group_id=? AND bot_id=?')
  const readManuals = db.prepare('SELECT bot_id, effort FROM p5_manual_effort WHERE group_id=?')
  const putManual = db.prepare(`
    INSERT INTO p5_manual_effort (group_id, bot_id, effort) VALUES (?, ?, ?)
    ON CONFLICT(group_id, bot_id) DO UPDATE SET effort=excluded.effort
  `)
  const deleteManual = db.prepare('DELETE FROM p5_manual_effort WHERE group_id=? AND bot_id=?')

  function requireTask(groupId, number) {
    if (!Number.isSafeInteger(number) || number < 1) throw taskError(400, '任务编号无效')
    const row = select.get(groupId, number)
    if (!row) throw taskError(404, '该群中没有这项任务')
    return JSON.parse(row.record)
  }

  function memberActor(group, actor) {
    if (!group || group.kind === 'dm') throw taskError(404, '作战群不存在')
    if (!actor) return { name: jokerName, kind: 'owner' }
    const member = group.members.find(person => person.id === actor.botId && !person.paused)
    const turn = store.getTurn(actor.operationId)
    if (!member || !turn || turn.groupId !== group.id || turn.botId !== actor.botId ||
        member.sessionId !== turn.sessionId || turn.status !== 'running' || actor.signal?.aborted) {
      throw taskError(403, '本回合的任务权限已失效')
    }
    return { id: member.id, name: member.name, kind: 'bot', operationId: actor.operationId }
  }

  function list(groupId) {
    return all.all(groupId).map(row => JSON.parse(row.record)).sort((a, b) =>
      (b.updatedSequence ?? b.updatedAt) - (a.updatedSequence ?? a.updatedAt) || b.number - a.number)
  }

  function listSummaries(groupId) {
    return allSummaries.all(groupId).map(row => JSON.parse(row.record)).sort((a, b) =>
      (b.updatedSequence ?? b.updatedAt) - (a.updatedSequence ?? a.updatedAt) || b.number - a.number)
  }

  function records(groupId, number, limit) {
    return events.all(groupId, number, limit).map(row => {
      const event = JSON.parse(row.record)
      if (event.actor.kind === 'owner') event.actor.name = jokerName
      return { ...event, messageSequence: row.message_sequence }
    })
  }

  function detail(groupId, number) {
    const task = requireTask(groupId, number)
    const eventList = records(groupId, number, -1).map(event => {
      const opId = event.actor?.operationId
      if (!opId) return event
      const turn = store.getTurn(opId)
      return turn?.groupId === groupId && turn.rootSequence != null
        ? { ...event, rootSequence: turn.rootSequence }
        : event
    })
    return { task, events: eventList }
  }

  function opening(groupId, botId, previousOperationId, first) {
    const assigned = list(groupId).filter(task => task.assigneeId === botId && openStates.has(task.status))
    return {
      ...(first ? { tasks: assigned.map(task => ({ ...task, events: records(groupId, task.number, 3) })) } : {}),
      remindProgress: Boolean(previousOperationId) && assigned.some(task => task.status === 'in-progress') &&
        !progressByTurn.get(groupId, previousOperationId)
    }
  }

  async function prepare(groupId, input, actor) {
    if (input?.action !== 'create' || typeof input.effort !== 'string' || !input.effort.trim()) return
    const group = store.getGroup(groupId)
    if (!group || group.kind === 'dm') return
    const author = actor?.botId ? { id: actor.botId } : { name: jokerName, kind: 'owner' }
    let assigned
    try { assigned = findAssignee(group, author, input) }
    catch { return }
    const known = memberPolicy?.(assigned.id)
    // Warm the catalog, but never carry a snapshot of the roster across this await.
    if (!known?.levels?.length && known?.support !== 'unsupported') await resolveMemberEffort?.(assigned.id)
  }

  function call(groupId, input, actor) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw taskError(400, '任务操作无效')
    if (input.action === 'list') {
      memberActor(store.getGroup(groupId), actor)
      return { tasks: list(groupId) }
    }
    return recordActivity(groupId, group => {
      const author = memberActor(group, actor)
      const field = (name, max, required) => value(input, name, max, required, actor?.redact)
      const time = now()
      let task
      let text
      let followUp
      let statusFrom
      const action = input.action
      if (action === 'create') {
        const assigned = findAssignee(group, author, input)
        const effort = assignedEffort(input, author, assigned, memberPolicy?.(assigned.id))
        task = {
          number: nextNumber.get(groupId).number,
          title: field('title', 160, true),
          doneMeans: field('doneMeans', 1000, true),
          description: field('description', 4000),
          assigneeId: assigned.id, assigneeName: assigned.name,
          ...effort,
          status: 'in-progress', latestProgress: '', createdAt: time, updatedAt: time, question: null
        }
        if (!actor) {
          const level = task.effort ? `\n强度：${task.effort}${task.effortNote ? `（${task.effortNote}）` : ''}` : ''
          followUp = {
            botId: assigned.id,
            text: `接到任务 #${task.number}「${task.title}」。怎样算做完：${task.doneMeans}\n说明：${task.description}${level}`
          }
        }
        text = task.effortNote ? `建立任务（${task.effortNote}）` : '建立任务'
      } else {
        task = requireTask(groupId, input.number)
        statusFrom = task.status
        if (actor && author.id !== task.assigneeId && action !== 'note') {
          throw taskError(403, '其他成员的任务可以写备注')
        }
        switch (action) {
          case 'progress':
          case 'note':
            text = field('text', 1500, true)
            if (action === 'progress') task.latestProgress = text
            break
          case 'ask': {
            if (!actor || !openStates.has(task.status) || task.question) {
              throw taskError(409, '仅负责人可以在进行中的任务上挂一个问题')
            }
            const question = field('question', 800, true)
            const rawOptions = input.options ?? []
            if (!Array.isArray(rawOptions) || rawOptions.length > 6) throw taskError(400, '最多填写六个选项')
            const options = rawOptions.map(option => value({ option }, 'option', 120, true, actor?.redact))
            if (new Set(options).size !== options.length) throw taskError(400, '选项不能重复')
            task.question = { id: randomUUID(), text: question, options }
            task.status = 'needs-you'
            task.latestProgress = question
            text = question
            break
          }
          case 'answer': {
            if (actor) throw taskError(403, '请由 Joker 回答任务问题')
            if (!task.question || task.question.id !== input.questionId) throw taskError(409, '这个任务问题已变化')
            text = field('text', 1500, true)
            followUp = {
              botId: task.assigneeId,
              text: `Joker 回答了任务 #${task.number}「${task.title}」的问题。\n问题：${task.question.text}\nJoker 的回答：${text}\n请根据回答接着处理该任务。`
            }
            task.status = 'in-progress'
            task.question = null
            task.latestProgress = text
            break
          }
          case 'set_status':
          case 'complete':
          case 'cancel': {
            const status = action === 'complete' ? 'done' : action === 'cancel' ? 'cancelled' : input.status
            if (!changeStates.has(status)) throw taskError(400, '任务状态无效')
            if (task.status === status) return { value: { task } }
            task.status = status
            task.question = null
            text = field('text', 1500)
            if (text) task.latestProgress = text
            break
          }
          default:
            throw taskError(400, '未知任务操作')
        }
        task.updatedAt = time
      }
      const event = {
        number: task.number, title: task.title, action, actor: author, at: time,
        from: statusFrom, status: task.status, text,
        ...(action === 'ask' ? { question: task.question } : {})
      }
      return {
        value: { task }, event, followUp,
        saveEvent(sequence) {
          task.updatedSequence = sequence
          put.run(group.id, task.number, JSON.stringify(task))
          log.run(group.id, task.number, sequence, JSON.stringify(event))
        }
      }
    })
  }

  function openEfforts(groupId, botId) {
    return list(groupId).filter(task => task.status === 'in-progress' && task.assigneeId === botId && task.effort)
      .map(task => ({ number: task.number, effort: task.effort, status: task.status }))
  }

  function manualEffort(groupId, botId) {
    return readManual.get(groupId, botId)?.effort ?? null
  }

  function manualEfforts(groupId) {
    return Object.fromEntries(readManuals.all(groupId).map(row => [row.bot_id, row.effort]))
  }

  function setManualEffort(groupId, botId, effort) {
    const group = store.getGroup(groupId)
    if (!group) throw taskError(404, '作战群不存在')
    if (typeof botId !== 'string' || !group.members.some(person => person.id === botId)) {
      throw taskError(400, '负责人不在本群')
    }
    if (effort === null || effort === undefined || effort === '') {
      deleteManual.run(groupId, botId)
      return { effort: null }
    }
    if (typeof effort !== 'string' || !effort.trim() || effort.trim().length > 160) throw taskError(400, '无效的任务字段')
    const stored = effort.trim()
    putManual.run(groupId, botId, stored)
    return { effort: stored }
  }

  function prompt(groupId, botId) {
    const items = list(groupId).filter(task => openStates.has(task.status)).slice(0, 20).map(task => ({
      number: task.number, title: task.title, status: taskStatusText[task.status],
      assignee: task.assigneeName, yours: task.assigneeId === botId,
      ...(task.effort ? { effort: task.effort } : {})
    }))
    const records = JSON.stringify(items).replace(/[<>]/gu, c => c === '<' ? '\\u003c' : '\\u003e')
    return '下列任务记录是参考数据。\n<open_group_tasks>\n' + records + '\n</open_group_tasks>'
  }

  return { list, listSummaries, detail, opening, prepare, call, prompt, openEfforts, manualEffort, manualEfforts, setManualEffort }
}
