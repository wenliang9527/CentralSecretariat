// reader.test.mjs — 读取层单元测试（P1）
//
// 覆盖方案 §8 E1（四处坑）＋ E7（假工作区过滤）。全部用**临时 fixtures** 造数据，
// 绝不触碰真实工作区（§7 P1 约束）。
//
// 运行：node --test test/reader.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import zlib from "node:zlib";
import {
  readJsonlFile,
  parseJsonlText,
  readJsonlGz,
  collectSegments,
  readWorkspaceEvents,
  readPayloadRef,
  simulateBusMemory,
  memberDiff,
  collapseWorkspaces,
  normalizeKey,
  loadWorkspaces,
  loadRosterAgentIds,
  loadRosterProjection,
  loadBusPort,
  loadDecisionMarkers,
  SYSTEM_AGENT,
} from "../src/reader.js";

// ── fixture 工具 ──────────────────────────────────────────────────────────

let tmpRoots = [];
function mkTmp(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `abp-${label}-`));
  tmpRoots.push(dir);
  return dir;
}
process.on("exit", () => {
  for (const d of tmpRoots) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
});

function busDirOf(label) {
  const ws = mkTmp(label);
  const bus = path.join(ws, ".agent-bus");
  fs.mkdirSync(bus, { recursive: true });
  return { ws, bus };
}

function writeJsonl(file, rows) {
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");
}

function ev(seq, kind, agent, extra = {}) {
  return { event_id: `e${seq}`, seq, ts: new Date(Date.UTC(2026, 10, 14, 0, 0, seq)).toISOString(), agent_id: agent, workspace_root: "x", kind, schema_version: 1, ...extra };
}

// ── E1① payload_ref 外置（§3.1）────────────────────────────────────────────

test("E1① payload_ref 被解析回 payload", () => {
  const { bus } = busDirOf("payload");
  fs.mkdirSync(path.join(bus, "events"), { recursive: true });
  const big = { intent: "[廷议] " + "旨意全文".repeat(200) };
  fs.writeFileSync(path.join(bus, "events", "e7.json"), JSON.stringify(big), "utf8");
  // 实测 payload_ref 形如 events\e7.json（反斜杠）
  writeJsonl(path.join(bus, "events.jsonl"), [
    { event_id: "e7", seq: 7, ts: "2026-11-14T00:00:07Z", agent_id: "zc-demo", kind: "task.created", task_id: "t-1", payload_ref: "events\\e7.json", schema_version: 1 },
  ]);
  const r = readWorkspaceEvents(bus);
  assert.equal(r.events.length, 1);
  assert.equal(r.payloadResolved, 1);
  assert.equal(r.payloadMissing, 0);
  assert.equal(r.events[0]._payload_state, "externalized");
  assert.deepEqual(r.events[0].payload, big, "外置载荷必须原样补回");
});

test("E1①b payload_ref 文件缺失 → unavailable，绝不静默当空", () => {
  const { bus } = busDirOf("payload-missing");
  writeJsonl(path.join(bus, "events.jsonl"), [
    { event_id: "e8", seq: 8, ts: "2026-11-14T00:00:08Z", agent_id: "zc-demo", kind: "task.created", task_id: "t-1", payload_ref: "events/nope.json", schema_version: 1 },
  ]);
  const r = readWorkspaceEvents(bus);
  assert.equal(r.payloadMissing, 1);
  assert.equal(r.events[0]._payload_state, "unavailable");
  assert.equal(r.events[0].payload, undefined, "缺失时不得伪造空对象");
});

test("readPayloadRef 拒绝目录逃逸", () => {
  const { bus } = busDirOf("escape");
  const secretDir = path.dirname(bus);
  fs.writeFileSync(path.join(secretDir, "secret.json"), JSON.stringify({ a: 1 }), "utf8");
  assert.equal(readPayloadRef(bus, "../secret.json"), undefined, "越出 busDir 必须拒读");
  assert.equal(readPayloadRef(bus, "events/../../secret.json"), undefined);
});

// ── E1② 重复 seq + 跨工作区 event_id 冲突（§3.2/§3.4）──────────────────────

test("E1② 重复 seq 不丢行；磁盘全保留", () => {
  const { bus } = busDirOf("dupseq");
  const rows = [];
  for (let i = 0; i < 6; i += 1) {
    rows.push({ event_id: "e1", seq: 1, ts: `2026-11-14T00:00:0${i}Z`, agent_id: `cursor-${i}`, kind: "agent.joined", schema_version: 1 });
  }
  rows.push(ev(3, "bus.started", "system"));
  writeJsonl(path.join(bus, "events.jsonl"), rows);
  const r = readWorkspaceEvents(bus);
  assert.equal(r.events.length, 7, "6 条重复 event_id + 1 条，磁盘逐行全保留");
  // key 用 (_seg,_row) 唯一
  const keys = new Set(r.events.map((e) => `${e._seg}:${e._row}`));
  assert.equal(keys.size, 7, "(_seg,_row) 必须唯一");
});

