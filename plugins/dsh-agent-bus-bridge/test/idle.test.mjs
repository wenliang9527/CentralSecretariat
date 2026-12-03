// idle.test.mjs — 桥侧自动挂印（上朝制 P-b，提案 §2.2 双判据）。
//
// 钉死的事故（每个用例对应一段真实教训）：
//   · t-0040 P0：claimed_at 口径首轮挂掉 29h 活条目 → 桥永久静默——本文件的
//     「唯一可路由条目超阈值不得停止投递」集成用例就是它的墓碑；
//   · t-0039 硬约束 3／t-0040 3.1：写回丢未知字段／吞 reason——保留字段用例钉死；
//   · t-0025：无法验证 ≠ 验证失败——探活不可验证／形状不认识只报警用例钉死；
//   · 2026-11-20 御批「全局身份不需要自动挂印」：全局编制席（seats.json resident:true）判挂
//     一律降 keep＋报警（机器不代行人事）——豁免映射／名单不可读阻断两族用例钉死。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { judgeDutyEntry, sweepOnDuty, loadGlobalSeats, loadAgentSeen, isConclusiveDeath, RETIRED_BY, sweepPoolHeartbeats, dedupeAlarms } from "../src/idle.js";
import { runTick } from "../src/tick.js";
import { emptyState } from "../src/state.js";
import { makeBusDir, appendRows, createdEvent } from "./helpers.mjs";

const NOW = Date.parse("2026-11-17T12:00:00.000Z");
const H = 3600_000;

/** 造一条当值条目（字段与真机 on-duty.json 对齐，含自由字段）。 */
function dutyEntry(over) {
  return {
    seat: "参议",
    seal: "bus-dsh",
    agent_id: "dsh-demo",
    tag: "session-tag-demo",
    workspace: "d:/ws",
    session_id: "session-de-00001",
    session: "DSH 常驻会话",
    claimed_at: "2026-11-16T00:18:40.000Z",
    ...over,
  };
}

function writeOnDuty(dir, doc) {
  const file = path.join(dir, "on-duty.json");
  fs.writeFileSync(file, JSON.stringify(doc, null, 2) + "\n", "utf8");
  return file;
}

