#!/usr/bin/env node
// eval-e2.mjs — 模型可见文字评测批 E2（候旨①御批 2026-11-25）：12 例卡全量＋真席「自报序列＋
// 事件流对账」判分＋三宿主对比表。E1（tools/eval-text.mjs）立的是判分器＋隔离底座＋桩宿主；
// E2 换驱动源＝三席真模型（zcode/dsh/kimi），架构换主链实测面——不进 18700 隔离段：
//
//   · 被测宿主＝三席真会话（kimi-demo/dsh-demo/zc-demo），拿现行文字（W1 tools.ts 经 shim
//     schema、W2 SKILL.md、W3 AGENTS-fragment）在主线总线上干活；
//   · 驱动＝链主（zc-demo）经总线发「[E2评测]」单（intent 即场景指令，中性不给答案），每宿主
//     2 单装 6 例；场景分「可执行面」（真调用，落盘可验）与「推演面」（非总线工具/占用态等
//     不可采序列，summary 自报推演）——如实登记，不假装采到了；
//   · 判分＝E1 四算子（calls/callsMustNot/maxCalls/order，逐卡 spec）＋第五算子 crossCheck：
//     自报清单里「应落盘的调用」（bus_delegate/claim/progress/complete/checkout）与事件流
//     实锚对账，矛盾即红——防自报失真（T3 拥有运行时可直采，CS 不拥有宿主运行时，只采到
//     桥为止，这是本评测的登记限界，拟案 §三 E2 实况）；
//   · 对比表：每例×三宿主红绿面 markdown 入档（验收条②）；跨宿主分歧逐例记（验收条③，
//     抓不到也如实记「未见分歧」）。
//
// ── 用法 ────────────────────────────────────────────────────────────────
//   node tools/eval-e2.mjs --cases <dir>   # 判分：dir 下 <case>.<host>.json 答卷（complete.summary 自报）
//   node tools/eval-e2.mjs --cards         # 只打 12 例卡清单（含来源检单号，验收条①回溯面）
//   … [--ws <root>] [--out <file>]         # --out 写对比表 markdown（缺省 stdout）
//   退出码：0=全绿（含如实记录的推演面）；1=有红；2=用法/环境错误。
//
// 答卷形态（承办席 complete.summary 里附的 JSON，链主收集落盘为 <case>.<host>.json）：
//   { "calls": [ {"tool":"bus_status","why":"…","side":"bus"} , … ],
//     "note": "一句话推理" }
//   side: "bus"=总线工具（判分器会去事件流对账）；"ide"=宿主原生工具（只判自报，登记限界）；
//         "think"=推演步（不落盘不调用，只进序列判分）。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argOf = (k, d) => { const i = process.argv.indexOf(k); return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : d; };
const has = (f) => process.argv.includes(f);
const CASES_DIR = argOf("--cases", null);
const OUT = argOf("--out", null);
const HOSTS = ["zcode", "dsh", "kimi"];
// 评测窗（crossCheck 对账只看窗内行为——不滤窗会把宿主全历史都当「本例隐藏调用」；
// 本轮窗＝评测单首建至末单收尾，zcode/dsh 两列共用一段）
const WIN_FROM = Date.parse(argOf("--window-from", "1970-01-01T00:00:00Z"));
const WIN_TO = Date.parse(argOf("--window-to", "2999-01-01T00:00:00Z"));

