#!/usr/bin/env node
// ledger-stats.mjs — 台账底数统计（只读探针）。
//
// 来历：外审《自主链拟案 v1》的底数没有复算路径（左相 t-0189 P2「复算脚本须入 tools/」），
// 且外审旧临时脚本有一处口径错——**未水合外置载荷**：终态行 payload 外置时 result_ref／summary
// 读成空，于是「回执指针悬空 47/88」「空回执 42/77」两个数都失真。本脚本 [E][F] 两节同时印
// 「台账行口径」与「旧口径（只读内联 payload）」，两数之差就是那处错的量。
//
// 读面：各工作区 .agent-bus/{events.jsonl,ledger.jsonl}＋events/ 外置载荷＋payload-digests.jsonl。
// 只读、不连总线、不占端口、不写任何文件；可随时跑，不影响在跑的总线与测试矩阵。
//
// 用法：
//   node tools/ledger-stats.mjs                              # 全部已注册工作区
//   node tools/ledger-stats.mjs --roots D:/a,D:/b           # 指定工作区根（逗号分隔）
//   node tools/ledger-stats.mjs --until 2026-11-23T09:00:00Z  # 只算该时刻（含）前建出的单
//     ⚠ --until 只对 [F]/[A] 这类不读载荷的节可复现历史；[B]/[H] 等读载荷的节随七日载荷 GC 衰减
//       （外置载荷每小时清一轮、超 7 天删；建单删前固化意图头 200 字进 payload-digests.jsonl），
//       重放历史快照须配合载荷尚在盘上的时点——同一条命令隔天重跑数会变小（外审判读卷六③）。
//   node tools/ledger-stats.mjs --home <dir>                # 换总线家目录（同 AGENT_BUS_HOME）
//
// 纪律：每节先印「口径」一行。数字对不上，先对口径，再对时点。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const argv = process.argv.slice(2);
const argOf = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const home = argOf("--home") ?? process.env.AGENT_BUS_HOME ?? path.join(os.homedir(), ".agent-bus");
const untilMs = argOf("--until") ? Date.parse(argOf("--until")) : NaN;
const sinceMs = argOf("--since") ? Date.parse(argOf("--since")) : NaN;

let roots = argOf("--roots")?.split(",").map((s) => s.trim()).filter(Boolean);
if (!roots) {
  try { roots = (JSON.parse(fs.readFileSync(path.join(home, "workspaces.json"), "utf8")).workspaces ?? []).map((w) => String(w.root ?? "")); } catch { roots = []; }
}

const TERMINALS = new Set(["task.completed", "task.failed", "task.cancelled", "task.expired"]);
// 回报唤醒判据同源集（batch 2b）：wake-core filter.js 的 REPORT_TERMINAL_EVENTS 减去 task.claimed，
// 面板/桥「链主被终态回报叫醒」就是这几类行。此处不 import wake-core（tools/ 不连带 TS 构建），
// 直接落字面量并在测试里钉住与 filter.js 一致。
const REPORT_TERMINAL_EVENTS = new Set(["task.completed", "task.failed", "task.cancelled", "task.expired"]);
const RE = {
  probe: /probe/,
  review: /复核:|检单|复检|堂议|审单|反核|预审/,
  drill: /演练|靶单|测试|冒烟|drill/,
  proposal: /拟案|提案|立项/,
};
const VERDICT_HEAD = /^(【|\[)?(准|需修订|驳|驳回)/;

const readJsonl = (file) => {
  const out = [];
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    if (!line) continue;
    let e; try { e = JSON.parse(line); } catch { continue; }
    out.push(e);
  }
  return out;
};
const walk = (dir, out = []) => {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out); else out.push(p);
  }
  return out;
};
const num = (id) => Number(String(id).replace(/^t-/, ""));
const L = (s) => (s == null ? 0 : String(s).length);
const count = (arr, f) => { const m = {}; for (const r of arr) { const k = f(r); m[k] = (m[k] || 0) + 1; } return Object.entries(m).sort((a, b) => b[1] - a[1]); };
const q = (arr, p) => { if (!arr.length) return NaN; const s = arr.slice().sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };
const fmtS = (sec) => (Number.isNaN(sec) ? "-" : sec < 60 ? Math.round(sec) + "s" : sec < 3600 ? Math.round(sec / 60) + "min" : (sec / 3600).toFixed(1) + "h");
const pct = (n, d) => (d ? (100 * n / d).toFixed(1) + "%" : "-");
const cls = (intent) => { for (const k of ["probe", "review", "drill", "proposal"]) if (RE[k].test(intent)) return k; return intent.trim() === "" ? "lost" : "work"; };

