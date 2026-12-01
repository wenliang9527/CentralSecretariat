// acc-25.p0-replay-rebuild.test.ts — P0 缺陷修复验收（t-0051／参议缺陷记录「总线重启丢失任务」）
// 钉死事故形态：进程硬杀（Windows TerminateProcess，SIGTERM handler 不执行 → close()/快照不落盘）
// 后，启动重放**重建任务态**（修前＝任务随内存消失＋陈旧快照 force 回写覆盖线索，静默）。
//   · 根因 A：recovered 从未喂 applyEventToTasks → 任务态依赖快照（「快照即状态」违反 plan:590）
//   · 根因 B：payload >512B 外置后 server 从不水合——不水合直接 apply 会产出空意图任务（比不修更坏）
// 参议 t-0051 实测背书：真实数据重复 event_id 仅 agent.joined 残留，重放重建不会被去重折叠掉任务事件。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupAccEnv, cleanupAccEnv } from "./helpers.js";
import { createRuntime } from "../../server/src/bus.js";

const LONG_INTENT = "P0 缺陷修复验收：".padEnd(600, "这是一段超过 512B 的旨意正文，用于触发 payload 外置（events/<event_id>.json），验证重建时的水合链路。");

test("P0 修复：硬杀形态（不 close＋删快照）→ 启动重放重建任务态＋payload 水合＋对账告警", () => {
  const env = setupAccEnv([
    { id: "A", ide: "zcode", token: "tok-A" },
    { id: "B", ide: "claude-code", token: "tok-B" },
  ]);
  try {
    // 委派建任务：intent >512B → payload 外置（根因 B 的现场）；delegator=A delegatee=B
    const res = env.rt.opDelegate(env.principal("A"), {
      to: "B",
      intent: LONG_INTENT,
      workspace_root: env.ws("ws1"),
    });
    const taskId = res.task_id;
    const busDir = path.join(env.ws("ws1"), ".agent-bus");
    // 外置实锤：events 行 payload=undefined、payload_ref 指向 events/<id>.json
    const events = fs.readFileSync(path.join(busDir, "events.jsonl"), "utf8").split("\n").filter((l) => l.includes(`"task_id":"${taskId}"`));
    assert.ok(events.some((l) => l.includes("payload_ref")), "payload 已外置（根因 B 现场）");
    // **硬杀形态**：不调 close()（内存态随进程消失），并删掉快照（比「陈旧快照」更极端——快照彻底缺席）
    fs.rmSync(path.join(busDir, "state.json"), { force: true });

    // 新进程语义：全新 runtime 同 home（同进程实例模拟「重启后的 server」）
    const rt2 = createRuntime({ home: env.home, now: () => Date.now() });
    rt2.load();
    const wsCtx = [...rt2.ws.values()].find((c) => c.tasks.has(taskId));
    assert.ok(wsCtx !== undefined, "任务经事件流重建（修前：TASK_NOT_FOUND——t-0049 被吞同型）");
    const task = wsCtx.tasks.get(taskId)!;
    assert.equal(task.status, "ready");
    assert.equal(task.intent, LONG_INTENT, "payload 水合后 intent 完整（根因 B：不水合会重建出空意图——比不修更坏）");
    assert.equal(task.delegatee, "B", "delegatee 随水合恢复");
    // 对账告警不静默（参议修法建议②）
    const warns = rt2.reconcileWarnings.join("\n");
    assert.match(warns, /事件重建补全/, "对账告警：快照 N 条／事件重建 M 条已按事件补全");
    // 修后 claim 可用（t-0049 被吞的「TASK_NOT_FOUND」不再发生）
    const claim = rt2.opClaim(rt2.findPrincipal("tok-B")!, { task_id: taskId, workspace_root: env.ws("ws1") });
    assert.equal(claim.ok, true);
    // 快照回写完整（修前：陈旧快照 force 回写覆盖磁盘线索）
    const saved = JSON.parse(fs.readFileSync(path.join(busDir, "state.json"), "utf8")) as { tasks: { task_id: string }[] };
    assert.ok(saved.tasks.some((t) => t.task_id === taskId), "快照已按重建后完整态回写（不再覆盖线索）");
    // 复用 AccEnv 的清理：关掉自建实例避免句柄悬挂
    rt2.close();
  } finally {
    cleanupAccEnv(env);
  }
});

test("P0 修复：陈旧快照（缺任务）→ 重建补全且快照回写为完整态（不静默）", () => {
  const env = setupAccEnv([
    { id: "A", ide: "zcode", token: "tok-A" },
    { id: "B", ide: "claude-code", token: "tok-B" },
  ]);
  try {
    env.rt.opDelegate(env.principal("A"), { to: "B", intent: "正常长度意图", workspace_root: env.ws("ws2") });
    const busDir = path.join(env.ws("ws2"), ".agent-bus");
    // 陈旧快照：任务表清空（模拟「快照在任务创建前写的」——60s 节奏窗口）
    const saved = JSON.parse(fs.readFileSync(path.join(busDir, "state.json"), "utf8")) as { tasks: unknown[] };
    saved.tasks = [];
    fs.writeFileSync(path.join(busDir, "state.json"), JSON.stringify(saved), "utf8");

    const rt2 = createRuntime({ home: env.home, now: () => Date.now() });
    rt2.load();
    const wsCtx = [...rt2.ws.values()].find((c) => c.tasks.size > 0);
    assert.ok(wsCtx !== undefined, "陈旧快照下任务仍经事件流重建");
    assert.ok(
      rt2.reconcileWarnings.join("\n").includes("事件重建补全"),
      "对账告警出现（快照 0 条／事件重建 1 条——不静默）",
    );
    // 快照回写为完整态（修前 maybeWrite(force=true) 回写的是陈旧空表）
    const savedAfter = JSON.parse(fs.readFileSync(path.join(busDir, "state.json"), "utf8")) as { tasks: { task_id: string }[] };
    assert.equal(savedAfter.tasks.length, 1, "快照已回写为重建后完整态");
    rt2.close();
  } finally {
    cleanupAccEnv(env);
  }
});
