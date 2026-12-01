// acc-48.checkout-audit.test.ts — 清账批 #18：duty.checkout 审计缺口（t-0265 左相件）
//
// 缺口原貌（t-0142 时代挂账）：点卯落 `project.activated`，挂印什么都不落——
// occupancy 变更在台账里查不到，只能从 duty.json 现值反推，历史即丢。
// 本单补：`duty.released` 事件（与 project.activated 严格对称：一进一出都落行）。
//
// 覆盖：
//   · 全局当值路径（opCheckout 命中 duty.duty）→ duty.released 落行，字段最小集齐
//   · 池席路径（opCheckout 命中 pool.occupancy）→ 同样落行（how 区分，防「池席仍无痕」）
//   · 失败面不落行：tag 不存在／tag 不属你 → 抛错且零审计行（审计只记真发生的变更）
//   · 留痕 fail-open：工作区无法定位时不落行也不阻断挂印（审计是加法面，不能反噬主流程）
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { SCHEMA_VERSION, writeJsonAtomic, EVENT_KINDS } from "../../server/src/store.js";
import { loadPool, normalizePoolWsKey } from "../../server/src/pool.js";
import { createRuntime, BusError, type Runtime, type Principal } from "../../server/src/bus.js";
import { T0 } from "./helpers.js";

function makeEnv(): { root: string; home: string; ws: string; rt: Runtime; A: Principal; B: Principal } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc48-"));
  const home = path.join(root, "home");
  const ws = path.join(root, "ws").replaceAll("\\", "/");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(ws, { recursive: true });
  const ids = [
    { agent_id: "A", ide: "zcode", token: "tok-A", seal: "bus-zcode" },
    { agent_id: "B", ide: "claude-code", token: "tok-B", seal: "bus-dsh" },
  ];
  writeJsonAtomic(path.join(home, "principals.json"), {
    schema_version: SCHEMA_VERSION,
    principals: ids.map((p) => ({
      agent_id: p.agent_id,
      token_hash: createHash("sha256").update(p.token, "utf8").digest("hex"),
      ide: p.ide,
      cursor: 0,
      workspace_roots: [],
      joined: false,
      created_at: new Date(T0).toISOString(),
      schema_version: SCHEMA_VERSION,
    })),
    issued: ids.map((p) => ({ ide: p.ide, name: p.seal, token: p.token, agent_id: p.agent_id, at: new Date(T0).toISOString() })),
  });
  writeJsonAtomic(path.join(home, "seats.json"), {
    schema_version: 1,
    seats: [
      { seat: "参议", seal: "bus-dsh", duty: ["sort"], review: "L1-lead", resident: true },
      { seat: "中书", seal: "bus-zcode", duty: ["entry"], review: "none", resident: true },
    ],
    vacated: [],
  });
  const rt = createRuntime({ home, now: () => T0 });
  rt.load();
  return { root, home, ws, rt, A: rt.findPrincipal("tok-A")!, B: rt.findPrincipal("tok-B")!, };
}

const releasedEvents = (rt: Runtime): { seat?: string; tag?: string; how?: string; workspace_key?: string }[] => {
  const out: { seat?: string; tag?: string; how?: string; workspace_key?: string }[] = [];
  for (const w of rt.ws.values()) {
    for (const e of w.stream.events) {
      if (e.kind !== "duty.released") continue;
      const p = (e.payload ?? {}) as Record<string, unknown>;
      out.push({ seat: p["seat"] as string, tag: p["tag"] as string, how: p["how"] as string, workspace_key: p["workspace_key"] as string });
    }
  }
  return out;
};

test("acc-48 ①：duty.released 已在 EVENT_KINDS 白名单（漏加＝事件在类型面与轮转校验面不可达）", () => {
  assert.ok((EVENT_KINDS as readonly string[]).includes("duty.released"), "duty.released 必须在事件 kind 白名单内");
});

