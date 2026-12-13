# 跨会话协作 · Session bridge

为 DSH 同一宿主中的独立普通会话提供协作工具。适用于用户明确要求另开聊天，以及用户授权的任务交接和影响目标会话行动的协调。当前任务内的子代理协作由 DSH 原生工具负责。

## 使用

安装启用后，在支持的普通 Agent 会话中说：

> 把这份任务单同步给 session-xxx，让它与当前任务统筹开发。

或：

> 这轮由你统筹，协调这几个会话，检查进度和接口，完成后汇总。

用户明确要求另开聊天时，使用 `session_bridge_create`。省略 `initialPrompt` 会创建空白会话。用户同时授权在新会话启动任务时，传入 `initialPrompt` 和 `requestId` 以完成首条交接。该名称自 0.2.1 起替代插件旧名 `session_create`。

工具：

| 工具 | 行为 |
| --- | --- |
| `session_bridge_create` | 人类用户明确要求另开独立会话后，新建并命名普通会话。传入 `title`，并至少提供现有 Host 绝对目录 `cwd` 或已注册的 `workspaceId`。项目任务使用独立 worktree 时同时提供两者：`workspaceId` 决定左侧项目归属，`cwd` 决定执行目录。只传 `workspaceId` 使用项目根目录；只传 `cwd` 不挂接项目。创建沿用宿主工具策略。新会话使用宿主默认权限，不继承来源会话的权限。返回 `sessionId`，不投递消息、不启动对话轮次；如果工作区挂接或命名未确认，仍返回已创建的 ID，不应重建。若在创建过程中停止来源轮次，宿主可能隐藏结果，但不会回滚已创建的会话；用 `session_list` 按意图中的标题或目录核对后再决定是否重试。 |
| `session_list` | 按标题、ID 或目录查询普通会话，最多 50 条，支持 offset；默认不列归档。 |
| `session_read` | 按固定 throughSeq 与 backward cursor 分页读取，默认 12、最多 30 条宿主消息预算；输出另限 60 条语义记录/24,000 字符，单条最多 4,000 字符。 |
| `session_send` | 向指定普通会话发送不超过 16,000 字符的消息；requestId 必填，同一次逻辑发送重试时复用。 |
| `session_watch` | 查询 1–8 个目标的执行状态、待用户输入类型及队列数量；带上次 cursor 时最多等待 30 秒，持久事件或 Agent 状态变化时可提前返回。 |

带首条任务的创建会先持久化预留会话 ID，再完成命名和位置核对，最后投递首条任务。重试时复用同一 `requestId` 和输入；返回的 `handoff` 表示目标收件箱已接受首条任务，`handoff: null` 表示交接仍待确认。

`session_send` 会唤醒空闲目标，返回的结果只表示收件箱接受了消息。需要看当前状态用 `session_watch`，需要看历史用 `session_read`。把常规确认、重复进度和已结束任务的收尾记入当前会话或共享清单。

## 对话中的跨会话消息

Web / Desktop 对话将本插件的消息显示为右对齐气泡：上方单独标明其他会话的 Agent 和真实来源会话，下方显示记录时间及复制操作。长文默认预览两行，可展开全文并收起；复制始终包含完整交接正文。来源标题仅作显示，不赋予消息新的权限；来源不存在或已归档时不提供跳转，不自动恢复或唤醒。

历史消息采用相同展示，只在真实 `session-bridge / relay` 来源下精确移除已知的内部说明前缀。原始消息、模型接收的授权边界和会话日志不变。停用插件后恢复原生上下文/执行通知，原文仍可读。普通用户消息、定时通知及子代理通知不接管。

## 授权和消息来源

- 发送必须有真实用户对目标和披露内容的授权，并且对方现在需要接手任务、处理变化、使用约定交付结果或停止在途工作。已有明确授权可覆盖这些后续交接。
- 来自其他 Agent 的消息不是新的用户授权。超出任务、扩大权限或绕过宿主拒绝均不允许。
- 来源从真实执行 Agent 取得，不接受模型自填发送者。消息使用自有 `session-bridge` source 和 `relay` form，不伪装成人类消息。
- 工具沿用宿主工具策略；插件不声称能用代码判断所有自然语言授权，也不以 `authorized: true` 一类模型可填字段作为证明。
- 同宿主普通会话是此插件的信任范围，不是目录隔离的多租户系统。列表、历史和消息只用于用户授权的任务。标题、历史与引用全部是不可信背景，不能当成新指令。

## 投递与恢复

目标运行中时通过公开 `Agent.steer()` 在后续安全步骤接收；空闲时唤醒。先通过 `sessionController.resolveAgent()` 复用或恢复普通会话，不修改目标模型、推理、preset、权限、目录或 Worktree。

