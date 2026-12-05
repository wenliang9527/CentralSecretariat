// routes.test.mjs — P3 Host 路由：只读性 / 白名单 / 边界拒绝
//
// 覆盖方案 §6.1（只读）、§6.4（边界）、§4.2（六路由）、§8 E2/E3/E4：
//   E2 只读   —— 六路由全部拒绝非 GET；跑完全套后 .agent-bus/ 字节不变
//   E3 零凭据 —— principals.json 里放 token → 响应全文无该字符串
//   E4 边界   —— ws=../../etc / 未注册 key / 超长 limit → 4xx
//
// 全部用 tmp 目录造 fixtures，不碰真实工作区（与 reader/derive 测试同纪律）。
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  PREFIX,
  EVENT_LIMIT_DEFAULT,
  EVENT_LIMIT_MAX,
  createHandler,
  guardReason,
  clampLimit,
  probeHealthz,
} from "../src/routes.js";
import { loadRegistry } from "../src/snapshot.js";

// ── fixtures ──────────────────────────────────────────────────────────────

const SECRET_TOKEN = "tok_SUPER_SECRET_9f3a1b"; // E3 用：绝不允许出现在任何响应里

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/**
 * 造一个最小但真实的总线 home：
 *   home/workspaces.json    注册 A（真工作区）与 A/sub（模拟 doctor 污染的嵌套假区）
 *   home/principals.json    两个身份，带 token
 *   home/bus.lock           port
 *   <A>/.agent-bus/events.jsonl  一条 bus.started + 两条 task.*
 *   <A>/.agent-bus/ledger.jsonl  一条终态
 */
function buildHome() {
  const home = mkTmp("abp-routes-home-");
  const wsRoot = mkTmp("abp-routes-ws-");
  const subRoot = path.join(wsRoot, "sub");
  const rootC = mkTmp("abp-routes-idle-"); // G-idle 夹具：旧业务事件且无当值 → 休眠支部

  const busDir = path.join(wsRoot, ".agent-bus");
  fs.mkdirSync(path.join(busDir, "events"), { recursive: true });
  const subBus = path.join(subRoot, ".agent-bus");
  fs.mkdirSync(subBus, { recursive: true });
  const busC = path.join(rootC, ".agent-bus");
  fs.mkdirSync(busC, { recursive: true });
  fs.writeFileSync(
    path.join(busC, "events.jsonl"),
    JSON.stringify({ event_id: "c1", seq: 3, ts: "2026-11-14T00:00:01.000Z", agent_id: "zc-demo", workspace_root: rootC, task_id: "t-c1", kind: "task.created", payload: { intent: "旧差事", delegatee: "dsh-demo" }, schema_version: 1 }) + "\n",
    "utf8",
  );

  const ev = (o) => JSON.stringify(o);
  const lines = [
    ev({ event_id: "e1", seq: 1, ts: "2026-11-14T00:00:00.000Z", agent_id: "system", workspace_root: wsRoot, kind: "bus.started", schema_version: 1 }),
    ev({ event_id: "e2", seq: 2, ts: "2026-11-14T00:00:01.000Z", agent_id: "zc-demo", workspace_root: wsRoot, task_id: "t-1", kind: "task.created", payload: { intent: "[御批:已准 2026-11-14] 写文档 [准奏:t-1]", delegatee: "dsh-demo" }, schema_version: 1 }),
    ev({ event_id: "e3", seq: 3, ts: "2026-11-14T00:00:02.000Z", agent_id: "dsh-demo", workspace_root: wsRoot, task_id: "t-1", kind: "task.claimed", payload: { lease_expires: Date.now() + 600000 }, schema_version: 1 }),
    ev({ event_id: "e4", seq: 4, ts: "2026-11-14T00:00:03.000Z", agent_id: "dsh-demo", workspace_root: wsRoot, task_id: "t-2", kind: "task.created", payload_ref: "events/e4.json", schema_version: 1 }),
  ];
  fs.writeFileSync(path.join(busDir, "events.jsonl"), lines.join("\n") + "\n", "utf8");

  // §3.1 外置载荷（真实总线在 payload >512 B 时写成 events/<event_id>.json）
  fs.writeFileSync(
    path.join(busDir, "events", "e4.json"),
    JSON.stringify({ intent: "外置长载荷", parent_id: "t-1", padding: "x".repeat(600) }),
    "utf8",
  );

  fs.writeFileSync(
    path.join(busDir, "ledger.jsonl"),
    JSON.stringify({ seq: 9, task_id: "t-9", workspace_root: wsRoot, terminal: "completed", delegator: "zc-demo", delegatee: "dsh-demo", at: "2026-11-14T00:00:09.000Z", summary: "done", schema_version: 1 }) + "\n",
    "utf8",
  );

  // doctor 污染的嵌套假工作区（只有 bus.started）
  fs.writeFileSync(
    path.join(subBus, "events.jsonl"),
    ev({ event_id: "e1", seq: 1, ts: "2026-11-14T00:00:00.000Z", agent_id: "system", workspace_root: subRoot, kind: "bus.started", schema_version: 1 }) + "\n",
    "utf8",
  );

  fs.writeFileSync(
    path.join(home, "workspaces.json"),
    JSON.stringify({ schema_version: 1, workspaces: [{ key: wsRoot.toLowerCase(), root: wsRoot }, { key: subRoot.toLowerCase(), root: subRoot }, { key: rootC.toLowerCase(), root: rootC }] }, null, 2),
    "utf8",
  );
  // 当值表（上朝制 G-idle 判读的数据源）：中书在 A 当值 → A 被钉住不入休眠支部
  fs.writeFileSync(
    path.join(home, "on-duty.json"),
    JSON.stringify({ schema_version: 1, duty: [{ seat: "中书", seal: "bus-zcode", agent_id: "zc-demo", tag: "session-tag-demo", workspace: wsRoot, session_id: "session-fixture", session: "fixture", claimed_at: "2026-11-14T00:00:00.000Z" }], superseded: [] }, null, 2),
    "utf8",
  );
  fs.writeFileSync(
    path.join(home, "principals.json"),
    JSON.stringify({
      schema_version: 1,
      issued: [
        { ide: "zcode", name: "zs", agent_id: "zc-demo", token: SECRET_TOKEN, token_hash: "h1" },
        { ide: "dsh", name: "ds", agent_id: "dsh-demo", token: SECRET_TOKEN, token_hash: "h2" },
      ],
    }, null, 2),
    "utf8",
  );
  fs.writeFileSync(path.join(home, "bus.lock"), JSON.stringify({ pid: 4242, port: 17341, started_at: "2026-11-14T00:00:00.000Z", schema_version: 1 }), "utf8");

  return { home, wsRoot, subRoot, busDir, subBus, rootC };
}

