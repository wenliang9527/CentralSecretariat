// gate.test.mjs — wake-core 守门三件（P2 结构批拟案 v2 §2.1，堂议意见 4.2 采纳）：
// ① dependencies/peerDependencies 全空；② src/** import 不得指向 plugins/ 或 server/（依赖方向钉死）；
// ③ 核内禁 import fs（纯函数层——IO 由消费者喂）。守门是可执行判据，不是文档纪律。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SESSION_SHAPE_RES } from "../src/index.js";

const pkgRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = path.join(pkgRoot, "src");

function walkSources(dir) {
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) out.push(...walkSources(p));
    else if (name.endsWith(".js") || name.endsWith(".mjs")) out.push(p);
  }
  return out;
}

test("守门①：dependencies 与 peerDependencies 全空（devDependencies 仅允许测试框架）", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, "package.json"), "utf8"));
  assert.deepEqual(pkg.dependencies ?? {}, {}, "dependencies 必须全空——唤醒核是零依赖纯函数层");
  assert.deepEqual(pkg.peerDependencies ?? {}, {}, "peerDependencies 必须全空");
  for (const [k] of Object.entries(pkg.devDependencies ?? {})) {
    assert.match(k, /^(node:test|@types\/node|tsx)$/,"devDependencies 只许测试工具链");
  }
});

test("守门②：src/** 的 import 不得指向 plugins/ 或 server/（依赖方向：核不得反向依赖消费者）", () => {
  for (const file of walkSources(srcDir)) {
    const text = fs.readFileSync(file, "utf8");
    const imports = [...text.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]);
    for (const spec of imports) {
      assert.doesNotMatch(spec, /plugins\/|server\/|dsh-agent-bus|zcode-bus-panel/, `${path.basename(file)} 的 import ${spec} 指向消费者——依赖方向违规`);
    }
  }
});

