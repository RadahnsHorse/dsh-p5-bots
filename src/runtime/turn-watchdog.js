export const maxTurnOptions = ['unlimited', '1', '2', '4']
export const idleTurnOptions = ['10', '20', '30', '60']
export const defaultTurnLimits = { maxTurnHours: 'unlimited', idleTurnMinutes: '20' }
const settingsHint = '可在「怪盗团 → 运行设置」中调整。'

export function watchTurn({ maxTurnHours, idleTurnMinutes }, stop) {
  const idleMs = Number(idleTurnMinutes) * 60_000
  const maxMs = Number(maxTurnHours) * 3_600_000
  const approvals = new Set()
  const commands = new Set()
  let lastActivity = Date.now()
  let idleTimer
  let maxTimer
  let closed = false

  function checkIdle() {
    idleTimer = undefined
    if (closed || commands.size || approvals.size) return
    const remaining = idleMs - (Date.now() - lastActivity)
    if (remaining <= 0) stop(`${idleTurnMinutes} 分钟没有任何动静，已自动停止。${settingsHint}`)
    else schedule(remaining)
  }

  function schedule(delay) {
    idleTimer = setTimeout(checkIdle, delay)
    idleTimer?.unref?.()
  }

  function activity() {
    if (closed) return
    lastActivity = Date.now()
    if (!idleTimer && !commands.size && !approvals.size) schedule(idleMs)
  }

  function hold(waiting, id, active) {
    if (active) waiting.add(id)
    else waiting.delete(id)
    if (commands.size || approvals.size) {
      clearTimeout(idleTimer)
      idleTimer = undefined
    }
    activity()
  }

  schedule(idleMs)
  if (maxMs > 0) {
    maxTimer = setTimeout(() => stop(`超过单回合最长时间 ${maxTurnHours} 小时，已自动停止。${settingsHint}`), maxMs)
    maxTimer?.unref?.()
  }
  return {
    activity,
    approval: (id, pending) => hold(approvals, id, pending),
    command: (id, running) => hold(commands, id, running),
    close() {
      closed = true
      clearTimeout(idleTimer)
      clearTimeout(maxTimer)
    }
  }
}
