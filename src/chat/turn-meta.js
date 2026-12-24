const MAX_BYTES = 200 * 1024
const TRUNCATED = '\n…（已截断）'

function boundedText(value) {
  if (typeof value !== 'string' || !value.trim()) return null
  if (Buffer.byteLength(value) <= MAX_BYTES) return value

  // A string prefix of MAX_BYTES UTF-16 units is enough to reach the byte
  // limit. Do not copy a potentially much larger provider result.
  const bytes = Buffer.from(value.slice(0, MAX_BYTES))
  let end = MAX_BYTES - Buffer.byteLength(TRUNCATED)
  while ((bytes[end] & 0xc0) === 0x80) end--
  return bytes.toString('utf8', 0, end) + TRUNCATED
}

function encodeTrace(trace) {
  if (!Array.isArray(trace)) return null
  let bytes = 2
  const rows = []
  for (const item of trace.slice(0, 2048)) {
    if (!Array.isArray(item)) continue
    const [kind, start, end] = item
    const row = kind === 'tool' && typeof start === 'string' && start.length <= 256
      ? JSON.stringify([kind, start])
      : (kind === 'reasoning' || kind === 'process') && Number.isSafeInteger(start) &&
        Number.isSafeInteger(end) && start >= 0 && end > start ? JSON.stringify([kind, start, end]) : null
    if (!row) continue
    bytes += Buffer.byteLength(row) + (rows.length ? 1 : 0)
    if (bytes > MAX_BYTES) break
    rows.push(row)
  }
  return rows.length ? '[' + rows.join(',') + ']' : null
}

export function turnDetails({ reasoning, reasoningForm, process, processTrace }) {
  const thought = boundedText(reasoning)
  return {
    reasoning: thought,
    reasoningForm: thought && (reasoningForm === 'raw' || reasoningForm === 'summary') ? reasoningForm : null,
    process: boundedText(process),
    traceJson: encodeTrace(processTrace)
  }
}

export function processEntries(row) {
  if (!row?.process_trace) return []
  return JSON.parse(row.process_trace).flatMap(([kind, start, end]) => {
    if (kind === 'tool') return [{ kind, callId: start }]
    const text = (kind === 'reasoning' ? row.reasoning : row.process)?.slice(start, end)
    if (!text?.trim()) return []
    return [kind === 'reasoning' ? { kind, text, form: row.reasoning_form === 'summary' ? 'summary' : 'raw' }
      : { kind, text }]
  })
}

export function upgradeTurnMeta(db) {
  db.exec('SAVEPOINT p5_turn_meta_upgrade')
  try {
    const fields = new Set(db.prepare('PRAGMA table_info(p5_chat_turn_meta)').all().map(row => row.name))
    for (const column of ['reasoning', 'reasoning_form', 'process', 'process_trace']) {
      if (!fields.has(column)) db.exec(`ALTER TABLE p5_chat_turn_meta ADD COLUMN ${column} TEXT`)
    }
    db.exec('RELEASE p5_turn_meta_upgrade')
  } catch (error) {
    db.exec('ROLLBACK TO p5_turn_meta_upgrade; RELEASE p5_turn_meta_upgrade')
    throw error
  }
}
