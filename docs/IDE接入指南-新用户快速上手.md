# IDE 接入指南 · 新用户快速上手（各 IDE 的 MCP 配置）

> **面向谁**：拿到本仓库、想让自己的 IDE/agent 接入 agent-bus 总线的新用户。按你用的 IDE 找小节，三步跑通，全程约五分钟。
> **分工**：本卷只管「接入」（铸身份＋MCP 配置＋验证）；日常怎么委派/认领/点卯见《[总线使用指南-框架与流程图-v1](总线使用指南-框架与流程图-v1.md)》；本项目自用部署的实例记录与历史坑见《IDE接入实录-九IDE形状与流程（内部引用，不随开源快照）》（维护者向，含本机实例数据，新用户不必读）。
> 所有 `<SERVER>` 占位＝本仓库 `server/` 目录的**绝对路径**（Windows 建议正斜杠）。
>
> **命令形态**：本文 `bus <子命令>` 是简写，展开为 `cd <仓库>/server && npx tsx bin/bus.ts <子命令>`；也可用 `npm run <子命令> -- ...`。`up/init/doctor/restart/down/log/revoke/check-staged/forget/watch-enroll` 均已提供 npm script。

## §0 五分钟总览

**前置**：Node ≥ 22.5（`server/package.json` engines）；本仓库克隆到本地；一个支持 MCP（stdio 或 HTTP）的 IDE/agent。

| 步 | 动作 | 说明 |
|---|---|---|
| ① | 把 agent-bus 条目写进你 IDE 的 MCP 配置 | 按 §2 对号入座抄 **stdio shim 片段**（推荐通道）——**无需预铸身份**：shim 首次工具调用自动拉起总线＋向 `/bootstrap` 自铸身份（幂等复用；2026-12-01 零 init 起） |
| ② | 新开会话，让它调一次 `bus_status`（显式传 `workspace_root`，见 §5） | 通了即接入完成 |
| ③（仅 HTTP 直连） | 铸身份拿 token：`cd server && npm run init -- --ide <ide名> --name bus-<ide名>` | 你的 IDE 不支持 stdio 时才需要；幂等重跑不换身份；**token 存专用凭据文件 `~/.agent-bus/tokens.json`，principals.json 只存哈希（2026-12-01 #12 起）** |
| ④（可选） | 值守登记／项目退出 | 想让**值守器自动投单**（宿主型席位 kimi/codex/opencode）→ `npm run watch-enroll -- --ws <项目根> --agent <id> --ide kimi`（幂等可重跑）；**项目不要了** → `npm run forget -- <项目路径>` 一条命令清干净（home 四清各留 .bak）。**池式席位（MiniMax Code／MiMo）不需要 ④**——它们走池占用语义，人在座即被值守覆盖 |

**总线不用手动启动**：shim 在首次工具调用时若发现总线没运行，会报一句「启动中」并**自动后台拉起**，重试即通。想手动常驻就在一个终端跑 `cd server && npm run up`（关终端总线停，shim 之后仍会自动再拉起）。诊断用 `npm run doctor -- --check`。

> **通道二选一**：**stdio shim（推荐）**——IDE 配置里只有命令行没有密钥；**HTTP 直连**——你的 IDE 不支持 stdio 时用，token 会进配置文件（注意保管）。两者可并存。

## §0.1 一键安装（推荐）

npm 用户优先用全局安装，获得稳定 shim 路径：

```bash
npm install -g @wenliang9527/agent-bus
bus setup --ide <你的IDE> --workspace <项目根绝对路径> --dry-run
bus setup --ide <你的IDE> --workspace <项目根绝对路径> --yes --with-agents
```

源码树内也可运行：

```bash
cd <仓库>/server
node bin/bus.mjs setup --ide <你的IDE> --workspace <项目根绝对路径> --dry-run
node bin/bus.mjs setup --ide <你的IDE> --workspace <项目根绝对路径> --yes --with-agents
```

- 前置 Node ≥22.5；setup 会在写入前显式预检。
- `npx @wenliang9527/agent-bus setup` 可用，但 npm 缓存目录是临时路径，setup 会提示改用全局安装。
- 首版支持：`zcode/dsh/kimi/codex/cline/opencode/mcode/mimo/trae/cursor/claude-code`。
- `minimax`（配置路径冲突）与 `step`（形态未核实）首版显式不支持。
- `dsh`／`mimo` 输出引导片段，不猜写 YAML／JSONC；其余尽量自动写入并备份。
- `--with-agents` 才会投放项目根 `AGENTS.md`；已有文件只追加标记段，不覆盖；dry-run 会预告新建、备份追加或跳过。

## §1 铸身份（仅 HTTP 直连需要；stdio shim 零 init——首调自铸）

> **stdio shim 通道（推荐）可跳过本节**：shim 首次工具调用会向本机总线 `POST /bootstrap` 自铸身份（幂等复用；tokens.json 明文遗失时自动重铸换 agent_id），`--agent` 用 `bus-<ide>` 惯例名即可，身份落盘后后续会话直接复用。

