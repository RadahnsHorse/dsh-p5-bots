# 怪盗团群聊引擎（M2）

入口为 [src/engine/index.js](../src/engine/index.js)，导出 API 版本 `ENGINE_API_VERSION = 1`。使用 M1 的 JavaScript ES Modules 与 Node 24。引擎只依赖 Node 内置模块。M3 提供 `BotRuntime`，M5 消费 `Store` 查询和引擎事件。

## 启动与调用

```js
import { GroupEngine, SqliteStore } from './src/engine/index.js'

// dshHome 由调用方传入。测试可用 new SqliteStore(':memory:') 或 MemoryStore。
const store = SqliteStore.fromDshHome(dshHome)
const engine = new GroupEngine({ store, runtime })
const unsubscribe = engine.subscribe(onEngineEvent)
engine.recover()

engine.configureGroup({
  id: 'thieves',
  name: '怪盗团',
  members: [{ id: 'scout', name: '调研员' }, { id: 'planner', name: '规划员' }],
  replyMode: { kind: 'mentions' },
  maxHops: 6
})
const root = engine.send('thieves', '@调研员 先整理需求，再交给规划员。')

// 界面动作
engine.continueChain('thieves', root.sequence)
engine.stopAll('thieves')

// 退出时先卸载订阅并关闭引擎，再关闭数据库。
unsubscribe()
engine.close()
store.close()
```

- `configureGroup({ id, name, members, replyMode?, maxHops?, kind?, dmBotId? })` 新建或整体更新群名册。成员记录传入 `{ id, name, paused? }`，其中 `id` 是运行层的 bot ID。群内连续成员身份保留唯一 `sessionId`，离群再加入会得到新会话。成员离群或暂停时会截断其当前与排队回合。默认回复对象离群后回到点名回复。尚未预约的待续接力仅可投递给继续时仍活跃且会话相同的对象。
- `deleteGroup(groupId)` 先停止群聊，并在时限内等待已投递回合取消。取消失败或超时仍继续删除，因为停止状态已经挡住迟到回复写回。随后清理该群的历史、待办和任务卡。聊天服务在同一 SQLite 事务内删除附件索引、交接和回合元数据。
- 单独对话使用 `kind: 'dm'`，固定 ID 为 `dm:<botId>`。引擎将消息直接投给该成员，保留独立的成员会话 ID。缺省 `kind` 的历史记录按普通群聊读取。
- `send(groupId, text)` 同步返回已提交的主人 `Message`。显式点名覆盖默认回复模式，支持 `@全体` 和不区分大小写的 `@everyone`。没有点名时使用 `{kind:'all'}`、`{kind:'bot',botId}` 或 `{kind:'mentions'}`。未知前导点名和歧义点名抛出 `MentionError`，其 `code` 为 `groupMentionUnavailable` 或 `groupMentionAmbiguous`。拒发时可以保留输入框草稿。
- `recover()` 启用投递并扫描数据库中的预约与取消记录。可先写入配置和消息，再调用它。已开启的引擎也可调用它重试传输失败。重试会清除当前进程中的重试阻塞，同一 bot 的执行槽仍按 FIFO 控制。
- `whenIdle()` 等待当前进程没有投递、取消或调度在执行。暂停链以及等待显式重试的预约可以继续存在。调用 `close()` 会断开事件订阅、给当前观察者发送 abort 并保留持久记录。若退出本身也要停止任务，先对相应的群调用 `stopAll`，等待取消结算后关闭。调用方持有 Store 并负责关闭它。

群聊回合按 bot ID 做 FIFO，同一 bot 跨群共享执行槽。不同 bot 独立并发。群与 bot 之间的 `sessionId` 用于 M3 隔离会话，回合则由 `operationId` 标识。

## M3 BotRuntime

以下为 JavaScript 接口对应的类型签名。适配器可直接返回异步流，或在完成异步接入后返回 Promise。

```ts
type BotRuntime = {
  startTurn(botId: string, body: TurnBody, signal: AbortSignal):
    AsyncIterable<RuntimeEvent> | Promise<AsyncIterable<RuntimeEvent>>
  cancel(turnId: string): void | Promise<void>
}

type TurnBody = {
  text: string
  metadata: {
    operationId: string
    turnId: string
    groupId: string
    rootSequence: number
    sessionId: string
    hop: number
    delivery: 'start-or-attach' | 'attach-only'
  }
}

type RuntimeModel = { runtime: string; id: string }

type RuntimeEvent =
  | { type: 'text'; delta: string }
  | { type: 'model'; model: RuntimeModel }
  | { type: 'tool'; data: unknown }
  | { type: 'approval'; data: unknown }
  | { type: 'end'; text?: string; handledPeerIds?: string[]; model?: RuntimeModel }
  | { type: 'error'; error: string | Error; model?: RuntimeModel }
```

