// bus-panel.test.mjs — M4 面板心跳通道 · 隔离 fixture 机器验收
// 覆盖需求单 §5：A2 判定复用（桥 filter/scan 同源判定＋S1/S2/S3 抑制）/A3 门控/去重与水位/cue K1 指针/unresolved 不猜。
// 纪律：全部在 tmp 假 home＋tmp 工作区跑纯函数 runCheck（duty.workspace 指向真实 tmp 账本，hook 探针同款），
//       禁向真实账本造事件。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
// 条件 skip（acc-16 P2-c 先例，B 收口 2026-11-30）：server.mjs 依赖 zod——开源快照不带
// node_modules，缺依赖时整件 skip 可见而非红（现役有依赖照常真跑，行为不变）。
let runCheck, buildCliSpawn, cliWake, buildBellPrompt, DEFAULT_INJECT_MODE;
try {
  ({ runCheck, buildCliSpawn, cliWake, buildBellPrompt, DEFAULT_INJECT_MODE } = await import("../panel/server/server.mjs"));
} catch (e) {
  if (String(e?.message ?? e).includes("Cannot find package")) {
    console.log("◌ SKIP  bus-panel 机器验收：zod 未安装（开源快照态属预期；npm install 后恢复真跑）");
    process.exit(0);
  }
  throw e;
}

let pass = 0, fail = 0;
const results = [];
function check(name, ok, detail) {
  const line = `${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  —— " + detail}`;
  results.push(line);
  console.log("  " + line);
  if (ok) pass += 1; else fail += 1;
}

const ME = "zc-demo";
const CUE_TPL = "【总线唤醒】cue(seq {since}→{seq}, root={root})";

function mkFixture({ ledgerRows = [], dutyWorkspaceLabel, roster = true } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "bus-panel-fx-"));
  const ws = path.join(home, "ws");
  fs.mkdirSync(path.join(ws, ".agent-bus", "events"), { recursive: true });
  const wsNorm = ws.replace(/\\/g, "/");
  const dutyWs = dutyWorkspaceLabel ?? wsNorm; // 必须指向真实账本目录（变体仅大小写/斜杠/尾斜杠，Windows FS 归一）
  fs.writeFileSync(path.join(home, "duty.json"), JSON.stringify({
    schema_version: 1,
    duty: [
      { agent_id: ME, session_id: "sess_fixture-0000", workspace: dutyWs, seal: "bus-zcode" },
      { agent_id: "dsh-demo", session_id: "session-dsh-x", workspace: "d:/other/ws", seal: "bus-dsh" },
    ],
    superseded: [],
  }));
  if (roster) {
    fs.writeFileSync(path.join(home, "seats.json"), JSON.stringify({
      schema_version: 1, seats: [{ agent_id: ME }, { agent_id: "dsh-demo" }, { agent_id: "kimi-demo" }], vacated: [],
    }));
    fs.writeFileSync(path.join(home, "principals.json"), JSON.stringify({
      schema_version: 1, principals: [{ agent_id: ME, cursor: 0, joined: true }], issued: [],
    }));
  }
  const lines = [];
  for (const spec of ledgerRows) {
    if (spec.externalBody !== undefined) {
      lines.push(JSON.stringify({ ...spec.row, payload_ref: spec.ref }));
      fs.writeFileSync(path.join(ws, ".agent-bus", spec.ref.replace(/\\/g, "/")), JSON.stringify(spec.externalBody));
    } else lines.push(JSON.stringify(spec.row));
  }
  fs.writeFileSync(path.join(ws, ".agent-bus", "events.jsonl"), lines.map((l) => l + "\n").join(""));
  return { home, ws, wsNorm };
}

// mySid：批 2b 会话级闸的注入点（生产路径由 resolveMySid 按 PID 反查宿主日志；测试直接给）。
// 缺省空串＝退化路径（行为与 0.7.8 一致，工作区级判据）——既有用例全部走这条，不需改。
const run = (fx, { projectDir, state = { lastSeq: 0, sent: {}, log: [] }, now, mySid } = {}) =>
  runCheck({ busHome: fx.home, projectDir: projectDir ?? fx.wsNorm, state, cueTemplate: CUE_TPL, now, ...(typeof mySid === "string" ? { mySid } : {}) });

const created = (seq, { agentId = "dsh-demo", to = ME, taskId, intent } = {}) =>
  ({ row: { seq, kind: "task.created", agent_id: agentId, task_id: taskId ?? `t-${seq}`, payload: { to, ...(intent ? { intent } : {}) } } });

