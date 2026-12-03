#!/usr/bin/env node
// tools/mimo-report.mjs — 总线→Mimo（Xiaomi MiMo Desktop）报事面（/v1/event）
//
// 机会项落地（挂账 2026-11-28 批）：Mimo 的 agent-gateway 除了 /v1/talk 注入（bus-watch mimo 席
// 投递用）还有 /v1/event——外部 agent 把事件报给 Mimo 的默认会话（通常是 manager），由 manager
// 决定路由与是否向常政播报。本工具＝总线侧事件的单向出口：任务完成/失败/阻塞、审未过、需要裁决
// 等值得让常政在 Mimo 桌面端看到的事，一条命令送达。
//
// 协议（源：lib-agent-gateway-mcp-stdio.mjs 实读，t-0324 考据终局）：
//   POST /v1/event  {source, type, subject, summary, link?}  →  {ok:true, ...} 立返（无回复）
//   ·鉴权＝Bearer token（读 %APPDATA%/Xiaomi MiMo/agent-gateway.json {port,token,pid}）
//   ·去重＝同 source+type+subject 10 分钟内仍开着的事件合并，不重复唤醒 manager（幂等友好）
//   ·subject 惯例＝稳定 id（如总线单号 t-0327）；type 惯例＝点分小写（task.done / review.failed）
//
// 用法：
//   node tools/mimo-report.mjs --source cs-bus --type task.dispatched --subject t-0327 \
//     --summary "两闸 P2 批已派检（左相 L1＋御史 L2）" [--link D:/path/to/receipt.md]
//
// 退出码：0=送达（ok:true）｜2=manifest 缺失或 pid 已死（Mimo 未开/stale 残留——MCode 强杀残留同课）
// ｜3=HTTP 非 200 或 ok:false｜4=参数缺失
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const MANIFEST = path.join(os.homedir(), "AppData", "Roaming", "Xiaomi MiMo", "agent-gateway.json");

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) out[key] = true;
    else { out[key] = next; i++; }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
for (const req of ["source", "type", "subject", "summary"]) {
  if (typeof args[req] !== "string" || args[req].trim() === "") {
    console.error(`缺少 --${req}（source/type/subject/summary 四参必填；link 可选）`);
    process.exit(4);
  }
}

let gw;
try {
  gw = JSON.parse(fs.readFileSync(MANIFEST, "utf8"));
} catch {
  console.error(`manifest 不可读：${MANIFEST}——Mimo Desktop 未开或 agent-gateway 已关（默认即开，关了才没有）`);
  process.exit(2);
}
if (!Number.isInteger(gw.port) || typeof gw.token !== "string" || !Number.isInteger(gw.pid)) {
  console.error(`manifest 形状异常（须 {port,token,pid}）：${JSON.stringify(gw).slice(0, 200)}`);
  process.exit(2);
}
try {
  process.kill(gw.pid, 0); // 活性校验：强杀残留的 manifest 会留下死 pid（MCode sidecar 同课）
} catch {
  console.error(`manifest stale（pid=${gw.pid} 已死）——Mimo 未在运行；先开 Mimo Desktop 再报事`);
  process.exit(2);
}

const body = JSON.stringify({
  source: String(args.source),
  type: String(args.type),
  subject: String(args.subject),
  summary: String(args.summary),
  ...(typeof args.link === "string" && args.link.trim() !== "" ? { link: args.link } : {}),
});

let res;
try {
  res = await fetch(`http://127.0.0.1:${gw.port}/v1/event`, {
    method: "POST",
    headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body), authorization: `Bearer ${gw.token}` },
    body,
  });
} catch (e) {
  console.error(`gateway 不可达（127.0.0.1:${gw.port}）：${e?.message ?? e}`);
  process.exit(3);
}
const text = await res.text();
let parsed = null;
try { parsed = JSON.parse(text); } catch { /* 原样输出 */ }
if (!res.ok || parsed?.ok !== true) {
  console.error(`报事未收（HTTP ${res.status}）：${text.slice(0, 400)}`);
  process.exit(3);
}
console.log(`✓ 已报事到 Mimo manager（source=${args.source} type=${args.type} subject=${args.subject}）`);
console.log(`  10 分钟内同 source+type+subject 重复报事会合并进同一事件（不重复唤醒）`);
if (parsed && Object.keys(parsed).length > 1) console.log(`  回执：${JSON.stringify(parsed)}`);
process.exit(0);
