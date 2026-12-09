// acc-rotation.test.ts — 验收 12（事件流与轮转 D8）＋ 验收 13（台账完备性与 watermark A11/A12）＋ 验收 11（M2 跳过）
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setupAccEnv, cleanupAccEnv, tmpRoot, type AccEnv } from "./helpers.js";
import { EVENT_KINDS, readJsonl, readJsonlGz, EventStream, saveWorkspacesFile, type BusEvent, type LedgerRow } from "../../server/src/store.js";
import { BusError, createRuntime } from "../../server/src/bus.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const tsxCli = path.join(here, "..", "..", "server", "node_modules", "tsx", "dist", "cli.mjs");

/** 验收 12①：事件流只含 11 种 kind；行数与状态转移次数一致（高频信号全在 hooks.log） */
test("验收 12①：11-kind 白名单＋高频信号不进流", () => {
  const env = setupAccEnv([
    { id: "A", ide: "claude-code", token: "tok-A" },
    { id: "B", ide: "cursor", token: "tok-B" },
  ]);
  try {
    const A = env.principal("A");
    const B = env.principal("B");
    env.rt.join(A, env.ws("ws1"));
    env.rt.join(B, env.ws("ws1"));
    // P1 模拟：高频 hook 信号写 hooks.log（绝不进 events.jsonl）
    for (let i = 0; i < 200; i++) {
      env.rt.hooks.append({ ts: env.rt.isoNow(), agent_id: "A", event: "PostToolUse", tool: "native.edit", renewed: true, inject_bytes: 87 });
    }
    // 总线活动：delegate/claim/progress/blocked/claim/complete/cancel
    const t1 = env.rt.opDelegate(A, { to: "B", intent: "i1" }).task_id;
    env.rt.opClaim(B, { task_id: t1 });
    env.rt.opProgress(B, { task_id: t1, summary: "s1" });
    env.rt.opProgress(B, { task_id: t1, status: "blocked" });
    env.rt.opClaim(A, { task_id: t1 });
    const art = path.join(env.ws("ws1"), "out", "r.md").replace(/\\/g, "/");
    fs.mkdirSync(path.dirname(art), { recursive: true });
    fs.writeFileSync(art, "x", "utf8");
    env.rt.opComplete(A, { task_id: t1, result_ref: art, summary: "ok" });
    const t2 = env.rt.opDelegate(A, { to: "B", intent: "i2" }).task_id;
    env.rt.opCancel(A, { task_id: t2, reason: "改主意" });
    // 断言①：events.jsonl 每行 kind ∈ 11 种
    const eventsFile = path.join(env.ws("ws1"), ".agent-bus", "events.jsonl");
    const rows = readJsonl<BusEvent>(eventsFile).rows;
    assert.equal(rows.length, 10, `状态转移数＝事件行数（2 joined+2 created+2 claimed+2 progress+1 blocked+1 completed+1 cancelled+1 bus? 无）`);
    for (const r of rows) {
      assert.ok((EVENT_KINDS as readonly string[]).includes(r.kind), `事件流混入非白名单 kind：${r.kind}`);
    }
    // 断言②：高频信号全部落在 hooks.log，一行没进事件流
    const hooksLog = path.join(env.home, "hooks.log");
    const hookLines = fs.readFileSync(hooksLog, "utf8").split("\n").filter((l) => l !== "");
    assert.equal(hookLines.length, 200, "200 条 P1 模拟信号全在 hooks.log");
  } finally {
    cleanupAccEnv(env);
  }
});

