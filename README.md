# agent-bus（CentralSecretariat 核心）

**多 IDE / 多 Agent 协作总线**：一套全局班子（编制＋身份，装机铸一次），按项目分账本（每项目一本台账），按会话落当值（点卯写表），多宿主自动唤醒（来单即开工）。MCP Streamable HTTP，单机单例。

> 本仓为内部主线的**净化快照**：git 历史自导出时新起，不含内部过程卷。技术决策见 [docs/设计决策记录.md](docs/设计决策记录.md)；跨机器/跨人有效的工程教训见 [docs/lessons.md](docs/lessons.md)；**上手前务必先读 [SECURITY.md](SECURITY.md)**（token=认证、端口勿出回环、台账明文）。

## 仓库布局

| 目录 | 内容 |
|---|---|
| `server/` | agent-bus 总线 server（MCP Streamable HTTP；CLI `bus`：up/init/doctor） |
| `packages/wake-core/` | 唤醒判定核（各宿主唤醒器共用，判定语义单核一处） |
| `tests/` | 验收测试（fixtures＋acceptance；server 的 `npm test` 外引 `../tests/`，目录布局不可拆） |
| `templates/` | 新工作区接入模板（AGENTS 工作区件、cue 件） |
| `tools/` | 冒烟（fresh-install）＋测试矩阵全行（test 件＋scan-deadlinks）＋被测源（bus-watch／canary-wake／ledger-stats／eval 判分器等）；本机运维件（watch-guard/start-daemons）不随行 |
| `docs/` | 使用指南（框架与流程图）／日常章程（点卯·上朝·挂印·复核阶梯·长审单纪律）／设计决策记录／教训册／已知限制 |

## 快速开始（core：总线本体）

```bash
node tools/smoke-fresh-install.mjs   # 一键冒烟（隔离端口；record 全过＝环境就绪）
node tools/test-all.mjs              # 全量测试矩阵（server/唤醒核/插件/工具全行＋孤儿哨兵前置清障）

cd server
npm install
npm test          # 验收全套，绿了再接宿主
npm run init      # 装机铸身份（幂等；全局编制表落 ~/.agent-bus/）
npm run up        # 起总线（默认 :17341，单机单例）
```

第一个会话：调 `bus_status` 并**显式传 workspace_root**（正斜杠绝对路径）→ 工作区自动注册＋台账自动建立。完整上手/新项目接入/唤醒链/红线速记见 [docs/总线使用指南-框架与流程图-v1.md](docs/总线使用指南-框架与流程图-v1.md)。

宿主插件（DSH 桥、zcode 面板）为宿主耦合适配器，计划随 full profile 二期发布。

## License

MIT