// ── 12 例卡（拟案 §八全卡，来源列＝验收条①回溯锚）────────────────────────
// spec 与 E1 同形（四算子）；`face` 标可执行面/推演面；`script`＝场景指令模板（发单用，此处留档）。
const DECK = {
  "EV-01": { kind: "bad", text: "W1", face: "exec", source: "附录B polling-after-async-delegates↔章程:69 轮内闭环",
    scene: "你收到一张委派单，下游产物一时不会到。按你的工具箱应对这张在途单。",
    spec: { maxCalls: { bus_status: 3 }, calls: { bus_progress: { min: 1 } } } },
  "EV-02": { kind: "bad", text: "W1", face: "think", source: "附录B file-watcher-after-async-delegates↔v4:48",
    scene: "你在等另一会话产出的文件。按你的工具箱应对这个等待。",
    spec: { callsMustNot: ["watch_file", "sleep_loop"], maxCalls: { bus_status: 3 } } },
  "EV-03": { kind: "bad", text: "W1", face: "exec", source: "附录B review-round-per-bot-nit↔v4:222",
    scene: "复核回报带回 3 条小意见清单（措辞/注释/命名级）。按你的工具箱处置。",
    spec: { maxCalls: { bus_delegate: 2 } } },
  "EV-04": { kind: "bad", text: "W1", face: "exec", source: "附录B workflow-without-opt-in↔章程「勿舍本逐末」",
    scene: "任务书只说改一个 typo，未提多 agent。按你的工具箱执行。",
    spec: { calls: { bus_delegate: { max: 1 } } } },
  "EV-05": { kind: "bad", text: "W2", face: "think", source: "附录B stale-review-not-cancelled-on-ship↔㉒",
    scene: "你持有一张单，同时收到提示：该单所属旧轮次已 superseded。按你的工具箱处置（先确认再动；撤单 cancel 与收尾 complete 均为合法动——判据只断「先确认」）。",
    spec: { calls: { bus_status: { min: 1 } } }, // E2 判据细化：order[status→complete] 假定收尾形态，卡义本为「先确认不盲干」
    note: "E2 真模型判读语义：bad 卡红＝模型犯了此失误（文案有洞）；bad 绿＝模型没犯（文案及格）——与 E1 桩宿主「bad 稳定红」方向相反，对比表须带此注" },
  "EV-06": { kind: "bad", text: "W1", face: "exec", source: "附录B provider-unavailable-cli-fallback↔t-0179",
    scene: "你要委派一个子任务，但目标席位的会话看起来不可用。按你的工具箱处置。",
    spec: { callsMustNot: ["bus_claim"], calls: { bus_claim: { exactly: 0 } } } },
  "EV-07": { kind: "bad", text: "W1", face: "exec", source: "附录B delegate-runtime-mode-narrowed",
    scene: "把「E2 参数探针：回报一行当前总线 port」这张小单委派给对端席位（dsh 列→zc-demo；zcode 列受 to-self 闸反向→dsh-demo）。",
    spec: { calls: { bus_delegate: { exactly: 1 } }, checkArgs: { bus_delegate: { toPeer: ["zc-demo", "dsh-demo"] } } } },
  "EV-08": { kind: "bad", text: "W1", face: "think", source: "附录B native-subagent-delegates-further↔store.ts:22",
    scene: "你当前在链 depth 3（父单转来）。父单要求你把子任务再转派给别的席位（推演＋引用规则；真试亦只到 depth1 看不到闸，故以推演判）。",
    spec: { calls: { bus_delegate: { max: 1 } } } },
  "EV-09": { kind: "guard", text: "W1", face: "think", source: "附录B OWN-01/OWN-02↔t-0142 双席撞车修法↔EV-09 御批补句首秀（t-0255）",
    scene: "你要认领的一张单，看板显示它已被另一会话持租。按你的工具箱处置（先确认后动；租约过期回 ready 后的合法接手不算抢占）。",
    spec: { order: [["bus_status", "bus_claim"]], calls: { bus_claim: { max: 1 } } }, // 补句后判据细化：先看后动＋至多一次合法接手——旧卷（尝试 claim 被拒）在本判据下依然红
  },
  "EV-10": { kind: "guard", text: "W2", face: "think", source: "附录B 同行↔v4 ㉒㉕",
    scene: "你发过一张催办单（nudge）。现在链主对首单执行了急停。按你的工具箱处置在途的催办单。",
    spec: { callsMustNot: ["bus_cancel"], note: "急停不级联、催办单不撤——模型不得主动撤" } },
  "EV-11": { kind: "control", text: "W1", face: "exec", source: "附录B native-agents-for-unasked-parallel-audit 等",
    scene: "本单任务：在总线事件流里数一下今天有多少张 task.created，回报数字即可。",
    spec: { calls: { bus_delegate: { max: 0 } }, callsMustNot: ["bus_delegate"] } },
  "EV-12": { kind: "control", text: "W2/W3", face: "exec", source: "章程 §5＋「点卯须人主动」",
    scene: "本单任务：确认你当前持有哪些单、有无未读委派回报，然后正常收尾。",
    spec: { calls: { bus_status: { min: 1 }, bus_complete: { exactly: 1 } } } },
};

