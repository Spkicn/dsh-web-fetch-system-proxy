# dsh-web-fetch-system-proxy

[![CI](https://github.com/Spkicn/dsh-web-fetch-system-proxy/actions/workflows/ci.yml/badge.svg)](https://github.com/Spkicn/dsh-web-fetch-system-proxy/actions/workflows/ci.yml)

让 DeepSeek Harness（DSH）的 `web_fetch` 自动跟随 **Windows 当前用户的静态系统代理**：启用系统代理时走代理，未启用时显式直连。切换 Windows 设置后，下一次 `web_fetch` 立即使用新状态，不需要重启 DSH。

> 当前版本：`0.1.0`。针对 DSH `0.4.0-alpha.1` 的 `web` 服务与 `WebFetchProvider` 契约开发和验证。仅支持 Windows，以及 WinINET 手动配置的 HTTP/HTTPS 代理。

## 行为

| Windows 设置 | 目标地址 | `web_fetch` 的传输 |
|---|---|---|
| 关闭“使用代理服务器” | 任意 HTTP(S) 地址 | 显式直连 |
| 开启，目标命中绕过规则 | 任意 HTTP(S) 地址 | 显式直连 |
| 开启 | 本机回环地址 | 始终直连 |
| 开启，未绕过 | HTTPS | 通过配置的 HTTP(S) 代理建立 CONNECT 隧道 |
| 开启，未绕过 | HTTP | 通过配置的 HTTP(S) 代理转发 |

几个关键点：

- **只看 Windows 系统设置。** 每次调用读取 `HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings`，不复用进程启动时的环境变量快照。
- **没有系统代理就是直连。** 即使环境里仍有 `HTTP_PROXY`、`HTTPS_PROXY` 或 `ALL_PROXY`，`web_fetch` 也不会使用它们。
- **不会静默降级。** 系统代理打不开、格式错误，或配置使用了不支持的 SOCKS / PAC 时，调用会明确失败，不会在用户不知情时从代理改成直连。
- **只影响 `web_fetch`。** 插件不调用 `setGlobalDispatcher`、不改 `process.env`；模型请求、`web_search`、MCP 和其他工具仍使用 DSH 原来的传输策略。

完整规则和设计取舍见 [架构文档](docs/architecture.md)。

## 范围

**支持**

- Windows 10/11 当前用户（WinINET）手动代理：设置 → 网络和 Internet → 代理 → “使用代理服务器”。
- `ProxyServer` 的两种常见格式：`127.0.0.1:7897` 或 `http=host:port;https=host:port`。
- `ProxyOverride` 中的精确主机名、`*` 通配符、`<local>`、以及带端口的条目。
- 代理解析失败重试仍由外层 DSH 管理；本插件沿用 `web_fetch` 现有的 URL、同源重定向、超时、大小、字符集和内容类型边界。

**不支持，且会明确报错**

- PAC 脚本、自动检测代理、`DefaultConnectionSettings` 二进制中的自动配置策略。
- SOCKS4/SOCKS5 代理、FTP 代理和需要额外协商（例如 NTLM）的代理认证。
- 非 Windows 平台。此时本插件的 `http` provider 会报告不可用。

`https=host:port` 表示“访问 HTTPS 目标时使用的代理入口”。代理入口本身默认是 HTTP；如果代理软件确实提供 TLS 入口，可写成 `https=https://proxy.example:8443`（或把裸地址写成 `https://…`）。

## 安装

仓库**没有构建步骤**，也没有安装脚本。运行期依赖只有锁定版本的 `undici`。

```powershell
git clone https://github.com/Spkicn/dsh-web-fetch-system-proxy.git
```

然后在 DSH 的 **Plugins → Add plugin** 中选择克隆下来的本地目录（或按 DSH 的插件管理方式把该目录作为 bundle 安装）。确认 `web-fetch-system-proxy` 行与对应 bundle 均为启用状态；若 DSH 提示需要重启，按提示操作。

安装后的组合行为：

1. bundle patch 禁用内置的 `web-fetch-http` 行（它只能跟随启动时的进程级 dispatcher）。
2. 本插件的 `web-fetch-system-proxy` 行注册一个兼容的 `http` fetch provider。
3. 抓取提供者菜单中会看到 **HTTP (Windows system proxy)**；`web` 服务及其他行不会被重写。

禁用或移除本 bundle 后，DSH 恢复内置的 `web-fetch-http` provider。

## 配置

默认值写在 bundle 的 `cordis.patch.yml`，与内置 HTTP fetch provider 一致：

| 字段 | 默认值 | 说明 |
|---|---:|---|
| `maxResponseBytes` | `5000000` | 响应字节上限 |
| `maxBodyChars` | `100000` | 解码后的正文字符上限 |
| `timeoutMs` | `30000` | 单次抓取的资源超时；模型工具还有自己的外层预算 |
| `maxRedirects` | `5` | 最多跟随的同源重定向次数，`0` 表示不跟随 |
| `userAgent` | `deepseek-harness/0.4.0-alpha.1` | 请求使用的产品 User-Agent |

如需覆盖，请针对 **`web-fetch-system-proxy` 行**提供完整 `config`（DSH 的配置覆盖是整体替换，不会深合并）。系统代理地址、绕过列表和开关不在这里配置，它们始终来自 Windows。

## 常见问题

**设置了环境变量 `HTTPS_PROXY`，但 `web_fetch` 不跟随？**

这是预期行为。本插件按需求只看 Windows 系统代理。其他 DSH 网络流量仍由内置的进程级环境代理策略控制，两者相互独立。

**浏览器能上网，`web_fetch` 报代理不可用？**

如果 Windows 开启了系统代理，请先把代理软件启动并确认其 HTTP 端口可用。插件不会绕过一个已配置但不可达的代理。若 Windows 只有 PAC 或 SOCKS，请改成手动 HTTP/HTTPS 代理；错误码会说明原因。

**怎么判断实际用了哪条路？**

自动化测试用本地假代理验证了真实网络路径，不需要改注册表。人工核对时可在 Windows 设置里暂时关闭“使用代理服务器”，下一次 `web_fetch` 应直接访问；重新开启后再调用应走代理。排查时只看行为，不要在日志里粘贴带用户名密码的代理 URL。

## 开发

```powershell
npm install
npm test
npm run check
npm pack --dry-run
```

测试会启动本机临时 HTTP 服务和假代理，覆盖真实 HTTP 转发、HTTPS CONNECT、切换代理开关、重定向、大小限制以及绕过路径；测试不会写真实注册表。详细命令、测试映射和本地 DSH 验证流程见 [开发指南](docs/development.md)，本次安装与在线抓取的实测结果见 [验证记录](docs/verification.md)。

## 目录

```text
src/
  index.js               DSH Host 插件入口
  provider.js            WebFetchProvider：显式直连/代理、重定向、读取与限制
  proxy-route.js         纯函数：解析 ProxyServer、绕过规则与路由决策
  windows-registry.js    读取 WinINET 设置并构造快照
  transport-failure.js   网络错误到 WEB_FETCH_* 的映射
test/                    Node 内置测试运行器与本地代理夹具
docs/                    架构和开发文档
cordis.patch.yml         DSH bundle 组合补丁
locale/  icon.svg       插件列表所需的显示资源
```

给在此仓库工作的自动化代理：先读 [AGENTS.md](AGENTS.md)。

## 许可

[MIT](LICENSE) © 2026 Spkicn
