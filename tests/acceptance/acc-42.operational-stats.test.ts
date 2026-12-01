// acc-42.operational-stats.test.ts — 外审二轮 C 件（t-0184·常政御裁八件全排 2026-11-23）：
// doctor 运营指标探针 probeOperationalStats——三指标只读台账黄档登记：
// ① 慢认领率（created→首个 claimed ≥10min，与 stall_warnings unclaimedAlarmMs 同口径；
//   报计数＋median＋p90；分母＝有 claimed 的单，零 claimed 单不除零）；
// ② 过期数（terminal=expired 计数）；③ 重启数（bus.started 计数）。
// 对照：空台账／零 claimed 不除零；合法自愈路（expired→completed 重认领）不误报。
// 先例：acc-40③ writeInvariantFixture 同款合成台账姿势；probeLedgerInvariants 黄档骨架。
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupAccEnv, cleanupAccEnv, T0, type AccEnv } from "./helpers.js";
import { probeOperationalStats, type FullProbe } from "../../server/src/doctor.js";

let env: AccEnv;

beforeEach(() => {
  env = setupAccEnv([
    { id: "A", ide: "zcode", token: "tok-A" },
    { id: "B", ide: "claude-code", token: "tok-B" },
  ]);
  env.rt.join(env.principal("A"), env.ws("ws1"));
  env.rt.join(env.principal("B"), env.ws("ws1"));
});

afterEach(() => cleanupAccEnv(env));

function writeStatsFixture(home: string, ledgerText: string): void {
  const wsRoot = path.join(home, "ops-ws");
  fs.mkdirSync(path.join(wsRoot, ".agent-bus"), { recursive: true });
  fs.writeFileSync(path.join(wsRoot, ".agent-bus", "events.jsonl"), ledgerText, "utf8");
  fs.writeFileSync(
    path.join(home, "workspaces.json"),
    JSON.stringify({ workspaces: [{ key: "ops-ws", root: wsRoot.replaceAll("\\", "/") }] }),
    "utf8",
  );
}

const iso = (offsetMin: number) => new Date(T0 + offsetMin * 60000).toISOString();

test("acc-42①：三指标齐发——慢认领（计数＋median/p90）＋过期＋重启；快认领不计入", () => {
  writeStatsFixture(
    env.home,
    [
      // 慢认领单 t-911：created 0m → claimed 20m（≥10min）
      `{"event_id":"e1","seq":1,"ts":"${iso(0)}","kind":"task.created","task_id":"t-911"}`,
      `{"event_id":"e2","seq":2,"ts":"${iso(20)}","kind":"task.claimed","task_id":"t-911"}`,
      // 快认领单 t-912：created 0m → claimed 2m（<10min，不计慢）
      `{"event_id":"e3","seq":3,"ts":"${iso(0)}","kind":"task.created","task_id":"t-912"}`,
      `{"event_id":"e4","seq":4,"ts":"${iso(2)}","kind":"task.claimed","task_id":"t-912"}`,
      // 边界单 t-913：恰好 10min（严格 ≥ 才算慢——同 stall_warnings 口径）
      `{"event_id":"e5","seq":5,"ts":"${iso(0)}","kind":"task.created","task_id":"t-913"}`,
      `{"event_id":"e6","seq":6,"ts":"${iso(10)}","kind":"task.claimed","task_id":"t-913"}`,
      // 过期一单（t-914 建了没人领被 A10 收）
      `{"event_id":"e7","seq":7,"ts":"${iso(0)}","kind":"task.created","task_id":"t-914"}`,
      `{"event_id":"e8","seq":8,"ts":"${iso(60)}","kind":"task.expired","task_id":"t-914"}`,
      // 重启两条
      `{"event_id":"e9","seq":9,"ts":"${iso(1)}","kind":"bus.started"}`,
      `{"event_id":"e10","seq":10,"ts":"${iso(30)}","kind":"bus.started"}`,
    ].join("\n"),
  );
  const probe: FullProbe = probeOperationalStats(env.home);
  assert.equal(probe.level, "yellow", `三指标齐发应黄档：${JSON.stringify(probe)}`);
  assert.match(probe.detail, /慢认领 2/, "慢认领计数（t-911 20m＋t-913 边界 10m；t-912 快认领不计）");
  assert.match(probe.detail, /t-911\(20m\)/, "明细带单号与耗时");
  assert.match(probe.detail, /过期 1/);
  assert.match(probe.detail, /重启 2/);
  assert.match(probe.detail, /median \d+m·p90 \d+m/, "median/p90 在报");
});

test("acc-42②：零除防护——空台账／只有 created 零 claimed＝绿档不除零", () => {
  // 空台账（0 字节）
  writeStatsFixture(env.home, "");
  const p1: FullProbe = probeOperationalStats(env.home);
  assert.equal(p1.level, "green", `空台账应绿：${JSON.stringify(p1)}`);
  assert.match(p1.detail, /慢认领 0/);
  // 只有 created 无 claimed（零样本＝median/p90 防护面）
  writeStatsFixture(
    env.home,
    `{"event_id":"e1","seq":1,"ts":"${iso(0)}","kind":"task.created","task_id":"t-920"}`,
  );
  const p2: FullProbe = probeOperationalStats(env.home);
  assert.equal(p2.level, "green", `零 claimed 应绿不除零：${JSON.stringify(p2)}`);
  assert.match(p2.detail, /慢认领 0/, "零 claimed 单＝慢认领 0");
});

test("acc-42③：合法自愈路不误报——expired→claimed 重认领不双计慢认领", () => {
  writeStatsFixture(
    env.home,
    [
      // t-930：created 0m → expired 15m（无人领被收）→ 重新派+claimed 20m（合法自愈）
      // 首个 claimed=20m ≥10min 计慢一次；重认领路（若再有第二次 claimed）不双计
      `{"event_id":"e1","seq":1,"ts":"${iso(0)}","kind":"task.created","task_id":"t-930"}`,
      `{"event_id":"e2","seq":2,"ts":"${iso(15)}","kind":"task.expired","task_id":"t-930"}`,
      `{"event_id":"e3","seq":3,"ts":"${iso(16)}","kind":"task.created","task_id":"t-930"}`, // 重派（撞号旧伤形态取首个 created）
      `{"event_id":"e4","seq":4,"ts":"${iso(20)}","kind":"task.claimed","task_id":"t-930"}`,
      `{"event_id":"e5","seq":5,"ts":"${iso(25)}","kind":"task.expired","task_id":"t-930"}`, // 持有者断租
      `{"event_id":"e6","seq":6,"ts":"${iso(30)}","kind":"task.claimed","task_id":"t-930"}`, // 重认领——只记首个 claimed
      `{"event_id":"e7","seq":7,"ts":"${iso(35)}","kind":"task.completed","task_id":"t-930"}`,
    ].join("\n"),
  );
  const probe: FullProbe = probeOperationalStats(env.home);
  assert.match(probe.detail, /慢认领 1/, `重认领只按首个 claimed 计一次（gap=20m）：${JSON.stringify(probe)}`);
  assert.match(probe.detail, /过期 2/, "过期行计数含合法自愈路上的 expired（如实统计非判罚）");
});
