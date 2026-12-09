---
name: agent-bus
description: 多 IDE 协作总线(CentralSecretariat)的委派、接手与政事堂合议(堂议)。当需要查看或办理总线任务、委派协作、审议方案、点卯当值、上朝激活项目或挂印离席，或用户提到 bus_status、bus_claim、点卯、接印、挂印、堂议、封驳时使用。
---
<!-- agent-bus skill-body-v3.8.0 ｜ 版本真源（本标记是 server 与池 stub 的唯一版本出处，改条款先改这里） -->

# agent-bus 多 IDE 协作总线

本文件是技能触发入口和工具索引。条款正文由总线按版本下发。

## 十一个工具

| 工具 | 用途 |
|---|---|
| `bus_status(since?, workspace_root?, skill?)` | 查询当前工作区的任务、持有单和委派结果；skill 默认 brief。 |
| `bus_delegate(to, intent, preset?, context_ref?, ttl?, parent_id?, to_session?)` | 向其他会话派发有完整上下文的任务；preset 支持 simple/review/chain；to_session=定向目标会话 session_tag（软警告——他会话认领不拒仅提示）。 |
| `bus_claim(task_id)` | 认领任务并查看已有产物。 |
| `bus_progress(task_id, summary?, artifact_ref?, files_touched?, status?)` | 每个子步骤汇报并续租；收单先估按正文的两拍报建议流程执行。 |
| `bus_complete(task_id, result_ref, summary?)` | 交付已落盘产物并收尾任务。 |
| `bus_fail(task_id, reason)` | 说明无法完成的原因并收尾。 |
| `bus_cancel(task_id, reason?)` | 取消自己委派的任务。 |
| `bus_checkin(seat, workspace?, session_id?, acting?, takeover?)` | 点卯报到并登记项目当值。 |
| `bus_checkout(tag?)` | 挂印离场并释放自己的当值。 |
| `bus_seats()` | 查看席位名录。 |
| `bus_lease_table(task_id?, all_workspaces?)` | 查看在飞任务的租约状态。 |

## 条款正文与闸指针

- 条款唯一真源：`server/templates/skill-body.md`；`bus_status` 默认下发 brief，显式 `skill:"full"` 取完整正文。先改真源，再同步本文件首行版本标记。
- 章程权威卷：`docs/政事堂-日常章程-v1.md`。
- 使用流程与工作区接入：`docs/总线使用指南-框架与流程图-v1.md`。
- 检员和复核低频条款：`docs/sop/DETAIL.md`。
