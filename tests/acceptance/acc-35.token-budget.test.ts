// acc-35.token-budget.test.ts — 预算表制度化（2026-11-23 常政圈选「预算表制度化」＝token P1-5）：
// 典型场景（点卯×2＋委派＋认领＋进度＋完成）下 DT/SK 字节断言入回归门——防 digest 面蠕变
// （token-savings 评估：digest 面是随工具响应逐次下发的持续失血点；P0 封顶管条数，本表管单条字节）。
// 锚值＝保守上限（防蠕变非掐秒表；结构新增字段时按本表重新评估，超限须在检单里显式报预算理由）。
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setupAccEnv, cleanupAccEnv, T0, type AccEnv } from "./helpers.js";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

let env: AccEnv;

beforeEach(() => {
  env = setupAccEnv([
    { id: "A", ide: "claude-code", token: "tok-A" },
    { id: "B", ide: "zcode", token: "tok-B" },
  ]);
  env.rt.principals.issued = [
    { ide: "claude-code", name: "bus-dsh", token: "tok-A", agent_id: "A", at: new Date(T0).toISOString() },
    { ide: "zcode", name: "bus-zcode", token: "tok-B", agent_id: "B", at: new Date(T0).toISOString() },
  ];
  env.rt.savePrincipals();
  fs.writeFileSync(
    path.join(env.home, "seats.json"),
    JSON.stringify({
      schema_version: 1,
      seats: [
        { seat: "参议", seal: "bus-dsh", duty: ["sort"], review: "L1-lead", resident: true },
        { seat: "中书", seal: "bus-zcode", duty: ["entry", "draft"], review: "none", resident: true },
      ],
      vacated: [],
    }),
    "utf8",
  );
  const A = env.principal("A");
  const B = env.principal("B");
  env.rt.join(A, env.ws("ws1"));
  env.rt.join(B, env.ws("ws1"));
});

afterEach(() => cleanupAccEnv(env));

test("预算门：典型单任务场景 DT ≤2048B、SK ≤1024B（防 digest 面蠕变——token P1-5）", () => {
  const A = env.principal("A");
  const B = env.principal("B");
  const cA = env.rt.opCheckin(A, { seat: "参议", session_id: "sess-a" });
  const cB = env.rt.opCheckin(B, { seat: "中书", session_id: "sess-b" });
  const d = env.rt.opDelegate(A, {
    to: "B",
    intent: "预算探针：一条中等长度意图描述，带上下文若干（约四十字，模拟真实派单书密度）",
    workspace_root: env.ws("ws1"),
    as_tag: cA.tag,
    review_tier: "L1",
  });
  // SK 取径：claim/complete 等操作返回的 state_digest 就是 buildSK 产物（bus.ts 各 op 同源）；
  // DT 取径：opStatus 返回的 state_digest 是 DetailDigest。两载体分层断言。
  const claimRet = env.rt.opClaim(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), as_tag: cB.tag, lease_ms: 3_600_000 });
  env.rt.opProgress(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), as_tag: cB.tag, summary: "半程汇报：前置检查完成" });
  const receipt = path.join(env.ws("ws1"), "out.md"); // SX-01：result_ref 须在工作区内（原 env.home 越界）
  fs.writeFileSync(receipt, "回执", "utf8");
  const completeRet = env.rt.opComplete(B, { task_id: d.task_id, workspace_root: env.ws("ws1"), as_tag: cB.tag, result_ref: receipt, summary: "收据一句" });
  const st = env.rt.opStatus(A, { workspace_root: env.ws("ws1") });

  const dtBytes = Buffer.byteLength(JSON.stringify(st.state_digest), "utf8");
  const skBytes = Buffer.byteLength(JSON.stringify(completeRet.state_digest ?? claimRet.state_digest), "utf8");
  assert.ok(dtBytes <= 2048, `DT state_digest ≤2048B（实测 ${dtBytes}B——超限=新字段蠕变，检单须报预算理由）`);
  assert.ok(skBytes <= 1024, `SK state_digest（操作返回随附）≤1024B（实测 ${skBytes}B——SK 随每次工具响应下发，比 DT 更大的失血点）`);
});

