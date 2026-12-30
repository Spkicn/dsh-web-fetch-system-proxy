# AGENTS.md

本文件约束在此仓库内工作的自动化编码代理。它只覆盖本仓库，不替代用户或运行环境提供的其他指令。

## 项目目标

`dsh-web-fetch-system-proxy` 是带 Host 与原生 Client 配置页的 DSH bundle：

- 让 `web_fetch` 每次执行时按 Windows 当前用户的静态系统代理选择传输：启用时走代理，未启用时显式直连。
- 通过 `modelApiProxy` 为模型 API 推理选择出口：默认显式直连，也可跟随当前系统代理，或固定到一个代理端口 / HTTP(S) 代理 URL。
- 在 DSH Plugins 页面提供原生 Client 配置页，让用户点选并保存 `modelApiProxy`，不需要手动编辑 YAML。

基线环境：DSH `0.4.0-alpha.1`、Windows、Node `>=22.19.0`、npm、ESM。源码是可直接运行的 JavaScript（带 JSDoc），**不要引入不必要的构建步骤**。

## 常用命令

```powershell
npm install                 # 安装运行依赖与测试 React；lockfile 必须一起提交
npm test                    # Host + Client 测试，当前 61 项，约 1 秒
npm run check               # 清单、Client 接入、元数据、图标、导出与依赖检查
npm pack --dry-run          # 核对发布包实际包含哪些文件
```

预计超过约 30 秒的命令以后台方式运行，不要前台空等。文件与文本检索优先用 `read` / `glob` / `grep`，不要为检索新开 shell。

## 架构硬约束