function readOnDutyFile(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

// ── judgeDutyEntry：判据矩阵 ────────────────────────────────────────────────

test("判据①：session_id 缺失 → 挂印（KEYuser 红点正主）", () => {
  const r = judgeDutyEntry(dutyEntry({ session_id: null }), { now: NOW, idleThresholdMs: 6 * H });
  assert.equal(r.verdict, "retire");
  assert.match(r.reason, /session_id 缺失/);
});

test("判据④：心跳超 6h → 挂印，且**不调探活**（心跳是正向证据，探活不必做）", () => {
  const entry = dutyEntry({ bridge_seen_at: new Date(NOW - 7 * H).toISOString() });
  const r = judgeDutyEntry(entry, { now: NOW, idleThresholdMs: 6 * H, probeResult: { ok: true } });
  assert.equal(r.verdict, "retire");
  assert.match(r.reason, /休眠超时/);
});

test("判据④边界：心跳恰好 6h 内 → 不挂", () => {
  const entry = dutyEntry({ bridge_seen_at: new Date(NOW - 5 * H).toISOString() });
  const r = judgeDutyEntry(entry, { now: NOW, idleThresholdMs: 6 * H, probeResult: { ok: true } });
  assert.equal(r.verdict, "keep");
});

test("判据②：DSH 形状 + 探活 NotFound → 挂印（死会话）", () => {
  const r = judgeDutyEntry(dutyEntry({}), { now: NOW, idleThresholdMs: 6 * H, probeResult: { ok: false, code: "sessionNotFound", detail: "x" } });
  assert.equal(r.verdict, "retire");
  assert.match(r.reason, /sessionNotFound/);
});

test("判据②边界：探活不可验证（resolve-threw）→ **不挂**只报警（t-0025：无法验证≠验证失败）", () => {
  const r = judgeDutyEntry(dutyEntry({}), { now: NOW, idleThresholdMs: 6 * H, probeResult: { ok: false, code: "resolve-threw", detail: "boom" } });
  assert.equal(r.verdict, "keep");
  assert.match(r.alarm, /无法验证/);
});

test("判据②边界：宿主服务缺席（no-session-controller）→ 不挂（那是桥没能力问，不是会话死了）", () => {
  const r = judgeDutyEntry(dutyEntry({}), { now: NOW, idleThresholdMs: 6 * H, probeResult: { ok: false, code: "no-session-controller" } });
  assert.equal(r.verdict, "keep");
});

test("判据③：心跳 29h 超阈值 → 挂，探活成功救不了（B 案设计：心跳对可探活形状是活跃度证据）", () => {
  const entry = dutyEntry({ claimed_at: "2026-11-16T00:18:40.000Z", bridge_seen_at: new Date(NOW - 29 * H).toISOString() });
  // DSH 形状：判据③心跳先开（超 6h）→ 挂，探活不必做。**探活成功救不了心跳**——这正是 B 案设计。
  const r = judgeDutyEntry(entry, { now: NOW, idleThresholdMs: 6 * H, probeResult: { ok: true } });
  assert.equal(r.verdict, "retire");
  // 对照组：心跳新鲜 + 探活成功 → 活
  const fresh = judgeDutyEntry(dutyEntry({ bridge_seen_at: new Date(NOW - 1 * H).toISOString() }), {
    now: NOW, idleThresholdMs: 6 * H, probeResult: { ok: true },
  });
  assert.equal(fresh.verdict, "keep");
});

test("判据②-a：kimi 形状 + 个体 43h 超时 → 挂（御史原景 session_dbfd 形状——个体源穿透形状豁免）", () => {
  const r = judgeDutyEntry(
    dutyEntry({ seat: "御史", agent_id: "kimi-demo", session_id: "session_dbfd3239", bridge_seen_at: new Date(NOW - 5 * 60_000).toISOString() }),
    { now: NOW, idleThresholdMs: 6 * H, agentSeen: new Map([["kimi-demo", NOW - 43 * H]]) },
  );
  assert.equal(r.verdict, "retire", "个体源可用时形状豁免不再吞掉失位判定");
  assert.match(r.reason, /台账个体活动超 6h/);
});

test("判据②-a 反向：kimi 形状 + 个体活跃 → keep＋形状 alarm（原文本，探活豁免语义保留）", () => {
  const r = judgeDutyEntry(
    dutyEntry({ seat: "右相", agent_id: "zc-demo", session_id: "sess-de-00003", bridge_seen_at: new Date(NOW - 29 * H).toISOString() }),
    { now: NOW, idleThresholdMs: 6 * H, agentSeen: new Map([["zc-demo", NOW - 1 * H]]) },
  );
  assert.equal(r.verdict, "keep");
  assert.match(r.alarm, /形状不认识/);
});

test("t-0044 须改 2 钉死：sess_ 形状 + 心跳超阈值 → **仍只报警不挂印**（形状豁免先于心跳）", () => {
  // 原实现心跳判在形状之前，sess_ 条目心跳一超时就被挂——把 §2.2 判据③「只报警不挂印」架空。
  // 本用例钉死修正后的顺序：不可探活形状整条豁免心跳判据（t-0025：无法验证≠验证失败）。
  const r = judgeDutyEntry(
    dutyEntry({ seat: "中书", session_id: "sess-de-00003", bridge_seen_at: new Date(NOW - 29 * H).toISOString() }),
    { now: NOW, idleThresholdMs: 6 * H },
  );
  assert.equal(r.verdict, "keep", "sess_ 形状心跳超时也不得挂印");
  assert.match(r.alarm, /形状不认识/);
});

test("判据③：zcode sess_ 形状 → 只报警不挂印（形状不认识≠死会话）", () => {
  const r = judgeDutyEntry(dutyEntry({ session_id: "sess-de-00003", seat: "中书", workspace: "d:/ws" }), {
    now: NOW, idleThresholdMs: 6 * H,
  });
  assert.equal(r.verdict, "keep");
  assert.match(r.alarm, /形状不认识/);
});

// ── 判据③ 双源定判（失位闸个体化修向，2026-12-03）──────────────────────────
// 病理锚（御史实证 2026-12-02）：kimi-demo 台账最后活动 22h+ 而 duty 条目不清——
// bridge_seen_at 按**账**刷新（同工作区任何人产生 task.*/agent.* 就全员续命），高活性
// 工作区里桥扫描批/值守器自己就在产事件 → 五席同值 → 个体失位永不超时＝判据架空。

test("判据③-a：台账个体活动超阈值 → 挂，**账级心跳新鲜救不了**（架空修复主锚）", () => {
  // 账级 bridge_seen_at 刚被同账他人活性续命（几分钟前），但该条目 agent 个体 29h 无总线活动
  const entry = dutyEntry({ agent_id: "kimi-demo", bridge_seen_at: new Date(NOW - 5 * 60_000).toISOString() });
  const r = judgeDutyEntry(entry, {
    now: NOW, idleThresholdMs: 6 * H,
    agentSeen: new Map([["kimi-demo", NOW - 29 * H]]),
    probeResult: { ok: true }, // 探活成功也救不了：个体活动是失位本征证据（活着但占编制不干活）
  });
  assert.equal(r.verdict, "retire");
  assert.match(r.reason, /台账个体活动超 6h/);
  assert.match(r.reason, /agent=kimi-demo/);
});

test("判据③-a 反向：个体活跃推翻账级嫌疑 → 不挂（账级超时但个体 1h 前有活动）", () => {
  // 账级心跳 29h 前的旧值（桥没在跑），但个体 1h 前还在调总线——个体是准信号，不误挂
  const entry = dutyEntry({ agent_id: "dsh-demo", bridge_seen_at: new Date(NOW - 29 * H).toISOString() });
  const r = judgeDutyEntry(entry, {
    now: NOW, idleThresholdMs: 6 * H,
    agentSeen: new Map([["dsh-demo", NOW - 1 * H]]),
    probeResult: { ok: true },
  });
  assert.equal(r.verdict, "keep", "个体活跃不得因账级旧心跳误挂");
});

test("判据③-a 边界：个体恰好 5h（阈值内）→ 不挂，探活照做", () => {
  const r = judgeDutyEntry(dutyEntry({ agent_id: "dsh-demo" }), {
    now: NOW, idleThresholdMs: 6 * H,
    agentSeen: new Map([["dsh-demo", NOW - 5 * H]]),
    probeResult: { ok: true },
  });
  assert.equal(r.verdict, "keep");
});

test("判据③-b 回落：册可读但查无此人 → 账级判据照挂，reason 注明个体源缺席", () => {
  const entry = dutyEntry({ agent_id: "ghost-x", bridge_seen_at: new Date(NOW - 29 * H).toISOString() });
  const r = judgeDutyEntry(entry, {
    now: NOW, idleThresholdMs: 6 * H,
    agentSeen: new Map([["kimi-demo", NOW - 1 * H]]), // 册上有别人、没有 ghost-x
  });
  assert.equal(r.verdict, "retire", "个体源缺席回落账级，账级超时照挂");
  assert.match(r.reason, /个体源缺席（册查无 agent=ghost-x）/);
});

test("判据③-b alarm：册查无此人＋账级未超时 → keep＋alarm 留痕一次（指纹去重防噪）", () => {
  const r = judgeDutyEntry(dutyEntry({ agent_id: "ghost-x", bridge_seen_at: new Date(NOW - 1 * H).toISOString() }), {
    now: NOW, idleThresholdMs: 6 * H,
    agentSeen: new Map([["kimi-demo", NOW - 1 * H]]),
    probeResult: { ok: true },
  });
  assert.equal(r.verdict, "keep");
  assert.match(r.alarm, /个体活动源缺席/);
  assert.match(r.alarm, /agent=ghost-x/);
});

test("判据③-b 静默回落：agentSeen=null（册不可读）→ 行为＝个体化之前（旧文案，无新 alarm）", () => {
  const entry = dutyEntry({ agent_id: "dsh-demo", bridge_seen_at: new Date(NOW - 29 * H).toISOString() });
  const r = judgeDutyEntry(entry, { now: NOW, idleThresholdMs: 6 * H, agentSeen: null, probeResult: undefined });
  assert.equal(r.verdict, "retire", "册不可读回落账级判据");
  assert.match(r.reason, /bridge_seen_at 心跳超 6h/);
  assert.equal(r.alarm, undefined, "静默回落不添噪音");
});

test("判据③-a×⓪ 全局席：御史个体 43h 超时（实证原景）→ 判挂降 keep＋报警含原判（机器不代行人事）", () => {
  const r = judgeDutyEntry(
    dutyEntry({ seat: "御史", agent_id: "kimi-demo", bridge_seen_at: new Date(NOW - 5 * 60_000).toISOString() }),
    { now: NOW, idleThresholdMs: 6 * H, agentSeen: new Map([["kimi-demo", NOW - 43 * H]]), globalSeat: true },
  );
  assert.equal(r.verdict, "keep", "全局席降 keep——失位出口＝本人 checkout／常政明旨");
  assert.match(r.alarm, /台账个体活动超 6h/, "原判可观测——报警浮出，人再决断");
  assert.match(r.alarm, /不自动挂印/);
});

test("loadAgentSeen：principals.json → Map（键=last_active_ms，业务事件时刻）；缺文件/损坏 → null；BOM 剥除", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "idle-agents-"));
  const file = path.join(dir, "principals.json");
  // BOM 头（Windows 写者偶发）也要接得住
  fs.writeFileSync(file, "\uFEFF" + JSON.stringify({ schema_version: 1, principals: [
    { agent_id: "zc-demo", last_active_ms: 1234 },
    { agent_id: "kimi-demo", last_active_ms: 5678 },
    { agent_id: "trae-demo" }, // 无 last_active_ms（部署后无业务事件）→ 不入 Map
    { agent_id: "cli-only", last_seen_ms: 999 }, // 只有 last_seen（CLI 读操作）**不认**——探针续命免疫锚
    "junk-row", // 畸形行跳过
  ], issued: [] }));
  const m = loadAgentSeen(dir);
  assert.ok(m instanceof Map);
  assert.equal(m.get("zc-demo"), 1234);
  assert.equal(m.get("kimi-demo"), 5678);
  assert.equal(m.size, 2, "无 last_active_ms 的条目不入投影；last_seen_ms 不是个体源（探针会刷它）");
  assert.equal(loadAgentSeen(path.join(dir, "no-such-dir")), null, "缺文件 → null");
  fs.writeFileSync(file, "{broken");
  assert.equal(loadAgentSeen(dir), null, "损坏 → null");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("sweep 级：缺省自读同层 principals.json——个体超时挂印落 superseded（探活零调用）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "idle-sweep-agent-"));
  fs.writeFileSync(path.join(dir, "seats.json"), JSON.stringify({ schema_version: 1, seats: [] }));
  fs.writeFileSync(path.join(dir, "principals.json"), JSON.stringify({ schema_version: 1, principals: [
    { agent_id: "kimi-demo", last_active_ms: NOW - 29 * H },
  ], issued: [] }));
  const file = writeOnDuty(dir, {
    schema_version: 1,
    duty: [dutyEntry({ seat: "御史", agent_id: "kimi-demo", bridge_seen_at: new Date(NOW - 5 * 60_000).toISOString() })],
    superseded: [],
  });
  let probeCalls = 0;
  const report = await sweepOnDuty({
    onDutyPath: file,
    ledgers: [{ key: "main", workspaceRoot: "d:/ws", busDir: path.join(dir, "bus") }],
    businessLedgerKeys: new Set(),
    idleThresholdMs: 6 * H,
    now: NOW,
    probe: async () => { probeCalls += 1; return { ok: true }; },
    host: {},
  });
  assert.equal(report.retired.length, 1, "账级心跳新鲜但个体 29h → 挂（架空修复端到端）");
  assert.match(report.retired[0].reason, /台账个体活动/);
  assert.equal(probeCalls, 0, "个体超时跳过探活（判据已定挂，不花探活往返）");
  const after = readOnDutyFile(file);
  assert.equal(after.duty.length, 0);
  assert.equal(after.superseded[0].superseded_by, RETIRED_BY);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("isConclusiveDeath：只认 *not*found 系死亡码", () => {
  assert.equal(isConclusiveDeath("sessionNotFound"), true);
  assert.equal(isConclusiveDeath("session-not-found"), true);
  assert.equal(isConclusiveDeath("agent_not_found"), true);
  assert.equal(isConclusiveDeath("no-session-controller"), false);
  assert.equal(isConclusiveDeath("resolve-threw"), false);
  assert.equal(isConclusiveDeath(undefined), false);
});

// ── sweepOnDuty：清扫与写盘纪律 ────────────────────────────────────────────

test("清扫：业务事件刷心跳 + 首见条目补初值", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "idle-sweep-"));
  const freshSeen = new Date(NOW - 1 * H).toISOString();
  const file = writeOnDuty(dir, {
    schema_version: 1,
    duty: [
      dutyEntry({ seat: "参议", workspace: "D:/WS", bridge_seen_at: freshSeen }), // 业务事件账 → 刷新
      dutyEntry({ seat: "中书", session_id: "sess-de-00003", workspace: "d:/ws" }), // 同账无心跳 → 首见初始化
    ],
    superseded: [],
  });
  const report = await sweepOnDuty({
    onDutyPath: file,
    ledgers: [{ key: "d:/ws/.agent-bus", busDir: "d:/ws/.agent-bus", workspaceRoot: "d:/ws", name: "ws" }],
    businessLedgerKeys: new Set(["d:/ws/.agent-bus"]),
    idleThresholdMs: 6 * H,
    now: NOW,
    probe: async () => ({ ok: true }),
  });
  assert.equal(report.changed, true);
  assert.equal(report.retired.length, 0);
  assert.equal(report.refreshed, 1);
  assert.equal(report.initialized, 1, "同账无心跳条目首见初始化（t-0044 后初始化只发生在盯防面内）");
  const after = readOnDutyFile(file);
  assert.equal(after.duty.length, 2);
  assert.equal(Date.parse(after.duty[0].bridge_seen_at), NOW, "workspace 大小写归一后命中（D:/WS ≡ d:/ws）");
  assert.equal(Date.parse(after.duty[1].bridge_seen_at), NOW, "首见初始化");
  assert.equal(after.duty[0].bridge_seen_at, new Date(NOW).toISOString());
  fs.rmSync(dir, { recursive: true, force: true });
});