// ---------- G1/G2 门控 ----------
{
  const fx = mkFixture();
  const r = run(fx);
  check("G1 正印工作区 → match=true 可投路径", r.gate.match === true && r.gate.dutySid === "sess_fixture-0000" && r.canAutoSend === false,
    JSON.stringify(r.gate));
  const r2 = run(fx, { projectDir: "d:/elsewhere/proj" });
  check("G2 非当值工作区 → match=false 不投（A3）", r2.gate.match === false && r2.canAutoSend === false && r2.hits.length === 0,
    JSON.stringify(r2.gate));
}

// ---------- H1 定向命中＋cue K1 ----------
{
  const fx = mkFixture({ ledgerRows: [created(10, { taskId: "t-hit", intent: "绝密正文SECRET-BODY-XYZ" })] });
  const r = run(fx);
  const ok = r.canAutoSend === true && r.hits.length === 1 && r.hits[0].taskId === "t-hit";
  check("H1 定向 created（inline payload.to=本席）→ 命中", ok, JSON.stringify(r.stats));
  check("C1 cue 含 root 与 seq 且不含任务正文（K1）", r.cue.includes("/ws") && /seq 10→10/.test(r.cue) && !r.cue.includes("SECRET-BODY-XYZ"),
    r.cue);
}

// ---------- H2 外置 payload hydrate ----------
{
  const fx = mkFixture({ ledgerRows: [
    { row: { seq: 11, kind: "task.created", agent_id: "dsh-demo", task_id: "t-ext", payload_ref: "events\\e11.json" }, ref: "events\\e11.json", externalBody: { to: ME } },
  ] });
  const r = run(fx);
  check("H2 payload_ref 外置行 hydrate 后命中", r.canAutoSend === true && r.hits[0]?.taskId === "t-ext", JSON.stringify(r.stats));
}

// ---------- H3/H4 三重抑制 ----------
{
  const fx = mkFixture({ ledgerRows: [
    created(12, { agentId: ME, to: "dsh-demo", taskId: "t-self" }),   // S1 自产
    created(13, { to: "dsh-demo", taskId: "t-other" }),               // S3 他席
    { row: { seq: 14, kind: "task.progress", agent_id: "dsh-demo", task_id: "t-p" } }, // 非单
    created(15, { agentId: "cursor-ghost", taskId: "t-g" }),          // S2 幽灵创建方
  ] });
  const r = run(fx);
  check("H3 S1 自产/S2 幽灵/S3 他席/非单 全抑制", r.canAutoSend === false && r.stats.self === 1 && r.stats.ghost === 1 && r.stats.other === 1 && r.stats.hit === 0,
    JSON.stringify(r.stats));
}

// ---------- D1 已认领剔除 ----------
{
  const fx = mkFixture({ ledgerRows: [
    created(20, { taskId: "t-claimed" }),
    { row: { seq: 21, kind: "task.claimed", agent_id: ME, task_id: "t-claimed" } },
  ] });
  const r = run(fx);
  check("D1 created 后已 claimed → 不投（已办剔除）", r.canAutoSend === false && (r.stats.done ?? 0) >= 1, JSON.stringify(r.stats));
}

// ---------- D2 已投过剔除（ack 记账） ----------
{
  const fx = mkFixture({ ledgerRows: [created(22, { taskId: "t-sent" })] });
  const r = run(fx, { state: { lastSeq: 0, sent: { "t-sent": { seq: 22, at: "now" } }, log: [] } });
  check("D2 已投过（sent 记账）→ 不重投", r.canAutoSend === false, JSON.stringify(r.stats));
}

// ---------- D3 门铃节流＋重报（尾款1：确认框不叠框） ----------
{
  const fx = mkFixture({ ledgerRows: [created(30, { taskId: "t-water" })] });
  const state = { lastSeq: 0, sent: {}, log: [] };
  const r1 = run(fx, { state, now: 1000 });   // 命中，按铃
  const r2 = run(fx, { state, now: 30000 });  // 90s 内 → 节流不重报
  const r3 = run(fx, { state, now: 200000 }); // 节流窗过 → 重报
  state.sent["t-water"] = { seq: 30, at: "now" }; // ack
  const r4 = run(fx, { state, now: 300000 }); // ack 后 → 清零＋水位越过
  check("D3 门铃节流：命中按铃→90s 内节流→窗外重报→ack 清零",
    r1.canAutoSend === true && r2.canAutoSend === false && r2.throttled === true &&
    r3.canAutoSend === true && r4.canAutoSend === false && state.lastSeq === 30,
    `r1=${r1.canAutoSend} r2=${r2.canAutoSend}/${r2.throttled} r3=${r3.canAutoSend} r4=${r4.canAutoSend} lastSeq=${state.lastSeq}`);
}

// ---------- M1 多命中合并单 cue ----------
{
  const fx = mkFixture({ ledgerRows: [created(40, { taskId: "t-m1" }), created(41, { taskId: "t-m2" })] });
  const r = run(fx);
  check("M1 两命中合并一条 cue 覆盖全区间", r.hits.length === 2 && /seq 40→41/.test(r.cue), r.cue);
}