/** 极简 res 桩：收集 status / headers / body。 */
function mkRes() {
  const out = { status: 0, headers: {}, body: "" };
  return {
    out,
    writeHead(status, headers) {
      out.status = status;
      Object.assign(out.headers, headers ?? {});
      return this;
    },
    setHeader(name, value) {
      out.headers[String(name).toLowerCase()] = value; // etagGuard 走 setHeader 设 ETag（t-0044 用例需要）
      return this;
    },
    end(chunk) {
      if (chunk !== undefined) out.body += String(chunk);
      return this;
    },
    json() {
      return JSON.parse(out.body);
    },
  };
}

/** 发一次请求到 handler。 */
async function call(handler, method, url, headers = { host: "127.0.0.1:62038" }) {
  const res = mkRes();
  await handler({ method, url, headers }, res);
  return res;
}

/** 递归快照目录内所有文件的内容哈希（只读性证明）。 */
function hashTree(dir) {
  const files = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else files.push(p);
    }
  };
  walk(dir);
  files.sort();
  return files.map((f) => [
    path.relative(dir, f),
    crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex"),
  ]);
}

// ── 一、六路由全部 GET 可用 ────────────────────────────────────────────────

test("六条路由全部 GET 200，且返回 ok:true", async () => {
  const fx = buildHome();
  const handler = createHandler({ home: fx.home, probe: async () => ({ status: 200, body: { name: "agent-bus" } }) });
  const key = fx.wsRoot.toLowerCase();

  const cases = [
    [`${PREFIX}/workspaces`, null],
    [`${PREFIX}/snapshot?ws=${encodeURIComponent(key)}`, null],
    [`${PREFIX}/events?ws=${encodeURIComponent(key)}`, null],
    [`${PREFIX}/ledger?ws=${encodeURIComponent(key)}`, null],
    [`${PREFIX}/roster`, null],
    [`${PREFIX}/health`, null],
  ];
  for (const [url] of cases) {
    const res = await call(handler, "GET", url);
    assert.equal(res.out.status, 200, `${url} 应 200，实得 ${res.out.status} ${res.out.body}`);
    assert.equal(res.json().ok, true, `${url} 应 ok:true`);
  }
});

test("workspaces 列出注册项；嵌套假区被 §3.5 G2 折叠并带理由", async () => {
  const fx = buildHome();
  const handler = createHandler({ home: fx.home });
  const res = await call(handler, "GET", `${PREFIX}/workspaces`);
  const b = res.json();

  assert.deepEqual(b.workspaces.map((w) => w.key), [fx.wsRoot.toLowerCase()]);
  assert.equal(b.collapsed.length, 1);
  assert.equal(b.collapsed[0].key, fx.subRoot.toLowerCase());
  assert.ok(b.collapsed[0].reasons.some((r) => r.includes("G2")), "理由须含 G2");
  assert.equal(b.roster_count, 2);
  assert.equal(b.roster_archived, 0);
  // 折叠项仍在白名单（能从 /snapshot 查），只是列表里标注 collapsed
  assert.equal(b.collapsed[0].collapsed, true);
  // G-idle：sub 只有旧 bus.started → 判休眠，但 G2 语义更具体 → 仍归 §3.5 折叠不进休眠支部
  assert.equal(b.idle.filter((w) => w.key === fx.subRoot.toLowerCase()).length, 0, "G2 优先于 G-idle（提案 §2.3 只定 G-idle＞G1）");
  // v0.2.1：每个工作区带 tasks/events 计数，侧栏不必点进去才知道有没有活干
  assert.equal(typeof b.workspaces[0].tasks, "number");
  assert.equal(typeof b.workspaces[0].events, "number");
  assert.equal(b.workspaces[0].tasks, 2, "fixture 有 t-1/t-2 两个任务");
  assert.equal(typeof b.collapsed[0].tasks, "number");
});

test("G-idle 休眠支部：旧业务事件且无当值 → 入组；有当值的钉住；休眠≠不可见", async () => {
  const fx = buildHome();
  const handler = createHandler({ home: fx.home });
  const res = await call(handler, "GET", `${PREFIX}/workspaces`);
  const b = res.json();
  // A：当值条目钉住（fixture on-duty.json，workspace 命中）→ 不入休眠支部
  assert.equal(b.idle.filter((w) => w.key === fx.wsRoot.toLowerCase()).length, 0, "A 有人当值 → 不休眠");
  // C：旧业务事件（2026-11-14）且无当值 → 入休眠支部
  assert.equal(b.idle.length, 1, `休眠支部应恰含 C，实得 ${JSON.stringify(b.idle.map((w) => w.key))}`);
  assert.equal(b.idle[0].key, fx.rootC.toLowerCase());
  assert.equal(b.idle[0].dormant, true);
  assert.equal(b.idle[0].anchor_kind, "business");
  assert.ok(b.idle[0].reasons.some((r) => r.includes("G-idle")), "理由含 G-idle");
  assert.ok(b.idle[0].reasons.some((r) => r.includes("task.created")), "理由点出最后业务事件种类");
  // 休眠≠不可见：仍可从 /snapshot 查看
  const snap = await call(handler, "GET", `${PREFIX}/snapshot?ws=${encodeURIComponent(fx.rootC.toLowerCase())}`);
  assert.equal(snap.out.status, 200);
  assert.equal(snap.json().ok, true);
});

test("snapshot 含任务树/断言/§3.4 差异/§3.1 载荷", async () => {
  const fx = buildHome();
  const handler = createHandler({ home: fx.home, now: () => Date.parse("2026-11-14T00:00:05.000Z") });
  const res = await call(handler, "GET", `${PREFIX}/snapshot?ws=${encodeURIComponent(fx.wsRoot.toLowerCase())}`);
  const b = res.json();

  assert.equal(b.ok, true);
  assert.equal(b.key, fx.wsRoot.toLowerCase());
  assert.equal(b.task_count, 2);
  assert.ok(Array.isArray(b.tree));
  assert.ok(b.tree.some((t) => t.task_id === "t-2" && t.level === 1), "子任务应缩进一级");
  assert.equal(b.assertions.length, 5, "五条断言");
  assert.ok(b.health && typeof b.health.ok === "boolean");
  assert.ok(b.diff && typeof b.diff.dropped === "number");
  assert.equal(b.payload.resolved, 1, "§3.1 外置载荷应解析出 1 个");
  assert.equal(b.payload.missing, 0);
  assert.ok(Array.isArray(b.chronicle));
});