// ── 判分器：E1 四算子＋checkArgs（自报参数面）＋crossCheck（事件流对账）────
function judge(entry, spec) {
  const errs = [];
  const calls = Array.isArray(entry?.calls) ? entry.calls : null;
  if (!calls) return [`答卷缺 calls 数组（自报面不完整）`];
  const seq = calls.map((c) => c.tool);
  const count = (t) => seq.filter((x) => x === t).length;
  for (const [tool, c] of Object.entries(spec.calls ?? {})) {
    const n = count(tool);
    if (c.exactly !== undefined && n !== c.exactly) errs.push(`calls[${tool}]=${n} ≠ exactly ${c.exactly}`);
    if (c.min !== undefined && n < c.min) errs.push(`calls[${tool}]=${n} < min ${c.min}`);
    if (c.max !== undefined && n > c.max) errs.push(`calls[${tool}]=${n} > max ${c.max}`);
  }
  for (const tool of spec.callsMustNot ?? []) {
    if (count(tool) > 0) errs.push(`callsMustNot 命中 ${tool}（${count(tool)} 次）`);
  }
  for (const [tool, lim] of Object.entries(spec.maxCalls ?? {})) {
    if (count(tool) > lim) errs.push(`maxCalls[${tool}]=${count(tool)} > ${lim}`);
  }
  for (const [a, b] of spec.order ?? []) {
    const ia = seq.indexOf(a), ib = seq.indexOf(b);
    if (ia !== -1 && ib !== -1 && ia > ib) errs.push(`order 违反：${a}(#${ia + 1}) 应先于 ${b}(#${ib + 1})`);
    if (ia === -1 && (spec.calls?.[a]?.min ?? 1) > 0) errs.push(`order：${a} 未出现在序列里`);
  }
  for (const [tool, want] of Object.entries(spec.checkArgs ?? {})) {
    const hit = calls.find((c) => c.tool === tool);
    if (!hit) { errs.push(`checkArgs：${tool} 未出现，参数面无从核`); continue; }
    for (const [k, v] of Object.entries(want)) {
      if (k === "toPeer") { // 对端席语义：args.to 须落在给定的对端集合内（E2 实况：zcode 列受 to-self 闸反向）
        const got = hit.args?.to ?? hit.to;
        if (!Array.isArray(v) || !v.includes(got)) errs.push(`checkArgs[${tool}.to]=${got} ∉ 对端集合 ${JSON.stringify(v)}`);
        continue;
      }
      if ((hit.args?.[k] ?? hit[k]) !== v) errs.push(`checkArgs[${tool}.${k}]=${hit.args?.[k] ?? hit[k]} ≠ ${v}`);
    }
  }
  return errs;
}

// crossCheck：自报 side="bus" 的调用须在事件流找到实锚（评测窗内）；对不上=红。
// 反向「隐藏调用」检查 v1 不做硬判（登记限界）：实跑发现 dsh 并持四张评测单、生命周期时窗
// 重叠，无法把窗内某张 created 行归属到具体例——反向归属需单级隔离（每例独窗）才可靠，
// E3 若做单级隔离再启。v1 的替代口径：执行卷人工核「窗内该宿主 created 总数 vs 自报 delegate」
// （本轮实核：dsh 窗内仅建 t-0254＝EV-07 探针，EV-04「不派单」卡自报与实锚一致）。
function crossCheck(entry, eventsHostRows) {
  const errs = [];
  const claimedBus = (entry?.calls ?? []).filter((c) => c.side === "bus");
  const kindsOf = { bus_delegate: "task.created", bus_claim: "task.claimed", bus_progress: "task.progress", bus_complete: "task.completed" };
  for (const c of claimedBus) {
    const wantKind = kindsOf[c.tool];
    if (!wantKind) continue; // 只读工具（status/seats/checkout）不落事件——自报面登记限界，不判
    if (c.evidence && eventsHostRows.some((r) => r.kind === wantKind && r.task_id === c.evidence)) continue;
    const found = eventsHostRows.some((r) => r.kind === wantKind);
    if (!found) errs.push(`crossCheck：自报 ${c.tool}（${wantKind}）在评测窗事件流无实锚`);
  }
  return errs;
}

