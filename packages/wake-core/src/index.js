// index.js — wake-core 对外唯一出口（P2 结构批单核化，t-0122 御批拟案 v2）。
// 守门纪律：本包 dependencies/peerDependencies 全空；src/** 禁 import fs 与任何 plugins/server 路径
// （test/gate.test.mjs 逐条断言——「结构不可能」而非文档纪律）。
export * from "./filter.js";
export * from "./scanWithReports.js";
export * from "./shapes.js";