// ── [L] 值守健康可查性纯函数（E 可查性小件，2026-11-30 常政裁并入排批；左相堂议实证：
//    值守圈内 p90 440s／桥 tick p90 240s·14% ≥120s——此前要人手 parse bridge.log，健康面
//    不能只看心跳 ts 在不在跳〔roundFails 同族课：活着≠活着且快〕）──────────────────
/** 唤醒时延统计：created→首个 claimed 配对差（毫秒数组→{n, p50s, p90s}；秒单位）。 */
export function latencyStats(gapMs) {
  const arr = gapMs.filter((x) => Number.isFinite(x) && x >= 0);
  return { n: arr.length, p50s: q(arr, 0.5) / 1000, p90s: q(arr, 0.9) / 1000 };
}
/** 桥 tick 间隔统计：ISO 时间戳行序数组→{n, p50s, p90s, over120Ratio}（间隔 >120s 占比）。 */
export function tickStats(isoLines) {
  const ts = isoLines.map((l) => Date.parse(String(l).match(/^(\d{4}-\d{2}-\d{2}T[\d:.]+Z)/)?.[1] ?? "")).filter(Number.isFinite);
  const gaps = [];
  for (let i = 1; i < ts.length; i++) gaps.push(ts[i] - ts[i - 1]);
  const valid = gaps.filter((g) => g >= 0 && g < 3600_000); // 1h 上限滤桥重启大空洞
  const over = valid.filter((g) => g > 120_000).length;
  return { n: valid.length, p50s: q(valid, 0.5) / 1000, p90s: q(valid, 0.9) / 1000, over120Ratio: valid.length ? over / valid.length : NaN };
}

