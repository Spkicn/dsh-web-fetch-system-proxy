# 架构与设计

## 要解决的问题

DSH `0.4.0-alpha.1` 的 `web_fetch` 由 `ctx.web` 的 fetch provider 执行。内置 `dsh-web-fetch-http` 调用 undici 时没有传 `dispatcher`，因此使用进程启动时由 `dsh-http-proxy` 安装的全局 dispatcher。后者只读取启动 environment，不读取 Windows 的系统代理，更不会在系统设置变化后自动切换。

直接改全局 dispatcher 或环境变量也能让请求变道，但会同时影响模型请求、`web_search`、MCP 和其他工具，并且有并发交错的问题。本插件的目标是只改变 `web_fetch` 每次调用的出口，同时保留它原有的抓取安全边界。

## 组件

| 模块 | 职责 | 是否 I/O |
|---|---|---|
| `src/index.js` | DSH Host 插件入口；注册 `http` fetch provider | 否 |
| `src/windows-registry.js` | 用固定参数运行系统 `reg.exe`，解析 WinINET 设置并生成快照 | 是：只读子进程 |
| `src/proxy-route.js` | 把代理快照和 URL 变成 `proxied`、`direct` 或 `unsupported`；纯函数 | 否 |
| `src/provider.js` | 实现 `WebFetchProvider`，创建并销毁本次调用的 dispatcher；处理重定向、上限、解码与错误 | 是：网络 |
| `src/transport-failure.js` | 把底层网络错误映射为稳定的 `WEB_FETCH_*` 说明 | 否 |
| `src/errors.js` | 对外错误形状与内部设置错误类别 | 否 |
| `cordis.patch.yml` | 禁用内置 HTTP fetch 行，插入本 bundle 的插件行 | 声明 |

运行时只依赖 Node 内置模块和一个锁定版本的 `undici`，不导入 DSH 的内部实现。Host 接入点只有 `ctx.web.registerFetchProvider()`。

## 一次 `web_fetch` 的路径

```mermaid
sequenceDiagram
  participant Tool as DSH web_fetch
  participant Provider as system-proxy provider
  participant Registry as Windows WinINET 注册表
  participant Router as proxy-route
  participant Net as undici dispatcher
  participant Dest as 代理或目标站点

  Tool->>Provider: fetch({url}, signal)
  Provider->>Provider: 校验 URL
  Provider->>Registry: reg.exe query（每次调用）
  Registry-->>Provider: ProxyEnable / ProxyServer / ProxyOverride / 自动配置标记
  Provider->>Router: routeForSettings(settings, url)
  Router-->>Provider: proxied(proxyUrl) 或 direct
  Provider->>Net: 仅本次调用创建 Agent / ProxyAgent
  Net->>Dest: 直连、HTTP 转发或 HTTPS CONNECT
  Dest-->>Net: 响应（非 2xx 也是结果）
  Provider-->>Tool: WebFetchResult
  Note over Provider,Net: finally 中关闭 deadline 与 dispatcher
```

重定向链复用同一次决策和同一个 dispatcher：同源重定向不会改变协议、主机或端口，所以不会改变代理选择；设置也只在这次 `web_fetch` 开始时读取一次。下一次调用会重新读取。

## 路由优先级

`routeForSettings()` 的顺序就是实际语义：

1. **拒绝自动配置。** 如果 `AutoConfigURL` 非空或 `AutoDetect` 非零，返回 `WEB_PROXY_UNSUPPORTED`。PAC 需要执行脚本来决定每个 URL，本插件不执行 PAC，不能假装它不存在。
2. **代理开关关闭则直连。** `ProxyEnable` 缺失或为 `0` 时返回 `direct/disabled`，与环境变量无关。
3. **回环地址直连。** `localhost`、`*.localhost`、整个 `127.0.0.0/8`、`::1`、`::`、`0.0.0.0` 及 IPv4-mapped 回环不经过代理，即使 `ProxyOverride` 没写它们。这样本地工具和服务不会被送往远程代理。
4. **绕过规则命中则直连。** `ProxyOverride` 以分号分隔，逐项匹配目标主机和有效端口。
5. **解析 `ProxyServer`。**
   - 没有协议前缀的 `host:port` 同时作为 HTTP 与 HTTPS 目标的代理入口；默认使用 `http://`。
   - 若出现 `http=`、`https=` 这类协议映射，就按目标 URL 的协议取对应入口，不把一个协议的值借给另一个协议。
   - 目标协议没有入口则直连；但只要该目标可用的配置是 SOCKS/FTP 等不支持的入口，就必须报错。
   - 非法 URL、路径、缺少主机或非 HTTP(S) 入口都返回错误，不退化为直连。