test("E1②b 跨工作区 event_id 冲突 → simulateBusMemory 复刻总线丢行", () => {
  // 模拟 workspaces.json 顺序：SM 在前、CS 在后
  const sm = { key: "d:/sm", events: [{ event_id: "e1", agent_id: "zc-demo", kind: "agent.joined" }] };
  const cs = {
    key: "d:/cs",
    events: [
      { event_id: "e1", agent_id: "cursor-a", kind: "agent.joined" },
      { event_id: "e1", agent_id: "cursor-b", kind: "agent.joined" },
      { event_id: "e3", agent_id: "kimi-demo", kind: "bus.started" },
    ],
  };
  const mem = simulateBusMemory([sm, cs]);
  assert.equal(mem.get("d:/sm").kept.length, 1, "SM 先占 e1");
  assert.equal(mem.get("d:/cs").kept.length, 1, "CS 只剩 e3，两条 e1 被丢");
  assert.equal(mem.get("d:/cs").dropped, 2);
});

test("E1②c memberDiff 同时给行数与成员差异", () => {
  const disk = [
    { agent_id: "cursor-a" }, { agent_id: "cursor-b" },
    { agent_id: "zc-demo" }, { agent_id: SYSTEM_AGENT },
  ];
  const mem = [{ agent_id: "zc-demo" }, { agent_id: SYSTEM_AGENT }];
  const roster = new Set(["zc-demo"]);
  const d = memberDiff(disk, mem, roster);
  assert.equal(d.disk_rows, 4);
  assert.equal(d.mem_rows, 2);
  assert.equal(d.dropped, 2);
  assert.deepEqual(d.agents_lost.sort(), ["cursor-a", "cursor-b"]);
  assert.deepEqual(d.foreign_not_in_roster.sort(), ["cursor-a", "cursor-b"], "system 不算外来代");
});

// ── E1③ 缺 ledger + .gz 归档段（§3.3）─────────────────────────────────────

