// test-bridge-dedup.mjs — 桥近窗投递查重纯函数回归（t-0365 双通道白醒轻量缓解，常政裁；挂矩阵）。
// 被测：bus-watch.mjs 三纯函数——bridgeWakeTaskAnchors（cue 抽任务号锚）／
// bridgeLogRecentHitRows（时间窗＋"taskId" 键值判命中）／bridgeRecentWakeHit 装配（降级 null）。
// 结构锚钉 processSeat 挂闸位置：必须在 writeCursor **之前**（先写游标再跳过＝seq 已推进＝窗过期
// 不补投＝单被吞），且 kimi 专属（其余出口不受闸）。
// 纯函数锚天然钉数据来源行（行里没 "taskId":"t-XXXX" 键值就不命中——变异恒真自证在此必红）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = fs.readFileSync(path.join(ROOT, "tools", "bus-watch.mjs"), "utf8");

// 从源码抽函数体（import bus-watch.mjs 会跑 main——直抽源码 eval 纯函数段，同 test-pool-ws-scope 复刻法）
function fnSrc(name) {
  const i = SRC.indexOf(`function ${name}(`);
  assert.ok(i >= 0, `源码含 function ${name}`);
  const end = SRC.indexOf("\n}", i);
  return SRC.slice(i, end + 2);
}
const bridgeWakeTaskAnchors = new Function(`return (${fnSrc("bridgeWakeTaskAnchors")})`)();
const NOW = Date.parse("2026-11-30T05:01:00Z");
const bridgeLogRecentHitRows = new Function(
  `const BRIDGE_DEDUP_WINDOW_MS = 10 * 60 * 1000; return (${fnSrc("bridgeLogRecentHitRows")});`
)();

const tickHit = '2026-11-30T05:00:16.672Z [agent-bus-bridge] tick {"kimi":{"delivered":[{"seq":2724,"taskId":"t-0365","trigger":"[总线桥][CentralSecretariat] 台账有新事件"}]}}';
const tickOld = '2026-11-30T04:20:16.672Z [agent-bus-bridge] tick {"kimi":{"delivered":[{"seq":2700,"taskId":"t-0358","trigger":"旧窗投递"}]}}';
const tickHeartbeat = "2026-11-30T05:00:43.554Z [agent-bus-bridge] 池心跳刷新：1 个池文件";
const tickDeferred = '2026-11-30T05:00:20.000Z [agent-bus-bridge] tick {"kimi":{"delivered":[],"deferred":[{"seq":2726,"taskId":"t-0366"}]}}';

test("①抽锚：cue 定向单抽全＋去重；无任务号 → 空数组（无锚不查）", () => {
  assert.deepEqual(bridgeWakeTaskAnchors("【总线唤醒】定向单：t-0365。固定剧本"), ["t-0365"]);
  assert.deepEqual(bridgeWakeTaskAnchors("定向单：t-0365、t-0366、t-0365"), ["t-0365", "t-0366"], "重复单去重");
  assert.deepEqual(bridgeWakeTaskAnchors("无定向单的纯事件批"), [], "无锚 → 空数组 → 调用方照投");
  assert.deepEqual(bridgeWakeTaskAnchors(""), []);
  assert.deepEqual(bridgeWakeTaskAnchors(null), []);
});

test("②窗内 delivered 行含 taskId 键值 → 命中；池心跳/tick 杂行不命中", () => {
  const hit = bridgeLogRecentHitRows([tickHit, tickHeartbeat, "无时间戳垃圾行"], ["t-0365"], NOW);
  assert.equal(hit.length, 1, "仅 tickHit 命中");
  assert.ok(hit[0].includes('"taskId":"t-0365"'));
  // 数据来源行钉死：行里没有 "taskId" 键值对就绝不命中（池心跳行即使窗内也是杂音）
  const noKey = bridgeLogRecentHitRows(["2026-11-30T05:00:30.000Z [agent-bus-bridge] tick lastSeq:2724 t-0365 裸提及"], ["t-0365"], NOW);
  assert.equal(noKey.length, 0, "裸任务号无 taskId 键值 → 不命中（只认投递面记录）");
});

test("③时间窗：窗外（>10min）同任务不命中；deferred 投递面记录也算已投痕迹", () => {
  assert.equal(bridgeLogRecentHitRows([tickOld], ["t-0358"], NOW).length, 0, "41 分钟前 → 超窗不命中（值守器补投兜底）");
  assert.equal(bridgeLogRecentHitRows([tickDeferred], ["t-0366"], NOW).length, 1, "deferred 数组同含 taskId 键值＝投递面痕迹（桥有节奏分批，暂避无害）");
  const future = '2026-11-30T05:00:59.000Z [agent-bus-bridge] tick {"kimi":{"delivered":[{"taskId":"t-0365"}]}}';
  assert.equal(bridgeLogRecentHitRows([future], ["t-0365"], NOW).length, 1);
});

test("④结构锚·挂闸顺序（正确性关键）：bridgeRecentWakeHit 调用必须在 writeCursor 之前", () => {
  const iHit = SRC.indexOf("bridgeRecentWakeHit(r.cue)");
  const iWrite = SRC.indexOf("writeCursor(ctx.cursorPath(seat), { ...r.cursor");
  assert.ok(iHit >= 0, "processSeat 挂闸调用在场");
  assert.ok(iWrite >= 0, "writeCursor 在场（形态＝r.cursor 展开＋pendingLastReplayMs 时间戳，退避门同款）");
  assert.ok(iHit < iWrite, "闸必须在 writeCursor 之前——先写游标再跳过＝seq 推进＝窗过期不补投＝吞单");
  const gateBlock = SRC.slice(SRC.indexOf("// 桥近窗查重（t-0365 轻量缓解）"), iWrite);
  assert.match(gateBlock, /seat\.kind === "kimi"/, "闸只挂 kimi 出口（其余投递面不受闸）");
  assert.match(gateBlock, /游标不动/, "暂避语义＝游标不动的注释在位");
});

test("⑤降级面：常量与降级 return null 分支在位（文件缺/读崩照投）", () => {
  assert.match(SRC, /const BRIDGE_LOG = path\.join\(os\.homedir\(\), "\.dsh", "agent-bus-bridge", "bridge\.log"\)/);
  assert.match(SRC, /catch \{ return null; \} \/\/ 文件缺\/读崩 → 降级照投/);
  assert.match(fnSrc("bridgeRecentWakeHit"), /if \(anchors\.length === 0\) return null;/, "无锚不查照投");
});
