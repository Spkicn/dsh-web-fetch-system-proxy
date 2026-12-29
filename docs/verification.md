# 2026-12-29 本机验证记录

这是一次环境相关的点时刻记录，不是对所有 DSH 安装的保证。自动化验证可以随时重新运行；DSH 安装与在线路由验证的结果取决于当时的 profile 和网络状态。

## 版本与安装

- DSH 运行时版本：`0.4.0-alpha.1`（Host `Runtime.getVersion`）。
- Node.js：`24.11.1`；`undici`：`8.12.4`。
- `plugin_manager` 以仓库绝对路径执行 `install_bundle`，返回 `application: "applied"`、`enabled: true`、`bundle: "dsh-web-fetch-system-proxy"`、`version: "0.1.0"`。
- profile 的依赖记录为 `"dsh-web-fetch-system-proxy": "link:D:/Repositories/dsh-http-proxy"`，并加入 bundle 列表。
- 安装器报告了三个与本次插件无关的既有告警：`@local/dsh-task-anchor`、`@local/dsh-verify-gate`、`@local/dsh-user-boost` 找不到模块。它们不涉及本插件的注册结果。

## 组合与在线调用

读取真实的 Windows 设置：

- `ProxyEnable=0x1`
- `ProxyServer=127.0.0.1:7897`
- `ProxyOverride` 包含 `localhost`、`127.*`、`192.168.*`、`*.local`、`<local>` 等项
- 当时无 `AutoConfigURL` / `AutoDetect` 值，因此选择静态代理路径

通过只读探测确认 `127.0.0.1:7897` 有监听进程（`verge-mihomo`）。当前 shell 的环境代理指向 `127.0.0.1:12450`，但该端口当时**没有监听**。

安装后通过 `cordis_inspect` 读取组合：

- 内置 `web-fetch-http` 行状态：`inactive`
- 本插件 `web-fetch-system-proxy` 行已被组合记录（该插件未导出 Config schema，因此 Config 目录显示 `absent`；这不是“未激活”证据）

在该状态下用当前会话真正调用模型工具：

1. `web_fetch("https://example.com/")` 成功，返回 HTTP 200 和示例页面正文。
2. 启动一个只监听 `127.0.0.1:18765` 的临时 HTTP 源，`web_fetch("http://127.0.0.1:18765/")` 返回 HTTP 200 与 `DSH_DIRECT_LOCAL_OK host=127.0.0.1:18765`；验证后立即关闭该临时服务。

解释与限制：

- 内置 fetch provider 已被停用，启动时的环境代理端口又没有服务；在线 `web_fetch` 仍成功，与“本次调用使用活动的 Windows 系统代理”一致。
- 回环直连由真实工具和自动化测试共同覆盖。
- 没有修改真实注册表来制造“关闭系统代理”的在线场景；该场景由注入快照的自动化测试覆盖，测试还显式安装了一个全局代理，证明直连调用不会误走它。
- 安装输出中的 `pnpm` 元数据拉取错误（`ECONNREFUSED`）未阻止本地链接与启用；真正需要确认的是上面的 `applied`、链接记录和在线工具结果。
- 本次没有用本地假代理替换真实线上 Windows 代理，也没有绕过 DSH 的插件管理流程。

## 自动化与打包

- `npm test`：37 项通过，0 失败（含只读当前注册表的冒烟测试）。
- `npm run check`：通过。
- `npm pack --dry-run --ignore-scripts`：16 个文件，包内无测试、CI 或本机状态文件。
- 首次推送触发的 GitHub Actions CI（run `52504724213`）在 `windows-latest` 的 Node 22 与 Node 24 两个 job 均成功：`npm ci`、`npm test`、`npm run check`、`npm pack --dry-run` 全部通过。

## 2026-12-29 模型 API 路由增量验证（0.2.0）

本节记录后续增加 `modelApiProxy` 后的实机检查，仍是点时刻证据。