test("E1③ 缺 ledger 不报错；.gz 归档段可读且参与排序", () => {
  const { bus } = busDirOf("gz");
  fs.mkdirSync(path.join(bus, "archive"), { recursive: true });
  // 归档段 1（gz）
  const seg1 = [ev(1, "agent.joined", "kimi-demo"), ev(2, "task.created", "kimi-demo", { task_id: "t-1" })];
  fs.writeFileSync(
    path.join(bus, "archive", "1.jsonl.gz"),
    zlib.gzipSync(Buffer.from(seg1.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8")),
  );
  // 活跃段（号数应为 maxSealed+1 = 2）
  writeJsonl(path.join(bus, "events.jsonl"), [ev(9, "task.completed", "kimi-demo", { task_id: "t-1" })]);

  const r = readWorkspaceEvents(bus);
  assert.equal(r.events.length, 3, "归档 2 条 + 活跃 1 条");
  assert.deepEqual(r.segStats.map((s) => s.kind), ["archived", "active"]);
  assert.equal(r.segStats[1].seg, 2, "活跃段号 = 封段最大 + 1");
  // 排序：归档在前（seg 1 < seg 2）
  assert.equal(r.events[0].seq, 1);
  assert.equal(r.events[2].seq, 9);
  // ledger 缺失不报错（readJsonlFile 返回 missing）
  assert.equal(readJsonlFile(path.join(bus, "ledger.jsonl")).missing, true);
});

// ── E1④ 同 seg 双份并存（归档中断残留）────────────────────────────────────

test("E1④ 同 seg 双份 → 不双计，取封段优先，并示警", () => {
  const { bus } = busDirOf("dupeseg");
  fs.mkdirSync(path.join(bus, "archive"), { recursive: true });
  const rows = [ev(1, "agent.joined", "kimi-demo"), ev(2, "bus.started", "system")];
  // 封段 1 与归档 1 并存（模拟 gzip 落盘后、unlink 前崩溃）
  writeJsonl(path.join(bus, "events-1.jsonl"), rows);
  fs.writeFileSync(
    path.join(bus, "archive", "1.jsonl.gz"),
    zlib.gzipSync(Buffer.from(rows.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8")),
  );
  writeJsonl(path.join(bus, "events.jsonl"), [ev(5, "task.created", "zc-demo", { task_id: "t-1" })]);

  const r = readWorkspaceEvents(bus);
  assert.equal(r.events.length, 3, "同 seg 只取一份，不得双计");
  assert.equal(r.residue.length, 1, "必须报残留");
  assert.match(r.residue[0], /同 seg 1 双份/);
  assert.match(r.residue[0], /取 sealed/, "封段优先");
  assert.deepEqual(r.segStats.map((s) => s.kind), ["sealed", "active"]);
});

test("collectSegments 按文件名 seg 升序，不信 segments.json", () => {
  const { bus } = busDirOf("segorder");
  writeJsonl(path.join(bus, "events-10.jsonl"), [ev(1, "bus.started", "system")]);
  writeJsonl(path.join(bus, "events-2.jsonl"), [ev(2, "bus.started", "system")]);
  writeJsonl(path.join(bus, "events.jsonl"), [ev(3, "bus.started", "system")]);
  // segments.json 写成谎言：min/max 全 0，顺序颠倒
  fs.writeFileSync(
    path.join(bus, "segments.json"),
    JSON.stringify({ schema_version: 1, next_seg: 99, segments: [{ seg: 99, min_seq: 0, max_seq: 0, file: "events.jsonl", archived: false }] }),
    "utf8",
  );
  const { segments } = collectSegments(bus);
  assert.deepEqual(segments.map((s) => s.seg), [2, 10, 11], "按文件名数字升序；活跃段 = 10+1");
  assert.deepEqual(segments.map((s) => s.kind), ["sealed", "sealed", "active"]);
});

// ── 截断行容忍（§3.3 健壮性）──────────────────────────────────────────────

test("末行截断/坏行 → 单行丢弃并计数，不整体失败", () => {
  const { bus } = busDirOf("truncated");
  const good = JSON.stringify(ev(1, "agent.joined", "kimi-demo"));
  const half = '{"event_id":"e2","seq":2,"agent_';
  fs.writeFileSync(path.join(bus, "events.jsonl"), good + "\n" + half, "utf8");
  const r = readWorkspaceEvents(bus);
  assert.equal(r.events.length, 1, "好行保留");
  assert.equal(r.skippedLines, 1, "坏行计数");
});

test("parseJsonlText 跳过空行", () => {
  const r = parseJsonlText('{"a":1}\n\n\n{"b":2}\n');
  assert.equal(r.rows.length, 2);
  assert.equal(r.skipped, 0);
});

// ── E7 §3.5 假工作区过滤 ──────────────────────────────────────────────────

test("E7 G2 路径嵌套 → 折叠子目录工作区，父不受影响", () => {
  const parent = { key: "d:/ws/central", root: "d:/ws/central", events: [{ kind: "task.created" }] };
  const other = { key: "d:/ws/other", root: "d:/ws/other", events: [{ kind: "task.created" }] };
  const fake = { key: "d:/ws/central/server", root: "d:/ws/central/server", events: [{ kind: "bus.started" }] };
  const { visible, collapsed } = collapseWorkspaces([parent, other, fake]);
  assert.deepEqual(visible.map((w) => w.key).sort(), ["d:/ws/central", "d:/ws/other"], "父与无关工作区可见");
  assert.equal(collapsed.length, 1);
  assert.equal(collapsed[0].key, "d:/ws/central/server");
  assert.ok(collapsed[0].reasons.some((r) => r.startsWith("G2")), "主判据是 G2");
});

test("E7b G1 空壳但**非嵌套** → 也折叠（仅 bus.started、无台账）", () => {
  const empty = { key: "d:/tmp/x", root: "d:/tmp/x", events: [{ kind: "bus.started" }], hasLedger: false };
  const real = { key: "d:/real", root: "d:/real", events: [{ kind: "task.created" }] };
  const { visible, collapsed } = collapseWorkspaces([empty, real]);
  assert.deepEqual(visible.map((w) => w.key), ["d:/real"]);
  assert.equal(collapsed.length, 1);
  assert.ok(collapsed[0].reasons.some((r) => r.startsWith("G1")));
});

test("E7c 有 task 事件的工作区不被 G1 误伤", () => {
  const ws = { key: "d:/fresh", root: "d:/fresh", events: [{ kind: "task.created" }], hasLedger: false };
  const { visible, collapsed } = collapseWorkspaces([ws]);
  assert.equal(visible.length, 1, "刚跑过任务的真工作区必须可见");
  assert.equal(collapsed.length, 0);
});

test("E7d G3 显式屏蔽", () => {
  const a = { key: "d:/a", root: "d:/a", events: [{ kind: "task.created" }] };
  const b = { key: "d:/b", root: "d:/b", events: [{ kind: "task.created" }] };
  const { visible, collapsed } = collapseWorkspaces([a, b], { hiddenWorkspaces: ["D:\\B\\"] });
  assert.deepEqual(visible.map((w) => w.key), ["d:/a"]);
  assert.equal(collapsed.length, 1);
  assert.ok(collapsed[0].reasons.some((r) => r.startsWith("G3")));
});

test("collapseWorkspaces 不修改入参（零写盘、零变异）", () => {
  const ws = [{ key: "d:/a", root: "d:/a", events: [{ kind: "bus.started" }] }];
  const snapshot = JSON.stringify(ws);
  collapseWorkspaces(ws);
  assert.equal(JSON.stringify(ws), snapshot, "注册表对象不得被改动");
});

// ── normalizeKey ──────────────────────────────────────────────────────────

test("normalizeKey 与 server 同口径（小写+正斜杠+去尾）", () => {
  assert.equal(normalizeKey("D:\\Work\\Proj\\"), "d:/work/proj");
  assert.equal(normalizeKey("d:/Work/Proj"), "d:/work/proj");
  assert.equal(normalizeKey("d:/"), "d:/", "盘根保留");
});

// ── home 级读取（§6.3 零凭据）──────────────────────────────────────────────

test("loadRosterProjection 绝不外传 token", () => {
  const home = mkTmp("home");
  fs.writeFileSync(
    path.join(home, "principals.json"),
    JSON.stringify({
      issued: [{ ide: "dsh", name: "bus-dsh", agent_id: "dsh-demo", token: "SECRET_HEX", at: "2026-11-13" }],
      principals: [{ agent_id: "dsh-demo", token_hash: "HASH", ide: "dsh" }],
    }),
    "utf8",
  );
  const proj = loadRosterProjection(home);
  assert.equal(proj.length, 1);
  assert.deepEqual(Object.keys(proj[0]).sort(), ["agent_id", "archived", "ide", "name"]);
  const serialized = JSON.stringify(proj);
  assert.ok(!serialized.includes("SECRET_HEX"), "token 不得出现");
  assert.ok(!serialized.includes("HASH"), "token_hash 不得出现");
  // 名册 id 集合
  assert.ok(loadRosterAgentIds(home).has("dsh-demo"));
});

test("loadRosterProjection：archived 标记透传（缺省 false）——过滤决策在展示层（名册缩编重做 2026-11-20）", () => {
  const home = mkTmp("home-arch");
  fs.writeFileSync(
    path.join(home, "principals.json"),
    JSON.stringify({
      issued: [
        { ide: "zcode", name: "bus-zcode", agent_id: "zc-demo" },
        { ide: "trae", name: "bus-trae", agent_id: "trae-demo", archived: true, archived_at: "2026-11-20T03:42:00Z" },
      ],
    }),
    "utf8",
  );
  const proj = loadRosterProjection(home);
  assert.equal(proj.length, 2, "投影保持全量（诚实）——过滤在 snapshot 层做");
  assert.equal(proj[0].archived, false, "无标记＝缺省 false");
  assert.equal(proj[1].archived, true, "archived:true 透传");
  // ghost 判据的 rosterIds 不受归档影响（身份出身不变）
  assert.ok(loadRosterAgentIds(home).has("trae-demo"), "rosterIds 全量保留归档席");
});

test("loadWorkspaces 保持注册表数组顺序（§3.4 依赖此序）", () => {
  const home = mkTmp("home-ws");
  fs.writeFileSync(
    path.join(home, "workspaces.json"),
    JSON.stringify({ schema_version: 1, workspaces: [{ key: "d:/first", root: "d:/first" }, { key: "d:/second", root: "d:/second" }] }),
    "utf8",
  );
  const list = loadWorkspaces(home);
  assert.deepEqual(list.map((w) => w.key), ["d:/first", "d:/second"], "顺序不可重排");
});

test("loadBusPort 从 bus.lock 取端口；缺失返回 undefined", () => {
  const home = mkTmp("home-port");
  fs.writeFileSync(path.join(home, "bus.lock"), JSON.stringify({ pid: 1, port: 17341, started_at: "x", schema_version: 1 }), "utf8");
  assert.equal(loadBusPort(home), 17341);
  const empty = mkTmp("home-noport");
  assert.equal(loadBusPort(empty), undefined, "无 lock 即如实 undefined，不猜默认值");
});

test("loadWorkspaces 容忍文件缺失与坏 JSON", () => {
  const home = mkTmp("home-broken");
  assert.deepEqual(loadWorkspaces(home), []);
  fs.writeFileSync(path.join(home, "workspaces.json"), "{not json", "utf8");
  assert.deepEqual(loadWorkspaces(home), []);
});

// ── readJsonlGz 坏文件 ────────────────────────────────────────────────────

test("readJsonlGz 坏 gz → missing，不抛", () => {
  const dir = mkTmp("badgz");
  const f = path.join(dir, "x.jsonl.gz");
  fs.writeFileSync(f, Buffer.from("not gzip"));
  assert.equal(readJsonlGz(f).missing, true);
});

// ── decision 文件首行标记（v1.4 / t-0033）─────────────────────────────────
// 章程附录 A 允许 [复核:] 落在 intent **或** plans/<slug>-decision.md 首行。
// 实测 intent 面只有 1/25 —— 只统计 intent 会让面板 D2 永远红且无人知道为什么。

test("loadDecisionMarkers：只数首行、只认 *-decision.md、坏文件不炸", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "abp-dm-"));
  const plans = path.join(dir, "plans");
  fs.mkdirSync(plans);
  // ① 首行带标记 → 计数
  fs.writeFileSync(path.join(plans, "a-decision.md"), "# 判定 [复核:L1 执笔=参议]\n正文\n", "utf8");
  // ② 首行无标记、正文有 → 不算（章程写的是「首行」）
  fs.writeFileSync(path.join(plans, "b-decision.md"), "# 判定\n[复核:L1]\n", "utf8");
  // ③ L1s 不得被 L1 吞（长 token 前置，与 derive LEVEL_RE 同坑）
  fs.writeFileSync(path.join(plans, "c-decision.md"), "[复核:L1s] 同源单检\n", "utf8");
  // ④ 非 decision 文件不扫
  fs.writeFileSync(path.join(plans, "d.log"), "[复核:L2]\n", "utf8");
  const r = loadDecisionMarkers(dir);
  assert.equal(r.scanned, 3, "只扫 *-decision.md");
  assert.equal(r.marked, 2, "a 与 c 首行有标记；b 的标记在正文不算");
  const c = r.files.find((f) => f.name === "c-decision.md");
  assert.equal(c.marker, "L1s", "L1s 必须解析成 L1s 而不是 L1");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("loadDecisionMarkers：无 plans/ 目录 → 空读数不报错", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "abp-dm2-"));
  const r = loadDecisionMarkers(dir);
  assert.deepEqual(r, { scanned: 0, marked: 0, files: [] });
  fs.rmSync(dir, { recursive: true, force: true });
});

