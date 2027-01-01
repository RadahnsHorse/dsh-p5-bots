# dsh-p5-bots

「怪盗团」是 DeepSeek Harness 的多成员协作插件。0.2.24 支持 DSH `0.4.0-rc.2`，并保留原有的 `>=0.2.2-rc.5 <0.3.1` 范围。「怪盗团」入口用于招募和配置成员。左侧工作区同栏提供「作战群聊」和「成员对话」，支持流式回复和审批。 [运行接口](docs/runtime-api.md) · [会话引擎](docs/engine.md)

0.2.24 在桌面版准备安装更新时暂停消息流，取消或失败后自动重连。DSH 的「聊天模式」使用宿主预设，「无工具」禁止 Agent 调用任何工具，「只聊」直接使用模型池。

0.2.21：DSH 模式（预设）加载失败时，报错会写出模式名和宿主给出的原因，不再只说「模式已失效」。群聊接力的默认跳数上限从 6 改为 8，在「管理群聊」里可按群改成 1 到 999 的任意值，或勾选「不限制」（成员之间可能互相叫个不停并一直消耗额度）。新上限只对之后开始的接力生效，已经存在的群保留它们原来的数值，需要时手动改。

0.2.22 支持在群聊里显示 Markdown 标题、表格、加粗、列表、引用和代码块。宽表和长代码可在气泡里左右滚动。启用 P5 主题后使用漫画气泡，未启用时保留方框。消息显示发送或回复完成的时间，旧消息没有时间记录时留空。

## 安装和使用

在 DSH 插件管理中添加本地文件 `dsh-p5-bots-0.2.24.tgz`。装完或升级后，完全退出 DSH（包括托盘）再打开。

```powershell
dsh plugin --profile desktop add .\dsh-p5-bots-0.2.24.tgz --prefer-offline
```

1. 在 DSH 模型设置连接一个来源，再到「怪盗团」招募成员。招募默认使用 DSH 模型池。本机已安装且版本受支持的外部 CLI 可选。安装包可离线添加，外部 CLI 和独立登录插件由用户按需配置。
2. 在侧栏「作战群聊」点「＋」创建群聊。任务栏的「群设置」可增减成员、改名，更多群操作可删除群聊。尚在群内的成员继续使用原会话。
3. 从侧栏「成员对话」或名册的「单独对话」直接给成员发消息。双击任意拖拽分隔线可恢复默认尺寸。
4. 输入框底栏的「回复」决定没有 @ 提及时叫谁。右侧可以修改该成员的型号、思考力度和 DSH 干活模式，也可从「成员型号」选人。群成员徽标打开同一面板，保存的配置从下一回合生效。工具过程默认以一行摘要显示，待审批请求有独立的审批栏。
5. 群聊和成员对话打开时直接停在最新消息，新消息和流式回复自动跟着往下走。往上翻看历史时，输入框上方右侧出现「回到底部」箭头，点击或用键盘回车即回到最新消息，行为与 DSH 原生对话页一致。

有 P5 主题时自动使用该主题提供的头像和「回到底部」箭头图。独立安装时显示首字头像，箭头显示 DSH 同款的 chevron 图标。插件包里不含任何主题图片。

群聊和成员对话支持粘贴截图、文件和拖入附件，每个文件最多 20 MiB。只发附件时可用底栏的「回复」指派成员。能接收图片的运行时会收到原生图片，其他运行时收到路径和说明。只聊会以内联引用的方式附上 64 KiB 以内可识别的文本；干活成员可按本机路径读取文件。

原件保存在 `<DSH_HOME>/storages/dsh-p5-bots/attachments`，删除群或成员对话时清理其原件。DSH 模型池原生传图时，宿主还会在自己的附件库保存去重的图片对象。这些共享对象由 DSH 管理。

## 版本记录

