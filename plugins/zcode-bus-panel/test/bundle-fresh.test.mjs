// bundle-fresh.test.mjs — 漂移哨兵：dist 产物必须与当前源码一致。
// 桥 filter/scan、cue 模板（templates/cue-总线唤醒.md）、server/panel 源码任一改动而未重新
// npm run build → 本测试红（build.mjs --check 逐字节比对）。
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const r = spawnSync(process.execPath, [path.join(here, "..", "panel", "build.mjs"), "--check"], {
  encoding: "utf8",
  timeout: 60_000,
});
const out = (r.stdout ?? "") + (r.stderr ?? "");
// 条件 skip（acc-16 P2-c 先例）：build.mjs 依赖 esbuild——开源快照不带 node_modules，
// 缺依赖时 skip 可见而非红（现役有依赖照常真跑，行为不变；B 收口 2026-11-30）。
if (out.includes("Cannot find package 'esbuild'")) {
  console.log("\n◌ SKIP  bundle 漂移哨兵：esbuild 未安装（开源快照态属预期；装机后 npm run build 即恢复真跑）");
  process.exit(0);
}
console.log(out.trim());
if (r.status !== 0) {
  console.error("\nFAIL  dist 产物过期（构建→安装流程：cd plugins/zcode-bus-panel/panel && npm run build）");
  process.exit(1);
}
console.log("\nPASS  bundle 漂移哨兵绿");