// ---------- U1 unresolved 不猜 ----------
{
  const fx = mkFixture({ ledgerRows: [
    { row: { seq: 50, kind: "task.created", agent_id: "dsh-demo", task_id: "t-lost", payload_ref: "events\\e-missing.json" } },
  ] });
  const r = run(fx);
  check("U1 外置缺失 → unresolved 不猜不投", r.canAutoSend === false && r.stats.unresolved === 1, JSON.stringify(r.stats));
}

// ---------- E1 终态 expired 剔除 ----------
{
  const fx = mkFixture({ ledgerRows: [
    created(60, { taskId: "t-exp" }),
    { row: { seq: 61, kind: "task.expired", agent_id: "system", task_id: "t-exp" } },
  ] });
  const r = run(fx);
  check("E1 expired 终态 → 不投", r.canAutoSend === false, JSON.stringify(r.stats));
}

// ---------- N1 workspace 大小写/斜杠/尾斜杠归一（Windows FS） ----------
{
  const fx = mkFixture({ ledgerRows: [created(70, { taskId: "t-n1" })] });
  // 用真实路径的变体：全小写＋尾斜杠（Windows FS 大小写不敏感可读账本；normWs 归一门控）
  const variant = fx.wsNorm.toLowerCase() + "/";
  const r = run(fx, { projectDir: variant });
  check("N1 projectDir 变体（大小写/尾斜杠）归一匹配", r.gate.match === true, JSON.stringify(r.gate));
}

// ---------- S1 CLI 推启动组装（Z2 同款 args＋两枚 provider env 必注入） ----------
{
  const spec = buildCliSpawn({
    nodePath: "node",
    cliPath: "<Zcode 安装目录>/resources/glm/zcode.cjs",
    sid: "sess_x",
    cue: "【总线唤醒】cue(seq 1→2, root=d:/ws)",
    envBuiltin: "builtin.json",
    envPersonal: "personal.json",
    cwd: "d:/ws",
  });
  check("S1 command=node＋args0=cli＋Z2 buildZcodeArgs 同源（--resume/--prompt/--mode/--json）",
    spec.command === "node" && spec.args[0] === "<Zcode 安装目录>/resources/glm/zcode.cjs" &&
    spec.args.includes("--resume") && spec.args.includes("sess_x") &&
    spec.args.includes("--prompt") && spec.args.includes("【总线唤醒】cue(seq 1→2, root=d:/ws)") &&
    spec.args.includes("--mode") && spec.args.includes("--json"),
    JSON.stringify(spec.args));
  check("S2 env 两枚 provider 配置注入", spec.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE === "builtin.json" &&
    spec.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE === "personal.json", JSON.stringify({b: spec.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE, p: spec.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE}));
  check("S3 cwd＝当值工作区（CLI 按 cwd 解析会话索引）", spec.cwd === "d:/ws", spec.cwd);
}

// ---------- S4/S5/S6 cliWake verdict 形状（L1 t-0099 §2：classify 对象→字符串归一，失败分诊不可废） ----------
{
  // 假 CLI：打印 Session not found 并 exit 1（模拟会话死）
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "bus-panel-cli-"));
  const fakeCli = path.join(home, "fake-cli.cjs");
  fs.writeFileSync(fakeCli, 'console.error("Error: Session not found: sess_x (traceId: t)"); process.exit(1);');
  const v1 = await cliWake({
    nodePath: "node", cliPath: fakeCli, sid: "sess_x", cue: "cue",
    envBuiltin: "b", envPersonal: "p", cwd: home, graceMs: 1200,
  });
  check("S4 cliWake 窗内退出分类→字符串 session-not-found（非对象）", v1 === "session-not-found", JSON.stringify(v1));

  // 假 CLI：立即 exit 0（模拟成功收尾）
  fs.writeFileSync(fakeCli, "process.exit(0);");
  const v2 = await cliWake({
    nodePath: "node", cliPath: fakeCli, sid: "sess_y", cue: "cue",
    envBuiltin: "b", envPersonal: "p", cwd: home, graceMs: 1200,
  });
  check("S5 cliWake 窗内 exit 0→字符串 spawned", v2 === "spawned", JSON.stringify(v2));

  // 假 CLI：挂住不退（模拟真实注入轮分钟级）→ 宽限窗判定 spawned
  fs.writeFileSync(fakeCli, "setTimeout(()=>{}, 60000);");
  const v3 = await cliWake({
    nodePath: "node", cliPath: fakeCli, sid: "sess_z", cue: "cue",
    envBuiltin: "b", envPersonal: "p", cwd: home, graceMs: 800,
  });
  check("S6 cliWake 仍在跑→宽限窗判 spawned（硬编码字符串不经 classify；还原法改 finish(v) 不红属预期——本例护的是成功路径，非 §2 失败分诊）", v3 === "spawned", JSON.stringify(v3));
}