test("清扫：挂印条目移 superseded，**未知字段原样保留**（t-0040 3.1）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "idle-retire-"));
  const file = writeOnDuty(dir, {
    schema_version: 1,
    duty: [
      dutyEntry({ session_id: null, acting: true, custom_field: { keep: "me" } }), // 判据①
      dutyEntry({ seat: "中书", session_id: "sess_x", workspace: "d:/ws", bridge_seen_at: new Date(NOW - 1 * H).toISOString() }), // 保留
    ],
    superseded: [{ seat: "旧席", tag: "t-old" }],
  });
  const logs = [];
  const report = await sweepOnDuty({
    onDutyPath: file,
    ledgers: [{ key: "d:/ws/.agent-bus", busDir: "d:/ws/.agent-bus", workspaceRoot: "d:/ws", name: "ws" }],
    businessLedgerKeys: new Set(),
    globalSeats: new Set(), // 存量行为用例：名单已知且为空（全局席豁免另族钉）
    idleThresholdMs: 6 * H,
    now: NOW,
    probe: async () => assert.fail("判据①挂印不应探活"),
    log: (l) => logs.push(l),
  });
  assert.equal(report.retired.length, 1);
  assert.match(report.retired[0].reason, /session_id 缺失/);
  const after = readOnDutyFile(file);
  assert.equal(after.duty.length, 1);
  assert.equal(after.duty[0].seat, "中书");
  assert.equal(
    after.duty[0].bridge_seen_at,
    new Date(NOW - 1 * H).toISOString(),
    "存活条目字段保留（业务集为空 → 心跳不被刷，原值不动）",
  );
  assert.equal(after.superseded.length, 2);
  const gone = after.superseded[1];
  assert.equal(gone.acting, true, "自由字段 acting 保留");
  assert.deepEqual(gone.custom_field, { keep: "me" }, "自由字段 custom_field 保留");
  assert.equal(gone.superseded_by, RETIRED_BY);
  assert.equal(Date.parse(gone.superseded_at), NOW);
  assert.match(gone.superseded_reason, /session_id 缺失/);
  assert.ok(fs.existsSync(`${file}.bak`), "写前 .bak");
  assert.ok(logs.some((l) => l.includes("挂印：")), "挂印留日志");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("清扫：探活 NotFound → 挂印；探活只对形状合法条目发生", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "idle-probe-"));
  const file = writeOnDuty(dir, {
    schema_version: 1,
    duty: [dutyEntry({ bridge_seen_at: new Date(NOW - 1 * H).toISOString() })],
    superseded: [],
  });
  let probeCalls = 0;
  const report = await sweepOnDuty({
    onDutyPath: file,
    ledgers: [{ key: "d:/ws/.agent-bus", busDir: "d:/ws/.agent-bus", workspaceRoot: "d:/ws", name: "ws" }],
    businessLedgerKeys: new Set(),
    globalSeats: new Set(), // 存量行为用例：名单已知且为空
    idleThresholdMs: 6 * H,
    now: NOW,
    probe: async () => { probeCalls += 1; return { ok: false, code: "sessionNotFound" }; },
  });
  assert.equal(probeCalls, 1);
  assert.equal(report.retired.length, 1);
  assert.match(report.retired[0].reason, /sessionNotFound/);
  const after = readOnDutyFile(file);
  assert.equal(after.duty.length, 0);
  assert.equal(after.superseded.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("清扫：无变化不写盘（mtime 不动）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "idle-quiet-"));
  const file = writeOnDuty(dir, {
    schema_version: 1,
    duty: [dutyEntry({ bridge_seen_at: new Date(NOW - 1 * H).toISOString() })],
    superseded: [],
  });
  const before = fs.statSync(file).mtimeMs;
  const report = await sweepOnDuty({
    onDutyPath: file,
    ledgers: [],
    businessLedgerKeys: new Set(),
    idleThresholdMs: 6 * H,
    now: NOW,
    probe: async () => ({ ok: true }),
  });
  assert.equal(report.changed, false);
  assert.equal(fs.statSync(file).mtimeMs, before, "无变化不磨盘");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("清扫：表不可读/版本不认识 → 不碰文件", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "idle-bad-"));
  const file = writeOnDuty(dir, { schema_version: 99, duty: [dutyEntry({ session_id: null })], superseded: [] });
  const report = await sweepOnDuty({
    onDutyPath: file, ledgers: [], businessLedgerKeys: new Set(), idleThresholdMs: 6 * H, now: NOW,
  });
  assert.equal(report.changed, false);
  assert.ok(report.reason);
  assert.equal(readOnDutyFile(file).schema_version, 99, "看不懂的表不改");
  fs.rmSync(dir, { recursive: true, force: true });
});

