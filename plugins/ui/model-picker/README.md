# dsh-model-picker

从左侧栏的线缆图标进入「模型管理」。页面默认显示 Overview，Models 侧栏依次列出 Overview、Add provider 和已连接的厂商。Overview 的单列连接清单与左栏共用连接状态，点击厂商或连接行进入对应详情。窄窗口的导航自动换行，可用模型可按厂商展开。

在 Add provider 选择厂商和连接方式。Desktop 显示安装及登录检测，API 显示对应凭据配置。详情的 Desktop 与 API 分区分别显示账号与适用的添加入口。Codex 0.1.10 与 Qoder 0.1.10 可通过独立、已登录的配置目录关联桌面账号。Codex 的 API 分区使用 OpenAI API Key，Qoder 使用 PAT，Grok 0.1.4 使用 xAI API Key。DeepSeek 原生登录由 DSH 账号菜单管理，命名 API 账号可从管理页添加。Grok 的 Desktop 选项检测 macOS 宿主是否安装 Grok Bot。连接使用 xAI API Key。

在 DSH 输入框的模型菜单中，悬停「Effort」打开推理档位，悬停「Models」先打开厂商列表。把指针移到厂商上，再展开该厂商的模型选择。厂商、模型和 Effort 面板按各自内容定宽定高。单个显著超长模型名显示省略号，悬停、键盘聚焦或触屏首次点按可查看全名。相邻项和子菜单之间可以移动指针，移出分支后逐级收起。窄窗优先使用上下停靠，触屏可逐级点按。键盘可用方向键进入或返回，搜索覆盖所有已加载的厂商和账号。模型列表和搜索结果标注已知的 Desktop 或 API 来源。选中模型才改变当前会话的选择，结果与 `/model` 共用同一份状态。推理强度菜单读取当前账号与模型声明的档位。切换模型时保留仍受支持的显式档位，否则采用目标模型的默认值。没有声明档位时，输入框隐藏该菜单并省略选择参数。团队设置和其他菜单扩展由原生菜单管理。

Overview 和厂商详情直接显示当前账号的 Usage。连接多个路由时可切换账号，鼠标悬停或键盘聚焦用量圆环可查看明细。点击概览行尾的 Remove 后确认，DSH 才会解绑该厂商可移除的账号。原应用管理的本机登录和宿主内置连接由原入口管理。