// ---------- S7 哑弹门铃 prompt（M4 v3：哑弹轮只按门铃不碰任务） ----------
{
  const cue = "【总线唤醒】本席位有定向新事件（seq 5→9）。固定剧本：①bus_status…";
  const bp = buildBellPrompt(cue, 5);
  check("S7 门铃 prompt 含 CronCreate 参数＋cue 完整内嵌＋禁处理任务",
    bp.includes("CronCreate") && bp.includes("delayMinutes: 1") && bp.includes("recurring: false") &&
    bp.includes(JSON.stringify(cue).slice(1, -1).slice(0, 20)) && bp.includes("不要 bus_status"),
    bp.slice(0, 200));
}

// ---------- T-0122 完成回报唤醒端到端（假接线修复：completed delegator=me → 按铃）----------
// t-0116 筛选层/t-0117 投递层同构病第三犯（触发层）的回归锁：必须喂真实 completed 行（payload 外置）
// 穿到按铃动作断言，不许只测 classify 输出。
{
  const fx = mkFixture({ ledgerRows: [
    { row: { seq: 11, kind: "task.completed", agent_id: "dsh-demo", task_id: "t-rep", payload_ref: "events\\e11.json" },
      ref: "events\\e11.json",
      externalBody: { delegator: ME, delegatee: "dsh-demo", summary: "取证结论：症状未复现" } },
  ] });
  const r = run(fx);
  check("T-0122 纯回报：completed delegator=me → 按铃，cue 含【总线回报】＋单号＋收据摘要",
    r.canAutoSend === true && typeof r.cue === "string" && r.cue.includes("总线回报") &&
    r.cue.includes("t-rep") && r.cue.includes("未复现") && typeof r.reportCue === "string",
    JSON.stringify({ canAutoSend: r.canAutoSend, cue: (r.cue || "").slice(0, 160) }));
  check("T-0122 hits 含 completed 行（水位停在命中前等 ack）", r.hits.some((h) => h.taskId === "t-rep"),
    JSON.stringify(r.hits));
}
{
  const fx = mkFixture({ ledgerRows: [
    created(10, { taskId: "t-hit", intent: "新定向单" }),
    { row: { seq: 11, kind: "task.completed", agent_id: "dsh-demo", task_id: "t-dep", payload_ref: "events\\e11.json" },
      ref: "events\\e11.json",
      externalBody: { delegator: ME, delegatee: "dsh-demo", summary: "交卷" } },
  ] });
  const r = run(fx);
  check("T-0122 混合：新任务命中＋回报并存 → cue 两段齐（模板段＋回报段），hits 双单在列",
    r.canAutoSend === true && r.cue.includes("总线唤醒") && r.cue.includes("总线回报") &&
    r.hits.some((h) => h.taskId === "t-hit") && r.hits.some((h) => h.taskId === "t-dep"),
    JSON.stringify({ cue: (r.cue || "").slice(0, 200), hits: r.hits }));
}
{
  const fx = mkFixture({ ledgerRows: [
    { row: { seq: 11, kind: "task.completed", agent_id: "dsh-demo", task_id: "t-x", payload_ref: "events\\e11.json" },
      ref: "events\\e11.json",
      externalBody: { delegator: "kimi-demo", delegatee: "dsh-demo", summary: "别人的单" } },
  ] });
  const r = run(fx);
  check("T-0122 对照：delegator=别人 → 只计 done 不按铃（不误报）",
    r.canAutoSend === false && r.cue === null && r.stats.done === 1,
    JSON.stringify({ canAutoSend: r.canAutoSend, stats: r.stats }));
}