// ── t-0044 须改 1：盯防面外的条目整条不判定（§2.5「无桥工作区永不自动挂印」）────

test("t-0044 须改 1：不在盯防面的条目心跳超时也**零挂印**，报警留痕，文件不动", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "idle-unwatched-"));
  const file = writeOnDuty(dir, {
    schema_version: 1,
    duty: [
      // 池章京甲在 d:/otherproject——桥只盯 d:/ws（t-0044 检单 §2 的真机形状）
      dutyEntry({ seat: "池章京甲", workspace: "d:/otherproject", bridge_seen_at: new Date(NOW - 7 * H).toISOString() }),
      // 参照组：盯防面内 + 心跳超时 → 照挂（证明跳过只发生在盯防面外）
      dutyEntry({ seat: "参议", workspace: "d:/ws", bridge_seen_at: new Date(NOW - 7 * H).toISOString() }),
    ],
    superseded: [],
  });
  const report = await sweepOnDuty({
    onDutyPath: file,
    ledgers: [{ key: "d:/ws/.agent-bus", busDir: "d:/ws/.agent-bus", workspaceRoot: "d:/ws", name: "ws" }],
    businessLedgerKeys: new Set(),
    globalSeats: new Set(), // 存量行为用例：名单已知且为空
    idleThresholdMs: 6 * H,
    now: NOW,
    probe: async () => ({ ok: true }),
  });
  assert.equal(report.retired.length, 1, "只挂盯防面内的参议");
  assert.equal(report.retired[0].seat, "参议");
  assert.ok(report.alarms.some((a) => a.seat === "池章京甲" && a.text.includes("不在本桥盯防面")), "盯防面外须报警留痕（非静默跳过）");
  const after = readOnDutyFile(file);
  assert.equal(after.duty.length, 1);
  assert.equal(after.duty[0].seat, "池章京甲", "盯防面外条目原样保留在 duty");
  assert.equal(after.duty[0].bridge_seen_at, new Date(NOW - 7 * H).toISOString(), "不初始化不刷新（对它无意义）");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("t-0044 一般 3：superseded 超 200 条裁头保尾（防单调膨胀）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "idle-cap-"));
  const oldRows = Array.from({ length: 210 }, (_, i) => ({ seat: `旧${i}`, tag: `t-${i}` }));
  const file = writeOnDuty(dir, {
    schema_version: 1,
    duty: [dutyEntry({ session_id: null })], // 触发一次挂印
    superseded: oldRows,
  });
  const report = await sweepOnDuty({
    onDutyPath: file,
    ledgers: [{ key: "d:/ws/.agent-bus", busDir: "d:/ws/.agent-bus", workspaceRoot: "d:/ws", name: "ws" }],
    businessLedgerKeys: new Set(),
    globalSeats: new Set(), // 存量行为用例：名单已知且为空
    idleThresholdMs: 6 * H,
    now: NOW,
  });
  assert.equal(report.retired.length, 1);
  assert.equal(report.supersededCount, 200, "写回裁到 200");
  const after = readOnDutyFile(file);
  assert.equal(after.superseded.length, 200);
  assert.equal(after.superseded[0].seat, "旧11", "裁头：最老的 11 条被裁（210 旧 + 1 新 = 211 → 保尾 200）");
  assert.equal(after.superseded[199].superseded_by, RETIRED_BY, "保尾：最新挂印的在尾部");
  fs.rmSync(dir, { recursive: true, force: true });
});

// ── 全局编制豁免（2026-11-20 御批「全局身份不需要自动挂印」）──────────────────
// 背景：今晨 08:38 桥把**在跑**的左相会话判死挂印（bridge_seen_at 心跳 6h）——宰相制后
// 全局三席是常设编制：机器判挂＝机器代行人事变更，且空窗期 L1-lead 复核静默无人。

test("全局席·判据③映射：左相心跳超时 → keep＋报警；对照非编制席照挂", () => {
  const zuoxiang = dutyEntry({ seat: "左相", tag: "session-tag-demo", bridge_seen_at: new Date(NOW - 7 * H).toISOString() });
  const exempt = judgeDutyEntry(zuoxiang, { now: NOW, idleThresholdMs: 6 * H, globalSeat: true });
  assert.equal(exempt.verdict, "keep", "全局席心跳超时不挂");
  assert.match(exempt.alarm, /全局编制席不自动挂印/);
  assert.match(exempt.alarm, /休眠超时/, "原判理由保留在报警里（可观测）");
  assert.match(exempt.alarm, /本人 bus_checkout/, "失位出口写明");
  const mortal = judgeDutyEntry(zuoxiang, { now: NOW, idleThresholdMs: 6 * H });
  assert.equal(mortal.verdict, "retire", "对照组：同一非编制条目判据照旧");
});

test("全局席·判据①映射：session_id 缺失也只报警不挂", () => {
  const r = judgeDutyEntry(dutyEntry({ seat: "御史", session_id: null }), { now: NOW, idleThresholdMs: 6 * H, globalSeat: true });
  assert.equal(r.verdict, "keep");
  assert.match(r.alarm, /全局编制席不自动挂印/);
  assert.match(r.alarm, /session_id 缺失/, "原判理由保留");
});

test("全局席·判据④映射：探活 NotFound 也只报警不挂（车不在≠宰相府裁撤）", () => {
  const r = judgeDutyEntry(dutyEntry({ seat: "右相" }), {
    now: NOW, idleThresholdMs: 6 * H, globalSeat: true, probeResult: { ok: false, code: "sessionNotFound", detail: "x" },
  });
  assert.equal(r.verdict, "keep");
  assert.match(r.alarm, /sessionNotFound/);
});

