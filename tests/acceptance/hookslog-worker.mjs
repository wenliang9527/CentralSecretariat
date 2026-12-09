// hookslog-worker.mjs — 验收 12⑤ 压测 worker：单进程以 HooksLog 写 N 行（seq 序号），供零丢行断言
// 用法：node_modules/.bin/tsx hookslog-worker.mjs <home> <writerId> <lines> <maxBytes>
import { HooksLog } from "../../server/src/store.js";

const [, , home, writerId, linesArg, maxBytesArg] = process.argv;
const lines = Number(linesArg ?? 1000);
const maxBytes = Number(maxBytesArg ?? 100 * 1024);
const hooks = new HooksLog(home, { maxBytes, keep: 3 });
// 分 10 拍写、拍间歇 50ms（12-09 CI 2 核 ubuntu 实锚）：无间歇时三 worker 各自爆发，快 writer
// 的全部行可整体滚出保留窗（keep:3 只留最新 3 段）——「三个 writer 都有保留行」沦为调度运气。
// 分拍后三 writer 全程同窗，末拍必落最新段＝断言结构成立；零丢行/零重复的并发写压测面不变。
const CHUNK = Math.ceil(lines / 10);
for (let c = 0, i = 1; c < 10; c++) {
  const end = Math.min(lines, i + CHUNK - 1);
  for (; i <= end; i++) {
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
  if (i <= lines) await new Promise((r) => setTimeout(r, 50));
}
console.log(`worker ${writerId} done: ${lines} lines`);
process.exit(0);
