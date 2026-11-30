# 发送前的本地文件预览卡

状态：proposed。原生草稿附件能力提交至 [官方 Discussions #14593](https://github.com/deepseek-ai/deepseek-harness/discussions/14593)；Workbench 的独立、仅本地预览入口不属于此接口，也不替换原生附件栏。

## 问题

Codex Desktop 26.1120.50957 在输入框内、正文上方横排文件卡；会话截图中的 Markdown 显示原文缩略图。当前 DSH Desktop 0.2.2-rc.5 中，通过「+」、拖放、粘贴加入有桌面路径的普通文件，和主动 `@` 选取使用同一类行内引用；只有图片和无桌面路径的普通文件进入原生附件栏。目标是区分主动提及与随消息添加，且不把已有的路径引用暗中改成文件上传。

- [rc.5 Composer 入站](https://github.com/deepseek-ai/deepseek-harness/blob/9c2670d3bce5275e0d1610272958121af87787bb/packages/client/ui-conversation/src/client/apply.ts#L504-L541)：实际 `File` 会先分类，有路径的非图片文件转换为编辑器中的 `ReferenceInsert`，只对 `uploads` 建立附件 id。
- [rc.5 附件栏的公开类型](https://github.com/deepseek-ai/deepseek-harness/blob/9c2670d3bce5275e0d1610272958121af87787bb/packages/client/ui-conversation/src/client/contract/slots.ts#L76-L103)：有序图片/上传文件、上传状态和动作，不包含桌面路径项；[原生附件栏](https://github.com/deepseek-ai/deepseek-harness/blob/9c2670d3bce5275e0d1610272958121af87787bb/packages/client/ui-attachment/src/client/ComposerAttachments.tsx#L33-L55) 也负责桌面及浏览器拖放处理。
- [0.2.3-alpha.3 / 已核对的官方 `master` 入站](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/client/ui-conversation/src/client/apply.ts#L504-L546)：仍然只把无路径普通文件和受支持的图片交给附件，桌面路径改成绝对路径但仍被转换为行内引用。[上游回归测试](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/client/ui-conversation/tests/apply-inject.client.spec.tsx#L609-L624) 明确断言带路径普通文件和目录进入草稿正文。
- 整栏替换也不是接入点：[`conversation.composer.bar`](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/client/ui-conversation/src/client/contract/slots.ts#L611-L635) 公开的是位置，真正的文件分类函数来自原条目自己的私有 `inject`，替换条目不会继承。`useInput` 的引用投影不包含入站来源，不能从中反推是用户手打 `@` 还是从文件入口加入。

## 方案或决定

**宿主拥有草稿和发送，Workbench 只拥有外观。** 请官方在原有文件入站处区分「用户添加的本地文件」与「在编辑器中主动 `@`」，并使前者能作为正文之外的草稿项呈现。推荐在现有 `conversation.input.attachments` 契约扩展一种非上传的 `local-file` 项，或提供等价的公开渲染入口；这只是提案，不是现存 API。无需要求宿主采用 Codex 外观或新传输协议。

最小宿主契约：

1. 三种新增入口共享同一次校验、目标会话路由和草稿提交；带路径普通文件保留稳定草稿 id 与名称，按同批选择顺序与原有图像、文件展示。目录、手动 `@` 和子会话附件限制维持宿主规则。现有渲染器在没有 opt-in 的情况下应有原生后备行为；不能因为未安装或热停用 Workbench 而丢弃已经选择的文件。
2. 本地项由宿主继续使用规范化文件引用发送，不进入上传队列、不伪造上传回执，不改变工作目录变更后文件身份的解析。由宿主定义多引用在提交文本中的确定位置，通过相同准入、队列、重试和撤销流程处理；显示层不重写正文。移除按草稿 id 定位，发送冻结时不能删除，拒绝后草稿仍可发送，接受后与正文一起清空。只含卡片时也应按原有「只含文件引用」的语义可发送。
3. 预览只读取用户实际选中的 `File` 的有限前缀，或经宿主授权的等价读取回调；不让 UI 按任意本机路径读取，不把预览写入发送文本。预览支持读失败或文件被移动时回退为文件类型与文件名，不影响草稿提交语义。文本按纯文本绘制，不解析 Markdown、不加载链接或执行文档内容。图片沿用原附件数据、上传限制及打开原图行为。
4. 附件呈现替换必须能保留原生拖放路由和遮罩；优先由宿主持有拖放，另给单项呈现位置，或以受支持的方式组合原生栏。不可从 Workbench 再挂一套全局拖放/粘贴监听来与宿主争夺同一事件。

未采用两种近似做法：扫描、隐藏行内 chip 不能可靠区分其来源并保证删除、撤销与键盘可访问性；把普通路径强制送入现有上传栏改变文件传递和准入，不符合这轮目标。只替换现有附件栏也触及不到截图里的文件。

## 影响与验证

用合成的三份同名型 Markdown 加一份长文件名，记录同位置参考截图。截图像素约 244×244 每卡、沿横轴间隔 16、预览高约 180、底部栏约 64；只有独立核对截图确为 2× 后才换算为约 122×122 CSS px、8px 间距与 90/32px 分区。验收约束是卡片在输入框内且高于正文、按添加顺序排列、横向溢出不会撑宽输入框、文件名一行省略但可读完整名称。删除按钮在悬停、键盘聚焦和触摸时可操作，移除不动正文和手动 `@`，图片和目录依旧走原入口。

- **独立原型已验证**：Chromium 158.0.8127.37、100% 缩放、DPR 2，970 px 深浅主题及 366 px 深色。三份合成 Markdown 的原型实测卡片 122×122 CSS px、间距 8 px、缩略和标题区 90/32 px；长名显示省略号，窄窗附件栏可滚动且页面无横向溢出。键盘移除只删指定项，焦点转到邻项或编辑器且正文保持不变。预览里的 Markdown 图片和链接不发请求，加入不可预览样例时用通用文件卡回退。第二版离线原型进一步通过 Chromium 文件选择器及合成 `DataTransfer` 拖放/粘贴读取实际 `File` 对象：按文件对象维持同名项身份、最多读取 16 KiB 文本前缀、PNG 缩略、损坏或不支持格式回退、保留混合粘贴的文字，0 个外部请求。样本由自动测试生成；原型不连接宿主，不能证明 Finder 原生入口、上传或路径语义，图片原图动作亦待宿主验证。
- **隔离宿主基线已复现**：运行未修改的 rc.5 Web，Chromium 158，在测试页用桌面路径桥的测试替身给三个合成 Markdown 提供路径。真实 InputBar 的文件输入与浏览器合成拖放/粘贴均各产生一个行内文件引用，没有观察到浏览器上传请求；没有提交。该用例验证宿主分流，不验证 macOS Finder 或原生剪贴板桥。
- **官方宿主才可验证**：从「+」原生选择、多文件从 Finder 拖入、文件剪贴板粘贴三条路径各走一遍；混入手动 `@`、PNG 和目录，确认只有新增普通文件进入新卡，原生图像与目录行为不回归。覆盖对话开始前后、同名不同目录、取消选择、混排顺序、只含文件、拒绝与重试、真实发送的路径和上传计数、会话切换/草稿生命周期、启停或卸载后的可见后备。禁止用视觉截图推断发送载荷。
- **恢复条件**：能在官方发布版本或上游可用构建里指出可保留来源、本地路径与生命周期的公开合约，且能通过实际文件入口取得该项。届时先用旧 Workbench 验证兼容和原生行为，再接入新 renderer；隔离和日常 Desktop 分别验证，不把 0.2.3-alpha.3 的草稿/文件查看能力当作本功能已支持。