test("守门③：核内禁 import fs/path 等 node IO 模块（纯函数层；IO 由消费者喂）", () => {
  for (const file of walkSources(srcDir)) {
    const text = fs.readFileSync(file, "utf8");
    assert.doesNotMatch(text, /import\s+[^;]*from\s+["']node:[^"']+["']/, `${path.basename(file)} 引了 node: 模块——核是纯函数层`);
    assert.doesNotMatch(text, /require\(/, `${path.basename(file)} 出现 require——核是 ESM 纯函数层`);
  }
});

test("冒烟：scanWithReports 单入口——report 候选提取＋调用凭证（t-0122 假接线结构解）", async () => {
  const { scanWithReports } = await import("../src/index.js");
  const rows = [
    { seq: 10, kind: "task.created", agent_id: "B", task_id: "t-hit", payload: { to: "ME" } },
    { seq: 11, kind: "task.completed", agent_id: "B", task_id: "t-rep", payload_ref: "e11.json" },
    { seq: 12, kind: "task.progress", agent_id: "B", task_id: "t-hit" },
  ];
  const out = scanWithReports({
    events: rows,
    agentId: "ME",
    lastSeq: 9,
    injectedTaskIds: new Set(),
    hydrate: (row) => (row.kind === "task.completed" ? { kind: row.kind, payload: { delegator: "ME", summary: "交卷" } } : row.payload ? { kind: row.kind, payload: row.payload } : null),
  });
  assert.equal(out._fromScanWithReports, true, "调用凭证在");
  assert.equal(out.reports.length, 1, "completed delegator=ME → 报告候选");
  assert.equal(out.reportEvents.get("t-rep")?.payload?.summary, "交卷", "报告事件（含 K1 收据）随行");
  assert.equal(out.done, 1, "终态行计 done");
  assert.equal(out.stats.notCreated, 1, "progress 行不算候选");
});

// 回报判据四态扩回归（t-0147/t-0148/t-0149 三单勘定：classify＋scanWithReports 终态分支＋
// TERMINAL_TASK_EVENTS 补 expired——「四态」认知三处必须同步，lessons §1 第四层的判据层镜像）
test("四态回报（t-0148）：classify 四终态 delegator=本机 → reportHit；claimed 带 delegator 不产回报（C3）", async () => {
  const { classify, TARGET, REPORT_TERMINAL_EVENTS, TERMINAL_TASK_EVENTS } = await import("../src/index.js");
  for (const kind of ["task.completed", "task.failed", "task.cancelled", "task.expired"]) {
    assert.ok(REPORT_TERMINAL_EVENTS.has(kind), `REPORT_TERMINAL_EVENTS 含 ${kind}`);
    const cls = classify({ kind, payload: { delegator: "ME" } }, "ME");
    assert.equal(cls, TARGET.reportHit, `${kind} delegator=ME → reportHit`);
    assert.equal(classify({ kind, payload: { delegator: "OTHER" } }, "ME"), TARGET.notCreated, `${kind} 他人终态 → notCreated`);
  }
  // C3：claimed 非终态（不在回报判据集）——带 delegator 的 claimed 也不产回报（防将来 server 加字段误报）
  assert.equal(TERMINAL_TASK_EVENTS.has("task.expired"), true, "TERMINAL_TASK_EVENTS 补 expired（白醒防治）");
  assert.equal(TERMINAL_TASK_EVENTS.has("task.claimed"), true, "TERMINAL 保留 claimed（补投判定语义不变）");
  assert.equal(REPORT_TERMINAL_EVENTS.has("task.claimed"), false, "REPORT 集不含 claimed");
  assert.equal(
    classify({ kind: "task.claimed", payload: { delegator: "ME", epoch: 1 } }, "ME"),
    TARGET.notCreated,
    "带 delegator 的 claimed → 不产回报（C3 断言）",
  );
});

test("四态回报：scanWithReports 四终态共入口——expired 双语义（C4：收回报不收任务卡）", async () => {
  const { scanWithReports } = await import("../src/index.js");
  const rows = [
    { seq: 20, kind: "task.created", agent_id: "B", task_id: "t-exp", payload: { to: "ME" } }, // 定向任务卡（后续 expired 清洗）
    { seq: 21, kind: "task.expired", agent_id: "system", task_id: "t-exp", payload: { delegator: "ME" } },
    { seq: 22, kind: "task.failed", agent_id: "X", task_id: "t-fail", payload: { delegator: "ME" } },
    { seq: 23, kind: "task.cancelled", agent_id: "Y", task_id: "t-cancel", payload: { delegator: "ME" } },
  ];
  const out = scanWithReports({ events: rows, agentId: "ME", lastSeq: 19, injectedTaskIds: new Set(), hydrate: (row) => ({ kind: row.kind, payload: row.payload }) });
  assert.equal(out.reports.length, 3, "expired/failed/cancelled delegator=ME → 三条回报候选（单入口四态共入口）");
  for (const tid of ["t-exp", "t-fail", "t-cancel"]) {
    assert.ok(out.reportEvents.has(tid), `${tid} 报告事件随行`);
  }
  assert.equal(out.done, 3, "done 含全部终态行（C2 择一：done=终态行数，reportHit 行也计入）");
  // 单入口只产候选不清洗（created+expired 同批清洗是 tick 消费端 trackTaskStatus+pendingVerdict 的职责
  // ——tick 级「0 任务卡注入＋1 回报注入」用例见桥 test/tick.test.mjs 四态用例）
  assert.equal(out.hits.length, 1, "created 行产定向候选（清洗在 tick 消费端，单入口如实分层）");
});

// 守门④（P2 结构批 §2.2，堂议意见 5.3「六份逐字守门」）：形状正则唯一真相源核验——
// 桥 route/kimi/zcode 三处已收拢 import 本表（文件内不再持正则字面量副本）；dsh 面板 client.js
// 为 webview 无模块环境保留一份字面量副本（守门＝逐字比对）；reader/snapshot 已收拢 import。
test(
  "守门④：形状正则六处逐字对齐——桥三处无副本＋dsh 面板 client.js 副本逐字＝核表",
  // 宿主插件源缺失（开源 core 快照不含 plugins/）时显式 skip——skip 可见非静默；插件在位（内部仓/full profile）照常核
  {
    skip: !fs.existsSync(path.join(pkgRoot, "..", "..", "plugins", "dsh-agent-bus-bridge", "src", "route.js"))
      ? "core 快照无宿主插件源（宿主适配器二期随 full profile 回归）"
      : false,
  },
  () => {
  const repo = path.join(pkgRoot, "..", "..");
  // ① 核表三形状的 source（含两端定界符 /…/）——与历史副本逐字比对的基准
  const coreSources = {
    dsh: SESSION_SHAPE_RES.dsh.source,
    zcode: SESSION_SHAPE_RES.zcode.source,
    kimi: SESSION_SHAPE_RES.kimi.source,
  };
  // ② 桥三文件：import 核＋不再持正则字面量副本
  const bridgeFiles = [
    "plugins/dsh-agent-bus-bridge/src/route.js",
    "plugins/dsh-agent-bus-bridge/src/kimi.js",
    "plugins/dsh-agent-bus-bridge/src/zcode.js",
  ];
  for (const rel of bridgeFiles) {
    const text = fs.readFileSync(path.join(repo, rel), "utf8");
    assert.match(text, /packages\/wake-core\/src\/index\.js/, `${rel} 应 import wake-core（形状判定已收拢）`);
    assert.doesNotMatch(text, /\/\^(?:session-|sess_|session_)\[A-Za-z0-9\._-\]\+\$\//, `${rel} 仍持正则字面量副本——形状判定已收拢核表`);
  }
  // ③ dsh 面板三处：reader/snapshot 已 import 核（无副本）；client.js（webview 无模块环境）副本逐字＝核 dsh 形状
  const panelClient = fs.readFileSync(path.join(repo, "plugins/dsh-agent-bus-panel/src/client.js"), "utf8");
  const copy = panelClient.match(/\/\^session-\[A-Za-z0-9\._-\]\+\$\//);
  assert.ok(copy !== null, "client.js 的 dsh 形状副本应存在（webview 无模块环境）");
  assert.equal(copy[0], `/${coreSources.dsh}/`, "副本与核表逐字一致（core.source 不含定界符——补齐比对）");
  for (const rel of ["plugins/dsh-agent-bus-panel/src/reader.js", "plugins/dsh-agent-bus-panel/src/snapshot.js"]) {
    const text = fs.readFileSync(path.join(repo, rel), "utf8");
    assert.match(text, /SESSION_SHAPE_RES/, `${rel} 应引用核表`);
    assert.doesNotMatch(text, /\/\^session-\[A-Za-z0-9\._-\]\+\$\//, `${rel} 不再持正则副本`);
  }
});
// ── t-0157 批「开始」（2026-11-22 常政御批）：回报行过 gate＋session_tag 真据随行 ──
// 病灶实弹：面板 state.sent 拦不住已投回报（回报行绕过 gate）→ t-0150/0152/0154 旧单每分钟
// 重放 send-fail＋游标楔死在首条回报前（新事件全盲）。修＝gate 同样适门回报行（skip 短路）；
// 委派身份真据＝opDelegate 委派行 session_tag 随 candidate 行（桥 annotateReportSeats 消费）。
test("回报行过 gate（t-0157 批）：gate=skip 的回报不再产候选——面板 sent 防重放的地基", async () => {
  const { scanWithReports } = await import("../src/index.js");
  const rows = [
    { seq: 30, kind: "task.completed", agent_id: "X", task_id: "t-old", payload: { delegator: "ME", summary: "旧收据" } },
  ];
  const seen = scanWithReports({
    events: rows, agentId: "ME", lastSeq: 29, injectedTaskIds: new Set(),
    gate: (row) => (row.kind === "task.completed" && row.task_id === "t-old" ? "skip" : "hit"),
    hydrate: (row) => ({ kind: row.kind, payload: row.payload }),
  });
  assert.equal(seen.reports.length, 0, "gate=skip 的回报行不进 reports（重放病灶修）");
  assert.equal(seen.done, 1, "done 照计（终态行数语义不变）");
  const fresh = scanWithReports({
    events: rows, agentId: "ME", lastSeq: 29, injectedTaskIds: new Set(),
    gate: () => "hit",
    hydrate: (row) => ({ kind: row.kind, payload: row.payload }),
  });
  assert.equal(fresh.reports.length, 1, "gate 非 skip（hit）→ 回报照产（不误伤）");
});

test("selectCandidates 回报候选随 created 行委派方真据（t-0157 复检 P1-甲修·方案 A：行源=委派方非承办者）", async () => {
  const { selectCandidates } = await import("../src/index.js");
  const delegationTags = {};
  const rows = [
    // 委派行：委派方 tag＝左相 duty tag；终态行：承办者 tag＝池中书（御史实弹 8/8 委派-终态相异同构）
    { seq: 40, kind: "task.created", agent_id: "ME", task_id: "t-d", session_tag: "session-tag-demo", payload: { to: "X" } },
    { seq: 41, kind: "task.completed", agent_id: "X", task_id: "t-d", session_tag: "池中书", payload: { delegator: "ME" } },
    // created 行不在本批（增量扫描常态）——映射未及＝空串不标，**不回落终态行**（回落即 P1-甲 复辟）
    { seq: 42, kind: "task.completed", agent_id: "Y", task_id: "t-orphan", session_tag: "session-tag-demo", payload: { delegator: "ME" } },
  ];
  const out = selectCandidates({ events: rows, agentId: "ME", lastSeq: 39, injectedTaskIds: new Set(), delegationTags });
  const d = out.candidates.find((c) => c.taskId === "t-d" && c.report === true);
  const orphan = out.candidates.find((c) => c.taskId === "t-orphan" && c.report === true);
  assert.equal(d?.session_tag, "session-tag-demo", "行源＝created 行委派方 tag（非终态行承办者 tag「池中书」）");
  // 0.7.x P-s3 批（2026-11-23 #4）契约变更：映射值 string→{tag, sessionId} 双字段（原 string 断言随之改写）
  assert.deepEqual(delegationTags["t-d"], { tag: "session-tag-demo", sessionId: "" }, "映射归档双字段（tag 服务标注、sessionId 服务路由直达）");
  assert.equal(orphan?.session_tag, "", "映射未及＝空串不标（不回落终态行——行源变异 M4 钉此）");
});

test("selectCandidates 回报候选随行委派方 session_id（P-s3 路由消费：created 行双字段归档＋旧 string 形状兼容）", async () => {
  const { selectCandidates } = await import("../src/index.js");
  // 新形状：created 行 session_id 随 session_tag 一并归档 → 回报候选 session_id 真据随行（路由直达用）
  const tags1 = {};
  const rows1 = [
    { seq: 50, kind: "task.created", agent_id: "ME", task_id: "t-a", session_tag: "session-tag-demo", session_id: "session-bafda356", payload: { to: "X" } },
    { seq: 51, kind: "task.completed", agent_id: "X", task_id: "t-a", session_tag: "池中书", session_id: "session-xxxxxx", payload: { delegator: "ME" } },
  ];
  const out1 = selectCandidates({ events: rows1, agentId: "ME", lastSeq: 49, injectedTaskIds: new Set(), delegationTags: tags1 });
  const rep1 = out1.candidates.find((c) => c.taskId === "t-a" && c.report === true);
  assert.equal(rep1?.session_id, "session-bafda356", "随行 session_id＝created 行委派方会话（非终态行承办者 session）");
  assert.deepEqual(tags1["t-a"], { tag: "session-tag-demo", sessionId: "session-bafda356" }, "双字段归档");
  // 旧 string 形状（桥运行中升级窗口的 runtime 残留）：取 tag、sessionId 空——不炸不猜
  const tags2 = { "t-b": "session-tag-demo" };
  const rows2 = [
    { seq: 52, kind: "task.completed", agent_id: "Y", task_id: "t-b", session_tag: "session-tag-demo", payload: { delegator: "ME" } },
  ];
  const out2 = selectCandidates({ events: rows2, agentId: "ME", lastSeq: 51, injectedTaskIds: new Set(), delegationTags: tags2 });
  const rep2 = out2.candidates.find((c) => c.taskId === "t-b" && c.report === true);
  assert.equal(rep2?.session_tag, "session-tag-demo", "旧 string 映射取 tag（标注层不受升级影响）");
  assert.equal(rep2?.session_id, "", "旧 string 映射无 sessionId＝空串（路由回落 duty 表，宁缺毋错）");
});