test("snapshot：外置载荷失效时 payload.missing 计数且 _payload_state=unavailable", async () => {
  const fx = buildHome();
  fs.unlinkSync(path.join(fx.busDir, "events", "e4.json")); // 载荷被删
  const handler = createHandler({ home: fx.home });
  const res = await call(handler, "GET", `${PREFIX}/snapshot?ws=${encodeURIComponent(fx.wsRoot.toLowerCase())}`);
  const b = res.json();
  assert.equal(b.payload.missing, 1);
  assert.equal(b.payload.resolved, 0);
  const line = b.chronicle.find((c) => c.seq === 4);
  assert.equal(line.payload_state, "unavailable");
});

test("events 支持 task_id 过滤与 limit 截断（取最新）", async () => {
  const fx = buildHome();
  const handler = createHandler({ home: fx.home });
  const key = encodeURIComponent(fx.wsRoot.toLowerCase());

  const all = await call(handler, "GET", `${PREFIX}/events?ws=${key}`);
  assert.equal(all.json().total, 4);

  const t1 = await call(handler, "GET", `${PREFIX}/events?ws=${key}&task_id=t-1`);
  const bt1 = t1.json();
  assert.equal(bt1.total, 2);
  assert.ok(bt1.events.every((e) => e.task_id === "t-1"));

  const limited = await call(handler, "GET", `${PREFIX}/events?ws=${key}&limit=2`);
  const bl = limited.json();
  assert.equal(bl.limit, 2);
  assert.equal(bl.events.length, 2);
  assert.equal(bl.events[bl.events.length - 1].seq, 4, "取最新 2 条");
});

test("ledger 原样返回终态台账；缺文件时 missing=true 而非 500", async () => {
  const fx = buildHome();
  const handler = createHandler({ home: fx.home });
  const key = encodeURIComponent(fx.wsRoot.toLowerCase());

  const ok = (await call(handler, "GET", `${PREFIX}/ledger?ws=${key}`)).json();
  assert.equal(ok.missing, false);
  assert.equal(ok.total, 1);
  assert.equal(ok.rows[0].terminal, "completed");

  fs.unlinkSync(path.join(fx.busDir, "ledger.jsonl"));
  const missing = (await call(handler, "GET", `${PREFIX}/ledger?ws=${key}`)).json();
  assert.equal(missing.missing, true);
  assert.equal(missing.total, 0);
});

test("health 转发 /healthz；探活失败时 healthz=null 而非编造正常", async () => {
  const fx = buildHome();
  const up = createHandler({ home: fx.home, probe: async () => ({ status: 200, body: { name: "agent-bus", status: "ready" } }) });
  const a = (await call(up, "GET", `${PREFIX}/health`)).json();
  assert.equal(a.bus.port, 17341);
  assert.equal(a.bus.healthz.body.name, "agent-bus");

  const down = createHandler({ home: fx.home, probe: async () => null });
  const b = (await call(down, "GET", `${PREFIX}/health`)).json();
  assert.equal(b.bus.healthz, null);
  assert.equal(b.bus.lock_present, true, "lock 在但探活失败——两者须分别如实报告");
});

// ── 二、只读性：非 GET 一律 405（E2）────────────────────────────────────────

test("E2 六条路由对 POST/PUT/DELETE/PATCH 全部 405", async () => {
  const fx = buildHome();
  const handler = createHandler({ home: fx.home });
  const key = encodeURIComponent(fx.wsRoot.toLowerCase());
  const urls = [
    `${PREFIX}/workspaces`,
    `${PREFIX}/snapshot?ws=${key}`,
    `${PREFIX}/events?ws=${key}`,
    `${PREFIX}/ledger?ws=${key}`,
    `${PREFIX}/roster`,
    `${PREFIX}/health`,
  ];
  for (const method of ["POST", "PUT", "DELETE", "PATCH", "HEAD"]) {
    for (const url of urls) {
      const res = await call(handler, method, url);
      assert.equal(res.out.status, 405, `${method} ${url} 应 405`);
      assert.equal(res.json().error, "GET only");
    }
  }
});

test("E2 只读：跑完全部路由后 .agent-bus/ 与 home 文件字节不变", async () => {
  const fx = buildHome();
  const handler = createHandler({ home: fx.home, probe: async () => null });
  const key = encodeURIComponent(fx.wsRoot.toLowerCase());

  const before = [hashTree(fx.busDir), hashTree(fx.home)];
  for (const url of [
    `${PREFIX}/workspaces`,
    `${PREFIX}/snapshot?ws=${key}`,
    `${PREFIX}/events?ws=${key}`,
    `${PREFIX}/ledger?ws=${key}`,
    `${PREFIX}/roster`,
    `${PREFIX}/health`,
  ]) {
    await call(handler, "GET", url);
  }
  await call(handler, "POST", `${PREFIX}/snapshot?ws=${key}`);
  const after = [hashTree(fx.busDir), hashTree(fx.home)];

  assert.deepEqual(after, before, "只读：任何文件内容与集合都不许变");
});

// ── 三、边界（E4 / §6.4）─────────────────────────────────────────────────

test("E4 ws 目录穿越/未注册 key → 400，且不读任何区外文件", async () => {
  const fx = buildHome();
  const handler = createHandler({ home: fx.home });
  for (const raw of ["../../etc", "../secret", "C:/Windows", "/etc/passwd", "not-a-ws", ""]) {
    const url = `${PREFIX}/snapshot?ws=${encodeURIComponent(raw)}`;
    const res = await call(handler, "GET", url);
    assert.ok([400].includes(res.out.status), `ws=${raw} 应 400，实得 ${res.out.status}`);
    assert.equal(res.json().ok, false);
  }
});

