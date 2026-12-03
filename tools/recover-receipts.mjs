#!/usr/bin/env node
// recover-receipts.mjs — 从事件流外置载荷回捞完成回报全文成卷
// （六②修法 4／六③同源问题：总线每小时清一轮超七天的外置载荷，完成回报的载荷删时**不留摘要**，
// 台账行只留 80B——没写过回执文件的单，全文只活在 .agent-bus/events/ 里七天。要留作凭据的
// 回执必须落成主仓文件；产物是提交的，规约写提交号。）
//
// 用法：node tools/recover-receipts.mjs --ids t-0199,t-0203 [--ws <root>] [--out docs]
//
// 对每张单：找最后一条 task.completed 事件 → 水合外置载荷 → 取 summary 全文（＋result_ref/verdict）
// → 写 <out>/回执-<task_id>-回捞.md（含「源=事件流载荷」取证行）。文件已存在则跳过（幂等）。

import fs from "node:fs";
import path from "node:path";

const argOf = (k) => { const i = process.argv.indexOf(k); return i === -1 ? undefined : process.argv[i + 1]; };
const IDS = (argOf("--ids") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const WS = argOf("--ws") ?? "<repo 根>";
const OUT = argOf("--out") ?? "docs";
if (IDS.length === 0) { console.error("✘ 用法：--ids t-0199,t-0203（逗号分隔 task_id）"); process.exit(2); }

const busDir = path.join(WS, ".agent-bus");
const evs = fs.readFileSync(path.join(busDir, "events.jsonl"), "utf8").split("\n").filter(Boolean)
  .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);

let fail = 0;
for (const id of IDS) {
  const rows = evs.filter((e) => e.task_id === id && e.kind === "task.completed");
  if (rows.length === 0) { console.error(`✘ ${id}: 无 task.completed 事件`); fail++; continue; }
  const ev = rows[rows.length - 1]; // 重放可能多条，取最新
  let p = ev.payload ?? {};
  if (ev.payload_ref) {
    try { p = { ...p, ...JSON.parse(fs.readFileSync(path.join(busDir, ev.payload_ref), "utf8")) }; }
    catch { console.error(`✘ ${id}: 载荷 ${ev.payload_ref} 读不到（可能已被七日 GC）`); fail++; continue; }
  }
  const summary = String(p.summary ?? "").trim();
  if (!summary) { console.error(`✘ ${id}: 载荷无 summary`); fail++; continue; }
  let mtime = "";
  if (ev.payload_ref) { try { mtime = fs.statSync(path.join(busDir, ev.payload_ref)).mtime.toISOString(); } catch { /* 已删 */ } }
  const outFile = path.join(WS, OUT, `回执-${id}-回捞.md`);
  if (fs.existsSync(outFile)) { console.log(`↷ ${id}: 已存在，跳过`); continue; }
  const head = [
    `# 回执 ${id}（事件流回捞）`,
    "",
    `- **源**：\`.agent-bus/${ev.payload_ref ?? "(内联)"}\`（载荷文件时刻 ${mtime || ev.ts}）。总线每小时清一轮超七天的外置载荷，完成回报删时不留摘要——本卷是把全文落成主仓文件的凭据`,
    `- **台账行**：terminal=completed｜时刻=${ev.ts}｜result_ref=${p.result_ref ?? "（无）"}`,
    p.verdict !== undefined ? `- **verdict**：${p.verdict}` : null,
    Array.isArray(p.findings) && p.findings.length > 0 ? `- **findings**：${JSON.stringify(p.findings)}` : null,
    "",
    "## summary 全文",
    "",
    summary,
    "",
  ].filter((x) => x !== null).join("\n");
  fs.writeFileSync(outFile, head, "utf8");
  console.log(`✓ ${id} → ${path.relative(WS, outFile)}（summary ${summary.length} 字）`);
}
process.exit(fail > 0 ? 1 : 0);