0.2.5 在 0.2.4 防护与斜杠选技能基础上，为群聊和私聊回合卡头部新增每轮 Token 用量与缓存命中率小标签（如 `757,035 tok · 缓存 91%`，紧跟「用时」保持单行，宽窗拥挤时省略号截短长型号、悬停显示全称；窄窗自然换行），点开或悬停展示与 DSH 原版同口径的 P5 风格用量面板（总数 = 未缓存输入 + 缓存读取 + 输出；缓存命中 = 缓存读取 ÷（未缓存输入 + 缓存读取）；有写入缓存时在「未缓存输入」正下方以缩进子行展示「其中写入缓存」）。覆盖 DSH 模型池（只聊/干活多步累加）、Claude Code、Codex（同线程累计转本轮增量）和 Antigravity，Cursor 等拿不到用量时自然留空不显示 0；用量随回合持久化到本机 SQLite，且全链路回调套用 0.2.4 异常隔离保护。

0.2.4 保留斜杠选技能。在后台限时初始化怪盗团，单独处理插件事件异常。升级脚本用 90 秒窗口验证侧栏入口，启动失败时保留诊断并退回 0.2.2。0.2.3 已从正式 DSH 撤回，归档留作核对。

0.1.1 **已撤回，未上线**。正式验收后已回滚至 0.1.0。0.1.3 为外部 CLI 增加真实型号徽标、自定义型号、API 型号发现和思考力度拆分。0.1.4 两个候选包（`5f37fe96eb478ad0ef9a26f18eabd739c3c6715dd8cda8552f5bed86e75aa6db` 与 `9e5de53bd63ee7e2216ee63dd1f3ebcb2bb78277af0a1da7cc8aa802a0a1bd9e`），**均未上线，被 0.1.5 取代**。0.1.5（`8c263187dad7b43d8e9c0b10e61dd8e8a1f00345330d1400e0cbfb09212963b2`）**被 0.1.6 取代，未上线**。0.1.6 在四档执行权限、友好型号名与 Antigravity 全型号思考力度之上，将怪盗团默认头像改为运行时读取 P5 主题 `--p5-mod-agent-portraits` 的 20 张工作区对话头像（不拷贝任何图片进插件包；无主题时回退为深墨斜切首字占位），招募弹窗与成员详情支持 20 格选择及自定义上传，已有成员按 ID 确定性分配互不重复的头像，并在名册、详情、回合卡、@ 菜单、成员栏与群头像拼贴保持一致。0.1.7（`f4616f3f83bf376f210eabba8484a77284f190df9178db2ee547d6ac07b94617`）**为未上线候选，被 0.1.8 取代**。0.1.8 在 0.1.7 侧栏群聊/私聊同框、建群后增减成员与删群、5 处边框拖拽缩放、去外部 CLI/SDK 强依赖基础上，精修了招募弹窗固定头尾防裁切与 10×2 紧凑头像网格、左栏最小拖拽高度与悬停细滚动条，以及名册卡片右下角内嵌私聊入口。

0.1.9 统一群聊工具摘要、回合排序和手动重试，在输入框底栏增加成员型号与思考力度，将运行超时改成可配置的静默检测，支持粘贴和拖入附件，并修复主题头像在招募和更换网格中的比例。

0.1.10 增加 DSH 干活模式选择和原生权限检查。0.1.9、0.1.10 的变更一并纳入 0.2.0。0.2.0 增加作战群任务、进度、任务问答和右侧任务栏。

0.2.1 让群聊和成员对话打开、切换和刷新后都停在最新消息，图片、附件和任务行后加载撑高内容时仍贴在底部，往上翻看时不会被新内容拽回。上翻后出现与 DSH 原生对话页行为一致的「回到底部」箭头（离底部超过 25 px 出现，平滑滚动，系统开启减少动态效果时直接跳转，可用键盘回车触发）。装了 P5 主题时箭头读取主题的 `--p5-mod-jump-latest-arrow`，不装则显示 DSH 同款 chevron。从任务详情「跳到聊天」仍停在目标消息。只改界面，不涉及数据库、名册、权限和运行时。