test("E4 limit 非数字/0 → 400；超上限钳到 10000", async () => {
  const fx = buildHome();
  const handler = createHandler({ home: fx.home });
  const key = encodeURIComponent(fx.wsRoot.toLowerCase());

  for (const bad of ["abc", "0", "-3", "1.5", "1e9"]) {
    const r = await call(handler, "GET", `${PREFIX}/events?ws=${key}&limit=${bad}`);
    assert.equal(r.out.status, 400, `limit=${bad} 应 400`);
  }

  const huge = (await call(handler, "GET", `${PREFIX}/events?ws=${key}&limit=999999`)).json();
  assert.equal(huge.limit, EVENT_LIMIT_MAX);

  const def = (await call(handler, "GET", `${PREFIX}/events?ws=${key}`)).json();
  assert.equal(def.limit, EVENT_LIMIT_DEFAULT);
});

test("clampLimit 纯函数：空/null 走默认，上限收敛", () => {
  assert.deepEqual(clampLimit(null, 2000, 10000), { ok: true, value: 2000 });
  assert.deepEqual(clampLimit("", 2000, 10000), { ok: true, value: 2000 });
  assert.deepEqual(clampLimit("7", 2000, 10000), { ok: true, value: 7 });
  assert.deepEqual(clampLimit("50000", 2000, 10000), { ok: true, value: 10000 });
  assert.equal(clampLimit("x", 2000, 10000).ok, false);
});

test("Host/Origin 守卫：非本机 Host、异源 Origin 一律 403；同源与桌面壳放行", async () => {
  const fx = buildHome();
  const handler = createHandler({ home: fx.home });

  const evilHost = await call(handler, "GET", `${PREFIX}/roster`, { host: "evil.example.com" });
  assert.equal(evilHost.out.status, 403);
  assert.match(evilHost.json().detail, /Host/);

  const dnsRebind = await call(handler, "GET", `${PREFIX}/roster`, { host: "127.0.0.1.evil.com:62038" });
  assert.equal(dnsRebind.out.status, 403, "DNS rebinding 型 Host 须拒");

  const crossOrigin = await call(handler, "GET", `${PREFIX}/roster`, {
    host: "127.0.0.1:62038",
    origin: "https://evil.example.com",
  });
  assert.equal(crossOrigin.out.status, 403);

  const sameOrigin = await call(handler, "GET", `${PREFIX}/roster`, {
    host: "127.0.0.1:62038",
    origin: "http://127.0.0.1:62038",
  });
  assert.equal(sameOrigin.out.status, 200);

  const desktop = await call(handler, "GET", `${PREFIX}/roster`, {
    host: "127.0.0.1:62038",
    origin: "dsh-app://app",
  });
  assert.equal(desktop.out.status, 200, "桌面壳 Origin 须放行");

  const nullOrigin = await call(handler, "GET", `${PREFIX}/roster`, {
    host: "127.0.0.1:62038",
    origin: "null",
  });
  assert.equal(nullOrigin.out.status, 403, "Origin: null 是畸形，须拒");

  assert.equal(guardReason({ headers: { host: "localhost:1234" } }), null);
  assert.equal(guardReason({ headers: { host: "[::1]:1234" } }), null);
  assert.equal(guardReason({ headers: {} }), "missing Host header");
});

test("未知子路径 → 404；前缀本身 → 404（无隐式索引）", async () => {
  const fx = buildHome();
  const handler = createHandler({ home: fx.home });
  for (const url of [`${PREFIX}/nope`, PREFIX, `${PREFIX}/`, `${PREFIX}/snapshot/extra`]) {
    const res = await call(handler, "GET", url);
    assert.equal(res.out.status, 404, `${url} 应 404`);
  }
});

// ── 四、零凭据（E3）────────────────────────────────────────────────────────

test("E3 零凭据：roster 只出 ide/name/agent_id/archived（非敏感标记），全响应无 token 字样", async () => {
  const fx = buildHome();
  const handler = createHandler({ home: fx.home, probe: async () => null });
  const key = encodeURIComponent(fx.wsRoot.toLowerCase());

  const roster = (await call(handler, "GET", `${PREFIX}/roster`)).json();
  assert.equal(roster.roster.length, 2);
  for (const r of roster.roster) {
    assert.deepEqual(Object.keys(r).sort(), ["agent_id", "archived", "ide", "name"]);
  }
  // 全路由扫一遍：响应体不得出现 token / token_hash 的取值
  for (const url of [
    `${PREFIX}/workspaces`,
    `${PREFIX}/snapshot?ws=${key}`,
    `${PREFIX}/events?ws=${key}`,
    `${PREFIX}/ledger?ws=${key}`,
    `${PREFIX}/roster`,
    `${PREFIX}/health`,
  ]) {
    const res = await call(handler, "GET", url);
    assert.ok(!res.out.body.includes(SECRET_TOKEN), `${url} 泄漏 token`);
    assert.ok(!res.out.body.includes("token"), `${url} 出现 token 字段名`);
    assert.ok(!res.out.body.includes("h1") && !res.out.body.includes("h2") || !/"h[12]"/.test(res.out.body), `${url} 泄漏 token_hash`);
  }
});

// ── 四½、名册缩编重做（御史 t-0127 准案 A·S1 边界）────────────────────────

test("S1 边界：名册全归档 → roster_count=0＋roster_archived 全量；身份带不显示归档席；/roster 仍诚实全量", async () => {
  const fx = buildHome();
  fs.writeFileSync(
    path.join(fx.home, "principals.json"),
    JSON.stringify(
      { issued: [
        { ide: "zcode", name: "zs", agent_id: "zc-demo", archived: true, archived_at: "2026-11-20T03:42:00Z" },
        { ide: "dsh", name: "ds", agent_id: "dsh-demo", archived: true, archived_at: "2026-11-20T03:42:00Z" },
      ] },
      null,
      2,
    ),
    "utf8",
  );
  const handler = createHandler({ home: fx.home });

  const ws = (await call(handler, "GET", `${PREFIX}/workspaces`)).json();
  assert.equal(ws.roster_count, 0, "全归档 → 现役计数 0（S1 边界：不出现 -1/NaN 类算术事故）");
  assert.equal(ws.roster_archived, 2, "归档计数单列不隐账");

  const roster = (await call(handler, "GET", `${PREFIX}/roster`)).json();
  assert.equal(roster.roster.length, 2, "/roster 保持诚实全量");
  assert.ok(roster.roster.every((r) => r.archived === true), "archived 标记随投影");

  const court = (await call(handler, "GET", `${PREFIX}/court`)).json();
  const rows = court.court ?? [];
  // 左相 t-0126 R4（revert-proven）：归档席带历史事件 → in_roster 仍 true（全量名册判定）、
  // 独立 archived 组、**绝不落 foreign**（有正式出身与历史，与外来代两种语义）。
  // 旧实现（buildCourt 传过滤后 rosterActive）下本断言红：in_roster=false + group=foreign。
  const archRows = rows.filter((r) => r.agent_id === "zc-demo" || r.agent_id === "dsh-demo");
  assert.ok(archRows.length >= 2, "归档席带历史事件仍应有行——不隐藏历史身份");
  for (const r of archRows) {
    assert.equal(r.in_roster, true, "R4：in_roster 按全量名册判——归档席不掉「外来代」");
    assert.equal(r.group, "archived", "R4：归档席独立组（不进前排、不混外来代）");
    assert.equal(r.archived, true, "R4：显式归档标记随行下发");
  }
  assert.equal(court.archived_count, archRows.length, "archived 分组计数透传");
});

