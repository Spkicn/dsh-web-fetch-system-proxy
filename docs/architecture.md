# 架构与设计

## 要解决的问题

DSH `0.4.0-alpha.1` 的 `web_fetch` 由 `ctx.web` 的 fetch provider 执行。内置 `dsh-web-fetch-http` 调用 undici 时没有传 `dispatcher`，因此使用进程启动时由 `dsh-http-proxy` 安装的全局 dispatcher。后者只读取启动 environment，不读取 Windows 的系统代理，更不会在系统设置变化后自动切换。

直接改全局 dispatcher 或环境变量也能让请求变道，但会同时影响所有出站请求，并且有并发交错的问题。本插件对 `web_fetch` 只改变每次抓取的出口，并保留其原有安全边界。

模型请求有另一种需求：用户要能独立选择直连、跟随当前 Windows 系统代理，或固定到一个代理端口。`dsh-llm-pi-ai` 在 `0.4.0-alpha.1` 没有公开注入下层 pi-ai `fetch` 的插件钩子；它只提供 `llm/stream` 环绕事件。因此模型策略必须在不改变普通请求的前提下，把一次推理调用与其 SDK 的 `fetch` 关联起来。这个约束直接决定了下文的异步上下文方案。

## 组件

| 模块 | 职责 | 是否 I/O |
|---|---|---|
| `src/index.js` | DSH Host 插件入口；导出 `Config`、注册 `http` fetch provider、安装模型路由监听 | 否 |
| `src/windows-registry.js` | 用固定参数运行系统 `reg.exe`，解析 WinINET 设置并生成快照 | 是：只读子进程 |
| `src/proxy-route.js` | 把代理快照和 URL 变成 `proxied`、`direct` 或 `unsupported`；纯函数 | 否 |
| `src/provider.js` | 实现 `WebFetchProvider`，创建并销毁本次调用的 dispatcher；处理重定向、上限、解码与错误 | 是：网络 |
| `src/model-api-proxy.js` | 解析 `modelApiProxy`，把 `llm/stream` 与 SDK 的 `fetch` 用异步上下文关联，管理每个模型流的 dispatcher | 是：网络 |
| `src/transport-failure.js` | 把底层网络错误映射为稳定的 `WEB_FETCH_*` 说明 | 否 |
| `src/errors.js` | 对外错误形状与内部设置错误类别 | 否 |
| `client.js` | 浏览器侧原生配置页：注册 `plugins.row.config`、三态表单、校验、保存与反馈 | 否 |
| `cordis.patch.yml` | 禁用内置 HTTP fetch 行，插入本 bundle 的插件行 | 声明 |

运行时第三方依赖只有锁定版本的 `undici` 和公共配置 schema 库 `@deepseek-ai/schemastery`，不导入 DSH 的内部实现模块。Host 接入点是 `ctx.web.registerFetchProvider()`、`llm/stream` 事件和 Cordis 的生命周期管理。

浏览器侧通过 `dsh.client` 清单声明 `./client`，由 DSH 的模块加载器取得 React（不重复打包 React，也不导入私有的 `@deepseek-ai/dsh-client-ui-primitives`）。仓库里的 `react`、`react-dom`、`react-test-renderer` 仅是开发测试依赖，不随插件运行期安装，也不进入 npm 发布包。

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

## 模型 API 路由

### 配置是单字段三态

`modelApiProxy` 经过 `Config` schema 和 `resolveModelApiProxy()` 校验后得到以下之一：

| 配置 | 解析结果 | 选路 |
|---|---|---|
| 缺省、`direct`、`off`、`none` | `{ mode: 'direct' }` | 显式直连，不读注册表 |
| `system` | `{ mode: 'system' }` | 复用 `routeForSettings()` 的 Windows 静态代理规则 |
| 端口数字或数字字符串 | `{ mode: 'fixed', proxyUrl: 'http://127.0.0.1:<port>/' }` | 固定本机 HTTP 代理，不读注册表 |
| 显式 `http(s)://...` URL | `{ mode: 'fixed', proxyUrl }` | 固定给定代理 URL，不读注册表 |