// ---------- t-0157 批：回报行过 sent gate（重放病灶修＋游标解楔）----------
{
  const fx = mkFixture({ ledgerRows: [
    { row: { seq: 20, kind: "task.completed", agent_id: "dsh-demo", task_id: "t-old", payload: { delegator: ME, summary: "旧收据" } } },
  ] });
  // 【批 2b 修订 · 左相 t-0355】原夹具写 `sent: { "t-old": ... }`——裸 task_id 键，正是拟案 §1.2 的堵点②：
  // 面板投过**建单提醒**后，同一单的**终态回报**行被同一键静默吞掉。该用例想护的是「已投回报不重放」，
  // 但在旧键空间里「建单键」与「回报键」不可区分，护法本身即病灶。批 2b 分桶后按新键位改写，语义不变；
  // 「建单键不吞回报键」另立专门用例（见下 B2B-②）。
  // 已投回报（report 桶有账）→ gate=skip：不再重入发送窗，水位越过（游标不楔死）。
  const state = { lastSeq: 0, sent: { "t-old|report": { seq: 20, at: "2026-01-01T00:00:00.000Z", via: "cli" } }, log: [] };
  const r = run(fx, { state });
  check("t-0157 已投回报不重放（sent gate 适门回报行）",
    r.canAutoSend === false && (r.hits?.length ?? 0) === 0 && r.cue === null,
    JSON.stringify({ canAutoSend: r.canAutoSend, hits: r.hits, stats: r.stats }));
  check("t-0157 水位越过已投回报（游标解楔）", state.lastSeq === 20, `lastSeq=${state.lastSeq}`);
}
{
  // 对照：未投回报（sent 无账）→ 照产报告候选（不误伤）
  const fx = mkFixture({ ledgerRows: [
    { row: { seq: 21, kind: "task.completed", agent_id: "dsh-demo", task_id: "t-fresh", payload: { delegator: ME, summary: "新收据" } } },
  ] });
  const r = run(fx, { state: { lastSeq: 0, sent: {}, log: [] } });
  check("t-0157 对照：未投回报照按铃（不误伤）",
    r.canAutoSend === true && typeof r.reportCue === "string" && r.reportCue.includes("t-fresh"),
    JSON.stringify({ reportCue: (r.reportCue || "").slice(0, 120), stats: r.stats }));
}

// ---------- 批 2b（左相 t-0355）：sent 桶分离 / 会话级自产闸 / 同账去重复扫描 ----------
{
  // B2B-①（拟案 §1.2 堵点②）：建单键不吞回报键——面板投过建单提醒后，该单终态回报仍须按铃。
  // 这是旧码的真 bug：`sent[task_id]` 一个键同时代表「建单已投」与「回报已投」，前者必吞后者。
  const fx = mkFixture({ ledgerRows: [
    { row: { seq: 30, kind: "task.completed", agent_id: "dsh-demo", task_id: "t-both", payload: { delegator: ME, summary: "收据" } } },
  ] });
  const state = { lastSeq: 0, sent: { "t-both": { seq: 10, at: "2026-01-01T00:00:00.000Z", via: "cli" } }, log: [] };
  const r = run(fx, { state });
  check("B2B-① 建单键（裸 task_id）不吞同单回报键 → 回报照按铃",
    r.canAutoSend === true && typeof r.reportCue === "string" && r.reportCue.includes("t-both"),
    JSON.stringify({ canAutoSend: r.canAutoSend, reportCue: (r.reportCue || "").slice(0, 100), stats: r.stats }));
}
{
  // B2B-①对照：旧裸键仍按 created 桶解释（历史 sent 全部是建单打铃）——建单行照旧被挡
  const fx = mkFixture({ ledgerRows: [
    { row: { seq: 31, kind: "task.created", agent_id: "zc-demo", task_id: "t-legacy", payload: { to: ME } } },
  ] });
  const state = { lastSeq: 0, sent: { "t-legacy": { seq: 31, at: "2026-01-01T00:00:00.000Z", via: "cli" } }, log: [] };
  const r = run(fx, { state });
  check("B2B-①对照 旧裸键按 created 桶兼容 → 已投建单不重投",
    r.canAutoSend === false && (r.hits?.length ?? 0) === 0,
    JSON.stringify({ canAutoSend: r.canAutoSend, hits: r.hits, stats: r.stats }));
}