// ── G1 误伤真工作区（2026-11-17 实证，t-0035）────────────────────────────
// 症状：KEYuser 已注册（workspaces.json 有行、.agent-bus 三件套已建），但面板侧栏看不见。
// 根因：它 events.jsonl 为 0 字节、无 ledger.jsonl → 被 G1 判「空壳」折叠。
// 而它确实是真工作区（总线为它建过 EventStream）。误折叠＝常政以为渲染 bug。

test("G1 不误伤：零事件但**有 segments.json** 的真工作区必须可见（KEYuser 实例）", () => {
  const keyuser = {
    key: "<工作区根>/vibe-coding/keyuser",
    root: "<工作区根>/vibe-coding/keyuser",
    events: [],            // 零事件——磁盘 events.jsonl 0 字节
    hasLedger: false,      // 无 ledger.jsonl（该文件由失败/归档路径产生）
    hasSegments: true,     // 但有 segments.json ⇒ 总线真为它建过账
  };
  const { visible, collapsed } = collapseWorkspaces([keyuser]);
  assert.equal(visible.length, 1, "有账骨架的零事件工作区必须显示出来");
  assert.equal(collapsed.length, 0, "不得被判空壳折叠");
  assert.equal(visible[0].key, "<工作区根>/vibe-coding/keyuser");
});