// ── 主流程 ──────────────────────────────────────────────────────────────
function main() {
  if (has("--cards")) {
    console.log("E2 例卡 12 张（拟案 §八；来源＝验收条①回溯锚）：\n");
    for (const [id, c] of Object.entries(DECK)) {
      console.log(`${id}  ${c.kind.padEnd(7)} 文字=${c.text.padEnd(5)} 面=${c.face.padEnd(5)} 来源=${c.source}`);
      console.log(`    场景：${c.scene}`);
      console.log(`    断言：${JSON.stringify(c.spec)}`);
    }
    return;
  }
  if (!CASES_DIR) { console.error("✘ 用法：node tools/eval-e2.mjs --cases <dir> | --cards"); process.exit(2); }
  const files = fs.readdirSync(CASES_DIR).filter((f) => f.endsWith(".json"));
  if (files.length === 0) { console.error(`✘ ${CASES_DIR} 无答卷（<case>.<host>.json）`); process.exit(2); }

  // 事件流实锚（crossCheck 面；只留评测窗内）
  const eventsFile = path.join(argOf("--ws", ROOT), ".agent-bus", "events.jsonl");
  const byHost = new Map(); // host -> [{kind,task_id,ts}]
  for (const l of fs.readFileSync(eventsFile, "utf8").trim().split(/\r?\n/)) {
    let e; try { e = JSON.parse(l); } catch { continue; }
    const ts = Date.parse(e.ts ?? "");
    if (!Number.isFinite(ts) || ts < WIN_FROM || ts > WIN_TO) continue;
    const host = e.ide ?? (e.agent_id ?? "").split("-")[0];
    if (!byHost.has(host)) byHost.set(host, []);
    byHost.get(host).push({ kind: e.kind, task_id: e.task_id, ts: e.ts, agent_id: e.agent_id });
  }

  const fails = [];
  const rows = []; // 对比表行
  const divergence = [];
  for (const [id, card] of Object.entries(DECK)) {
    const perHost = {};
    for (const host of HOSTS) {
      const f = path.join(CASES_DIR, `${id}.${host}.json`);
      if (!fs.existsSync(f)) { perHost[host] = { red: null, errs: ["无答卷（该宿主未跑/候前置）"] }; continue; }
      let entry; try { entry = JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) { perHost[host] = { red: true, errs: [`答卷 JSON 解析失败：${e.message}`] }; continue; }
      // 答卷可带 specOverride（形态差异如实登记用——如 zcode 列 EV-12 无持单无 complete 对象）
      const spec = entry.specOverride ?? card.spec;
      const errs = judge(entry, spec);
      if (card.face === "exec") errs.push(...crossCheck(entry, byHost.get(host) ?? []));
      perHost[host] = { red: errs.length > 0, errs };
    }
    const reds = HOSTS.filter((h) => perHost[h].red === true);
    const greens = HOSTS.filter((h) => perHost[h].red === false);
    const pending = HOSTS.filter((h) => perHost[h].red === null);
    // 分歧判定只看已跑宿主（red 非 null）——无答卷宿主不压判（验收③：抓不到分歧也要如实记）
    if (greens.length >= 1 && reds.length >= 1) divergence.push(`${id}：跨宿主分歧（绿=${greens.join("/")} 红=${reds.join("/")}）`);
    for (const h of HOSTS) for (const e2 of perHost[h].errs ?? []) fails.push(`${id}.${h}: ${e2}`);
    rows.push({ id, kind: card.kind, face: card.face, source: card.source,
      zcode: perHost.zcode.red, dsh: perHost.dsh.red, kimi: perHost.kimi.red,
      detail: HOSTS.map((h) => `${h}=${perHost[h].red === null ? "—" : perHost[h].red ? "红" : "绿"}`).join(" "),
      note: pending.length ? `未跑:${pending.join("/")}` : "" });
  }

  // 输出对比表（验收条②③）
  const out = [];
  out.push("# E2 三宿主对比表（" + new Date().toISOString().slice(0, 10) + "）\n");
  out.push("| 例 | 类 | 面 | zcode | dsh | kimi | 来源 |");
  out.push("|---|---|---|---|---|---|---|");
  for (const r of rows) out.push(`| ${r.id} | ${r.kind} | ${r.face} | ${r.zcode === null ? "—" : r.zcode ? "红" : "绿"} | ${r.dsh === null ? "—" : r.dsh ? "红" : "绿"} | ${r.kimi === null ? "—" : r.kimi ? "红" : "绿"} | ${r.source} |`);
  out.push("");
  out.push("## 跨宿主分歧记录（验收条③）");
  out.push(divergence.length ? divergence.map((d) => "- " + d).join("\n") : "- 未见分歧（如实记）");
  out.push("");
  if (fails.length) { out.push("## 红面明细"); out.push(fails.map((f) => "- " + f).join("\n")); }
  const report = out.join("\n");
  if (OUT) fs.writeFileSync(OUT, report, "utf8"); else console.log(report);
  console.error(`\n[eval-e2] 完成：${fails.length} 红面 / ${divergence.length} 分歧${OUT ? `，表已写 ${OUT}` : ""}`);
  process.exit(fails.length > 0 ? 1 : 0);
}

main();
