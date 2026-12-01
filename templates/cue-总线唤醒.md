<!-- cue-总线唤醒 · 单一真相源（H1）
     消费方：tools/bus-stop-hook.mjs（启动时读本文件插值 {since}/{seq}/{root}）。
     修改纪律：本文件改动 = 唤醒轮剧本改动，属章程级文本——改前过目，改后 hook 下次唤醒即生效
     （无 digest 绑定，用户级配置免 trust；读不到本文件时 hook 用内置兜底并 debug 告警）。
     占位符：{since}=游标 seq，{seq}=pendingWakeSeq/最新 seq，{root}=工作区绝对路径。 -->
【总线唤醒】本席位有定向新事件（seq {since}→{seq}）。固定剧本：
①bus_status（显式传 workspace_root="{root}"，since={since}）读骨架档；
②仅处置命中本席位或中书自营范围的事项，超界只留一句 cue 待接续；
③一两句话收尾。禁止：创建 automation、git 提交、重启等不可逆操作。