1. **请求级隔离是核心不变量。** 不得通过修改 `process.env`、`setGlobalDispatcher`、或暂时替换全局 dispatcher 来实现路由。每个 `web_fetch` 必须持有自己的 `Agent` 或 `ProxyAgent`，并在抓取及其同源重定向结束后关闭。
2. **直连也必须显式。** `web_fetch` 与模型的直连路径统一传 `new Agent(...)`。不要退回普通 `fetch()`，否则会意外继承启动时的环境代理或全局 dispatcher。除 `web_fetch` 和 `llm/stream` 内的模型 API 推理外，`web_search`、MCP 及其他工具不在本插件的路由范围内。
3. **每次抓取/模型流重新读系统设置。** 不要加进程级设置缓存、后台监听或持久化代理配置。`web_fetch` 每次调用读一次；`system` 模型模式每个模型流首次请求时读一次，流内复用，下一个流重新读。Windows 设置变化应作用于下一次抓取或下一次模型流。
4. **失败要封闭。** 代理开启但不可达、端点非法、协议不受支持、PAC/自动检测显式出现时，返回带说明的 `WebError` 风格错误；绝不悄悄回退直连。`web_fetch` 与 `system` 模式中的回环地址永远直连；`fixed` 模式按用户明确指定的代理转发。
5. **运行时自包含。** `src/` 不导入 `@deepseek-ai/*` 内部实现，唯一允许的 `@deepseek-ai` 导入是 `src/index.js` 中的公共配置库 `@deepseek-ai/schemastery`。DSH 接入使用 `ctx.web.registerFetchProvider()`、`llm/stream` 事件和 Cordis 生命周期。运行期第三方依赖只有锁定版本的 `undici` 与 `@deepseek-ai/schemastery`。`engines.dsh` 必须使用实际验证过的 DSH 版本范围。
6. **替换是显式的。** `cordis.patch.yml` 禁用内置 `web-fetch-http` 并插入本 provider，保持公开 provider id 为 `http`。不要覆盖整个 `web` 服务行：那会丢掉用户或组合层的 `searchProvider` 等配置。
7. **注册与清理交给 Cordis。** 新增资源必须由插件上下文拥有；不要在仓库外手改 `$DSH_HOME`、profile 的 `package.json` 或 `cordis.patch.yml`。本机安装和启用只通过 `plugin_manager` 或用户明确指示完成。
8. **模型全局 fetch 适配必须严格可逆。** 仅可在公开 `llm/stream` waterfall 内建立每流 `AsyncLocalStorage`；内层 `.next()`/`.return()` 必须在对应 store 中执行。模型流之外必须逐参数委托安装前的 `fetch`。bridge 必须引用计数并等待活动 scope 清零，卸载时仅当全局 `fetch` 仍指向自己的适配器才恢复原函数。模型流专属 dispatcher 必须在完成、异常或取消时关闭，不能把模型策略写进全局 dispatcher 或环境。
9. **可视配置走 DSH 自己的配置事务。** `client.js` 必须使用全局模块加载器的 lazy factory，id 等于包名，`factory(require)` 只从模块表取 React；不得导入 `@deepseek-ai/dsh-client-ui-primitives` 或其他私有的 Client 包，不重复打包 React。配置页必须以 `plugins.row.config` 精确 key `dsh-web-fetch-system-proxy#web-fetch-system-proxy` 注册，并保留双语 `locale` 命名空间。
10. **界面只提交明确路径。** 页面消费宿主给的 `form.state/form.mutate`，保存只发 `{op:'set',path:['modelApiProxy'],value}` 并带 snapshot revision；不得直接读写 profile/YAML、绕过 Host schema 或修改其他字段。保存前保留草稿，显示成功/拒绝/传输错误，只读时禁用全部编辑；成功保存后的新模型请求才使用新策略。
11. **`modelApiProxy` 必须保持 DSH 的实时配置契约。** 它必须是 `Config` 中唯一的 `.volatile()` 字段，其余限额字段保持普通配置。DSH Settings 只投影 volatile 字段；若没有它，Plugin Manager 不会传 `form`，Client 再正确也只会停在“正在读取当前配置…”。volatile 更新不会重新调用 `apply`，所以 `apply` 只能保留稳定引用，由每个新模型流开始时读取 `.get()`、解析并捕获一次；不得在 `apply` 时冻结路由值。无效实时值必须显式失败，不能直连。仅断言 Client slot active 不能替代真实页面验收。
12. **视觉只用主题 token。** Client 样式必须局部作用域、只引用 `--dsw-alias-*`（以及宿主原生按钮/radius 的既有变量）并带合理 fallback，不写死颜色；跟随 DSH 控件语义、键盘焦点与 `prefers-reduced-motion`。凭据 URL 在摘要/徽标只显示脱敏值。

## 路由规则

修改 `src/proxy-route.js` 前先读 [docs/architecture.md](docs/architecture.md)。当前优先级是：拒绝 PAC/自动检测 → `ProxyEnable != 1` 直连 → 回环直连 → `ProxyOverride` 命中则直连 → 解析 `ProxyServer` → 取默认入口或目标协议入口。按协议配置里目标协议没有入口时直连；只有 SOCKS 可用时必须报不支持。

Windows 代理设置只读。`ProxyServer` 既可写裸 `host:port`，也可写 `http=…;https=…`；`ProxyOverride` 用 `;` 分隔，支持 `*`、`<local>`、`host:port`，匹配大小写不敏感。带通配符的主机模式只按字面通配，不要用未转义的用户文本构造正则。

`modelApiProxy` 是单字段三态：默认/`direct`/`off`/`none` 显式直连；`system` 使用上面的 Windows 路由；整数端口或数字字符串固定为 `http://127.0.0.1:<port>/`；显式 HTTP(S) URL 固定为该入口。固定模式不读注册表、不应用绕过列表。默认必须保持 `direct`，避免未配置时依赖启动环境代理。非 HTTP(S)、WebSocket、原生 Bedrock agents、模型发现和登录不在此项范围内。

## 测试要求

