# M3 运行层与 M4 名册接口

接口版本为 1。运行层可独立于名册、群聊页验证。M4 实现并拥有 Bot 配置的 CRUD、头像和人设备忘，M3 读取其配置并持有会话与审批状态。Bot 配置和运行操作属于两个存储域。

## 名册存储与运行绑定

名册用 `ctx.storage` 的插件数据域存储 Bot 记录，提供 Cordis 服务 `p5BotsRoster`。运行层读取成员和每轮档案。名册负责更新、暂停和删除。

```ts
type Cli = 'claude' | 'codex' | 'antigravity' | 'cursor' | 'minimax'
type AuthMode = 'local' | 'oauth' | 'api'
type RuntimeSelection =
  | { runtime: 'dsh-chat'; provider: string; model: string; effort?: string }
  | { runtime: 'dsh-agent'; provider: string; model: string; effort?: string; agentPreset?: string }
  | { runtime: Cli; mode: 'chat' | 'work'; model?: string; effort?: string; authMode?: AuthMode; customModel?: true }

type PermissionMode = 'full-access' | 'workspace-write' | 'ask' | 'read-only'

type Bot = {
  id: string             // 创建时生成的 UUID，不随改名变更
  name: string
  role: string           // 一句话职责
  paused: boolean
  avatar?: { kind: 'preset'; id: string } | { kind: 'upload'; id: string }
  selection: RuntimeSelection
  permission: PermissionMode
}

type RosterService = {
  listBots(): Bot[] | Promise<Bot[]>
  getBot(id: string): Bot | undefined | Promise<Bot | undefined>
  readProfile(id: string): Promise<{ soul?: string; memory?: string }>
}
```

`customModel` 指定完整 CLI 型号 ID，适用于 Claude Code 与 Codex。ACP 变体由基础型号和力度决定，运行时同时接受旧版公布的原始变体 ID。新成员默认执行权限为 `ask`（逐次审批）。四档权限在各运行时的映射如下：

| 运行方式 | `full-access`（完全权限） | `workspace-write`（工作区内修改） | `ask`（逐次审批） | `read-only`（只读） |
| --- | --- | --- | --- | --- |
| DSH 后台 Agent (`dsh-agent`) | 自动允许并记录宿主可观察的调用 | 自动允许通过真实路径核验的工作区内写入，终端命令、区外写入及其它非读取调用走审批 | 所有非读取调用走审批 | 仅放行明确的读取工具 |
| Claude Code (`claude`) | `--permission-mode bypassPermissions`，`PreToolUse` 钩子记录自动允许审计 | `--permission-mode acceptEdits` 和 `PreToolUse` 工作区守卫。目录外改动与危险命令经 stdio `can_use_tool` 请求审批 | `--permission-mode default` 和 `PreToolUse` 要求写入与命令工具请求审批 | `--permission-mode plan --tools Read,Glob,Grep,Skill` |
| Codex (`codex`) | 原生 `sandbox: 'danger-full-access'` + `approvalPolicy: 'never'`，监听 `item/started` 记录自动允许审计 | 原生 `sandbox: 'workspace-write'` + `approvalPolicy: 'on-request'` + 统一审批层放行目录内文件改动、拦截目录外与危险命令 | 原生 `sandbox: 'read-only'` + `approvalPolicy: 'on-request'` | 原生 `sandbox: 'read-only'` + `approvalPolicy: 'never'` |
| Antigravity (`antigravity`, ACP 1) | 原生启动参数 `--dangerously-skip-permissions`，监听 `tool_call` 记录自动允许审计 | 统一审批层拦截 `session/request_permission`：目录内改动自动允许，目录外改动与危险命令弹窗 | 统一审批层逐次弹窗 | 界面置灰，预检拒绝（ACP 1 无法保证禁用底层写入） |
| Cursor CLI (`cursor`, ACP 1) | 统一审批层拦截 `session/request_permission` 全部自动允许并审计 | 统一审批层拦截 `session/request_permission`：目录内改动自动允许，目录外改动与危险命令弹窗 | 统一审批层逐次弹窗 | 界面置灰，预检拒绝（ACP 1 无法保证禁用底层写入） |
| MiniMax Code 0.8.2 (`minimax`, ACP 1) | `bypassPermissions`，回包只选本次允许 | `default`，对 CLI 发来的请求核验路径和命令，必要时弹窗 | 界面置灰，原生不支持 | 界面置灰，原生不支持 |
| PI (`pi`, Pi RPC) | Pi 原生默认工具，不逐次审批 | 不支持：无工作区沙箱 | 不支持：无逐次审批 | `read,grep,find,ls` 工具白名单，禁用扩展、MCP 和项目自动信任 |

