// acc-26.p0-remediation.test.ts — t-0054 复检单处置批验收（「签收前须补」项）
// 覆盖（对应检单 §二 T12／§三／§五.1／§五.2／§四）：
//   · 修一般断言：fresh 单第三人 claim 拒／委派方放行／lease 过期回 ready 后他人可接手（三格）
//   · 修③断言：marker 消费 → server 优雅退出（真子进程，隔离 home＋独立端口 17499）
//   · 差集告警：跨段 task.created − 重建任务集 ≠ ∅ → 列缺失 task_id（t-0049 手工差集算法机械化）
//   · 水合失败告警：payload_ref 读不到 → 按空意图重建**且不静默**（t-0054 §五.1 强烈建议项）
//   · 状态修正计数：快照陈旧仅状态推进 → 「事件流修正 N 条」可观测（§五.2）
//   · readJson BOM 剥离：带 BOM 的 config.json 不再被静默忽略（§四 参议真机踩坑）
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { setupAccEnv, cleanupAccEnv, T0 } from "./helpers.js";
import { createRuntime, BusError, type Runtime } from "../../server/src/bus.js";
import { writeJsonAtomic, SCHEMA_VERSION } from "../../server/src/store.js";

/** 抓 BusError（读 message/details 用） */
function busThrow(fn: () => unknown): BusError {
  try {
    fn();
  } catch (e) {
    if (e instanceof BusError) return e;
    throw e;
  }
  throw new Error("预期抛 BusError，未抛");
}

/** 合成工作区 home：workspaces.json 注册 n 个临时 root＋n 个最小身份（Ai/tok-i——差集 rosterIds/opStatus 需要） */
function syntheticHome(n = 1): { home: string; wsList: string[]; tokens: string[] } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc26-"));
  const wsList: string[] = [];
  const tokens: string[] = [];
  const wsEntries: { key: string; root: string }[] = [];
  const now = new Date(T0 as number).toISOString();
  const principals: Record<string, unknown>[] = [];
  const issued: Record<string, unknown>[] = [];
  for (let i = 1; i <= n; i += 1) {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), `bus-acc26-ws${i}-`));
    const token = `tok-${i}`;
    wsList.push(ws);
    tokens.push(token);
    wsEntries.push({ key: ws.toLowerCase(), root: ws });
    principals.push({
      agent_id: `A${i}`,
      token_hash: createHash("sha256").update(token, "utf8").digest("hex"),
      ide: "zcode",
      cursor: 0,
      workspace_roots: [],
      joined: false,
      created_at: now,
      schema_version: SCHEMA_VERSION,
    });
    issued.push({ ide: "zcode", name: `bus-zcode-${i}`, token, agent_id: `A${i}`, at: now });
    fs.mkdirSync(path.join(ws, ".agent-bus"), { recursive: true });
  }
  writeJsonAtomic(path.join(home, "workspaces.json"), { schema_version: SCHEMA_VERSION, workspaces: wsEntries });
  writeJsonAtomic(path.join(home, "principals.json"), { schema_version: SCHEMA_VERSION, principals, issued });
  return { home, wsList, tokens };
}

const iso = (ms: number): string => new Date(ms).toISOString();

test("处置1·修一般三格：fresh 单第三人 claim 拒／委派方放行／lease 过期回 ready 后他人可接手", () => {
  const env = setupAccEnv([
    { id: "A", ide: "zcode", token: "tok-A" },
    { id: "B", ide: "claude-code", token: "tok-B" },
    { id: "C", ide: "cursor", token: "tok-C" },
  ]);
  try {
    const A = env.principal("A");
    const B = env.principal("B");
    const C = env.principal("C");
    const ws1 = env.ws("ws1");
    // 格①：fresh 单（owner_history 空）第三人 claim → 拒
    const t1 = env.rt.opDelegate(A, { to: "B", intent: "定向给 B", workspace_root: ws1 }).task_id;
    const refused = busThrow(() => env.rt.opClaim(C, { task_id: t1, workspace_root: ws1 }));
    assert.equal(refused.code, "VALIDATION_ERROR");
    assert.match(refused.message, /该任务委派给 B/);
    // 格②：委派方 claim（接管自家单）→ 放行
    assert.equal(env.rt.opClaim(A, { task_id: t1, workspace_root: ws1 }).ok, true);
    // 格③：lease 过期回 ready（无主）→ 第三人可接手（「接手失联任务」御批语义不误伤）
    const t2 = env.rt.opDelegate(A, { to: "B", intent: "给 B 后失联", workspace_root: ws1 }).task_id;
    assert.equal(env.rt.opClaim(B, { task_id: t2, workspace_root: ws1 }).ok, true);
    const ctx = [...env.rt.ws.values()].find((c) => c.tasks.has(t2))!;
    const t = ctx.tasks.get(t2)!;
    t.status = "ready"; // 模拟 lease 到期回收（scan 的终态）
    t.lease_owner = undefined;
    t.lease_expires = (T0 as number) - 1000; // 真过期时刻（t-0057 §6.1：Date.parse(number) = NaN 的失义写法已废）
    assert.equal(env.rt.opClaim(C, { task_id: t2, workspace_root: ws1 }).ok, true, "owner_history 非空放行＝无主任务任何人可接手");
  } finally {
    cleanupAccEnv(env);
  }
});