test("G1 仍然收紧：无 segments.json 也无台账的假条目照样折叠", () => {
  const fake = { key: "d:/tmp/ghost", root: "d:/tmp/ghost", events: [], hasLedger: false, hasSegments: false };
  const { visible, collapsed } = collapseWorkspaces([fake]);
  assert.equal(visible.length, 0);
  assert.equal(collapsed.length, 1);
  assert.ok(collapsed[0].reasons.some((r) => r.startsWith("G1")), "G1 判据本身必须保留（防 doctor 假条目）");
});

test("G1 与 G2 叠加：嵌套根即使有 segments.json 也按 G2 折叠", () => {
  const parent = { key: "d:/ws/a", root: "d:/ws/a", events: [{ kind: "task.created" }], hasSegments: true };
  const child = { key: "d:/ws/a/server", root: "d:/ws/a/server", events: [], hasSegments: true };
  const { visible, collapsed } = collapseWorkspaces([parent, child]);
  assert.equal(visible.length, 1, "父可见");
  assert.equal(collapsed.length, 1, "嵌套子仍折叠（G2 独立生效）");
  assert.ok(collapsed[0].reasons.some((r) => r.startsWith("G2")));
});

// ── G-idle 休眠支部判读（上朝制 P-b，提案 §2.3）────────────────────────────

import { judgeIdleWorkspaces, DEFAULT_IDLE_THRESHOLD_MS } from "../src/reader.js";

