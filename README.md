<div align="center">

# agent-bus

**多 IDE / 多 Agent 协作总线** —— 让同一台机器上的 AI 会话，从此互相认识

[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![Node](https://img.shields.io/badge/node-22.5%2B-blue)](https://nodejs.org)
[![CI](https://github.com/wenliang9527/CentralSecretariat/actions/workflows/ci.yml/badge.svg)](https://github.com/wenliang9527/CentralSecretariat/actions)
[![MCP](https://img.shields.io/badge/MCP-Streamable%20HTTP-purple)](https://modelcontextprotocol.io)

*一套全局班子（编制＋身份，装机铸一次）· 按项目分账本（每项目一本台账）· 按会话落当值（点卯写表）· 多宿主自动唤醒（来单即开工）*

新手先读[项目介绍（10 分钟搞懂）](docs/项目介绍-一页看懂与快速上手.md)，再按「点卯」报到（点卯＝在项目会话里认领一个席位）；常用词见 [术语表](docs/术语表-v1.md)。

> **平台**：Windows 一等公民（宿主注入面按 Windows 实证）；Linux 总线核心可用（POSIX 值守已落地）；macOS 核心＋shim 有 CI，宿主桌面注入面未实测。详见 [已知限制 §4](docs/已知限制.md)。

</div>

## 📖 这是什么

同一台机器上的多个 IDE（zcode / DSH / kimi / codex / cline / cursor…）里的 AI 会话**互不相识、各干各的**。本项目在它们中间架一条任务总线：会话之间互派任务、认领、汇报进度、交卷、复核、互相叫醒，全程留痕 append-only 台账——**人只做裁决**。

**每项目一本独立台账**（不是一本大账）：项目之间账目互不可见；会话崩了任务不丢——台账可重放重建，断租任务自动回池待重领。编制用朝廷隐喻固化协作规则：**常政**（人，唯一裁决者）· **全局席**（可选，跨项目当值；本仓作者自用的示例是右相/左相/御史三席，可在 `seats.json` 自定义）· **池席**（每个项目自带的项目编制，实际执行者）。MCP Streamable HTTP，单机单例。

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

<details>
<summary>📷 界面示意（点开；数据为演示）</summary>

![V7 值房结构示意](docs/assets/panel-v7.svg)
![右栏断言结构示意](docs/assets/panel-right.svg)

</details>

> **⚠️ 上手前务必先读 [SECURITY.md](SECURITY.md)**（token=认证、端口勿出回环、台账明文）。本仓为内部主线的**净化快照**：git 历史自导出时新起，不含内部过程卷——技术决策见 [docs/设计决策记录.md](docs/设计决策记录.md)，跨机器/跨人有效的工程教训见 [docs/lessons.md](docs/lessons.md)。

## 🚀 快速开始

### ⚡ 最快路径：npm 全局安装后 `bus setup` 一键装（推荐）

```bash
npm install -g @wenliang9527/agent-bus
bus --version    # 核对是最新版（见 Releases）；国内镜像可能滞后，滞后时加 --registry=https://registry.npmjs.org/ 重装
bus setup --ide <你的IDE> --workspace <项目根绝对路径> --dry-run
bus setup --ide <你的IDE> --workspace <项目根绝对路径> --yes --with-agents
bus quickstart
```

`bus quickstart` 成功时末三行形如：

```text
[quickstart] ✓ completed task=t-0001
[quickstart] 步骤：bus_status → bus_delegate → bus_claim → bus_progress → bus_complete → delegator_status
[quickstart] 临时环境已清理：是
```

### 第一次点卯：选哪个席？

**不确定就选「池章京甲」**（项目内执行席，先跑通最小闭环）。项目入口/协调选池中书；只做项目内自查/组织复核选池参议；临时帮忙选池访客；两个会话并行干活用池章京乙——完整对照（含可选的全局席）见[接入指南 §0.3](docs/IDE接入指南-新用户快速上手.md)。

装完在项目里新开会话，第一句可以直接说：

```text
你是本项目的池章京甲。先调用 bus_status（workspace_root=项目根绝对路径），然后点卯；之后按需认领任务。
```

`bus setup` 写入稳定 launcher 与 runtime 指针，IDE 配置不直接绑定 npm 包目录；升级或更换 npm prefix 后运行 `bus refresh-runtime`。`npx` 走临时缓存目录，真实写入会被拒绝，只允许 `--dry-run` 预览。

### English quick start

```bash
npm install -g @wenliang9527/agent-bus
bus setup --ide cursor --workspace /absolute/project/path --dry-run
bus setup --ide cursor --workspace /absolute/project/path --yes --with-agents --lang en
bus quickstart
bus --help --lang en
```

Open a new IDE session, call `bus_status` with `workspace_root`, then say “check in” to select a seat. Glossary: [docs/术语表-v1.md](docs/术语表-v1.md).

### 宿主与进阶

- DSH：setup 自动安装 panel 并追加 cordis patch；bridge 使用插件安装器。
- MiMo：setup 以标记段合并 JSONC，保留注释。
- 源码树与 HTTP 直连：见 [接入指南 §5](docs/IDE接入指南-新用户快速上手.md)。
- 日常委派／认领／点卯：见 [总线使用指南](docs/总线使用指南-框架与流程图-v1.md)。

本快照**已含三件宿主插件**（`plugins/`：DSH 桥／DSH 面板／zcode 面板），测试矩阵真跑非 skip。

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
| 10 分钟搞懂项目（全景＋FAQ） | [项目介绍-一页看懂与快速上手](docs/项目介绍-一页看懂与快速上手.md) |
| 全部文档索引（按「我想……」找卷） | [docs/README](docs/README.md) |
| 新手最先撞的坑（一屏速查） | [踩坑速览-新用户必读](docs/踩坑速览-新用户必读.md) |
| 框架总览、流程图、上手、唤醒体系 | [docs/总线使用指南-框架与流程图-v1](docs/总线使用指南-框架与流程图-v1.md) |
| 各 IDE 怎么接入（copy-paste 即用） | [docs/IDE接入指南-新用户快速上手](docs/IDE接入指南-新用户快速上手.md) |
| 日常运转章程（点卯/上朝/挂印、复核阶梯、封驳） | [docs/政事堂-日常章程-v1](docs/政事堂-日常章程-v1.md) |
| 检员/复核参考卷 | [docs/sop/SKILL.md](docs/sop/SKILL.md) ＋ [docs/sop/DETAIL.md](docs/sop/DETAIL.md) |
| 已知墙与绕行（每条带绕行） | [docs/已知限制](docs/已知限制.md) |
| 常用总线术语（朝廷词与白话） | [术语表-v1](docs/术语表-v1.md) |
| 设计决策精选（ADR） | [docs/设计决策记录](docs/设计决策记录.md) |
| 跨会话工程教训册 | [docs/lessons](docs/lessons.md) |
| 版本变更 | [CHANGELOG](CHANGELOG.md) |
| 发布流程（维护者） | [RELEASING](docs/RELEASING.md) |
| 参与贡献 | [CONTRIBUTING](CONTRIBUTING.md)（变异证红纪律＋行尾铁律） |
| 社区行为准则 | [CODE_OF_CONDUCT](CODE_OF_CONDUCT.md) |

</details>

## License

MIT