MiniMax 每轮 prompt 前设置并读回确认档位。只有类别、没有路径或命令的审批请求不弹窗，直接拒绝。MiniMax 的档位是 CLI 原生行为，不是操作系统沙箱；插件只处理 CLI 发出的审批，不能逐项审计未发审批的动作。

PI 需要本机 npm 安装的 Pi 1.8.0 或更新版本、Node.js 22.19.0 或更新版本和 Git for Windows。所有 PI 成员共用本机 Pi 模型配置，不在插件内登录；会话按成员、群和权限分开。只读是工具限制，不是操作系统沙箱。Pi 可在模型请求时自行刷新 OAuth；本版隔离验收使用已有的非 OAuth 配置，不覆盖实际 OAuth 刷新。PI 模型目录不加载扩展；仅由扩展注册的模型不在插件目录中。

三个边界示例（来自 0.8.2 源码，非联网实测）：

1. 批准一次写入区外临时文件后，同会话再次做相同操作不重新询问；换会话后应重新询问。MiniMax 的文件规则也可能覆盖同一路径上的相关读写操作，不会变成跨会话的全局规则。
2. 新成员从独立空目录开始，不继承用户配置的 MCP。`todo_write`、`task`、没有专门检查器的 `mcp__*` 默认不逐项询问；插件本轮挂接的任务 MCP 不等于用户原有 MCP 配置。
3. 在「工作区内修改」档运行 `git status --short`，通常由 MiniMax 判为读取而直接放行；涉及区外路径或命令分类不确定时，CLI 可能请求批准。不能把命令启发式当成文件系统安全边界。

`agentPreset` 接受宿主注册的预设 ID、`default`（跟随 DSH 默认）和 `none`（无工具）。新 DSH 干活成员默认 `standard`，只聊不挂预设。名册与群输入框更新同一配置，下一轮解析并冻结生效预设 ID。会话绑定包含解析后的预设 ID，换模式使用独立会话。

模式目录由宿主预设注册表和工具呈现生成，每项含 `id`、`label`，也可能含 `fullAccessOnly`、`unavailable`、`reason`，跟随默认另提供 `resolvedId`。正式请求前，创建和恢复都会重新检查活会话的工具呈现。包含 `run_code` 的模式只允许完全权限，原因是程序可以直接访问文件和网络，宿主逐项审批管不到内部操作。完全权限审计包含 `run_code` 和经 DSH 分派的子调用。由程序直接执行的内部操作不在宿主审计范围内。

每一步自动允许（`full-access` 与 `workspace-write`）都会写入 SQLite `p5_runtime_approvals`（`state: 'auto-allowed'`）、追加到 `<DSH_HOME>/storages/dsh-p5-bots/runtime-approvals.ndjson`，并在群聊回合卡工具过程标明「自动允许（完全权限）」或「自动允许（工作区内修改）」。「停止全部」与第 6 跳暂停对四档权限均照常生效。DSH 的模式由 `dsh-chat` 和 `dsh-agent` 决定。外部 CLI 的 `work` 可以申请审批，`chat` 要求 CLI 能屏蔽工具，否则预检返回 `configuration-unsupported`。缺省 CLI 型号、力度表示运行时默认选择。 `SOUL.md` 和 `MEMORY.md` 放在 `<DSH_HOME>/storages/dsh-p5-bots/homes/<bot-id>/`。M2 配置群成员时只传 `{id, name, paused}`，并产生新的成员 `sessionId`。