// ---------- 批 2b 会话级闸（拟案 §2.1 堵点①）：同机自派链的第一跳 ----------
{
  // B2B-②（§1.1 实测 self:1）：链主自派给**本机另一会话**——旧码按 agent 判把整条当「自产」丢掉。
  // 有 sid 时，to_sid 指向兄弟会话 ⇒ 本会话不抢（skip），不是 self。
  const fx = mkFixture({ ledgerRows: [ created(40, { agentId: ME, to: ME, taskId: "t-sib" }) ] });
  // created() 只带 payload.to，补 to_sid 指向兄弟会话
  const evFile = path.join(fx.ws, ".agent-bus", "events.jsonl");
  const rows = fs.readFileSync(evFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  rows[0].payload.to_sid = "session-brother-9999";
  fs.writeFileSync(evFile, rows.map((r) => JSON.stringify(r) + "\n").join(""));
  const r = run(fx, { mySid: "session-me-1111" });
  check("B2B-② to_sid=兄弟会话 + 本会话有 sid → 不投、不计 self（旧码 self:1）",
    r.canAutoSend === false && r.stats.self === 0,
    JSON.stringify({ canAutoSend: r.canAutoSend, stats: r.stats, gate: r.gate.mySid }));
}
{
  // B2B-②对照：to_sid 指向**本会话** ⇒ 是发给我的，照投
  const fx = mkFixture({ ledgerRows: [ created(41, { agentId: ME, to: ME, taskId: "t-selfsim" }) ] });
  const evFile = path.join(fx.ws, ".agent-bus", "events.jsonl");
  const rows = fs.readFileSync(evFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  rows[0].payload.to_sid = "session-me-1111";
  fs.writeFileSync(evFile, rows.map((r) => JSON.stringify(r) + "\n").join(""));
  const r = run(fx, { mySid: "session-me-1111" });
  // ⚠ 语义校正（写用例时想错一次，如实记）：to_sid=本会话 且 agent=me 的单，是**我自己派给自己的**——
  // 本会话当然不该被自己叫醒（没有任何新信息）。它仍归 self，不是 hit。旧码在这里也是 self，行为不变。
  // 真正的「会话级解封」价值在 B2B-②：旧码把**发给兄弟会话**的单也误判成 self 丢掉；现在是 skip（不抢但也不误报）。
  check("B2B-②对照 to_sid=本会话 + agent=me → 仍判 self（自己派给自己，不叫醒自己）",
    r.canAutoSend === false && r.stats.self === 1,
    JSON.stringify({ canAutoSend: r.canAutoSend, hits: r.hits, stats: r.stats }));
}
{
  // B2B-③ 退化路径：mySid 为空（宿主日志解析不到）⇒ 行为与 0.7.8 完全一致（agent 自产仍判 self）
  const fx = mkFixture({ ledgerRows: [ created(42, { agentId: ME, to: ME, taskId: "t-degrade" }) ] });
  const r = run(fx, { mySid: "" });
  check("B2B-③ 无 sid 退化路径 → agent 自产仍判 self（行为不更坏）",
    r.canAutoSend === false && r.stats.self === 1,
    JSON.stringify({ canAutoSend: r.canAutoSend, stats: r.stats }));
}

// ---------- 批 2b 3b（拟案 §1.3 附带缺陷）：同 ws 两条 duty 条目 → hits 不翻倍 ----------
{
  // 旧码 for (const e of entries) 对本会话账扫两遍（两条同 ws 条目各一遍），同一 seq 计两次命中。
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "bus-panel-fx-dup-"));
  const ws = path.join(home, "ws").replace(/\\/g, "/");
  fs.mkdirSync(path.join(ws, ".agent-bus", "events"), { recursive: true });
  fs.writeFileSync(path.join(home, "duty.json"), JSON.stringify({
    schema_version: 1,
    duty: [
      { agent_id: ME, session_id: "sess_a", workspace: ws, seal: "bus-zcode" },
      { agent_id: ME, session_id: "sess_b", workspace: ws, seal: "bus-zcode" },
    ],
    superseded: [],
  }));
  fs.writeFileSync(path.join(home, "seats.json"), JSON.stringify({ schema_version: 1, seats: [{ agent_id: ME }, { agent_id: "dsh-demo" }], vacated: [] }));
  fs.writeFileSync(path.join(home, "principals.json"), JSON.stringify({ schema_version: 1, principals: [{ agent_id: ME, cursor: 0, joined: true }], issued: [] }));
  fs.writeFileSync(path.join(ws, ".agent-bus", "events.jsonl"),
    JSON.stringify({ seq: 10, kind: "task.created", agent_id: "dsh-demo", task_id: "t-dup", payload: { to: ME } }) + "\n");
  const r = runCheck({ busHome: home, projectDir: ws, state: { lastSeq: 0, sent: {}, log: [] }, cueTemplate: CUE_TPL });
  check("B2B-④ 同 ws 两条 duty 条目 → hits 不翻倍（旧码 2，现 1）",
    (r.hits ?? []).length === 1 && r.stats.hit === 1,
    JSON.stringify({ hits: r.hits, stats: r.stats }));
}

// ---------- 发布三环契约（拟案 §5.2 建议的断言：此前涨版无任何强制校验）----------
{
  // 已知限制 #14 教训在案：dsh 面板 a513ad0 涨了 package.json 却没写 CHANGELOG 条目，无人发现。
  // 本仓 zcode 面板同样没有「两处版本一致」的断言。此处补上，防同一处再错。
  const manifest = JSON.parse(fs.readFileSync(new URL("../.zcode-plugin/plugin.json", import.meta.url), "utf8"));
  const mkPath = new URL("../../marketplace.json", import.meta.url); // plugins/marketplace.json
  const market = JSON.parse(fs.readFileSync(mkPath, "utf8"));
  const entry = (market.plugins ?? []).find((p) => p.name === "bus-panel");
  check("发布环② plugin.json 与 marketplace.json 版本同涨",
    !!entry && entry.version === manifest.version,
    JSON.stringify({ pluginJson: manifest.version, marketplace: entry ? entry.version : null }));
}