- `body.text` 在第一次出队时冻结，并随预约一起持久化。M3 应使用结构化的 `operationId` 做幂等键。V1 的 `turnId` 等于 `operationId`，因此等待确认期间也可以取消。若计算请求指纹，使用 bot ID、正文与稳定元数据，排除会变化的 `metadata.delivery`。
- 返回可消费的异步流表示适配器已经**持久确认**接收该操作。引擎随后将 `queued` 持久改为 `running`。`start-or-attach` 要求在运行层原子查找或创建操作，已存在时挂回同一次运行。`attach-only` 要求附着到已确认的操作，操作不存在时应报告接入错误。如果引擎在运行层接收成功后、SQLite 确认前退出，恢复仍走 `start-or-attach`，此时由适配器确认同一操作只执行一次。
- 接回的流需要能提供完整结果。可从开头重放文本增量，或者在 `end.text` 提供完整最终文本。这个字段存在时优先于累积的增量。工具和审批若要重放，适配器应使用稳定的调用和审批 ID。引擎转发这些数据，审批决策由 M3 与 M5 接入。
- `model` 更新已启动回合的型号徽标。终态可携带最后的型号，供断线恢复和历史核验使用。
- `end` 与 `error` 是终态。适配器应尽快结束迭代器。已确认的执行确实失败时发送 `error`。抛异常、Promise 拒绝、断流或无终态关闭视为结果不确定，保留预约，待 `recover()` 或重启继续。在 `end.handledPeerIds` 可列出同一回合已通过运行层联系或回答过的 bot ID，避免同一成员再被文字接力唤醒。
- `signal` 中断本次观察和交付等待。对主人停止的回合，`cancel(turnId)` 另外承担持久停止屏障，需可重试、可在接入尚未确认时调用。取消成功返回意味着旧执行已经停止，或运行层已登记足以阻止它后来启动的取消标志。旧流随后发出的结果会被引擎丢弃。只断开观察时，适配器须保留重新接入所需的操作登记与结果。

SQLite 和外部运行层之间没有共享事务。SQLite 能保证同一回合只提交一次群回复及接力预约。外部执行去重需要 M3 的持久幂等接收、结果重放及持久取消契约。一个只存在于 DSH 进程内存的幂等映射在进程重启后无法覆盖确认窗口。对于缺少幂等接入能力的后端，M3 需要先解决这一窗口才能提供外部执行去重承诺。

## 上下文、接力与停止

- 正文顺序为群名、成员名、历史引用说明及 `<quoted_room_history>` JSON、点名者、主人原话。每份 history 取该成员会话上次可见发言之后的最多 40 条记录，排除该 bot 的旧回复和已放在正文末尾的主人原话。水位按可见发言的持久序号计算，其他成员同一旧任务稍后完成的回复仍可进入历史。
- 常规 bot 回复取尾部最多 16,000 UTF-16 单元。历史 JSON 的实际序列化结果最多 24,000 单元，预算含字段、标点和转义，溢出时先删除最旧的可丢记录。接力触发消息占一个名额，即使落在历史窗口或水位之前也保留。若尾部丢了点名，或转义后单条就超预算，会尝试点名前约 1,000 单元和点名后约 3,000 单元的片段，并逐次缩短。省略部分用 `…` 标记，截断避开 Unicode 代理对。极长点名本身可保留开头片段。引用数据中的角括号做 JSON 转义，主人原话逐字留在最后。
- 文字路由在本群本地名册内最长匹配。解析屏蔽围栏、行内代码、引用块、引号、附件式路径，bot 回复还屏蔽回显的历史标签。M2 使用依赖为零的文本扫描器，覆盖测试中的 Markdown 和中文格式。bot 回复忽略自点名、广播、歧义名、群外对象和已联系同伴。一次完成最多产生一个去重的接力批次，批次可含多名收件人。
- 指令标记 `NO_REPLY` 的流式尾巴在仍可能成为协议标记期间暂留，普通后续文字到达后随流显示。终态去掉尾标记后仍有正文时保留实质文字。仅有标记及其装饰时结束为 `quiet`，没有回复记录、发言水位更新或接力。类似 `Use &#96;NO_REPLY&#96;` 的行内代码解释按正文处理。
- 主人消息唤醒的回合是第 0 跳。每条已完成的 bot 回复若有可投递的接力批次，整批消耗所属根消息的一个额度，多位收件人共享一个绝对跳号。尾额用完时先持久预约第 6 跳的回合，再发 `hop-paused`，第 6 跳仍会执行。之后已有回合产生的接力按完成顺序存为暂停链上的待续批次。当额度用完但还没有待续批次时，也会发暂停事件。
- `continueChain(groupId, rootSequence)` 仅在链仍暂停且根消息未被停止覆盖时返回 `true`。开启下一额度窗，默认可再投递 6 跳。绝对跳号继续从 7 计，窗口内计数从 0 重新开始。若当时尚无待续批次，新额度留给稍后完成的回复。链沿用主人发消息时的 `maxHops` 配置。
- `stopAll(groupId)` 同步提交 `{stoppedThroughSequence,turnIds}`。该群当前最新的消息序号成为停止水位，根序号不大于水位的运行、排队和暂停接力随事务作废。已可能投递的回合收到 abort 和持久取消预约，释放执行槽之前需收到运行层 `cancel` 确认。停止之后的新消息有更大的根序号，可以正常排队，其他已可用的 bot 会立即参与。后续 `recover` 只重试尚欠的取消及合法预约。