## DSH 认证 HTTP

路径前缀为 `/api/p5-bots/runtime`。GET 使用浏览器同源凭据。POST 发送 `Content-Type: application/json`。响应中没有 OAuth、账号标识、进程输出或登录链接。

| 方法和路径 | 请求 | 200 或 202 响应 |
| --- | --- | --- |
| GET `/cli-inventory` | 无参数 | `{clis, anyAvailable}`。每个 CLI 返回 `{available, state, version?, reason?, unverified?}`，状态为 `ready`、`missing-cli` 或 `unsupported-version`。版本低于最低支持版本或读不出来才是 `unsupported-version`；高于已验证上限或带预发布后缀的版本照常 `ready` 并带 `unverified: true`。 |
| GET `/models` | 查询参数 `runtime` 必填，可选 `provider` 和 `authMode`；PI 可选 `model=provider/id` | `{runtime, state, providers, agentPresets?, authMode?, defaultModel?, defaultModelName?}`。DSH 干活成员另有动态模式目录；PI 返回所选型号的原生力度档位，不传 `model` 时返回默认型号的档位。 |
| POST `/status` | `{runtime, provider?, model?, effort?, agentPreset?, mode?, permission?, authMode?, customModel?}` | `RuntimeStatus`。认证和能力异常用 200 返回状态。 |
| GET `/api-auth` | 查询参数 `runtime` 必填，适用于 Claude、Codex、Cursor | `{configured, keyMask?, baseUrl?, model?, authHeader?}`。 |
| POST `/save-api-auth` | `{runtime, baseUrl, apiKey?, model?, authHeader?}`，本机页面。Claude 的 `authHeader` 可选 `bearer` 或 `x-api-key`。Key 留空时沿用已存 Key。 | 同 GET `/api-auth`。 |
| POST `/refresh-models` | `{runtime, authMode:'api'}`，本机页面 | 请求已保存端点的模型目录，返回 `{refreshed:true|false}`。随后从 GET `/models` 读取目录。 |
| POST `/test-connection` | 同 `/status`，仅外部 CLI、本机页面 | 使用群聊同一适配器发出最小推理。API 认证同时刷新目录。成功返回 `RuntimeStatus`，失败返回错误并留痕。 |
| GET `/network-settings` | 同源已认证请求 | `{proxyMode, revision?, writable}`。 |
| POST `/save-network-settings` | `{proxyMode:'system'|'domain-direct', revision}`，本机页面 | 保存插件配置并返回最新设置。 |
| POST `/network-test` | `{proxyMode?}`，本机页面 | 对已知 ChatGPT 端点发送无凭据 HEAD。返回 `{mode, route?, reachable, httpStatus?, code?}`。 |
| POST `/login` | `{runtime}`，仅外部 CLI | 202 `{flowId, state:'waiting'}`。CLI 使用自己的登录流程，若需要交互由主人完成。 |
| GET `/login-status` | 查询参数 `flowId` 必填 | `{flowId, runtime, state:'waiting'|'done'|'failed', status?}`。完成后从 `status` 取得最终预检。 |

```ts
type RuntimeId = RuntimeSelection['runtime']
type RuntimeStatus = {
  runtime: RuntimeId
  state: 'ready' | 'needs-login' | 'needs-config' | 'rate-limited' | 'missing-cli' | 'unsupported-version' | 'unavailable'
  authMode?: AuthMode
  version?: string
  model?: string         // 可获知的有效型号
  reason?: { code: string; message: string }
  retryAt?: number       // Unix 毫秒。提供方没有确切时间时省略
}
type ModelProvider = {
  id: string
  label: string
  state?: 'ready' | 'needs-login' | 'unknown'  // DSH 声明的连接配置状态
  models: {
    id: string
    label: string
    available: boolean
    efforts: { id: string; label: string; modelId?: string }[]
    defaultEffort?: string
    effectiveModel?: string
    customModel?: true
  }[]
}
```

