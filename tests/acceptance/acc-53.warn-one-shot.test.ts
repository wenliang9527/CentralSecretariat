// acc-53.warn-one-shot.test.ts — 启动期诊断告警一次性化（t-0370；常政 2026-11-30 批「排批③ A-1」，
// 左相 t-0367 堂议卷 A-1 发现的落地）。问题实证：bus_status payload 1792B 中 reconcile_warnings
// 占 1000B（56%，5 条），且**跨调用逐字不变**（外置载荷水合失败 ×113、快照状态陈旧修正 346 条＝
// load() 重建诊断，报表性质），却跟着每一次工具回执走（SK 也带 3 条/798B）。
//
// 修法：`reconcileWarnings[0, startupWarnCount)` ＝ load() 收尾定标前的启动期诊断行，交付面按
// principal 指纹（sha256 前 16 位）去重——**每 principal 每行只报全文一次**，其后折叠成一行计数；
// 运行期行（下标 >= 分界）照旧每回报。**可达性不破**：告警仍经 bus_status 出得来，只是不每轮回放。
//
// 六锚（③④⑤⑥ 是最容易做错的四角）：
//  ①分界定标：startupWarnCount 与实际启动期条目数一致（定标点摆错＝整条修法失效）；
//  ②首报全文＋次报折叠（正反向双断言——只测折叠＝可能从来没报过）；
//  ③**重启＝新会话期 → 重新报全文**（题面明写的语义边界；靠内存态天然成立，本锚防后人改成落盘）；
//  ④**运行期告警不受折叠影响**（防「一刀切折叠」把真新事也压掉——最危险的变异形态）；
//  ⑤per-principal 独立（A 的首报不吃掉 B 的首报）；
//  ⑥体量收益可量（同席次报的告警字节显著小于首报——修法的存在理由）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { SCHEMA_VERSION } from "../../server/src/store.js";
import { createRuntime, type Runtime, type Principal } from "../../server/src/bus.js";

const T0 = 1_760_000_000_000;

interface Env { root: string; home: string; ws: string; rt: Runtime; }

function writeHome(root: string): { home: string; ws: string } {
  const home = path.join(root, "home");
  const ws = path.join(root, "ws");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(path.join(ws, ".agent-bus"), { recursive: true });
  const issued = [
    { ide: "zcode", name: "zcode", token: "tok-A", agent_id: "A" },
    { ide: "dsh", name: "dsh", token: "tok-B", agent_id: "B" },
  ];
  fs.writeFileSync(path.join(home, "principals.json"), JSON.stringify({
    schema_version: SCHEMA_VERSION,
    principals: issued.map((p) => ({
      agent_id: p.agent_id,
      token_hash: createHash("sha256").update(p.token, "utf8").digest("hex"),
      ide: p.ide,
      cursor: 0,
      workspace_roots: [],
      joined: false,
      created_at: new Date(T0).toISOString(),
      schema_version: SCHEMA_VERSION,
    })),
    issued: issued.map((p) => ({ ...p, at: new Date(T0).toISOString() })),
  }));
  fs.writeFileSync(path.join(home, "workspaces.json"), JSON.stringify({
    schema_version: SCHEMA_VERSION,
    workspaces: [{ key: ws.replaceAll("\\", "/").toLowerCase(), root: ws }],
  }));
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ schema_version: SCHEMA_VERSION, port: 17341, as_tag_infer: false }));
  // 启动期诊断现场：payload_ref 指向缺失文件 → load() 必产「外置载荷水合失败 ×1」（acc-26 处置7 同款）
  fs.writeFileSync(path.join(ws, ".agent-bus", "events.jsonl"), JSON.stringify({
    seq: 1, event_id: "e1", ts: new Date(T0).toISOString(), kind: "task.created",
    task_id: "t-1", agent_id: "A", workspace_root: ws,
    payload_ref: "events/missing.json",
    schema_version: SCHEMA_VERSION,
  }) + "\n");
  return { home, ws };
}

/** 造一个已 load() 的隔离 runtime（每次新 home）。 */
function makeEnv(): Env {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bus-warn53-"));
  const { home, ws } = writeHome(root);
  const rt = createRuntime({ home, now: () => T0 });
  rt.load();
  return { root, home, ws, rt };
}

function closeEnv(env: Env): void {
  env.rt.close();
  fs.rmSync(env.root, { recursive: true, force: true });
}

function pOf(rt: Runtime, token: string): Principal {
  const p = rt.findPrincipal(token);
  if (p === undefined) throw new Error("principal 缺失：" + token);
  return p;
}

/** 走真读链路：opStatus → state_digest.reconcile_warnings（与用户所见同源）。 */
function warnsOf(env: Env, token: string): string[] {
  return env.rt.opStatus(pOf(env.rt, token), { workspace_root: env.ws }).state_digest.reconcile_warnings ?? [];
}

const HYDRATION = /外置载荷水合失败/;
const FOLDED = /已在本进程首报过/;

test("acc-53①：分界定标——startupWarnCount ＝ 启动期诊断条目数（定标点摆错即红）", () => {
  const env = makeEnv();
  try {
    const n = env.rt.startupWarnCount;
    assert.ok(n > 0, `启动期诊断行应被定标（实得 ${n}——0 表示 load() 收尾的定标未执行，整条修法失效）`);
    assert.equal(n, env.rt.reconcileWarnings.length, "load() 后无运行期告警 → 分界应等于数组全长");
    assert.match(env.rt.reconcileWarnings.slice(0, n).join("\n"), HYDRATION, "水合失败诊断落在启动期段内");
  } finally {
    closeEnv(env);
  }
});