6. **创建显式传输。** `proxied` 使用 `new ProxyAgent({uri, allowH2:false})`；`direct` 使用 `new Agent({allowH2:false})`。二者都作为本次 `undici.fetch` 的 `dispatcher`。

这里的“HTTP 代理入口”指入口的传输协议，不是目标协议。例如 `https=127.0.0.1:7897` 表示 HTTPS 请求走一个 HTTP 代理并用 CONNECT 建隧道；写成 `https=https://proxy.example:8443` 才会用 TLS 连接代理本身。

### `ProxyOverride` 匹配

- 大小写不敏感，比较前去除目标主机末尾的点。
- `*` 匹配任意目标；其他条目中只有 `*` 是通配符，`.`、`+`、`$` 等字符按字面处理，不直接进入未转义正则。
- `*.example.com` 只匹配其子域，不匹配裸 `example.com`；没有通配符的 `example.com` 也不隐式包含子域。
- `<local>` 只匹配不含 `.` 且不是 IPv6 字面量的简单主机名；`printer.local` 不命中。
- `host:port` 只有在目标有效端口（HTTPS 默认 443，HTTP 默认 80）一致时才命中；`[::1]:port` 不会被误拆。

## 代理读取

`readWindowsProxySettings()` 查询：

```text
HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings
```

它使用 `%SystemRoot%\System32\reg.exe`（不可用时退回 PATH 中的 `reg.exe`），参数固定为 `query <key>`，无请求内容参与，`windowsHide` 启用，超时 3 秒，最大输出 64 KiB。读取结果不缓存。

`reg.exe` 的输出被解析成 `ProxyEnable`、`ProxyServer`、`ProxyOverride`、`AutoConfigURL` 和 `AutoDetect`。`ProxyEnable` 必须是 `0` 或 `1`；输出不可读或查询失败映射为 `WEB_PROXY_SETTINGS_UNAVAILABLE`，值非法映射为 `WEB_PROXY_SETTINGS_INVALID`。错误只保留首行并限长，不回显环境或请求中的秘密。

**已知边界：** Windows 的连接配置还可能在 `DefaultConnectionSettings` 等二进制值里保存自动检测/PAC 状态。本插件不解析这些二进制值，也不调用 WinINET/WinHTTP 去解析 PAC；它只支持手动静态代理，并对显式可见的自动配置标记报错。这是范围限制，不应在文档或 UI 中宣称支持“所有 Windows 代理”。

## 抓取语义

`src/provider.js` 实现的是 `WebFetchProvider`，不是新的工具。它保留了内置 HTTP fetch backend 对外的抓取规则：

- 只接受 HTTP/HTTPS；最长 2048 字符；拒绝 URL 内嵌凭据；不发 Cookie 或其他环境凭据。
- 使用产品 User-Agent 和明确的 `Accept`；请求匿名。
- 手动跟随 301/302/303/307/308；只允许同源重定向；超过 `maxRedirects` 或 Location 非法则报错。
- 非 2xx 是正常结果，不是异常；`Content-Type` 只允许 HTML/XHTML、`text/*`、JSON、XML 及 `+json`/`+xml`。
- `maxResponseBytes` 控制字节上限：声明长度已超限立即拒绝；流式超限则截断并置 `truncated: true`。`maxBodyChars` 再限制解码后的字符数。
- 声明字符集由 `Content-Type` 决定，默认 UTF-8；对包含 UTF-8 标签的畸形多字符声明使用严格 UTF-8 恢复。
- `timeoutMs` 只控制系统代理读取之后的抓取阶段；读取注册表的子进程另有 3 秒保护。模型工具预算由 DSH 外层 `exec.signal` 控制。三种情况分别映射到 `WEB_FETCH_TIMEOUT`、读取设置错误和 `WEB_ABORTED`。