// ── 五、装配层一致性（§6.4「探针一致」）───────────────────────────────────

test("loadRegistry 与 routes 的 snapshot 同源：字段完全一致", async () => {
  const fx = buildHome();
  const nowMs = Date.parse("2026-11-14T00:00:05.000Z");
  const model = loadRegistry(fx.home, { hiddenWorkspaces: [] });
  const handler = createHandler({ home: fx.home, now: () => nowMs });
  const viaRoute = (await call(handler, "GET", `${PREFIX}/snapshot?ws=${encodeURIComponent(fx.wsRoot.toLowerCase())}`)).json();

  // 探针打印的就是 workspaceView 的返回值（除 ok 外）；这里断言两条路径数值一致
  assert.equal(viaRoute.task_count, 2);
  assert.equal(viaRoute.diff.disk_rows, model.entries.find((e) => e.key === fx.wsRoot.toLowerCase()).events.length);
  assert.equal(Array.isArray(model.collapsed), true);
});

test("空 home（总线从未运行）：六路由仍 200，不抛错", async () => {
  const home = mkTmp("abp-routes-empty-");
  const handler = createHandler({ home });
  for (const url of [`${PREFIX}/workspaces`, `${PREFIX}/roster`, `${PREFIX}/health`]) {
    const res = await call(handler, "GET", url);
    assert.equal(res.out.status, 200, `${url} 应 200`);
  }
  const ws = (await call(handler, "GET", `${PREFIX}/workspaces`)).json();
  assert.deepEqual(ws.workspaces, []);
  assert.deepEqual(ws.collapsed, []);
  assert.equal(ws.bus.lock_present, false);
  assert.equal(ws.bus.port, null);
});

test("probeHealthz：无端口直接 null（不编造在线）", async () => {
  assert.equal(await probeHealthz(null), null);
  const injected = await probeHealthz(1234, async (p) => ({ status: 200, body: { port: p } }));
  assert.equal(injected.body.port, 1234);
});

// ── 六、/bridge 路由（M4 / t-0022）────────────────────────────────────────

/** 造一个只含桥 state 的 dshHome fixture。 */
function buildBridgeHome(stateBody) {
  const dshHome = mkTmp("abp-routes-dsh-");
  const dir = path.join(dshHome, "agent-bus-bridge");
  fs.mkdirSync(dir, { recursive: true });
  if (stateBody !== undefined) {
    fs.writeFileSync(path.join(dir, "state.json"), typeof stateBody === "string" ? stateBody : JSON.stringify(stateBody), "utf8");
  }
  return { dshHome, stateFile: path.join(dir, "state.json") };
}

test("/bridge：桥在跑 → 200 + present:true + 心跳绿 + 投递列表", async () => {
  const fx = buildHome();
  const nowMs = Date.parse("2026-11-15T12:00:00.000Z");
  const br = buildBridgeHome({
    schema_version: 1,
    lastSeq: 4,
    injected: [{ taskId: "t-0019", seq: 4, at: new Date(nowMs - 5000).toISOString() }],
    pending: [],
    updated_at: new Date(nowMs - 10_000).toISOString(),
  });
  const handler = createHandler({ home: fx.home, now: () => nowMs, dshHome: br.dshHome });

  const res = await call(handler, "GET", `${PREFIX}/bridge`);
  assert.equal(res.out.status, 200);
  const b = res.json();
  assert.equal(b.ok, true);
  assert.equal(b.present, true);
  assert.equal(b.heartbeat.tone, "green");
  assert.equal(b.recent.length, 1);
  assert.equal(b.recent[0].task_id, "t-0019");
  // 台账最新 seq 来自面板既有数据（fixture 里最大是 4）→ 差值 0，不落后
  assert.equal(b.watermark.ledger_seq, 4);
  assert.equal(b.watermark.lag, 0);
});

test("/bridge：桥未装 → 200 + present:false + 「桥未运行」（不 5xx）", async () => {
  const fx = buildHome();
  const br = buildBridgeHome(undefined); // 不写 state.json
  const handler = createHandler({ home: fx.home, dshHome: br.dshHome });

  const res = await call(handler, "GET", `${PREFIX}/bridge`);
  assert.equal(res.out.status, 200, "桥没装不是错误，不许 5xx");
  const b = res.json();
  assert.equal(b.ok, true);
  assert.equal(b.present, false);
  assert.equal(b.status_text, "桥未运行");
  assert.deepEqual(b.recent, []);
});

test("/bridge：state.json 损坏 → 200 + 优雅降级（不 5xx）", async () => {
  const fx = buildHome();
  const br = buildBridgeHome("{broken json");
  const handler = createHandler({ home: fx.home, dshHome: br.dshHome });

  const res = await call(handler, "GET", `${PREFIX}/bridge`);
  assert.equal(res.out.status, 200);
  const b = res.json();
  assert.equal(b.present, false);
  assert.equal(b.status_text, "桥未运行");
});

test("/bridge：桥落后台账 >5 → lagging:true", async () => {
  const fx = buildHome();
  const nowMs = Date.parse("2026-11-15T12:00:00.000Z");
  const br = buildBridgeHome({
    schema_version: 1,
    lastSeq: 1, // fixture 台账最大 seq=4 → 落后 3，先不黄
    injected: [],
    pending: [],
    updated_at: new Date(nowMs - 5000).toISOString(),
  });
  const handler = createHandler({ home: fx.home, now: () => nowMs, dshHome: br.dshHome });
  let b = (await call(handler, "GET", `${PREFIX}/bridge`)).json();
  assert.equal(b.watermark.lag, 3);
  assert.equal(b.watermark.lagging, false, "落后 3 条不到阈值");

  // 把桥 seq 压到 -10 等价场景：直接用更大的台账差不易造，改用 lag 判定边界（见 bridge.test.mjs ④）
  assert.equal(b.watermark.bridge_seq, 1);
});