test("acc-48 ②：全局当值挂印 → 落 duty.released（seat/tag/how/workspace_key 四字段齐）", () => {
  const env = makeEnv();
  try {
    env.rt.join(env.A, env.ws);
    const ck = env.rt.opCheckin(env.A, { seat: "中书", workspace: env.ws });
    assert.equal(releasedEvents(env.rt).length, 0, "点卯不落 duty.released（进有 project.activated，出才走本事件）");
    const out = env.rt.opCheckout(env.A, { tag: ck.tag });
    assert.equal(out.ok, true);
    const rows = releasedEvents(env.rt);
    assert.equal(rows.length, 1, "挂印落恰一行审计");
    assert.equal(rows[0]!.seat, "中书");
    assert.equal(rows[0]!.tag, ck.tag);
    assert.equal(rows[0]!.how, "checkout");
    assert.ok(typeof rows[0]!.workspace_key === "string" && rows[0]!.workspace_key.length > 0, "workspace_key 归一小写 key 齐备");
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test("acc-48 ③：池席挂印 → 也落 duty.released（how=checkout-pool，防「补一条＝缺口换位置又活」）", () => {
  const env = makeEnv();
  try {
    env.rt.join(env.A, env.ws);
    env.rt.opCheckin(env.A, { seat: "池章京甲", workspace: env.ws, session_id: "sess-a" });
    const poolBefore = loadPool(env.home, normalizePoolWsKey(env.ws))!;
    assert.equal(poolBefore.occupancy.length, 1, "池席已占");
    const out = env.rt.opCheckout(env.A, { tag: "池章京甲" });
    assert.equal(out.ok, true);
    assert.equal(loadPool(env.home, normalizePoolWsKey(env.ws))!.occupancy.length, 0, "occupancy 已清");
    const rows = releasedEvents(env.rt);
    assert.equal(rows.length, 1, "池席挂印同样留痕");
    assert.equal(rows[0]!.seat, "池章京甲");
    assert.equal(rows[0]!.how, "checkout-pool");
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test("acc-48 ④：失败面零审计行（tag 不存在／tag 不属你 → 抛错且不落 duty.released）", () => {
  const env = makeEnv();
  try {
    env.rt.join(env.A, env.ws);
    const ckA = env.rt.opCheckin(env.A, { seat: "中书", workspace: env.ws });
    const ckB = env.rt.opCheckin(env.B, { seat: "参议", workspace: env.ws });
    assert.throws(
      () => env.rt.opCheckout(env.A, { tag: "ghost-tag" }),
      (e: unknown) => e instanceof BusError && e.code === "VALIDATION_ERROR",
      "不存在的 tag 拒",
    );
    assert.throws(
      () => env.rt.opCheckout(env.A, { tag: ckB.tag }),
      (e: unknown) => e instanceof BusError && e.code === "VALIDATION_ERROR",
      "他人的 tag 拒",
    );
    assert.equal(releasedEvents(env.rt).length, 0, "两次失败都不落审计（审计只记真发生的变更）");
    // 正面对照：合法挂印才落一行
    env.rt.opCheckout(env.A, { tag: ckA.tag });
    assert.equal(releasedEvents(env.rt).length, 1, "合法挂印落一行（证明前面的零不是「根本没落」）");
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});

test("acc-48 ⑤：留痕 fail-open——工作区无法定位时不落行，但挂印照常成功（审计不反噬主流程）", () => {
  const env = makeEnv();
  try {
    // 关键前置：A 从未 join 过任何工作区 → emitReleased 里 root 取不到 → 直接 return（不猜）
    // 但点卯本身不要求观测（全局席无 join 门槛），所以能点到卯
    const ck = env.rt.opCheckin(env.A, { seat: "中书" });
    assert.deepEqual(env.A.workspace_roots, [], "前置：A 无已知工作区");
    const out = env.rt.opCheckout(env.A, { tag: ck.tag });
    assert.equal(out.ok, true, "留痕失败不阻断挂印（fail-open）");
    assert.equal(out.seat, "中书");
    assert.equal(releasedEvents(env.rt).length, 0, "无工作区＝不落（不猜），且不抛错");
    assert.equal(env.rt.duty.duty.length, 0, "当值表已正确移除条目");
  } finally {
    fs.rmSync(env.root, { recursive: true, force: true });
  }
});
