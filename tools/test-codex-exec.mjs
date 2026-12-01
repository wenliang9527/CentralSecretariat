// test-codex-exec.mjs — codex exec 备胎纯函数回归（t-0354，常政 11-29 御裁「2 准实施」；挂矩阵）。
// 先例 test-mimo-exec.mjs extract 法：源码单真源抽纯函数 eval（签名漂移即红）＋源码面结构性锚。
// 咬住四面：buildCodexExecCmdline 两形态参数数组（resume 无 -s/-C 实锚差／新会话带 -s workspace-write
// ＋-C）／parseCodexExecOut 终态判定（turn.completed＋thread_id 抽取）／触发判据（fallback 函数在位）
// ／禁集（shell:true、execSync——t-0340 三席同款纪律防回归）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BUS_WATCH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "bus-watch.mjs");
const src = readFileSync(BUS_WATCH, "utf8");

function extract(name) {
  const m = src.match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`));
  if (!m) throw new Error(`bus-watch.mjs 里找不到 function ${name}——签名漂移？`);
  return m[0];
}
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."); // 与 bus-watch.mjs:62 同算
const factory = new Function("REPO", `${extract("buildCodexExecCmdline")}\n${extract("parseCodexExecOut")}\nreturn { buildCodexExecCmdline, parseCodexExecOut };`);
const { buildCodexExecCmdline, parseCodexExecOut } = factory(REPO);

test("buildCodexExecCmdline·resume 形态：exec resume <thread> ＋--json/-o，**无 -s/-C**（0.168.0 resume 选项面实锚）", () => {
  const args = buildCodexExecCmdline("node.exe", "01a2263a-8283-7b42-84dd-665266e9e4ce", "C:/hs/codex-exec-t.last.txt", "D:/ws", "cue text");
  assert.ok(Array.isArray(args), "须返回参数数组（非单串）——参数数组纪律同 mimo 先例");
  assert.deepEqual(args.slice(0, 4), ["node.exe", "exec", "resume", "01a2263a-8283-7b42-84dd-665266e9e4ce"]);
  assert.equal(args.indexOf("-s"), -1, "resume 形态禁 -s（子命令无此选项，硬传即参数错——实考据锚）");
  assert.equal(args.indexOf("-C"), -1, "resume 形态禁 -C（同上）");
  assert.ok(args.includes("--skip-git-repo-check"), "--skip-git-repo-check 在");
  assert.deepEqual(args.slice(args.indexOf("--json"), args.indexOf("--json") + 2), ["--json", "-o"]);
  assert.equal(args[args.indexOf("-o") + 1], "C:/hs/codex-exec-t.last.txt");
  assert.equal(args.at(-1), "cue text", "prompt 收尾（exec resume [SESSION_ID] [PROMPT]）");
  assert.ok(!args.includes("--ephemeral"), "--ephemeral 禁用（回执靠会话历史对账）");
});

test("buildCodexExecCmdline·新会话形态：exec ＋-s workspace-write ＋-C 锚工作区（执行面收紧）", () => {
  const args = buildCodexExecCmdline("node.exe", null, "C:/hs/codex-exec-new.last.txt", "<工作区根>/x", "cue text");
  assert.deepEqual(args.slice(0, 2), ["node.exe", "exec"]);
  assert.deepEqual(args.slice(2, 4), ["-s", "workspace-write"], "新会话形态带 -s workspace-write（沙箱收紧，无头态不 bypass）");
  assert.deepEqual(args.slice(4, 6), ["-C", "<工作区根>/x"]);
  assert.ok(!args.includes("--dangerously-bypass-approvals-and-sandbox"), "禁 bypass（执行面收紧④）");
  assert.ok(!args.includes("--dangerously-bypass-hook-trust"), "禁 bypass-hook-trust（同上）");
  assert.ok(!args.includes("--ephemeral"), "禁 ephemeral");
  assert.equal(args.at(-1), "cue text");
});

test("buildCodexExecCmdline·新会话 wsDir=null（SEATS codex 行现役形态）：-C 兜 REPO 非 null（右相 t-0354 检 P1 代修锚）", () => {
  // 病根实锚：Windows spawn 把 null 转字面量 "null"（echo 实锚 `A -C null B`）→ codex -C null 目录
  // 不存在必败 → pending 重投死循环。SEATS codex 行 ws:null——现役新会话形态必走此形态。
  const args = buildCodexExecCmdline("node.exe", null, "C:/hs/o.txt", null, "cue");
  const i = args.indexOf("-C");
  assert.notEqual(i, -1, "-C 在位");
  assert.equal(args[i + 1], REPO, "wsDir=null 时兜 REPO（仓库根）——不得为 null/字面量 \"null\"");
});

test("buildCodexExecCmdline：threadId 注入字符也只是普通参数（纵深同 MIMO_SID_RE 课）", () => {
  const evil = 'abc" & calc & "x';
  const args = buildCodexExecCmdline("node.exe", evil, "C:/hs/o.txt", "D:/ws", "cue");
  assert.equal(args[3], evil, "threadId 逐字进数组位——spawn 层转义，无 shell 语义拼接");
});

test("parseCodexExecOut：exit 0＋turn.completed 双条件＋thread_id 抽取", () => {
  const good = '{"type":"thread.started","thread_id":"01a2263a-8283-7b42-84dd-665266e9e4ce"}\n{"type":"turn.completed","usage":{"output_tokens":7}}';
  const r = parseCodexExecOut(0, good);
  assert.deepEqual(r, { ok: true, threadId: "01a2263a-8283-7b42-84dd-665266e9e4ce", detail: "exit=0 turn.completed" });
  const r1 = parseCodexExecOut(0, '{"type":"thread.started","thread_id":"x"}');
  assert.equal(r1.ok, false);
  assert.match(r1.detail, /无 turn\.completed 终态/);
  const r2 = parseCodexExecOut(1, good);
  assert.equal(r2.ok, false);
  assert.match(r2.detail, /exit=1/);
  const r3 = parseCodexExecOut(0, "");
  assert.equal(r3.ok, false);
  assert.equal(r3.threadId, null);
});

test("触发判据与回执校验在源码面（结构性锚）", () => {
  assert.match(src, /discoverCodexFallback/, "discover 兜底（throw→null 转 exec）在位");
  assert.match(src, /deliverCodexOrExec/, "deliver 分流（null→exec 新会话／queue 失败→exec resume）在位");
  assert.match(src, /deliver: deliverCodexOrExec/, "席位表已换装");
  assert.match(src, /writerHeld[\s\S]{0,120}不 exec resume/, "writerHeld 不并发语义在位（并发写竞争防）");
  assert.match(src, /回执双源不一致/, "-o 文件×thread.started 一致性校验在位");
  assert.match(src, /codex-exec-help-hash/, "版本漂移 hash 探测留痕在位");
  assert.match(src, /sessions 不存在/, "不可恢复错（CODEX_HOME 缺）仍照旧 throw 的分界在位");
});

test("禁集：代码行无 shell:true／无 execSync（t-0340 三席同款纪律防回归）", () => {
  const codeLines = src.split("\n").filter((l) => !/^\s*\/\//.test(l) && !l.trim().startsWith("*"));
  assert.ok(codeLines.every((l) => !/shell:\s*true/.test(l)), "代码行无 shell:true");
  assert.ok(codeLines.every((l) => !/\bexecSync\s*\(/.test(l)), "代码行无 execSync（隐式 shell 同禁）");
});

// ---------- t-0359 queue 幂等闸（2026-11-30 真单实弹抓的洪水缺口：writerHeld 半自动形态下
// 未消费即每轮重投入队一份同文，实测 16 分钟积 15 份）----------
const factoryQ = new Function(`${extract("codexQueueSeqAnchor")}\n${extract("codexQueueHit")}\nreturn { codexQueueSeqAnchor, codexQueueHit };`);
const { codexQueueSeqAnchor, codexQueueHit } = factoryQ();

test("codexQueueSeqAnchor：cue 首行 seq 锚抽取；无锚（非事件类投递）→ null 降级照投", () => {
  assert.equal(codexQueueSeqAnchor("【总线唤醒·值守器自动注入】codex-demo 有定向新事件（seq 2694→2694），定向单：t-0359。"), "2694");
  assert.equal(codexQueueSeqAnchor("无 seq 锚的普通提示文本"), null);
  assert.equal(codexQueueSeqAnchor(undefined), null);
  assert.equal(codexQueueSeqAnchor(""), null);
});

test("codexQueueHit：同 thread 队列行含本批 seq → 命中份数；异 seq → 0；无锚 → null", () => {
  const rows = ["（seq 2694→2694），定向单：t-0359。", "（seq 2694→2694）——重投同文", "（seq 2154→2154），定向单：t-0295。"];
  assert.equal(codexQueueHit(rows, "2694"), 2, "同 seq 积压份数如实报");
  assert.equal(codexQueueHit(rows, "3123"), 0, "异 seq 不挡新单");
  assert.equal(codexQueueHit(rows, null), null);
  assert.equal(codexQueueHit([null, 42, {}], "2694"), 0, "非字符串行安全跳过");
});

test("幂等闸结构性锚：deliverCodex 首行查重＋防重跳过不入队＋降级三面（t-0359）", () => {
  assert.match(src, /nodeSqlite = await import\("node:sqlite"\)/, "node:sqlite try-import 在位（缺模块降级，值守器不因它起不来）");
  assert.match(src, /async function deliverCodex\(seat, threadId, cue\) \{\s*\n\s*const queued = await codexQueueAlreadyQueued\(threadId, cue\);/, "deliverCodex 首行查重闸在位（spawn 之前）");
  assert.match(src, /queue 防重：同 seq 已在队列 \$\{queued\} 份未消费，本轮跳过入队/, "防重跳过文案在位（不入队）");
  assert.match(src, /catch \{ return null; \} \/\/ 锁超时\/schema 漂移 → 降级照投/, "IO 失败降级照投在位（宁重投不丢单）");
  assert.match(src, /readOnly: true/, "队列只读打开（WAL 读不与桌面端写互斥）");
  assert.match(src, /全局查重（不限 thread/, "全局查重在位（discover 漂移换 thread 不得绕过——01a21210 续弹锚）");
  assert.ok(!/SELECT payload_json FROM queued_items WHERE thread_id/.test(src), "禁按 thread 过滤查重（换位绕过面已封）");
});

test("queue 投递失败白名单前置锚（t-0359 续弹：01a21210 误注记已入队实锚 2026-11-30）", () => {
  // 失败输出实锚（假 thread probe）：failed to queue session message: ... no rollout found —— 含 "queue"
  // 字样躲过 exit 闸，且 writerHeld 正则匹配 could not resume →误报已入队。白名单必须在 writerHeld 之前。
  const wm = src.match(/const queueFailed = ([\s\S]*?);\s*\n\s*if \(queueFailed\)/);
  assert.ok(wm, "queueFailed 白名单判定在位");
  for (const frag of ["failed to queue", "thread\\/queue\\/add failed", "no rollout found", "failed to read thread"]) {
    assert.ok(wm[1].includes(frag), `失败字样缺：${frag}（假 thread probe 实锚形态）`);
  }
  const failPos = src.indexOf("if (queueFailed)");
  const heldPos = src.indexOf("const writerHeld = /could not resume|active writer/");
  assert.ok(failPos !== -1 && heldPos !== -1 && failPos < heldPos, "失败白名单必须先于 writerHeld 判定（否则误报复犯）");
  assert.match(src, /codex queue 投递失败（thread 不可用）/, "失败 throw 文案在位（→ exec resume 备胎接手，投递不丢单）");
});