test("全局席·sweep：名单命中左相零挂印＋报警；名单外访客照挂（现状对照）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "idle-global-"));
  const file = writeOnDuty(dir, {
    schema_version: 1,
    duty: [
      dutyEntry({ seat: "左相", tag: "session-tag-demo", workspace: "d:/ws", bridge_seen_at: new Date(NOW - 7 * H).toISOString() }),
      dutyEntry({ seat: "访客", seal: "bus-kimi", agent_id: "zc-demo", tag: "v-1", session_id: null, workspace: "d:/ws" }), // 判据①：名单外照挂
    ],
    superseded: [],
  });
  const report = await sweepOnDuty({
    onDutyPath: file,
    ledgers: [{ key: "d:/ws/.agent-bus", busDir: "d:/ws/.agent-bus", workspaceRoot: "d:/ws", name: "ws" }],
    businessLedgerKeys: new Set(),
    globalSeats: new Set(["右相", "左相", "御史"]),
    idleThresholdMs: 6 * H,
    now: NOW,
    probe: async () => ({ ok: true }),
  });
  assert.equal(report.retired.length, 1, "只挂名单外的访客");
  assert.equal(report.retired[0].seat, "访客");
  assert.ok(report.alarms.some((a) => a.seat === "左相" && a.text.includes("全局编制席不自动挂印")), "全局席报警留痕（tick 层指纹去重）");
  const after = readOnDutyFile(file);
  assert.equal(after.duty.length, 1);
  assert.equal(after.duty[0].seat, "左相");
  assert.equal(after.duty[0].bridge_seen_at, new Date(NOW - 7 * H).toISOString(), "左相条目原样（无业务事件 → 心跳不动）");
  assert.equal(after.superseded.length, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("全局席·sweep：名单不可读（无 seats.json 且未显式传）→ 阻断一切挂印＋聚合报警", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "idle-noroster-"));
  const file = writeOnDuty(dir, {
    schema_version: 1,
    duty: [dutyEntry({ session_id: null, bridge_seen_at: new Date(NOW - 1 * H).toISOString() })], // 判据①本会挂 → 阻断保留
    superseded: [],
  });
  const report = await sweepOnDuty({
    onDutyPath: file,
    ledgers: [{ key: "d:/ws/.agent-bus", busDir: "d:/ws/.agent-bus", workspaceRoot: "d:/ws", name: "ws" }],
    businessLedgerKeys: new Set(),
    idleThresholdMs: 6 * H,
    now: NOW,
    probe: async () => assert.fail("名单不可读时不应探活（挂印已阻断，探活只为挂印服务）"),
  });
  assert.equal(report.retired.length, 0, "挂印被阻断");
  assert.ok(report.alarms.some((a) => a.text.includes("挂印阻断")), "聚合报警一条");
  const after = readOnDutyFile(file);
  assert.equal(after.duty.length, 1, "判挂条目保留在 duty");
  assert.equal(after.superseded.length, 0);
  assert.equal(report.changed, false, "零写盘（无心跳变化可写）");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("loadGlobalSeats：resident:true 入名单／BOM 剥除／缺失损坏 → null（阻断挂印）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "idle-roster-"));
  const file = path.join(dir, "seats.json");
  const doc = {
    schema_version: 1,
    seats: [
      { seat: "右相", resident: true },
      { seat: "左相", resident: true },
      { seat: "御史", resident: true },
      { seat: "旧参议", resident: false }, // 非常驻不入
      { seat: "无 resident 字段" }, // 缺字段不入
    ],
    vacated: [{ seat: "离任席", resident: true }], // vacated 不在 seats[] → 不入
  };
  fs.writeFileSync(file, "\uFEFF" + JSON.stringify(doc, null, 2), "utf8"); // 带 BOM（真机踩过的坑）
  const roster = loadGlobalSeats(dir);
  assert.deepEqual([...roster].sort(), ["御史", "右相", "左相"].sort());
  assert.equal(loadGlobalSeats(path.join(dir, "no-such-dir")), null, "缺失 → null（调用方须阻断挂印）");
  fs.writeFileSync(file, "{broken", "utf8");
  assert.equal(loadGlobalSeats(dir), null, "损坏 → null（同上）");
  fs.rmSync(dir, { recursive: true, force: true });
});

// ── 集成：唯一可路由条目超阈值时桥不得停止投递（t-0040 定案 #4 的墓碑用例）──────

test("集成：唯一可路由条目心跳超时 → 挂印后路由回落 config，投递**不停**", async () => {
  const bus = makeBusDir("idle-integ-");
  const onDutyDir = fs.mkdtempSync(path.join(os.tmpdir(), "idle-integ-duty-"));
  const onDutyPath = writeOnDuty(onDutyDir, {
    schema_version: 1,
    duty: [
      // 唯一可路由条目：DSH 形状，心跳 7h 前（超 6h 阈值）
      dutyEntry({ bridge_seen_at: new Date(NOW - 7 * H).toISOString() }),
    ],
    superseded: [],
  });
  // 全局编制名单夹具（真机形状：seats.json 与 duty 同目录；条目席「参议」非编制 → 判挂照旧）。
  // 2026-11-20 御批后名单不可读＝阻断挂印——缺了这份夹具，本墓碑用例会因阻断而失去意义。
  fs.writeFileSync(
    path.join(onDutyDir, "seats.json"),
    JSON.stringify({ schema_version: 1, seats: [{ seat: "右相", resident: true }, { seat: "左相", resident: true }] }, null, 2) + "\n",
    "utf8",
  );
  const state = emptyState();
  const sent = [];
  let tick = 0;
  const reports = [];
  const mkCfg = () => ({
    busDir: bus.dir,
    workspaceRoot: "d:/ws",
    ledgers: [{ key: bus.dir.replace(/\\/g, "/").toLowerCase(), busDir: bus.dir, workspaceRoot: "d:/ws", name: "ws" }],
    agentId: "dsh-demo",
    sessionId: "session-config-fallback",
    onDutyPath,
    idleThresholdMs: 6 * H,
    maxBytesPerCycle: 1 << 20,
    maxInjectPerCycle: 1,
    dryRun: false,
    skipBacklogOnFirstRun: false,
    triggerTemplate: "seq={seq} task={taskId}",
    mergedTriggerTemplate: "n={n}",
    promptMode: "queue",
  });
  const baseDeps = {
    wake: async (_host, args) => {
      sent.push({ tick, ...args });
      return { ok: true, status: "idle" };
    },
    probe: async () => ({ ok: true }), // 探活成功也救不了心跳超时——B 案设计如此
  };

  // tick1：**静默轮**（台账无新业务事件 → 心跳不被刷）→ 轮末清扫挂印唯一路由条目。
  // 注意：若本轮有业务事件，条目会被刷活——「项目还在动就不该挂」是设计，不是 bug。
  tick = 1;
  reports.push(await runTick({ config: mkCfg(), state, host: {}, deps: { ...baseDeps }, now: () => NOW + tick }));
  assert.equal(reports[0].route.source, "on-duty", "tick1 路由仍命中当值表（挂印发生在轮末）");
  assert.equal(reports[0].delivered.length, 0, "静默轮无候选可投");
  assert.equal(reports[0].idle.retired.length, 1, "tick1 末：唯一路由条目被挂印");

  // tick2：新任务到达；当值表已空 → 回落 config（**不是** blocked）→ 照投
  appendRows(bus.eventsFile, [createdEvent({ seq: 1, taskId: "t-1", to: "dsh-demo" })]);
  tick = 2;
  reports.push(await runTick({ config: mkCfg(), state, host: {}, deps: { ...baseDeps }, now: () => NOW + tick * 60000 }));
  assert.equal(reports[1].route.source, "config", "空表回落 config——桥不得静默");
  assert.equal(reports[1].delivered.length, 1, "挂印后投递继续");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].sessionId, "session-config-fallback", "投给回落目标——「不得停止投递」成立");

  const after = readOnDutyFile(onDutyPath);
  assert.equal(after.duty.length, 0);
  assert.equal(after.superseded.length, 1);
  bus.cleanup();
  fs.rmSync(onDutyDir, { recursive: true, force: true });
});

// ── P-0 对称护栏与读路径切换（t-0047 新发现 2／提案 §2.2-4）──────────────────

