// hookslog-worker.mjs — 验收 12⑤ 压测 worker：单进程以 HooksLog 写 N 行（seq 序号），供零丢行断言
// 用法：node_modules/.bin/tsx hookslog-worker.mjs <home> <writerId> <lines> <maxBytes>
import { HooksLog } from "../../server/src/store.js";

const [, , home, writerId, linesArg, maxBytesArg] = process.argv;
const lines = Number(linesArg ?? 1000);
const maxBytes = Number(maxBytesArg ?? 100 * 1024);
const hooks = new HooksLog(home, { maxBytes, keep: 3 });
for (let i = 1; i <= lines; i++) {
  hooks.append({
    ts: new Date().toISOString(),
    agent_id: writerId,
    event: "p1_signal",
    tool: "native",
    renewed: false,
    inject_bytes: 0,
    seq: i,
  });
}
console.log(`worker ${writerId} done: ${lines} lines`);
process.exit(0);