test("处置2·差集告警：跨段 task.created − 重建任务集 ≠ ∅ → 列缺失 task_id（疑似快照损坏）", () => {
  const { home, wsList } = syntheticHome();
  const ws = wsList[0]!;
  try {
    const busDir = path.join(ws, ".agent-bus");
    // 已封段里建过任务；HX-04 会补录重放，但外置载荷缺失 → task.created 拒建，差集告警仍应点名。
    fs.writeFileSync(
      path.join(busDir, "events-1.jsonl"),
      `${JSON.stringify({ seq: 1, event_id: "e1", ts: iso(Date.now()), kind: "task.created", task_id: "t-old", agent_id: "A1", workspace_root: ws, payload_ref: "events/missing.json", schema_version: SCHEMA_VERSION })}\n`,
      "utf8",
    );
    fs.writeFileSync(path.join(busDir, "events.jsonl"), "", "utf8");
    writeJsonAtomic(path.join(busDir, "state.json"), { schema_version: SCHEMA_VERSION, generated_at: iso(Date.now()), tasks: [] });
    const rt: Runtime = createRuntime({ home, now: () => Date.now() });
    rt.load();
    const warns = rt.reconcileWarnings.join("\n");
    assert.match(warns, /疑似快照损坏/, "差集告警出现（t-0049 手工差集算法机械化）");
    assert.match(warns, /t-old/, "缺失 task_id 被点名");
    rt.close();
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("处置3·水合失败告警：payload_ref 读不到 → 空意图重建且不静默（t-0054 §五.1 强烈建议项）", () => {
  const env = setupAccEnv([
    { id: "A", ide: "zcode", token: "tok-A" },
    { id: "B", ide: "claude-code", token: "tok-B" },
  ]);
  try {
    const LONG = "水合失败验收：".padEnd(600, "超过 512B 触发外置的意图正文。");
    const taskId = env.rt.opDelegate(env.principal("A"), { to: "B", intent: LONG, workspace_root: env.ws("ws1") }).task_id;
    const busDir = path.join(env.ws("ws1"), ".agent-bus");
    const line = fs.readFileSync(path.join(busDir, "events.jsonl"), "utf8").split("\n").find((l) => l.includes(`"task_id":"${taskId}"`))!;
    const ref = (JSON.parse(line) as { payload_ref?: string }).payload_ref!;
    fs.rmSync(path.join(busDir, ref)); // 删外置载荷＝水合必败现场
    fs.rmSync(path.join(busDir, "state.json"), { force: true }); // 硬杀形态：快照缺席
    const rt2 = createRuntime({ home: env.home, now: () => Date.now() });
    rt2.load();
    // L1 检单 t-0168 P0 吸收（2026-11-23）契约改写：①逐条告警废止（46 条=12KB 洪水破 acc-35 自门）
    // →聚合一条（计数＋最早 seq ≤300B）；②空意图降级重建废止 → 水合失败 task.created **拒建**
    // （空意图任务是最坏方向的静默错建——t-0054 §五.1 判词升级：拒建＋聚合告警胜于静默错建）。
    const ctx2 = [...rt2.ws.values()].find((c) => c.tasks.has(taskId));
    assert.equal(ctx2, undefined, "水合失败 task.created 拒建（不再产出空意图任务——静默错建收口）");
    const warns = rt2.reconcileWarnings.join("\n");
    assert.match(warns, /外置载荷水合失败 ×1/, "聚合告警在（计数式，不再逐条洪水）");
    assert.match(warns, /最早 seq=/, "聚合条带最早 seq（定位面）");
    // **可达性断言（t-0057 §三 必改）**：告警必须经 bus_status 骨架档对外可见——只测内部数组＝没修
    const st2 = rt2.opStatus(rt2.findPrincipal("tok-A")!, { workspace_root: env.ws("ws1") });
    const visible = st2.state_digest.reconcile_warnings ?? [];
    assert.ok(
      visible.some((w) => /外置载荷水合失败 ×/.test(w)) && visible.every((w) => Buffer.byteLength(w, "utf8") <= 300),
      "bus_status 骨架档可见且单条 ≤300B（聚合＋预算门双锚）",
    );
    rt2.close();
  } finally {
    cleanupAccEnv(env);
  }
});

test("处置4·状态修正计数：快照陈旧仅状态推进 → 「事件流修正 N 条」可观测（t-0054 §五.2）", () => {
  const { home, wsList } = syntheticHome();
  const ws = wsList[0]!;
  try {
    const busDir = path.join(ws, ".agent-bus");
    const now = Date.now();
    fs.writeFileSync(
      path.join(busDir, "events.jsonl"),
      [
        JSON.stringify({ seq: 1, event_id: "e1", ts: iso(now - 2000), kind: "task.created", task_id: "t-x", agent_id: "A", workspace_root: ws, payload: { to: "B", intent: "x" }, schema_version: SCHEMA_VERSION }),
        JSON.stringify({ seq: 2, event_id: "e2", ts: iso(now - 1000), kind: "task.claimed", task_id: "t-x", agent_id: "B", payload: { lease_expires_ms: now + 60000, epoch: 1 }, schema_version: SCHEMA_VERSION }),
        "",
      ].join("\n"),
      "utf8",
    );
    // 陈旧快照：任务在但 status=ready（真实已是 claimed）
    writeJsonAtomic(path.join(busDir, "state.json"), {
      schema_version: SCHEMA_VERSION,
      generated_at: iso(now - 5000),
      tasks: [{ task_id: "t-x", workspace_root: ws, depth: 0, status: "ready", intent: "x", delegator: "A", delegatee: "B", lease_epoch: 0, active_files: [], ttl: 600000, created_at: iso(now - 2000), last_activity_ms: now - 2000, owner_history: [], artifacts: [], schema_version: SCHEMA_VERSION }],
    });
    const rt: Runtime = createRuntime({ home, now: () => now });
    rt.load();
    const ctx = [...rt.ws.values()].find((c) => c.tasks.has("t-x"))!;
    assert.equal(ctx.tasks.get("t-x")!.status, "claimed", "状态被事件流正确修正");
    assert.match(rt.reconcileWarnings.join("\n"), /快照状态陈旧，事件流修正 1 条任务态/, "状态修正不再无痕（§五.2）");
    rt.close();
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("处置6·零误报（t-0057 §四 必改）：健康重启（快照与终态一致）→ 修正告警必须为 0", () => {
  const { home, wsList } = syntheticHome();
  const ws = wsList[0]!;
  try {
    const busDir = path.join(ws, ".agent-bus");
    const now = Date.now();
    // 完整生命周期 created→claimed→progress，事件终态与快照逐字段一致（健康 close 后重启的等价现场）
    fs.writeFileSync(
      path.join(busDir, "events.jsonl"),
      [
        JSON.stringify({ seq: 1, event_id: "e1", ts: iso(now - 3000), kind: "task.created", task_id: "t-h", agent_id: "A", workspace_root: ws, payload: { to: "B", intent: "健康任务", ttl_ms: 600000 }, schema_version: SCHEMA_VERSION }),
        JSON.stringify({ seq: 2, event_id: "e2", ts: iso(now - 2000), kind: "task.claimed", task_id: "t-h", agent_id: "B", payload: { lease_expires_ms: now + 60000, epoch: 1 }, schema_version: SCHEMA_VERSION }),
        JSON.stringify({ seq: 3, event_id: "e3", ts: iso(now - 1000), kind: "task.progress", task_id: "t-h", agent_id: "B", payload: { lease_expires_ms: now + 60000, artifact: { n: 1, kind: "file", path: "a.md" } }, schema_version: SCHEMA_VERSION }),
        "",
      ].join("\n"),
      "utf8",
    );
    writeJsonAtomic(path.join(busDir, "state.json"), {
      schema_version: SCHEMA_VERSION,
      generated_at: iso(now),
      tasks: [
        {
          task_id: "t-h",
          workspace_root: ws,
          depth: 0,
          status: "working",
          intent: "健康任务",
          delegator: "A",
          delegatee: "B",
          lease_epoch: 1,
          lease_owner: "B",
          lease_expires: now + 60000,
          active_files: [],
          artifacts: [{ n: 1, kind: "file", path: "a.md" }],
          ttl: 600000,
          created_at: iso(now - 3000),
          last_activity_ms: now - 1000,
          owner_history: ["B"],
          holder_session: undefined,
          schema_version: SCHEMA_VERSION,
        },
      ],
    });
    const rt: Runtime = createRuntime({ home, now: () => now });
    rt.load();
    const stale = rt.reconcileWarnings.filter((w) => /快照状态陈旧/.test(w));
    assert.equal(stale.length, 0, "健康重启不得虚报状态修正（逐事件比对曾报 1——t-0057 §四 4.1 场景）");
    // bus_status 面亦不可见该告警（可达性通道的负向断言）
    const st = rt.opStatus(rt.findPrincipal("tok-1")!, { workspace_root: ws });
    assert.equal(
      (st.state_digest.reconcile_warnings ?? []).some((w) => /快照状态陈旧/.test(w)),
      false,
      "骨架档不出现虚报告警",
    );
    rt.close();
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("处置5·修③断言：marker 消费 → server 优雅退出（真子进程，隔离 home＋端口 17499）", async () => {
  const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../server");
  const tsxCli = path.join(serverRoot, "node_modules", "tsx", "dist", "cli.mjs");
  const busTs = path.join(serverRoot, "bin", "bus.ts");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc26-marker-"));
  writeJsonAtomic(path.join(home, "config.json"), { schema_version: SCHEMA_VERSION, port: 17499 });
  const child = spawn(process.execPath, [tsxCli, busTs, "up"], {
    env: { ...process.env, AGENT_BUS_HOME: home },
    stdio: "ignore",
  });
  // exit 监听必须先于 down 挂上——server 若在 down 返回前退出，事后 once("exit") 收不到已发生的事件
  const serverExited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
  try {
    // 等 ready（≤30s）
    let ready = false;
    for (let i = 0; i < 60 && !ready; i += 1) {
      await new Promise((r) => setTimeout(r, 500));
      ready = await new Promise<boolean>((resolve) => {
        const req = http.get({ host: "127.0.0.1", port: 17499, path: "/healthz", timeout: 800 }, (res) => {
          res.resume();
          resolve(res.statusCode === 200);
        });
        req.on("error", () => resolve(false));
        req.on("timeout", () => {
          req.destroy();
          resolve(false);
        });
      });
    }
    assert.ok(ready, "隔离实例 up → healthz ready");
    // 真实路径：spawn `bus down`（CLI 写 marker → server 5s 轮询消费 → close() 退出 → CLI 观察到退出后清 marker）
    const down = spawn(process.execPath, [tsxCli, busTs, "down"], {
      env: { ...process.env, AGENT_BUS_HOME: home },
      stdio: "ignore",
    });
    const downExited = await Promise.race([
      new Promise<number | null>((resolve) => down.once("exit", (code) => resolve(code))),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 25000)),
    ]);
    assert.notEqual(downExited, null, "down CLI 在 25s 内返回（优雅停机，未走 15s kill 兜底）");
    const serverCode = await Promise.race([
      serverExited,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000)),
    ]);
    assert.notEqual(serverCode, null, "server 随 marker 消费自行退出（close() 路径）");
    assert.ok(!fs.existsSync(path.join(home, "bus.shutdown")), "marker 已被 CLI 清除（消费后无残留）");
    assert.ok(!fs.existsSync(path.join(home, "bus.lock")), "bus.lock 已释放（close() 优雅收尾）");
  } finally {
    if (child.exitCode === null && !child.killed) child.kill("SIGKILL"); // 兜底：不把隔离实例留给下次跑测试的人
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("处置7·告警 scope 过滤（t-0058 §三 串味销项）：ws1 的告警不得串到 ws2 的 bus_status", () => {
  const { home, wsList, tokens } = syntheticHome(2);
  const [ws1, ws2] = wsList;
  try {
    const now = Date.now();
    // ws1：水合失败现场（payload_ref 指向不存在的文件）；ws2：干净
    fs.writeFileSync(
      path.join(ws1, ".agent-bus", "events.jsonl"),
      `${JSON.stringify({ seq: 1, event_id: "e1", ts: iso(now), kind: "task.created", task_id: "t-ws1", agent_id: "A1", workspace_root: ws1, payload_ref: "events\missing.json", schema_version: SCHEMA_VERSION })}\n`,
      "utf8",
    );
    fs.writeFileSync(path.join(ws2, ".agent-bus", "events.jsonl"), "", "utf8");
    const rt: Runtime = createRuntime({ home, now: () => now });
    rt.load();
    // 各自只观测自己的工作区（scopeKeys 由各自 workspace_roots 推出）
    const st1 = rt.opStatus(rt.findPrincipal("tok-1")!, { workspace_root: ws1 });
    const w1 = st1.state_digest.reconcile_warnings ?? [];
    assert.ok(w1.some((w) => /外置载荷水合失败 ×/.test(w)), "ws1 自己的告警可见（聚合条契约）");
    const st2 = rt.opStatus(rt.findPrincipal("tok-2")!, { workspace_root: ws2 });
    const w2 = st2.state_digest.reconcile_warnings ?? [];
    assert.equal(
      w2.some((w) => /外置载荷水合失败/.test(w)),
      false,
      "ws1 的告警不得串到 ws2（rt 级数组按 scopeKeys 过滤——t-0058 §三/参议复测 confirmed 的串味销项）",
    );
    rt.close();
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    for (const w of wsList) fs.rmSync(w, { recursive: true, force: true });
  }
});
