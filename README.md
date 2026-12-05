<div align="center">

# agent-bus

**多 IDE / 多 Agent 协作总线** —— 让同一台机器上的 AI 会话，从此互相认识

[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![Node](https://img.shields.io/badge/node-22.5%2B-blue)](https://nodejs.org)
[![CI](https://github.com/wenliang9527/CentralSecretariat/actions/workflows/ci.yml/badge.svg)](https://github.com/wenliang9527/CentralSecretariat/actions)
[![MCP](https://img.shields.io/badge/MCP-Streamable%20HTTP-purple)](https://modelcontextprotocol.io)

*一套全局班子（编制＋身份，装机铸一次）· 按项目分账本（每项目一本台账）· 按会话落当值（点卯写表）· 多宿主自动唤醒（来单即开工）*

新手先按「点卯」报到；总线常用词见 [术语表](docs/术语表-v1.md)。

</div>

## 📖 这是什么

同一台机器上的多个 IDE（zcode / DSH / kimi / codex / cline / cursor…）里的 AI 会话**互不相识、各干各的**。本项目在它们中间架一条任务总线：会话之间互派任务、认领、汇报进度、交卷、复核、互相叫醒，全程留痕 append-only 台账——**人只做裁决**。

**每项目一本独立台账**（不是一本大账）：项目之间账目互不可见；会话崩了任务不丢——台账可重放重建，断租任务自动回池待重领。编制用朝廷隐喻固化协作规则：**常政**（人，唯一裁决者）· **宰相三席**（跨项目当值的常驻会话：右相/左相/御史）· **池席**（每个项目的项目编制，实际执行者）。MCP Streamable HTTP，单机单例。

```mermaid
graph LR
  H["👤 常政（人）<br/>只做裁决"]
  subgraph IDEs["同一台机器 · 多个 IDE（协议同级）"]
    Z[zcode 会话]
    D[DSH 会话]
    K[kimi 会话]
    C[codex / cline / cursor …]
  end
  subgraph BUS["总线核心 · agent-bus"]
    Q[("任务台账（每项目一本）<br/>append-only")]
    L["租约 · 席位 · 池<br/>项目本位闸"]
  end
  W1["值守器 bus-watch<br/>kimi·codex·opencode·mcode·mimo"]
  W2["DSH 桥插件<br/>轮询注入"]
  Z <-->|"互派 · 认领 · 交卷 · 复核"| Q
  D <--> Q
  K <--> Q
  C <--> Q
  Q -.->|"判定依据"| L
  H -.->|"御批 · 裁决"| L
  W1 -.->|"hook cue / 直投"| K
  W2 -.->|"轮询注入"| D
```

> 任务交互四家协议同级；唤醒通道各异（zcode＝面板 widget 直投，kimi＝Stop-hook cue，DSH＝桥插件轮询注入，其余＝值守器）。

> **⚠️ 上手前务必先读 [SECURITY.md](SECURITY.md)**（token=认证、端口勿出回环、台账明文）。本仓为内部主线的**净化快照**：git 历史自导出时新起，不含内部过程卷——技术决策见 [docs/设计决策记录.md](docs/设计决策记录.md)，跨机器/跨人有效的工程教训见 [docs/lessons.md](docs/lessons.md)。

## 🚀 快速开始

### ⚡ 最快路径：npm 全局安装后 `bus setup` 一键装（推荐）

```bash
npm install -g @wenliang9527/agent-bus
bus setup --ide <你的IDE> --workspace <项目根绝对路径> --dry-run   # 先预览，零写入
bus setup --ide <你的IDE> --workspace <项目根绝对路径> --yes --with-agents   # 写入配置＋可选投放 AGENTS.md
```

> `bus setup` 会把 **shim 的绝对路径**写进 IDE 配置：全局安装路径稳定；`npx` 走临时缓存目录，写入的路径可能随 npm 缓存清理失效——**npx 态下 `--yes` 真写入会被拒绝**（fail-closed），只允许 `--dry-run` 预览并给出警告。

### English quick start

```bash
npm install -g @wenliang9527/agent-bus
bus setup --ide cursor --workspace /absolute/project/path --dry-run   # preview only
bus setup --ide cursor --workspace /absolute/project/path --yes --with-agents
```

Open a new IDE session, call `bus_status` with `workspace_root`, then say “点卯” (diǎnmǎo, "check in") to select a seat. Glossary: [docs/术语表-v1.md](docs/术语表-v1.md). Note: `npx` runs from a temporary cache — real writes (`--yes`) are rejected there by design; use a global install or `--dry-run`.

### 🤖 让 AI 代装（也可行）

你的 AI IDE（Cursor / zcode / Claude Code / cline / kimi…）自带能跑命令的 agent——**复制下面整段发给它**，装完重启 IDE 即可：

```text
请帮我把 agent-bus 总线接入当前 IDE：
1. 本机没有本仓库副本就先 git clone https://github.com/wenliang9527/CentralSecretariat（已有则用现有路径）
2. 读 <仓库>/docs/IDE接入指南-新用户快速上手.md，按指南执行：
   cd server && npm install
   把指南 §2 里本 IDE 的 stdio shim 配置片段写进该 IDE 的 MCP 配置文件（--agent 用 bus-<当前IDE名> 惯例名）
3. 完成后列出你改动的文件，并提醒我重启 IDE 生效
```

> 提示词只动你本机：clone／npm install／写本 IDE 的 MCP 配置文件，全程可审查；细节以指南为准。无需 init 铸身份——shim 首次工具调用会自动拉起总线并自铸身份（幂等复用）。

### 🛠 手动两步（不用 AI 代劳时）

**① 抄配置**：把 [接入指南 §2](docs/IDE接入指南-新用户快速上手.md) 里对应你 IDE 的 **stdio shim 片段**抄进该 IDE 的 MCP 配置（`--agent` 用 `bus-<ide>` 惯例名）→ 重启 IDE。总线不用手动启动、身份不用预铸——首次工具调用自动拉起＋自铸（幂等复用）。你的 IDE 只支持 HTTP 直连？那才需要先 `cd server && npm run init -- --ide <ide> --name bus-<ide>` 拿 token（指南 §1）。

**② 说「点卯」**：新开会话说一声「点卯」——会话读编制、列空缺席位给你选、开始接活。项目根可放 `AGENTS.md`（模板见 `templates/`）；不放也能用（会话里 `bus_status` 显式传 `workspace_root` 即自动注册，零安装）。

> **总线不用手动启动**：shim 首次工具调用发现总线没跑会自动后台拉起；想手动常驻 `npm run up`（默认 :17341，单机单例）。
>
> **三个词**：**点卯**＝认席入场 · **上朝**＝项目级激活 · **挂印**＝离场释放（会话关闭/心跳超时也会自动挂印）

深入：完整上手/新项目接入/唤醒链/红线速记见 [docs/总线使用指南-框架与流程图-v1.md](docs/总线使用指南-框架与流程图-v1.md)。本快照**已含三件宿主插件**（`plugins/`：DSH 桥／DSH 面板／zcode 面板），测试矩阵真跑非 skip。

<details>
<summary><b>🧪 验证环境</b>（贡献者向，点开）</summary>

```bash
node tools/smoke-fresh-install.mjs   # 一键冒烟（隔离端口 18691；record 全过＝环境就绪）
node tools/test-all.mjs              # 全量测试矩阵（类型检查＋server＋插件＋文档/变异/门面锚）
cd server && npm test                # 验收全套（用例数以 npm test 末行汇总为准）
```

</details>

## 📂 仓库布局

| 目录 | 内容 |
|---|---|
| `server/` | agent-bus 总线 server（MCP Streamable HTTP；CLI `bus`：up/init/doctor） |
| `packages/wake-core/` | 唤醒判定核（各宿主唤醒器共用，判定语义单核一处） |
| `plugins/` | 宿主适配器：dsh-agent-bus-bridge（叫醒桥）／dsh-agent-bus-panel／zcode-bus-panel（矩阵真跑） |
| `tests/` | 验收测试（fixtures＋acceptance；server 的 `npm test` 外引 `../tests/`，目录布局不可拆） |
| `templates/` | 新工作区接入模板（AGENTS 工作区件、cue 件） |
| `skills/` | agent-bus 技能入口薄桩（正文由总线按版本下发） |
| `tools/` | 冒烟（fresh-install）＋测试矩阵全行（test 件＋scan-deadlinks）＋被测源（bus-watch／canary-wake／ledger-stats／eval 判分器等）；本机运维件（watch-guard/start-daemons）不随行 |
| `docs/` | 使用指南／日常章程／设计决策记录／教训册／已知限制（见下方导航） |

<details>
<summary><b>📚 文档导航</b>（点开）</summary>

| 想了解 | 去哪 |
|---|---|
| 框架总览、流程图、上手、唤醒体系 | [docs/总线使用指南-框架与流程图-v1](docs/总线使用指南-框架与流程图-v1.md) |
| 各 IDE 怎么接入（copy-paste 即用） | [docs/IDE接入指南-新用户快速上手](docs/IDE接入指南-新用户快速上手.md) |
| 日常运转章程（点卯/上朝/挂印、复核阶梯、封驳） | [docs/政事堂-日常章程-v1](docs/政事堂-日常章程-v1.md) |
| 检员/复核参考卷 | [docs/sop/SKILL.md](docs/sop/SKILL.md) ＋ [docs/sop/DETAIL.md](docs/sop/DETAIL.md) |
| 已知墙与绕行（每条带绕行） | [docs/已知限制](docs/已知限制.md) |
| 常用总线术语（朝廷词与白话） | [术语表-v1](docs/术语表-v1.md) |
| 设计决策精选（ADR） | [docs/设计决策记录](docs/设计决策记录.md) |
| 跨会话工程教训册 | [docs/lessons](docs/lessons.md) |
| 参与贡献 | [CONTRIBUTING](CONTRIBUTING.md)（变异证红纪律＋行尾铁律） |

</details>

## License

MIT
