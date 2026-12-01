// bus-stop-hook.mjs — M2-zcode 唤醒环（规格：《docs/总线唤醒-zcode侧方案-v1.md》v2 附录 B）
//
// 角色链：turn 结束 → zcode 宿主跑本 hook（Stop 事件）→ 读总线账本做定向判定 →
//   有指向本席的新事件 ⇒ stdout block（cue 注入下一轮）⇒ 唤醒轮 bus_status 消费 ⇒
//   principals.cursor 前移 ⇒ 下次收轮对账放行（闭环，见方案 §2）。
//
// 纪律：
//   · 只读 ~/.agent-bus 与 <workspace>/.agent-bus；写仅 ~/.agent-bus/hook-state/（H6）；
//   · 判据三重抑制 S1 自产 / S2 幽灵 / S3 payload.to 定向（H2，取代 v1「名册过滤即唤醒」）；
//   · 复用桥 filter/scan 模块（H5 单一真相源；桥改接口则本 hook 测试红＝漂移哨兵）；
//   · fail-open：任何异常静默放行＋debug 留痕（H7）——漏唤醒有值守 30min 兜底；
//   · server 红线不破：server/ 零改动（H5）。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hydrate } from "../plugins/dsh-agent-bus-bridge/src/scan.js";
import { TARGET, classify } from "../plugins/dsh-agent-bus-bridge/src/filter.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOME = process.env.AGENT_BUS_HOME || path.join(os.homedir(), ".agent-bus");
const HOOK_STATE = path.join(HOME, "hook-state");
const DEBUG_LOG = path.join(HOOK_STATE, "debug.log");
const DEBUG_MAX_BYTES = 64 * 1024; // H8：64KB×2 轮转
const CUE_TEMPLATE_PATH = path.join(REPO, "templates", "cue-总线唤醒.md"); // H1 单一真相源
const TAIL_BYTES = 64 * 1024; // 附录 B 第 6 步：只读末 64KB
const TAIL_MAX_LINES = 200;

const CUE_FALLBACK =
  "【总线唤醒】本席位有定向新事件（seq {since}→{seq}）。固定剧本：\n" +
  "①bus_status（显式传 workspace_root=\"{root}\"，since={since}）读骨架档；\n" +
  "②仅处置命中本席位或中书自营范围的事项，超界只留一句 cue 待接续；\n" +
  "③一两句话收尾。禁止：创建 automation、git 提交、重启等不可逆操作。";

// ---------- debug（H8：常开；自身失败绝不影响主流程） ----------
function debug(fields) {
  try {
    fs.mkdirSync(HOOK_STATE, { recursive: true });
    try {
      if (fs.statSync(DEBUG_LOG).size > DEBUG_MAX_BYTES) {
        try { fs.rmSync(DEBUG_LOG + ".1", { force: true }); } catch {}
        fs.renameSync(DEBUG_LOG, DEBUG_LOG + ".1");
      }
    } catch {}
    fs.appendFileSync(DEBUG_LOG, JSON.stringify({ ts: new Date().toISOString(), ...fields }) + "\n");
  } catch {}
}

function allow() { process.exit(0); }
// stdout 必须同步写：spawn/管道下 process.stdout.write 是异步的，process.exit 会砍掉缓冲（丢 block）
function out(obj) { fs.writeSync(1, JSON.stringify(obj)); }
function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return undefined; }
}

// ---------- stdin（字段双写已源码勘定，§1#6） ----------
let input = {};
try { input = JSON.parse(fs.readFileSync(0, "utf8")); } catch { /* 空/坏 stdin → 全默认放行 */ }
const t0 = Date.now();
const eventName = input.hook_event_name ?? input.hookEventName;
const sid = input.session_id ?? input.sessionId;
const stopHookActive = !!(input.stop_hook_active ?? input.stopHookActive);

// ---------- 0/1/2 ----------
debug({ phase: "start", event: eventName ?? null, sid: sid ?? null, stopHookActive, cwd: input.cwd ?? null });
if (eventName !== "Stop") allow();
if (typeof sid !== "string" || sid === "") { debug({ phase: "no-sid", verdict: "allow" }); allow(); }

