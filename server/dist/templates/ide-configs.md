# 各 IDE 配置片段模板（bus init 会生成带真实 token 的同构片段）

## Claude Code（首选 CLI）
```sh
claude mcp add --scope user --transport http agent-bus http://127.0.0.1:17341/mcp \
  --header "Authorization: Bearer <token>"
```
注意：同名 server 多作用域时整条覆盖、字段不合并（local > project > user）；`~/.claude.json` 手改有丢更新竞态，优先 CLI。

## Cursor（.cursor/mcp.json）
```json
{ "mcpServers": { "agent-bus": { "url": "http://127.0.0.1:17341/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
```

## Codex（~/.codex/config.toml 尾部追加）
```toml
[mcp_servers.agent-bus]
url = "http://127.0.0.1:17341/mcp"
http_headers = { "Authorization" = "Bearer <token>" }
# startup_timeout_sec = 30  # shim 冷启建议显式调大（默认 10s）
```

## MiniMax Code（~/.minimax/mcp.json；http/streamable-http/sse 均 url+headers）
```json
{ "mcpServers": { "agent-bus": { "type": "http", "url": "http://127.0.0.1:17341/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
```

## 多实例（§4）
同一配置文件写两个不同 server name + 不同 Authorization header；各实例显式选连哪个。不以环境变量区分。

## M2：stdio 自启 shim（token 不进 IDE 配置——验收 6 M2 条款）
shim 以 `--agent <name>` 从 `~/.agent-bus/principals.json` 解析 token；IDE 配置里只有命令行，无任何密钥。
`<SERVER>`＝本仓库 `server/` 目录绝对路径（正斜杠）。Codex 需 `startup_timeout_sec = 30`（默认 10s 过紧，§5.2）。
**直启 node**（批 S 2026-11-24 御批）：shim.mjs 纯 JS 零 TS import，`node src/shim.mjs` 直启即可——旧写法经 tsx 外层纯浪费（每会话多一个 ~54MB 外层进程＋约 0.4s 冷启动；实测直启单进程 RSS 76.6MB vs tsx 双进程约 107MB）。已部署的旧命令行不受影响（tsx 仍可跑），新部署/重挂用直启写法。

### Claude Code
```sh
claude mcp add --scope user --transport stdio agent-bus -- node "<SERVER>/src/shim.mjs" --agent cc-main
```

### Cursor（.cursor/mcp.json）
```json
{ "mcpServers": { "agent-bus": { "command": "node", "args": ["<SERVER>/src/shim.mjs", "--agent", "cursor-main"] } } }
```

### Codex（~/.codex/config.toml 尾部追加）
```toml
[mcp_servers.agent-bus]
command = "node"
args = ["<SERVER>/src/shim.mjs", "--agent", "bus-codex"]
startup_timeout_sec = 30
```
> `startup_timeout_sec = 30` 必带：Codex 默认 10s 过紧，shim 冷启拉总线会超时（2026-11-25 实录）。身份用 roster 名 `bus-codex`（`bus-<tool>` 每工具独立身份惯例）；Windows 路径建议 TOML 单引号字面量（`args = ['D:\...\cli.mjs', ...]`）免转义。

### 行为（D3／验收 11）
stdio 握手立即完成（不等待总线）；总线未运行时首次工具调用返回可读错误（「总线启动中/未运行，请重试或运行 bus up」）并同时后台拉起 `bus up`，之后无需人工干预自动恢复；两个 IDE 同时冷启由 `bus.lock` 互斥保证单实例。HTTP 直连始终保留（shim 不是唯一通道）。
