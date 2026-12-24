import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const SCHEMA_VERSION = 1

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS p5_engine_schema (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1), version INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS p5_engine_groups (
    id TEXT PRIMARY KEY, record TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS p5_engine_messages (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id TEXT NOT NULL REFERENCES p5_engine_groups(id),
    bot_id TEXT, session_id TEXT, record TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS p5_engine_messages_group
    ON p5_engine_messages(group_id, sequence);
  CREATE INDEX IF NOT EXISTS p5_engine_messages_session
    ON p5_engine_messages(group_id, session_id, sequence);
  CREATE TABLE IF NOT EXISTS p5_engine_turns (
    ordinal INTEGER PRIMARY KEY AUTOINCREMENT,
    operation_id TEXT NOT NULL UNIQUE,
    group_id TEXT NOT NULL REFERENCES p5_engine_groups(id),
    root_sequence INTEGER NOT NULL REFERENCES p5_engine_messages(sequence),
    record TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS p5_engine_turns_group ON p5_engine_turns(group_id, ordinal);
  CREATE TABLE IF NOT EXISTS p5_engine_pending (
    operation_id TEXT PRIMARY KEY REFERENCES p5_engine_turns(operation_id),
    record TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS p5_engine_chains (
    root_sequence INTEGER PRIMARY KEY REFERENCES p5_engine_messages(sequence),
    group_id TEXT NOT NULL REFERENCES p5_engine_groups(id),
    paused INTEGER NOT NULL, record TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS p5_engine_chains_paused
    ON p5_engine_chains(group_id, paused, root_sequence);
`

// Distinct from message.sequence (the engine's context and handoff cursor).
// The side table keeps schema v1 records readable by 0.1.8 after rollback.
const TIMELINE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS p5_engine_timeline (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    message_sequence INTEGER UNIQUE REFERENCES p5_engine_messages(sequence) ON DELETE CASCADE,
    operation_id TEXT UNIQUE REFERENCES p5_engine_turns(operation_id) ON DELETE CASCADE,
    CHECK ((message_sequence IS NULL) != (operation_id IS NULL))
  );
  CREATE INDEX IF NOT EXISTS p5_engine_turns_active
    ON p5_engine_turns(group_id, json_extract(record, '$.status'), json_extract(record, '$.botId'))
    WHERE json_extract(record, '$.status') IN ('running', 'queued');
  CREATE INDEX IF NOT EXISTS p5_engine_turns_bot_ord
    ON p5_engine_turns(group_id, json_extract(record, '$.botId'), ordinal)
    WHERE json_extract(record, '$.kind') IS NOT 'session-handoff';
  CREATE INDEX IF NOT EXISTS p5_engine_turns_session_op
    ON p5_engine_turns(group_id, json_extract(record, '$.sessionId'), operation_id)
    WHERE json_extract(record, '$.kind') IS NOT 'session-handoff';
`

const read = (row) => row && JSON.parse(row.record)
const readTurn = (row) => row && { ...read(row), timelineSequence: row.timeline_sequence }
const readMessage = (row) => row && { createdAt: null, ...read(row), sequence: row.sequence, timelineSequence: row.timeline_sequence }

export class SqliteStore {
  #db
  #statements = new Map()
  #closed = false
  #inTransaction = false

  constructor(path, { busyTimeout = 5000 } = {}) {
    if (typeof path !== 'string' || !path) throw new TypeError('Pass an explicit SQLite path')
    this.#db = new DatabaseSync(path)
    try {
      this.#db.exec(busyTimeout === 0 ? 'PRAGMA busy_timeout = 0;' : 'PRAGMA busy_timeout = 5000;')
      this.#db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
      this.transaction(() => {
        // Check existing versions before attempting any schema writes.
        const exists = this.#db.prepare(
          "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'p5_engine_schema'"
        ).get()
        if (exists) {
          const found = this.#db.prepare('SELECT version FROM p5_engine_schema WHERE singleton = 1').get()
          if (found?.version !== SCHEMA_VERSION) throw new Error('Unsupported engine schema version')
        } else {
          this.#db.exec(SCHEMA)
          this.#db.prepare('INSERT INTO p5_engine_schema VALUES (1, ?)').run(SCHEMA_VERSION)
        }
        this.#db.exec(TIMELINE_SCHEMA)
        // Legacy tables have separate counters. Place reservations after their triggering message,
        // using the turn ordinal to order reservations from the same message.
        this.#db.exec(`
          INSERT INTO p5_engine_timeline (message_sequence, operation_id)
          SELECT message_sequence, operation_id FROM (
            SELECT m.sequence AS message_sequence, NULL AS operation_id, m.sequence AS anchor, 0 AS turn_order
            FROM p5_engine_messages m LEFT JOIN p5_engine_timeline e ON e.message_sequence = m.sequence
            WHERE e.sequence IS NULL
            UNION ALL
            SELECT NULL, t.operation_id, COALESCE(json_extract(t.record, '$.trigger.sequence'), t.root_sequence), t.ordinal
            FROM p5_engine_turns t LEFT JOIN p5_engine_timeline e ON e.operation_id = t.operation_id
            WHERE e.sequence IS NULL
          ) ORDER BY anchor, turn_order;
        `)
      })
    } catch (error) {
      this.close()
      throw error
    }
  }

  static fromDshHome(dshHome) {
    if (typeof dshHome !== 'string' || !dshHome.trim()) throw new TypeError('Pass DSH_HOME explicitly')
    const path = join(dshHome, 'storages', 'dsh-p5-bots', 'bots.sqlite')
    mkdirSync(dirname(path), { recursive: true })
    return new SqliteStore(path)
  }

  #checkOpen() {
    if (this.#closed) throw new Error('Engine store is closed')
  }

  get database() {
    this.#checkOpen()
    return this.#db
  }

  #statement(sql) {
    this.#checkOpen()
    if (!this.#statements.has(sql)) this.#statements.set(sql, this.#db.prepare(sql))
    return this.#statements.get(sql)
  }

  transaction(write) {
    this.#checkOpen()
    if (this.#inTransaction) throw new Error('Nested engine store transaction')
    this.#db.exec('BEGIN IMMEDIATE')
    this.#inTransaction = true
    try {
      const result = write()
      if (typeof result?.then === 'function') throw new Error('Engine store transactions are synchronous')
      this.#db.exec('COMMIT')
      return result
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    } finally {
      this.#inTransaction = false
    }
  }

  getGroup(id) {
    return read(this.#statement('SELECT record FROM p5_engine_groups WHERE id = ?').get(id))
  }

  listGroups() {
    return this.#statement('SELECT record FROM p5_engine_groups ORDER BY rowid').all().map(read)
  }

  putGroup(group) {
    this.#statement(`
      INSERT INTO p5_engine_groups VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET record = excluded.record
    `).run(group.id, JSON.stringify(group))
  }

  deleteGroup(groupId) {
    this.#statement(`
      DELETE FROM p5_engine_pending WHERE operation_id IN (
        SELECT operation_id FROM p5_engine_turns WHERE group_id = ?
      )
    `).run(groupId)
    this.#statement('DELETE FROM p5_engine_chains WHERE group_id = ?').run(groupId)
    this.#statement('DELETE FROM p5_engine_turns WHERE group_id = ?').run(groupId)
    // Task rows reference groups and messages. Delete them here so a connection
    // with foreign keys disabled cannot leave p5_tasks / p5_task_events behind.
    if (this.#hasTable('p5_task_events')) {
      this.#statement('DELETE FROM p5_task_events WHERE group_id = ?').run(groupId)
    }
    if (this.#hasTable('p5_tasks')) {
      this.#statement('DELETE FROM p5_tasks WHERE group_id = ?').run(groupId)
    }
    this.#statement('DELETE FROM p5_engine_messages WHERE group_id = ?').run(groupId)
    return this.#statement('DELETE FROM p5_engine_groups WHERE id = ?').run(groupId).changes > 0
  }

  #hasTable(name) {
    return Boolean(this.#statement(
      "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?"
    ).get(name))
  }

  addMessage(message) {
    const add = () => {
      const { author, groupId } = message
      const { lastInsertRowid } = this.#statement(`
        INSERT INTO p5_engine_messages (group_id, bot_id, session_id, record) VALUES (?, ?, ?, ?)
      `).run(groupId, author.id ?? null, author.sessionId ?? null, JSON.stringify(message))
      const sequence = Number(lastInsertRowid)
      const timeline = this.#statement('INSERT INTO p5_engine_timeline (message_sequence) VALUES (?)').run(sequence)
      return { ...message, sequence, timelineSequence: Number(timeline.lastInsertRowid) }
    }
    return this.#inTransaction ? add() : this.transaction(add)
  }

  getMessage(sequence) {
    return readMessage(this.#statement(`
      SELECT m.sequence, m.record, e.sequence AS timeline_sequence FROM p5_engine_messages m
      JOIN p5_engine_timeline e ON e.message_sequence = m.sequence WHERE m.sequence = ?
    `).get(sequence))
  }

  readMessages(groupId, { after = 0, before = Infinity, limit = 40, excludeBotId, excludeSequence, excludeCommands = false } = {}) {
    return this.#statement(`
      SELECT m.sequence, m.record, e.sequence AS timeline_sequence FROM p5_engine_messages m
      JOIN p5_engine_timeline e ON e.message_sequence = m.sequence
      WHERE m.group_id = ? AND m.sequence > ? AND m.sequence < ?
        AND (? IS NULL OR m.bot_id IS NOT ?) AND m.sequence IS NOT ?
        AND (? = 0 OR COALESCE(json_extract(m.record, '$.commandMessage'), 0) = 0)
      ORDER BY m.sequence DESC LIMIT ?
    `).all(groupId, after, before, excludeBotId ?? null, excludeBotId ?? null, excludeSequence ?? null, Number(excludeCommands), limit)
      .reverse().map(readMessage)
  }

  latestSequence(groupId) {
    return this.#statement('SELECT MAX(sequence) AS sequence FROM p5_engine_messages WHERE group_id = ?')
      .get(groupId).sequence ?? 0
  }

  lastSpoken(groupId, sessionId) {
    return this.#statement(`
      SELECT MAX(sequence) AS sequence FROM p5_engine_messages
      WHERE group_id = ? AND session_id = ? AND json_extract(record, '$.commandMessage') IS NOT 1
    `).get(groupId, sessionId).sequence ?? 0
  }

  addTurn(turn) {
    const add = () => {
      this.#statement(`
        INSERT INTO p5_engine_turns (operation_id, group_id, root_sequence, record) VALUES (?, ?, ?, ?)
      `).run(turn.operationId, turn.groupId, turn.rootSequence, JSON.stringify(turn))
      this.#statement('INSERT INTO p5_engine_timeline (operation_id) VALUES (?)').run(turn.operationId)
    }
    return this.#inTransaction ? add() : this.transaction(add)
  }

  putTurn({ timelineSequence, ...turn }) {
    this.#statement('UPDATE p5_engine_turns SET record = ? WHERE operation_id = ?')
      .run(JSON.stringify(turn), turn.operationId)
  }

  getTurn(operationId) {
    return readTurn(this.#statement(`
      SELECT t.record, e.sequence AS timeline_sequence FROM p5_engine_turns t
      JOIN p5_engine_timeline e ON e.operation_id = t.operation_id WHERE t.operation_id = ?
    `).get(operationId))
  }

  listTurns(groupId) {
    return this.#statement(`
      SELECT t.record, e.sequence AS timeline_sequence FROM p5_engine_turns t
      JOIN p5_engine_timeline e ON e.operation_id = t.operation_id
      WHERE t.group_id = ? ORDER BY t.ordinal
    `).all(groupId).map(readTurn)
  }

  listActiveTurnCounts() {
    return this.#statement(`
      SELECT group_id, json_extract(record, '$.status') AS status, json_extract(record, '$.botId') AS bot_id, COUNT(*) AS count
      FROM p5_engine_turns
      WHERE json_extract(record, '$.status') IN ('running', 'queued')
      GROUP BY group_id, status, bot_id
    `).all().map(row => ({ groupId: row.group_id, status: row.status, botId: row.bot_id, count: Number(row.count) }))
  }

  #expandRetryAncestors(groupId, selected) {
    const visited = new Set(selected.keys())
    let pending = []
    for (const { turn } of selected.values()) {
      if (turn.retryOf && !visited.has(turn.retryOf)) {
        visited.add(turn.retryOf)
        pending.push(turn.retryOf)
      }
    }
    const stmt = this.#statement(`
      SELECT t.ordinal, t.operation_id, t.record, e.sequence AS timeline_sequence
      FROM p5_engine_turns t
      JOIN p5_engine_timeline e ON e.operation_id = t.operation_id
      WHERE t.group_id = ?
        AND json_extract(t.record, '$.kind') IS NOT 'session-handoff'
        AND t.operation_id IN (SELECT value FROM json_each(?))
    `)
    while (pending.length > 0) {
      const next = []
      for (const row of stmt.all(groupId, JSON.stringify(pending))) {
        const turn = readTurn(row)
        selected.set(row.operation_id, { ordinal: Number(row.ordinal), turn })
        if (turn.retryOf && !visited.has(turn.retryOf)) {
          visited.add(turn.retryOf)
          next.push(turn.retryOf)
        }
      }
      pending = next
    }
    return [...selected.values()].sort((a, b) => a.ordinal - b.ordinal).map(entry => entry.turn)
  }

  listWindowTurns(groupId, { minTimeline = 0, operationIds = [] } = {}) {
    const opJson = JSON.stringify(operationIds.filter(Boolean))
    const rows = this.#statement(`
      SELECT t.ordinal, t.operation_id, t.record, e.sequence AS timeline_sequence
      FROM p5_engine_timeline e
      JOIN p5_engine_turns t ON t.operation_id = e.operation_id
      WHERE e.sequence >= ? AND t.group_id = ?
        AND json_extract(t.record, '$.kind') IS NOT 'session-handoff'
      UNION
      SELECT t.ordinal, t.operation_id, t.record, e.sequence AS timeline_sequence
      FROM p5_engine_turns t
      JOIN p5_engine_timeline e ON e.operation_id = t.operation_id
      WHERE t.group_id = ?
        AND json_extract(t.record, '$.kind') IS NOT 'session-handoff'
        AND t.operation_id IN (SELECT value FROM json_each(?))
      UNION
      SELECT t.ordinal, t.operation_id, t.record, e.sequence AS timeline_sequence
      FROM p5_engine_turns t
      JOIN p5_engine_timeline e ON e.operation_id = t.operation_id
      WHERE t.group_id = ?
        AND json_extract(t.record, '$.kind') IS NOT 'session-handoff'
        AND json_extract(t.record, '$.status') IN ('running', 'queued')
      UNION
      SELECT t.ordinal, t.operation_id, t.record, e.sequence AS timeline_sequence
      FROM p5_engine_turns t
      JOIN p5_engine_timeline e ON e.operation_id = t.operation_id
      WHERE t.ordinal IN (
        SELECT MAX(ordinal)
        FROM p5_engine_turns
        WHERE group_id = ? AND json_extract(record, '$.kind') IS NOT 'session-handoff'
        GROUP BY json_extract(record, '$.botId')
      )
    `).all(minTimeline, groupId, groupId, opJson, groupId, groupId)
    const selected = new Map()
    for (const row of rows) {
      selected.set(row.operation_id, { ordinal: Number(row.ordinal), turn: readTurn(row) })
    }
    return this.#expandRetryAncestors(groupId, selected)
  }

  listPageTurns(groupId, { minTimeline = 0, maxTimeline = Infinity, operationIds = [] } = {}) {
    const hasMax = Number.isFinite(maxTimeline)
    const opJson = JSON.stringify(operationIds.filter(Boolean))
    const rows = this.#statement(`
      SELECT t.ordinal, t.operation_id, t.record, e.sequence AS timeline_sequence
      FROM p5_engine_timeline e
      JOIN p5_engine_turns t ON t.operation_id = e.operation_id
      WHERE e.sequence >= ? AND (? = 0 OR e.sequence <= ?)
        AND t.group_id = ?
        AND json_extract(t.record, '$.kind') IS NOT 'session-handoff'
      UNION
      SELECT t.ordinal, t.operation_id, t.record, e.sequence AS timeline_sequence
      FROM p5_engine_turns t
      JOIN p5_engine_timeline e ON e.operation_id = t.operation_id
      WHERE t.group_id = ?
        AND json_extract(t.record, '$.kind') IS NOT 'session-handoff'
        AND t.operation_id IN (SELECT value FROM json_each(?))
    `).all(minTimeline, hasMax ? 1 : 0, hasMax ? maxTimeline : 0, groupId, groupId, opJson)
    const selected = new Map()
    for (const row of rows) {
      selected.set(row.operation_id, { ordinal: Number(row.ordinal), turn: readTurn(row) })
    }
    return this.#expandRetryAncestors(groupId, selected)
  }

  turnRounds(groupId, turns) {
    const pairs = new Set()
    const sessionIds = new Set()
    for (const turn of turns ?? []) {
      if (!turn?.operationId || !turn.botId || !turn.sessionId) continue
      pairs.add(`${turn.botId}\0${turn.sessionId}`)
      sessionIds.add(turn.sessionId)
    }
    const rounds = new Map()
    if (!sessionIds.size) return rounds
    const rows = this.#statement(`
      SELECT t.operation_id,
             json_extract(t.record, '$.botId') AS bot_id,
             json_extract(t.record, '$.sessionId') AS session_id,
             e.sequence AS timeline_sequence
      FROM p5_engine_turns t
      JOIN p5_engine_timeline e ON e.operation_id = t.operation_id
      WHERE t.group_id = ?
        AND json_extract(t.record, '$.kind') IS NOT 'session-handoff'
        AND json_extract(t.record, '$.sessionId') IN (SELECT value FROM json_each(?))
      ORDER BY e.sequence ASC, t.operation_id ASC
    `).all(groupId, JSON.stringify([...sessionIds]))
    const counters = new Map()
    for (const row of rows) {
      const key = `${row.bot_id}\0${row.session_id}`
      if (!pairs.has(key)) continue
      const next = (counters.get(key) ?? 0) + 1
      counters.set(key, next)
      rounds.set(row.operation_id, next)
    }
    return rounds
  }

  listOwedTurns(groupId) {
    return this.#statement(`
      SELECT t.record, e.sequence AS timeline_sequence FROM p5_engine_pending p
      JOIN p5_engine_turns t ON t.operation_id = p.operation_id
      JOIN p5_engine_timeline e ON e.operation_id = t.operation_id
      WHERE (? IS NULL OR t.group_id = ?) ORDER BY t.ordinal
    `).all(groupId ?? null, groupId ?? null).map(readTurn)
  }

  getChain(rootSequence) {
    return read(this.#statement('SELECT record FROM p5_engine_chains WHERE root_sequence = ?').get(rootSequence))
  }

  putChain(chain) {
    this.#statement(`
      INSERT INTO p5_engine_chains VALUES (?, ?, ?, ?)
      ON CONFLICT(root_sequence) DO UPDATE SET paused = excluded.paused, record = excluded.record
    `).run(chain.rootSequence, chain.groupId, Number(chain.paused), JSON.stringify(chain))
  }

  listPaused(groupId) {
    return this.#statement(`
      SELECT record FROM p5_engine_chains WHERE group_id = ? AND paused = 1 ORDER BY root_sequence
    `).all(groupId).map(read)
  }

  getReservation(operationId) {
    return read(this.#statement('SELECT record FROM p5_engine_pending WHERE operation_id = ?').get(operationId))
  }

  putReservation(operationId, reservation) {
    this.#statement(`
      INSERT INTO p5_engine_pending VALUES (?, ?) ON CONFLICT(operation_id) DO UPDATE SET record = excluded.record
    `).run(operationId, JSON.stringify(reservation))
  }

  deleteReservation(operationId) {
    this.#statement('DELETE FROM p5_engine_pending WHERE operation_id = ?').run(operationId)
  }

  close() {
    if (this.#inTransaction) throw new Error('Cannot close a store during a transaction')
    if (this.#closed) return
    this.#db.close()
    this.#closed = true
    this.#statements.clear()
  }
}