0.2.3 在作战群聊和成员对话的输入框打 `/` 选出当前回复成员的技能（Codex 用 `$`）。菜单只列这一位成员的技能，随消息保存，重试仍带上；打不开技能的运行方式改为把技能正文注入消息。

0.2.6 把聊天和任务详情里的本机绝对路径收成可点链接（文件图标 + 短名字，悬停完整路径）。左键在资源管理器中显示；右键提供「在文件夹中显示 / 用默认应用打开 / 复制路径」。优先宿主 `openWorkspacePath`，否则 argv-only `explorer.exe`。可执行后缀禁止默认打开；缺失路径变灰。不预览、不内嵌文件。该包基于 0.2.3 旧基线，未上线，被 0.2.7 取代。

0.2.7 把 0.2.4 的宿主异常隔离、0.2.5 的回合 Token 用量和本机文件链接放进同一个包。

0.2.2 修复招募或切换 Cursor 时的「CLI 预检超时」并支持 Cursor 思考力度选择：版本直接从安装目录读取、登录探测拿到打印结果即结束子进程不再死等退出、型号列表跳过耗时的 `session/new` 并与登录并行拉取，预检结果服务端与界面双层缓存（CLI 版本或登录凭据变化自动失效），慢步骤分阶段展示进度与「重试」按钮；通过 ACP `parameterizedModelPicker` 拆分 Cursor「型号 + 思考力度」（名册详情、招募弹窗与群聊底栏一致），无力度档位的型号置灰并说明原因，旧版带方括号参数保存的 Cursor 型号自动拆开兼容；同时修正本机 Antigravity 在线目录测试对已下线型号 `gemini-4-argon` 的硬编码断言。

## 作战群任务

群主页按「需要你」「进行中」「等待中」「已关闭」显示任务。点头像叠放查看成员、切换成员型号或进入私聊。点任务列表顶部的「＋」指派任务，点任务标题查看说明、时间线和待回答问题。回答后，负责成员收到一轮带回答的消息。待审批操作也在「需要你」里，点击后聚焦聊天里的审批卡。

每个群的任务编号独立，任务和历史随群保存在本机 SQLite 中。启用了工具的 DSH 干活成员与外部 CLI 干活成员可以建自己的任务、记进度、提问和关闭任务，也可给同群成员写备注。DSH 只读档可列出任务，询问档和工作区可写档的任务变更需批准。带 `run_code` 的 DSH 模式使用完全权限时，也能调用群任务工具。首次启动且没有现有名册时，插件创建六位默认成员；不会预建群或任务。

