# Markdown 预览

在 DSH 右栏从原文件入口打开 `.md` 或 `.markdown`，点击路径栏的 **查看源码 / 查看预览**，在同一标签切换；两个视图独立保留阅读位置。源码只读、可选中，显示行号、语法高亮并折行。默认字号 **12 px / 22 px** 来自 Codex 26.1120.50957 单文件 Markdown 源码的发行基准，不冒充当前桌面偏好。正文继承 DSH 内容字号偏好。

预览支持常用 GitHub Flavored Markdown、相对图片和相对 Markdown 链接。同文档锚点可跳转；跨文件链接只打开目标文件，不定位其片段。HTML 不执行；外部图片由浏览器按 HTTP(S) 加载。停用插件或在原生查看器菜单选择内置实现，可回到 DSH 原生视图。普通文本、聊天 Markdown 和 Changes 不受影响。

## DSH 原生行为与接入方式

- 原生通过 `@deepseek-ai/dsh-client-ui-sidebar-documentpreview` 查看文件，标题栏的查看器菜单可以在不同实现间切换。
- 插件通过文档查看器 registry 及 `sidebar.right.tab.document` 和 `sidebar.right.tab.document.action` 注册自有实现，复用原生文件标签、文件读入、分页、刷新、打开及文件树，不访问宿主私有状态。视图选择只在当前标签的生命周期内保存。不会重排原生路径栏。
- 基线 DSH `0.2.2-rc.5`。运行 `pnpm --filter dsh-markdown-preview check` 和 `pnpm --filter dsh-markdown-preview test:host` 核对构建及真实隔离宿主；运行环境验证状态见插件目录元数据。

## 源码组织评估

采用本仓库 workspace：统一维护和交付，不涉及外部 fork 历史、独立团队或权限。本插件独立打包，第三方库由构建器限量捆绑。维护方或源码来源发生变化时再评估 submodule。
