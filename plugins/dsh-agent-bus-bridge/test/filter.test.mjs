// filter.test.mjs — 归属判定（Q1 的核心：payload.to，不是顶层 agent_id）。
import test from "node:test";
import assert from "node:assert/strict";
import { classify, selectCandidates, renderTriggers, TARGET } from "../src/filter.js";
import { DEFAULTS } from "../src/config.js";

const ME = "dsh-demo";

test("classify: 只有 payload.to 命中本机才算 hit", () => {
  const hit = { kind: "task.created", seq: 5, task_id: "t-5", agent_id: "zc-demo", payload: { to: ME } };
  assert.equal(classify(hit, ME), TARGET.hit);

  const other = { kind: "task.created", seq: 6, task_id: "t-6", payload: { to: "clin-demo" } };
  assert.equal(classify(other, ME), TARGET.other);

  const notCreated = { kind: "task.claimed", seq: 7, task_id: "t-7", payload: { to: ME } };
  assert.equal(classify(notCreated, ME), TARGET.notCreated);
});

test("classify: 顶层 agent_id 是我自己也不算 hit（那是 claim/progress 的写法，且 created 行里是创建方）", () => {
  const event = { kind: "task.created", seq: 8, task_id: "t-8", agent_id: ME, payload: { to: "kimi-demo" } };
  assert.equal(classify(event, ME), TARGET.other);
});

test("classify: payload 缺失或 to 缺失 → unresolved，绝不猜成 hit", () => {
  assert.equal(classify({ kind: "task.created", seq: 1, task_id: "t-1" }, ME), TARGET.unresolved);
  assert.equal(classify({ kind: "task.created", seq: 2, task_id: "t-2", payload: {} }, ME), TARGET.unresolved);
  assert.equal(classify({ kind: "task.created", seq: 3, task_id: "t-3", payload: { to: 42 } }, ME), TARGET.unresolved);
  assert.equal(classify(null, ME), TARGET.notCreated);
});

test("selectCandidates: 只留 hit，seq 水位过滤旧事件，task_id 去重", () => {
  const events = [
    { kind: "task.created", seq: 10, task_id: "t-10", payload: { to: ME } },      // 旧（<= lastSeq）
    { kind: "task.created", seq: 11, task_id: "t-11", payload: { to: "clin-demo" } },
    { kind: "task.progress", seq: 12, task_id: "t-11", payload: { to: ME } },
    { kind: "task.created", seq: 13, task_id: "t-13", payload: { to: ME } },      // 命中
    { kind: "task.created", seq: 14, task_id: "t-13", payload: { to: ME } },      // 同任务重复，去重
    { kind: "task.created", seq: 15, task_id: "t-15" },                            // 无 payload
    { kind: "task.created", seq: 16, task_id: "t-16", payload: { to: ME } },      // 已在 injected
  ];
  const r = selectCandidates({ events, agentId: ME, lastSeq: 10, injectedTaskIds: ["t-16"] });
  assert.deepEqual(
    r.candidates.map((c) => c.taskId),
    ["t-13"],
  );
  assert.deepEqual(r.unresolved, [{ seq: 15, taskId: "t-15" }]);
  assert.equal(r.maxSeq, 16);
  assert.equal(r.stats.staleSeq, 1);
  assert.equal(r.stats.other, 1);
  assert.equal(r.stats.notCreated, 1);
  assert.equal(r.stats.duplicateTask, 2); // t-13 批内重复 + t-16 已在 injected
  assert.equal(r.stats.unresolved, 1);
});

test("selectCandidates: 完成回报（delegator=本机的 task.completed）→ report 候选；他人完成不出候选（L1 t-0116 阻断项 TDZ 死区回归锁）", () => {
  const events = [
    { kind: "task.created", seq: 20, task_id: "t-20", agent_id: "zc-demo", payload: { to: "kimi-demo" } },
    { kind: "task.completed", seq: 21, task_id: "t-9", agent_id: "kimi-demo", payload: { delegator: ME, summary: "小单收到" } },
    { kind: "task.completed", seq: 22, task_id: "t-10", agent_id: "zc-demo", payload: { delegator: "zc-demo" } },
  ];
  const r = selectCandidates({ events, agentId: ME, lastSeq: 10, injectedTaskIds: [] });
  const reports = r.candidates.filter((c) => c.report === true);
  assert.equal(reports.length, 1, "只有 delegator=本机的 completed 出回报候选（他人完成不出）");
  assert.equal(reports[0].taskId, "t-9");
  assert.equal(reports[0].summary, "小单收到");
  assert.equal(r.stats.reportHit, 1);
});

test("selectCandidates: 空批次时 maxSeq 不倒退", () => {
  const r = selectCandidates({ events: [], agentId: ME, lastSeq: 42, injectedTaskIds: [] });
  assert.equal(r.candidates.length, 0);
  assert.equal(r.maxSeq, 42);
});

test("renderTriggers: 触发词只带 seq 与 task_id（不搬内容）", () => {
  const out = renderTriggers([{ seq: 93, taskId: "t-0018" }], DEFAULTS.triggerTemplate);
  assert.equal(out.length, 1);
  assert.match(out[0].trigger, /seq=93/);
  assert.match(out[0].trigger, /task_id=t-0018/);
  assert.ok(!out[0].trigger.includes("intent"), "触发词里不许出现任务正文键名");
});