固定模式不应用 Windows 的绕过列表，也不因为目标是回环而绕过，因为用户已明确指定该出口。端口必须是 1–65535 的整数；URL 不能带路径、查询或片段，SOCKS 等非 HTTP(S) 协议会被拒绝。插件启动时先验证配置一次；实时配置被更新后，每个新模型流也会重新解析并验证。`direct` 是默认值，避免让尚未配置的安装依赖启动环境中的代理变量。

### 为什么需要异步上下文

pi-ai 的 OpenAI-compatible、Responses、Anthropic 等协议最终把请求交给 SDK；OpenAI/Anthropic SDK 在没有显式 `fetch` 时，从运行时 `globalThis.fetch` 取当前函数。DSH adapter 没有把该选项暴露给插件。可行的接入方式只有两个方向：

- 覆盖或包装 `ctx.llm` 内部 adapter：依赖私有字段和 pi-ai 快照结构，版本变化会静默失效。
- 在公开的 `llm/stream` waterfall 中识别一次模型流，并让该流期间的 SDK `fetch` 选择 dispatcher。

本插件采用后者。`installModelApiRouting()` 注册一个同步的 `llm/stream` 监听：每次调用先读取当前实时配置并创建 `ModelFetchScope`，再返回一个转发原 chunks 的异步迭代器。转发器在每次拉取内层迭代器时进入该 scope 的 `AsyncLocalStorage.store`，因此 pi-ai 及其 SDK 的 `await` 续体和 `fetch` 调用都看得到当前模型流的策略。这不是靠“在调用期间临时改一下全局变量”实现，两个并行模型流可以拥有不同的 store。

pi-ai 还可以选择 WebSocket 或原生 Bedrock agents；这些路径不使用这里承载策略的 `fetch`。模型目录发现、登录和凭据刷新也不经过 `llm/stream`。所以文档把配置范围限定为模型推理期间经全局 `fetch` 的 HTTP(S) 请求。

### 可逆的全局 fetch 适配器

`llm/stream` 本身无法把 dispatcher 作为参数传给 SDK，因此插件启用时在 `globalThis.fetch` 安装一个适配器：

1. 适配器先从由 `Symbol.for(...)` 标识的共享 bridge 读取当前异步上下文。
2. 没有模型流 store 时，用原始参数调用安装前保存的 `fetch` 函数，结果和调用路径不变。
3. 有模型流 store 时，调用该 `ModelFetchScope.fetch()`：解析 URL，HTTP(S) 使用 `undici.fetch` 和本次模型流专属的显式 dispatcher；`data:`、非法 URL 等非 HTTP(S) 输入回退到安装前的 `fetch`。

bridge 用引用计数支持多个插件实例或重载重叠；用 active scope 计数保证仍在进行中的模型流不会在卸载时失去路由。只有引用计数和活动 scope 都归零，且全局 `fetch` 仍指向自己的适配器时，才恢复原始函数。若别的插件后来替换了全局 `fetch`，本插件不会覆盖它，自己的适配器也不在新的调用链里。需要注意：这是对公开全局 `fetch` 的临时适配，不等同于 `setGlobalDispatcher`；模型流之外的调用必须保持透明，这是测试约束的一部分。

### 每个模型流的资源

- `ModelFetchScope` 在首次需要时创建 `Agent` 或 `ProxyAgent`，按 `direct` / 具体代理 URL 放入该 scope 的 Map；同一流内的多个 API 请求复用连接，不跨流共享。
- `direct` 始终显式创建 `Agent({allowH2:false})`；`fixed` 始终创建 `ProxyAgent({uri,allowH2:false})`。二者都不依赖 `HTTP_PROXY`/`HTTPS_PROXY`、`ALL_PROXY` 或全局 dispatcher 的隐式选择。
- `system` 在首次请求时读取一次注册表快照，流内后续请求沿用；下次模型流重新读取。PAC/自动检测/非法设置转为 `WEB_PROXY_*` 错误，不可达代理让本次 SDK 请求失败，两种失败都不退回直连。
- 内层迭代器耗尽、抛错或调用方提前 `return()` 时，转发器的 `finally` 会先结束内层迭代器，再关闭该 scope 的全部 dispatcher，并释放 bridge 的活动计数。外层 `llm/stream` 的取消、超时和重试语义仍属于 DSH。