DSH 的 `providers[].id` 是真实来源 ID，例如 `deepseek-official`。`label` 用于显示，已连接来源排在前面。CLI 分组的来源 ID 等于 CLI ID。`defaultModel` 表示 CLI 的默认型号。`efforts: []` 表示该型号未公开可选力度。待登录和待配置用淡金（`needs-login`、`needs-config`），错误使用亮红。详情使用 `reason.message`。

请求错误返回 `{error:{code,message}}`。400 表示参数无效，404 表示登录流程不存在，409 表示当前无法开始登录或审批已结束。重复发起同一 CLI 的登录会返回当前登录流 ID。前端用同源请求轮询登录状态即可。

`/cli-inventory` 只定位可执行文件并读取 `--version`。接口从同源页面读取，无需执行认证或创建提供方目录。

测试连接与外部 CLI 回合错误写入插件的 `runtime-errors.ndjson` 和 `p5_runtime_failures`，凭错误码和摘要排查。已识别的端点只记录主机名。

## 审批与恢复

M2 的 `approval` 回合事件含 `data: {id,requestId,runtime,botId,turnId,tool,detail,state,expiresAt}`。状态为 `pending`、`allowed`、`denied`、`withdrawn`、`expired` 或 `shutdown`。 `requestId` 仅用于显示和审计，页面按臆测的协议 ID 无法答复。

`POST /approval` 接收 `{id,turnId,decision:'allow-once'|'deny'}`，返回 `{accepted:true}` 或 409。期限为 10 分钟。连接恢复时先从快照取回已持久化的回合状态和待办审批，待办审批只有仍在运行的这一轮可答。

## 群内任务

作战群的任务、备注、问答和状态变更进入同一个 SQLite 事务。变更占用普通消息的创建序号。主人指派任务或回答问题时，事务一并登记只发给负责成员的回合。任务编号在各群内递增，删除群时随聊天记录清理。

插件页面沿用 DSH 认证。群聊状态的 `active.tasks` 返回任务列表。详情用 `GET /api/p5-bots/chat/tasks/detail?groupId=…&number=…` 读取，主人操作用 `POST /api/p5-bots/chat/tasks/action`。作答时传当前 `questionId`，旧问题编号返回冲突。每条任务时间线带聊天消息序号，成员变更还带运行回合编号。

DSH 干活成员在挂载预设后注册本轮的 `manage_tasks`，作用域包含当前群、负责成员和运行中的回合。只读可执行 `list`。询问档和工作区可写档的任务变更经过审批。完全权限下，任务工具可由原生程序化预设调用，并由宿主审计。明确无工具、只聊和私聊回合不注册。

外部 CLI 在作战群的干活回合通过 `manage_tasks` 调用任务服务。CLI 只获得本轮、该成员及该群的凭证。凭证随回合完成和停止撤销，审批继续使用原有通道。Claude Code 和 Codex 使用按回合传入的 HTTP MCP 配置。Antigravity 和 Cursor 按 ACP 能力选择 HTTP 或 stdio。Windows 命令行后备从标准输入读一个任务操作 JSON，沿用同一个回合的凭证。 [MCP 传输规范](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports) · [ACP 会话工具配置](https://agentclientprotocol.com/protocol/v1/session-setup) · [Claude Code MCP 配置](https://code.claude.com/docs/en/mcp)

固定任务规则通过 DSH 系统提示、Claude 系统提示追加项和 Codex 线程开发者指令提供。ACP 把规则随回合上下文传入。每轮附上本群至多 20 条未关闭任务的参考清单。

聊天时间线展示可获得的运行时重试和上下文压缩事件。Codex 使用 app-server 的 `error`（`willRetry`）和 `item/completed`（`contextCompaction`），Claude Code 使用流式系统事件。