- 更新本地链接目录中的源码与依赖后，用 `plugin_manager` 对精确条目 `include:web-fetch-system-proxy` 执行 `set_plugin(enabled: true)`，返回 `application: "applied"`。随后 `cordis_inspect` 的 Config 目录从原先无 schema 的 `absent` 变为 `schema`，证明运行中的 DSH 已读取新的 `Config` 与默认值。既有无关告警仍是缺失的三个 `@local/*` 插件，与本次功能无关。
- 默认 `modelApiProxy: direct`：重载后当前模型会话继续产生后续推理与工具调用，没有因临时包装 `globalThis.fetch` 而中断；流外工具与本地抓取继续工作。
- 固定端口实测：在 `127.0.0.1:18991` 启动一个仅观察 CONNECT 目标并原样透传 TLS 的临时转发代理。把本地 `cordis.patch.yml` 中的 `modelApiProxy` 临时设为 `"18991"` 并重载插件；下一次真实模型推理期间，临时代理记录了多次 `CONNECT wb.spkicn.cn:443`，随后模型会话正常继续。代理未终止 TLS，也未读取提示词、响应内容或密钥。这次观察证明真实模型 SDK 的请求确实使用了配置的固定端口。
- 恢复：立即把配置恢复为 `direct` 并再次重载，随后停止临时代理；后续模型回复和工具执行仍正常。临时端口没有写入提交历史。
- `system` 模式由自动化测试用本地假代理验证了真实请求、每流一次 Windows 快照及下一次流重新读取；没有为现场验证再次切换真实 Windows 系统代理。Windows 系统代理此前已实测在 `127.0.0.1:7897` 活动，`web_fetch` 仍按既有行为使用它。
- 自动化：新增模型路由测试后共 46 项通过、0 失败；`npm run check` 通过，验证依赖锁定为 `undici@8.12.4` 与公共配置库 `@deepseek-ai/schemastery@3.20.2-alpha.3`，以及只允许 `src/index.js` 导入该公共库。

模型覆盖边界仍是：`modelApiProxy` 只处理 `llm/stream` 内通过全局 `fetch` 发出的 HTTP(S) 请求；不覆盖 WebSocket、原生 agents（例如 Bedrock）、模型发现、登录和凭据刷新。

## 2026-12-29 可视化配置页增量验证（0.3.0）

- 本地链接目录加入 `client.js` 与 `dsh.client` 清单后，对精确条目 `include:web-fetch-system-proxy` 再次执行 `plugin_manager set_plugin(enabled: true)`，返回 `application: "applied"`。
- `cordis_inspect` 的 Host `Config` 仍显示该行 `status: "schema"`，投影包含 `modelApiProxy` 的默认值 `direct` 及字符串/数字类型分支。
- `cordis_inspect` 的 Client `Slots.listSubTree(root: "plugins.row.config")` 在重载后显示 active 占用者 `dsh-web-fetch-system-proxy#web-fetch-system-proxy`，说明浏览器的模块加载器已加载新的 `client.js`，注册的是能被 Plugin Manager 精确分发的配置页。
- 自动化：`npm test` 共 59 项通过、0 失败。Client 测试用真实 React 服务端渲染三种模式、固定代理输入、双语、加载/不可用、只读状态；再用 `react-test-renderer` 驱动事件，验证非法输入阻止保存、撤销、提交唯一 `modelApiProxy` 的 `set` 路径和 revision、成功提示、宿主拒绝时保留草稿、拒绝后的外部恢复值不覆盖不同的未保存草稿且可重试、宿主快照变化后的控件同步。Client/Host 校验接受性还跑同一 corpus 对照。渲染器自身的 deprecated 提示不影响测试结果。
- `npm run check` 通过；`npm pack --dry-run --ignore-scripts` 显示 18 个文件，已包含根目录 `client.js`，不包含测试与 devDependencies 的 React 包。

**视觉验证限制：** 本机桌面窗口的 Computer Use 授权请求超时，独立浏览器会话访问 DSH GUI 返回 401，因此本次没有执行真实界面截图、浅/深色像素检查或通过鼠标点击完成保存。已有证据是 DSH 运行时 Client slot 已 active、组件经真实 React 渲染与交互测试；不能把它表述为已完成真实页面的视觉验收。用户重新加载/刷新 Plugins 页面后应能从“系统代理路由”行进入配置页。

只读 UI/UX 评审随后基于源码、DSH 0.4.0-alpha.1 的真实主题 token 与测试给出结论：没有阻断性功能缺陷。评审指出的两处真实问题已修复——浅色主题下成功/只读正文改用 `label-primary`（状态色仅作圆点/边框，避免低对比度小字），以及外部已接受值变化后不再残留旧保存/拒绝通知。评审另指出的 Client/Host 校验范围和恢复读后丢失草稿两处中间问题，也已以 corpus parity、草稿保留和 revision 前进测试固定。可选的统一原生字段边框/触摸字号未在此次范围内调整。