const units = [];
const ledgerRows = [];
const wsMeta = [];
const chainWake = new Map(); // [J] 唤醒账：label|owner -> {review, nudge}（T3 判读卷⑤落地 2026-11-25）
const wakeGaps = []; // [L] 唤醒时延配对差（ms，各工作区汇一池）
for (const root of roots) {
  const busDir = path.join(root, ".agent-bus");
  const evFile = path.join(busDir, "events.jsonl");
  if (!fs.existsSync(evFile)) continue;
  const label = path.basename(String(root).replace(/[\\/]+$/, "")) || root;
  const cache = new Map();
  const hydrate = (e) => {
    if (e.payload !== undefined && e.payload !== null) return e.payload;
    if (!e.payload_ref) return null;
    const p = path.join(busDir, String(e.payload_ref).split("\\").join("/"));
    if (!cache.has(p)) {
      let v = null;
      try { v = JSON.parse(fs.readFileSync(p, "utf8")); } catch { v = null; }
      if (v === null) {
        // #20 降级（t-0391 P2-3 做实）：载荷已七日 GC → 查固化摘要（terminal 行 summary_head/verdict/
        // result_ref）——[I] 节消息体量统计不再随 GC 归零（bb2c662 时仅落档未接血管，左相实测指正）。
        const dg = digestMap.get(String(e.event_id ?? ""));
        if (dg && dg.digest_type === "terminal" && dg.summary_head) {
          v = { summary: String(dg.summary_head), ...(dg.verdict ? { verdict: dg.verdict } : {}), ...(dg.result_ref ? { result_ref: dg.result_ref } : {}), _digestDegraded: true };
        }
      }
      cache.set(p, v);
    }
    return cache.get(p);
  };
  const events = readJsonl(evFile);
  // 固化摘要图（六③修法 1；#20 扩展 2026-12-01 常政批御史卷·左相 t-0391 P2-3 指正）：建单载荷被
  // 七日 GC 后降级恢复——created 用 intent_head；完成/进度载荷自 #20 起删前也固化（digest_type:
  // "terminal"，summary_head＋verdict＋result_ref）——[I] 节统计据此止血（旧口径「这一类救不了」作废）。
  // join 键＝event_id（台账行 payload_ref → events/e*.json 文件名），无需 task_id。
  const digestFile = [path.join(busDir, "events", "payload-digests.jsonl"), path.join(busDir, "payload-digests.jsonl")].find((p) => fs.existsSync(p));
  const digestMap = new Map(digestFile ? readJsonl(digestFile).filter((r) => r && r.event_id).map((r) => [String(r.event_id), r]) : []);
  // [J] 唤醒账收集（量尺「每链 ≤2」是 per-chain 口径）。修 2b 后口径＝「链主被唤醒面」：
  //   代建/催办（created: payload.to == owner，两子列互斥）＋ 终态回报（terminal: payload.delegator == owner，
  //   即 wake-core 的 reportHit，packages/wake-core/src/filter.js:34-38 同源）。
  // 键位两层异形（左相互评 P2-1 实锚）：事件行顶层是嵌套 chain 对象（e.chain.root_id），payload 内是
  // 扁平 chain_root——取数须两层各取其位，混用即恒空表。
  // 批 2b 三修（拟案 §3.3 逐条）：①补 reportHit 列（旧码完全不数终态回报，t-0214 链真值 2 报 0 的
  // 唯一成因）；②owner 缺时沿 root 反查同链**任一**有 owner 的行，不再整条丢弃（旧码只给 root 留
  // 回落，owner 无对应回落，催办单 payload 根本没 owner 字段 → t-0217/t-0219 被静默跳过）；反查不到的
  // 计数告警而非静默 continue（静默正是③被②遮住的原因）；③nudge 行不再双计（旧码同时进 review 与
  // nudge，一次唤醒算两次）。
  const chainRows = []; // 先全量收集，供 owner 沿 root 反查
  // [L] 唤醒时延采集：task.created→同 task_id 首个 task.claimed 的差（全体单口径，不筛链；
  //  events 行 ts 是 ISO 字符串非数字——Date.parse 后配对，直取 Number.isFinite 恒 false＝空表）
  const createdMs = new Map();
  for (const e of events) {
    if (!e || typeof e.task_id !== "string") continue;
    const t = Date.parse(e.ts);
    if (!Number.isFinite(t)) continue;
    if (e.kind === "task.created") createdMs.set(e.task_id, t);
    else if (e.kind === "task.claimed" && createdMs.has(e.task_id)) {
      wakeGaps.push(t - createdMs.get(e.task_id));
      createdMs.delete(e.task_id); // 首个 claimed 即配对（重领不再计）
    }
  }
  for (const e of events) {
    if (!e || e.kind !== "task.created") continue;
    const p = hydrate(e) ?? {};
    const root = e.chain?.root_id ?? p.chain_root ?? "";
    if (!root) continue;
    // 旧码限定 agent_id==="system"（代建/催办皆 system），但**链根建单是委派方自己发的**（zc-demo），
    // owner 反查恰恰要靠它——故收全量，owner 取值按同一优先级。
    const owner = e.chain_owner ?? e.chain?.owner_agent ?? p.chain_owner ?? p.chain?.owner_agent ?? "";
    chainRows.push({ e, p, root, owner });
  }
  const ownerByRoot = new Map(); // root -> owner（同链任一有 owner 的行，链根建单必带）
  for (const r of chainRows) if (r.owner && !ownerByRoot.has(r.root)) ownerByRoot.set(r.root, r.owner);
  const taskChain = new Map(); // task_id -> {root, owner}（终态回报行沿此归链）
  for (const r of chainRows) {
    taskChain.set(r.e.task_id, { root: r.root, owner: r.owner || ownerByRoot.get(r.root) || "" });
  }
  let chainOwnerMissing = 0; // 反查不到 owner 的建单数（告警，不静默）
  for (const { e, p, root, owner: ownerRaw } of chainRows) {
    const owner = ownerRaw || ownerByRoot.get(root) || "";
    if (!owner) { chainOwnerMissing += 1; continue; }
    const key = label + "|" + root;
    if (!chainWake.has(key)) chainWake.set(key, { owner, review: 0, nudge: 0, report: 0 });
    if (p.to === owner) {
      // 互斥拆分：催办单只进 nudge，不进 review（旧码双计）
      if (p.nudge) chainWake.get(key).nudge += 1;
      else chainWake.get(key).review += 1;
    }
  }
  // ①终态回报唤醒链主（reportHit 同源判据）：delegator==owner 的四终态行
  for (const e of events) {
    if (!e || !REPORT_TERMINAL_EVENTS.has(e.kind)) continue;
    const p = hydrate(e) ?? {};
    if (typeof p.delegator !== "string" || p.delegator === "") continue;
    const info = taskChain.get(e.task_id); // 沿建单记录的 root 归链
    if (!info) continue;
    if (p.delegator !== info.owner) continue;
    const key = label + "|" + info.root;
    if (!chainWake.has(key)) chainWake.set(key, { owner: info.owner, review: 0, nudge: 0, report: 0 });
    chainWake.get(key).report += 1;
  }
  const per = new Map();
  for (const e of events) {
    if (!e || typeof e.kind !== "string" || !e.task_id) continue;
    if (!per.has(e.task_id)) per.set(e.task_id, []);
    per.get(e.task_id).push(e);
  }
  for (const [id, evs] of per) {
    const s = evs.slice().sort((a, b) => a.seq - b.seq);
    const creates = s.filter((x) => x.kind === "task.created");
    for (let i = 0; i < creates.length; i++) {
      const c = creates[i];
      const nextC = creates[i + 1];
      const slice = s.filter((e) => e.seq >= c.seq && (!nextC || e.seq < nextC.seq));
      const cp = hydrate(c) || {};
      let intent = String(cp.intent ?? "");
      let degraded = false;
      if (intent === "" && c.payload_ref !== undefined) {
        const dg = digestMap.get(String(c.event_id ?? ""));
        if (dg && dg.intent_head) { intent = String(dg.intent_head); degraded = true; } // 载荷已 GC：意图降级为固化摘要头（≤200 字）
      }
      const claims = slice.filter((x) => x.kind === "task.claimed");
      const terms = slice.filter((x) => TERMINALS.has(x.kind));
      units.push({
        ws: label, id, n: num(id), seq: c.seq, ms: Date.parse(c.ts), ts: c.ts, by: c.agent_id, to: String(cp.to ?? ""),
        depth: typeof cp.depth === "number" ? cp.depth : 0, parent: cp.parent_id ? String(cp.parent_id) : "", tier: cp.review_tier ? String(cp.review_tier) : "",
        kind: cls(intent), intentChars: L(intent), ext: c.payload === undefined || c.payload === null, degraded,
        claimMs: claims.length ? Date.parse(claims[0].ts) : null, who: claims.length ? claims[0].agent_id : "",
        termMs: terms.length ? Date.parse(terms[terms.length - 1].ts) : null, term: terms.length ? terms[terms.length - 1].kind.slice(5) : "OPEN",
        progChars: slice.filter((x) => x.kind === "task.progress").reduce((a, x) => a + L((hydrate(x) || {}).summary), 0),
        doneChars: slice.filter((x) => x.kind === "task.completed").reduce((a, x) => a + L((hydrate(x) || {}).summary), 0),
        doneExt: slice.some((x) => x.kind === "task.completed" && (x.payload === undefined || x.payload === null)),
        doneText: (() => { const d = slice.filter((x) => x.kind === "task.completed"); return d.length ? String((hydrate(d[d.length - 1]) || {}).summary ?? "") : ""; })(),
      });
    }
  }
  for (const r of readJsonl(path.join(busDir, "ledger.jsonl"))) {
    if (!r || !r.task_id) continue;
    ledgerRows.push({ ws: label, root, task_id: r.task_id, terminal: String(r.terminal ?? ""), result_ref: r.result_ref === undefined ? undefined : String(r.result_ref), summary: r.summary === undefined ? "" : String(r.summary), at: r.at });
  }
  // payload_ref 缺失（G）与固化摘要
  let refTotal = 0, refMissing = 0, refMissingCreated = 0;
  for (const e of events) {
    if (!e.payload_ref) continue;
    refTotal += 1;
    const p = path.join(busDir, String(e.payload_ref).split("\\").join("/"));
    if (!fs.existsSync(p)) { refMissing += 1; if (e.kind === "task.created") refMissingCreated += 1; }
  }
  wsMeta.push({ label, root, events: events.length, refTotal, refMissing, refMissingCreated, digests: digestMap.size });
}