### 配置与兼容性边界

- `Config` 使用 schemastery 声明所有字段及默认值；宿主可据此校验插件行与呈现配置。`modelApiProxy` 接受字符串或数字，是 `Config` 中唯一的 `.volatile()` 字段；其余限额字段仍是普通配置。
- DSH 的 Loader 对仅改变 volatile 字段的更新会校验候选值，然后原地写入稳定引用并发出 `loader/volatile-update`，不会重新执行插件的 `apply`。因此 `apply` 只保留这个引用，并在每个新模型流开始时调用 `.get()`、解析一次；该流随后一直使用捕获的已解析路由，已经开始的流不会被新保存的值改道。普通字段变化或代码更新仍走插件行重载。
- `installModelApiRouting()` / `createModelApiRouting()` 既接受已解析路由（单元测试和静态调用），也接受“每个流读取一次”的配置 getter。getter 抛错时返回一个在首次拉取即显式失败的异步流（`WEB_PROXY_SETTINGS_INVALID`），既不会让宿主因同步异常退出，也不会静默直连。
- 依赖版本锁定到 DSH 本轮使用的公共库；升级 DSH 后需重新核对 `llm/stream` 的参数签名、pi-ai/OpenAI/Anthropic 对全局 fetch 的解析方式以及 `Config` 行为。

## 可视化配置页

### 槽位与键

`client.js` 是自包含的浏览器产物，按 DSH 的 lazy factory 格式通过 `window.__ModuleLoader__.load()` 注册，id 为包名 `dsh-web-fetch-system-proxy`。`package.json` 的 `dsh.client` 声明 `platform: "web"`、`immediately: true`，并依赖已加载的 Plugin Manager 与 Settings 客户端包；`exports["./client"]` 指向这个文件。

Factory 返回的 Cordis 插件注入 `slots` 与 `locale`：

- 用 `ctx.effect(() => ctx.locale.register(NS, DICTS))` 注册中文和英文页面文案，由 `ctx.locale` 负责回退和清理；
- 用 `ctx.slots.inject('plugins.row.config', ...)` 注册 key 为 `dsh-web-fetch-system-proxy#web-fetch-system-proxy` 的页面，`locale` 绑定本文案命名空间。

这个 key 必须与包名和 bundle patch 中的 row id 完全一致。Plugin Manager 正是按此 key 决定该行是否出现配置入口，并把 `view: "summary" | "page"` 与配置表单传给页面。注册成功后 `cordis_inspect` 的 `plugins.row.config` 占用者中会出现这个精确 key；仅导出 Host `Config` 不会自动生成这一项。

**只有 slot key 还不够：** DSH `settings.describe()` 只投影带 `.volatile()` 的配置字段。若本插件的 `Config` 没有 volatile 字段，配置命名空间不会出现在该镜像里，Plugin Manager 的 `formFor()` 会传 `form: undefined`；只注册了 slot 的页面仍会显示，但拿不到 `form.state`，于是停在加载提示。`modelApiProxy` 的 `.volatile()` 声明、Host 对稳定引用的实时读取以及 Client slot 必须一起保留；`test/plugin.test.js` 和真实 DSH 页面验证分别固定这两个契约。

### 数据流与保存

页面不直接读写 YAML 或调用自定义后端，而是消费 Plugin Manager 传入的 `form`：