/** 验收 12②③④：跨过段容量 → 当前段≤容量、活跃段≤2、更早已 gzip；归档后 delegated_updates 不变；watermark_gap */
test("验收 12②③④：分段轮转＋台账兜底＋watermark", async () => {
  const env = setupAccEnv(
    [
      { id: "A", ide: "claude-code", token: "tok-A" },
      { id: "B", ide: "cursor", token: "tok-B" },
    ],
    { streamOpts: { segmentSize: 500, activeSegments: 2 } },
  );
  try {
    const A = env.principal("A");
    const B = env.principal("B");
    env.rt.join(A, env.ws("ws1"));
    env.rt.join(B, env.ws("ws1"));
    // 1200 事件：600 对 delegate+cancel（A 的并发委派上限靠立即取消避开）
    for (let i = 0; i < 600; i++) {
      const tid = env.rt.opDelegate(A, { to: "B", intent: `批量${i}` }).task_id;
      env.rt.opCancel(A, { task_id: tid, reason: "批量回收" });
    }
    const busDir = path.join(env.ws("ws1"), ".agent-bus");
    await env.rt.quiesce(8000);
    // ② 段纪律
    const segments = JSON.parse(fs.readFileSync(path.join(busDir, "segments.json"), "utf8")) as { segments: { seg: number; file: string; archived: boolean; max_seq: number }[] };
    const current = readJsonl<BusEvent>(path.join(busDir, "events.jsonl")).rows.length;
    assert.ok(current <= 500, `当前段 ${current} ≤ 500`);
    const active = segments.segments.filter((s) => !s.archived);
    assert.ok(active.length <= 2, `活跃段 ${active.length} ≤ 2`);
    const archived = segments.segments.filter((s) => s.archived);
    assert.ok(archived.length >= 1, "更早段已 gzip 归档");
    for (const a of archived) {
      assert.ok(fs.existsSync(path.join(busDir, "archive", `${a.seg}.jsonl.gz`)), `archive/${a.seg}.jsonl.gz 存在`);
    }
    // ③ 归档整段后 delegated_updates 仍由台账推导（A11-③ 行源语义保持）；token P0 封顶
    //    （2026-11-22「都开始完成」批）：展示面取最新 ≤30 条＋truncated 总数标记——台账行数
    //    600 不变（兜底面不变；契约变更=展示面从全量改最新 30＋计数，acc-32 钉新契约）
    const st = env.rt.opStatus(A, {});
    const cancelled = st.state_digest.delegated_updates?.cancelled ?? [];
    assert.equal(cancelled.length, 30, `封顶后展示 30 条（实际 ${cancelled.length}）`);
    assert.equal(st.state_digest.delegated_updates_truncated, 600, "truncated=截断前总数 600");
    const ledgerRows = readJsonl<LedgerRow>(path.join(busDir, "ledger.jsonl")).rows;
    assert.equal(ledgerRows.length, 600, "台账行数 = 终态任务数（兜底面不变）");
    // ④ since 低于 watermark → gap；不低于 → 正常
    const wm = env.rt.watermark();
    assert.ok(wm > 0, `watermark=${wm} > 0（已有归档）`);
    const gap = env.rt.opStatus(A, { since: 0 });
    assert.equal(gap.watermark_gap, true);
    assert.equal(gap.available_from, wm);
    const normal = env.rt.opStatus(A, { since: wm });
    assert.ok(!("watermark_gap" in normal));
  } finally {
    cleanupAccEnv(env);
  }
});