回合时限在「怪盗团 → 运行设置」。默认不限总时长，连续静默 20 分钟自动停止。待审批和正在执行的命令不计静默。代理和连通性测试在「联网设置」。 [群内任务接口](docs/runtime-api.md#群内任务)

## Windows 构建和测试

需要 Windows x64、Node 24+、DSH Desktop、Windows 自带的 .NET Framework 4.x C# 编译器。隔离界面 QA 另需 Python 3.12、Playwright 和 Chrome。QA 依赖项目同级工作目录中的 `single-qa-2wqmhq15`、`chat-harness`、`qa-pet-live.py`、`p5-task-card-qa`，以及已构建的 dsh-p5-theme 1.4.8 归档。

```powershell
npm.cmd ci --omit=optional --ignore-scripts --no-audit --no-fund
npm.cmd test
npm.cmd run build
npm.cmd pack --dry-run
$version = node --print "require('./package.json').version"
$releases = (Resolve-Path ..\..\releases).Path
$releaseArchive = Join-Path $releases "dsh-p5-bots-$version.tgz"
if (Test-Path -LiteralPath $releaseArchive) { throw "该版本已有发布包 $releaseArchive" }
$staging = Join-Path ([IO.Path]::GetTempPath()) "p5-bots-$([guid]::NewGuid())"
New-Item -ItemType Directory -Path $staging | Out-Null
npm.cmd pack --pack-destination $staging
$archive = Join-Path $staging "dsh-p5-bots-$version.tgz"
$evidence = "..\..\outputs\p5-bots-$version"
py -3.12 qa/import_orca_bots.py check-package --tgz $archive
py -3.12 qa/friend_clean_env_qa.py $evidence $archive
py -3.12 qa/chat_fixes_qa.py $evidence $archive (Join-Path $releases "dsh-p5-bots-0.1.8.tgz")
py -3.12 qa/portrait_ratio_qa.py "$evidence\portraits" $archive after
py -3.12 qa/release_attachment_smoke.py $evidence $archive
py -3.12 qa/dsh_pre_execute_probe.py --archive $archive --fixture-work (Resolve-Path ..) --out "$evidence\dsh-presets" --candidate
py -3.12 qa/dsh_pre_execute_probe.py --archive $archive --fixture-work (Resolve-Path ..) --out "$evidence\preset-migration" --candidate --migration-only
py -3.12 qa/tasks_qa.py "$evidence\tasks-claude" $archive --ui
py -3.12 qa/tasks_qa.py "$evidence\tasks-dsh" $archive --ui --runtime dsh-agent
node qa/task_transports_qa.mjs
py -3.12 qa/m6_qa.py $evidence $archive
py -3.12 qa/m6_qa.py $evidence $archive --theme-only
py -3.12 qa/scroll_latest_qa.py "$evidence\scroll" $archive
py -3.12 qa/scroll_arrow_qa.py "$evidence\arrow" $archive
py -3.12 qa/codex_chat_qa.py $archive "$evidence\chatgpt-after.json" --network-gate
py -3.12 qa/cli_auth_qa.py $archive $evidence
py -3.12 qa/cli_models_qa.py $archive $evidence
py -3.12 qa/claude_probe.py
node qa/codex-isolation.mjs
```

验收通过后，把同一个归档移入发布目录并记录 SHA-256。

```powershell
[IO.File]::Move($archive, $releaseArchive)
Get-FileHash -Algorithm SHA256 -LiteralPath $releaseArchive
```

Windows 上的 `npm.cmd test` 会先构建进程助手。`build:windows` 为安装包生成 `runtime/bin/p5-job-bridge.exe`。纯净环境验收从本地归档安装插件，分别验证独立安装和搭配 P5 主题时的行为。联调覆盖名册、群聊、审批、取消和宿主重启。主题回归执行 `check-pages.py`。认证回归使用回环端点和测试凭据。聊天演示使用 `qa/` 中的本地测试夹具。

### 发版步骤

0.2.4 隔离验收另用 `py -3.12 qa/slash_skills_qa.py $archive --out "$evidence\slash-qa" --real-codex`、`py -3.12 qa/regression_023.py $archive "$evidence\regression"` 和 `py -3.12 qa/formal_release_qa.py $archive "$evidence\formal-startup"`。桌面验收需要 Orca CLI、Python 的 `websocket-client` 及隔离的正式同款插件与技能副本。前两项分别核对技能选择和已有行为，桌面验收覆盖真实插件管理器、Orca 入口门槛和失败后从 0.2.4 回到 0.2.2。各脚本记录统一受保护的正式宿主 PID。

1. 每次发版同步当前版本、归档 SHA-256、安装、回滚及卸载步骤。
2. 用 `check-package` 核验任务数据、成员数据、图片资源、运行时 npm 依赖和捆绑 SDK 均为零；只有 `assets/calling-card/base.png` 与 `assets/calling-card/logo.png` 两条预告信素材归档路径豁免图片后缀，其余任何图片仍然拦截。干净安装后核验六位默认成员，且群聊和私聊列表均为空。

## 运行时与认证

| 运行方式 | 版本门槛 | 默认认证和能力 |
| --- | --- | --- |
| DSH 只聊和后台 Agent | DSH `>=0.2.2-rc.5 <0.3.1` 或 `0.4.0-rc.2` | 在 DSH 模型设置连接来源。只聊不启用工具。 |
| Claude Code | `>=2.1.332 <2.2.0` | 通过本机 Claude CLI 的 stdio 流式协议运行。支持只聊、干活与只读，可沿用本机配置、独立登录或使用 API Key。 |
| Codex | `>=0.172.0 <0.173.0` | app-server stdio，默认独立登录。支持干活与只读。 |
| Antigravity | `>=1.5.18 <1.6.0`，ACP 1 | 沿用 Windows 已登录账号。ACP 会话在插件目录中。支持干活。 |
| Cursor CLI | `2026.11.22–2026.11.30`，ACP 1 | 本机 Cursor 配置可用时沿用，否则选独立登录。支持干活。 |

版本区间是启动预检门槛。原生版本的覆盖范围和使用的测试上游见验收报告。CLI 的模型和思考力度采用协议公布的目录。当前 ACP 适配要求具有审批能力的干活配置。后台 Agent 在启动前检查模式实际呈现的工具和本轮权限。含 `run_code` 的模式仅允许完全权限。更新时，没有模式字段的既有 DSH 干活成员迁到标准模式并保留原权限档。 [模式、权限与升级说明](docs/deployment.md)

在 DSH 模型设置连接 ChatGPT 订阅和 DeepSeek。名册按 DSH 提供的配置状态优先列出已连接来源。ChatGPT「只聊」遇到 Agent 专用的 Ultra 时，会选该模型公布的最高原生思考力度。显式选择的原生力度照常生效。

Claude Code、Codex 和 Cursor 的认证方式在名册或招募弹窗设置，保存成员后下一回合生效。

- **沿用本机配置**。CLI 自己读取原生配置，适用于中转、Key 和 OAuth。成员用插件里的独立工作目录和会话映射。Codex 使用本机模式时，其他 Codex 窗口占用同一会话可能导致写锁。
- **插件独立登录**。在名册点「登录」，在浏览器完成厂商授权。插件私有目录为 `<DSH_HOME>/storages/dsh-p5-bots/providers/<cli>/`。Claude 和 Codex 分别使用 `CLAUDE_CONFIG_DIR` 和 `CODEX_HOME`，Cursor 使用独立的配置和应用数据目录。
- **API Key / 自定义端点**。填写 Base URL、Key 和可选默认型号，点「保存 Key」。同类 CLI 的 API 模式共用一份设置，Key 由 DSH 凭据库保存，通过专用环境变量交给本次 CLI 进程。名册仅显示固定掩码。编辑端点或型号时可以留空 Key 来保留已有凭据。Claude 使用 Messages API，可选择 Bearer（默认）或 `x-api-key`。Claude 的 Base URL 支持带或省略末尾 `/v1`。Codex 使用 HTTP 流式 Responses API，Cursor 使用其 ACP 运行时支持的 API。

Antigravity 沿用 Windows 原生登录，ACP 会话写入插件私有 `--gemini-dir`。预检读取本机 CLI 的认证状态或 DSH 凭据摘要。Cursor 的版本、登录状态和型号目录探测使用插件私有配置目录，避免启动时更新本机 `cli-config.json`。点「测试连接」才发送一条短请求，会消耗相应服务额度。

### 外部 CLI 型号与力度

Claude 的本机别名只取配置文件顶层 `model`、顶层 `env` 的四个型号变量，以及相应的进程环境变量。下拉会显示例如「Opus → relay-opus[1m]」。型号读取仅提取型号字段。CLI 按照自身的本机认证配置启动。

Claude Code 和 Codex 可在型号下拉选「自定义型号…」，填写完整 ID 并随成员保存。Cursor 和 Antigravity 接受其 ACP 目录内的型号。选择「API Key / 自定义端点」后，点「刷新型号」或「测试连接」会尝试一次 `GET /v1/models`。没有目录时沿用 CLI 自带选项和该 CLI 支持的自定义型号。群聊回合会保存运行时报告的型号和思考力度，便于复查历史回复。

型号和思考力度分别选择。ACP 优先使用协议提供的档位或变体，其次识别类似「Gemini 4 Neon (High)」的已知后缀。默认档位从会话当前模型或目录设置得出。若协议只提供一组变体，插件选择可用的 High 档或首个可用档，界面显示该选择。旧成员保存的变体 ID 会自动拆分展示，也能按原 ID 执行。保存成员时按基础型号和力度落盘。

### 联网与失败记录

在「成员名册 → 联网设置」可选「跟随 DSH / 系统代理」或「按域名直连」。前者是默认模式，插件将 Windows 手动系统代理和绕过项转换成外部 CLI 子进程的 `HTTPS_PROXY`、`HTTP_PROXY` 和 `NO_PROXY`，显式的代理环境变量优先。后者仅在插件新启动的外部 CLI 子进程的代理绕过列表加入 `chatgpt.com` 和 `auth.openai.com`。DSH 模型池使用宿主联网配置，插件不写 DSH 进程的全局代理环境。

联网设置旁的「测试连接」在受管子进程里按选中模式发起不带凭据的 HTTPS HEAD 请求。界面显示代理路径、HTTP 结果或传输错误。HTTP 405 表示端点可达，真实订阅回复需要单独验收。隔离回归用同一代理路径访问 ChatGPT 端点，并用回环模型验证只聊输出。

名册外部 CLI 的「测试连接」使用与群聊回合相同的型号、认证和代理，发出一次简短推理。失败原因直接显示在名册或回合卡，并写入 `<DSH_HOME>/storages/dsh-p5-bots/runtime-errors.ndjson` 和 `bots.sqlite` 的 `p5_runtime_failures`。记录包含错误摘要、可获知的型号、端点主机、认证头类型和按子进程环境判定的路由。

## 持久化与进程

群聊、回合结果、审批回执及会话引用写到 `<DSH_HOME>/storages/dsh-p5-bots/bots.sqlite`。消息和回合共用创建序号，失败和停止保留原位置。显式重试在末尾添加新回合。升级时，旧回合按触发消息与原预约序号补齐顺序。同一个 `operationId` 只启动一次。重启会重放已完成的结果，并继续调度尚未发给提供方的请求。已发给提供方、但终态尚未写入 SQLite 的回合显示中断，由用户检查后发起新一轮。认证 SSE 连接重建后以 SQLite 快照恢复状态。

在「怪盗团 → 联网设置」可调整单回合最长时间和静默时限。默认不限总时长，连续 20 分钟没有活动时自动停止。等待审批和仍在执行的命令不计静默时间。自动停止保留会话，下一轮说「继续」可以接续。

每个新回合读取该成员的 `SOUL.md` 全文和 `MEMORY.md` 前 200 行。DSH「只聊」用系统提示传入，后台 Agent 和外部 CLI 以当前回合开场说明传入。MEMORY 标记为参考笔记。编辑保存后，下个新回合读取最新内容。

审批支持四档执行权限（完全权限 / 工作区内修改 / 逐次审批 / 只读），新成员默认「逐次审批」；选择「完全权限」时弹出二次确认，并在名册卡片与群聊回合卡显示红底「全权」标记。各运行时的权限映射见 [docs/runtime-api.md](docs/runtime-api.md)。自动允许的每一步都会在回合卡工具过程标明「自动允许（完全权限）」或「自动允许（工作区内修改）」，同时写入 `p5_runtime_approvals` 与 `<DSH_HOME>/storages/dsh-p5-bots/runtime-approvals.ndjson`。「停止全部」与第 6 跳暂停对所有档位照常生效。原协议的撤回、10 分钟到期和宿主退出都会留下回执。DSH 后台 Agent 的前置监听按 Agent 会话和工具调用匹配。Windows Job Object 在创建 CLI 子进程时绑定进程树，再恢复初始线程，退出时关闭 Job 句柄。启动恢复读取当前插件数据库里的 Job 标记。 [Microsoft Win32 进程属性文档](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-updateprocthreadattribute)

Orca 参考许可位于 [licenses/Orca-MIT.txt](licenses/Orca-MIT.txt)。第三方声明见 [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES)。