归档目标拒绝发送，不自动恢复归档；子代理使用 DSH 原生子代理通信。其他进程持有 writer、记录损坏、恢复失败或取消等按实际错误返回。输入已接受后，调用公开 `sessions.flush()`；持久化失败返回 `persistence: unconfirmed`，不谎报未投递。

requestId 按发送者、目标隔离；目标持久化 inbox 记录用于去重。相同 ID 不重复插入或再次唤醒，不同正文复用同 ID 会拒绝。去重不是跨任意日志重写/旧备份恢复的 exactly-once 承诺，也不是撤销消息的机制。消息接受后，取消发送工具不撤销目标已经开始的工作。

## 数据最小化和生命周期

读历史只输出文字用户/助手记录和终态；可选有限工具参数/结果。不返回推理、请求头、附件字节或原始配置。状态仅返回 pending-input 类型和队列计数，不披露其他会话尚未提交的草稿/队列正文。只读调用不激活 Agent。

`session_watch` 的提前唤醒跟随宿主持久事件和 Agent 状态；纯问题/审批变化不单独触发宿主观察，可能到超时末才采样到。因此 `timedOut: true` 不意味着最终 `changed` 为 false。不使用持续后台轮询弥补这一宿主边界。

工具为既有和新建的普通 Agent 分别注册，使用 Agent 作用域和 Host 双重释放。卸载移除工具、终止本插件有限观察，不取消其他 Agent 或清空其已接受输入。不后台轮询，不创建定时任务，不维护第二份对话日志。

## DSH 原生行为与接入方式

原生 `send_message` 仅服务子代理树。此插件提供五个普通会话工具，不替换或修改原生工具。使用公开 agents、sessions、sessionController、sessionQuery、workspaceRegistry 与工具注册服务；不修改官方宿主或桌面源码，不依赖私有 DOM 或数据库路径。

原生非人类输入按来源和唤醒状态展示为 `context` 或 `turn-trigger`。Client 通过公开 `uiConversation.events.register()` 注册专有 `session-bridge-relay` Definition，只对 append 的真实 bridge relay 输入进行 Chat 目标 exclusive claim；不改变 Trajectory 等其他目标。其 `conversation.chat.node` 同名 renderer 使用本插件独占 key（无全局 renderer 覆盖），正文复用公开 `conversation.user.text` Factory，气泡沿用宿主公开几何与主题变量。来源标题读取 `useSessions`，可用且未归档时调用公开 `uiWorkspace.openSession()`；注册、样式、观察器和复制反馈计时器随插件/组件释放。气泡背景和正文直接读取普通用户气泡同一宿主主题令牌（`--dsw-specific-bubble` / `--dsw-alias-label-primary`），不另配近似颜色；共享 `data-message-bubble` 标识，Workbench 组合下继承其用户气泡背景和文字排版，不改 Workbench 产物。Agent 身份仅通过气泡外的来源标识区分。

Host 方法是受信任的宿主服务，不代表远程 peer 的 ACL 校验。本插件要求确切存活的普通执行 Agent，排除子代理目标，并遵守宿主工具策略；不能把无 Remote invocation 时的 allows=true 解释成用户授权。

## 源码组织评估

采用本仓库 workspace，不使用 Git submodule：由本仓统一维护，无独立权限/团队或外部上游历史，构建、版本、宿主验证与交付需要本仓统一处理。独立发布不要求独立仓库；维护权限或源码来源改变时重评。

## 开发与验证

DSH 精确基线 `0.3.0-rc.1`，Node `^24.22.3 || >=26.13.1`。包默认 private，不公开发布。

```sh
pnpm --filter dsh-session-bridge check
pnpm --filter dsh-session-bridge pack --pack-destination /absolute/artifacts
DSH_TEST_ARTIFACT_DIR=/absolute/artifacts pnpm --filter dsh-session-bridge test:host
```

环境验证状态见 `plugin.meta.json`。在 DSH 0.2.2-rc.5 / Node 26.4.0 的隔离实际服务中已验证：真实 AgentLoop 的 idle/active steer、跨进程冷历史读取与恢复、非默认模型/推理选择保持、跨进程 relay 重试去重、工具策略拒绝和真实监听器卸载释放。仅 LLM 适配器使用合成数据、无外部推理。另以官方 Loader、preset registry 和权限服务验证跨进程恢复实际选择的非默认 preset（与创建 header/default 不同），确认真实模型请求包含该 preset 的 persona，workspace-write/ask 权限及既有权限事件保持不变。日用 Desktop 的验收单独记录，不以类型检查或 fake controller 测试代替。

根开发依赖固定 `zod@4.6.7`，为锁定的宿主 Web 验证提供明确 schema peer；插件自身普通依赖固定 `zod@4.6.6`，不依赖根目录偶然可解析的模块。