test("预算门：stall_warnings 触发文案单条 ≤300B（告警是兜底信号不是长文）", () => {
  const A = env.principal("A");
  const B = env.principal("B");
  env.rt.opCheckin(A, { seat: "参议", session_id: "sess-a2" });
  env.rt.opCheckin(B, { seat: "中书", session_id: "sess-b2" });
  const d = env.rt.opDelegate(A, { to: "B", intent: "停滞告警预算验证", workspace_root: env.ws("ws1"), review_tier: "L1" });
  // 手压 created/last_activity 20 分钟（>unclaimedAlarmMs 10min）→ DT stall_warnings 触发
  const key = env.ws("ws1").replaceAll("\\", "/").toLowerCase();
  const w = env.rt.ws.get(key)!;
  const t = w.tasks.get(d.task_id)!;
  t.created_at = new Date(T0 - 20 * 60000).toISOString();
  t.last_activity_ms = T0 - 20 * 60000;
  const st = env.rt.opStatus(B, { workspace_root: env.ws("ws1") });
  const stall = st.state_digest.stall_warnings ?? [];
  assert.equal(stall.length, 1, "告警触发");
  for (const s of stall) assert.ok(Buffer.byteLength(s, "utf8") <= 300, `告警单条 ≤300B（实测 ${Buffer.byteLength(s, "utf8")}B）`);
});

// ── 每轮必读文字体量闸（T3 判读卷⑤落地，2026-11-25 清账批）────────────────
// 「模型看得见的文字」是唤醒开销的乘数项——每会话每轮都读。锚值＝2026-11-25 实测
// （AGENTS-fragment 1508B／tools.ts describe 45 处 1886 字符），保守上限防蠕变非掐秒表；
// SKILL.md 用户级不入仓（P1-4 已分层瘦身 30.6→13.8KB），不入此门。
// （2026-11-30 ②条补判读条文〔t-0372 御史误判「非定向本席」候裁甲案〕→1652B，常政裁·条文变更）
test("体量闸：AGENTS-fragment ≤1800B（每轮必读注入面，实测 1652B）", () => {
  const p = path.join(repoRoot, "server", "templates", "AGENTS-fragment.md");
  const bytes = fs.statSync(p).size;
  assert.ok(bytes <= 1800, `AGENTS-fragment ≤1800B（实测 ${bytes}B——涨了须检单显式报预算理由）`);
});

test("体量闸·条文在场：②条 ready 单判读守则不可精简掉（t-0372 御史误判「非定向本席」甲案条文，2026-11-30 常政裁）", () => {
  const p = path.join(repoRoot, "server", "templates", "AGENTS-fragment.md");
  const txt = fs.readFileSync(p, "utf8");
  assert.match(txt, /holding` 只列已认领单/, "②条须点明 holding 只列已认领单（ready 单不在其中）");
  assert.match(txt, /勿以 holding 空推断非定向本席/, "②条须有判读禁令原句（防未来瘦身误删）");
});

test("体量闸：tools.ts 工具描述总字符 ≤3700（zod describe()＋顶层 description 双口径合计＝工具清单恒载；实测 describe 1886＋description 1370＝3256）", () => {
  const src = fs.readFileSync(path.join(repoRoot, "server", "src", "tools.ts"), "utf8");
  // 双口径合计（左相互评 P2-2 实锚：首版只量 zod describe() 漏 11 个工具顶层 description＝量了一半）
  const zod = [...src.matchAll(/describe\("([^"]*)"\)/g)].reduce((a, m) => a + m[1].length, 0);
  const top = [...src.matchAll(/description: "([^"]*)"/g)].reduce((a, m) => a + m[1].length, 0);
  const chars = zod + top;
  assert.ok(chars <= 3700, `工具描述总字符 ≤3700（实测 zod ${zod}＋顶层 ${top}＝${chars}——涨了须检单显式报预算理由）`);
});