// ---------- 3. duty 路由（会话换 sid 未跟上 → debug 三项比对，H8） ----------
const duty = readJson(path.join(HOME, "duty.json"));
const dutyRows = duty && Array.isArray(duty.duty) ? duty.duty : [];
const entry = dutyRows.find((d) => String(d?.session_id ?? "").toLowerCase() === sid.toLowerCase());
if (!entry) {
  debug({ phase: "route-miss", verdict: "allow", sid, dutyRows: dutyRows.length, dutySids: dutyRows.map((d) => d?.session_id ?? null).slice(0, 8) });
  allow();
}
const me = String(entry.agent_id ?? "");
const root = String(entry.workspace ?? "");
if (me === "" || root === "") { debug({ phase: "bad-entry", verdict: "allow", me, root }); allow(); }

// ---------- 锚点：principals.cursor（对账消费者，本机实锤字段形态） ----------
const principals = readJson(path.join(HOME, "principals.json"));
const minePrincipal = principals && Array.isArray(principals.principals)
  ? principals.principals.find((p) => p?.agent_id === me)
  : undefined;
const principalCursor = minePrincipal && Number.isFinite(minePrincipal.cursor) ? minePrincipal.cursor : 0;

// ---------- 账本与游标 ----------
const busDir = path.join(root, ".agent-bus");
const ledger = path.join(busDir, "events.jsonl");
const cursorPath = path.join(HOOK_STATE, `${sid}.json`);
const cursorPrev = readJson(cursorPath);

function readLedgerMaxSeqAndRows() {
  // 全量读仅首装初始化用；常规路径走 readTail。
  const text = fs.readFileSync(ledger, "utf8");
  let max = 0;
  const rows = [];
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const row = JSON.parse(line);
      rows.push(row);
      if (Number.isFinite(row.seq) && row.seq > max) max = row.seq;
    } catch { /* 坏行跳过（append-only 台账尾行可能残缺） */ }
  }
  return { max, rows };
}

function readTailRows() {
  // 附录 B 第 6 步：只读末 64KB，切完整行，至多 200 行。
  let text = "";
  try {
    const fd = fs.openSync(ledger, "r");
    try {
      const st = fs.fstatSync(fd);
      const start = Math.max(0, st.size - TAIL_BYTES);
      const len = st.size - start;
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, start);
      text = buf.toString("utf8");
    } finally { fs.closeSync(fd); }
  } catch (e) {
    debug({ phase: "ledger-read-fail", verdict: "allow", err: String(e) });
    allow();
  }
  const nl = text.lastIndexOf("\n");
  if (nl >= 0) text = text.slice(0, nl); // 丢残行
  const rows = [];
  let max = 0;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const row = JSON.parse(line);
      rows.push(row);
      if (Number.isFinite(row.seq) && row.seq > max) max = row.seq;
    } catch { /* 坏行跳过 */ }
  }
  return { rows: rows.slice(-TAIL_MAX_LINES), max };
}

function writeCursorFile(obj) {
  // temp+rename 原子写；返回是否成功（H7：失败由调用方放行留痕）。
  try {
    fs.mkdirSync(HOOK_STATE, { recursive: true });
    const tmp = cursorPath + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(obj));
    fs.renameSync(tmp, cursorPath);
    return true;
  } catch (e) {
    debug({ phase: "cursor-write-fail", err: String(e) });
    return false;
  }
}

// ---------- cue（H1：模板单一真相源，读不到用兜底＋debug） ----------
function buildCue(since, seq) {
  let tpl = null;
  try { tpl = fs.readFileSync(CUE_TEMPLATE_PATH, "utf8"); } catch { debug({ phase: "cue-template-missing", path: CUE_TEMPLATE_PATH }); }
  const body = (tpl ?? CUE_FALLBACK).replace(/<!--[\s\S]*?-->/g, "").trim(); // 剥说明注释，只留 cue 正文
  const raw = body === "" ? CUE_FALLBACK : body;
  const cue = raw
    .replaceAll("{since}", String(since))
    .replaceAll("{seq}", String(seq))
    .replaceAll("{root}", root);
  // suppressOutput=false：让 cue 在宿主 UI 可见（dsh 桥注入有可见气泡，zcode 侧对齐；
  // 若宿主契约不支持显示则静默注入，行为不变——两者都满足 H1 指针纪律）
  return { decision: "block", suppressOutput: false, reason: cue };
}

