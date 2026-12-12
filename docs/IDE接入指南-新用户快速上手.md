# IDE 接入指南 · 新用户快速上手

> **面向谁**：第一次把 agent-bus 接进 IDE 的开发者。推荐路径是 npm 全局安装＋`bus setup`，通常五分钟内完成。
> **分工**：本卷只管接入与验证；日常委派、认领和点卯见《[总线使用指南-框架与流程图-v1](总线使用指南-框架与流程图-v1.md)》；自动接单与唤醒见《[IDE自动接单与唤醒通道指南](IDE自动接单与唤醒通道指南.md)》。

## §0 五分钟总览

**前置**：Node ≥22.5；一个支持 MCP（stdio 或 HTTP）的 IDE／agent。

```bash
npm install -g @wenliang9527/agent-bus
bus setup --ide <你的IDE> --workspace <项目根绝对路径> --dry-run
bus setup --ide <你的IDE> --workspace <项目根绝对路径> --yes --with-agents
bus quickstart
```

1. `bus setup` 写入稳定 shim launcher、可选投放 `AGENTS.md`，并用隔离实例验证。
2. 新开 IDE 会话，调用 `bus_status`，显式传 `workspace_root`。
3. 用户说“点卯”后选择席位；日常任务闭环可用 `bus quickstart` 先看一次演示。

**总线不用手动启动**：shim 首次工具调用会发现总线未运行并后台拉起，重试即可。HTTP 直连才需要先 `bus up`。

### §0.1 setup 参数与支持矩阵

```bash
bus setup [--ide <ide>] [--workspace <绝对路径>] [--dry-run] [--yes] [--with-agents] [--lang en|zh]
```

- 省略 `--workspace` 时默认当前目录。
- 省略 `--ide` 时在交互终端中列出支持名单。
- `--dry-run` 零写入，并预告配置文件与 AGENTS 的新建、备份追加或跳过。
- `--with-agents` 才会投放项目根 `AGENTS.md`；已有文件只追加标记段，不覆盖。
- `--lang en` 生成英文 AGENTS；`bus --help --lang en` 查看英文帮助。

| IDE | setup 行为 |
|---|---|
| `cursor`／`kimi`／`cline`／`opencode`／`mcode`／`trae`／`zcode` | 自动合并 JSON 配置并备份 |
| `codex` | 自动写入 TOML 标记段，带 `startup_timeout_sec = 30` |
| `claude-code` | 调用 `claude mcp add` |
| `dsh` | 在 profile 安装 panel 并追加 cordis patch；bridge 仍用插件安装器 |
| `mimo` | 以标记段合并 JSONC，保留注释；结构无法识别时拒绝写入 |
| `minimax`／`step` | 首版显式不支持，避免猜写配置 |

### §0.2 稳定 launcher 与 npx 边界

- IDE 配置指向 `~/.agent-bus/bin/agent-bus-shim.mjs`，不直接绑定 npm 包目录。
- 升级或更换 npm prefix 后运行：

```bash
bus refresh-runtime
bus doctor --check
```

- `npx` 走临时缓存目录，真实写入可能随缓存清理失效，因此 `npx ... setup --yes` 会被拒绝；预览可用：

```bash
npx @wenliang9527/agent-bus setup --ide cursor --workspace /absolute/project/path --dry-run
```

### §0.3 选哪个席？

| 你的场景 | 建议席位 | 说明 |
|---|---|---|
| 单人用一个 IDE 干活 | **池章京甲** | 项目内执行席，直接领活 |
| 两个会话并行干活 | 池章京乙 | 并行执行席，与章京甲分工领活 |
| 项目入口/分拣/协调 | 池中书 | 接安排、拆活、协调池席 |
| 只做项目内自查/组织复核 | 池参议 | 不替代跨源 L1 独立复核（L1 由全局席承担） |
| 临时来帮一次 | 池访客 | 到场领活、走人离席 |
| 跨项目协调/独立复核 | 全局席（示例：右相/左相/御史） | 需 seats.json 与委任，普通项目不必配 |

不确定就选**池章京甲**：它不占入口/复核职责，先跑通最小闭环。

## §1 验证（三绿才算接完）

| # | 检查 | 判据 |
|---|---|---|
| 1 | 隔离演示 | `bus quickstart` 输出 `terminal=completed` 且临时环境已清理 |
| 2 | 静态诊断 | `bus doctor --check` 显示 `runtime=ok`、`bus_status=ok` |
| 3 | 真实会话 | 新会话说一句与总线无关的话，回复前出现 `bus_status` 调用且返回 ok |

