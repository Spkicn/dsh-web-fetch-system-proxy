# AGENTS.md

本文件约束在此仓库内工作的自动化编码代理。它只覆盖本仓库，不替代用户或运行环境提供的其他指令。

## 项目目标

`dsh-web-fetch-system-proxy` 是 DSH 的 Host-only bundle，让 `web_fetch` 每次执行时按 Windows 当前用户的静态系统代理选择传输：启用时走代理，未启用时显式直连。

基线环境：DSH `0.4.0-alpha.1`、Windows、Node `>=22.19.0`、npm、ESM。源码是可直接运行的 JavaScript（带 JSDoc），**不要引入不必要的构建步骤**。

## 常用命令

```powershell
npm install                 # 只安装 undici；lockfile 必须一起提交
npm test                    # Node 内置测试运行器，约 1 秒
npm run check               # 清单、元数据、图标、导出与运行时依赖检查
npm pack --dry-run          # 核对发布包实际包含哪些文件
```

预计超过约 30 秒的命令以后台方式运行，不要前台空等。文件与文本检索优先用 `read` / `glob` / `grep`，不要为检索新开 shell。

## 架构硬约束

1. **请求级隔离是核心不变量。** 不得通过修改 `process.env`、`setGlobalDispatcher`、或暂时替换全局 dispatcher 来实现路由。每个 `web_fetch` 必须持有自己的 `Agent` 或 `ProxyAgent`，并在抓取及其同源重定向结束后关闭。
2. **直连也必须显式。** 直连统一传 `new Agent(...)`。不要退回普通 `fetch()`，否则会意外继承启动时的环境代理或全局 dispatcher。只有 `web_fetch` 受本插件影响；`web_search`、模型请求和其他工具不在范围内。
3. **每次调用重新读系统设置。** 不要加进程级缓存、后台监听或持久化代理配置。Windows 设置变化应在下一次 `web_fetch` 生效。
4. **失败要封闭。** 代理开启但不可达、端点非法、SCHEME 不受支持、PAC/自动检测显式出现时，返回带说明的 `WebError` 风格错误；绝不悄悄回退直连。回环地址永远直连。
5. **运行时自包含。** `src/` 不导入 `@deepseek-ai/*` 内部模块；DSH 只通过 Cordis 的 `ctx.web.registerFetchProvider()` 接入。运行期第三方依赖仅有锁定版本的 `undici`。`engines.dsh` 必须使用实际验证过的 DSH 版本范围。
6. **替换是显式的。** `cordis.patch.yml` 禁用内置 `web-fetch-http` 并插入本 provider，保持公开 provider id 为 `http`。不要覆盖整个 `web` 服务行：那会丢掉用户或组合层的 `searchProvider` 等配置。
7. **注册与清理交给 Cordis。** 新增资源必须由插件上下文拥有；不要在仓库外手改 `$DSH_HOME`、profile 的 `package.json` 或 `cordis.patch.yml`。本机安装和启用只通过 `plugin_manager` 或用户明确指示完成。

## 路由规则

修改 `src/proxy-route.js` 前先读 [docs/architecture.md](docs/architecture.md)。当前优先级是：拒绝 PAC/自动检测 → `ProxyEnable != 1` 直连 → 回环直连 → `ProxyOverride` 命中则直连 → 解析 `ProxyServer` → 取默认入口或目标协议入口。按协议配置里目标协议没有入口时直连；只有 SOCKS 可用时必须报不支持。

Windows 代理设置只读。`ProxyServer` 既可写裸 `host:port`，也可写 `http=…;https=…`；`ProxyOverride` 用 `;` 分隔，支持 `*`、`<local>`、`host:port`，匹配大小写不敏感。带通配符的主机模式只按字面通配，不要用未转义的用户文本构造正则。

## 测试要求

- 行为变化必须有测试，先跑 `npm test` 和 `npm run check`。
- **测试绝不能修改真实 Windows 代理设置、注册表或用户网络状态。** 注册表解析用固定字符串；路由和读取错误用注入的 `readSettings` / `execFile` 替身。允许对当前注册表做只读冒烟测试。
- 代理路径用 `test/helpers/http-fixtures.js` 的本地假代理验证真实请求：HTTP 绝对 URL、HTTPS `CONNECT`、代理拒绝连接、直连绕过全局 dispatcher。
- 新增路径选择、不支持配置或安全分支时，同时保留“非静默回退”断言。
- 测试新增后台服务、socket、定时器或 dispatcher 时，必须在 `finally` 或 `t.after` 中释放，保证 runner 可退出。
- 不打印真实代理凭据。错误文本要保留有界说明，但不要把带 `user:pass@` 的代理 URL 原样暴露。

## 文档与元数据

- 用户可见行为变化同步更新 [README.md](README.md)、[docs/architecture.md](docs/architecture.md) 和 `locale/en.json` / `locale/zh.json`。
- 架构不变量、优先级或 DSH 集成方式变了，更新架构文档；命令、测试夹具或安装流程变了，更新开发文档。
- 保持标题与描述为纯文本，图标为自包含 SVG（`36×36` viewBox、无脚本、无外链、≤256 KiB）。
- `package.json` 的 `files`、`exports`、`dsh.bundle.patch`、`engines.dsh` 与 `undici` 版本属于交付契约，改前先核对真实运行版本和 `npm pack --dry-run`。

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