1. `form.state.status/value/writable/revision` 是 Host 已接受的配置快照，`value.modelApiProxy` 决定初始模式、“当前已保存”标记与只读状态。
2. 三个原生 radio 对应 `direct`、`system`、`fixed`。选择模式或填写固定端口/URL 只修改组件本地草稿，并计算“是否有未保存更改”；不会立即写入配置。
3. 固定模式要求非空；端口必须是 1–65535 的整数；完整 URL 仅接受 HTTP(S)，不允许路径、查询、片段或端口 0。这里的客户端校验用于即时反馈；DSH `Config` 的结构校验、配置事务以及 Host 的 `resolveModelApiProxy()` 分别在保存和流启动时参与，不能靠页面绕过。
4. 保存调用 `form.mutate([{ op: 'set', path: ['modelApiProxy'], value }], form.state.revision)`。DSH 的 Settings/Config Editor 负责 revision 冲突检查、完整 Config 校验与原子写回 profile；因为只有 volatile 字段改变，Loader 原地更新运行中插件的稳定引用而不重新挂载它。页面只改这一条路径，其他字段由宿主保留。
5. Promise 返回 `true` 显示成功；`false` 显示“DSH 未接受”；传输异常显示无法连接。拒绝或失败不会丢掉当前草稿，按钮恢复后可重试。草稿有效且已改动且 `writable` 时才可保存；只读时会禁用模式、输入框与按钮并显示说明。
6. Host 快照的 `modelApiProxy` 改变后，`useEffect` 只在草稿原本干净，或新接受值正好等于当前草稿（例如本页刚保存成功）时重新同步 radio 与固定输入；例如 `off` 与 `direct` 都归一为“不走代理”。若一次被拒绝/冲突的保存后宿主恢复读到了另一个外部值，而用户仍有不同的未保存草稿，则保留草稿并重新计算 dirty，使重试不会丢失用户输入。Client 对固定值的校验与 Host 接受性还有 corpus parity 测试。

固定代理值里若带 `user:pass@`，编辑输入框需要显示该值供用户修改；“当前已保存”徽标、`summary` 文案与自动测试只展示脱敏形式，避免在摘要或日志里无意重复暴露凭据。配置本身不是秘密存储，带凭据 URL 会保存在 profile 配置中。

成功提示绑定到本次提交的规范化 accepted key；如果另一个会话或恢复读把快照换成不同值，旧的成功/拒绝通知会被清除，不会与新的“当前已保存”徽标矛盾。拒绝/传输失败通知绑定到发生时的 accepted key，后续快照前进或变化即不再显示。

### 视觉与可访问性

- `client.js` 在组件内渲染一段 `.wfsp-*` 作用域的 style 元素，卸载时随之移除；不使用全局 DOM 查询、不注入外部 stylesheet、不依赖私有 primitives。
- 颜色只引用 DSH 主题 token（`--dsw-alias-bg-layer-*`、`--dsw-alias-label-*`、`--dsw-alias-border-*`、`--dsw-alias-brand-primary`、状态色与原生按钮 token），因此随浅色/深色主题切换。状态亮色只做边框或圆点；正文（成功反馈、只读提示）使用 `label-primary`，避免把浅色主题下对比度不足的 status token 直接作为小字号文字。布局用弹性列、auto-fit 卡片网格和 560px 以下的单列样式，能随详情栏宽度收缩。
- 模式是原生 radio + label + fieldset/legend，键盘焦点可见；固定输入有显式 label、提示与错误说明，`aria-invalid`、`aria-describedby` 和 `role=alert` 同步；保存/拒绝用 `aria-live`，保存中设置 `aria-busy`。页面尊重 `prefers-reduced-motion`。
- 页面文案来自 `ctx.locale` 的 `zh`/`en` 字典；键集合由测试保证一致。

### 测试策略与验证限制

无需浏览器即可测试 Client：