- 行为变化必须有测试，先跑 `npm test` 和 `npm run check`。
- **测试绝不能修改真实 Windows 代理设置、注册表或用户网络状态。** 注册表解析用固定字符串；路由和读取错误用注入的 `readSettings` / `execFile` 替身。允许对当前注册表做只读冒烟测试。
- 代理路径用 `test/helpers/http-fixtures.js` 的本地假代理验证真实请求：HTTP 绝对 URL、HTTPS `CONNECT`、代理拒绝连接、直连绕过全局 dispatcher。
- 模型路由测试必须设置一个与真实全局 `fetch` 不同的 sentinel，证明流内显式选路、流外透明委托；覆盖 direct 忽略全局代理、system 每流一次快照、fixed 端口/URL 不读注册表、两种模式并发隔离、异常/提前取消释放 scope、dispose 后恢复原函数。不得仅用 mock 返回被路由的布尔值代替真实网络路径。还要用真实的 Schemastery volatile 引用与 Loader 写入符号覆盖“更新后下一次流生效、在途流保留旧策略、非法实时值显式失败”，防止再次把配置值冻结在 `apply`。
- Client 变更必须更新 `test/client-ui.test.js` 并保留真实 React SSR + 交互测试：表单校验、草稿 dirty、非法输入阻止保存、唯一 mutation path/value/revision、成功与拒绝反馈、撤销、宿主快照回读、双语与只读。不要靠模拟 HTML/截图冒充 DSH 页面；若没有已认证界面，要明确报告视觉验证限制。
- 新增路径选择、不支持配置或安全分支时，同时保留“非静默回退”断言。
- 测试新增后台服务、socket、定时器或 dispatcher 时，必须在 `finally` 或 `t.after` 中释放，保证 runner 可退出。
- 不打印真实代理凭据。错误文本要保留有界说明，但不要把带 `user:pass@` 的代理 URL 原样暴露。

## 文档与元数据

- 用户可见行为变化同步更新 [README.md](README.md)、[docs/architecture.md](docs/architecture.md) 和 `locale/en.json` / `locale/zh.json`。
- 架构不变量、优先级或 DSH 集成方式变了，更新架构文档；命令、测试夹具或安装流程变了，更新开发文档。
- 保持标题与描述为纯文本，图标为自包含 SVG（`36×36` viewBox、无脚本、无外链、≤256 KiB）。
- `package.json` 的 `files`、`exports`、`dsh.bundle.patch`、`engines.dsh` 与依赖版本属于交付契约，改前先核对真实运行版本和 `npm pack --dry-run`。
- Client 清单的 `dsh.client.platform/immediately/inject`、`exports["./client"]` 与根目录 `client.js` 也是交付契约。`react`、`react-dom`、`react-test-renderer` 只能是 devDependencies；不要在运行期依赖里增加它们。

## 代码风格

- 使用 2 空格、单引号、无分号；ESM；文件末尾换行。
- 新函数优先纯函数；注册表 I/O、路由决策和网络传输保持可分别测试。
- 错误使用 `WebFetchError`（对外 `name: "WebError"` 并带稳定 `code`）或 `ProxySettingsError`；保留底层 `cause`，但不要泄露秘密。
- 不新增运行时依赖、原生模块、安装脚本、遥测或后台守护进程。

## Git 与交付

- 提交前：`git diff --check`、`npm test`、`npm run check`、`git status --short`。不要把 `node_modules/`、`*.tgz`、密钥或本机 profile 状态纳入版本控制。
- `main` 是可安装分支。提交信息用简短英文祈使句并可带 Conventional Commits 前缀，例如 `feat: route web fetches by current Windows proxy`。
- 远程为 `origin`，地址 `https://github.com/Spkicn/dsh-web-fetch-system-proxy.git`。推送后核对本地 `HEAD` 与远程 `main` 指向同一提交。
- 结束工作时报告实际验证过的内容与未验证的限制；不要把“代码已写”说成“已在真实 DSH 中生效”。