与内置实现不同之处在于传输由 provider 自持，所以本插件不能直接复用其内部 private 方法。它独立实现了公开契约对应的抓取流程，并用测试固定行为；升级 DSH 后应重新核对 `WebFetchProvider`/`WebFetchResult` 契约和内置 provider 的默认值。

## 资源生命周期与并发

- dispatcher 是 `fetch()` 调用的局部变量，不写入模块级变量，也不触碰 `process.env` 或 undici 全局 dispatcher。
- `deadline` 合并外层 `AbortSignal` 和内部超时，在 `finally` 中移除监听并清除定时器。
- 响应正文读完或被取消后才关闭 dispatcher；关闭失败时调用 `destroy()` 兜底，避免残留连接。
- 多个并行 `web_fetch` 各自读取设置快照、各自拥有 dispatcher。Windows 设置可能在两次读取之间变化，所以两个并发调用可以合法地作出不同决策；它们不会互相覆盖环境。

## 为什么替换内置 provider

`web` 服务在同一能力下拒绝重复 id，并且只在调用时按配置或唯一可用 provider 选择。若不替换内置 `http` provider，就只能另取 id 并覆盖 `web` 行的 `fetchProvider`；那会与用户已有的 `searchProvider` 配置发生整体覆盖冲突。

本 bundle 因此：

1. 用 patch 禁用内置 `web-fetch-http` 行；
2. 插入 `web-fetch-system-proxy` 行；
3. 继续注册公开 id `http`，让现有配置和调用者无需知道自己拿了另一个实现。

组合层级撤销本 bundle 后，内置行会按原始 DSH 配置恢复。若用户曾给内置 `web-fetch-http` 行写过配置覆盖，这些字段不会自动迁移到新行，需要改写到 `web-fetch-system-proxy` 行。

## 被否决的方案

| 方案 | 否决原因 |
|---|---|
| 安装一个按系统代理动态路由的全局 dispatcher | 会改变整个进程的所有出站请求，超出“web_fetch”范围，并覆盖 DSH 的环境代理策略 |
| 每次抓取临时调用 `setGlobalDispatcher`，结束后恢复 | 异步抓取期间其他请求也会被导向错误出口，并发下无法安全归属 |
| 临时改 `HTTP_PROXY`/`HTTPS_PROXY` 后调用内置 provider | 进程环境全局共享，并依赖 undici 的全局绑定；同样存在并发串线 |
| 仅在启动时读一次系统代理 | 用户在 DSH 运行期间切换代理不会生效；重启是额外要求 |
| 继承或覆盖内置类的 private `requestOnce` | 依赖未公开实现细节，DSH 小版本升级就可能静默失效 |
| 新 id + 覆盖 `web.fetchProvider` | 配置覆盖是整体替换，容易抹掉用户的 `searchProvider` 或环境层配置 |
| 任何异常都回退直连 | 会让用户以为自己在走代理，实际却暴露真实出口；违背自动跟随系统设置的预期 |

## 已知限制

- 只对 Windows 当前用户的 WinINET 手动静态代理生效；服务账户、其他用户或 WinHTTP 的独立配置不使用这套设置。
- 不执行 PAC、不实现 SOCKS，也不处理需要额外握手的代理认证。代理 URL 中若带 userinfo，只把它作为代理 URI 的一部分传给 undici，不保证所有认证方式可用；错误文本会脱敏。
- 抓取结果仍以文本为主，不提取 PDF 或执行页面 JavaScript；这与内置 HTTP provider 的范围一致。
- 代理读取每次都启动一个短命 `reg.exe`，以换取即时生效。对高频抓取有少量进程开销。
- DSH `0.4.x` 仍处于 alpha；`engines.dsh` 只承诺已核对过的 `^0.4.0-alpha.1`，不代表对所有未来版本的行为保证。