- **DeepSeek** 显示已登录平台账号的钱包余额及赠金。通过模型管理连接的 API 账号从官方余额接口读取余额和赠金。 [DeepSeek 余额接口](https://api-docs.deepseek.com/api/get-user-balance/)
- **Codex** 优先用周剩余比例绘制圆环，明细列出各时间窗口和重置时间。连接状态需 [dsh-codex 0.1.5](../../runtime/codex/README.md)。
- **Qoder** 按所选账号展示套餐、额外购买和组织 Credits。连接卡片需 [dsh-qoder 0.1.5](../../runtime/qoder/README.md)。
- **Grok** 的 API 用量可从连接详情前往 xAI Console 查看。

厂商只返回余额或未返回可计算的额度比例时，圆环保留中性样式。没有用量数据时明细显示「用量暂不可用」。

展开管理页的厂商可以查看每个模型的说明、接入限制与推理档位。详情中的「查看可用模型」直接展开该厂商的目录。账号与模型目录变化后，页面重新读取宿主目录。

### 加载与刷新反馈

管理页分别提交模型目录、登录与账号查询的结果；一个慢请求不阻塞已返回的厂商或模型。刷新按钮立即显示旋转图标和「正在刷新」，保留可确认属于同一账号的旧数据；结束区分「已更新」「部分检查未能完成」和失败，并列出未确认的部分与检查时间。超时为 20 秒；不支持取消的 RPC 可能仍在远端运行，但其迟到结果不能覆盖本轮界面。减少动态效果偏好会关闭旋转，文字与无障碍状态仍保留。

手动刷新以点击时的展示范围为准：模型目录、基础连接查询、当前展示厂商的连接贡献，以及当时每个可见厂商所选账号的 Usage。切页或改选账号后的读取独立进行，不会无限延长原刷新；新出现的账号不冒充本次已检查。首次进入的「已读取基础连接信息」仅指基础查询，厂商和用量仍分别展示其加载状态。厂商不支持用量接口时显示真实的不可用状态／官方入口，不算作读取失败；旧贡献不能确认刷新终态时明确标记未确认，不声称全部成功。用量刷新失败不等于账号断连。

仅在插件生命周期内存中保留非凭据展示数据，不落磁盘；Host 重连、插件卸载或本页成功变更账号后失效，目录撤回后删除对应缓存。Usage 按完整账号路由隔离：Codex 绑定身份的命名账号及命名 DeepSeek API 可以保留同账号上次值；默认 CLI／平台账号及可原位换绑 PAT 的 Qoder 路由无法仅凭 route ID 确认身份，不跨读取保留其用量。目录／适配器事件令用量独立重读，并阻止身份不确定的旧请求回灌；切账号不显示另一账号旧额度。离开页面期间发生这些事件时清除旧展示快照，避免解绑后重入又显示旧成员；无变化的普通重入仍复用缓存。所有读取错误只保留固定错误类别，不记录上游响应或凭据。

## DSH 原生行为与接入方式

- **原生行为**。输入框的模型菜单由 `@deepseek-ai/dsh-client-ui-model-selection` 的 `ModelSelect` 渲染，负责当前会话的模型和推理强度选择。 [宿主菜单源码](https://github.com/deepseek-ai/deepseek-harness/blob/ca33fd6843b205e279c7ccb6cb73a472c78f5760/packages/client/ui-model-selection/src/client/ModelSelect.tsx#L550-L554)
- **接入方式**。向 `conversation.input.model.options` 加入 `id: 'dsh-model-picker'`、`order: -100` 的「Models / 模型」菜单项，复用会话的模型目录和模型选择操作。另以 `dsh-model-picker` 为键在 `main` 注册管理页，并在 `sidebar.panellist` 增加入口。停用时这些贡献随插件移除。 [客户端注册](src/client/index.tsx)
- **验证证据**。DSH `0.2.2-rc.5` 的隔离 Web 已验证模型选择和热启停，Desktop 已验证管理页入口及原生推理强度菜单。 [plugin.meta.json](plugin.meta.json)

### DeepSeek API 请求恢复

通过模型管理添加的命名 API 账号复用 DSH `0.3.0-rc.1` 的官方 DeepSeek Messages 适配器。该适配器负责 HTTP、SSE、空闲超时与取消；命名路由保留官方有界重试策略，在默认的 `EMPTY_RESPONSE`、`RATE_LIMIT`、`SERVER`、`TIMEOUT` 和 `TRANSPORT` 之外加入 HTTP 408 和未收到 `message_stop` 的干净 EOF（`STREAM_CLOSED`）。标准 Desktop/Web 组合中的 `dsh-llm-retry` 在同一轮次内对失败的模型步骤最多重试五次，接受策略上限内的有效 `Retry-After`，不重跑先前已完成的工具步骤。直接调用 `ctx.llm.stream()` 和未挂载重试执行器的自定义组合不会自动重试。

命名路由目前不使用独立「等待网络」。rc.5 的官方 Messages 适配器未提供推理 `fetch` 注入或标注 HTTP 建连阶段的错误回调；现有错误回调覆盖发请求以及读取 HTTP 响应和 SSE，不能凭底层错误码安全区分二者。待宿主提供传输扩展点或结构化的建连阶段错误后再接入共享等网策略；在此之前保留普通有限重试，不改写全局 `fetch`。

鉴权失败、额度不足、内容拒绝、取消及已识别的协议格式错误不纳入重试。命名路由不向会话诊断传递上游错误原文或响应体，只保留稳定错误码、可用的 HTTP 状态、重试延迟和符合格式的请求 ID。rc.5 对无法归类的流内 `error` 帧仍统一返回 `SERVER`，不保留能与已知过载区分的原始类型；流内失败也不携带 HTTP 响应头里的请求 ID。这两处需由官方 Messages 适配器改进。插件不改写宿主的 `deepseek-official`（配置 API Key）和 `deepseek-account`（DSH 登录）路由；它们的 408/EOF 恢复仍取决于各自的 provider 策略，默认不重试这两种失败。

## 安装与验证

需要 DSH `0.3.0-rc.1`、Node.js `^24.22.3 || >=26.13.1`。该插件可以与 Workbench 独立安装。

```sh
pnpm --filter dsh-model-picker check
pnpm --filter dsh-model-picker pack --pack-destination /tmp
dsh plugin --profile web add /tmp/dsh-model-picker-0.2.10.tgz
```

Desktop 可以在插件页安装 tarball。隔离 Web 验证使用 `pnpm --filter dsh-model-picker test:host`，需要本机 Chrome 或 `DSH_TEST_BROWSER_EXECUTABLE`。测试使用合成输入和临时 profile。

## 接入其他厂商

适配器在账号就绪后发布可用模型，解绑后撤回相应路由，并通过 DSH 的模型目录事件通知界面刷新。可用路由自动进入模型管理页和模型选择器。

需要提供连接表单的适配器可通过 `ctx.slots.inject` 注册 `modelPicker.connections`。它是 root 作用域的 list 插槽，贡献 ID 使用厂商标识。贡献组件通过 `renderCard` 提供摘要，可附上 `connection` 声明连接状态、账号数、各方式的详情与配置内容，并监听 `refresh` 响应刷新。适配器可在 `connection.accounts` 提供由模型路由 ID 和显示名称组成的账号条目，用量切换据此与详情显示一致的标识。账号凭据由适配器使用宿主支持的机制保存。

支持刷新终态的贡献可选提供卡片顶层 `refreshState: { revision, phase }`：`revision` 等于本次 owner 的 `refresh`，`phase` 为 `pending`、`success`、`error` 或 `unsupported`。它与账号变更的 `connection.busy` 独立。开始／结束都要报告对应代次，错误保留同账号 last-known 展示而非伪造断连；权威列表的成员增删仍须应用。读取需有有限截止并忽略过期响应，卸载释放监听及计时器。旧贡献仍能显示，缺少终态只会显示「不支持确认刷新状态」。

在 [Usage 读取](src/client/usage.ts)接入每个受支持的账号路由。需要支持厂商行 Remove 时，提供 `removeConnection` 解绑贡献，并在存在宿主管理的连接时标记 `hasExternalConnection`。

### 厂商 Logo：统一光学尺寸

1. 选用原始品牌图标，注明来源，随 Client 打包。在 [厂商 Logo 映射](src/client/connection-card.tsx#L9)用厂商 ID 登记 `src` 和 `fit`，由 `ProviderIcon` 统一渲染。
2. Overview、左侧厂商列表和详情标题共用 **24 × 24 CSS px** 占位。`fit` 是居中的图片适配框，不是可见轮廓尺寸。按图案主体、透明留白、宽高比和底板对比度校准：留白多可放大适配框，铺满的底板可收小，横向标志可比方形标志略宽。保留原始比例、轮廓和颜色，不拉伸、不裁切，也不改变文字起点或行高。白底图标如果在浅色界面失去轮廓，可启用 `lightEdge` 添加极轻的主题描边。
3. 在实际界面中以原尺寸并排检查新标志与 Codex、Qoder、DeepSeek：深浅主题下均无明显偏大或偏小、无偏心、无裁切；在详情页核对同一标志，并回归窄窗。相同 `width/height` 或外接框面积相等不算验收通过。

现有素材：Codex 和 Qoder 使用 macOS 应用图标。 [DeepSeek 官方品牌素材](https://github.com/deepseek-ai/awesome-deepseek-integration/blob/main/docs/_logo%20svg/ICON.svg) · [App Store 的 Grok 应用图标](https://apps.apple.com/us/app/grok-ai/id6670324846)

## 源码组织评估

使用现有 workspace，由 DSH-Plugins 统一维护并独立打包。模型选择和额度查询通过宿主接口接入，源码无需追踪第三方历史。若维护权限或发布流程形成独立仓库边界，再评估 Git submodule。