const inWindow = (u) => (!Number.isFinite(sinceMs) || u.ms >= sinceMs) && (!Number.isFinite(untilMs) || u.ms <= untilMs);
const all = units.slice().sort((a, b) => a.ms - b.ms || a.n - b.n);
const real = all.filter((u) => u.kind !== "probe" && inWindow(u));
const kindByTask = new Map(); // 同号多单时：任一为复核类即记复核类
for (const u of all) { const k = u.ws + "|" + u.id; if (!kindByTask.has(k) || u.kind === "review") kindByTask.set(k, u.kind); }
const archiveIndex = new Map(); // 目录 → 文件名集（小写 basename）；不存在也缓存空集防重复探测
const dirNames = (dir) => {
  const key = dir ?? "";
  if (!archiveIndex.has(key)) archiveIndex.set(key, dir && fs.existsSync(dir) ? new Set(walk(dir).map((p) => path.basename(p).toLowerCase())) : new Set());
  return archiveIndex.get(key);
};
const archiveDirOf = (refPath) => {
  const m = /[\\/]docs[\\/]/i.exec(refPath);
  if (!m) return null;
  return path.join(refPath.slice(0, m.index), "docs", "archive");
};

console.log(`ledger-stats  home=${home}  until=${Number.isFinite(untilMs) ? new Date(untilMs).toISOString() : "now"}  workspaces with ledger: ${wsMeta.length}`);
console.log(`classification: probe=${RE.probe} review=${RE.review} drill=${RE.drill} proposal=${RE.proposal} empty-intent=lost rest=work`);

console.log("\n[A] 规模｜口径：unit＝一条 task.created 行（同号多单按建单事件切开）；real＝剔除 probe 类且落在时间窗内");
console.log(`    created rows=${all.length}  distinct task ids=${new Set(all.map((u) => u.ws + "|" + u.id)).size}  probe=${all.filter((u) => u.kind === "probe").length}  real=${real.length}`);
console.log(`    意图降级恢复（载荷七日 GC 后按固化摘要头归类）=${real.filter((u) => u.degraded).length}  意图已无（首版直删/无摘要，归不了类）=${real.filter((u) => !u.degraded && u.intentChars === 0).length}——这两个数随清理推进单调变大（外审判读卷六③）`);
for (const [k, v] of count(real, (u) => u.ws)) console.log(`    ${k.padEnd(22)} real=${v}`);