test("P-0 对称护栏：读-写窗口内被 server 写入 → 桥放弃本轮写（不覆盖 server 内容）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "idle-mtime-"));
  const file = writeOnDuty(dir, {
    schema_version: 1,
    // DSH 形状＋心跳新鲜 → 会走探活（server 写入的注入点）；判据①（null）不探活，注入不了
    duty: [dutyEntry({ seat: "在值条目", workspace: "d:/ws", bridge_seen_at: new Date(NOW - 1 * H).toISOString() })],
    superseded: [],
  });
  // 模拟：桥 readOnDuty 之后、写盘之前，server 写了表（探活回调内追加一条它自己的条目）
  const beforeMtime = fs.statSync(file).mtimeMs;
  const report = await sweepOnDuty({
    onDutyPath: file,
    ledgers: [{ key: "d:/ws/.agent-bus", busDir: "d:/ws/.agent-bus", workspaceRoot: "d:/ws", name: "ws" }],
    // 业务事件在账 → sweep 有自身变化（刷心跳）→ 会走到写盘——护栏才有机会拦（无变化时早退本就不写盘）
    businessLedgerKeys: new Set(["d:/ws/.agent-bus"]),
    idleThresholdMs: 6 * H,
    now: NOW,
    // 探活回调里顺手模拟 server 写入（在桥的读-写窗口内发生）
    probe: async () => {
      const doc = JSON.parse(fs.readFileSync(file, "utf8"));
      doc.duty.push({ seat: "池中书", seal: "pool", agent_id: "server-side", tag: "srv-1", workspace: "d:/ws", session_id: "session-server" });
      fs.writeFileSync(file, JSON.stringify(doc, null, 2) + "\n", "utf8");
      return { ok: true };
    },
  });
  assert.equal(report.changed, false, "放弃本轮写");
  assert.equal(report.reason, "mtime-changed-giveup");
  const after = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(after.duty.length, 2, "server 的写入未被桥覆盖");
  assert.ok(after.duty.some((d) => d.seat === "池中书"), "server 侧条目原样在");
  assert.ok(after.duty.some((d) => d.seat === "在值条目"), "在值条目也未被动（本轮放弃＝零副作用，桥的心跳刷新同样没写）");
  void beforeMtime;
  fs.rmSync(dir, { recursive: true, force: true });
});

// ── P-b 池心跳（池路由源配套；自动挂印不适用池占用）──────────────────────────