// ---------- S2 名册（seats ∪ principals ∪ pools ∪ system） ----------
function loadRoster() {
  const set = new Set(["system"]);
  const seats = readJson(path.join(HOME, "seats.json"));
  if (seats && Array.isArray(seats.seats)) for (const s of seats.seats) if (typeof s?.agent_id === "string") set.add(s.agent_id);
  if (principals && Array.isArray(principals.principals)) for (const p of principals.principals) if (typeof p?.agent_id === "string") set.add(p.agent_id);
  try {
    const poolDir = path.join(HOME, "identity-pools");
    for (const f of fs.readdirSync(poolDir)) {
      if (!f.endsWith(".json")) continue;
      const pool = readJson(path.join(poolDir, f));
      const stack = [pool];
      while (stack.length) {
        const v = stack.pop();
        if (v === null || typeof v !== "object") continue;
        if (Array.isArray(v)) { stack.push(...v); continue; }
        for (const [k, vv] of Object.entries(v)) {
          if ((k === "agent_id" || k === "occupant") && typeof vv === "string" && vv !== "") set.add(vv);
          else if (vv !== null && typeof vv === "object") stack.push(vv);
        }
      }
    }
  } catch { /* 无池目录 → 跳过 */ }
  return set;
}

// ---------- 判定一行：返回 'hit'|'skip'（含抑制原因） ----------
function judgeRow(row, roster) {
  if (row.agent_id === me) return { verdict: "skip", why: "S1-self" };
  if (!roster.has(row.agent_id)) return { verdict: "skip", why: "S2-ghost" };
  if (row.kind !== "task.created") return { verdict: "skip", why: "not-created" };
  const { event, payloadState } = hydrate(busDir, row);
  if (payloadState === "unavailable") return { verdict: "unresolved", seq: row.seq, taskId: row.task_id ?? null };
  const cls = classify(event, me);
  if (cls === TARGET.hit) return { verdict: "hit", seq: row.seq, taskId: row.task_id ?? null };
  if (cls === TARGET.unresolved) return { verdict: "unresolved", seq: row.seq, taskId: row.task_id ?? null };
  return { verdict: "skip", why: `S3-${cls}` };
}

