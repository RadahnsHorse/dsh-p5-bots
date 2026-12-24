import { realpathSync } from 'node:fs'
import { blockedSkillName, blockedSkillPath } from './skill-filter.js'

const open = new Set(['needs-you', 'in-progress', 'waiting'])

function listedSkill(skill) {
  if (!skill?.name || blockedSkillName(skill.name)) return false
  if (!skill.path) return true
  if (blockedSkillPath(skill.path)) return false
  try { return !blockedSkillPath(realpathSync(skill.path)) }
  catch { return false }
}

export function createP5Reader({ store, tasks, journal, skills }) {
  function current({ groupId, actor }) {
    const group = store.getGroup(groupId)
    if (!group || group.kind === 'dm' || actor.signal.aborted) return null
    const member = group.members.find(item => item.id === actor.botId && !item.paused)
    const turn = member && store.getTurn(actor.operationId)
    return turn?.status === 'running' && turn.groupId === groupId && turn.botId === member.id &&
      turn.sessionId === member.sessionId ? group : null
  }

  return async function readP5(resource, policy) {
    const group = current(policy)
    if (!group) return null
    const redact = policy.actor.redact
    if (resource === 'skills') {
      const answer = await skills?.list({ selection: policy.selection, cwd: policy.cwd })
      if (!current(policy)) return null
      return { skills: (answer?.skills ?? []).filter(listedSkill).map(skill => ({
        name: redact(skill.name), scope: skill.scope
      })) }
    }
    const turns = store.listTurns(group.id)
    const active = turns.filter(turn => turn.status === 'running')
    const pending = new Set(journal.approvalsFor(active.map(turn => turn.turnId))
      .filter(approval => approval.state === 'pending').map(approval => approval.botId))
    const running = new Set(active.map(turn => turn.botId))
    const queued = new Set(turns.filter(turn => turn.status === 'queued').map(turn => turn.botId))
    return {
      name: redact(group.name), kind: group.kind,
      members: group.members.map(member => ({
        id: redact(member.id), name: redact(member.name), status: member.paused ? 'paused' : pending.has(member.id) ? 'needs-you'
          : running.has(member.id) ? 'running' : queued.has(member.id) ? 'queued' : 'idle'
      })),
      tasks: tasks.list(group.id).filter(task => open.has(task.status)).map(task => ({
        number: task.number, title: redact(task.title), status: task.status, assignee: redact(task.assigneeName)
      }))
    }
  }
}
