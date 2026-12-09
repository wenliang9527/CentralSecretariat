# AGENTS.md 工作区模板

> 用法：复制到项目根目录并命名为 `AGENTS.md`。本文件提供总线纪律与简短点卯提示；维护规则见[工作区模板维护说明](https://github.com/wenliang9527/CentralSecretariat/blob/main/维护者指南-工作区模板.md（内部过程卷，不随开源快照）)。

# --- agent-bus begin ---
本目录接入了多 IDE 协作总线（MCP server 名 `agent-bus`）。遵守：

① 开始工作先调一次 `bus_status`，读返回里的骨架档 digest（有没有事、我持有什么）。**首次调用必须显式传 `workspace_root`＝项目根绝对路径（正斜杠；会话 cwd 在子目录时也传项目根——勿把子目录注册成工作区）**——不传且尚无已知工作区时会报「尚无已知工作区」错误。
② 必须读 `state_digest`：`holding` 列出你持有的任务；`delegated_updates` 报告委派结果（done/failed/expired/cancelled）。字段空时返回整体省略（无 `holding` 键＝名下无单，非报错）。**`holding` 只列已认领单；未认领的 ready 单判归属以定向 cue/`payload.to` 为准，勿以 holding 空推断非定向本席。**
③ 每完成一个子步骤用 `bus_progress` 汇报（几十字节，同时续约 600s 租约）——**认领任务后立即 progress 一次**（报预计耗时，起租）；预计静默超 5 分钟的（长审单/长文档），每 5 分钟续约一次（600s TTL 的安全余量，10 分钟是上限不是目标）。只调 IDE 原生工具的轮次不续约、不同步。
④ 【强制，非建议】任意总线工具即合规（骨架档/警报随每次总线工具结果附下）——无总线的纯 IDE 轮次收尾前，才补调一次 `bus_status` 同步消息、清警报。
⑤ 总线工具报连接失败 → 提示用户运行 `bus up`，勿连续重试；若报码不一致，本席未改 `server` 时勿自行 `restart` 共用总线，等他席提交或常政明旨。
# --- agent-bus end ---

## 点卯指引

1. 用户主动说“点卯”时，先用 `bus_status` 显式登记项目根，再列出可用席位并询问选择。
2. 用户确认席位后调用 `bus_checkin`；项目池席必须传 `workspace`，后续操作的 `as_tag` 使用池席名。
3. 报告点卯结果；用户说“挂印”或确认离场时，用 `bus_checkout` 释放当值。