test("P-b 池心跳（双时间戳·左相 t-0136 R1 甲案）：observed 每轮刷；seen 只在业务轮刷；护栏零副作用", async () => {
  const { sweepPoolHeartbeats } = await import("../src/idle.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "idle-poolhb-"));
  const poolsDir = path.join(dir, "identity-pools");
  fs.mkdirSync(poolsDir, { recursive: true });
  const mkPool = (name, wsKey, seen) => {
    const file = path.join(poolsDir, name);
    fs.writeFileSync(file, JSON.stringify({ schema_version: 1, workspace_key: wsKey, seats: [], occupancy: [{ seat: "池章京甲", agent_id: "A", tag: "池章京甲", session_id: "session-pool-1", claimed_at: "x", bridge_seen_at: seen }] }, null, 2) + "\n", "utf8");
    return file;
  };
  const hit = mkPool("hit.json", "d:/hit", new Date(NOW - 2 * H).toISOString());
  const miss = mkPool("miss.json", "d:/miss", new Date(NOW - 2 * H).toISOString());
  const r = await sweepPoolHeartbeats({
    busHome: dir,
    observedWsKeys: new Set(["d:/hit", "d:/miss"]), // 盯防面全量（bridge_observed_at 刷新源）
    businessSeenWsKeys: new Set(["d:/hit"]),        // 只有 hit 账本轮真有业务动静（bridge_seen_at 刷新源）
    now: NOW,
    probe: async () => ({ ok: true }), // #4 探活替身：活会话零报警（本用例只测双时间戳）
    host: {},
  });
  assert.equal(r.changed, true);
  assert.equal(r.poolsTouched, 2, "两池都动（hit 刷 seen+observed；miss 只刷 observed）");
  const hitDoc = JSON.parse(fs.readFileSync(hit, "utf8"));
  assert.equal(Date.parse(hitDoc.occupancy[0].bridge_seen_at), NOW, "业务账 seen 刷新");
  assert.equal(Date.parse(hitDoc.occupancy[0].bridge_observed_at), NOW, "业务账 observed 刷新");
  const missDoc = JSON.parse(fs.readFileSync(miss, "utf8"));
  assert.equal(Date.parse(missDoc.occupancy[0].bridge_seen_at), NOW - 2 * H, "非业务账 seen 不动（业务静默时长可累积——R1 甲案核心）");
  assert.equal(Date.parse(missDoc.occupancy[0].bridge_observed_at), NOW, "非业务账 observed 照刷（桥在场证明）");
  // 幂等：同 stamp 零副作用（并发护栏路径在 duty 侧已有同款用例）
  const r2 = await sweepPoolHeartbeats({
    busHome: dir,
    observedWsKeys: new Set(["d:/hit", "d:/miss"]),
    businessSeenWsKeys: new Set(["d:/hit"]),
    now: NOW,
    probe: async () => ({ ok: true }),
    host: {},
  });
  assert.equal(r2.changed, false, "同 stamp 幂等不写盘");
  fs.rmSync(dir, { recursive: true, force: true });
});

// ── 热插拔检查批（2026-11-21 检查报告 P1/#2/#3；2026-11-21 L1 t-0136 R1/R2 返工）──────

test("P1 回归锚：原始大小写 workspaceRoot 双集合都触达（tick 传参违约曾致零触达）", async () => {
  const { sweepPoolHeartbeats } = await import("../src/idle.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "idle-poolhb-raw-"));
  const poolsDir = path.join(dir, "identity-pools");
  fs.mkdirSync(poolsDir, { recursive: true });
  // 池文件 workspace_key 是归一化小写（server pool.ts 写入面口径）
  const file = path.join(poolsDir, "hit.json");
  fs.writeFileSync(file, JSON.stringify({ schema_version: 1, workspace_key: "<工作区根>/vibe-coding/proj", seats: [], occupancy: [{ seat: "池中书", agent_id: "A", session_id: "session-pool-1", claimed_at: "x" }] }, null, 2) + "\n", "utf8");
  // 调用方传的是**原始**路径（真实 tick 场景：ledgers[].workspaceRoot 原样——Windows 大写盘符）
  const r = await sweepPoolHeartbeats({
    busHome: dir,
    observedWsKeys: new Set(["<工作区根>/Vibe-coding/PROJ"]), // 原始大小写≠池 key
    businessSeenWsKeys: new Set(["<工作区根>/Vibe-coding/PROJ"]),
    now: NOW,
    probe: async () => ({ ok: true }),
    host: {},
  });
  assert.equal(r.poolsTouched, 1, "原始大小写也必须命中（旧实现 biz.has(归一化) 对原始路径必失配＝上线以来零触达）");
  const doc = JSON.parse(fs.readFileSync(file, "utf8")).occupancy[0];
  assert.equal(typeof doc.bridge_seen_at, "string", "seen 落盘（业务集合命中）");
  assert.equal(typeof doc.bridge_observed_at, "string", "observed 落盘");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("R2 源码守门：tick 调用侧归一化必须在位（函数侧自防会遮蔽行为差异——删除无测试红，故钉源码）", async () => {
  // 左相 t-0136 R2：tick 侧归一化被删时 242 全绿（函数侧兜底）——行为锚不可行，改源码在场守门
  // （先例：acc-17 B1-f shim 旧上游拦截源码钉）。契约显式表达留在调用侧，删＝红。
  const src = fs.readFileSync(path.join(import.meta.dirname, "..", "src", "tick.js"), "utf8");
  assert.match(src, /normalizeWsKey\(l\.workspaceRoot\)/, "tick 池心跳传参必须经 normalizeWsKey（调用侧契约表达——函数侧自防会兜住行为，本锚防『清理冗余』误删）");
});

test("#2 池占用陈旧报警（多轮·左相 R1 要求）：业务静默期报警逐轮持续；业务轮刷新即止；静默再累积再报", async () => {
  const { sweepPoolHeartbeats } = await import("../src/idle.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "idle-poolhb-stale-"));
  const poolsDir = path.join(dir, "identity-pools");
  fs.mkdirSync(poolsDir, { recursive: true });
  const f = path.join(poolsDir, "stale.json");
  fs.writeFileSync(f, JSON.stringify({ schema_version: 1, workspace_key: "d:/a", seats: [], occupancy: [{ seat: "池参议", agent_id: "A", session_id: "session-s1", claimed_at: "x", bridge_seen_at: new Date(NOW - 10 * H).toISOString() }] }, null, 2) + "\n", "utf8");
  const call = (now, business) => sweepPoolHeartbeats({
    busHome: dir,
    observedWsKeys: new Set(["d:/a"]),
    businessSeenWsKeys: business ? new Set(["d:/a"]) : new Set(),
    now,
    probe: async () => ({ ok: true }),
    host: {},
  });
  // 轮 1-3：纯盯防（无业务动静）——alarm 逐轮持续（左相实测旧实现轮 2 起永久静默＝R1 P0）
  const r1 = await call(NOW, false);
  assert.equal((r1.alarms ?? []).length, 1, "轮 1：业务静默 10h 报警");
  assert.match(r1.alarms[0].text, /业务静默 10h/);
  const r2 = await call(NOW + 30_000, false);
  assert.equal((r2.alarms ?? []).length, 1, "轮 2：报警持续（prevSeen 未被刷新——R1 甲案核心）");
  const r3 = await call(NOW + 60_000, false);
  assert.equal((r3.alarms ?? []).length, 1, "轮 3：报警仍持续");
  // 业务轮：动静到达 → seen 刷新 → 报警即止（工作区有动静＝占用不算静默失位）
  const rb = await call(NOW + 90_000, true);
  assert.equal((rb.alarms ?? []).length, 0, "业务轮刷新 seen → 报警即止");
  // 再静默 7h → 从业务动静点重新累积 → 报警再现（新指纹＝7h）
  const r4 = await call(NOW + 90_000 + 7 * H, false);
  assert.equal((r4.alarms ?? []).length, 1, "静默 7h 后报警再现（时长重累积）");
  assert.match(r4.alarms[0].text, /业务静默 7h/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("#3 报警逐条去重：新指纹才落日志；重复静默；消失出集合（真复发再报）", () => {
  const runtime = {};
  const lines = [];
  const log = (l) => lines.push(l);
  const A = { seat: "s1", text: "报警甲" };
  const B = { seat: "s2", text: "报警乙" };
  const C = { seat: "s3", text: "报警丙" };
  dedupeAlarms(runtime, [A, B], log);
  assert.equal(lines.length, 2, "首轮两条全落");
  dedupeAlarms(runtime, [A, B], log);
  assert.equal(lines.length, 2, "同指纹静默（组级指纹旧病＝整组重发）");
  dedupeAlarms(runtime, [A, B, C], log);
  assert.equal(lines.length, 3, "新增 C 只落 C");
  assert.match(lines[2], /报警丙/);
  dedupeAlarms(runtime, [A, C], log);
  assert.equal(lines.length, 3, "B 消失不报");
  dedupeAlarms(runtime, [A, B, C], log);
  assert.equal(lines.length, 4, "B 真复发再报一次（新发生值得报）");
  dedupeAlarms(runtime, [], log);
  assert.equal(lines.length, 4, "空轮不报");
  dedupeAlarms(runtime, [A], log);
  assert.equal(lines.length, 4, "A 仍在集合内静默");
  // R6-1（左相 t-0137 软项补锚）：前缀按 seat 分域——池占用报警与当值报警检索面分离
  const duty0 = { seat: "s9", text: "当值域报警" };
  const pool0 = { seat: "池·proj·池访客", text: "池域报警" };
  dedupeAlarms(runtime, [duty0, pool0], log);
  assert.ok(lines.some((l) => l.includes("当值报警：当值域报警")), "duty 域前缀＝当值报警");
  assert.ok(lines.some((l) => l.includes("池占用报警：池域报警")), "pool 域前缀＝池占用报警（seat 池· 开头）");
});

// ── #4 池占用探活（occupant 级失位信号，御批 2026-11-21；只报不清场）────────────

test("#4 占用探活死亡 → occupant 级报警；只报不清场；与 #2 陈旧报警并存", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "idle-poolprobe-"));
  const poolsDir = path.join(dir, "identity-pools");
  fs.mkdirSync(poolsDir, { recursive: true });
  const f = path.join(poolsDir, "dead.json");
  fs.writeFileSync(f, JSON.stringify({ schema_version: 1, workspace_key: "d:/a", seats: [], occupancy: [{ seat: "池参议", agent_id: "A", session_id: "session-d1", claimed_at: "x", bridge_seen_at: new Date(NOW - 10 * H).toISOString() }] }, null, 2) + "\n", "utf8");
  const probed = [];
  const r = await sweepPoolHeartbeats({
    busHome: dir,
    observedWsKeys: new Set(["d:/a"]),
    businessSeenWsKeys: new Set(),
    now: NOW,
    probe: async (_host, sid) => {
      probed.push(sid);
      return { ok: false, code: "session-not-found" };
    },
    host: {},
  });
  assert.deepEqual(probed, ["session-d1"], "DSH 形状占用被逐条探活");
  assert.equal(r.alarms.length, 2, "静默 10h（#2 工作区级）＋探活死亡（#4 occupant 级）并存");
  const death = r.alarms.find((a) => a.text.includes("探活死亡"));
  assert.ok(death !== undefined, "死亡报警在列");
  assert.match(death.text, /session-not-found/);
  assert.match(death.text, /session-d1/);
  assert.match(death.text, /桥不自动挂池/, "只报不清场——清场出口写明接印方 bus_checkout");
  const after = JSON.parse(fs.readFileSync(f, "utf8"));
  assert.equal(after.occupancy.length, 1, "占用未被清（桥不代行 bus_checkout——显式接印原则在动作面保留）");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("#4 探活活/不可验证/sess_* 形状 → 零报警（无法验证≠验证失败；形状豁免同 duty 判据 3）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "idle-poolprobe2-"));
  const poolsDir = path.join(dir, "identity-pools");
  fs.mkdirSync(poolsDir, { recursive: true });
  fs.writeFileSync(
    path.join(poolsDir, "mixed.json"),
    JSON.stringify({ schema_version: 1, workspace_key: "d:/a", seats: [], occupancy: [
      { seat: "甲", agent_id: "A", session_id: "session-ok", claimed_at: "x", bridge_seen_at: new Date(NOW - 1 * H).toISOString() },
      { seat: "乙", agent_id: "B", session_id: "session-err", claimed_at: "x", bridge_seen_at: new Date(NOW - 1 * H).toISOString() },
      { seat: "丙", agent_id: "C", session_id: "sess_zcode1", claimed_at: "x", bridge_seen_at: new Date(NOW - 1 * H).toISOString() },
    ] }, null, 2) + "\n",
    "utf8",
  );
  const probed = [];
  const r = await sweepPoolHeartbeats({
    busHome: dir,
    observedWsKeys: new Set(["d:/a"]),
    businessSeenWsKeys: new Set(),
    now: NOW,
    probe: async (_host, sid) => {
      probed.push(sid);
      return sid === "session-ok" ? { ok: true, status: "idle" } : { ok: false, code: "resolve-threw", detail: "宿主暂不可答" };
    },
    host: {},
  });
  assert.deepEqual(probed, ["session-ok", "session-err"], "仅 DSH 形状被探（sess_* 豁免不探）");
  assert.equal(r.alarms.length, 0, "活／不可验证（resolve-threw 非 conclusive）/形状豁免全部零报警");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("#4 无 session_id 占用不探（#2 工作区级陈旧报警兜底）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "idle-poolprobe3-"));
  const poolsDir = path.join(dir, "identity-pools");
  fs.mkdirSync(poolsDir, { recursive: true });
  fs.writeFileSync(path.join(poolsDir, "nosid.json"), JSON.stringify({ schema_version: 1, workspace_key: "d:/a", seats: [], occupancy: [{ seat: "池访客", agent_id: "K", claimed_at: "x", bridge_seen_at: new Date(NOW - 10 * H).toISOString() }] }, null, 2) + "\n", "utf8");
  let probed = 0;
  const r = await sweepPoolHeartbeats({
    busHome: dir,
    observedWsKeys: new Set(["d:/a"]),
    businessSeenWsKeys: new Set(),
    now: NOW,
    probe: async () => {
      probed += 1;
      return { ok: false, code: "session-not-found" };
    },
    host: {},
  });
  assert.equal(probed, 0, "无 session_id 不探");
  assert.equal(r.alarms.length, 1, "只剩 #2 陈旧报警（工作区级兜底）");
  assert.match(r.alarms[0].text, /业务静默 10h/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("t-0142 反核 A：探活 await 窗口内的 server 写必须被护栏捕获（读后基线姿势）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "idle-poolguard-"));
  const poolsDir = path.join(dir, "identity-pools");
  fs.mkdirSync(poolsDir, { recursive: true });
  const f = path.join(poolsDir, "race.json");
  const mine = { schema_version: 1, workspace_key: "d:/a", seats: [], occupancy: [{ seat: "池参议", agent_id: "A", session_id: "session-x1", claimed_at: "x" }] };
  fs.writeFileSync(f, JSON.stringify(mine, null, 2) + "\n", "utf8");
  // 探活替身：首次调用时模拟 server（opCheckin）在 await 窗口内写池文件（新增一个占用）
  let poked = false;
  const r = await sweepPoolHeartbeats({
    busHome: dir,
    observedWsKeys: new Set(["d:/a"]),
    businessSeenWsKeys: new Set(),
    now: NOW,
    probe: async () => {
      if (!poked) {
        poked = true;
        const serverVersion = { ...mine, occupancy: [...mine.occupancy, { seat: "池访客", agent_id: "K", session_id: "session-k9", claimed_at: "now" }] };
        fs.writeFileSync(f, JSON.stringify(serverVersion, null, 2) + "\n", "utf8");
      }
      return { ok: true };
    },
    host: {},
  });
  assert.equal(r.changed, false, "读后基线被探活窗口内的他人写破坏 → 本轮必须放弃（不 rename）");
  const after = JSON.parse(fs.readFileSync(f, "utf8"));
  assert.equal(after.occupancy.length, 2, "server 写入的占用不得被旧 doc 覆盖丢更新（sig0 写前取样旧病会打回 1 条）");
  assert.ok(after.occupancy.some((o) => o.seat === "池访客"), "server 新增占用仍在盘");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("软项①粗粒度化（t-0142）：bridge_observed_at 10 分钟粒度——10min 内第二轮不重写，超龄重刷", async () => {
  const { sweepPoolHeartbeats, OBSERVED_GRANULARITY_MS } = await import("../src/idle.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "idle-poolhb-obs-"));
  const poolsDir = path.join(dir, "identity-pools");
  fs.mkdirSync(poolsDir, { recursive: true });
  const f = path.join(poolsDir, "p.json");
  fs.writeFileSync(f, JSON.stringify({ schema_version: 1, workspace_key: "d:/a", seats: [], occupancy: [{ seat: "池中书", agent_id: "A", session_id: "session-x1", claimed_at: "x" }] }, null, 2) + "\n", "utf8");
  const call = (now) => sweepPoolHeartbeats({
    busHome: dir,
    observedWsKeys: new Set(["d:/a"]),
    businessSeenWsKeys: new Set(), // 纯盯防（seen 恒不动，隔离 observed 行为）
    now,
    probe: async () => ({ ok: true }),
    host: {},
  });
  const r1 = await call(NOW);
  assert.equal(r1.changed, true, "轮 1：observed 缺失 → 写");
  const mid = JSON.parse(fs.readFileSync(f, "utf8")).occupancy[0].bridge_observed_at;
  const r2 = await call(NOW + OBSERVED_GRANULARITY_MS - 60_000);
  assert.equal(r2.changed, false, "轮 2（+9min）：粒度内不重写（原每轮必写＝touched 恒真池文件每 tick 重写，t-0142 软项①）");
  assert.equal(JSON.parse(fs.readFileSync(f, "utf8")).occupancy[0].bridge_observed_at, mid, "observed_at 值未被刷");
  const r3 = await call(NOW + OBSERVED_GRANULARITY_MS + 60_000);
  assert.equal(r3.changed, true, "轮 3（+11min）：超龄重刷（在场证明语义保持）");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("软项②参数化（t-0142）：sweepPoolHeartbeats 接 idleThresholdMs——小阈值触发报警（默认 6h 不触发的同场景）", async () => {
  const { sweepPoolHeartbeats } = await import("../src/idle.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "idle-poolhb-th-"));
  const poolsDir = path.join(dir, "identity-pools");
  fs.mkdirSync(poolsDir, { recursive: true });
  const f = path.join(poolsDir, "p.json");
  fs.writeFileSync(f, JSON.stringify({ schema_version: 1, workspace_key: "d:/a", seats: [], occupancy: [{ seat: "池参议", agent_id: "A", session_id: "session-x2", claimed_at: "x", bridge_seen_at: new Date(NOW - 2 * H).toISOString() }] }, null, 2) + "\n", "utf8");
  const base = {
    busHome: dir,
    observedWsKeys: new Set(["d:/a"]),
    businessSeenWsKeys: new Set(),
    now: NOW,
    probe: async () => ({ ok: true }),
    host: {},
  };
  const rDefault = await sweepPoolHeartbeats({ ...base });
  assert.equal((rDefault.alarms ?? []).length, 0, "默认 6h 阈值：静默 2h 不报");
  const rTuned = await sweepPoolHeartbeats({ ...base, idleThresholdMs: 1 * H });
  assert.equal((rTuned.alarms ?? []).length, 1, "阈值调 1h：静默 2h 报警（与 sweepOnDuty 同源接 config——改阈值不再两源分叉）");
  fs.rmSync(dir, { recursive: true, force: true });
});
