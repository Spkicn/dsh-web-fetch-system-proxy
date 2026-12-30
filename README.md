# dsh-web-fetch-system-proxy

[![CI](https://github.com/Spkicn/dsh-web-fetch-system-proxy/actions/workflows/ci.yml/badge.svg)](https://github.com/Spkicn/dsh-web-fetch-system-proxy/actions/workflows/ci.yml)

一个带原生 DSH 配置页的插件，提供两个相互独立的网络出口策略：

- **`web_fetch`** 自动跟随 **Windows 当前用户的静态系统代理**：启用时走代理，未启用时显式直连；每次抓取重新读取，切换设置后下一次调用即生效。
- **模型 API 推理请求** 由 `modelApiProxy` 配置：走系统代理、完全不使用代理，或固定到一个本机代理端口 / HTTP(S) 代理 URL。

> 当前版本：`0.3.1`。针对 DSH `0.4.0-alpha.1` 的 `web` / `llm` 服务与 Client 槽位开发和验证。系统代理读取仅支持 Windows WinINET 手动配置的 HTTP/HTTPS 代理。

## 可视化配置

`modelApiProxy` 可以直接在 DSH 界面里修改，不需要手动编辑 YAML：

1. 打开侧栏 **Plugins（插件）**，进入 **Installed（已安装）**，选择本插件（标题：**系统代理路由**）。
2. 在插件详情的组件行中点击 **系统代理路由** 行名称，进入独立配置页；插件已注册原生 `plugins.row.config`。
3. 选择 **不走代理**、**跟随系统代理** 或 **固定代理**。选择“固定代理”后，可直接输入本机端口（例如 `7890`），也可输入 `http://127.0.0.1:7890` 等完整 HTTP(S) URL。
4. 点击 **保存**。DSH 的配置编辑器会以原子方式写入 profile，并原地更新运行中插件的实时配置；无需重启 DSH 或重载插件，下一次新的模型请求就会读取新出口。页面会显示保存成功或拒绝提示。还可以在保存前 **撤销更改**。

页面会显示当前已保存的值，自动校验端口范围与代理 URL，并在不合法、配置只读或 DSH 拒绝保存时给出可见反馈。保存只修改 `modelApiProxy` 一项，不会覆盖 `web_fetch` 的其他限制配置。当前可视化页只覆盖模型 API 出口；`maxResponseBytes` 等高级限额仍通过配置文件调整。

## `web_fetch` 的行为

| Windows 设置 | 目标地址 | 传输 |
|---|---|---|
| 关闭“使用代理服务器” | 任意 HTTP(S) 地址 | 显式直连 |
| 开启，目标命中绕过规则 | 任意 HTTP(S) 地址 | 显式直连 |
| 开启 | 本机回环地址 | 始终直连 |
| 开启，未绕过 | HTTPS | 通过配置的 HTTP(S) 代理建立 CONNECT 隧道 |
| 开启，未绕过 | HTTP | 通过配置的 HTTP(S) 代理转发 |

`web_fetch` 的规则始终固定为上述系统策略，不受 `modelApiProxy` 影响。它不读取 `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` 来决定出口，也不调用 `setGlobalDispatcher` 或修改 `process.env`。系统代理不可达、格式非法或使用了不支持的 SOCKS/PAC 时会明确失败，不会静默回退直连。

## 模型 API 代理：`modelApiProxy`

模型推理走 DSH 的 `llm/stream` 调用。每种底层协议通常经 `globalThis.fetch` 发出 HTTP(S) 请求，因此插件在该调用期间绑定一个异步上下文，为模型 SDK 的 `fetch` 提供显式 dispatcher。选择如下：

界面里的三种模式与下面的配置值一一对应。`Config` 把 `modelApiProxy` 声明为 DSH 的实时（volatile）字段，因此配置页能取得宿主表单；配置页使用同一 Host 配置事务保存它们。

| 配置值 | 模式 | 行为 |
|---|---|---|
| `direct`（默认）或 `off` / `none` | 不走代理 | 每次模型流使用显式直连 `Agent`；即使环境里有代理变量，或进程全局 fetch 原本会走代理，也不使用 |
| `system` | 系统代理 | 按 Windows 当前静态系统策略决定，遵循 `ProxyOverride` 与回环直连规则；每个模型流读取一次设置快照 |
| `"7890"`、`7890`、`"127.0.0.1:7890"` | 固定本机 HTTP 代理端口 | 固定转到 `http://127.0.0.1:7890/`，不读取 Windows 代理设置，也不应用系统绕过列表 |
| `"http://127.0.0.1:7890"`、`"https://proxy.example:8443"` | 固定代理 URL | 固定转到指定 HTTP(S) 代理，适合非本机入口或 TLS 代理入口 |

单字段示例（`cordis.patch.yml` 中 `web-fetch-system-proxy` 行的 `config`）：

```yaml
modelApiProxy: direct       # 显式直连
# modelApiProxy: system     # 跟随当前 Windows 系统代理
# modelApiProxy: "7890"     # 固定本机 7890 端口的 HTTP 代理
# modelApiProxy: "http://127.0.0.1:7890"  # 同样可用完整 URL
```

要点：

- **默认直连。** 默认值不依赖启动环境中的代理变量，适合已经能直连模型网关、或希望避免环境代理干扰的部署。
- **作用域限于模型推理流。** 主模型调用、辅助模型调用等经过 `llm/stream` 的请求都会使用该策略。模型流期间 SDK 发出的其他 HTTP(S) `fetch` 也属于该调用的传输范围；模型流之外的工具、`web_search`、MCP 等不经过这条拦截。
- **三次选路的推迟点不同。** `direct` 不读注册表；`fixed` 不读注册表；`system` 在一个模型流中首次发请求时读取一次，该流内后续 API 调用复用快照，下一个模型流重新读取。
- **不遗留全局改动。** 路由用 `AsyncLocalStorage` 隔离并行模型流；每个流有独立的 `Agent`/`ProxyAgent` 集合，流完成、失败或被取消时关闭。`globalThis.fetch` 仅在插件启用期间有一个可逆适配器，模型流之外逐参数转发给安装前的原函数；卸载后恢复。
- **配置校验前置。** 界面在保存前阻止非法端口、SOCKS、带路径的代理 URL 等；插件加载以及每个新模型流也会重新解析当前值，无效配置会明确失败，不会被解释成直连。`system` 模式遇到 PAC、自动检测或非法 Windows 设置时，模型请求同样会得到带原因的失败。

**模型路由的边界：** 该功能覆盖模型推理期间通过全局 `fetch` 发出的 HTTP(S) API 请求。不走全局 `fetch` 的传输（例如 Bedrock 的原生 `http(s)` agents、WebSocket 传输）、模型目录发现、OAuth 登录和凭据刷新不属于 `modelApiProxy` 的拦截范围。当前 profile 的 `workbuddy` 是 OpenAI-compatible 推理路由，已在真实 DSH 中验证固定端口命中。

完整设计和取舍见 [架构文档](docs/architecture.md)。

## 系统代理支持范围

**支持**

- Windows 10/11 当前用户（WinINET）手动代理：设置 → 网络和 Internet → 代理 → “使用代理服务器”。
- `ProxyServer` 的两种常见格式：`127.0.0.1:7897` 或 `http=host:port;https=host:port`。
- `ProxyOverride` 中的精确主机名、`*` 通配符、`<local>`、以及带端口的条目。
- `web_fetch` 沿用原有的 URL、同源重定向、超时、大小、字符集和内容类型边界；重试由高层策略管理。

**不支持**

- PAC 脚本、自动检测代理、`DefaultConnectionSettings` 二进制中的自动配置策略；检测到显式 `AutoConfigURL` / `AutoDetect` 会报 `WEB_PROXY_UNSUPPORTED`。
- SOCKS4/SOCKS5、FTP 代理和需要额外协商（例如 NTLM）的代理认证。
- 非 Windows 平台上的系统代理读取。此插件仅面向 Windows；`web_fetch` provider 在非 Windows 上报告不可用。

`https=host:port` 表示“访问 HTTPS 目标时使用的代理入口”。代理入口本身默认是 HTTP；如果代理软件确实提供 TLS 入口，可写成 `https=https://proxy.example:8443`（或把裸地址写成 `https://…`）。

## 安装与更新

仓库**没有构建步骤**，没有安装脚本。运行期依赖只有锁定版本的 `undici@8.12.4` 与公共 schema 库 `@deepseek-ai/schemastery@3.20.2-alpha.3`。

```powershell
git clone https://github.com/Spkicn/dsh-web-fetch-system-proxy.git
```

然后在 DSH 的 **Plugins → Add plugin** 中选择克隆下来的本地目录（或按 DSH 的插件管理方式把该目录作为 bundle 安装）。确认 `web-fetch-system-proxy` 行与对应 bundle 均为启用状态；若 DSH 提示需要重启，按提示操作。已有本地链接的安装更新后，让 DSH 重新应用/启用该行即可触发重载。

安装后的组合行为：

1. bundle patch 禁用内置的 `web-fetch-http` 行（它只能跟随启动时的进程级 dispatcher）。
2. 本插件的 `web-fetch-system-proxy` 行注册兼容的 `http` fetch provider，并监听 `llm/stream` 进行模型代理路由。
3. 抓取提供者菜单显示 **HTTP (Windows system proxy)**；`web` 服务及其他行不会被重写。

禁用或移除本 bundle 后，DSH 恢复内置 `web-fetch-http` provider，模型 `fetch` 适配器也恢复为安装前的函数。

## 配置

默认值写在 bundle 的 `cordis.patch.yml`。插件导出的 `Config` schema 会校验这些字段，DSH 可在插件配置中读取它们：

| 字段 | 默认值 | 说明 |
|---|---:|---|
| `maxResponseBytes` | `5000000` | `web_fetch` 响应字节上限 |
| `maxBodyChars` | `100000` | 解码后的正文字符上限 |
| `timeoutMs` | `30000` | `web_fetch` 的资源超时；模型工具还有自己的外层预算 |
| `maxRedirects` | `5` | 最多跟随的同源重定向次数，`0` 表示不跟随 |
| `userAgent` | `deepseek-harness/0.4.0-alpha.1` | `web_fetch` 请求的产品 User-Agent |
| `modelApiProxy` | `direct` | 模型推理出口：`direct`、`system`、固定代理端口或固定 HTTP(S) URL |

日常调整 `modelApiProxy` 请优先使用上面的可视化配置页。只有界面不适用、需要修改高级限额，或需要批量配置时，再在 profile 补丁中覆盖 **`web-fetch-system-proxy` 行**；此时请提供完整 `config`（DSH 的配置覆盖是整体替换，不会深合并）。例如：

```yaml
- id: web-fetch-system-proxy
  config:
    maxResponseBytes: 5000000
    maxBodyChars: 100000
    timeoutMs: 30000
    maxRedirects: 5
    userAgent: "deepseek-harness/0.4.0-alpha.1"
    modelApiProxy: "7890"
```

界面保存的 `modelApiProxy` 是实时配置：DSH 原地更新运行中插件持有的值，下一次新的模型流读取新策略；已经开始的模型流保持它开始时捕获的策略与 dispatcher。其他普通字段改动仍由 DSH 重载该插件行后生效。Windows 的系统代理地址、绕过列表和开关不在这个插件里配置，始终由 Windows 设置提供。

## 常见问题

**设置了环境变量 `HTTPS_PROXY`，为什么 `web_fetch` 不跟随？**

这是预期行为。`web_fetch` 只看 Windows 系统代理。模型 API 则看 `modelApiProxy`：默认 `direct` 会忽略环境代理，`system` 看 Windows 设置，固定端口/URL 完全按配置。其他 DSH 网络流量仍使用内置的进程级环境代理策略。

**怎样给模型走固定端口？**

在插件配置页选择 **固定代理**，输入端口 `7890` 并保存；它等价于 `http://127.0.0.1:7890/`。若代理监听另一台主机、使用 HTTPS 入口或需要 URL 中的认证信息，则在输入框中填写完整 HTTP(S) URL。手动配置时对应 `modelApiProxy: "7890"` 或数字 `7890`。不要填写 SOCKS URL。

**保存设置会重启 DSH 或中断其他会话吗？**

不会。`modelApiProxy` 是 DSH 的实时配置字段，保存只更新它，不重启 DSH，也不重载插件或结束会话。已经开始生成的模型流沿用开始时的出口，新的模型流使用保存后的出口。

**浏览器能上网，`web_fetch` 或 `system` 模型模式报代理不可用？**

如果 Windows 开启了系统代理，请先启动代理软件并确认其 HTTP 端口可用。插件不会绕过一个已配置但不可达的代理。若 Windows 只有 PAC 或 SOCKS，请改成手动 HTTP/HTTPS 代理；错误码会说明原因。

**怎么判断实际用了哪条路？**

自动化测试用本地假代理验证真实 HTTP 请求、HTTPS CONNECT、三态切换与并发隔离，不需要改注册表。人工核对时可在 Windows 设置里切换系统代理；模型则可临时设为本机转发端口，观察它是否收到连接，再恢复 `direct`。排查时只看行为，不要在日志里粘贴带用户名密码的代理 URL。

## 开发

```powershell
npm install
npm test
npm run check
npm pack --dry-run
```

测试会启动本机临时 HTTP 服务和假代理，覆盖真实 HTTP 转发、HTTPS CONNECT、代理开关、固定端口/URL、模型请求的三态路由、并行隔离、取消清理、重定向、大小限制等；Client 侧还使用真实 React 做服务端渲染和交互状态测试，覆盖三种模式、表单校验、保存参数、拒绝反馈和只读状态。测试不会写真实注册表。详细命令、测试映射和本地 DSH 验证流程见 [开发指南](docs/development.md)，安装与在线验证结果见 [验证记录](docs/verification.md)。

## 目录

```text
src/
  index.js               DSH Host 插件入口、Config schema 与注册
  provider.js            WebFetchProvider：重定向、读取、限制与错误
  model-api-proxy.js     modelApiProxy 解析、异步上下文路由与 fetch 适配器
  proxy-route.js         纯函数：解析 ProxyServer、绕过规则与系统路由决策
  windows-registry.js    读取 WinINET 设置并构造快照
  transport-failure.js   网络错误到 WEB_FETCH_* 的映射
client.js                原生 DSH 配置页（React 工厂、三态控件、校验与保存）
test/                    Node 内置测试运行器与本地代理夹具
docs/                    架构、开发和验证记录
cordis.patch.yml         DSH bundle 组合补丁与默认配置
locale/  icon.svg       插件列表所需的显示资源
```

给在此仓库工作的自动化代理：先读 [AGENTS.md](AGENTS.md)。

## 许可

[MIT](LICENSE) © 2026 Spkicn