> **第 2 步注意**：全新安装且总线尚未启动时，`bus doctor --check` 会报「端口无响应：总线未运行」并退出 4——这是预期态，不是装坏了。先做第 1 步或第 3 步（真实会话首次调用会自动拉起总线，或手动 `bus up`）再跑诊断即可。

首次调用必须显式传 `workspace_root`（绝对路径、正斜杠）。多工作区不传可能报 `WORKSPACE_AMBIGUOUS`，按报错选择当前目录即可。

> **第一次安装总线读一次即可**：让 agent 读《[踩坑速览-新用户必读](踩坑速览-新用户必读.md)》。此后接新项目不必重读。

## §2 日常使用

- 查看任务：`bus status`／`bus tasks`／`bus stats`（人类只读，不注册工作区、不写台账）。
- 环境诊断：`bus doctor --check`；完整只读诊断用 `bus doctor --full`。
- 委派：MCP 工具 `bus_delegate`，日常用 `preset:"simple"`。
- 承办：`bus_claim` → 立即 `bus_progress` → 每子步汇报 → `bus_complete`。
- 复核：`preset:"review"` 并显式带 `review_tier`；链式复核用 `preset:"chain"` 并显式带 `reviewer`。

术语见《[术语表-v1](术语表-v1.md)》，含英文对照。

## §3 DSH／MiMo 专项

### DSH

```bash
bus setup --ide dsh --workspace /absolute/project/path --yes
```

默认 profile 为 `~/.dsh/profiles/desktop`，可用 `--profile <目录>` 覆盖。setup 会：

1. 备份并合并 profile 的 `package.json`；
2. 追加 `cordis.patch.yml` 的 panel 标记段；
3. 在 profile 目录执行 `npm install` 或 `pnpm install`。

桥插件需要工作区、agent 和 session 信息，仍使用：

```bash
node tools/install-host-plugin.mjs --host dsh --plugin bridge --workspace <项目根> --agent <agent_id> --session <session_id> --dry-run
```

### MiMo

默认配置为 `~/.config/mimocode/mimocode.jsonc`，可用环境变量 `MIMOCODE_CONFIG` 覆盖。setup 以标记段合并，保留注释；无法识别顶层结构时拒绝写入，避免破坏配置。

## §4 常见问题

| 症状 | 原因与处置 |
|---|---|
| `尚无已知工作区`／`WORKSPACE_AMBIGUOUS` | `bus_status` 显式传 `workspace_root` |
| `UNKNOWN_SESSION` | 开启了 `strict_session`；先 `bus_checkin` 点卯并带 `as_tag` |
| Codex 工具调用超时 | 忘带 `startup_timeout_sec = 30`；setup 会自动写入 |
| npx 真写入被拒 | 设计行为；改用全局安装，或只做 `--dry-run` |
| `runtime=missing` | 运行 `bus refresh-runtime` 后重试 |
| 配置改了不生效 | 多数宿主只对新会话生效；zcode 需退出后改 |
| 端口冲突 | 编辑 `~/.agent-bus/config.json` 的 `port` 后 `bus restart` |

## §5 进阶：源码树与 HTTP 直连

npm 用户可跳过本节。

### 源码树

```bash
git clone https://github.com/wenliang9527/CentralSecretariat
cd CentralSecretariat/server
npm install
node bin/bus.mjs setup --ide cursor --workspace /absolute/project/path --dry-run
node bin/bus.mjs setup --ide cursor --workspace /absolute/project/path --yes --with-agents
```

### 未列名 IDE（VS Code/Copilot、Windsurf、Gemini CLI 等）

`bus setup` 只覆盖 §0.1 表里已适配的 IDE；其余支持 MCP（stdio）的客户端用通用配置即可：
命令 `node`，参数 `[<launcher 绝对路径>, "--agent", "bus-<你的IDE>"]`。launcher 路径为
`~/.agent-bus/bin/agent-bus-shim.mjs`（跑过一次 `bus setup` 或 `bus refresh-runtime` 后生成）。
身份与端口由 shim 自动解析，不需要把 token 写进 IDE 配置；客户端只支持 HTTP 时见下一节。

### HTTP 直连

仅当 IDE 不支持 stdio 时使用：

```bash
bus init --ide cursor --name bus-cursor
bus up
bus doctor --check
```

端点为 `http://127.0.0.1:<port>/mcp`，使用 Bearer token。token 会进入 IDE 配置，不要提交或外发；stdio shim 不需要把 token 写进配置。

## §6 下一步

- 日常委派／认领／点卯：《[总线使用指南-框架与流程图-v1](总线使用指南-框架与流程图-v1.md)》。
- 自动接单与唤醒：《[IDE自动接单与唤醒通道指南](IDE自动接单与唤醒通道指南.md)》。
- AGENTS 模板与标记段：`server/templates/`。
