// acc-16.session-dim.test.ts — 点卯制 P2 · server 会话维度（提案 §5，御批 2026-11-15）
// 覆盖：双 schema 一致性断言（硬约束 4，失败必须真红）／台账与事件行 session_tag 兼容断言
// （不靠 SCHEMA_VERSION 自证，参议 §4）／server 与面板 seats 判定一致断言（R13）／V0-V9 逐条／
// bus_seats/checkin/checkout 生命周期（checkin→as_tag 操作→checkout）／严格模式 off/on＋宽限语义。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { pathToFileURL, fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { setupAccEnv, cleanupAccEnv, tmpRoot, T0, type AccEnv } from "./helpers.js";
import { registerBusTools } from "../../server/src/tools.js";
import { BusError, type Runtime } from "../../server/src/bus.js";
import { LedgerStore, EventStream, readJsonl, writeJsonAtomic, loadDuty, saveConfig, type BusEvent, type LedgerRow, type DutyFile } from "../../server/src/store.js";
import { validateSeatsDoc, loadSeatsModel, type SeatsModel } from "../../server/src/seats.js";
import { startServer, type StartResult } from "../../server/src/http.js";
import { mintPrincipal } from "../../server/src/deploy.js";
import { normalizeWorkspaceRoot } from "../../server/src/workspace.js";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT_BASE = Number(process.env.BUS_TEST_PORT_BASE ?? 18500);

// ── shim 动态 import 的安全环境（模块顶层读取 env；仅本文件进程受影响）────────
// NO_SERVE=1：只装载 schema 表，不查 token、不进 stdio 服务（shim.mjs 的 import 安全守卫）
process.env["AGENT_BUS_SHIM_NO_SERVE"] = "1";
const shimImportHome = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc16-shimhome-"));
process.env["AGENT_BUS_HOME"] = shimImportHome;
process.on("exit", () => fs.rmSync(shimImportHome, { recursive: true, force: true }));

// ── 合成编制（测试一律用临时目录，绝不碰真实 seats.json / on-duty.json）───────
const ISSUED_SEALS = new Set(["bus-dsh", "bus-zcode", "bus-cursor-gone"]);
function validRosterDoc(): Record<string, unknown> {
  return {
    schema_version: 1,
    seats: [
      { seat: "参议", seal: "bus-dsh", duty: ["sort"], review: "L1-lead", resident: true },
      { seat: "中书", seal: "bus-zcode", duty: ["entry", "draft"], review: "none", resident: true },
    ],
    vacated: [],
  };
}
function writeSeatsFile(home: string, doc: unknown, bom = false): void {
  const text = JSON.stringify(doc, null, 1);
  fs.writeFileSync(path.join(home, "seats.json"), bom ? `\uFEFF${text}` : text, "utf8");
}
function writePrincipalsSeals(home: string, names: string[]): void {
  writeJsonAtomic(path.join(home, "principals.json"), {
    schema_version: 1,
    principals: [],
    issued: names.map((name) => ({ ide: "x", name, token: `tok-${name}`, agent_id: `agg-${name}`, at: "2025-01-01T00:00:00.000Z" })),
  });
}
function failedRules(m: SeatsModel): string[] {
  return m.checks.filter((c) => !c.ok && c.level === "error").map((c) => c.rule);
}
function localStamp(ms: number): string {
  const d = new Date(ms);
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}
/** 断言 BusError 且命中 code；返回异常本体供细查 */
function busThrow(fn: () => unknown, code: string): BusError {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof BusError, `应抛 BusError（实得 ${String(e)}）`);
    assert.equal(e.code, code, `错误码应为 ${code}，实得 ${e.code}：${e.message}`);
    return e;
  }
  throw new Error(`应抛 ${code} 但未抛`);
}

// ── R1（t-0029）：真 shim 子进程骨架（复用 acc-11 连接方式；SDK 从 server/node_modules 解析）──
interface ShimClient {
  callTool(args: { name: string; arguments: Record<string, unknown> }): Promise<{ isError?: boolean; content?: { text: string }[] }>;
  close(): Promise<void>;
}
const clientRequire = createRequire(path.join(repoRoot, "server", "package.json"));
const shimSdk = clientRequire("@modelcontextprotocol/client") as { Client: new (info: { name: string; version: string }) => { connect(t: unknown): Promise<void>; close(): Promise<void>; callTool(a: unknown): Promise<{ isError?: boolean; content?: { text: string }[] }> } };
const shimStdio = clientRequire("@modelcontextprotocol/client/stdio") as { StdioClientTransport: new (opts: { command: string; args: string[]; env: Record<string, string>; stderr: string }) => unknown };

function connectShimProc(home: string, agent: string, port: number): Promise<ShimClient> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (typeof v === "string") env[k] = v;
  delete env["AGENT_BUS_SHIM_NO_SERVE"]; // 子进程必须真正 serveStdio（模块顶层的守卫 env 只属于本测试进程）
  env["AGENT_BUS_HOME"] = home;
  const tsxCli = path.join(repoRoot, "server", "node_modules", "tsx", "dist", "cli.mjs");
  const shimJs = path.join(repoRoot, "server", "src", "shim.mjs");
  const transport = new shimStdio.StdioClientTransport({ command: process.execPath, args: [tsxCli, shimJs, "--agent", agent, "--port", String(port)], env, stderr: "pipe" });
  const client = new shimSdk.Client({ name: "acc16-r1-ide-sim", version: "0.1.0" });
  return client.connect(transport).then(() => client as ShimClient);
}

// ══════════════════════════════════════════════════════════════════════════
// a. 双 schema 一致性断言（硬约束 4／复审 §2.2 定案 A）——断言失败必须真红，无 try/catch 吞
// ══════════════════════════════════════════════════════════════════════════
test("P2-a 双 schema 一致性：tools.ts 与 shim.mjs 工具名＋参数键集合完全相同（含 as_tag）", async () => {
  // ① tools.ts 侧：假 McpServer 捕获 registerTool（注册期不触 getRt）
  const captured = new Map<string, { inputSchema: { shape: Record<string, unknown> } }>();
  const fakeMcp = {
    registerTool(name: string, cfg: { inputSchema: { shape: Record<string, unknown> } }): void {
      captured.set(name, cfg);
    },
  };
  registerBusTools(fakeMcp as Parameters<typeof registerBusTools>[0], () => null as unknown as Runtime);
  // ② shim.mjs 侧：动态 import（其现在有 export 了——复审 §2.2 定案 A：export { schemas }）
  const shimUrl = pathToFileURL(path.join(repoRoot, "server", "src", "shim.mjs")).href;
  const shimMod = (await import(shimUrl)) as {
    schemas: Record<string, { shape: Record<string, unknown> }>;
    TOOL_DESCRIPTIONS: Record<string, string>;
  };
  // export 生效硬断言（零 export＝断言不可执行，复审点名的病）
  assert.ok(Object.keys(shimMod).length > 0, "shim.mjs 必须有 export（schemas），否则一致性断言不可执行");
  // ③ 工具名集合完全相同
  const tsNames = [...captured.keys()].sort();
  const shimNames = Object.keys(shimMod.schemas).sort();
  assert.deepStrictEqual(tsNames, shimNames, `工具名集合漂移：tools.ts=${tsNames.join(",")} shim=${shimNames.join(",")}`);
  assert.equal(tsNames.length, 11, "11 工具（7 业务 + bus_seats/checkin/checkout + bus_lease_table）");
  // ④ 每个工具参数键集合完全相同（zod 未知键静默剥除——漏改即此处红）
  for (const name of tsNames) {
    const tsKeys = Object.keys(captured.get(name)!.inputSchema.shape).sort();
    const shimKeys = Object.keys(shimMod.schemas[name]!.shape).sort();
    assert.deepStrictEqual(shimKeys, tsKeys, `工具 ${name} 参数键漂移：tools.ts=[${tsKeys}] shim=[${shimKeys}]（shim 漏改＝参数被静默丢弃）`);
  }
  // ⑤ 业务 7 工具必须带顶层 as_tag（新三工具自身不需要）
  for (const name of ["bus_status", "bus_delegate", "bus_claim", "bus_progress", "bus_complete", "bus_fail", "bus_cancel"]) {
    assert.ok("as_tag" in captured.get(name)!.inputSchema.shape, `tools.ts ${name} 缺顶层 as_tag`);
    assert.ok("as_tag" in shimMod.schemas[name]!.shape, `shim.mjs ${name} 缺顶层 as_tag`);
  }
  assert.ok(!("as_tag" in captured.get("bus_checkin")!.inputSchema.shape), "bus_checkin 自身不收 as_tag（它就是会话工具）");
  // ⑥ 工具描述非空（12-12 P1）：tools/list 零描述＝IDE/agent 选工具靠猜。
  //    覆盖集合必须与工具名集合一致——新增工具漏描述在此红。
  assert.deepStrictEqual(
    Object.keys(shimMod.TOOL_DESCRIPTIONS).sort(),
    tsNames,
    `描述表与工具名集合漂移：shim 描述=${Object.keys(shimMod.TOOL_DESCRIPTIONS).sort().join(",")}`,
  );
  for (const [n, d] of Object.entries(shimMod.TOOL_DESCRIPTIONS)) {
    assert.ok(typeof d === "string" && d.trim().length >= 8, `shim 工具 ${n} 描述为空/过短（tools/list 必须是可读描述）`);
  }
});

