import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { RuntimeFault } from './errors.js'

const interrupted = JSON.stringify({ type: 'error', error: '宿主退出时回合已开始。请检查运行结果后手动重发。' })
const cancelled = JSON.stringify({ type: 'error', error: '回合已取消' })

const schema = `
  CREATE TABLE IF NOT EXISTS p5_runtime_host (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1), pid INTEGER NOT NULL, stamp TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS p5_runtime_turns (
    id TEXT PRIMARY KEY, fingerprint TEXT, bot TEXT, session TEXT, state TEXT NOT NULL, terminal TEXT
  );
  CREATE TABLE IF NOT EXISTS p5_runtime_sessions (
    bot TEXT NOT NULL, session TEXT NOT NULL, adapter TEXT NOT NULL,
    provider_session TEXT, history TEXT,
    PRIMARY KEY (bot, session, adapter)
  );
  CREATE TABLE IF NOT EXISTS p5_runtime_approvals (
    id TEXT PRIMARY KEY, turn TEXT NOT NULL, state TEXT NOT NULL, record TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS p5_runtime_approvals_turn
    ON p5_runtime_approvals(turn);
  CREATE TABLE IF NOT EXISTS p5_runtime_failures (
    ordinal INTEGER PRIMARY KEY, record TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS p5_runtime_jobs (
    marker TEXT PRIMARY KEY, owner INTEGER NOT NULL
  );
`

export function clearChatSessionHistory(database, turns) {
  if (!database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'p5_runtime_sessions'").get()) return
  // The chat service supplies the database connection used by the group deletion transaction.
  const clear = database.prepare('UPDATE p5_runtime_sessions SET history = NULL WHERE bot = ? AND session = ? AND history IS NOT NULL')
  for (const { botId, sessionId } of turns) clear.run(botId, sessionId)
}

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code !== 'ESRCH'
  }
}

/** SQLite and the provider cannot commit together. Mark dispatch before giving a CLI a prompt. */
export class RuntimeJournal {
  #db
  #stamp = randomUUID()
  #statements = new Map()

