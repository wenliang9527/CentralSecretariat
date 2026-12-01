// acc-14.delegate-name.test.ts — P1-B 增量覆盖（与 acc-6-10「验收 10-附」互补，勿在此重复其用例）：
// ① 事件级审计：task.created 的 payload.to 记录**解析后**的 agent_id（10-附 断言的是 task 记录 delegatee）；
// ② to=自己的封号 → 名号回退解析成自己后，被后置 to-self 校验拒绝（10-附 未覆盖该绕过路径）。
// seed 范式注意：issued[] 必须**直改内存态**（env.rt.principals.issued = …），不可「写盘+restart」——
// restart 的 close() 会先用内存态（issued=[]）savePrincipals 抹掉盘上 seed，再 load 读回空（2026-11-14 P1-B 回归实证）。
// 注：issued 用直改内存法注入（与 10-附 同法）——AccEnv.restart() 不重载 principals（实测），写文件＋restart 会拿到空 issued。
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupAccEnv, cleanupAccEnv, type AccEnv } from "./helpers.js";
import { BusError } from "../../server/src/bus.js";

let env: AccEnv;

beforeEach(() => {
  env = setupAccEnv([
    { id: "A", ide: "cursor", token: "tok-A" },
    { id: "B", ide: "zcode", token: "tok-B" },
  ]);
  const at = "2026-01-01T00:00:00.000Z";
  env.rt.principals.issued = [
    { ide: "cursor", name: "bus-a", token: "tok-A", agent_id: "A", at },
    { ide: "zcode", name: "bus-b", token: "tok-B", agent_id: "B", at },
  ];
});

afterEach(() => {
  cleanupAccEnv(env);
});

test("P1-B①：task.created 的 payload.to 记录解析后的 agent_id（事件级审计面零变化）", () => {
  const A = env.principal("A");
  env.rt.join(A, env.ws("ws1"));
  const d = env.rt.opDelegate(A, { to: "bus-b", intent: "封号解析验证" });
  assert.equal(d.ok, true);
  const line = fs
    .readFileSync(path.join(env.ws("ws1"), ".agent-bus", "events.jsonl"), "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .find((o) => o.kind === "task.created" && o.task_id === d.task_id);
  assert.ok(line, "task.created 事件应存在");
  const payload = line.payload as Record<string, unknown>;
  assert.equal(payload.to, "B", `事件应记录解析后的 agent_id，实际：${JSON.stringify(payload)}`);
  assert.notEqual(payload.to, "bus-b");
});

test("P1-B②：to=自己的封号 → 后置 to-self 拒绝（VALIDATION_ERROR）", () => {
  const A = env.principal("A");
  env.rt.join(A, env.ws("ws1"));
  assert.throws(
    () => env.rt.opDelegate(A, { to: "bus-a", intent: "自封号验证" }),
    (e: unknown) => {
      const err = e as BusError;
      return err.code === "VALIDATION_ERROR" && /to 不能是自己/.test(err.message);
    },
    "封号回退解析成自己后必须被 to-self 拒绝",
  );
});