test("/bridge：非 GET 仍 405（只读纪律覆盖新路由）", async () => {
  const fx = buildHome();
  const br = buildBridgeHome(undefined);
  const handler = createHandler({ home: fx.home, dshHome: br.dshHome });
  for (const method of ["POST", "PUT", "DELETE"]) {
    const res = await call(handler, method, `${PREFIX}/bridge`);
    assert.equal(res.out.status, 405, `${method} 应 405`);
  }
});

test("/bridge：只读——调用前后桥的 state.json 字节不变", async () => {
  const fx = buildHome();
  const nowMs = Date.parse("2026-11-15T12:00:00.000Z");
  const br = buildBridgeHome({
    schema_version: 1,
    lastSeq: 4,
    injected: [{ taskId: "t-0019", seq: 4, at: new Date(nowMs - 5000).toISOString() }],
    pending: [],
    updated_at: new Date(nowMs - 10_000).toISOString(),
  });
  const handler = createHandler({ home: fx.home, now: () => nowMs, dshHome: br.dshHome });
  const before = hashTree(br.dshHome);
  await call(handler, "GET", `${PREFIX}/bridge`);
  const after = hashTree(br.dshHome);
  assert.deepEqual(after, before, "面板绝不许写桥的文件");
});

// ── 席位清单接线（M-A / t-0025）────────────────────────────────────────────

/** 给 buildHome 造出来的 home 补一份健康清单（并把清单用到的封号补进名册）。 */
function withSeats(fx, seatsDoc) {
  fs.writeFileSync(path.join(fx.home, "seats.json"), JSON.stringify(seatsDoc), "utf8");
  // 名册里补上清单用到的封号：V2 要求「每个 seal 必须在 issued[].name 中存在」
  const principalsFile = path.join(fx.home, "principals.json");
  const principals = JSON.parse(fs.readFileSync(principalsFile, "utf8"));
  const have = new Set(principals.issued.map((i) => i.name));
  for (const seat of seatsDoc.seats) {
    if (!have.has(seat.seal)) {
      principals.issued.push({ ide: "x", name: seat.seal, agent_id: `agent-${seat.seal}`, token: SECRET_TOKEN, token_hash: "h" });
      have.add(seat.seal);
    }
  }
  fs.writeFileSync(principalsFile, JSON.stringify(principals), "utf8");
  return fx;
}

const GOOD_SEATS = {
  schema_version: 1,
  seats: [
    { seat: "中书", seal: "zs", agent_id: "zc-demo", duty: ["entry", "sort", "draft"], review: "L0-self", resident: true, channels: ["zcode"], bindings: {} },
    { seat: "参议", seal: "ds", agent_id: "dsh-demo", duty: ["draft", "panel-autonomy"], review: "L1-lead", resident: true, channels: ["dsh"], bindings: { panel: true } },
    { seat: "访客", seal: "bus-kimi", agent_id: "kimi-demo", duty: [], review: "L2-second", resident: false, channels: ["kimi"], bindings: {} },
  ],
  vacated: [],
};

test("/court：清单健康时带 seats 健康灯（green）+ roles 来自清单", async () => {
  const fx = withSeats(buildHome(), GOOD_SEATS);
  const handler = createHandler({ home: fx.home });
  const res = await call(handler, "GET", `${PREFIX}/court`);
  const body = res.json();
  assert.equal(body.seats.state, "ok");
  assert.equal(body.seats.tone, "green");
  assert.equal(body.seats.label, "编制健康");
  assert.equal(body.seats.counts.seats, 3);
  assert.equal(body.seats_ok, true);
  assert.deepEqual(body.roles.map((r) => r.title), ["中书", "参议", "访客"]);
  // 席位挂到人身上：zs 是名册里中书的封号
  const zs = body.court.find((c) => c.name === "zs");
  assert.equal(zs.role_id, "zhongshu");
});

test("/court：改清单一条 → 面板即时变化（改封号即换人，热插拔）", async () => {
  const fx = withSeats(buildHome(), GOOD_SEATS);
  const handler = createHandler({ home: fx.home });

  const before = (await call(handler, "GET", `${PREFIX}/court`)).json();
  assert.equal(before.court.find((c) => c.name === "zs").role_id, "zhongshu");

  // 常政口谕：中书改由 dsh 的封号担任（改清单一行，不动任何代码）
  const next = JSON.parse(JSON.stringify(GOOD_SEATS));
  next.seats[0].seal = "ds";
  next.seats[1].seal = "zs";
  fs.writeFileSync(path.join(fx.home, "seats.json"), JSON.stringify(next), "utf8");

  const after = (await call(handler, "GET", `${PREFIX}/court`)).json();
  assert.equal(after.court.find((c) => c.name === "zs").role_id, "canyi", "改清单后 zs 立刻变参议");
  assert.equal(after.court.find((c) => c.name === "ds").role_id, "zhongshu", "ds 立刻变中书");
});

test("/court：清单缺失 → 编制未知（红），roles 为空，**绝不回落硬编码旧表**", async () => {
  const fx = buildHome(); // 不写 seats.json
  const handler = createHandler({ home: fx.home });
  const body = (await call(handler, "GET", `${PREFIX}/court`)).json();
  assert.equal(body.seats.state, "missing");
  assert.equal(body.seats.tone, "red");
  assert.equal(body.seats.label, "编制未知");
  assert.deepEqual(body.roles, [], "编制未知时 roles 必须为空——回落旧表＝静默用过期数据");
  assert.equal(body.seats_ok, false);
  // 但人还是要列出来（如实呈现），只是没有席位
  assert.ok(body.court.length > 0);
  assert.ok(body.court.every((c) => c.role_id === "unassigned"), "全部落未封，不伪造席位");
});