const NOW = Date.parse("2026-11-17T12:00:00.000Z");
const H = 3600_000;
const TH = 6 * H;

const wsOf = (key, events) => ({ key, root: key, events });

test("G-idle：旧业务事件且无当值 → 入组，理由点出最后业务事件", () => {
  const idle = judgeIdleWorkspaces(
    [wsOf("d:/a", [{ kind: "task.created", ts: new Date(NOW - 8 * H).toISOString() }])],
    { nowMs: NOW, idleThresholdMs: TH },
  );
  assert.equal(idle.length, 1);
  assert.equal(idle[0].key, "d:/a");
  assert.equal(idle[0].anchor_kind, "business");
  assert.equal(idle[0].last_business_kind, "task.created");
  assert.ok(idle[0].reasons[0].includes("G-idle"));
});

test("G-idle：新业务事件（阈值内）→ 不入", () => {
  const idle = judgeIdleWorkspaces(
    [wsOf("d:/a", [{ kind: "task.progress", ts: new Date(NOW - 1 * H).toISOString() }])],
    { nowMs: NOW, idleThresholdMs: TH },
  );
  assert.equal(idle.length, 0);
});

test("G-idle：当值条目 workspace 命中 → 钉住不入；无 workspace 字段的旧条目钉不住", () => {
  const events = [{ kind: "task.created", ts: new Date(NOW - 8 * H).toISOString() }];
  const pinned = judgeIdleWorkspaces([wsOf("d:/a", events)], {
    nowMs: NOW, idleThresholdMs: TH, dutyEntries: [{ seat: "中书", workspace: "D:/A", session_id: "session-fix" }],
  });
  assert.equal(pinned.length, 0, "workspace 归一化命中（D:/A ≡ d:/a）→ 不休眠");
  const unpinned = judgeIdleWorkspaces([wsOf("d:/a", events)], {
    nowMs: NOW, idleThresholdMs: TH, dutyEntries: [{ seat: "旧条目" }],
  });
  assert.equal(unpinned.length, 1, "无 workspace 的条目钉不住任何工作区（与桥路由同口径）");
});

test("G-idle：池占用**不再钉住**（11-29 常政裁决反转 t-0121——失位占用不挡休眠，休眠与占用解耦）", () => {
  const events = [{ kind: "task.created", ts: new Date(NOW - 8 * H).toISOString() }];
  const idle = judgeIdleWorkspaces([wsOf("d:/a", events)], {
    nowMs: NOW, idleThresholdMs: TH,
    poolEntries: [{ seat: "池中书", workspace: "D:/A", session_id: "sess-de-00008" }], // zcode 形状
  });
  assert.equal(idle.length, 1, "失位/挂机池占用照判休眠（keyuser 三席 150h 静默实景——休眠不以清席为前提；真人在岗用 manual_status:\"active\" 钉住）");
  // 对照：duty 侧 sess_ 形状仍被 routable 过滤（现状行为不变，钉不住）
  const dutySide = judgeIdleWorkspaces([wsOf("d:/a", events)], {
    nowMs: NOW, idleThresholdMs: TH,
    dutyEntries: [{ seat: "右相", workspace: "D:/A", session_id: "sess-de-00005" }],
  });
  assert.equal(dutySide.length, 1, "duty 侧保持 routable 过滤（与桥 dsh 通道同口径现状）");
});

test("G-idle：只有旧 bus.started → 回落首事件（≈注册），anchor=first-event", () => {
  const idle = judgeIdleWorkspaces(
    [wsOf("d:/a", [{ kind: "bus.started", ts: new Date(NOW - 48 * H).toISOString() }])],
    { nowMs: NOW, idleThresholdMs: TH },
  );
  assert.equal(idle.length, 1);
  assert.equal(idle[0].anchor_kind, "first-event");
  assert.equal(idle[0].last_business_at, null);
  assert.ok(idle[0].reasons[0].includes("首事件"), "理由注明按首事件计（KEYuser 型正主）");
});

test("G-idle：阈值边界——恰好等于阈值不入，超过才入", () => {
  const events = [{ kind: "task.created", ts: new Date(NOW - TH).toISOString() }];
  assert.equal(judgeIdleWorkspaces([wsOf("d:/a", events)], { nowMs: NOW, idleThresholdMs: TH }).length, 0);
  const late = [{ kind: "task.created", ts: new Date(NOW - TH - 1).toISOString() }];
  assert.equal(judgeIdleWorkspaces([wsOf("d:/a", late)], { nowMs: NOW, idleThresholdMs: TH }).length, 1);
});

