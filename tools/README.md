# 工具脚本索引

`tools/` 只放运维、探针与验证脚本；产品代码在 `server/`、`packages/`、`plugins/`。

## 快照随行入口（公开仓）

| 脚本 | 用途 |
|---|---|
| `test-all.mjs` | 全矩阵入口；根目录 `npm test` 调它；`--profile quick` 固定四件快验 |
| `smoke-fresh-install.mjs` | 全新安装冒烟；根目录 `npm run smoke` 调它 |
| `scan-deadlinks.mjs` | 文档死链扫描；根目录 `npm run docs:check` 调它 |
| `test-snapshot-links.mjs` | 快照独立相对链接门 |
| `bench-dx.mjs` | 首次开发者体验基准；默认 dist，`--source` 强制源码，`--check` 验预算 |
| `bench-scale.mjs` | **规模基准（手动门）**：合成 N 万事件台账量 startup／RSS／bus_status p95；`--check` 按方案卷 §六·QX-01 三阈值判红绿（startup≤500ms／RSS≤150MB／p95≤30ms）。**不进 quick profile**（10 万事件一轮约 1 分钟，进 CI 会膨胀分钟数），改动启动/重放/热路径后手跑 |
| `verify-dx.mjs` | DX 专项验证入口 |
| `install-host-plugin.mjs` | DSH／zcode 插件安装向导；默认 dry-run |
| `release-candidate.mjs` | 生成发布候选包、SPDX SBOM 与 SHA256 校验和；只从公开快照树出包（主仓运行即拒），不执行发布 |
| `test-release-workflow.mjs` | 发布 workflow 静态锚：tag 目标、顺序发布、半发布状态与版本一致 |
| `ci-pack-smoke.mjs` | CI pack→install→help→**shim 首调**（发布包无 src/ 形态回归：首调必过＋指纹非 unknown）；派生 scope 包 tarball 与安装目录 |

## 日常验证（主仓全量）

| 脚本 | 用途 |
|---|---|
| `test-all.mjs` | 全矩阵入口；根目录 `npm test` 调它；`--profile quick` 固定四件快验 |
| `smoke-fresh-install.mjs` | 全新安装冒烟；根目录 `npm run smoke` 调它 |
| `scan-deadlinks.mjs` | 文档死链扫描；根目录 `npm run docs:check` 调它 |
| `test-facade-consistency.mjs` | Node 版本、套件数、验收卷数等门面一致性 |
| `test-doc-anchors.mjs` | 章程／SKILL 条文在场锚 |
| `test-mutation-anchors.mjs` | 变异测试锚健康看守 |

## 运行与值守

| 脚本 | 用途 |
|---|---|
| `bus-watch.mjs` | 多宿主值守器主进程 |
| `watch-guard.mjs` | 值守器保活与注册面 |
| `bus-tidy.mjs` | 定期清理；默认 dry-run |
| `start-daemons.mjs` | 启动总线与值守器 |
| `canary-wake.mjs` | 唤醒链金丝雀；`audit` 只读，`--live` 真投靶单 |

## 探针与诊断

| 脚本 | 用途 |
|---|---|
| `probe-client.mjs` | MCP Client 探针 |
| `probe-bus-bridge.mjs` | DSH 桥探针 |
| `probe-panel-data.mjs` | 面板数据探针 |
| `ledger-stats.mjs` | 台账运营统计 |
| `recover-receipts.mjs` | 回捞事件流中的收执 |

## 评测与实验

`bench-*.mjs`、`eval-*.mjs`、`n2v2-*.mjs`、`mut-*.mjs` 等属于评测或变异证红工具，不是新人首次运行入口；使用前先读脚本头注与 [CONTRIBUTING](../CONTRIBUTING.md) 的隔离纪律。
