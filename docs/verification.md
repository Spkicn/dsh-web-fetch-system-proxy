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