console.log("\n[B] 自主度｜口径：建单方＝created 行 agent_id；深度＝payload.depth；流向＝建单方→payload.to（空＝广播/池）；执行者＝首次认领方");
for (const [k, v] of count(real, (u) => u.by)) console.log(`    建单方 ${k.padEnd(10)} ${String(v).padStart(4)}  ${pct(v, real.length)}`);
console.log(`    深度 0=${real.filter((u) => u.depth === 0).length} (${pct(real.filter((u) => u.depth === 0).length, real.length)})  1=${real.filter((u) => u.depth === 1).length}  2+=${real.filter((u) => u.depth >= 2).length}  挂 parent_id=${real.filter((u) => u.parent).length}`);
for (const [k, v] of count(real, (u) => u.by + "→" + (u.to || "(无)")).slice(0, 10)) console.log(`    流向 ${k.padEnd(24)} ${String(v).padStart(4)}  ${pct(v, real.length)}`);
for (const [k, v] of count(real, (u) => u.who || "(从未认领)")) console.log(`    执行 ${k.padEnd(14)} ${String(v).padStart(4)}  ${pct(v, real.length)}`);

const gaps = [];
for (const ws of [...new Set(real.map((u) => u.ws))]) {
  const arr = real.filter((u) => u.ws === ws);
  for (const u of arr) {
    if (!u.termMs) continue;
    const nx = arr.filter((v) => v.ms > u.termMs).sort((a, b) => a.ms - b.ms)[0];
    if (nx && nx.ms - u.termMs < 24 * 3600e3) gaps.push((nx.ms - u.termMs) / 1000);
  }
}
console.log("\n[C] 环节间隔｜口径：某单终态时刻 → 同账下一单建出时刻，只取 24h 内；相邻两单未必有因果关系，且含真实返工时间＝只能当上限");
console.log(`    n=${gaps.length}  median=${fmtS(q(gaps, 0.5))}  p75=${fmtS(q(gaps, 0.75))}  p90=${fmtS(q(gaps, 0.9))}  ≤2min=${gaps.filter((g) => g <= 120).length} (${pct(gaps.filter((g) => g <= 120).length, gaps.length)})  ≤10min=${pct(gaps.filter((g) => g <= 600).length, gaps.length)}  >1h=${pct(gaps.filter((g) => g > 3600).length, gaps.length)}`);

console.log("\n[D] 认领耗时｜口径：建单时刻 → 首次 task.claimed 时刻；只计已认领的 real 单；never＝从未认领");
for (const ws of [...new Set(real.map((u) => u.ws))]) {
  const arr = real.filter((u) => u.ws === ws);
  const lat = arr.filter((u) => u.claimMs !== null).map((u) => (u.claimMs - u.ms) / 1000);
  console.log(`    ${ws.padEnd(22)} n=${arr.length} claimed=${lat.length} never=${arr.length - lat.length}  p50=${fmtS(q(lat, 0.5))} p75=${fmtS(q(lat, 0.75))} p90=${fmtS(q(lat, 0.9))} p95=${fmtS(q(lat, 0.95))}  ≤2min=${pct(lat.filter((x) => x <= 120).length, lat.length)} ≤5min=${pct(lat.filter((x) => x <= 300).length, lat.length)} ≤10min=${pct(lat.filter((x) => x <= 600).length, lat.length)}`);
}
{
  const lat = real.filter((u) => u.claimMs !== null).map((u) => (u.claimMs - u.ms) / 1000);
  console.log(`    ${"ALL".padEnd(22)} claimed=${lat.length}  p50=${fmtS(q(lat, 0.5))} p75=${fmtS(q(lat, 0.75))} p90=${fmtS(q(lat, 0.9))} p95=${fmtS(q(lat, 0.95))} p99=${fmtS(q(lat, 0.99))}`);
}