// ---------- 4/5/6/7/8/9/10 ----------
try {
  if (cursorPrev !== undefined) {
    // ===== 常规路径 =====
    const mainSeq = Number.isFinite(cursorPrev.seq) ? cursorPrev.seq : 0;
    const pending = Number.isFinite(cursorPrev.pendingWakeSeq) ? cursorPrev.pendingWakeSeq : null;

    // 4. 对账（先于一切新事件判定）
    if (pending !== null) {
      if (principalCursor >= pending) {
        // 上次 cue 已被 bus_status 消费 → 清 pending，主游标推进至三者最大（t-00xx 尾款一行修：
        // 旧码只取 max(mainSeq, pending) 漏 principalCursor——办完单后 bus_status 又拉过更高水位，
        // 本地 seq 落后 → 下轮把「自己刚消费过的回执行」当新事件再咬一次（自愈收敛但每次多一轮空转））
        const cleared = { seq: Math.max(mainSeq, pending, principalCursor), pendingWakeSeq: null };
        debug({ phase: "reconcile", verdict: "consumed", pending, principalCursor, newMainSeq: cleared.seq });
        if (!writeCursorFile(cleared)) { debug({ phase: "reconcile-write-fail", verdict: "allow" }); allow(); }
        cursorPrev.seq = cleared.seq;
        cursorPrev.pendingWakeSeq = null;
      } else {
        // 上次 cue 未消费 → 重投一次（同一 cue 刷新区间；不推进游标；宿主 3 连上限兜底）
        debug({ phase: "reconcile", verdict: "requeue", pending, principalCursor, stopHookActive });
        out(buildCue(mainSeq, pending));
        debug({ phase: "block", verdict: "requeue", since: mainSeq, seq: pending, ms: Date.now() - t0 });
        allow();
      }
    }

    // 6. 尾部增量
    const mainSeq2 = Number.isFinite(cursorPrev.seq) ? cursorPrev.seq : 0;
    const { rows } = readTailRows();
    const newRows = rows.filter((r) => Number.isFinite(r.seq) && r.seq > mainSeq2);
    if (newRows.length === 0) {
      debug({ phase: "idle", verdict: "allow", mainSeq: mainSeq2, tailMax: rows.length ? rows[rows.length - 1].seq : null });
      allow();
    }

    // 7. 逐行判定（S1 自产 → S2 幽灵 → S3 定向）
    const roster = loadRoster();
    let hitCount = 0, unresolvedCount = 0, selfCount = 0, ghostCount = 0, otherCount = 0;
    let maxNewSeq = mainSeq2;
    for (const row of newRows) {
      if (Number.isFinite(row.seq) && row.seq > maxNewSeq) maxNewSeq = row.seq;
      const v = judgeRow(row, roster);
      if (v.verdict === "hit") hitCount += 1;
      else if (v.verdict === "unresolved") { unresolvedCount += 1; debug({ phase: "unresolved", seq: v.seq, taskId: v.taskId }); }
      else if (v.why === "S1-self") selfCount += 1;
      else if (v.why === "S2-ghost") ghostCount += 1;
      else otherCount += 1;
    }

    // 8. 唤醒集空 → 放行
    if (hitCount === 0) {
      debug({ phase: "no-hit", verdict: "allow", mainSeq: mainSeq2, maxNewSeq, hit: hitCount, self: selfCount, ghost: ghostCount, other: otherCount, unresolved: unresolvedCount, ms: Date.now() - t0 });
      allow();
    }

    // 9. 写 cursor（写失败 → 放行留痕，不 block——H7：重复唤醒烧护栏，漏唤醒有值守兜底）
    const next = { seq: maxNewSeq, pendingWakeSeq: maxNewSeq };
    if (!writeCursorFile(next)) { debug({ phase: "pre-block-write-fail", verdict: "allow", next }); allow(); }

    // 10. 一次 block 一条 cue 覆盖全量（永不逐事件）
    debug({ phase: "block", verdict: "wake", since: mainSeq2, seq: maxNewSeq, hit: hitCount, self: selfCount, ghost: ghostCount, other: otherCount, unresolved: unresolvedCount, ms: Date.now() - t0 });
    out(buildCue(mainSeq2, maxNewSeq));
    allow();
  } else {
    // ===== 首装初始化（不回放历史；另扫存量定向待办报一次） =====
    const { max, rows } = readLedgerMaxSeqAndRows();
    const roster = loadRoster();
    const openTaskIds = new Set();
    const doneTaskIds = new Set();
    const hits = [];
    for (const row of rows) {
      if (row.kind === "task.completed" || row.kind === "task.expired" || row.kind === "task.cancelled" || row.kind === "task.failed") {
        if (typeof row.task_id === "string") doneTaskIds.add(row.task_id);
        continue;
      }
      if (row.kind !== "task.created") continue;
      const v = judgeRow(row, roster);
      if (v.verdict === "hit" && typeof v.taskId === "string") { hits.push({ taskId: v.taskId, seq: v.seq }); openTaskIds.add(v.taskId); }
    }
    const stale = hits.filter((h) => !doneTaskIds.has(h.taskId));
    debug({ phase: "init", maxSeq: max, hitTotal: hits.length, staleTotal: stale.length, me, root });
    if (stale.length === 0) {
      if (!writeCursorFile({ seq: max, pendingWakeSeq: null })) { debug({ phase: "init-write-fail", verdict: "allow" }); allow(); }
      debug({ phase: "init-clean", verdict: "allow", mainSeq: max });
      allow();
    }
    const pendingSeq = Math.max(...stale.map((h) => h.seq));
    if (!writeCursorFile({ seq: max, pendingWakeSeq: pendingSeq })) { debug({ phase: "init-write-fail", verdict: "allow" }); allow(); }
    debug({ phase: "block", verdict: "init-stale", since: pendingSeq, seq: pendingSeq, stale: stale.length, ms: Date.now() - t0 });
    out(buildCue(pendingSeq, pendingSeq));
    allow();
  }
} catch (e) {
  // 异常语义（H7）：任何读盘/解析失败 → 静默放行＋debug 留痕
  debug({ phase: "fatal", verdict: "allow", err: String(e && e.stack ? e.stack : e) });
  allow();
}