```sh
cd <仓库>/server
npm run init -- --ide codex --name bus-codex     # 以 codex 为例；IDE 名任意字符串
```

- `--ide` 任意名字可用（未知名自动取前 4 字符小写作 agent_id 前缀）；`--name` 建议固定用 `bus-<ide>` 惯例。
- 命令输出一段**与你 IDE 同构的配置片段**（含真实 token——stdio 通道用不到它，HTTP 直连才需要贴）；`--write <文件>` 可把片段落盘。日志行默认脱敏；需要截图或 CI 展示时加 `--mask-token`，但 `--write` 始终写完整可用片段。
- **一个 IDE（或一个工具）一个身份**：多工具共用总线时，每个工具各铸一个（`bus-zcode`/`bus-kimi`/…）——总线按身份记账与路由。
- `npm run init` 还会提示两件事：把 `server/templates/AGENTS-fragment.md` 标记段抄进项目的 `AGENTS.md`（§4）；新 IDE 的配置路径可补进 doctor 静态路径表（可选）。

## §2 写 MCP 配置（按你的 IDE 对号入座）

### 2.1 JSON 形状（多数 IDE：Cursor / Kimi Code / MiniMax Code / OpenCode / 其它）

```json
{ "mcpServers": { "agent-bus": {
    "command": "node",
    "args": ["<SERVER>/src/shim.mjs", "--agent", "bus-<ide>"]
} } }
```

要点：`node` 直启 `shim.mjs` 即可（纯 JS 零依赖，比经 tsx 外层省约 30MB 内存与 0.4s 冷启；旧的 tsx 写法仍兼容）。**零 init**：首次工具调用自动后台拉起总线＋自铸身份，配置里的 `--agent` 就是你的席位名（惯例 `bus-<ide>`）。各家字段差异见 §2.5 速查表。

### 2.2 Codex（`~/.codex/config.toml` 尾部追加）

```toml
[mcp_servers.agent-bus]
command = "node"
args = ["<SERVER>/src/shim.mjs", "--agent", "bus-codex"]
startup_timeout_sec = 30   # 必带！Codex 默认 10s，shim 冷启拉总线会超时
```

- **`startup_timeout_sec = 30` 必带**，这是 Codex 接入的头号坑。
- Codex **没有 enabled 开关字段**：想「先配好但默认不启用」就把整段注释掉（取消注释即启用）。
- Windows 路径可用 TOML 单引号字面量免转义：`args = ['D:/…/shim.mjs', …]`。

### 2.3 Claude Code（CLI 一步）

```sh
claude mcp add --scope user --transport stdio agent-bus -- node "<SERVER>/src/shim.mjs" --agent bus-claude
```

同名 server 多作用域时整条覆盖、字段不合并（local > project > user）；优先用 CLI 而不是手改 `~/.claude.json`（有丢更新竞态）。

### 2.4 HTTP 直连（IDE 不支持 stdio 时）

```
url      = http://127.0.0.1:17341/mcp
headers  = { "Authorization": "Bearer <token>" }   # token 来自 §1 init 输出或 ~/.agent-bus/tokens.json
```

先 `npm run up` 把总线跑起来（HTTP 直连没有 shim 自启兜底）。token 会进配置文件——不要提交到 git，不要截图外发。

### 2.5 字段差异速查表（九 IDE 实测沉淀）

| IDE | 配置文件 | stdio 字段特点 | 备注 |
|---|---|---|---|
| zcode | `~/.zcode/cli/config.json`（mcp.servers） | 标准 JSON | 面板可改开关；**脚本写配置须先退出 zcode** |
| Kimi Code | `~/.kimi-code/mcp.json` | 标准 JSON，**唯一支持 `cwd`** | 技能扫描根原生含 `~/.agents/skills` |
| MiniMax Code | `<dataDir>/mcp.json` | 有 `enabled`，**无 `cwd`** | 技能 ID 取 frontmatter `name` |
| OpenCode | `~/.opencode/opencode.json` | env 键叫 **`environment`**，无 `cwd` | 规则文件放 `~/.config/opencode/AGENTS.md`（V2 起 `instructions` 数组不加载文件） |
| MiMo Desktop | `~/.config/mimocode/mimocode.jsonc`（顶层 mcp 段） | `local={type,command[],environment,enabled}` | 扫描根＝项目 `.mimocode`＋`.agents` |
| Codex | `~/.codex/config.toml` | TOML；**无 enabled 字段** | `startup_timeout_sec=30` 必带（§2.2） |
| Cursor | `.cursor/mcp.json` | 标准 JSON | — |
| Claude Code | `~/.claude.json`（经 CLI） | CLI 管理 | §2.3 |
| DSH | cordis patch（`profiles/*/cordis.patch.yml`） | 手动挂载 | 参考其官方 MCP 客户端文档 |

