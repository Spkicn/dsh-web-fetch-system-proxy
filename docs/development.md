# 开发与验证指南

## 环境

- Windows 10/11 或兼容的测试环境
- Node.js 22.19+（`undici@8.12.4` 的最低要求；当前实际验证：Node `24.11.1`、Windows）
- npm（仓库提交 `package-lock.json`）
- DSH `0.4.0-alpha.1`（本机安装提供了 `web` 服务与 `WebFetchProvider`）

运行期第三方依赖只有 `undici@8.12.4` 与公共 schema 库 `@deepseek-ai/schemastery@3.20.2-alpha.3`。源码是 ESM JavaScript，不需要编译。

## 安装依赖与运行检查

```powershell
npm install
npm test
npm run check
npm pack --dry-run
```

- `npm test` 使用 `node:test`，测试文件为 `test/*.test.js`。当前 46 项测试约 0.6 秒。
- `npm run check` 检查包清单、exports、locale、SVG 资源、补丁以及“运行时不导入 DSH 内部模块”的约束。
- `npm pack --dry-run` 用来确认实际发布内容。`prepack` 会先再跑一遍测试和包检查。
- CI 在 `windows-latest` 上用 Node 22 与 24 跑以上检查；若远程 Actions 尚未运行，不要把本机结果表述为 CI 已通过。

预计超过约 30 秒的安装、打包或下载请放到后台运行，不要前台空等。

## 测试地图

| 文件 | 固定什么行为 |
|---|---|
| `test/proxy-route.test.js` | 开关、仅协议配置、通配/`<local>`/端口绕过、回环、PAC/SOCKS/非法设置分类 |
| `test/windows-registry.test.js` | `reg.exe` 输出解析、DWORD 校验、固定参数、只读冒烟、错误限长 |
| `test/provider.test.js` | 真实 HTTP 代理命中、禁用时代理仍直连、代理不可达时报错、HTTPS CONNECT、每次读取设置、重定向、大小/字符/类型限制、超时/取消、设置错误映射 |
| `test/model-api-proxy.test.js` | `modelApiProxy` 三态解析、真实 HTTP 代理命中、固定端口/URL、系统快照每流一次、流外透明、direct/fixed 并发隔离、失败/提前取消清理、dispose 恢复原 `fetch` |
| `test/plugin.test.js` | Cordis 注册、Config schema 默认值与数字端口、配置校验、bundle 替换关系 |

### 真实路由如何在没有真实系统代理时测试

`test/helpers/http-fixtures.js` 在本机随机端口启动两类服务：

- HTTP 目标站点：用于验证禁用系统代理时的直连确实到达目标。
- 假正向代理：记录收到的绝对 URL 或 `CONNECT host:port`，并在测试线程内直接返回可控响应。

测试 provider 时通过构造参数注入 `readSettings`，例如返回 `{ proxyEnable: true, proxyServer: "127.0.0.1:<fixture port>" }`。这样既让真实 undici `ProxyAgent` 发出真实网络请求，又完全不改 Windows 注册表。

“禁用时直连”的测试还会把临时 `ProxyAgent` 安装为 undici 全局 dispatcher。provider 若偷懒调用普通 `fetch()` 就会命中假代理并失败；显式 `direct Agent` 才会到达目标，且假代理计数必须为零。这固定了本插件最重要的隔离不变量。

对于 HTTPS，假代理只验证收到 `CONNECT secure.example.test:443` 后返回 502；测试不访问公网，也不验证真实 TLS 隧道内的证书交换。

### 模型路由测试怎样隔离全局 fetch

新测试先安装一个 `sentinel` 作为 `globalThis.fetch`，再加载路由。这样：

- 模型流中的 direct 请求必须到达本地 HTTP 源，sentinel 命中数不变；
- 模型流中的 fixed/system 请求必须到达本地假代理并携带正确的绝对 URL/方法/正文；
- 模型流之外调用 `globalThis.fetch` 必须命中 sentinel，并且拿到它原始参数；
- direct 与 fixed 两个模型流同时进行、交错 `await` 时仍分别到各自出口；
- 模型流抛错或消费者提前 `return()` 后，释放所有控制器必须把 `globalThis.fetch` 精确恢复为 sentinel，引用计数/活动 scope 有残留就会在此失败。

这些是真实 `undici.fetch`、真实 `Agent`/`ProxyAgent` 和本地 socket 的集成，不是只比较 mock 布尔值。真实 DSH 的人工验证不能改注册表；可临时把已安装本地链接中的 `cordis.patch.yml` 的 `modelApiProxy` 改为一个本机临时转发代理端口，使用 DSH 插件管理重新应用，观察代理确实收到模型网关的 `CONNECT`，随后恢复 `direct` 并重启/重载。不要把这种临时端口写入提交。

### 安全测试规则

- **不要**为了测试而用脚本、`reg add`、PowerShell 或界面自动化修改真实的 `ProxyEnable`、`ProxyServer`、`ProxyOverride`。
- 允许只读当前注册表并断言字段类型，`test/windows-registry.test.js` 包含这类可选冒烟测试。
- 任何新增服务器、连接、dispatcher、监听器都要在 `finally` 或 `t.after` 释放。
- 测试错误信息时不得输出或断言真实代理凭据；仓库只包含合成值。

## 本地静态检查