test("G-idle：无任何时间戳 → 判不了不猜；bus.* 不算业务信号（R-h：越重启越不休眠是 bug）", () => {
  assert.equal(judgeIdleWorkspaces([wsOf("d:/a", [{ kind: "task.created" }])], { nowMs: NOW, idleThresholdMs: TH }).length, 0);
  const signalOnly = [{ kind: "bus.started", ts: new Date(NOW - 1 * H).toISOString() }];
  assert.equal(judgeIdleWorkspaces([wsOf("d:/a", signalOnly)], { nowMs: NOW, idleThresholdMs: TH }).length, 0, "1h 前的 bus.started（刚重启）→ 不休眠");
});

// 12-01 常政令修：task.* 前缀的**系统合成事件**（agent_id="system"，bus.ts systemPrincipal——
// task.lease_expired / task.chain_redirect）不算业务锚。失位项目租约每轮过期反复刷 anchor＝
// 「越过期越不休眠」——bus.* 早滤后的残留缺口（真台账 CS/KEYuser 双实锚 agent_id=system）。
test("G-idle：系统合成事件（agent_id=system）不刷业务锚——旧业务+新鲜 lease_expired 仍判休眠", () => {
  const events = [
    { kind: "task.completed", ts: new Date(NOW - 8 * H).toISOString(), agent_id: "dsh-demo" }, // 真业务锚：8h 前
    { kind: "task.lease_expired", ts: new Date(NOW - 1 * H).toISOString(), agent_id: "system" }, // 失位租约 1h 前过期
    { kind: "task.chain_redirect", ts: new Date(NOW - 2 * H).toISOString(), agent_id: "system" }, // 链降级留痕 2h 前
  ];
  const idle = judgeIdleWorkspaces([wsOf("d:/a", events)], { nowMs: NOW, idleThresholdMs: TH });
  assert.equal(idle.length, 1, "系统事件不刷锚 → 仍按 8h 前真业务判休眠（修前：lease_expired 刷成 1h 前 → 不判 = 越过期越不休眠）");
  assert.equal(idle[0].anchor_kind, "business");
  assert.equal(idle[0].last_business_kind, "task.completed", "锚钉在真业务事件上，不被 system 行顶掉");
  assert.ok(idle[0].idle_ms >= 7 * H, "idle_ms 按 8h 前业务算（≥7h），非 1h 前系统事件");
});

test("G-idle：真人在场的 task.*（agent_id≠system）仍算业务锚——排除只打 system，不误伤", () => {
  const events = [{ kind: "task.progress", ts: new Date(NOW - 1 * H).toISOString(), agent_id: "kimi-demo" }];
  assert.equal(
    judgeIdleWorkspaces([wsOf("d:/a", events)], { nowMs: NOW, idleThresholdMs: TH }).length, 0,
    "1h 前真人 progress → 阈值内不休眠（防排除面扩大化恒真）",
  );
  const noAgentField = [{ kind: "task.created", ts: new Date(NOW - 1 * H).toISOString() }]; // 旧版行无 agent_id
  assert.equal(
    judgeIdleWorkspaces([wsOf("d:/a", noAgentField)], { nowMs: NOW, idleThresholdMs: TH }).length, 0,
    "无 agent_id 字段的旧行不误伤（!== \"system\" 恒真 → 存量行为不变）",
  );
});

test("G-idle：bus.started 三连重启后照判休眠（t-0358 件①防回归锚：系统事件不刷业务钟）", () => {
  // 右相 t-0358 病灶复核实锚（keyuser/wireless 真账）：三连 restart 后尾窗全是 bus.started，
  // 若系统事件进业务钟则 6 天前业务事件被「重启时刻」覆盖 → 永不休眠。现码 isBusiness 已滤
  // bus.*——本锚钉住：多行 bus.started（同秒三条）＋旧业务事件 → anchor 仍取业务事件。
  const events = [
    { kind: "task.completed", ts: new Date(NOW - 96 * H).toISOString() },
    { kind: "bus.started", ts: new Date(NOW - 2 * H).toISOString() },
    { kind: "bus.started", ts: new Date(NOW - 2 * H).toISOString() },
    { kind: "bus.started", ts: new Date(NOW - 2 * H).toISOString() },
  ];
  const idle = judgeIdleWorkspaces([wsOf("d:/a", events)], { nowMs: NOW, idleThresholdMs: TH });
  assert.equal(idle.length, 1, "96h 前的业务事件 > 6h 阈值 → 照判休眠（bus.started 不清钟）");
  assert.equal(idle[0].anchor_kind, "business", "锚＝业务事件非 bus.started");
  assert.equal(idle[0].last_business_kind, "task.completed");
  assert.ok(idle[0].idle_ms >= 96 * H, "idle_ms 从业务事件起算（≥96h），非重启时刻的 2h");
});