/** 验收 12⑤：hooks.log 并发滚动压测（3 进程同写）零丢行 */
test("验收 12⑤：hooks.log 3 进程并发滚动零丢行", async () => {
  // 绝对路径前缀（os.tmpdir()）——裸相对前缀按 cwd 解析，套件从 server/ 跑时会把临时目录
  // 建进仓内（7bfc62b 曾把滚动残留 hooks.log.1/.2 连带提交＝开源面事故预演，12-09 实锚）
  const root = tmpRoot("bus-acc12e-");
  const home = path.join(root, "home");
  fs.mkdirSync(home, { recursive: true });
  try {
    const workers = ["w1", "w2", "w3"].map(
      (w) =>
        new Promise<string>((resolve, reject) => {
          const p = spawn(process.execPath, [tsxCli, path.join(here, "hookslog-worker.mjs"), home, w, "1500", String(100 * 1024)], { shell: false });
          let out = "";
          p.stdout.on("data", (c: Buffer) => (out += c.toString()));
          p.stderr.on("data", (c: Buffer) => (out += c.toString()));
          p.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`worker ${w} exit ${code}: ${out}`))));
        }),
    );
    await Promise.all(workers);
    // 汇总保留文件（hooks.log + .1 + .2；滚动会删最老）
    const files = ["hooks.log", "hooks.log.1", "hooks.log.2"].map((f) => path.join(home, f)).filter((f) => fs.existsSync(f));
    const byWriter = new Map<string, number[]>();
    let total = 0;
    for (const f of files) {
      for (const line of fs.readFileSync(f, "utf8").split("\n")) {
        if (line === "") continue;
        const j = JSON.parse(line) as { agent_id: string; seq: number };
        const arr = byWriter.get(j.agent_id) ?? [];
        arr.push(j.seq);
        byWriter.set(j.agent_id, arr);
        total += 1;
      }
    }
    assert.equal(byWriter.size, 3, "三个 writer 都有保留行");
    for (const [w, seqs] of byWriter) {
      seqs.sort((a, b) => a - b);
      const uniq = new Set(seqs);
      assert.equal(uniq.size, seqs.length, `writer ${w} 无重复行（重复＝滚动竞态损坏）`);
      // 保留窗口内连续无洞（洞＝滚动窗口丢行）
      for (let i = 1; i < seqs.length; i++) {
        assert.equal(seqs[i], seqs[i - 1]! + 1, `writer ${w} 保留窗口 seq 连续（${seqs[i - 1]}→${seqs[i]} 出现丢行）`);
      }
      assert.equal(seqs[seqs.length - 1], 1500, `writer ${w} 最后一行在（滚动窗口尾部无丢失）`);
      void w;
    }
    assert.ok(total > 0);
    console.log(`[验收 12⑤] 3 进程 × 1500 行、100KB×3 滚动：保留 ${total} 行（${files.length} 个文件），零丢行零重复`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/** 验收 13①：归档后 completed 仍带 result_ref、failed 仍带 reason */
test("验收 13①：归档后 result_ref/reason 可得（A11）", async () => {
  const env = setupAccEnv(
    [
      { id: "A", ide: "claude-code", token: "tok-A" },
      { id: "B", ide: "cursor", token: "tok-B" },
    ],
    { streamOpts: { segmentSize: 4, activeSegments: 2 } },
  );
  try {
    const A = env.principal("A");
    const B = env.principal("B");
    env.rt.join(A, env.ws("ws1"));
    env.rt.join(B, env.ws("ws1"));
    const artC = path.join(env.ws("ws1"), "out", "c.md").replace(/\\/g, "/");
    const artF = path.join(env.ws("ws1"), "out", "f.md").replace(/\\/g, "/");
    fs.mkdirSync(path.dirname(artC), { recursive: true });
    fs.writeFileSync(artC, "C", "utf8");
    fs.writeFileSync(artF, "F", "utf8");
    const t1 = env.rt.opDelegate(A, { to: "B", intent: "会完成" }).task_id;
    env.rt.opClaim(B, { task_id: t1 });
    env.rt.opComplete(B, { task_id: t1, result_ref: artC, summary: "完成摘要" });
    const t2 = env.rt.opDelegate(A, { to: "B", intent: "会失败" }).task_id;
    env.rt.opClaim(B, { task_id: t2 });
    env.rt.opFail(B, { task_id: t2, reason: "上游 429" });
    // 垫事件把两个终态推入归档段
    for (let i = 0; i < 12; i++) {
      const tid = env.rt.opDelegate(A, { to: "B", intent: `垫${i}` }).task_id;
      env.rt.opCancel(A, { task_id: tid, reason: "垫" });
    }
    await env.rt.quiesce(8000);
    const st = env.rt.opStatus(A, { since: 0 });
    const done = st.state_digest.delegated_updates?.done?.find((d) => d.task_id === t1);
    assert.ok(done && done.result_ref && done.result_ref.endsWith("c.md"), "归档后 completed 的 result_ref 非空");
    const failed = st.state_digest.delegated_updates?.failed?.find((d) => d.task_id === t2);
    assert.ok(failed && (failed as { reason?: string }).reason === "上游 429", "归档后 failed 的 reason 非空");
    assert.equal(st.watermark_gap, true);
  } finally {
    cleanupAccEnv(env);
  }
});

/** 验收 13②：台账恒等（崩溃点注入 → 重启自愈/告警）——F-A11-1 的验收位 */
test("验收 13②：台账行数与终态事件数恒等（崩溃自愈）", async () => {
  const env = setupAccEnv([
    { id: "A", ide: "claude-code", token: "tok-A" },
    { id: "B", ide: "cursor", token: "tok-B" },
  ]);
  try {
    const A = env.principal("A");
    const B = env.principal("B");
    env.rt.join(A, env.ws("ws1"));
    env.rt.join(B, env.ws("ws1"));
    const art = path.join(env.ws("ws1"), "out", "r.md").replace(/\\/g, "/");
    fs.mkdirSync(path.dirname(art), { recursive: true });
    fs.writeFileSync(art, "x", "utf8");
    const t1 = env.rt.opDelegate(A, { to: "B", intent: "崩溃窗口" }).task_id;
    env.rt.opClaim(B, { task_id: t1 });
    env.rt.startCrashAtLedger(); // kill 将落在事件 append 与台账 append 之间
    assert.throws(() => env.rt.opComplete(B, { task_id: t1, result_ref: art, summary: "崩溃前" }), /__CRASH_INJECTED__/);
    env.restart();
    assert.ok(env.rt.reconcileWarnings.length >= 1, "重启对账产生告警（不静默）");
    const busDir = path.join(env.ws("ws1"), ".agent-bus");
    const ledgerRows = readJsonl<LedgerRow>(path.join(busDir, "ledger.jsonl")).rows;
    const terminal = readJsonl<BusEvent>(path.join(busDir, "events.jsonl")).rows.filter((e) => e.kind.startsWith("task.completed") || e.kind.startsWith("task.failed") || e.kind.startsWith("task.cancelled") || e.kind.startsWith("task.expired"));
    assert.equal(ledgerRows.length, terminal.length, `自愈后恒等：台账 ${ledgerRows.length} == 终态事件 ${terminal.length}`);
  } finally {
    cleanupAccEnv(env);
  }
});

/** 验收 13③④：新工作区不抬高 watermark；§3.8.3 三边界逐行复现 */
test("验收 13③④：A12 watermark 三边界", async () => {
  const env = setupAccEnv([
    { id: "A", ide: "claude-code", token: "tok-A" },
    { id: "B", ide: "cursor", token: "tok-B" },
  ]);
  let env2: AccEnv | null = null;
  try {
    const A = env.principal("A");
    const B = env.principal("B");
    // 边界 1：全部工作区均未归档 → watermark=0，永不触发 gap
    env.rt.join(A, env.ws("ws1"));
    env.rt.join(B, env.ws("ws1"));
    env.rt.opDelegate(A, { to: "B", intent: "x1" });
    assert.equal(env.rt.watermark(), 0, "边界1：未归档 → watermark=0");
    const st1 = env.rt.opStatus(A, {});
    assert.ok(!("watermark_gap" in st1), "边界1：无 gap 标记");

    // 边界 2：新注册工作区首事件 seq 很高且从未归档 → 不抬高、不误报
    const wmBefore = env.rt.watermark();
    env.rt.seq.advanceTo(env.rt.seq.current + 10_000); // 模拟「另一工作区已把全局 seq 推高」（恢复路径的合法用途）
    env.rt.seq.persist();
    env.rt.join(B, env.ws("ws2")); // ws2 首事件 seq≈10003
    assert.equal(env.rt.watermark(), wmBefore, "边界2：新工作区（未归档）不抬高 watermark");
    const st2 = env.rt.opStatus(A, {});
    assert.ok(!("watermark_gap" in st2), "边界2：他人增量不误报 gap");

    // 边界 3：A 区已归档至 max_seq=X、B 区从未归档 → watermark=X+1；cursor<X+1 → gap；cursor≥ → 正常
    env2 = setupAccEnv(
      [
        { id: "A2", ide: "claude-code", token: "tok-A2" },
        { id: "B2", ide: "codex", token: "tok-B2" },
      ],
      { streamOpts: { segmentSize: 3, activeSegments: 2 } },
    );
    const A2 = env2.principal("A2");
    const B2 = env2.principal("B2");
    env2.rt.join(A2, env2.ws("wsA"));
    env2.rt.join(B2, env2.ws("wsB"));
    for (let i = 0; i < 10; i++) {
      const tid = env2.rt.opDelegate(A2, { to: "B2", intent: `y${i}` }).task_id;
      env2.rt.opCancel(A2, { task_id: tid, reason: "r" });
    }
    // 引入从未归档的第三个区（抬高 seq 但不构成缺口）
    env2.rt.seq.advanceTo(env2.rt.seq.current + 5000);
    env2.rt.join(A2, env2.ws("wsC"));
    await env2.rt.quiesce(8000);
    const wm = env2.rt.watermark();
    const segIdx = JSON.parse(fs.readFileSync(path.join(env2.ws("wsA"), ".agent-bus", "segments.json"), "utf8")) as { segments: { archived: boolean; max_seq: number }[] };
    const archivedMax = Math.max(0, ...segIdx.segments.filter((s) => s.archived).map((s) => s.max_seq));
    assert.equal(wm, archivedMax + 1, "边界3：watermark = 最后已归档段 max_seq + 1");
    const gapSt = env2.rt.opStatus(A2, { since: 0 });
    assert.equal(gapSt.watermark_gap, true, "边界3：cursor 低于 watermark → gap");
    const normalSt = env2.rt.opStatus(A2, { since: wm });
    assert.ok(!("watermark_gap" in normalSt), "边界3：cursor ≥ watermark → 正常增量");
  } finally {
    cleanupAccEnv(env);
    if (env2) cleanupAccEnv(env2);
  }
});

test("HX-04A：rename 后索引未提交，重启补录封段并重建任务态", () => {
  const root = tmpRoot("bus-acc-hx04a-");
  const home = path.join(root, "home");
  const ws = path.join(root, "ws");
  const busDir = path.join(ws, ".agent-bus");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(busDir, { recursive: true });
  const stream = new EventStream(ws, { segmentSize: 2 });
  const base = { workspace_root: ws.replaceAll("\\", "/"), schema_version: 1 };
  stream.append({ ...base, event_id: "e1", seq: 1, ts: new Date().toISOString(), agent_id: "A", kind: "task.created", task_id: "t-0001", payload: { to: "B", intent: "crash-window" } });
  const mutable = stream as unknown as { saveIndex(): void };
  mutable.saveIndex = () => { throw new Error("__CRASH_AFTER_RENAME__"); };
  assert.throws(() => stream.append({ ...base, event_id: "e2", seq: 2, ts: new Date().toISOString(), agent_id: "B", kind: "task.claimed", task_id: "t-0001", payload: { epoch: 1 } }), /__CRASH_AFTER_RENAME__/);
  stream.close();
  assert.equal(fs.existsSync(path.join(busDir, "events-1.jsonl")), true, "封段已落盘");
  assert.equal(fs.readFileSync(path.join(busDir, "events.jsonl"), "utf8"), "", "新段头已建但索引未提交");

  saveWorkspacesFile(home, { schema_version: 1, workspaces: [{ key: ws.replaceAll("\\", "/").toLowerCase(), root: ws }] });
  const rt = createRuntime({ home });
  try {
    rt.load();
    const ctx = rt.ws.get(ws.replaceAll("\\", "/").toLowerCase());
    assert.ok(ctx?.tasks.has("t-0001"), "未索引封段必须被恢复重放");
    assert.equal(ctx?.tasks.get("t-0001")?.status, "claimed", "封段内状态推进必须恢复");
    assert.equal(fs.existsSync(path.join(busDir, "segments.json.pre-recovery")), true, "首次恢复前保留索引备份");
  } finally {
    rt.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("HX-04B：轮转目标已存在时保留旧封段，不得覆盖", () => {
  const ws = tmpRoot("bus-acc-hx04b-");
  const busDir = path.join(ws, ".agent-bus");
  const stream = new EventStream(ws, { segmentSize: 1 });
  const sentinel = "old-sealed-segment\n";
  fs.writeFileSync(path.join(busDir, "events-1.jsonl"), sentinel, "utf8");
  try {
    assert.doesNotThrow(() => stream.append({ event_id: "e1", seq: 1, ts: new Date().toISOString(), agent_id: "A", workspace_root: ws.replaceAll("\\", "/"), kind: "agent.joined", schema_version: 1 }));
    const dups = fs.readdirSync(busDir).filter((n) => n.startsWith("events-1.jsonl.dup-"));
    assert.equal(dups.length, 1, "同名旧封段应被改名为 dup 保留");
    assert.equal(fs.readFileSync(path.join(busDir, dups[0]!), "utf8"), sentinel, "旧封段内容不得丢失");
    assert.notEqual(fs.readFileSync(path.join(busDir, "events-1.jsonl"), "utf8"), sentinel, "新封段应写入目标名");
  } finally {
    stream.close();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

/** 验收 11 已由 acc-11.shim.test.ts 实装验收（M2 交付，2026-11-13）：①-a 可读错误 / ①-b 自愈 / ② 双 IDE 单例 / ③ 即时转发 */