// ══════════════════════════════════════════════════════════════════════════
// b. 兼容断言：旧行（无 session_tag）能解析、新行（有 session_tag）能读出——真实文件读写，
//    不 import SCHEMA_VERSION 自证（参议 §4：acc-6-10:197 式自证测不出 schema 变更）
// ══════════════════════════════════════════════════════════════════════════
test("P2-b 台账/事件行兼容：旧行无 session_tag 仍解析、新行 session_tag 可读出（真实读写）", () => {
  const root = tmpRoot("bus-acc16-compat-");
  let stream: EventStream | null = null;
  try {
    const ws = path.join(root, "ws1");
    const busDir = path.join(ws, ".agent-bus"); // LedgerStore/EventStream 都在 <ws>/.agent-bus/ 下
    fs.mkdirSync(busDir, { recursive: true });
    // 台账：第 1 行＝旧格式（无 session_tag），第 2 行＝新格式（有 session_tag）
    const oldRow: LedgerRow = { seq: 1, task_id: "t-0001", workspace_root: ws, terminal: "completed", delegator: "A", delegatee: "B", at: "2025-10-09T10:26:40.000Z", result_ref: "x.md", schema_version: 1 };
    const newRow: LedgerRow = { seq: 2, task_id: "t-0002", workspace_root: ws, terminal: "failed", delegator: "A", delegatee: "B", at: "2025-10-09T10:26:41.000Z", reason: "r", session_tag: "dsh-20251009-a", schema_version: 1 };
    fs.writeFileSync(path.join(busDir, "ledger.jsonl"), JSON.stringify(oldRow) + "\n" + JSON.stringify(newRow) + "\n", "utf8");
    const ledger = new LedgerStore(ws);
    assert.equal(ledger.size, 2, "旧行＋新行都能被 LedgerStore 解析");
    assert.equal(ledger.allRows()[0]!.session_tag, undefined, "旧行＝旧语义（无 session_tag 字段）");
    assert.equal(ledger.allRows()[1]!.session_tag, "dsh-20251009-a", "新行 session_tag 能读出");
    // 事件流：同一断言走真实 EventStream 重放路径
    const oldEv: BusEvent = { event_id: "e1", seq: 1, ts: "2025-10-09T10:26:40.000Z", agent_id: "A", task_id: "t-0001", workspace_root: ws, kind: "task.progress", payload: {}, schema_version: 1 };
    const newEv: BusEvent = { event_id: "e2", seq: 2, ts: "2025-10-09T10:26:41.000Z", agent_id: "A", task_id: "t-0002", workspace_root: ws, kind: "task.progress", session_tag: "dsh-20251009-a", payload: {}, schema_version: 1 };
    fs.writeFileSync(path.join(busDir, "events.jsonl"), JSON.stringify(oldEv) + "\n" + JSON.stringify(newEv) + "\n", "utf8");
    stream = new EventStream(ws);
    stream.replay(new Set());
    assert.equal(stream.events.length, 2);
    assert.equal(stream.events[0]!.session_tag, undefined, "旧事件行＝旧语义");
    assert.equal(stream.events[1]!.session_tag, "dsh-20251009-a", "新事件行 session_tag 能读出");
    // 注（t-0029 B2 改判）：「无 as_tag 时 emit 落盘不写该字段」的行为断言不在此处——
    // 对 JSON.stringify 做断言恒真、测不到 emit。真实字节断言见 P2-b2（真实 op → 直读 events.jsonl 原文）。
  } finally {
    stream?.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// B2（t-0029）：emit 落盘的**真实字节断言**——走真实 opXxx 产生事件后直读 events.jsonl 原文。
// 旧断言（JSON.stringify({...,session_tag:undefined}) 不含键）只测了 stringify 固有行为，任何实现下恒真。
test("P2-b2 emit 落盘字节断言：无 as_tag 轮 session_tag 在盘上出现 0 次；带 as_tag 轮字段在盘", () => {
  const env = setupDutyEnv();
  try {
    const A = env.principal("A");
    const B = env.principal("B");
    const tagA = env.rt.opCheckin(A, { seat: "参议" }).tag;
    const tagB = env.rt.opCheckin(B, { seat: "中书" }).tag;
    const eventsFile = path.join(ws1of(env), ".agent-bus", "events.jsonl");
    // ① 无 as_tag 轮：委派/认领/进度全部不带 as_tag → 直读原文，session_tag 出现 0 次
    const t1 = env.rt.opDelegate(B, { to: "A", intent: "无 tag 轮", workspace_root: ws1of(env), cross_project: true }).task_id;
    env.rt.opClaim(A, { task_id: t1, workspace_root: ws1of(env) });
    env.rt.opProgress(A, { task_id: t1, summary: "无 tag 进度", workspace_root: ws1of(env) });
    const raw1 = fs.readFileSync(eventsFile, "utf8");
    assert.ok(raw1.length > 0, "events.jsonl 非空（真实 emit 已落盘）");
    assert.equal(raw1.split("session_tag").length - 1, 0, "无 as_tag 轮：盘上字节里 session_tag 出现 0 次（emit 不写字段）");
    // ② 带 as_tag 轮：同类事件带 as_tag → 字段必须在盘，且值＝as_tag 原文
    const t2 = env.rt.opDelegate(B, { to: "A", intent: "带 tag 轮", workspace_root: ws1of(env), as_tag: tagB, cross_project: true }).task_id;
    env.rt.opClaim(A, { task_id: t2, workspace_root: ws1of(env), as_tag: tagA });
    env.rt.opProgress(A, { task_id: t2, summary: "带 tag 进度", workspace_root: ws1of(env), as_tag: tagA });
    const raw2 = fs.readFileSync(eventsFile, "utf8");
    assert.ok(raw2.includes("session_tag"), "带 as_tag 轮：字段出现在盘上字节里");
    const lines = raw2.split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as BusEvent);
    const claimed2 = lines.find((e) => e.kind === "task.claimed" && e.task_id === t2)!;
    assert.equal(claimed2.session_tag, tagA, "盘上 task.claimed 行 session_tag＝as_tag 原文");
    // ③ 同文件内，无 tag 轮的同类行依旧无该键（逐字节可区分，非全有全无）
    const claimed1 = lines.find((e) => e.kind === "task.claimed" && e.task_id === t1)!;
    assert.ok(!("session_tag" in claimed1), "无 as_tag 的事件行依旧无该键");
    const progress1 = lines.find((e) => e.kind === "task.progress" && e.task_id === t1)!;
    assert.ok(!("session_tag" in progress1));
  } finally {
    cleanupAccEnv(env);
  }
});

// ══════════════════════════════════════════════════════════════════════════
// c. server/面板判定一致断言（R13）：同一份合成清单喂两侧实现，state 与 checks 全等
// ══════════════════════════════════════════════════════════════════════════
test(
  "P2-c server 与面板 seats 判定一致：同一份合成清单（合法/非法/降级样本）两侧全等",
  // 面板源缺失（开源 core 快照不含宿主插件）时显式 skip——skip 可见非静默；面板在位（内部仓）照常跑
  {
    skip: !fs.existsSync(path.join(repoRoot, "plugins", "dsh-agent-bus-panel", "src", "seats.js"))
      ? "core 快照无面板源（宿主适配器二期随 full profile）"
      : false,
  },
  async () => {
  const panelPath = path.join(repoRoot, "plugins", "dsh-agent-bus-panel", "src", "seats.js");
  const panel = (await import(pathToFileURL(panelPath).href)) as {
    validateSeats: (doc: unknown, issuedSeals: Set<string> | null) => SeatsModel;
  };
  // 样本：合法／V0 缺失／V0 顶层坏／V0 版本坏／V0 seats 非数组／V0 条目缺字段／V1 重 seal／
  // V2 查无此人／V3 零 entry／V4 双 L1-lead／V5 双侧重叠／V6 无 L1-lead 席／V6b lead 不常驻／
  // V7 duty 字符串／V7b 枚举外标签／V8 档位拼错／V9 去职指向名册外／名册缺失降级（V2/V9 skip）
  const v1dup = validRosterDoc();
  (v1dup.seats as unknown[]).push({ seat: "监军", seal: "bus-dsh", duty: [], review: "none", resident: false });
  const v2ghost = validRosterDoc();
  (v2ghost.seats as { seal: string }[])[1]!.seal = "bus-ghost";
  const v3noentry = validRosterDoc();
  (v3noentry.seats as { duty: string[] }[])[1]!.duty = ["draft"];
  const v4duellead = validRosterDoc();
  (v4duellead.seats as { review: string }[])[1]!.review = "L1-lead";
  const v5overlap = validRosterDoc();
  v5overlap.vacated = [{ seal: "bus-zcode", since: "2025-01-01" }];
  // 批0（项目本位体制提案 v1.1，堂议 t-0114 戊）：V6 去硬编码席名改判 L1-lead 席——
  // 「无 L1-lead 席」样本 V4（必须恰好一个）与 V6（须常驻）同报。
  const v6noLead: Record<string, unknown> = { schema_version: 1, seats: [{ seat: "中书", seal: "bus-zcode", duty: ["entry"], review: "none", resident: true }], vacated: [] };
  const v6notresident = validRosterDoc();
  (v6notresident.seats as { resident: boolean }[])[0]!.resident = false;
  const v7stringduty = validRosterDoc();
  (v7stringduty.seats as { duty: unknown }[])[1]!.duty = "entry,sort";
  const v7badtag = validRosterDoc();
  (v7badtag.seats as { duty: string[] }[])[1]!.duty = ["entry", "bogus-tag"];
  const v8typo = validRosterDoc();
  (v8typo.seats as { review: string }[])[1]!.review = "L1_lead";
  const v9gone: Record<string, unknown> = { ...validRosterDoc(), vacated: [{ seal: "bus-gone" }] };
  const missingField = validRosterDoc();
  delete (missingField.seats as Record<string, unknown>[])[0]!.review;

  const cases: { name: string; doc: unknown; seals: Set<string> | null }[] = [
    { name: "合法清单", doc: validRosterDoc(), seals: ISSUED_SEALS },
    { name: "V0 文件不存在/坏 JSON（doc=undefined）", doc: undefined, seals: ISSUED_SEALS },
    { name: "V0 顶层是数组", doc: [validRosterDoc()], seals: ISSUED_SEALS },
    { name: "V0 版本不可识别", doc: { ...validRosterDoc(), schema_version: 2 }, seals: ISSUED_SEALS },
    { name: "V0 seats 非数组", doc: { schema_version: 1, seats: "x" }, seals: ISSUED_SEALS },
    { name: "V0 条目缺字段", doc: missingField, seals: ISSUED_SEALS },
    { name: "V1 seal 重复", doc: v1dup, seals: ISSUED_SEALS },
    { name: "V2 名册查无此人", doc: v2ghost, seals: ISSUED_SEALS },
    { name: "V3 零 entry", doc: v3noentry, seals: ISSUED_SEALS },
    { name: "V4 双 L1-lead", doc: v4duellead, seals: ISSUED_SEALS },
    { name: "V5 双侧重叠", doc: v5overlap, seals: ISSUED_SEALS },
    { name: "V6 无 L1-lead 席", doc: v6noLead, seals: ISSUED_SEALS },
    { name: "V6b lead 不常驻", doc: v6notresident, seals: ISSUED_SEALS },
    { name: "V7 duty 是字符串", doc: v7stringduty, seals: ISSUED_SEALS },
    { name: "V7b duty 枚举外标签", doc: v7badtag, seals: ISSUED_SEALS },
    { name: "V8 档位拼错", doc: v8typo, seals: ISSUED_SEALS },
    { name: "V9 去职指向名册外（V2 连带）", doc: v9gone, seals: ISSUED_SEALS },
    { name: "名册缺失：合法清单降级（V2/V9 skip 非 fail）", doc: validRosterDoc(), seals: null },
    { name: "名册缺失：V1 仍可判非法", doc: v1dup, seals: null },
  ];
  for (const c of cases) {
    const serverModel = validateSeatsDoc(c.doc, c.seals);
    const panelModel = panel.validateSeats(c.doc, c.seals);
    assert.deepStrictEqual(
      { state: serverModel.state, checks: serverModel.checks, errors: serverModel.errors, warnings: serverModel.warnings, v2_skipped: serverModel.v2_skipped, label: serverModel.label },
      { state: panelModel.state, checks: panelModel.checks, errors: panelModel.errors, warnings: panelModel.warnings, v2_skipped: panelModel.v2_skipped, label: panelModel.label },
      `判定漂移【${c.name}】`,
    );
    // 归一化后的 seats/vacated 也要全等（bus_checkin 认席用它）
    assert.deepStrictEqual(serverModel.seats, panelModel.seats, `席位归一化漂移【${c.name}】`);
    assert.deepStrictEqual(serverModel.vacated, panelModel.vacated, `去职记录归一化漂移【${c.name}】`);
  }
});

// ══════════════════════════════════════════════════════════════════════════
// d-1. server 侧 V0-V9 逐条（每条规则各自被命中一次；三分判定：可读才可判非法）
// ══════════════════════════════════════════════════════════════════════════
test("P2-d1 server V0-V9 逐条：每条规则被独立命中并给出规则名；不可读＝无法验证降级", () => {
  const v1dup = validRosterDoc();
  (v1dup.seats as unknown[]).push({ seat: "监军", seal: "bus-dsh", duty: [], review: "none", resident: false });
  const v2ghost = validRosterDoc();
  (v2ghost.seats as { seal: string }[])[1]!.seal = "bus-ghost";
  const v3noentry = validRosterDoc();
  (v3noentry.seats as { duty: string[] }[])[1]!.duty = ["draft"];
  const v4duellead = validRosterDoc();
  (v4duellead.seats as { review: string }[])[1]!.review = "L1-lead";
  const v5overlap = validRosterDoc();
  v5overlap.vacated = [{ seal: "bus-zcode" }];
  const v6noLead: Record<string, unknown> = { schema_version: 1, seats: [{ seat: "中书", seal: "bus-zcode", duty: ["entry"], review: "none", resident: true }], vacated: [] };
  const v6notresident = validRosterDoc();
  (v6notresident.seats as { resident: boolean }[])[0]!.resident = false;
  const v7badtag = validRosterDoc();
  (v7badtag.seats as { duty: string[] }[])[1]!.duty = ["entry", "bogus-tag"];
  const v8typo = validRosterDoc();
  (v8typo.seats as { review: string }[])[1]!.review = "L1_lead";
  const v9gone: Record<string, unknown> = { ...validRosterDoc(), vacated: [{ seal: "bus-gone" }] };

  const expect = (doc: unknown, seals: Set<string> | null, state: SeatsModel["state"], rules: string[]): void => {
    const m = validateSeatsDoc(doc, seals);
    assert.equal(m.state, state);
    assert.deepStrictEqual(failedRules(m).sort(), [...rules].sort());
  };
  expect(validRosterDoc(), ISSUED_SEALS, "ok", []);
  expect(undefined, ISSUED_SEALS, "missing", ["V0"]); // 无法验证 ≠ 验证失败
  expect("not-an-object", ISSUED_SEALS, "corrupt", ["V0"]);
  expect({ ...validRosterDoc(), schema_version: 99 }, ISSUED_SEALS, "corrupt", ["V0"]);
  expect({ schema_version: 1, seats: "x" }, ISSUED_SEALS, "corrupt", ["V0"]);
  expect(v1dup, ISSUED_SEALS, "invalid", ["V1"]);
  expect(v2ghost, ISSUED_SEALS, "invalid", ["V2"]);
  expect(v3noentry, ISSUED_SEALS, "invalid", ["V3"]);
  expect(v4duellead, ISSUED_SEALS, "invalid", ["V4"]);
  expect(v5overlap, ISSUED_SEALS, "invalid", ["V5"]);
  expect(v6noLead, ISSUED_SEALS, "invalid", ["V4", "V6"]);
  expect(v6notresident, ISSUED_SEALS, "invalid", ["V6"]);
  expect(v7badtag, ISSUED_SEALS, "invalid", ["V7"]);
  expect(v8typo, ISSUED_SEALS, "invalid", ["V8"]);
  expect(v9gone, ISSUED_SEALS, "invalid", ["V2", "V9"]); // V2 与 V9 同源名册校验，一起命中
  // 名册读不到 → V2/V9 降级跳过（level=skip，不进 failedRules），其余规则照验
  const skipCase = validateSeatsDoc(validRosterDoc(), null);
  assert.equal(skipCase.state, "ok");
  assert.equal(skipCase.v2_skipped, true);
  assert.ok(skipCase.checks.filter((c) => c.rule === "V2" || c.rule === "V9").every((c) => c.level === "skip"));
  // V2 查 issued[].name（封号）不是 agent_id（t-0025 同型坑钉死）：名册只含 agent_id 时＝名册空 → 查无此人
  const agentIdRoster = new Set(["zc-demo", "dsh-demo"]);
  const m2 = validateSeatsDoc(validRosterDoc(), agentIdRoster);
  assert.equal(m2.state, "invalid");
  assert.ok(failedRules(m2).includes("V2"), "封号集合不含 seat.seal 时必须判 V2（不许误用 agent_id 当封号）");
});

test("P2-d2 loadSeatsModel 文件级三分判定：不存在/坏 JSON=无法验证；可读才可判非法；BOM 剥除", () => {
  const home = tmpRoot("bus-acc16-seatsio-");
  try {
    // ① 文件不存在 → missing（「编制未知」，非「非法」）
    let m = loadSeatsModel(home);
    assert.equal(m.state, "missing");
    assert.equal(m.label, "编制未知");
    // ② 坏 JSON → missing（无法验证）
    fs.writeFileSync(path.join(home, "seats.json"), "{ not json", "utf8");
    m = loadSeatsModel(home);
    assert.equal(m.state, "missing");
    // ③ 顶层结构坏（可解析）→ corrupt
    writeSeatsFile(home, [validRosterDoc()]);
    m = loadSeatsModel(home);
    assert.equal(m.state, "corrupt");
    // ④ 可读且规则全过 → ok
    writeSeatsFile(home, validRosterDoc());
    writePrincipalsSeals(home, ["bus-dsh", "bus-zcode"]);
    m = loadSeatsModel(home);
    assert.equal(m.state, "ok");
    assert.equal(m.v2_skipped, false);
    assert.equal(m.seats.length, 2);
    // ⑤ PowerShell BOM 不许误伤（面板 readJsonNoBom 同口径）
    writeSeatsFile(home, validRosterDoc(), true);
    m = loadSeatsModel(home);
    assert.equal(m.state, "ok", "带 BOM 的合法清单不许被判「编制未知」");
    // ⑥ 名册缺失 → V2/V9 降级但清单可判 ok
    fs.rmSync(path.join(home, "principals.json"), { force: true });
    m = loadSeatsModel(home);
    assert.equal(m.state, "ok");
    assert.equal(m.v2_skipped, true);
    // ⑦ 名册可读但封号不在（V2 取 name 的对偶验证）：名册空 issued → V2 判非法
    writePrincipalsSeals(home, []);
    m = loadSeatsModel(home);
    assert.equal(m.state, "invalid");
    assert.ok(failedRules(m).includes("V2"));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ══════════════════════════════════════════════════════════════════════════
// d-3. bus_seats/checkin/checkout 生命周期：checkin → as_tag 操作 → checkout（含接印/留痕/幂等）
// ══════════════════════════════════════════════════════════════════════════
function setupDutyEnv(): AccEnv {
  const env = setupAccEnv([
    { id: "A", ide: "claude-code", token: "tok-A" },
    { id: "B", ide: "cursor", token: "tok-B" },
  ]);
  // 名册 issued[]（内存 seed＋savePrincipals 落盘——loadSeatsModel 从文件读名册，V2 查的是它）
  env.rt.principals.issued = [
    { ide: "claude-code", name: "bus-dsh", token: "tok-A", agent_id: "A", at: new Date(T0).toISOString() },
    { ide: "cursor", name: "bus-zcode", token: "tok-B", agent_id: "B", at: new Date(T0).toISOString() },
  ];
  env.rt.savePrincipals();
  writeSeatsFile(env.home, validRosterDoc());
  const A = env.principal("A");
  const B = env.principal("B");
  env.rt.join(A, env.ws("ws1"));
  env.rt.join(B, env.ws("ws1"));
  return env;
}
const ws1of = (env: AccEnv): string => env.ws("ws1");

test("P2-e1 bus_seats/checkin：点卯生成 tag（{seal短名}-{YYYYMMDD}-{序号}）＋占用可见＋幂等", () => {
  const env = setupDutyEnv();
  try {
    const A = env.principal("A");
    // bus_seats：编制健康＋全部空席
    const s0 = env.rt.opSeats(A);
    assert.equal(s0.ok, true);
    assert.equal(s0.state, "ok");
    assert.equal(s0.label, "编制健康");
    assert.equal(s0.seats.length, 2);
    assert.ok(s0.seats.every((s) => s.occupancy.length === 0), "occupancy 改数组（t-0036 意见 1）：空席＝空数组");
    // 点卯：tag 缺省由 server 生成（提案 §4：bus-dsh → dsh-{YYYYMMDD}-a）
    const stamp = localStamp(T0);
    const c1 = env.rt.opCheckin(A, { seat: "参议" });
    assert.equal(c1.ok, true);
    assert.equal(c1.generated, true);
    assert.equal(c1.takeover, false);
    assert.equal(c1.tag, `dsh-${stamp}-a`, "首点卯＝序号 a");
    assert.ok(c1.duty.some((d) => d.seat === "参议" && d.agent_id === "A" && d.seal === "bus-dsh"));
    // bus_seats 反映占用
    const s1 = env.rt.opSeats(A);
    assert.equal(s1.seats.find((s) => s.seat === "参议")!.occupancy.length, 1);
    assert.equal(s1.seats.find((s) => s.seat === "参议")!.occupancy[0]!.tag, c1.tag);
    // 幂等：同人同 tag 重复点卯＝成功、不自我接印
    const c1again = env.rt.opCheckin(A, { seat: "参议", tag: c1.tag });
    assert.equal(c1again.ok, true);
    assert.equal(c1again.takeover, false);
    assert.equal(env.rt.duty.superseded.length, 0, "幂等重卯不产生 superseded");
    // B4（t-0029）：不传 tag 的重复点卯（最常见幂等场景）＝沿用原 tag 成功，不生成新序号、不误报「被他人占用」
    const c1noTag = env.rt.opCheckin(A, { seat: "参议" });
    assert.equal(c1noTag.ok, true, "不传 tag 重复点卯＝幂等成功");
    assert.equal(c1noTag.tag, c1.tag, "沿用原 tag（不生成 b 序号）");
    assert.equal(c1noTag.generated, false);
    assert.equal(c1noTag.takeover, false);
    assert.equal(env.rt.duty.superseded.length, 0, "不产生自我接印留痕");
    assert.equal(env.rt.duty.duty.filter((d) => d.seat === "参议").length, 1, "当值表仍只有一条");
    // B4 对照：显式换新 tag 而席位自己在占 → 拒绝且文案区分「你自己」（非「被他人占用」）
    const selfOcc = busThrow(() => env.rt.opCheckin(A, { seat: "参议", tag: "dsh-manual-x" }), "VALIDATION_ERROR");
    assert.match(selfOcc.message, /你自己/, "自占用文案显式说「你自己」");
    assert.match(selfOcc.message, /takeover:true/);
    assert.ok((selfOcc.details as { yours?: boolean }).yours === true);
    // duty.json 落盘（当值表存 store）：重启后占用仍在
    const disk = loadDuty(env.home);
    assert.ok(disk.duty.some((d) => d.tag === c1.tag), "当值表已持久化到 home/duty.json");
    env.restart();
    const s2 = env.rt.opSeats(env.principal("A"));
    assert.equal(s2.seats.find((s) => s.seat === "参议")!.occupancy[0]!.tag, c1.tag, "重启后当值占用仍在");
  } finally {
    cleanupAccEnv(env);
  }
});

test("P2-e1b B5（t-0030）：own 分支不得吞 takeover:true——照 B4 文案只传 takeover:true 须真换新 tag 接印", () => {
  const env = setupDutyEnv();
  try {
    const A = env.principal("A");
    const stamp = localStamp(T0);
    const c1 = env.rt.opCheckin(A, { seat: "参议" });
    assert.equal(c1.tag, `dsh-${stamp}-a`, "首点卯＝序号 a");
    // B5 病灶复现路径：只传 takeover:true（不传 tag）→ 不得被 own 幂等分支静默忽略；须真换新 tag 接印
    const c2 = env.rt.opCheckin(A, { seat: "参议", takeover: true });
    assert.equal(c2.ok, true, "takeover:true 不被 own 幂等分支吞掉");
    assert.equal(c2.takeover, true);
    assert.notEqual(c2.tag, c1.tag, "生成新 tag");
    assert.equal(c2.tag, `dsh-${stamp}-b`, "同日同席序号推进到 b");
    assert.equal(env.rt.duty.superseded.length, 1, "旧 tag 进 superseded 留痕");
    assert.equal(env.rt.duty.superseded[0]!.tag, c1.tag);
    assert.equal(env.rt.duty.duty.filter((d) => d.seat === "参议").length, 1, "当值表仍一条（新 tag）");
    // 对照：无 takeover 的幂等沿用仍工作（B4 行为不回归）
    const c3 = env.rt.opCheckin(A, { seat: "参议" });
    assert.equal(c3.ok, true);
    assert.equal(c3.tag, c2.tag, "无 takeover 重卯＝沿用当前 tag");
    assert.equal(env.rt.duty.superseded.length, 1, "不新增接印留痕");
  } finally {
    cleanupAccEnv(env);
  }
});

test("P2-e2 checkin → as_tag 操作 → checkout 全链：session_tag 落事件与台账、holder_session 展示、UNKNOWN_SESSION", () => {
  const env = setupDutyEnv();
  try {
    const A = env.principal("A");
    const B = env.principal("B");
    const checkinA = env.rt.opCheckin(A, { seat: "参议" });
    const checkinB = env.rt.opCheckin(B, { seat: "中书" });
    const tagA = checkinA.tag;
    const tagB = checkinB.tag;
    // B 以 as_tag 委派：task.created 事件带 session_tag
    const d1 = env.rt.opDelegate(B, { to: "A", intent: "会话维度全链", workspace_root: ws1of(env), as_tag: tagB, cross_project: true });
    const ctx = [...env.rt.ws.values()][0]!;
    const createdEv = ctx.stream.events.find((e) => e.kind === "task.created" && e.task_id === d1.task_id)!;
    assert.equal(createdEv.session_tag, tagB, "task.created 事件带 session_tag");
    // A 以 as_tag 认领：task.holder_session 展示字段＋task.claimed 事件带 session_tag
    const claim = env.rt.opClaim(A, { task_id: d1.task_id, workspace_root: ws1of(env), as_tag: tagA });
    assert.equal(claim.task.holder_session, tagA, "holder_session＝claim 时的 as_tag（纯展示）");
    const claimedEv = ctx.stream.events.find((e) => e.kind === "task.claimed" && e.task_id === d1.task_id)!;
    assert.equal(claimedEv.session_tag, tagA);
    // 冒用/失效 tag → UNKNOWN_SESSION（P-c 配套·批次⑤：报错给出「你当前可用 tag」）
    const bogus = busThrow(() => env.rt.opClaim(A, { task_id: d1.task_id, workspace_root: ws1of(env), as_tag: "bogus-20250101-x" }), "UNKNOWN_SESSION");
    assert.match(bogus.message, new RegExp(`你当前可用 tag：${tagA}`), "报错列出本 agent 可用 tag");
    assert.deepEqual((bogus.details as { available_tags?: string[] }).available_tags, [tagA]);
    assert.equal(busThrow(() => env.rt.opStatus(A, { as_tag: tagB }), "UNKNOWN_SESSION").code, "UNKNOWN_SESSION", "用他人 tag 也拒（tag 属调用方校验）");
    // A 以 as_tag 写进度：task.progress 事件带 session_tag；宽限（不带）也放行但事件无 session_tag
    const pr1 = env.rt.opProgress(A, { task_id: d1.task_id, summary: "带 tag 进度", workspace_root: ws1of(env), as_tag: tagA });
    assert.equal(pr1.ok, true);
    const progressEvents = ctx.stream.events.filter((e) => e.kind === "task.progress" && e.task_id === d1.task_id);
    assert.equal(progressEvents[0]!.session_tag, tagA);
    env.rt.opProgress(A, { task_id: d1.task_id, summary: "不带 tag（宽限放行）", workspace_root: ws1of(env) });
    const progressEvents2 = ctx.stream.events.filter((e) => e.kind === "task.progress" && e.task_id === d1.task_id);
    assert.equal(progressEvents2.length, 2);
    assert.equal(progressEvents2[1]!.session_tag, undefined, "未带 as_tag＝旧语义（不写字段）");
    // A 收尾完成：台账行带 session_tag
    const outFile = path.join(ws1of(env), "out.md");
    fs.writeFileSync(outFile, "done", "utf8");
    const done = env.rt.opComplete(A, { task_id: d1.task_id, result_ref: outFile, workspace_root: ws1of(env), as_tag: tagA });
    assert.equal(done.ok, true);
    const ledgerRow = ctx.ledger.allRows().find((r) => r.task_id === d1.task_id)!;
    assert.equal(ledgerRow.session_tag, tagA, "台账行 session_tag 可读出");
    // 挂印：tag 属调用方校验＋释放后席位回空
    assert.throws(() => env.rt.opCheckout(A, { tag: tagB }), (e: unknown) => e instanceof BusError && e.code === "VALIDATION_ERROR", "他人的 tag 不可挂印");
    const out = env.rt.opCheckout(A, { tag: tagA });
    assert.equal(out.ok, true);
    assert.equal(out.seat, "参议");
    assert.ok(!env.rt.opSeats(A).duty.some((d) => d.tag === tagA));
    // 挂印后旧 tag 失效 → UNKNOWN_SESSION；同日同席再点卯 → 序号重新从 a 起（校验只认活跃条目，历史重名无害 R4）
    const stale = busThrow(() => env.rt.opStatus(A, { as_tag: tagA }), "UNKNOWN_SESSION");
    assert.match(stale.message, /无任何当值 tag/, "挂印后无可用 tag 给「先点卯」指引（批次⑤配套）");
    assert.deepEqual((stale.details as { available_tags?: string[] }).available_tags, []);
    const recheckin = env.rt.opCheckin(A, { seat: "参议" });
    assert.equal(recheckin.tag, `dsh-${localStamp(T0)}-a`, "活跃表为空 → 序号回到 a（R4：历史重名无害）");
  } finally {
    cleanupAccEnv(env);
  }
});

test("P2-e3 接印：被占席位须显式 takeover:true，旧条目移入 superseded 留痕，旧 tag 随即失效", () => {
  const env = setupDutyEnv();
  try {
    const A = env.principal("A");
    const first = env.rt.opCheckin(A, { seat: "参议" });
    // B4（t-0029）：不传 tag 的重复点卯＝幂等成功沿用原 tag（不再误报「被他人占用」）
    const repeat = env.rt.opCheckin(A, { seat: "参议" });
    assert.equal(repeat.ok, true);
    assert.equal(repeat.tag, first.tag, "无 tag 重卯沿用原 tag");
    assert.equal(env.rt.duty.superseded.length, 0);
    // 二次点卯同一席位且显式换新 tag（换会话场景）：不带 takeover → 拒绝，文案区分「占用者＝你自己」
    const refusal = busThrow(() => env.rt.opCheckin(A, { seat: "参议", tag: "dsh-manual-b" }), "VALIDATION_ERROR");
    assert.match(refusal.message, /你自己/, "自占用文案显式区分（非「被他人占用」）");
    assert.match(refusal.message, /takeover:true/, "拒绝文案指向 takeover");
    assert.ok(refusal.message.includes(first.tag), "拒绝文案带当前占用 tag");
    // 显式换 tag ＋ takeover → 旧条目进 superseded（tag/seat/at/by 全齐）
    env.advance(1000);
    const second = env.rt.opCheckin(A, { seat: "参议", tag: "dsh-manual-b", takeover: true });
    assert.equal(second.ok, true);
    assert.equal(second.takeover, true);
    assert.notEqual(second.tag, first.tag);
    assert.ok(second.superseded, "接印返回 superseded 留痕");
    assert.equal(second.superseded!.tag, first.tag);
    assert.equal(second.superseded!.seat, "参议");
    assert.equal(second.superseded!.by, second.tag);
    assert.equal(env.rt.duty.superseded.length, 1);
    // 旧 tag 即刻失效；新 tag 可用；duty.json 已含留痕
    assert.equal(busThrow(() => env.rt.opStatus(A, { as_tag: first.tag }), "UNKNOWN_SESSION").code, "UNKNOWN_SESSION");
    env.rt.opStatus(A, { as_tag: second.tag });
    const disk: DutyFile = loadDuty(env.home);
    assert.ok(disk.superseded.some((s) => s.tag === first.tag && s.by === second.tag));
    assert.ok(disk.duty.every((d) => d.tag !== first.tag));
  } finally {
    cleanupAccEnv(env);
  }
});

test("批 2 前置（t-0196）：接印留痕抄入原条目 session_id——superseded 持有史材料三面", () => {
  // 自主链批 2 前置（v4 §六-2）：续卯「按持有史认定」的 server 侧判据材料。
  // 验收锚（任务书）：变异「删 superseded[].session_id 写入 → 本用例红」。
  const env = setupDutyEnv();
  try {
    const A = env.principal("A");
    // ① 有 sid：点卯自报 → 接印 → 留痕抄入原条目 sid（内存＋落盘两断言）
    const first = env.rt.opCheckin(A, { seat: "参议", session_id: "session-old-0001", workspace: env.ws("ws1") });
    env.advance(1000);
    const second = env.rt.opCheckin(A, { seat: "参议", tag: "dsh-manual-s2", session_id: "session-new-0002", workspace: env.ws("ws1"), takeover: true });
    assert.equal(second.ok, true);
    assert.ok(second.superseded, "接印返回留痕");
    assert.equal(second.superseded!.session_id, "session-old-0001", "留痕抄入原条目 sid（内存）");
    assert.equal(second.superseded!.agent_id, "A", "留痕抄入原条目 agent_id（内存·修红单 t-0199）");
    assert.equal(second.superseded!.workspace, normalizeWorkspaceRoot(env.ws("ws1")).key, "留痕抄入原条目 workspace（内存·修红单 t-0199）");
    const disk: DutyFile = loadDuty(env.home);
    const row = disk.superseded.find((s) => s.tag === first.tag);
    assert.ok(row, "落盘有该留痕");
    assert.equal(row!.session_id, "session-old-0001", "留痕抄入原条目 sid（落盘）");
    assert.equal(row!.agent_id, "A", "留痕抄入原条目 agent_id（落盘·修红单 t-0199）");
    assert.equal(row!.workspace, normalizeWorkspaceRoot(env.ws("ws1")).key, "留痕抄入原条目 workspace（落盘·修红单 t-0199）");
    // ② 无 sid（旧条目形状）：接印留痕不造 sid——材料缺失如实缺省（字段不出现在盘上）
    const env2 = setupDutyEnv();
    try {
      const B = env2.principal("A"); // 参议席须 bus-dsh 封号（principal A 恰配）；独立 env 实例与 ① 无冲突
      const b1 = env2.rt.opCheckin(B, { seat: "参议" });
      env2.advance(1000);
      const b2 = env2.rt.opCheckin(B, { seat: "参议", tag: "dsh-manual-s3", takeover: true });
      assert.equal(b2.ok, true);
      assert.equal(b2.superseded!.session_id, undefined, "无 sid 不造（内存）");
      const disk2: DutyFile = loadDuty(env2.home);
      const row2 = disk2.superseded.find((s) => s.tag === b1.tag)!;
      assert.ok(!("session_id" in row2), "无 sid 不造（盘上无该键）");
    } finally {
      cleanupAccEnv(env2);
    }
    // ③ 归一化存活：桥侧挂印写法（idle.js {...entry} 展开＋桥键名 superseded_*）落盘的条目，server 重载后
    //    sid/agent_id/workspace 存活且 superseded_at/by 归一入 at/retired_by——
    //    normSupersededEntry 白名单不同扩＝桥写入的字段读盘即剥（承重缺口，本断言钉死；修红单 t-0199 扩全貌）
    writeJsonAtomic(path.join(env.home, "duty.json"), {
      schema_version: 1,
      duty: [],
      superseded: [
        {
          tag: "x1",
          seat: "参议",
          agent_id: "agg-A",
          workspace: "d:/tmp/wsx",
          session_id: "session-bridgewrote-0003",
          superseded_reason: "bridge-idle-timeout",
          superseded_at: "2025-10-09T10:00:00.000Z",
          superseded_by: "bridge-idle",
        },
      ],
    });
    const rel = loadDuty(env.home);
    assert.equal(rel.superseded[0]!.session_id, "session-bridgewrote-0003", "白名单同扩：桥写入 sid 过归一化存活");
    assert.equal(rel.superseded[0]!.agent_id, "agg-A", "白名单并扩：桥写入 agent_id 过归一化存活（检单 P1-1 断言面·修红单 t-0199）");
    assert.equal(rel.superseded[0]!.workspace, "d:/tmp/wsx", "白名单并扩：桥写入 workspace 过归一化存活（修红单 t-0199）");
    // ④ 键名归一：桥键名 superseded_at/superseded_by 经 server 归一后进规范键 at/retired_by——
    //    不归一＝回写后 at 空串/retired_by 丢（左相真机实测 4/8 空，检单 P2-4；会污染实验卡 §三 的 at/by 采集）
    assert.equal(rel.superseded[0]!.at, "2025-10-09T10:00:00.000Z", "键名归一：superseded_at→at（server 回写留痕·修红单 t-0199）");
    assert.equal(rel.superseded[0]!.retired_by, "bridge-idle", "键名归一：superseded_by→retired_by（server 回写留痕·修红单 t-0199）");
    assert.equal(rel.superseded[0]!.by, "", "by 保持语义分离：不吞桥 superseded_by（接手者≠挂印执行者，t-0047 新发现 1 同向）");
  } finally {
    cleanupAccEnv(env);
  }
});

test("P2-e4 checkin 拒绝面：编制未知（不存在/坏 JSON）给可读原因；校验未过报具体 V 规则名；封号不匹配/席位不在编制", () => {
  // ① seats.json 不存在 → 拒绝＋可读原因；bus_seats 同场景不报错、返回「编制未知」
  const env = setupAccEnv([{ id: "A", ide: "claude-code", token: "tok-A" }]);
  try {
    const A = env.principal("A");
    env.rt.join(A, env.ws("ws1"));
    env.rt.principals.issued = [{ ide: "claude-code", name: "bus-dsh", token: "tok-A", agent_id: "A", at: new Date(T0).toISOString() }];
    const seatsView = env.rt.opSeats(A);
    assert.equal(seatsView.ok, true, "bus_seats 读不到编制＝正常返回不报错");
    assert.equal(seatsView.state, "missing");
    assert.equal(seatsView.label, "编制未知");
    assert.deepEqual(seatsView.seats, [], "编制未知时不吐席位");
    assert.equal(seatsView.duty.length, 0);
    const e1 = busThrow(() => env.rt.opCheckin(A, { seat: "参议" }), "VALIDATION_ERROR");
    assert.match(e1.message, /编制未知/, "拒绝给可读原因（无编制不能认席）");
    // ② 坏 JSON → 无法验证降级拒绝（文案＝「编制未知」，不判「非法」）
    fs.writeFileSync(path.join(env.home, "seats.json"), "{oops", "utf8");
    const e2 = busThrow(() => env.rt.opCheckin(A, { seat: "参议" }), "VALIDATION_ERROR");
    assert.match(e2.message, /编制未知.*无法解析/, "坏 JSON＝「无法验证」降级，非「非法」");
    assert.equal(env.rt.opSeats(A).state, "missing");
    // ③ 可读但 V4 未过 → 拒绝并报具体 V 规则名（不另造错误码）
    const badRoster = validRosterDoc();
    (badRoster.seats as { review: string }[])[1]!.review = "L1-lead";
    writeSeatsFile(env.home, badRoster);
    writePrincipalsSeals(env.home, ["bus-dsh", "bus-zcode"]);
    const e3 = busThrow(() => env.rt.opCheckin(A, { seat: "参议" }), "VALIDATION_ERROR");
    assert.match(e3.message, /V4/, "失败返回具体 V 规则名");
    assert.ok((e3.details as { failed_rules: string[] }).failed_rules.includes("V4"));
    // ④ 编制健康后：封号不匹配 / 席位不在编制
    writeSeatsFile(env.home, validRosterDoc());
    const e4 = busThrow(() => env.rt.opCheckin(A, { seat: "中书" }), "VALIDATION_ERROR");
    assert.match(e4.message, /封号/, "seal 与调用方 token 匹配校验");
    const e5 = busThrow(() => env.rt.opCheckin(A, { seat: "不存在的席" }), "VALIDATION_ERROR");
    assert.match(e5.message, /席位不在编制内/);
  } finally {
    cleanupAccEnv(env);
  }
});

// ══════════════════════════════════════════════════════════════════════════
// d-4. 严格模式 off/on 两态＋宽限语义（off=记录不强制；on=当值 agent 新 claim 必带；在飞收尾放行）
// ══════════════════════════════════════════════════════════════════════════
test("P2-f 严格模式：off 下无 as_tag 照常；on 下当值 agent 新 claim 必带合法 as_tag、非当值与在飞收尾放行", () => {
  const env = setupAccEnv([
    { id: "A", ide: "claude-code", token: "tok-A" },
    { id: "B", ide: "cursor", token: "tok-B" },
  ]);
  try {
    const A = env.principal("A");
    const B = env.principal("B");
    env.rt.join(A, env.ws("ws1"));
    env.rt.join(B, env.ws("ws1"));
    env.rt.principals.issued = [
      { ide: "claude-code", name: "bus-dsh", token: "tok-A", agent_id: "A", at: new Date(T0).toISOString() },
      { ide: "cursor", name: "bus-zcode", token: "tok-B", agent_id: "B", at: new Date(T0).toISOString() },
    ];
    env.rt.savePrincipals(); // 名册落盘：loadSeatsModel 从文件读 issued[].name
    writeSeatsFile(env.home, validRosterDoc());
    // 默认 off：A 点卯后无 as_tag 认领照常（记录不强制）
    assert.equal(env.rt.strictSession, false, "默认 off（常政拍板）");
    const tagA = env.rt.opCheckin(A, { seat: "参议" }).tag;
    const t1 = env.rt.opDelegate(B, { to: "A", intent: "严格模式前的在飞任务", workspace_root: ws1of(env), cross_project: true }).task_id;
    const claimOff = env.rt.opClaim(A, { task_id: t1, workspace_root: ws1of(env) });
    assert.equal(claimOff.ok, true, "严格 off：当值 agent 无 as_tag 认领照常");
    // 切 on（config.json strict_session:true → 重启生效）
    writeJsonAtomic(path.join(env.home, "config.json"), { schema_version: 1, port: 17341, strict_session: true, as_tag_infer: false }); // 解析层 v2：本用例钉 strict 基线，infer 关（开语义归 acc-25）
    env.restart();
    assert.equal(env.rt.strictSession, true, "config 严格开关被运行时读取");
    const A2 = env.principal("A");
    const B2 = env.principal("B");
    // 宽限：在飞（已持有租约）任务允许无 as_tag 收尾
    assert.equal(env.rt.opProgress(A2, { task_id: t1, summary: "严格 on 下宽限收尾", workspace_root: ws1of(env) }).ok, true, "宽限：已持有租约的任务允许无 as_tag 收尾");
    const outFile = path.join(ws1of(env), "grace.md");
    fs.writeFileSync(outFile, "ok", "utf8");
    assert.equal(env.rt.opComplete(A2, { task_id: t1, result_ref: outFile, workspace_root: ws1of(env) }).ok, true, "宽限：无 as_tag 完成放行");
    // on：当值 agent 的新 claim 无 as_tag → UNKNOWN_SESSION，错误信息指向缺 as_tag
    const t2 = env.rt.opDelegate(B2, { to: "A", intent: "严格 on 后的新任务", workspace_root: ws1of(env), cross_project: true }).task_id;
    const refused = busThrow(() => env.rt.opClaim(A2, { task_id: t2, workspace_root: ws1of(env) }), "UNKNOWN_SESSION");
    assert.match(refused.message, /严格模式/, "错误信息指向严格模式");
    assert.match(refused.message, /as_tag/);
    assert.ok((refused.details as { strict_session?: boolean }).strict_session === true);
    assert.match(refused.message, new RegExp(`你当前可用 tag：${tagA}`), "严格拒领也列可用 tag（P-c 配套·批次⑤）");
    assert.deepEqual((refused.details as { available_tags?: string[] }).available_tags, [tagA]);
    // on：带合法 as_tag 的新 claim 放行
    const claimOn = env.rt.opClaim(A2, { task_id: t2, workspace_root: ws1of(env), as_tag: tagA });
    assert.equal(claimOn.ok, true);
    // on：全员强制（t-0052 §三 定案甲，常政 2026-11-18 御批）——未点卯者无 as_tag claim 同拒（反转旧「非当值放行」语义）
    const t3 = env.rt.opDelegate(A2, { to: "B", intent: "给未点卯者", workspace_root: ws1of(env), cross_project: true }).task_id;
    const refusedB = busThrow(() => env.rt.opClaim(B2, { task_id: t3, workspace_root: ws1of(env) }), "UNKNOWN_SESSION");
    assert.match(refusedB.message, /严格模式/, "未点卯者同样受强制（全员强制语义）");
    assert.deepEqual((refusedB.details as { available_tags?: string[] }).available_tags, []);
    // B 点卯后带 as_tag 认领放行（唯一正路）
    const tagB = env.rt.opCheckin(B2, { seat: "中书" }).tag;
    assert.equal(env.rt.opClaim(B2, { task_id: t3, workspace_root: ws1of(env), as_tag: tagB }).ok, true, "点卯后带 as_tag 认领放行");
    // on：无效 as_tag 恒拒（与严格开关无关的校验链）
    const t4 = env.rt.opDelegate(B2, { to: "A", intent: "无效 tag", workspace_root: ws1of(env), cross_project: true }).task_id;
    assert.equal(busThrow(() => env.rt.opClaim(A2, { task_id: t4, workspace_root: ws1of(env), as_tag: "nope" }), "UNKNOWN_SESSION").code, "UNKNOWN_SESSION");
    // on：挂印不免检（t-0052 §三 断言①）——A 挂印后无 as_tag claim 拒
    env.rt.opCheckout(A2, { tag: tagA });
    const t5 = env.rt.opDelegate(B2, { to: "A", intent: "挂印者认领", workspace_root: ws1of(env), cross_project: true }).task_id;
    const refusedGone = busThrow(() => env.rt.opClaim(A2, { task_id: t5, workspace_root: ws1of(env) }), "UNKNOWN_SESSION");
    assert.match(refusedGone.message, /严格模式/, "挂印后仍受强制（全员强制——旧规格此处放行）");
    assert.match(refusedGone.message, /无任何当值 tag/, "挂印后空集指引");
  } finally {
    cleanupAccEnv(env);
  }
});

// ══════════════════════════════════════════════════════════════════════════
// 兜底：session_tag 不落 SCHEMA_VERSION、duty.json 崩溃容忍（缺文件＝空表）
// ══════════════════════════════════════════════════════════════════════════
test("P2-g duty 表缺文件＝空表；截断/损坏行容忍（readJsonl 既有语义不被破坏）", () => {
  const home = tmpRoot("bus-acc16-dutyio-");
  try {
    const empty = loadDuty(home);
    assert.deepEqual({ duty: empty.duty, superseded: empty.superseded }, { duty: [], superseded: [] });
    writeJsonAtomic(path.join(home, "duty.json"), { schema_version: 1, duty: [{ seat: "参议", seal: "bus-dsh", agent_id: "A", tag: "dsh-20251009-a", claimed_at: "2025-10-09T10:26:40.000Z" }], superseded: [{ tag: "old", seat: "参议", at: "2025-10-09T10:00:00.000Z", by: "dsh-20251009-a" }] });
    const loaded = loadDuty(home);
    assert.equal(loaded.duty.length, 1);
    assert.equal(loaded.superseded.length, 1);
    // readJsonl 截断行容忍仍工作（新字段不破坏既有解析路径）
    const ws = path.join(home, "ws");
    fs.mkdirSync(ws, { recursive: true });
    const good: BusEvent = { event_id: "e1", seq: 1, ts: "2025-10-09T10:26:40.000Z", agent_id: "A", workspace_root: ws, kind: "bus.started", schema_version: 1 };
    fs.writeFileSync(path.join(ws, "events.jsonl"), JSON.stringify(good) + "\n{\"truncated\"", "utf8");
    const r = readJsonl<BusEvent>(path.join(ws, "events.jsonl"));
    assert.equal(r.rows.length, 1);
    assert.equal(r.truncatedTail, true);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ══════════════════════════════════════════════════════════════════════════
// B1（t-0029 检单）：畸形 duty.json 七形态——工具面绝不裸 TypeError（空态或可读 BusError）。
// 检单 B1 表逐行：[null]×(seats/checkin/status-strict前/checkout-superseded)、缺字段×takeover、
// tag 错类型×checkin、[null]＋strict on×claim；另补 坏 JSON／错类型 两形态（同一容错路径）。
// ══════════════════════════════════════════════════════════════════════════
function writeDutyRaw(home: string, text: string): void {
  fs.writeFileSync(path.join(home, "duty.json"), text, "utf8");
}

test("P2-h 畸形 duty.json 七形态：bus_seats 恒不抛＋warning、其余工具可读 BusError/空态，无裸 TypeError", () => {
  // 形态① duty:[null] → bus_seats：ok＋duty 清空＋warnings 指认（点卯入口不死）
  {
    const env = setupDutyEnv();
    try {
      writeDutyRaw(env.home, JSON.stringify({ schema_version: 1, duty: [null], superseded: [] }));
      env.restart();
      const s = env.rt.opSeats(env.principal("A"));
      assert.equal(s.ok, true, "形态①：bus_seats 不抛");
      assert.equal(s.duty.length, 0, "畸形条目已归一丢弃");
      assert.equal(s.warnings.length, 1, "丢弃计数暴露为 warning");
      assert.match(s.warnings[0]!, /1 条畸形/);
      assert.ok(s.seats.every((x) => x.occupancy.length === 0));
    } finally {
      cleanupAccEnv(env);
    }
  }
  // 形态② duty:[null] → bus_checkin：归一后席位回空 → 正常点卯成功
  {
    const env = setupDutyEnv();
    try {
      writeDutyRaw(env.home, JSON.stringify({ schema_version: 1, duty: [null], superseded: [] }));
      env.restart();
      const c = env.rt.opCheckin(env.principal("A"), { seat: "参议" });
      assert.equal(c.ok, true, "形态②：checkin 正常成功（空态回归）");
      assert.equal(c.tag, `dsh-${localStamp(T0)}-a`);
    } finally {
      cleanupAccEnv(env);
    }
  }
  // 形态③ duty:[null] → bus_status(as_tag)：可读 UNKNOWN_SESSION（非 TypeError reading 'tag'）
  {
    const env = setupDutyEnv();
    try {
      writeDutyRaw(env.home, JSON.stringify({ schema_version: 1, duty: [null], superseded: [] }));
      env.restart();
      busThrow(() => env.rt.opStatus(env.principal("A"), { as_tag: "ghost-20251009-a" }), "UNKNOWN_SESSION");
    } finally {
      cleanupAccEnv(env);
    }
  }
  // 形态④ superseded:[null] → bus_checkout：可读 VALIDATION_ERROR（非 TypeError reading 'tag'）
  {
    const env = setupDutyEnv();
    try {
      writeDutyRaw(env.home, JSON.stringify({ schema_version: 1, duty: [], superseded: [null] }));
      env.restart();
      busThrow(() => env.rt.opCheckout(env.principal("A"), { tag: "ghost" }), "VALIDATION_ERROR");
    } finally {
      cleanupAccEnv(env);
    }
  }
  // 形态⑤ 缺字段条目 {seat:"参议"} → bus_checkin(takeover:true)：条目被丢、席位回空 → 成功（非 startsWith TypeError）
  {
    const env = setupDutyEnv();
    try {
      writeDutyRaw(env.home, JSON.stringify({ schema_version: 1, duty: [{ seat: "参议" }], superseded: [] }));
      env.restart();
      const c = env.rt.opCheckin(env.principal("A"), { seat: "参议", takeover: true });
      assert.equal(c.ok, true, "形态⑤：缺字段条目丢弃后正常认席");
      const s = env.rt.opSeats(env.principal("A"));
      assert.equal(s.warnings.length, 1);
    } finally {
      cleanupAccEnv(env);
    }
  }
  // 形态⑥ tag 错类型 {…,tag:123} → bus_checkin：条目被丢 → 成功（非 startsWith is not a function）
  {
    const env = setupDutyEnv();
    try {
      writeDutyRaw(env.home, JSON.stringify({ schema_version: 1, duty: [{ seat: "参议", seal: "bus-dsh", agent_id: "A", tag: 123 }], superseded: [] }));
      env.restart();
      const c = env.rt.opCheckin(env.principal("A"), { seat: "参议" });
      assert.equal(c.ok, true, "形态⑥：tag 非字符串条目丢弃后正常认席");
      assert.equal(c.tag, `dsh-${localStamp(T0)}-a`, "序号从 a 起（坏条目不占字母）");
    } finally {
      cleanupAccEnv(env);
    }
  }
  // 形态⑦ duty:[null, 合法条目]＋strict on → bus_claim：畸形丢、合法存活 → 无 as_tag 认领给可读 UNKNOWN_SESSION
  {
    const env = setupAccEnv([
      { id: "A", ide: "claude-code", token: "tok-A" },
      { id: "B", ide: "cursor", token: "tok-B" },
    ]);
    try {
      const A = env.principal("A");
      const B = env.principal("B");
      env.rt.join(A, env.ws("ws1"));
      env.rt.join(B, env.ws("ws1"));
      env.rt.principals.issued = [
        { ide: "claude-code", name: "bus-dsh", token: "tok-A", agent_id: "A", at: new Date(T0).toISOString() },
        { ide: "cursor", name: "bus-zcode", token: "tok-B", agent_id: "B", at: new Date(T0).toISOString() },
      ];
      env.rt.savePrincipals();
      writeSeatsFile(env.home, validRosterDoc());
      writeDutyRaw(env.home, JSON.stringify({ schema_version: 1, duty: [null, { seat: "参议", seal: "bus-dsh", agent_id: "A", tag: "dsh-20251009-a", claimed_at: new Date(T0).toISOString() }], superseded: [] }));
      writeJsonAtomic(path.join(env.home, "config.json"), { schema_version: 1, port: 17341, strict_session: true, as_tag_infer: false }); // 解析层 v2：本用例钉 strict 基线，infer 关（开语义归 acc-25）
      env.restart();
      const A2 = env.principal("A");
      const B2 = env.principal("B");
      assert.equal(env.rt.strictSession, true);
      assert.equal(env.rt.duty.dropped, 1, "畸形条目计数 1");
      assert.equal(env.rt.duty.duty.length, 1, "合法条目存活");
      const t1 = env.rt.opDelegate(B2, { to: A2.agent_id, intent: "形态⑦", workspace_root: ws1of(env), cross_project: true });
      const refused = busThrow(() => env.rt.opClaim(A2, { task_id: t1.task_id, workspace_root: ws1of(env) }), "UNKNOWN_SESSION");
      assert.match(refused.message, /严格模式/, "形态⑦：strict 下当值 agent 无 as_tag 认领＝可读 BusError（非 TypeError reading 'agent_id'）");
      // 同一畸形表下 opSeats 照常工作
      const s = env.rt.opSeats(A2);
      assert.equal(s.ok, true);
      assert.equal(s.warnings.length, 1);
      assert.equal(s.seats.find((x) => x.seat === "参议")!.occupancy[0]!.tag, "dsh-20251009-a", "合法条目的占用视图完好");
    } finally {
      cleanupAccEnv(env);
    }
  }
  // 附形态：坏 JSON／错类型 → 空态不抛
  {
    const env = setupDutyEnv();
    try {
      writeDutyRaw(env.home, "{oops");
      env.restart();
      const s = env.rt.opSeats(env.principal("A"));
      assert.equal(s.ok, true, "坏 JSON：bus_seats 不抛");
      assert.equal(s.duty.length, 0);
      const c = env.rt.opCheckin(env.principal("A"), { seat: "参议" });
      assert.equal(c.ok, true, "坏 JSON：checkin 空态回归");
    } finally {
      cleanupAccEnv(env);
    }
  }
  {
    const env = setupDutyEnv();
    try {
      writeDutyRaw(env.home, JSON.stringify({ schema_version: 1, duty: "x", superseded: 5 }));
      env.restart();
      const s = env.rt.opSeats(env.principal("A"));
      assert.equal(s.ok, true, "错类型：bus_seats 不抛");
      assert.equal(s.duty.length, 0);
      assert.ok(s.warnings.length >= 1, "错类型计入 dropped warning");
    } finally {
      cleanupAccEnv(env);
    }
  }
});

// ══════════════════════════════════════════════════════════════════════════
// R1（t-0029）：真机 as_tag 全链——真 shim 子进程（stdio）→ 真 HTTP 上游 → opClaim 收到参数。
// 这正是 R9 防线的端到端证据：若 shim 的 schema 漏改 as_tag，zod 会静默剥除，
// holder_session/session_tag 缺失 → 本测红。acc-11 只验转发路径本身，这里补带参透传。
// ══════════════════════════════════════════════════════════════════════════
test("P2-r1 真机 as_tag 全链：真 shim 子进程点卯/带 as_tag 认领 → 上游收到该参数（holder_session＋盘上事件行）", async () => {
  const root = tmpRoot("bus-acc16-r1-");
  let srv: StartResult | null = null;
  let shim: ShimClient | null = null;
  try {
    const home = path.join(root, "home");
    fs.mkdirSync(home, { recursive: true });
    saveConfig(home, PORT_BASE + 70);
    writeJsonAtomic(path.join(home, "config.json"), { schema_version: 1, port: PORT_BASE + 70, as_tag_infer: false }); // 解析层 v2：r1 钉协议链基线（无 as_tag＝盘上无 session_tag），infer 开语义归 acc-25
    const m1 = mintPrincipal({ home, ide: "cursor", name: "cursor-main" });
    const m2 = mintPrincipal({ home, ide: "cursor", name: "cursor-second" });
    // 单席编制：参议/seal=cursor-main/duty 含 entry/review=L1-lead/resident —— 恰好同时满足 V1-V9（V2 名册＝mint 出的封号）
    writeSeatsFile(home, { schema_version: 1, seats: [{ seat: "参议", seal: "cursor-main", duty: ["entry", "sort"], review: "L1-lead", resident: true }], vacated: [] });
    const wsDir = path.join(root, "ws1");
    fs.mkdirSync(wsDir, { recursive: true });
    const wsDirF = wsDir.replaceAll("\\", "/");
    srv = await startServer({ home, port: PORT_BASE + 70 });
    shim = await connectShimProc(home, "cursor-main", PORT_BASE + 70);
    // ① 经 shim 点卯（IDE→stdio shim→HTTP→opCheckin）
    const ci = await shim.callTool({ name: "bus_checkin", arguments: { seat: "参议" } });
    assert.notEqual(ci.isError, true, `shim 点卯失败：${ci.content?.[0]?.text ?? "?"}`);
    const checkinPayload = JSON.parse(ci.content![1]!.text) as { ok: boolean; tag: string };
    assert.equal(checkinPayload.ok, true);
    const tag = checkinPayload.tag;
    assert.match(tag, /^main-\d{8}-a$/, "tag＝{seal短名}-{YYYYMMDD}-{序号}（cursor-main 第二段＝main）");
    // ② 测试侧（不经 shim）委派一个 ready 任务给 shim agent
    const rt = srv.runtime;
    const p1 = rt.findPrincipal(m1.token)!;
    const p2 = rt.findPrincipal(m2.token)!;
    const d = rt.opDelegate(p2, { to: p1.agent_id, intent: "R1 真机全链", workspace_root: wsDirF, cross_project: true });
    // ③ 经 shim 认领并带 as_tag——参数必须穿过 shim schema 到达上游 op
    const cl = await shim.callTool({ name: "bus_claim", arguments: { task_id: d.task_id, workspace_root: wsDirF, as_tag: tag } });
    assert.notEqual(cl.isError, true, `shim 认领失败：${cl.content?.[0]?.text ?? "?"}`);
    const claimPayload = JSON.parse(cl.content![1]!.text) as { task: { holder_session?: string } };
    assert.equal(claimPayload.task.holder_session, tag, "上游 opClaim 真实收到 as_tag（holder_session＝tag）");
    // ④ 盘上事件行证据
    const raw = fs.readFileSync(path.join(wsDir, ".agent-bus", "events.jsonl"), "utf8");
    assert.ok(raw.includes("session_tag"), "events.jsonl 原文含 session_tag");
    const lines = raw.split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as BusEvent);
    const claimedLine = lines.find((e) => e.kind === "task.claimed" && e.task_id === d.task_id)!;
    assert.equal(claimedLine.session_tag, tag, "盘上 task.claimed 行 session_tag＝as_tag 原文");
    // ⑤ 对照：经 shim 不带 as_tag 认领依旧旧语义（shim 不强塞字段）
    const t2 = rt.opDelegate(p2, { to: p1.agent_id, intent: "R1 对照无 tag", workspace_root: wsDirF, cross_project: true });
    const cl2 = await shim.callTool({ name: "bus_claim", arguments: { task_id: t2.task_id, workspace_root: wsDirF } });
    assert.notEqual(cl2.isError, true);
    const raw2 = fs.readFileSync(path.join(wsDir, ".agent-bus", "events.jsonl"), "utf8");
    const lines2 = raw2.split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as BusEvent);
    const claimed2 = lines2.find((e) => e.kind === "task.claimed" && e.task_id === t2.task_id)!;
    assert.ok(!("session_tag" in claimed2), "无 as_tag 的 shim 认领：盘上无该键");
  } finally {
    if (shim) await shim.close();
    if (srv) await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("P3-a..d 项目本位 P-3 认领拦截（批④）：宰相层拒普通单／review_tier 豁免／cross_project 豁免／池席不受限", () => {
  const env = setupDutyEnv();
  try {
    const A = env.principal("A");
    const B = env.principal("B");
    // 环境编制（覆盖 setupDutyEnv 默认落盘）：两席＋tag 生成依赖 seal——A 点「参议」(bus-dsh)、B 点「中书」(bus-zcode)
    writeSeatsFile(env.home, { schema_version: 1, seats: [
      { seat: "参议", seal: "bus-dsh", duty: ["sort"], review: "L1-lead", resident: true },
      { seat: "中书", seal: "bus-zcode", duty: ["entry", "draft"], review: "none", resident: true },
    ], vacated: [] });
    const tagA = env.rt.opCheckin(A, { seat: "参议", workspace: ws1of(env) }).tag;
    // P3-a 宰相层（duty 来源）认领项目内普通单 → 拒；报错必须复述豁免两通道（堂议甲：防后人当 bug 移除）
    const plain = env.rt.opDelegate(B, { to: "A", intent: "项目内普通单", workspace_root: ws1of(env) }).task_id;
    const e3a = busThrow(() => env.rt.opClaim(A, { task_id: plain, workspace_root: ws1of(env), as_tag: tagA }), "VALIDATION_ERROR");
    assert.match(e3a.message, /项目本位制：宰相层当值/);
    assert.match(e3a.message, /豁免两通道/);
    assert.equal((e3a.details as { source?: string }).source, "duty", "details.source=duty（sessionTagSourceOf 判据可观测）");
    // P3-b 复核单豁免：review_tier 非空一律放行（宰相层项目内唯一合法入场券）
    const review = env.rt.opDelegate(B, { to: "A", intent: "复核单", workspace_root: ws1of(env), review_tier: "L1-lead" }).task_id;
    assert.equal(env.rt.opClaim(A, { task_id: review, workspace_root: ws1of(env), as_tag: tagA }).ok, true, "review_tier 豁免放行");
    // P3-c 跨项目协调单豁免：cross_project:true 放行
    const coord = env.rt.opDelegate(B, { to: "A", intent: "跨项目协调单", workspace_root: ws1of(env), cross_project: true }).task_id;
    assert.equal(env.rt.opClaim(A, { task_id: coord, workspace_root: ws1of(env), as_tag: tagA }).ok, true, "cross_project 豁免放行");
    // P3-d 池席来源不受限：点池席（惰性铸池，公开 API）后以池席 as_tag 认领普通单放行
    env.rt.opCheckin(A, { seat: "池访客", workspace: ws1of(env) });
    const plain2 = env.rt.opDelegate(B, { to: "A", intent: "池席接的项目内普通单", workspace_root: ws1of(env) }).task_id;
    assert.equal(env.rt.opClaim(A, { task_id: plain2, workspace_root: ws1of(env), as_tag: "池访客" }).ok, true, "池席来源认领放行");
  } finally {
    cleanupAccEnv(env);
  }
});