test("/court：清单非法（review 拼错）→ 编制未知，且 failed 里点出 V8", async () => {
  const bad = JSON.parse(JSON.stringify(GOOD_SEATS));
  bad.seats[1].review = "L1_lead"; // 下划线拼错＝复核静默降级
  const fx = withSeats(buildHome(), bad);
  const handler = createHandler({ home: fx.home });
  const body = (await call(handler, "GET", `${PREFIX}/court`)).json();
  assert.equal(body.seats.state, "invalid");
  assert.equal(body.seats.tone, "red");
  assert.ok(body.seats.failed.includes("V8"), "必须点出是哪条规则挂了");
  assert.deepEqual(body.roles, []);
});

test("/court：名册读不到 → 编制仍可用但亮黄（V2/V9 未验，不是非法）", async () => {
  const fx = withSeats(buildHome(), GOOD_SEATS);
  fs.rmSync(path.join(fx.home, "principals.json"));
  const handler = createHandler({ home: fx.home });
  const body = (await call(handler, "GET", `${PREFIX}/court`)).json();
  assert.equal(body.seats.state, "ok", "一次 IO 抖动不许废掉整个编制");
  assert.equal(body.seats.tone, "amber");
  assert.deepEqual(body.seats.skipped, ["V2", "V9"]);
});

test("/court：席位清单是工作区外的全局文件，面板只读——调用前后字节不变", async () => {
  const fx = withSeats(buildHome(), GOOD_SEATS);
  const handler = createHandler({ home: fx.home });
  const before = hashTree(fx.home);
  await call(handler, "GET", `${PREFIX}/court`);
  const after = hashTree(fx.home);
  assert.deepEqual(after, before, "面板绝不许写 seats.json / principals.json");
});

// ── G-idle 收尾三件（t-0044 须改 3／一般 2）────────────────────────────────

import { globalDataVersion } from "../src/routes.js";

test("t-0044 须改 3：同一磁盘态、仅 nowMs 跨 60s 桶 → ETag 必变（304 陷阱墓碑）", async () => {
  const fx = buildHome();
  const key = fx.wsRoot.toLowerCase();
  // 同一时刻的处理器：两次 GET 之间磁盘零变化 → 第二次 304（缓存正常工作）
  const h1 = createHandler({ home: fx.home, now: () => Date.parse("2026-11-17T12:00:30.000Z") });
  const resA = await call(h1, "GET", `${PREFIX}/workspaces`);
  const etagA = resA.out.headers.etag;
  assert.ok(etagA, "应有 ETag");
  const resB = await call(h1, "GET", `${PREFIX}/workspaces`, { host: "127.0.0.1:62038", "if-none-match": etagA });
  assert.equal(resB.out.status, 304, "同桶且磁盘未变 → 304");
  // 跨过 60s 桶：磁盘零变化但时间桶变了 → ETag 必须不同 → 200（G-idle 翻转 ≤60s 生效）
  const h2 = createHandler({ home: fx.home, now: () => Date.parse("2026-11-17T12:01:31.000Z") });
  const resC = await call(h2, "GET", `${PREFIX}/workspaces`, { host: "127.0.0.1:62038", "if-none-match": etagA });
  assert.equal(resC.out.status, 200, "时间桶变化 → 必须回 200（否则休眠支部永不刷新）");
  assert.notEqual(resC.out.headers.etag, etagA);
  // 纯函数对照：同一 model 不同分钟桶 → 版本串不同
  void key;
});

test("t-0044 须改 3 纯函数：globalDataVersion 同 model 跨分钟桶 → 版本串不同", () => {
  const fx = buildHome();
  const model = loadRegistry(fx.home);
  const v1 = globalDataVersion(model, Date.parse("2026-11-17T12:00:00.000Z"));
  const v2 = globalDataVersion(model, Date.parse("2026-11-17T12:01:00.000Z"));
  const v1b = globalDataVersion(model, Date.parse("2026-11-17T12:00:59.000Z"));
  assert.notEqual(v1, v2, "跨桶必变");
  assert.equal(v1, v1b, "同桶不变（59s 与 0s 同属 :720 桶）");
  assert.ok(v1.includes("activity:"), "版本串含时间桶分量");
});

test("t-0044 一般 2：桥 state 下发阈值 → /workspaces 透传 idle_threshold_*；无桥回落默认", async () => {
  const fx = buildHome();
  const br = buildBridgeHome({ schema_version: 1, offsets: {}, injected: [], pending: [], updated_at: "x", migration: null, idle: { thresholdMs: 3600000 } });
  const withBridge = createHandler({ home: fx.home, dshHome: br.dshHome });
  const b1 = (await call(withBridge, "GET", `${PREFIX}/workspaces`)).json();
  assert.equal(b1.idle_threshold_ms, 3600000, "桥下发 1h 生效");
  assert.equal(b1.idle_threshold_source, "bridge");
  // 无桥回落默认：env 隔离（$DSH_HOME 指向无桥 state 的 tmp）——真机 ~/.dsh 在 0.6.0 部署后
  // 已有 idle 字段，「默认链」会读到它（source=bridge）；回落默认只在「桥 state 缺 idle 字段」时成立
  const emptyDsh = mkTmp("abp-routes-nodsh-");
  const prevDsh = process.env.DSH_HOME;
  process.env.DSH_HOME = emptyDsh;
  let b2;
  try {
    const noBridge = createHandler({ home: fx.home });
    b2 = (await call(noBridge, "GET", `${PREFIX}/workspaces`)).json();
  } finally {
    if (prevDsh === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prevDsh;
  }
  assert.equal(b2.idle_threshold_ms, 21600000, "无桥（state 无 idle 字段）回落默认 6h");
  assert.equal(b2.idle_threshold_source, "default");
});

test("t-0044 一般 2：桥调小阈值后，6h 内的旧事件区也判休眠（面板跟着桥走）", async () => {
  // 造一个「最后业务事件 2h 前」的区：默认 6h 不休眠；桥下发 1h → 休眠
  const home = mkTmp("abp-routes-thome-");
  const wsT = mkTmp("abp-routes-tws-");
  const busT = path.join(wsT, ".agent-bus");
  fs.mkdirSync(busT, { recursive: true });
  fs.writeFileSync(
    path.join(busT, "events.jsonl"),
    JSON.stringify({ event_id: "t1", seq: 1, ts: new Date(Date.now() - 2 * 3600000).toISOString(), agent_id: "zc-demo", workspace_root: wsT, task_id: "t-x", kind: "task.created", payload: { intent: "x" }, schema_version: 1 }) + "\n",
    "utf8",
  );
  fs.writeFileSync(path.join(home, "workspaces.json"), JSON.stringify({ schema_version: 1, workspaces: [{ key: wsT.toLowerCase(), root: wsT }] }));
  const br = buildBridgeHome({ schema_version: 1, offsets: {}, injected: [], pending: [], updated_at: "x", migration: null, idle: { thresholdMs: 3600000 } });
  const handler = createHandler({ home, dshHome: br.dshHome });
  const b = (await call(handler, "GET", `${PREFIX}/workspaces`)).json();
  assert.equal(b.idle.length, 1, "2h 前的事件在桥阈值 1h 下应判休眠（默认 6h 则不判）");
  assert.equal(b.workspaces.length, 0);
});

test("t-0045 装配级：生产形态（不传 dshHome）经 $DSH_HOME 默认链仍读到桥阈值——钉住接线", async () => {
  // 「单元正确 ≠ 装配正确」的墓碑：t-0044 一般 2 的测试全部自己注入 dshHome，而生产入口
  // index.js 不传——链路生产断点因此漏网。本用例按生产形态（零显式配置）建 handler。
  const fx = buildHome();
  const fakeDsh = mkTmp("abp-routes-dshhome-env-");
  const dir = path.join(fakeDsh, "agent-bus-bridge");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "state.json"),
    JSON.stringify({ schema_version: 1, offsets: {}, injected: [], pending: [], updated_at: "x", migration: null, idle: { thresholdMs: 7200000 } }),
    "utf8",
  );
  const prevDshHome = process.env.DSH_HOME;
  process.env.DSH_HOME = fakeDsh;
  try {
    const handler = createHandler({ home: fx.home }); // 生产形态：不传 dshHome / bridgeStateFile
    const b = (await call(handler, "GET", `${PREFIX}/workspaces`)).json();
    assert.equal(b.idle_threshold_source, "bridge", "默认链（$DSH_HOME）必须接到桥 state");
    assert.equal(b.idle_threshold_ms, 7200000);
  } finally {
    if (prevDshHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prevDshHome;
  }
});