- `test/client-ui.test.js` 用假的 `__ModuleLoader__` 导入浏览器产物，确认注册 id、slot、key、locale 与组件类型；
- 纯函数测试覆盖已接受值归一、固定代理校验、dirty 计算、脱敏摘要；
- 使用真实 React 做 `renderToStaticMarkup`，验证三态、英文、加载/不可用、只读与无障碍属性；
- 使用 `react-test-renderer` 驱动真实事件处理器，验证切换、非法输入阻止保存、原子 mutation 的 `path/value/revision`、成功文案、宿主拒绝后保留草稿与重试、外部恢复值不覆盖不同草稿（重试携带恢复后的 revision）、外部已接受值变化后清除旧通知、撤销与重新同步。它是开发依赖，运行时有告警但不影响发布包。
- `test/plugin.test.js` 还断言 `modelApiProxy` 是唯一带 `meta.volatile` 的字段，并用真实 Schemastery 解析得到可写稳定引用；通过 DSH Loader 使用的 `cosmokit.volatile.write` 符号更新该引用，验证不更换监听器/注册的前提下下一次模型流改走新代理，非法实时值显式拒绝。
- `test/model-api-proxy.test.js` 验证配置 getter 每个流只读一次、已经在途的流保留启动时捕获的旧出口，而之后的新流采用新值。

2026-12-30 已在已认证的本机 DSH 深色界面完成真实点击验证：配置页显示已保存值和三张模式卡片，切换、保存、错误提示与重新进入后的回读均可用。该次验证不包含浅色主题截图或每种狭窄布局的像素检查；不能把深色页面和 React 自动化当作已完成全部视觉主题验收。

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
| 安装一个按系统代理动态路由的全局 dispatcher | 会改变整个进程的所有出站请求，超出 `web_fetch` 范围，并覆盖 DSH 的环境代理策略 |
| 每次抓取临时调用 `setGlobalDispatcher`，结束后恢复 | 异步抓取期间其他请求也会被导向错误出口，并发下无法安全归属 |
| 临时改 `HTTP_PROXY`/`HTTPS_PROXY` 后调用内置 provider | 进程环境全局共享，并依赖 undici 的全局绑定；同样存在并发串线 |
| 仅在启动时读一次系统代理 | 用户在 DSH 运行期间切换代理不会生效；重启是额外要求 |
| 继承或覆盖内置类的 private `requestOnce` | 依赖未公开实现细节，DSH 小版本升级就可能静默失效 |
| 新 id + 覆盖 `web.fetchProvider` | 配置覆盖是整体替换，容易抹掉用户的 `searchProvider` 或环境层配置 |
| 任何异常都回退直连 | 会让用户以为自己在走代理，实际却暴露真实出口；违背自动跟随系统设置的预期 |
| 让模型请求一直继承启动环境代理，只提供一个普通说明开关 | 不能表达“直连忽略环境代理”和“固定端口”的需求，也不能动态跟随系统设置 |
| 包装 `ctx.llm` 内部 adapter 或访问 pi-ai 私有快照来注入 fetch | 依赖未公开结构，DSH 或 pi-ai 升级后会脆性失效；因此仅作为否定方案保留 |
| 模型请求全局设置一次 dispatcher | 无法安全支持并行模型流的不同策略，也会影响其他请求 |

## 已知限制

- 只对 Windows 当前用户的 WinINET 手动静态代理生效；服务账户、其他用户或 WinHTTP 的独立配置不使用这套设置。
- 不执行 PAC、不实现 SOCKS，也不处理需要额外握手的代理认证。代理 URL 中若带 userinfo，只把它作为代理 URI 的一部分传给 undici，不保证所有认证方式可用；错误文本会脱敏。
- 抓取结果仍以文本为主，不提取 PDF 或执行页面 JavaScript；这与内置 HTTP provider 的范围一致。
- 代理读取每次都启动一个短命 `reg.exe`，以换取即时生效。对高频抓取有少量进程开销。
- 模型代理只覆盖推理流里经过全局 `fetch` 的 HTTP(S) 调用；不使用它的 WebSocket / 原生 agents，以及模型发现、登录与凭据刷新，不在 `modelApiProxy` 范围。`fixed` 代理 URL 本身作为插件配置保存，不应在共享日志或仓库里写入凭据。
- DSH `0.4.x` 仍处于 alpha；`engines.dsh` 只承诺已核对过的 `^0.4.0-alpha.1`，不代表对所有未来版本的行为保证。