// ---------- 0.7.5 widget 主通道切换：配置契约（default 与 server 兜底同源）----------
{
  // 护两端一致：plugin.json userConfig.busInjectMode.default（宿主 config 态）↔ server DEFAULT_INJECT_MODE
  // （env 落空串时的进程兜底）——任一单独漂移都会让「显式不配」的机器行为分叉（#2 批契约）。
  const manifest = JSON.parse(fs.readFileSync(new URL("../.zcode-plugin/plugin.json", import.meta.url), "utf8"));
  check("0.7.5 DEFAULT_INJECT_MODE=widget（主通道定案）", DEFAULT_INJECT_MODE === "widget", String(DEFAULT_INJECT_MODE));
  check("0.7.5 plugin.json default 与 server 兜底同源",
    manifest.userConfig?.busInjectMode?.default === DEFAULT_INJECT_MODE,
    JSON.stringify({ manifest: manifest.userConfig?.busInjectMode?.default, server: DEFAULT_INJECT_MODE }));
  check("0.7.5 env 管道在：BUS_INJECT_MODE↔${user_config.busInjectMode}",
    manifest.mcpServers?.["bus-panel"]?.env?.BUS_INJECT_MODE === "${user_config.busInjectMode}",
    JSON.stringify(manifest.mcpServers?.["bus-panel"]?.env ?? {}));
}

// ---------- #5 扩全工作区（2026-11-23 圈选）：多账读面＋投递锚本会话账＋首见账只养水位 ----------
{
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "bus-panel-fx-multi-"));
  const wsOwn = path.join(home, "ws-own").replace(/\\/g, "/");
  const wsOther = path.join(home, "ws-other").replace(/\\/g, "/");
  for (const d of [wsOwn, wsOther]) fs.mkdirSync(path.join(d, ".agent-bus", "events"), { recursive: true });
  fs.writeFileSync(path.join(home, "duty.json"), JSON.stringify({
    schema_version: 1,
    duty: [
      { agent_id: ME, session_id: "sess_fixture-0000", workspace: wsOwn, seal: "bus-zcode" },
      { agent_id: ME, session_id: "sess_fixture-0000", workspace: wsOther, seal: "bus-zcode" },
      { agent_id: "dsh-demo", session_id: "session-dsh-x", workspace: "d:/other/ws", seal: "bus-dsh" },
    ],
    superseded: [],
  }));
  fs.writeFileSync(path.join(home, "seats.json"), JSON.stringify({ schema_version: 1, seats: [{ agent_id: ME }, { agent_id: "dsh-demo" }], vacated: [] }));
  fs.writeFileSync(path.join(home, "principals.json"), JSON.stringify({ schema_version: 1, principals: [{ agent_id: ME, cursor: 0, joined: true }], issued: [] }));
  const writeOwn = (rows) => fs.writeFileSync(path.join(wsOwn, ".agent-bus", "events.jsonl"), rows.map((r) => JSON.stringify(r) + "\n").join(""));
  const writeOther = (rows) => fs.writeFileSync(path.join(wsOther, ".agent-bus", "events.jsonl"), rows.map((r) => JSON.stringify(r) + "\n").join(""));
  const created = (seq, taskId) => ({ seq, kind: "task.created", agent_id: "dsh-demo", task_id: taskId, payload: { to: ME } });
  writeOwn([created(5, "t-own-5")]);
  writeOther([created(7, "t-other-7")]);

  const state = { lastSeq: 0, sent: {}, log: [] };
  const T0 = 1_800_000_000_000;
  const run = (now) => runCheck({ busHome: home, projectDir: wsOwn, state, cueTemplate: CUE_TPL, now });

  const r1 = run(T0);
  check("#5 首扫：本账照投＋他账只养水位不投（首见账 skipBacklog——防全史重放，桥 #6 同精神）",
    r1.canAutoSend === true && r1.hits.some((h) => h.taskId === "t-own-5") && !r1.hits.some((h) => h.taskId === "t-other-7")
      && (r1.stats?.backlog ?? -1) === 1 && r1.otherWs === undefined,
    JSON.stringify({ hits: r1.hits, stats: r1.stats, otherWs: r1.otherWs }));

  // 二轮（错开 90s 铃窗）：本账新单照投（已投单水位越过）；他账新单进展示面 otherWs
  writeOwn([created(5, "t-own-5"), created(6, "t-own-6")]);
  writeOther([created(7, "t-other-7"), created(8, "t-other-8")]);
  state.sent["t-own-5"] = { seq: 5, at: new Date().toISOString() };
  const r2 = run(T0 + 120_000);
  check("#5 二轮：本账新单照投（已投单水位越过）＋他账新单进展示面（水位已养不再 backlog）",
    r2.canAutoSend === true && r2.hits.some((h) => h.taskId === "t-own-6") && !r2.hits.some((h) => h.taskId === "t-own-5")
      && !r2.hits.some((h) => h.taskId === "t-other-8")
      && Array.isArray(r2.otherWs) && r2.otherWs.length === 1 && r2.otherWs[0].ws === wsOther && r2.otherWs[0].hit === 1
      && r2.otherWs[0].sid === "sess_fixture-0000"
      && (r2.stats?.backlog ?? -1) === 0,
    JSON.stringify({ hits: r2.hits, stats: r2.stats, otherWs: r2.otherWs }));
  check("#5 水位按账独立（本账停命中前 5、他账推进到 8）",
    state.ledgers?.[wsOwn.toLowerCase()]?.lastSeq === 5 && state.ledgers?.[wsOther.toLowerCase()]?.lastSeq === 8,
    JSON.stringify(state.ledgers));

  // 对照：仅他账命中（本账已全投）→ 不投（投递锚本会话账）但展示面可见
  state.sent["t-own-6"] = { seq: 6, at: new Date().toISOString() };
  writeOther([created(7, "t-other-7"), created(8, "t-other-8"), created(9, "t-other-9")]);
  const r3 = run(T0 + 240_000);
  check("#5 对照：仅他账命中 → 不投（投递锚本会话账）但展示面可见",
    r3.canAutoSend === false && r3.cue === null && Array.isArray(r3.otherWs) && r3.otherWs.length === 1 && r3.otherWs[0].hit === 1,
    JSON.stringify({ canAutoSend: r3.canAutoSend, otherWs: r3.otherWs }));
  fs.rmSync(home, { recursive: true, force: true });
}