test("acc-53②：首报全文 → 次报折叠为一行计数（正反向双断言）", () => {
  const env = makeEnv();
  try {
    const first = warnsOf(env, "tok-A");
    assert.ok(first.some((x) => HYDRATION.test(x)), "首报：启动期诊断全文可见（这里就折叠＝告警从未送达）");
    assert.equal(first.some((x) => FOLDED.test(x)), false, "首报：无折叠行（尚无已报过的）");
    const second = warnsOf(env, "tok-A");
    assert.equal(second.some((x) => HYDRATION.test(x)), false, "次报：全文不再重放");
    const folded = second.filter((x) => FOLDED.test(x));
    assert.equal(folded.length, 1, `次报：恰一行折叠计数（实得 ${folded.length}）`);
    assert.match(
      folded[0]!,
      new RegExp(`另有 ${env.rt.startupWarnCount} 条`),
      `折叠行报出的条数应等于启动期诊断条目数（本例 ${env.rt.startupWarnCount} 条）`,
    );
    assert.match(folded[0]!, /重启后重报全文/, "折叠行点明重报路径（防读者以为告警永久消失）");
    const third = warnsOf(env, "tok-A");
    assert.equal(third.filter((x) => FOLDED.test(x)).length, 1, "第三次调用折叠行恒一行（不随调用次数累积）");
  } finally {
    closeEnv(env);
  }
});

test("acc-53③：重启＝新会话期 → 启动期诊断重新报全文（题面明写的语义边界）", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bus-warn53r-"));
  try {
    const { home, ws } = writeHome(root);
    const rt1 = createRuntime({ home, now: () => T0 });
    rt1.load();
    const env1: Env = { root, home, ws, rt: rt1 };
    warnsOf(env1, "tok-A");
    assert.equal(warnsOf(env1, "tok-A").some((x) => HYDRATION.test(x)), false, "前置：同进程内已折叠");
    rt1.close();
    // 同一 home 重建 runtime ＝ bus restart 形态：内存去重态清零 → 首次调用必须重新给全文
    const rt2 = createRuntime({ home, now: () => T0 });
    rt2.load();
    const env2: Env = { root, home, ws, rt: rt2 };
    try {
      const afterRestart = warnsOf(env2, "tok-A");
      assert.ok(afterRestart.some((x) => HYDRATION.test(x)), "重启后首调重新报全文（去重态是内存态不落盘——若改成持久化，告警将永不再达）");
      assert.equal(afterRestart.some((x) => FOLDED.test(x)), false, "重启后首调无折叠行");
    } finally {
      rt2.close();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("acc-53④：运行期告警不受折叠影响（防一刀切折叠把真新事压掉——最危险变异）", () => {
  const env = makeEnv();
  try {
    // 先让启动期诊断走完首报（进入折叠态）
    warnsOf(env, "tok-A");
    const pA = pOf(env.rt, "tok-A");
    // 制造一条**运行期**告警：复核类措辞缺 verdict_required（acc-45㉙ 同款软提醒，落 reconcileWarnings）
    env.rt.opDelegate(pA, { to: "B", intent: "复核这份检单的口径是否齐全", workspace_root: env.ws });
    assert.ok(env.rt.reconcileWarnings.length > env.rt.startupWarnCount, "前置：运行期告警已写入数组（越过分界）");
    const after = warnsOf(env, "tok-A");
    const runWarn = after.filter((x) => x.includes("复核类提醒"));
    assert.equal(runWarn.length > 0, true, "运行期告警次报仍逐条可见（一刀切折叠即红）");
    // 再调一次：运行期行依旧每次都在（它与启动期行的交付语义不同）
    const again = warnsOf(env, "tok-A").filter((x) => x.includes("复核类提醒"));
    assert.equal(again.length, runWarn.length, "运行期告警每次回执都在（不因读过而消失）");
  } finally {
    closeEnv(env);
  }
});

test("acc-53⑤：per-principal 独立——A 的首报不吃掉 B 的首报", () => {
  const env = makeEnv();
  try {
    const a = warnsOf(env, "tok-A");
    assert.ok(a.some((x) => HYDRATION.test(x)), "A 首报有全文");
    const b = warnsOf(env, "tok-B");
    assert.ok(b.some((x) => HYDRATION.test(x)), "B 首报仍有全文（A 已读不影响 B——去重键必须按 principal）");
    assert.equal(b.some((x) => FOLDED.test(x)), false, "B 首报无折叠行");
    const a2 = warnsOf(env, "tok-A");
    assert.equal(a2.some((x) => HYDRATION.test(x)), false, "A 次报已折叠（与 B 的未读状态互不干扰）");
  } finally {
    closeEnv(env);
  }
});

test("acc-53⑥：体量收益可量——次报告警字节显著小于首报（修法的存在理由）", () => {
  const env = makeEnv();
  try {
    const bytes = (a: string[]): number => Buffer.byteLength(JSON.stringify(a), "utf8");
    const first = bytes(warnsOf(env, "tok-A"));
    const second = bytes(warnsOf(env, "tok-A"));
    assert.ok(first > 0, "首报有内容");
    assert.ok(second < first, `次报字节 ${second}B 应小于首报 ${first}B（一次性化的收益面）`);
    // 折叠行本身必须短：它要替代 N 条长诊断，自己不能变成新的胖行
    assert.ok(second <= 200, `次报（仅折叠行）应 ≤200B（实测 ${second}B）——折叠行是计数不是复述`);
  } finally {
    closeEnv(env);
  }
});

