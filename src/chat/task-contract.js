export const taskStatusText = Object.freeze({
  'needs-you': '需要你',
  'in-progress': '进行中',
  waiting: '等待中',
  done: '已完成',
  cancelled: '已取消'
})

export const taskToolName = 'manage_tasks'
export const taskMcpName = 'p5_tasks'
export const taskToolDescription = '管理当前作战群的任务。可以为自己或本群其他成员建任务；create 可带 assignee（成员名字或 ID）和 effort。给别人建卡时强度不超过对方上限，超过会按上限截断。给自己建卡不能超过自己的默认强度。改状态和关闭只有负责人能做，其他成员只能写备注。'
export const taskToolSchema = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: ['list', 'create', 'progress', 'note', 'ask', 'set_status', 'complete', 'cancel']
    },
    number: { type: 'integer', minimum: 1, description: '任务编号，非新建操作需要' },
    title: { type: 'string', maxLength: 160 },
    doneMeans: { type: 'string', maxLength: 1000 },
    description: { type: 'string', maxLength: 4000 },
    assignee: { type: 'string', maxLength: 160, description: '负责人，本群成员的名字或 ID。不填则派给自己' },
    effort: { type: 'string', maxLength: 160, description: '这张卡使用的思考强度。给别人不得超过对方上限，给自己不得超过自己的默认强度' },
    text: { type: 'string', maxLength: 1500, description: '进度、备注或状态说明' },
    status: { type: 'string', enum: ['in-progress', 'waiting', 'done', 'cancelled'] },
    question: { type: 'string', maxLength: 800 },
    options: { type: 'array', maxItems: 6, items: { type: 'string', maxLength: 120 } }
  },
  required: ['action'],
  additionalProperties: false
}

export function taskInstructions(listOnly = false) {
  return listOnly
    ? `【作战群任务规则】用 ${taskToolName} 的 list 操作查看本群任务。此回合为只读，任务变更由 Joker 处理。`
    : `【作战群任务规则】用 ${taskToolName} 管理群内任务。为 Joker 关心的交付或决定建立一项任务，写明怎样算做完；已有任务就更新进度，状态确实变化才改状态。需要 Joker 拍板时用 ask 挂在任务上，必要时给出选项。做完关闭任务。任务问答与工具审批分别处理。你可以给其他负责人写备注。建卡时可写 assignee（本群成员名字或 ID）和 effort。给别人建卡不得超过对方上限，超过会按上限截断；给自己建卡不得超过自己的默认强度。`
}