```powershell
git diff --check
node --check src/provider.js
node --check src/proxy-route.js
npm test
npm run check
```

若修改了文档结构或元数据，重新运行 `npm pack --dry-run`，核对 README、LICENSE、docs、locale、icon、patch 与 src 均在包内，而 `test/`、`AGENTS.md`、CI 配置按 `files` 策略不必进入 npm 包。Git 仓库当然保留它们。

## 在本机 DSH 中验证

本仓库的自动化测试只证明模块行为和真实 undici 路由。要证明 DSH 已加载它，需要单独看组合状态：

1. 确认运行版本与清单中的 `engines.dsh` 相容。本插件开发时的运行版本是 `0.4.0-alpha.1`。
2. 仅通过 DSH 的插件管理能力（工具环境为 `plugin_manager` 的 `install_bundle`，界面环境为 **Plugins → Add plugin**）安装仓库绝对路径。不要手改 profile 的清单或补丁。
3. 检查返回的 `application` / `warnings` / bundle 状态。`applied` 才表示这次组合已经生效；只看到文件存在或日志打印不算。
4. 通过运行时检查确认 `web-fetch-system-proxy` 行被加载、`Config` 状态为 `schema`、fetch provider 列表出现 `HTTP (Windows system proxy)`，并确认内置 `web-fetch-http` 行没有同时注册相同 id。
5. 在具备 `web_fetch` 的 Agent 里调用真实工具。若当前 Windows 手动代理启用，它应走该代理；关闭后下一次调用应直连。不要通过改注册表来做这个人工验证，应由用户在 Windows 设置中决定是否切换。
6. 核对模型策略：默认 `direct` 下当前模型会话应可继续；固定端口验证时，临时启动一个只观察 `CONNECT host:443` 并透传 TLS 的本机代理，不要终止 TLS 或记录提示词/密钥。把 `cordis.patch.yml` 临时设为该端口，通过 `plugin_manager set_plugin` 对精确条目 `include:web-fetch-system-proxy` 重新应用；下一次真实模型推理应在代理端产生 `CONNECT`，然后恢复文件中的 `direct` 并再次应用。配置 schema 识别、真实命中、恢复默认三者都要检查。
7. 记录验证限制：例如自动化测试未证明 PAC、NTLM、SOCKS 或真实 HTTPS 隧道内容；模型路由仅覆盖 `llm/stream` 内走全局 `fetch` 的 HTTP(S) 调用，不覆盖 WebSocket、原生 agents、模型发现或登录；DSH alpha 的后续版本也未承诺兼容。

如果要把当前代码更新到已安装的本地目录实例：先确认插件管理器是否引用该目录或已复制文件。若是本地目录链接，改完后按 DSH 文档建议重新应用/启用该行以触发重载；若管理器复制了文件，重新安装或发布新版本后再验证。不要假定修改磁盘文件等于运行中的插件已经更新。

## 发布清单

1. 确认 `package.json` 的版本、`engines.dsh`、`dependencies.undici` 与实际验证一致。
2. 运行 `npm test`、`npm run check`、`git diff --check`，查看 `git status --short`。
3. 若调整用户行为，更新 README、架构文档与两份 locale；版本变化更新本文件和 CHANGELOG（如有）。
4. 提交到 `main` 并推送；确认 CI 结果以及远程 `main` 与本地 `HEAD` 相同。
5. 只有用户明确要求时才发布到 npm 或插件市场；仅创建远程仓库不等于已经发布包。

## 排错

- **provider 出现 `WEB_DUPLICATE_PROVIDER`**：说明内置 `web-fetch-http` 与本次插入的 `http` provider 同时处于活动状态。检查 patch 是否确实禁用了内置行，并查看组合诊断；不要通过重命名 id 掩盖冲突。
- **`WEB_PROXY_SETTINGS_UNAVAILABLE`**：`reg.exe` 查询失败或被超时；确认系统根目录、当前用户注册表可访问。错误只包含首行摘要。
- **`WEB_PROXY_UNSUPPORTED`**：Windows 配置为 PAC、自动检测或 SOCKS，或入口协议不是 HTTP(S)。改用静态 HTTP 代理；插件故意不回退直连。
- **`WEB_FETCH_CONNECTION_REFUSED` 且地址是本机代理端口**：代理已启用但客户端没监听。启动代理或关闭 Windows 系统代理，重试下一次 `web_fetch`。
- **`web_fetch` 环境变量不再生效**：这是替换后的设计。模型的 `modelApiProxy: direct` 同样故意忽略环境代理；要按系统设置则改 `system`，要固定出口则给端口/URL。若需要恢复 DSH 原始行为，在插件管理中禁用或移除本 bundle，然后重新验证 provider 选择与模型连接。
- **模型请求报 `WEB_PROXY_UNSUPPORTED` / `WEB_PROXY_SETTINGS_*`（包装为模型 API 错误）**：仅 `system` 模式会读 Windows 设置；修复 Windows 手动静态代理，或改用 `direct` / 固定端口。插件不会把不支持的配置当作直连。
- **某些模型协议不受 `modelApiProxy` 控制**：若该协议不使用全局 `fetch`（例如 Bedrock 原生 agents 或 WebSocket），请在其自己的传输配置处处理；不要把这项设置描述成覆盖所有模型网络 I/O。
