import { registerFetch } from './transport.js'

const groupId = 'runtime-probe'
const stateFor = { queued: 'running', running: 'running', completed: 'done', quiet: 'done', stopped: 'stopped', error: 'error' }

export function registerProbe(ctx, { store, engine, runtime, accounts, snapshots }, bots) {
  if (bots.length > 0 && !store.getGroup(groupId)) {
    engine.configureGroup({ id: groupId, name: '怪盗团运行层验收',
      members: bots.map(({ id, name }) => ({ id, name })), replyMode: { kind: 'mentions' } })
  }
  const route = (path, method, run) => registerFetch(ctx, '/api/p5-bots' + path, method, run)
  const failure = (error, status = 400) => Response.json({ error }, { status })
  route('/models', 'GET', async request => Response.json((await accounts.models('dsh-chat', null, request.signal)).providers))
  route('/stream', 'GET', request => snapshots.stream(groupId, request.signal, state => {
    const replies = new Map(state.messages.filter(message => message.operationId).map(message => [message.operationId, message]))
    return {
      bots: bots.map(({ id, name }) => ({ id, name })),
      messages: [
        ...state.messages.filter(message => message.author.kind === 'owner')
          .map(message => ({ id: message.sequence, batch: message.sequence, mode: 'user', state: 'done', text: message.text })),
        ...state.turns.map(turn => ({
          id: turn.turnId, batch: turn.rootSequence, mode: turn.botId, state: stateFor[turn.status],
          text: replies.get(turn.operationId)?.text ?? turn.liveText ?? turn.error ?? ''
        }))
      ],
      approvals: state.approvals.filter(approval => approval.state === 'pending')
        .map(approval => ({ ...approval, mode: approval.botId, source: approval.runtime })),
      expired: state.approvals.filter(approval => approval.state === 'expired')
        .map(approval => ({ id: approval.id, tool: approval.tool }))
    }
  }))
  route('/start', 'POST', (_request, { selected, prompt }) => {
    if (!bots.length) return failure('请先配置成员和群聊', 409)
    if (!Array.isArray(selected) || !selected.length || typeof prompt !== 'string' || !prompt.trim() || prompt.length > 6000) {
      return failure('请选择 Bot 并输入消息')
    }
    const targets = [...new Set(selected)].map(id => bots.find(bot => bot.id === id))
    if (targets.some(target => !target)) return failure('所选 Bot 不存在')
    const text = targets.map(bot => '@' + bot.name).join(' ') + '\n' + prompt
    return Response.json({ batch: engine.send(groupId, text).sequence })
  })
  route('/stop', 'POST', (_request, { turnId }) => bots.length && typeof turnId === 'string' && engine.stopTurn(groupId, turnId)
    ? Response.json({ stopped: true }) : failure('没有可停止的回合', 409))
  route('/stop-all', 'POST', () => bots.length
    ? Response.json(engine.stopAll(groupId)) : failure('请先配置群聊', 409))
  route('/approve', 'POST', (_request, { id, turnId, allow }) =>
    typeof allow === 'boolean' && runtime.answer({ id, turnId, decision: allow ? 'allow-once' : 'deny' })
      ? Response.json({ delivered: true }) : failure('审批已结束或请求无效', 409))
}
