// index.test.mjs — 挂载层：配置错误显式失败；正常挂载用假 ctx 验一轮真实 IO。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { apply, name, inject } from "../src/index.js";
import { createdEvent } from "./helpers.mjs";

/** 造一个最小 cordis ctx 替身：logger/effect/get，effect 收集 disposer。 */
function fakeCtx({ sessionController } = {}) {
  const disposers = [];
  const logs = [];
  const ctx = {
    logger: {
      info: (line) => logs.push(line),
      warn: (line) => logs.push(line),
      error: (line) => logs.push(line),
    },
    effect(fn) {
      disposers.push(fn());
    },
    inject() {
      /* 本插件不靠 inject，占位 */
    },
    get(key) {
      if (key === "sessionController") return sessionController;
      return undefined;
    },
  };
  return { ctx, disposers, logs };
}

function tmpWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bus-bridge-ws-"));
  const busDir = path.join(root, ".agent-bus");
  fs.mkdirSync(busDir, { recursive: true });
  return { root, busDir, eventsFile: path.join(busDir, "events.jsonl"), cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test("包元数据：name/inject 形状符合宿主期望", () => {
  assert.equal(typeof name, "string");
  assert.ok(name.length > 0);
  assert.ok(Array.isArray(inject));
});

test("配置缺 sessionId 时 apply 显式抛错（不静默挂一个不工作的桥）", () => {
  const ws = tmpWorkspace();
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "bus-bridge-state-"));
  try {
    const { ctx } = fakeCtx();
    assert.throws(
      () => apply(ctx, { workspaceRoot: ws.root, agentId: "dsh-demo", stateDir }),
      /配置无效/,
    );
  } finally {
    ws.cleanup();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("挂载即跑一轮：真读台账，真走宿主 prompt 入口，真写状态文件", async () => {
  const ws = tmpWorkspace();
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "bus-bridge-state-"));
  const prompted = [];
  const agent = {
    status: "idle",
    inbox: { nextTurn: [], nextStep: [] },
    followup: () => {
      throw new Error("不该碰 followup：投递只走宿主 prompt 入口");
    },
  };
  const sessionController = {
    resolveAgent: async () => ({ agent }),
    prompt: async (request) => {
      prompted.push(request);
      return { accepted: true };
    },
  };
  const { ctx, disposers, logs } = fakeCtx({ sessionController });
  try {
    fs.appendFileSync(ws.eventsFile, `${JSON.stringify(createdEvent({ seq: 93, taskId: "t-0018", to: "dsh-demo" }))}\n`, "utf8");

    apply(ctx, {
      workspaceRoot: ws.root,
      agentId: "dsh-demo",
      sessionId: "session-abc",
      stateDir,
      // B5 修复：必须显式隔离当值表！
      // 不隔离时桥会去读**真实的** ~/.agent-bus/on-duty.json，走到 on-duty 路由，
      // 拿到真人当值会话（如 session-de-00002-…），于是断言 expected 'session-abc' 失败。
      // 这是「测试依赖外部状态」——同一份代码在当值表为空的机器上是绿的，
      // 有当值的机器上是红的。指向不存在的临时文件即可稳定走 config 回落分支。
      onDutyPath: path.join(stateDir, "nonexistent-on-duty.json"),
      intervalMs: 3_600_000, // 别让定时器在测试里反复跑
      skipBacklogOnFirstRun: false, // 本用例要验真投递
      selfTestOnMount: false, // 自检要 create/cancel/events，本用例只验投递路径
    });

    // 挂载即跑一轮是异步的：等一拍
    await new Promise((resolve) => setTimeout(resolve, 120));

    assert.equal(prompted.length, 1, "应当经 prompt 投递一次");
    assert.match(prompted[0].content[0].text, /seq=93/);
    assert.match(prompted[0].content[0].text, /task_id=t-0018/);
    assert.equal(prompted[0].sessionId, "session-abc");
    assert.equal("source" in prompted[0], false, "source 必须由宿主铸造，桥不得提供");

    const stateFile = path.join(stateDir, "state.json");
    assert.ok(fs.existsSync(stateFile), "状态文件应已落盘");
    const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    assert.equal(state.schema_version, 2);
    const ledgerKey = Object.keys(state.offsets)[0];
    assert.equal(state.offsets[ledgerKey].lastSeq, 93);
    assert.deepEqual(state.injected.map((row) => row.taskId), ["t-0018"]);
    assert.ok(fs.existsSync(path.join(stateDir, "bridge.log")), "应有自管日志");
    assert.equal(logs.some((line) => line.includes("桥已挂载")), true);

    for (const dispose of disposers) if (typeof dispose === "function") dispose();
  } finally {
    ws.cleanup();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("首跑默认只养水位不补投历史（避免装桥瞬间灌一堆已完成的旧任务）", async () => {
  const ws = tmpWorkspace();
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "bus-bridge-state-"));
  const prompted = [];
  const agent = { status: "idle", inbox: { nextTurn: [], nextStep: [] }, followup: () => {} };
  const sessionController = {
    resolveAgent: async () => ({ agent }),
    prompt: async (request) => {
      prompted.push(request);
      return { accepted: true };
    },
  };
  const { ctx, disposers, logs } = fakeCtx({ sessionController });
  try {
    fs.appendFileSync(ws.eventsFile, `${JSON.stringify(createdEvent({ seq: 93, taskId: "t-0018", to: "dsh-demo" }))}\n`, "utf8");
    apply(ctx, {
      workspaceRoot: ws.root,
      agentId: "dsh-demo",
      sessionId: "session-abc",
      stateDir,
      intervalMs: 3_600_000,
      selfTestOnMount: false,
    });
    await new Promise((resolve) => setTimeout(resolve, 120));

    assert.equal(prompted.length, 0, "历史候选不该被投");
    const state = JSON.parse(fs.readFileSync(path.join(stateDir, "state.json"), "utf8"));
    const ledgerKey = Object.keys(state.offsets)[0];
    assert.equal(state.offsets[ledgerKey].lastSeq, 93, "水位必须推进到当前末尾，否则下一轮会重复考虑这些旧事件");
    assert.equal(state.injected.length, 0);
    assert.equal(logs.some((line) => line.includes("首跑")), true);
    for (const dispose of disposers) if (typeof dispose === "function") dispose();
  } finally {
    ws.cleanup();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("宿主没有 sessionController：不抛，留诊断，仍正常挂载", async () => {
  const ws = tmpWorkspace();
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "bus-bridge-state-"));
  const { ctx, disposers, logs } = fakeCtx({ sessionController: undefined });
  try {
    assert.doesNotThrow(() =>
      apply(ctx, {
        workspaceRoot: ws.root,
        agentId: "dsh-demo",
        sessionId: "s",
        stateDir,
        intervalMs: 3_600_000,
        selfTestOnMount: false,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(logs.some((line) => line.includes("暂无 sessionController")), true);
    for (const dispose of disposers) if (typeof dispose === "function") dispose();
  } finally {
    ws.cleanup();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