## M5 事件和视图

`subscribe(listener)` 返回取消订阅函数。事件通过微任务按调用、提交与流处理顺序发送。不同 bot 的同类事件可交错。应把订阅事件视为只读增量通知，重连或进程重启时用 Store 重新读取视图。订阅回调抛错可通过构造参数 `onListenerError` 记录。

所有回合事件含 `groupId, rootSequence, botId, operationId, turnId, hop`。对回合卡使用 `operationId` 做键。历史消息使用 `sequence` 排序。

| 事件 `type` | 其他字段及顺序 |
| --- | --- |
| `group-configured` | `groupId, group`，含名册、回复模式和停止水位。 |
| `group-deleted` | `groupId`。历史和元数据清理提交后发送。 |
| `message` | `groupId, rootSequence, message`。主人消息提交后先于初始排队事件。可见 bot 回复先于该回合的结束事件。 |
| `turn-queued` | 预约提交后发出。可能立即进入 `turn-started`，也可能等同一 bot 的前序回合。 |
| `turn-started` | `delivery`。运行层接收或接回后发出。新一次观察开始时清空该卡的临时文本，再消费该次观察的快照。 |
| `turn-text` | `text, delta, replace`。用 `text` 覆盖临时正文即可。仅用增量时，`replace=true` 表示以 `delta` 替换。静默或终态可能修正临时文本。 |
| `tool`、`approval` | `data` 来自适配器，透传该次观察的事件。 |
| `turn-ended` | `status` 为 `completed`、`quiet`、`error` 或 `stopped`。正常结算附 `messageSequence` 及 `error`（无值时为 `null`），截停附 `reason`。`quiet` 无回复气泡。 |
| `handoff` | 源回合的 ID、`sourceHop, messageSequence, targetBotIds, hop, window, used, maxHops`。其中 `hop` 为新批次的跳号。位于源回合结束之后、接收者排队事件之前。 |
| `hop-paused`、`chain-continued` | `groupId, rootSequence, hop, window, used, maxHops`。前者位于最后一个已预约批次的排队之后，后者位于新一窗的首个接力之前。 |
| `stopped` | `groupId, stoppedThroughSequence, turnIds`。随后发每个被截停回合的 `turn-ended`。此事件标记持久状态截断，取消运行层可能仍在进行。 |
| `delivery-error` | `stage, error`。阶段为 `prepare`、`start`、`confirm`、`stream`、`settle` 或 `cancel`。此 ID 的预约仍待恢复，该 bot 的后续回合继续排队。 |
| `engine-error` | `stage: 'schedule', error`。预约扫描失败时发出。 |

## Store 与集成

`MemoryStore` 和 `SqliteStore` 使用相同的同步 Store 方法。一个数据库应只由一个活跃的 `GroupEngine` 调度。M5 常用查询如下。

| 查询 | 返回值 |
| --- | --- |
| `listGroups()`、`getGroup(groupId)` | 按创建顺序列出群，或读取单个群。群记录含带 `sessionId` 的本地成员快照、回复模式和停止水位。 |
| `readMessages(groupId, {before,limit}?)` | 以 `before` 为排他游标查更早的消息，默认最近 40 条，结果按序号升序。消息含 `sequence,groupId,author,text`。bot 消息另有 `rootSequence,operationId`。 |
| `listTurns(groupId)`、`getTurn(operationId)` | 预约顺序的回合或单条回合，含 `status,sessionId,hop,trigger` 与已有的终态字段。 |
| `listPaused(groupId)` | 暂停链记录，含 `rootSequence,hop,window,used,maxHops`，可关联「继续」按钮。 |

Store 同步事务用于原子更新。SQLite 模式版本为 1，保存在 `p5_engine_schema`。同一文件中的 M2 表带 `p5_engine_` 前缀，分别存放群及成员、群消息、回合及唯一 `operation_id`、未结预约、根消息的接力链。主人消息和起始预约共同提交。可见 bot 消息、回合完成标志与下游预约或待续意图共同提交。取消意图保存在预约记录里，直到适配器确认。现有 M1 探针的 `messages`、`provider_sessions` 独立存在。

本地集成在 M1 首个提交之后对 M2 根提交执行 `git cherry-pick <M2-SHA>`。M2 沿用 M1 的 ESM 入口约定。发布包的 M1 `files` 白名单需要纳入 `src/engine`、`docs/engine.md` 和 `THIRD_PARTY_NOTICES`，可按集成入口增加 `./engine` 子路径导出。M3 或 M5 启用群聊时实例化这个引擎，对接 M1 探针的运行层入口由后续里程碑实现。

用一条命令运行全部测试。

```sh
node --test "src/engine/*.test.js"
```

测试对两种 Store 执行相同语义套件，用临时 SQLite 文件关闭、重开数据库并重建引擎。运行层由可按 `operationId` 模拟幂等接收与附着的假适配器实现。实际 DSH、真实 CLI、插件打包及 UI 联调属于后续里程碑。