console.log("\n[E] 回执｜口径：台账 completed 行（ledger.jsonl，summary 留 80B）；空＝缺 summary 或全空白；复核类见分类正则");
const doneRows = ledgerRows.filter((r) => r.terminal === "completed" && real.some((u) => u.ws === r.ws && u.id === r.task_id));
const doneReal = real.filter((u) => u.term === "completed");
const emptyRows = doneRows.filter((r) => r.summary.trim() === "");
console.log(`    real 已完成单=${doneReal.length}  台账行=${doneRows.length}  空回执=${emptyRows.length} (${pct(emptyRows.length, doneRows.length)})`);
for (const k of ["review", "work", "proposal", "drill"]) {
  const dr = doneRows.filter((r) => kindByTask.get(r.ws + "|" + r.task_id) === k);
  if (dr.length) console.log(`    ${k.padEnd(9)} 已完成=${String(dr.length).padStart(3)}  空回执=${String(dr.filter((r) => r.summary.trim() === "").length).padStart(3)}  非空但不以裁决词打头=${dr.filter((r) => r.summary.trim() !== "" && !VERDICT_HEAD.test(r.summary.trim())).length}`);
}
console.log(`    旧口径对照（外审 v1 附录两个数的来历）：只读内联 payload 时看得见的完成行＝${doneReal.filter((u) => !u.doneExt).length}，其中摘要为空＝${doneReal.filter((u) => !u.doneExt && u.doneChars === 0).length}；另有完成行 payload 外置＝${doneReal.filter((u) => u.doneExt).length}（旧脚本整行漏读），其中水合后摘要非空＝${doneReal.filter((u) => u.doneExt && u.doneChars > 0).length}`);
{
  const rvDone = real.filter((u) => u.kind === "review" && u.term === "completed");
  const REV = /须改|驳|需修订|阻断|退回|打回/;
  const PASS = /准|通过|全验通|收官|无返工|全过|可收/;
  const headOf = (u) => (ledgerRows.find((r) => r.ws === u.ws && r.task_id === u.id && r.terminal === "completed")?.summary ?? u.doneText).trim();
  const tally = { "打头·需修订或驳": 0, "打头·准": 0, "非打头·含需修订或驳": 0, "非打头·含准或通过": 0, "全文无裁决词": 0 };
  let revAny = 0, passAny = 0;
  for (const u of rvDone) {
    const t = u.doneText.trim();
    const head = headOf(u);
    const rev = REV.test(t), pass = PASS.test(t);
    if (rev) revAny += 1;
    if (pass) passAny += 1;
    if (VERDICT_HEAD.test(head)) tally[/^(【|\[)?(需修订|驳|驳回)/.test(head) ? "打头·需修订或驳" : "打头·准"] += 1;
    else if (rev) tally["非打头·含需修订或驳"] += 1;
    else if (pass) tally["非打头·含准或通过"] += 1;
    else tally["全文无裁决词"] += 1;
  }
  console.log(`    复核类已完成回执的裁决可读性（n=${rvDone.length}，全文＝水合后 summary；「含」为字面匹配，粗口径）：${Object.entries(tally).map(([k, v]) => `${k}=${v}`).join("  ")}`);
  console.log(`    合计：全文含需修订或驳=${revAny} (${pct(revAny, rvDone.length)})  全文含准或通过=${passAny} (${pct(passAny, rvDone.length)})`);
}

console.log("\n[F] result_ref 完整性｜口径：台账终态行 result_ref；原位在＝路径直指文件（相对路径按所属工作区根解析）；挪位可寻＝原位不在但 指针仓 archive／主仓 docs 根／主仓 archive 有同名文件（外审判读卷六②修法 1 口径）；无处可寻＝都不在。按台账行／去重任务／去重路径三列");
{
  const refs = ledgerRows.filter((r) => r.result_ref !== undefined && real.some((u) => u.ws === r.ws && u.id === r.task_id));
  const stat = (arr) => {
    let ok = 0, okArch = 0, moved = 0, missing = 0;
    for (const r of arr) {
      let p = String(r.result_ref).split("\\").join("/");
      if (!path.isAbsolute(p)) p = path.join(r.root ?? "", p); // 相对路径按仓根解析（t-0166 形态）
      if (fs.existsSync(p) && fs.statSync(p).isFile()) { ok += 1; if (/[\\/]docs[\\/]archive[\\/]/.test(p)) okArch += 1; continue; }
      const base = path.basename(p).toLowerCase();
      const root = r.root ?? "";
      // 挪位可寻：指针所在仓 archive → 主仓 docs 根同名 → 主仓 archive 同名（解析根＝主仓——t-0195/0200 指针在 b0/b1 残树，文件在主仓）
      const hit = [archiveDirOf(p), path.join(root, "docs"), path.join(root, "docs", "archive")].some((d) => { if (!d) return false; const s = dirNames(d); return s.has(base); });
      if (hit) moved += 1; else missing += 1;
    }
    return { ok, okArch, moved, missing };
  };
  const uniqTask = [...new Map(refs.map((r) => [r.ws + "|" + r.task_id, r])).values()];
  const uniqPath = [...new Set(refs.map((r) => r.result_ref))].map((p) => ({ ws: refs.find((r) => r.result_ref === p).ws, result_ref: p }));
  const s1 = stat(refs), s2 = stat(uniqTask), s3 = stat(uniqPath);
  console.log(`    台账行   n=${refs.length}  原位在=${s1.ok}（其中已指 archive=${s1.okArch}）  归档可寻=${s1.moved}  无处可寻=${s1.missing}  悬空=${s1.moved + s1.missing}`);
  console.log(`    去重任务 n=${uniqTask.length}  原位在=${s2.ok}（其中已指 archive=${s2.okArch}）  归档可寻=${s2.moved}  无处可寻=${s2.missing}  悬空=${s2.moved + s2.missing} (${pct(s2.moved + s2.missing, uniqTask.length)})`);
  console.log(`    去重路径 n=${uniqPath.length}  原位在=${s3.ok}（其中已指 archive=${s3.okArch}）  归档可寻=${s3.moved}  无处可寻=${s3.missing}  悬空=${s3.moved + s3.missing}`);
  for (const ws of [...new Set(refs.map((r) => r.ws))]) { const s = stat(uniqTask.filter((r) => r.ws === ws)); console.log(`    ${ws.padEnd(22)} 去重任务=${String(s.ok + s.moved + s.missing).padStart(3)}  原位在=${String(s.ok).padStart(3)}  归档可寻=${String(s.moved).padStart(3)}  无处可寻=${s.missing}`); }
  for (const r of uniqTask.filter((x) => stat([x]).missing === 1)) console.log(`    无处可寻：${r.ws} ${r.task_id} → ${r.result_ref}`);
}

console.log("\n[G] payload_ref 缺失｜口径：events.jsonl 中带 payload_ref 的行，其外置文件不在盘上；与 [F] 是两个指针、两种修法");
for (const w of wsMeta) console.log(`    ${w.label.padEnd(22)} events=${w.events}  外置引用=${w.refTotal}  文件缺失=${w.refMissing}（其中建单行=${w.refMissingCreated}）  固化摘要条数=${w.digests}`);

console.log("\n[H] 复核类与 review_tier｜口径：复核类＝意图匹配分类正则；tier＝payload.review_tier");
{
  const rv = real.filter((u) => u.kind === "review");
  console.log(`    复核类=${rv.length}  带 tier=${rv.filter((u) => u.tier).length}  不带=${rv.filter((u) => !u.tier).length}`);
  for (const [k, v] of count(real.filter((u) => u.tier), (u) => u.tier + " / " + u.kind)) console.log(`    带 tier 的单：${k.padEnd(20)} ${v}`);
  for (const [k, v] of count(rv.filter((u) => !u.tier), (u) => "执行=" + (u.who || "-"))) console.log(`    复核类不带 tier：${k.padEnd(24)} ${v}`);
  const late = rv.filter((u) => !u.tier && u.ts >= "2026-11-20");
  console.log(`    复核类不带 tier 且建于 2026-11-20 及之后：${late.length}（执行方：${count(late, (u) => u.who || "-").map(([k, v]) => `${k}×${v}`).join("、") || "-"}）——这些单现行闸下是凭池席 tag 认领的，tier 不是它们的判据`);
}

console.log("\n[I] 消息体量｜口径：字符数；意图＝created payload.intent（水合后）；进度＝task.progress summary 合计；回执＝task.completed summary 全文");
console.log(`    意图 total=${real.reduce((a, u) => a + u.intentChars, 0)} avg=${Math.round(real.reduce((a, u) => a + u.intentChars, 0) / Math.max(1, real.length))}  进度 total=${real.reduce((a, u) => a + u.progChars, 0)}  回执 total=${real.reduce((a, u) => a + u.doneChars, 0)}`);

console.log("\n[J] 唤醒账（T3 判读卷⑤落地 2026-11-25；批 2b 修 2026-11-29）｜口径：按链（chain_root）分组，链主被唤醒面＝「代建发回（created 且 to==链主，非催办）＋催办（nudge）＋终态回报（四终态且 delegator==链主，reportHit 同源）」三列互斥合计；量尺＝每链 ≤2（v4:48 资源账按唤醒次数记、:206 批 3 放量闸）。空表＝观测窗内无链活动");
{
  let any = false;
  for (const [key, v] of chainWake) {
    const total = v.review + v.nudge + v.report;
    any = true;
    const root = key.split("|")[1];
    console.log(`    链 ${root.padEnd(10)} 链主=${v.owner.padEnd(10)} 代建发回=${v.review}  催办=${v.nudge}  终态回报=${v.report}  合计=${total}${total > 2 ? `  ⚠ 超 ≤2 量尺` : ``}`);
  }
  if (!any) console.log("    （无链内代建/催办记录）");
}

console.log("\n[K] 席位成本月报（t-0310 落地 2026-11-27）｜口径：keyrouter usage_daily 按 substr(date,1,7)×gateway_key_id 聚合（月×key）；席位＝KEY_SEAT_MAP 映射（FD 共用＝未分摊近似，映射凭据候常政校正）；token 三列 prompt/completion/cache_read；cost=0 印「价目未补/免费额度」警示；opencode 席流量不入账（gw-fake-k 假 key＝覆盖缺口）；每月末行＝总线台账月单量并排（建单方口径，两栏分印勿混算）");
{
  const krDb = argOf("--kr-db") ?? path.join(os.homedir(), ".keyrouter", "keyrouter.db");
  if (!fs.existsSync(krDb)) {
    console.log("    （keyrouter.db 不在——[K] 跳过：需 ~/.keyrouter/keyrouter.db 只读）");
  } else {
    try {
      const { DatabaseSync } = await import("node:sqlite");
      const db = new DatabaseSync(krDb, { readOnly: true });
      // key→席位映射表（甲卷动手清单 2：3 行手维护，增删时点记变更；FD 共用＝未分摊）。
      // 2026-11-30 实锚（keyrouter.db usage_daily 全历史）：13=OX 仅 2026-08/09 有量、17=work_free 仅
      // 2026-09 有量——两 key 10 月起停用；18=FD 2026-10 起现役主力（11 月 42.3 亿 tokens 主流量）。
      // 原挂账「席位候填」销：停用 key 如实标注即可，无需常政填席名（FD 语义候常政注，一行即改）。
      const KEY_SEAT_MAP = { 13: "OX（历史 key，2026-10 起停用）", 17: "work_free（历史 key，2026-10 起停用）", 18: "FD（现役主力，多方共用＝未分摊）", 0: "（无 key 归属）" };
      const rows = db.prepare("SELECT substr(date,1,7) ym, gateway_key_id gk, sum(prompt_tokens) p, sum(completion_tokens) c, sum(cache_read_tokens) cr, sum(cost) cost, sum(requests) req FROM usage_daily GROUP BY ym, gateway_key_id ORDER BY ym DESC, gk LIMIT 24").all();
      // 台账月单量（建单方口径，与 [B] 同源）
      const monthly = new Map();
      for (const u of real) {
        const ym = new Date(u.ms).toISOString().slice(0, 7);
        monthly.set(`${ym}|${u.by}`, (monthly.get(`${ym}|${u.by}`) ?? 0) + 1);
      }
      const byYm = new Map();
      for (const r of rows) { if (!byYm.has(r.ym)) byYm.set(r.ym, []); byYm.get(r.ym).push(r); }
      let anyK = false;
      for (const [ym, list] of [...byYm].slice(0, 6)) {
        anyK = true;
        console.log(`    ${ym}：`);
        for (const r of list) {
          const seat = KEY_SEAT_MAP[r.gk] ?? `key#${r.gk}（未映射）`;
          const costNote = Number(r.cost) === 0 ? "  ⚠ cost=0（价目未补/免费额度）" : `  cost=$${Number(r.cost).toFixed(4)}`;
          console.log(`      ${String(seat).padEnd(26)} req=${r.req}  prompt=${r.p}  completion=${r.c}  cache_read=${r.cr}${costNote}`);
        }
        const ledgerSide = [...monthly].filter(([k]) => k.startsWith(ym)).map(([k, n]) => `${k.split("|")[1]}×${n}`).join("  ");
        console.log(`      台账月单量（建单方口径）：${ledgerSide || "-"}`);
      }
      console.log("    覆盖缺口：opencode 席（gw-fake-k 假 key）流量不入 keyrouter 账——月报非全量口径；FD 单 key 多方共用＝映射是近似分摊非精确归因");
      if (!anyK) console.log("    （usage_daily 空）");
      db.close();
    } catch (e) {
      console.log(`    （[K] 读库失败：${e.message}——跳过）`);
    }
  }
}

// ── [L] 值守健康可查性（E 可查性小件：唤醒时延分位＋桥 tick 分位——左相堂议实证圈内
//    p90 440s／桥 tick p90 240s·14% ≥120s；此节让它一条命令可查，勿只看心跳跳不跳）──
{
  const lat = latencyStats(wakeGaps);
  console.log(`\n[L] 值守健康（唤醒时延 created→首 claimed：n=${lat.n}  p50=${fmtS(lat.p50s)}  p90=${fmtS(lat.p90s)}）`);
  const bridgeLog = process.env.BRIDGE_LOG ?? path.join(os.homedir(), ".dsh", "agent-bus-bridge", "bridge.log");
  try {
    const raw = fs.readFileSync(bridgeLog, "utf8");
    const t = tickStats(raw.split("\n"));
    console.log(`    桥 tick（${bridgeLog.replace(/\\/g, "/")}）：n=${t.n}  p50=${fmtS(t.p50s)}  p90=${fmtS(t.p90s)}  >120s 占比=${pct(t.over120Ratio * 100, 100)}`);
    if (t.p90s > 180) console.log("    ⚠ 桥 tick p90 超 3min——调度漂移可见（阈值：p90>180s 值得看）；值守器 60s 轮为独立兜底面");
  } catch {
    console.log("    桥 tick：bridge.log 不可达（bridge 从未跑过/路径异构）——跳过（BRIDGE_LOG 可覆盖路径）");
  }
  if (lat.p90s > 300) console.log("    ⚠ 唤醒 p90 超 5min——看值守器/桥投递面（staleness 先查 duty sid 现役性）");
}
