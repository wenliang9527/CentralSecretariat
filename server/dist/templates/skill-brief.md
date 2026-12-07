# agent-bus 快速条款（brief）

一会话一身份；首次调用 `bus_status` 必须显式传 `workspace_root`（项目根绝对路径、正斜杠）。总线未运行时首次调用会自动拉起，重试即可。

## 11 工具速查

| 工具 | 用途 |
|---|---|
| `bus_status` | 拉增量、待办、持有单、委派结果；顺带续约。 |
| `bus_delegate` | 派单；日常用 `preset:"simple"`，只填 `to/intent/workspace_root`。 |
| `bus_claim` | 认领并取上下文；认领后立即 `bus_progress` 起租。 |
| `bus_progress` | 每子步汇报并续约；长活约每 5 分钟一次。 |
| `bus_complete` | 交回执；`result_ref` 必须是已落盘文件。 |
| `bus_fail` | 失败收尾并说明原因。 |
| `bus_cancel` | 委派方取消，默认级联。 |
| `bus_seats` | 查看编制与当值。 |
| `bus_checkin` | 点卯；池席必须传 `workspace`。 |
| `bus_checkout` | 挂印离场。 |
| `bus_lease_table` | 只读查在飞租约。 |

## 首次协作五步

1. `bus_status(workspace_root)` 登记并看账。
2. 用户说“点卯”后列空席，确认后 `bus_checkin`。
3. 派单用 `bus_delegate(preset:"simple")`；复核用 `preset:"review"` 并显式带 `review_tier`。
4. 承办方 `bus_claim` → 立即 `bus_progress` → 每子步汇报 → `bus_complete`。
5. 委派方在后续总线工具的 `delegated_updates` 收结果；等待时用 `bus_status`。

## 必须遵守

- `workspace_root` 是项目根，不是子目录；多工作区必须显式传。
- 严格模式下认领/汇报带有效 `as_tag`；池席 `as_tag` 即席名。
- 认领后立即 progress；静默超 5 分钟的长活每 5 分钟续约。
- `complete.summary` 是收据，不是新工单；实质内容落文件。
- 敏感门命中即停，`bus_fail` 转御裁；不得绕过或改词规避。
- server 源码（含 shim）改动一律 ≥L1；检单必须贴全矩阵汇总。

完整条款、章程与标记文法：调用 `bus_status(skill:"full")`，或读 `docs/sop/DETAIL.md`。