// ---------- v0.7.8：回报 at-most-once（打铃即记账——宿主对 busy 会话「收下排队但应答超时」，
// 旧码把超时当未送达→90s 节流窗后重发→同一回报两条；t-0176/t-0177 重复哔哔实弹，常政令「现在修」）----------
{
  const fx = mkFixture({ ledgerRows: [
    { row: { seq: 30, kind: "task.completed", agent_id: "dsh-demo", task_id: "t-dup", payload: { delegator: ME, summary: "收据" } } },
  ] });
  const state = { lastSeq: 0, sent: {}, log: [] };
  const T = 1_800_000_000_000;
  const r1 = run(fx, { state, now: T });
  check("v0.7.8① 首轮打铃：回报照产＋reportedOnce 打铃即记账",
    r1.canAutoSend === true && r1.reportCue?.includes("t-dup") === true &&
    state.reportedOnce?.["t-dup"]?.seq === 30,
    JSON.stringify({ cue: (r1.reportCue || "").slice(0, 80), reportedOnce: state.reportedOnce }));
  const r2 = run(fx, { state, now: T + 91_000 }); // 过 90s 节流窗——若还在重报必现（旧码此处复产）
  check("v0.7.8② 过节流窗不重报：超时也不第二遍（重复哔哔根除）",
    r2.canAutoSend === false && (r2.hits?.length ?? 0) === 0 && r2.reportCue === undefined,
    JSON.stringify({ canAutoSend: r2.canAutoSend, hits: r2.hits, stats: r2.stats }));
  check("v0.7.8③ 水位越过已打铃回报（游标不楔死）",
    state.ledgers?.[Object.keys(state.ledgers)[0]]?.lastSeq === 30,
    JSON.stringify(state.ledgers));
}
{
  // 对照：节流轮不记账（打铃没发生就不标——候选原样留待下轮，节流不丢铃）
  const fx = mkFixture({ ledgerRows: [
    { row: { seq: 31, kind: "task.completed", agent_id: "dsh-demo", task_id: "t-thr", payload: { delegator: ME, summary: "节流对照" } } },
  ] });
  const state = { lastSeq: 0, sent: {}, bell: { lastAt: 1_800_000_000_000 }, log: [] };
  const T = 1_800_000_000_000;
  const r1 = run(fx, { state, now: T + 10_000 }); // 10s 后＝节流窗内
  check("v0.7.8④ 节流轮不记账：候选留待下轮（at-least-once 语义在节流面保留）",
    r1.throttled === true && !state.reportedOnce?.["t-thr"],
    JSON.stringify({ throttled: r1.throttled, reportedOnce: state.reportedOnce }));
  const r2 = run(fx, { state, now: T + 91_000 });
  check("v0.7.8⑤ 节流窗过后照产回报候选（被节流的不丢）",
    r2.canAutoSend === true && r2.reportCue?.includes("t-thr") === true,
    JSON.stringify({ cue: (r2.reportCue || "").slice(0, 80) }));
}

// ---------- 汇总 ----------
console.log("\n=== bus-panel.test ===");
for (const line of results) console.log("  " + line);
console.log(`\n总计 ${pass + fail}：PASS ${pass} / FAIL ${fail}`);
process.exit(fail === 0 ? 0 : 1);