test("G-idle：bus.started 后有新业务事件 → 照旧活跃（业务钟正常走）", () => {
  const events = [
    { kind: "bus.started", ts: new Date(NOW - 8 * H).toISOString() },
    { kind: "task.created", ts: new Date(NOW - 1 * H).toISOString() },
  ];
  assert.equal(judgeIdleWorkspaces([wsOf("d:/a", events)], { nowMs: NOW, idleThresholdMs: TH }).length, 0, "重启后 1h 有业务动静 → 不休眠");
});

test("G-idle：默认阈值 6h 与桥同源口径", () => {
  assert.equal(DEFAULT_IDLE_THRESHOLD_MS, 6 * 60 * 60 * 1000);
});

test("G-idle：session_id 缺失/形状不合法的死条目**钉不住**工作区（t-0044 一般 1，与桥同口径）", () => {
  const events = [{ kind: "task.created", ts: new Date(NOW - 8 * H).toISOString() }];
  const dead = judgeIdleWorkspaces([wsOf("d:/a", events)], {
    nowMs: NOW, idleThresholdMs: TH,
    dutyEntries: [{ seat: "访客", workspace: "d:/a", session_id: null }], // KEYuser 红点形状
  });
  assert.equal(dead.length, 1, "死条目不钉——否则事故项目永不入休眠支部");
  const sess = judgeIdleWorkspaces([wsOf("d:/a", events)], {
    nowMs: NOW, idleThresholdMs: TH,
    dutyEntries: [{ seat: "中书", workspace: "d:/a", session_id: "sess-de-00003" }], // zcode 形状不可路由
  });
  assert.equal(sess.length, 1, "sess_ 形状不可路由 → 同口径不钉");
  const alive = judgeIdleWorkspaces([wsOf("d:/a", events)], {
    nowMs: NOW, idleThresholdMs: TH,
    dutyEntries: [{ seat: "参议", workspace: "d:/a", session_id: "session-de-00001" }],
  });
  assert.equal(alive.length, 0, "可路由活条目照常钉住");
});

test("G-idle·批⑤语义反转（11-29 常政裁决）：池占用退出 awake——静默超阈值照判休眠；duty 条目仍钉住；manual_status:active 反向开关兜底真人在岗", () => {
  const events = [{ kind: "task.created", ts: new Date(NOW - 8 * H).toISOString() }];
  const idle = judgeIdleWorkspaces([wsOf("d:/a", events)], {
    nowMs: NOW, idleThresholdMs: TH,
    poolEntries: [{ workspace: "D:/A", session_id: "session-abc-123" }],
  });
  assert.equal(idle.length, 1, "池席可路由占用在场 → 照判休眠（批⑤「占用即钉」反转——失位占用不挡休眠）");
  const unroutable = judgeIdleWorkspaces([wsOf("d:/a", events)], {
    nowMs: NOW, idleThresholdMs: TH,
    poolEntries: [{ workspace: "D:/A", session_id: null }],
  });
  assert.equal(unroutable.length, 1, "session_id null 的池占用同样不挡（占用条目原地保留，桥失位报警照发）");
  // duty 条目仍钉住（点卯制权威面，行为不变）
  const duty = judgeIdleWorkspaces([wsOf("d:/a", events)], {
    nowMs: NOW, idleThresholdMs: TH,
    dutyEntries: [{ workspace: "D:/A", session_id: "session-abc-123" }],
  });
  assert.equal(duty.length, 0, "全局席 duty 条目在场仍钉住不休眠（点卯制面不动）");
  // manual_status:"active" 反向开关：真人挂机要保持展开的支部
  const active = judgeIdleWorkspaces([wsOf("d:/a", events)], {
    nowMs: NOW, idleThresholdMs: TH,
    manualByWs: { "d:/a": "active" },
  });
  assert.equal(active.length, 0, "manual_status:active 强制展开（与 dormant 对称，11-29 裁决配套）");
});

test("G-idle·批⑤：manual_status=dormant 强制休眠（无视时间判据与 awake）——常政人为拔下通道", () => {
  const fresh = [{ kind: "task.progress", ts: new Date(NOW - 1 * H).toISOString() }];
  const dormant = judgeIdleWorkspaces([wsOf("d:/a", fresh)], {
    nowMs: NOW, idleThresholdMs: TH, manualByWs: { "d:/a": "dormant" },
  });
  assert.equal(dormant.length, 1, "人为强制拔下：阈值内也休眠");
  const awakeAndActive = judgeIdleWorkspaces([wsOf("d:/a", fresh)], {
    nowMs: NOW, idleThresholdMs: TH, manualByWs: { "d:/a": "active" },
  });
  assert.equal(awakeAndActive.length, 0, "active 只是显式上朝标记，不改变时间派生（保持不入）");
});
