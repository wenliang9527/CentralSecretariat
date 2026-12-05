// derive.js — agent-bus 面板派生层（P2）门面。
//
// 纯函数，零 IO：只吃 events 数组，吐视图与断言。不做任何文件读写、
// 不调用总线、不持状态。所有输入必须由 reader.js 提供（单一实现约束，§6.4）。
//
// 对应方案条款：
//   §5.1 V1 任务树 / V3 封驳链 / V4 覆奏双检 / V5 心跳体检 / V6 起居注
//   §5.2 五条纪律断言 A1–A5
//   §5.3 静音观察模式（A1/A4 出 S1，只统计不告警、不计健康度）
//
// 抽件版（2026-12-04 外审批拆分件③·右相自营，行为零变化＝字面搬运＋门面再出口；
// 本文件原 1137 行按域拆六件，公共出口面**原名单保全**——snapshot.js 与双测试卷零改动）：
//   常量与事件分类 → derive/core.js；标记文法与委托分级 → derive/intent.js；
//   V1 任务树 → derive/task-tree.js；§5.2 断言＋V3/V4/V5 → derive/assertions.js；
//   V7 值房＋V6 起居注 → derive/court.js；汇总快照＋投影＋纪律红绿灯 → derive/snapshot-core.js。

export {
  TERMINAL,
  ASSERTION_MODE,
  ASSERTION_META,
  LIMITS,
  SIGNAL_KINDS,
  isBusinessEvent,
  countEvents,
} from "./derive/core.js";
export {
  TANG_PREFIX_SRC,
  TASK_LEVELS,
  LEVEL_RE,
  isHandoffIntent,
  parseTaskLevel,
  deriveLevelStats,
  isDualCheck,
} from "./derive/intent.js";
export { deriveTasks, buildTree, flattenTree } from "./derive/task-tree.js";
export {
  runAssertions,
  healthOf,
  canFlipToAlarm,
  deriveSealRejections,
  deriveDualCheck,
  deriveHeartbeat,
} from "./derive/assertions.js";
export { PRESENCE, deriveCourt, groupCourt, deriveChronicle } from "./derive/court.js";
export { deriveSnapshot, derivePollution, deriveTaskDetail, deriveDiscipline } from "./derive/snapshot-core.js";