  constructor(path, { isAlive = alive } = {}) {
    mkdirSync(dirname(path), { recursive: true })
    this.#db = new DatabaseSync(path)
    try {
      this.#db.exec('PRAGMA busy_timeout = 0; PRAGMA journal_mode = WAL;')
      this.#transaction(() => {
        this.#db.exec(schema)
        const owner = this.#sql('SELECT pid FROM p5_runtime_host WHERE singleton = 1').get()
        if (owner && isAlive(owner.pid)) throw new RuntimeFault('startup-host-owned',
          '另一份 DSH 正在使用怪盗团数据。关闭那一份 DSH 后重启当前窗口。')
        this.#sql('INSERT OR REPLACE INTO p5_runtime_host VALUES (1, ?, ?)').run(process.pid, this.#stamp)
        this.#sql("UPDATE p5_runtime_turns SET state = 'error', terminal = ? WHERE state = 'running'").run(interrupted)
        this.#db.exec(`UPDATE p5_runtime_approvals SET state = 'shutdown',
          record = json_set(record, '$.state', 'shutdown') WHERE state = 'pending'`)
      })
    } catch (error) {
      this.#db.close()
      throw error
    }
  }

  #sql(sql) {
    if (!this.#statements.has(sql)) this.#statements.set(sql, this.#db.prepare(sql))
    return this.#statements.get(sql)
  }

  #transaction(work) {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.#db.exec('COMMIT')
      return result
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  reserve(id, fingerprint, bot, session, allowNew) {
    return this.#transaction(() => {
      const found = this.#sql('SELECT * FROM p5_runtime_turns WHERE id = ?').get(id)
      if (found) return found
      if (!allowNew) throw new Error('Runtime operation has no durable receipt')
      this.#sql(`INSERT INTO p5_runtime_turns (id, fingerprint, bot, session, state)
        VALUES (?, ?, ?, ?, 'reserved')`).run(id, fingerprint, bot, session)
      return { state: 'reserved', fingerprint }
    })
  }

  begin(id) {
    return this.#sql("UPDATE p5_runtime_turns SET state = 'running' WHERE id = ? AND state = 'reserved'").run(id).changes === 1
  }

  cancel(id) {
    this.#sql(`INSERT INTO p5_runtime_turns (id, state, terminal) VALUES (?, 'cancelled', ?)
      ON CONFLICT(id) DO UPDATE SET state = excluded.state, terminal = excluded.terminal
      WHERE p5_runtime_turns.state IN ('reserved', 'running')`).run(id, cancelled)
  }

  terminal(id, event, saveState) {
    this.#transaction(() => {
      const state = event.type === 'end' ? 'completed' : 'error'
      const written = this.#sql(`UPDATE p5_runtime_turns SET state = ?, terminal = ?
        WHERE id = ? AND state IN ('reserved', 'running')`).run(state, JSON.stringify(event), id)
      if (written.changes === 1 && (state === 'completed' || event.steerProof)) saveState?.()
    })
  }

  readTerminal(id, bot, session) {
    const row = this.#sql('SELECT terminal FROM p5_runtime_turns WHERE id = ? AND bot = ? AND session = ?').get(id, bot, session)
    return row?.terminal ? JSON.parse(row.terminal) : undefined
  }

  readSession({ bot, session, adapter }) {
    return this.#sql(`SELECT provider_session, history FROM p5_runtime_sessions
      WHERE bot = ? AND session = ? AND adapter = ?`).get(bot, session, adapter)
  }

  bindSession({ bot, session, adapter }, remote) {
    this.#sql(`INSERT INTO p5_runtime_sessions (bot, session, adapter, provider_session) VALUES (?, ?, ?, ?)
      ON CONFLICT(bot, session, adapter) DO UPDATE SET provider_session = excluded.provider_session`)
      .run(bot, session, adapter, remote)
  }

  saveHistory({ bot, session, adapter }, history) {
    this.#sql(`INSERT INTO p5_runtime_sessions (bot, session, adapter, history) VALUES (?, ?, ?, ?)
      ON CONFLICT(bot, session, adapter) DO UPDATE SET history = excluded.history`)
      .run(bot, session, adapter, JSON.stringify(history))
  }

  retainApproval(record) {
    this.#sql(`INSERT INTO p5_runtime_approvals VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET state = excluded.state, record = excluded.record`)
      .run(record.id, record.turnId, record.state, JSON.stringify(record))
  }

  approvalsFor(turns) {
    if (!turns.length) return []
    return this.#sql(`SELECT record FROM p5_runtime_approvals
      WHERE turn IN (SELECT value FROM json_each(?)) ORDER BY rowid DESC LIMIT 120`)
      .all(JSON.stringify(turns)).reverse().map(({ record }) => JSON.parse(record))
  }

  retainFailure(record) {
    this.#transaction(() => {
      const saved = this.#sql('INSERT INTO p5_runtime_failures (record) VALUES (?)').run(JSON.stringify(record))
      this.#sql('DELETE FROM p5_runtime_failures WHERE ordinal <= ?').run(Number(saved.lastInsertRowid) - 200)
    })
  }

  addJob(marker) {
    this.#sql('INSERT INTO p5_runtime_jobs VALUES (?, ?)').run(marker, process.pid)
  }

  staleJobs() {
    return this.#sql('SELECT marker FROM p5_runtime_jobs').all().map(({ marker }) => marker)
  }

  forgetJob(marker) {
    this.#sql('DELETE FROM p5_runtime_jobs WHERE marker = ?').run(marker)
  }

  close() {
    this.#sql('DELETE FROM p5_runtime_host WHERE singleton = 1 AND stamp = ?').run(this.#stamp)
    this.#db.close()
  }
}
