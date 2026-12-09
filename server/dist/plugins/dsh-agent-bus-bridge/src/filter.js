// filter.js — 薄壳（P2 结构批单核化）：唤醒判定本体已收拢至 packages/wake-core（仓库相对路径直引——
// dsh 侧插件源码直发无 bundle，拟案 v2 §2.1 分列迁移表；本文件保持原 API 供 tick.js/index.js/
// idle.js/config.js 零改动引用。判定语义变更今后只改核一处；桥内不再持有唤醒判定逻辑副本。
// 【t-0138 L1 软项吸收 2026-11-21】本文件原有 isConclusiveDeath 副本（注释称「idle.js 消费」）——
// 实际 idle.js 自带同款实现且此处副本无人 import＝死代码，已删。探活域唯一权威实现＝src/idle.js
// （judgeDutyEntryCore ④／sweepPoolHeartbeats #4 两处消费同源）。
export {
  TARGET,
  classify,
  selectCandidates,
  trackTaskStatus,
  pendingVerdict,
  renderTriggers,
  renderMergedTrigger,
  TERMINAL_TASK_EVENTS,
} from "../../../packages/wake-core/src/index.js";