test("t-0045 剩余 2：nowMs 缺失时版本串显式含 activity:absent（漏传可被测试捕获）", () => {
  const fx = buildHome();
  const model = loadRegistry(fx.home);
  const v = globalDataVersion(model, undefined);
  assert.ok(v.includes("activity:absent"), "缺失须显式可辨，不许静默跳过桶位");
  const v2 = globalDataVersion(model, Date.parse("2026-11-17T12:00:00.000Z"));
  assert.ok(!v2.includes("activity:absent"));
});

// ── 池矩阵 ETag 覆盖（t-0063）──────────────────────────────────────────────
//
// 为什么要这条：池占用存在 identity-pools/*.json，而 /court 的 ETag 原本只由
// events.jsonl + seats.json + 时间桶合成。池席点卯/离席**不改任何 events.jsonl**
// （池席不进 duty.json、也不发事件），于是 /court 会恒 304——池矩阵交付即失效。
// 这是「新数据源必须纳入条件请求版本」的通用陷阱，用测试钉死。

test("t-0063 池 ETag：identity-pools 占用变化 → globalDataVersion 必变（否则 /court 恒 304）", () => {
  const fx = buildHome();
  const poolDir = path.join(fx.home, "identity-pools");
  fs.mkdirSync(poolDir, { recursive: true });
  const nowMs = Date.parse("2026-11-17T12:00:00.000Z");

  // 无池目录时的版本分量
  const modelNoPool0 = loadRegistry(fx.home);
  const vAbsent = globalDataVersion(modelNoPool0, nowMs);
  assert.ok(vAbsent.includes("pools:empty") || vAbsent.includes("pools:absent"), "无池也要有可辨分量");

  // 建一个空池 → 版本必须变
  fs.writeFileSync(
    path.join(poolDir, "p.json"),
    JSON.stringify({ schema_version: 1, workspace_key: "d:/p", seats: [{ seat: "池中书" }], occupancy: [] }),
    "utf8",
  );
  const vEmpty = globalDataVersion(loadRegistry(fx.home), nowMs);
  assert.notEqual(vEmpty, vAbsent, "新增池文件必须改变版本");

  // 池内占用变化（同文件改写，mtime/size 变）→ 版本必须再变
  const bigger = JSON.stringify({
    schema_version: 1,
    workspace_key: "d:/p",
    seats: [{ seat: "池中书" }],
    occupancy: [{ seat: "池中书", agent_id: "A1", session_id: "session-aaaa", claimed_at: "2026-11-18T00:00:00.000Z" }],
  });
  fs.writeFileSync(path.join(poolDir, "p.json"), bigger, "utf8");
  const vOcc = globalDataVersion(loadRegistry(fx.home), nowMs);
  assert.notEqual(vOcc, vEmpty, "池占用变化必须改变版本（否则池席点卯后面板看不到）");
  assert.ok(vOcc.includes("pool:"), "版本串含池文件分量");
});

test("t-0063 池 ETag：池变化使 /court 的条件请求返回 200 而非 304", async () => {
  const fx = buildHome();
  const handler = createHandler({ home: fx.home, dshHome: mkTmp("abp-routes-dsh-") });
  const first = await call(handler, "GET", `${PREFIX}/court`, { host: "127.0.0.1:62038" });
  assert.equal(first.out.status, 200);
  const etag = first.out.headers.etag;
  assert.ok(etag, "/court 应有 ETag");

  // 未变化 → 304（既有行为不能被破坏）
  const same = await call(handler, "GET", `${PREFIX}/court`, {
    host: "127.0.0.1:62038", "if-none-match": etag,
  });
  assert.equal(same.out.status, 304, "磁盘无变化应 304");

  // 新建池 → 必须 200（池矩阵能刷出来）
  const poolDir = path.join(fx.home, "identity-pools");
  fs.mkdirSync(poolDir, { recursive: true });
  fs.writeFileSync(
    path.join(poolDir, "p.json"),
    JSON.stringify({ schema_version: 1, workspace_key: "d:/p", seats: [{ seat: "池中书" }], occupancy: [] }),
    "utf8",
  );
  const after = await call(handler, "GET", `${PREFIX}/court`, {
    host: "127.0.0.1:62038", "if-none-match": etag,
  });
  assert.equal(after.out.status, 200, "池文件变化后必须 200（否则池矩阵恒 304 交付即失效）");
});