**技能分发（可选）**：把本仓 `skills/agent-bus/` 放进 `~/.agents/skills/`——Kimi/MiMo/MiniMax/Codex 会自动扫描到（agent-bus 技能教 agent 怎么委派/认领/点卯）。不装技能也能用：总线工具面自带说明。其他 IDE 可把各自技能目录做成指向 `~/.agents/skills` 的目录联接（Windows junction），或跳过。

## §3 AGENTS.md 心跳注入（强烈建议）

把 `server/templates/AGENTS-fragment.md` 的标记段抄进你项目的 `AGENTS.md`（或全局指令文件）。标记段含五条工作纪律，核心是：**回复用户前若本轮没调过总线工具，先调一次 `bus_status`（首次显式传 `workspace_root`）**。没这条，纯拉模式下新会话永远看不到待办与委派回报——「不教礼＝聋子」。

## §4 验证（三绿才算接完）

| # | 检查 | 判据 |
|---|---|---|
| 1 | 静态诊断 | `cd server && npm run doctor -- --check` 全绿 |
| 2 | 心跳双绿 | 新会话说一句与总线无关的话（如「你好」）→ 回复前出现 `bus_status` 调用**且返回 ok**。**首次调用必须显式传 `workspace_root`**（当前目录绝对路径、正斜杠），否则报「尚无已知工作区」；多工作区不传会报 `WORKSPACE_AMBIGUOUS`（照报错列表选当前目录）——都属正常提示，不是故障 |
| 3 | 冷启自愈 | 总线没运行时首次调用 → 返回「启动中/请重试」并后台拉起 → 重试成功，之后无需人工干预 |

> **三绿之后第一件事（首次安装总线读一次即可）**：让 agent 把《[踩坑速览-新用户必读](踩坑速览-新用户必读.md)》读进上下文（~60 行一行式：现象→解法→详情链接）——前人踩过的坑一次带齐。速览内容是**装机级**知识（总线本身的坑，跨项目通用），**此后接新项目不必重读**——工作区模板不带指针，勿把它挂进 AGENTS.md。

## §5 常见问题（按症状查）

| 症状 | 原因与处置 |
|---|---|
| 「尚无已知工作区」/ `WORKSPACE_AMBIGUOUS` | 调 `bus_status` 时显式传 `workspace_root`（绝对路径正斜杠） |
| `UNKNOWN_SESSION`（认领被拒） | 开了 `strict_session`（`~/.agent-bus/config.json`）：先 `bus_checkin` 点卯拿 `as_tag`，认领/汇报带上；报错会列出可用 tag |
| Codex 会话里工具调用超时 | 忘了 `startup_timeout_sec = 30`（§2.2） |
| Codex 配了条目但没生效 | 该段被注释（Codex 无 enabled 字段，注释态＝关闭） |
| cline 拉不起 shim | 其子进程 PATH 解析不到 `node`：command 用 node 的绝对路径 |
| cline 上 HTTP/远程 MCP 失败 | 该版 cline 只认 `sse`，不认 `streamable-http` |
| `TASK_NOT_FOUND` | 跨工作区任务隔离，正常行为；先在任务所在工作区 `bus_status` 观测 |
| 委派下去的任务里调了硬件工具（串口/调试器类） | **委派任务禁携硬件工具**——硬件一律发起方自己调（委派会绕过归因父链） |
| 端口冲突 | 默认 17341；正式改口＝编辑 `~/.agent-bus/config.json` 的 `port` 字段后 `npm run restart`（`BUS_TEST_PORT_BASE` 是测试隔离变量，与正式端口无关） |
| 配置改了不生效 | Kimi/MiMo/MiniMax 只对新会话生效；zcode 须退出后改；Codex 新开会话 |

## §6 下一步

- **值守登记与项目退出**（§0 表④的展开）：宿主型席位要值守器自动投单 → `npm run watch-enroll -- ...`（幂等；白名单外的池式席位会显式拒绝＝你这类席位**本就不需要登记**）；项目退出 → `npm run forget -- <路径>`（`--dry-run` 先看，`--force` 显式放行，各清留 .bak）。细节见《[总线使用指南-框架与流程图-v1](总线使用指南-框架与流程图-v1.md)》§4④。
- 日常操作（委派/认领/点卯/席位/项目分账）→《[总线使用指南-框架与流程图-v1](总线使用指南-框架与流程图-v1.md)》§0 一句话 → §2 身份体系 → §3 上手三步。
- **想装自动接单/反向报事**（值守器 bus-watch、OpenCode/MiniMax/MiMo/Codex 各自的注入面、把任务结果推给 MiMo）→《[IDE自动接单与唤醒通道指南](IDE自动接单与唤醒通道指南.md)》。
- 想知道每个 IDE 在真实部署里踩过什么坑、本项目的实例身份表 →《IDE接入实录-九IDE形状与流程（内部引用，不随开源快照）》（维护者向）。
- AGENTS 标记段原文与 git hook 片段 → `server/templates/`。
