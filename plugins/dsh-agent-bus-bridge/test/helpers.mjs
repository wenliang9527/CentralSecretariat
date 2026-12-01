// helpers.mjs — 合成总线台账的测试脚手架（无 DSH 环境依赖）。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** 建一个临时 busDir，返回路径与清理函数。 */
export function makeBusDir(prefix = "bus-bridge-test-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return {
    dir,
    eventsFile: path.join(dir, "events.jsonl"),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

/** 造一条 task.created 事件行（payload 可外置）。 */
export function createdEvent({ seq, taskId, delegator = "zc-demo", to, intent = "do something" }) {
  return {
    event_id: `e${seq}`,
    seq,
    ts: `2026-11-15T08:00:${String(seq % 60).padStart(2, "0")}.000Z`,
    agent_id: delegator,
    ide: "zcode",
    task_id: taskId,
    workspace_root: "d:/ws",
    kind: "task.created",
    schema_version: 1,
    payload: { intent, to, ttl_ms: 3_600_000, depth: 0 },
  };
}

/** 造一条与桥无关的事件（progress 等）。 */
export function progressEvent({ seq, taskId, agent = "dsh-demo" }) {
  return {
    event_id: `e${seq}`,
    seq,
    ts: `2026-11-15T08:01:${String(seq % 60).padStart(2, "0")}.000Z`,
    agent_id: agent,
    ide: "dsh",
    task_id: taskId,
    workspace_root: "d:/ws",
    kind: "task.progress",
    payload: { summary: "working" },
  };
}

/** 追加行（不自动加换行以外的东西）。 */
export function appendRows(eventsFile, rows) {
  fs.appendFileSync(eventsFile, rows.map((row) => `${JSON.stringify(row)}\n`).join(""), "utf8");
}

/** 追加一段裸文本（用来造残行/坏行）。 */
export function appendRaw(eventsFile, text) {
  fs.appendFileSync(eventsFile, text, "utf8");
}

/** 把 payload 外置：行内只留 payload_ref，正文写进 events/<event_id>.json。 */
export function appendExternalized(eventsFile, dir, event) {
  const rel = path.join("events", `${event.event_id}.json`);
  fs.mkdirSync(path.join(dir, "events"), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), JSON.stringify(event.payload), "utf8");
  const { payload, ...rest } = event;
  fs.appendFileSync(eventsFile, `${JSON.stringify({ ...rest, payload_ref: rel })}\n`, "utf8");
}
