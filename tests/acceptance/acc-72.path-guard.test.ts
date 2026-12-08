// acc-72.path-guard.test.ts — SX-01 路径约束（方案卷 §五·SX-01 验收门，Phase 2 线 A①）
//
// 病灶（本文件**先证红**所锚）：context_ref／artifact_ref／result_ref 是客户端可控路径入参，
// 修前只有「存在性」检查、无任何根目录边界——越界引用、目录冒充、symlink 逃逸全部放行
// （既有 acc-1-8 等用例只验证「存在的文件能过」，无人验证「越界要拒」）。
//
// 分组：
//   ① 四类越界全拒（.. 逃逸／目录冒充／symlink 逃逸／工作区外绝对路径）＋ 工作区内合法文件过
//   ② 错误码 PATH_FORBIDDEN／NOT_A_FILE 已入 ERROR_CODES，且报错不回显宿主敏感路径细节
//   ③ 四站点（replay/progress/complete/doctor）共用同一 guard（结构锚，见 acc-72③）
//   ④ warn→enforce 两档（回滚面）：warn 只告警不拒
//   ⑤ 读侧 payload_ref 约束在 <ws>/.agent-bus/ 内，且与插件 scan.js 同一判据（矢量表双向一致）
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupAccEnv, cleanupAccEnv, type AccEnv } from "./helpers.js";

function env0(): AccEnv {
  const env = setupAccEnv([
    { id: "A", ide: "zcode", token: "tok-A" },
    { id: "B", ide: "dsh", token: "tok-B" },
  ]);
  env.rt.join(env.principal("A"), env.ws("ws1"));
  env.rt.join(env.principal("B"), env.ws("ws1"));
  return env;
}

/** 造一张 A 派 B、B 已认领的在飞单，返回 task_id */
function inflight(env: AccEnv): string {
  const id = env.rt.opDelegate(env.principal("A"), { to: "B", intent: "路径约束靶单", workspace_root: env.ws("ws1") }).task_id;
  env.rt.opClaim(env.principal("B"), { task_id: id, workspace_root: env.ws("ws1") });
  return id;
}

test("acc-72①-a：result_ref 用 .. 逃出工作区 → 拒（修前放行，本锚即红）", () => {
  const env = env0();
  try {
    const ws = env.ws("ws1");
    const outside = path.join(env.root, "outside.txt");
    fs.writeFileSync(outside, "工作区外的文件", "utf8");
    const id = inflight(env);
    const escape = path.join(ws, "..", "outside.txt");
    assert.throws(
      () => env.rt.opComplete(env.principal("B"), { task_id: id, result_ref: escape, workspace_root: ws }),
      (e: unknown) => (e as { code?: string }).code === "PATH_FORBIDDEN",
      "工作区外路径必须 PATH_FORBIDDEN（修前只有存在性校验，越界照过）",
    );
  } finally {
    cleanupAccEnv(env);
  }
});

test("acc-72①-b：result_ref 指向目录 → 拒 NOT_A_FILE（目录冒充）", () => {
  const env = env0();
  try {
    const ws = env.ws("ws1");
    const dir = path.join(ws, "a-directory");
    fs.mkdirSync(dir, { recursive: true });
    const id = inflight(env);
    assert.throws(
      () => env.rt.opComplete(env.principal("B"), { task_id: id, result_ref: dir, workspace_root: ws }),
      (e: unknown) => (e as { code?: string }).code === "NOT_A_FILE",
      "目录冒充 result_ref 必须 NOT_A_FILE（修前 existsSync 对目录为 true → 放行）",
    );
  } finally {
    cleanupAccEnv(env);
  }
});

test("acc-72①-c：symlink 逃逸（工作区内链接指向根外）→ 拒 PATH_FORBIDDEN", () => {
  const env = env0();
  try {
    const ws = env.ws("ws1");
    const outsideDir = path.join(env.root, "outside-dir");
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(outsideDir, "secret.txt"), "根外机密", "utf8");
    const link = path.join(ws, "escape-link");
    try {
      fs.symlinkSync(outsideDir, link, process.platform === "win32" ? "junction" : "dir");
    } catch {
      return; // 无建链权限的环境显式跳过（可见非静默）
    }
    const id = inflight(env);
    assert.throws(
      () => env.rt.opComplete(env.principal("B"), { task_id: id, result_ref: path.join(link, "secret.txt"), workspace_root: ws }),
      (e: unknown) => (e as { code?: string }).code === "PATH_FORBIDDEN",
      "符号链接指向根外必须拒（字面路径在根内、真实路径在根外）",
    );
  } finally {
    cleanupAccEnv(env);
  }
});

test("acc-72①-d：artifact_ref（progress 站）同样受约束", () => {
  const env = env0();
  try {
    const ws = env.ws("ws1");
    const outside = path.join(env.root, "outside-art.txt");
    fs.writeFileSync(outside, "x", "utf8");
    const id = inflight(env);
    assert.throws(
      () => env.rt.opProgress(env.principal("B"), { task_id: id, summary: "越界产物", artifact_ref: outside, workspace_root: ws }),
      (e: unknown) => (e as { code?: string }).code === "PATH_FORBIDDEN",
      "progress 站 artifact_ref 越界必须拒（修前只做 existsSync）",
    );
  } finally {
    cleanupAccEnv(env);
  }
});

test("acc-72①-e：工作区内合法普通文件通过（合法锚，防过度收紧把正常收尾打死）", () => {
  const env = env0();
  try {
    const ws = env.ws("ws1");
    const good = path.join(ws, "receipt.md");
    fs.writeFileSync(good, "回执正文", "utf8");
    const id = inflight(env);
    const r = env.rt.opComplete(env.principal("B"), { task_id: id, result_ref: good, workspace_root: ws });
    assert.equal(r.ok, true, "工作区内合法文件必须过（否则等于把总线打死）");
  } finally {
    cleanupAccEnv(env);
  }
});

test("acc-72②：错误码已入 ERROR_CODES，且报错不回显宿主绝对路径", async () => {
  const { ERROR_CODES } = await import("../../server/src/bus.js");
  assert.ok((ERROR_CODES as readonly string[]).includes("PATH_FORBIDDEN"), "PATH_FORBIDDEN 必须入 ERROR_CODES（方案卷 §五.5 同批要求）");
  assert.ok((ERROR_CODES as readonly string[]).includes("NOT_A_FILE"), "NOT_A_FILE 必须入 ERROR_CODES");
  const env = env0();
  try {
    const ws = env.ws("ws1");
    const outside = path.join(env.root, "leak-probe.txt");
    fs.writeFileSync(outside, "x", "utf8");
    const id = inflight(env);
    let err: { code?: string; message?: string; details?: Record<string, unknown> } | undefined;
    try {
      env.rt.opComplete(env.principal("B"), { task_id: id, result_ref: path.join(ws, "..", "leak-probe.txt"), workspace_root: ws });
    } catch (e) {
      err = e as typeof err;
    }
    assert.ok(err, "应抛错");
    assert.equal(err!.code, "PATH_FORBIDDEN");
    // 不泄宿主细节：报错正文与 details 都不得出现盘上绝对路径（把宿主目录结构借错误文案喂给调用方＝泄漏）
    const blob = `${err!.message ?? ""}${JSON.stringify(err!.details ?? {})}`;
    assert.ok(!blob.includes(env.root), `报错不得回显宿主绝对路径（实测：${blob}）`);
    assert.ok(!blob.includes("leak-probe.txt"), "报错不得回显入参原文路径（只点名字段）");
    assert.match(err!.message ?? "", /result_ref/, "只点名字段名");
  } finally {
    cleanupAccEnv(env);
  }
});

test("acc-72③：四站点共用同一 guard（结构锚——源码级单一实现，非四处各写一份）", () => {
  const repo = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "..");
  const read = (rel: string): string => fs.readFileSync(path.join(repo, rel), "utf8");
  // ① guard 模块唯一：只有 bus/path-guard.ts 定义 payloadRefWithin/guardClientPath
  const guardSrc = read("server/src/bus/path-guard.ts");
  assert.match(guardSrc, /export function payloadRefWithin/, "path-guard 须是 payloadRefWithin 的定义点");
  assert.match(guardSrc, /export function guardClientPath/, "path-guard 须是 guardClientPath 的定义点");
  // ② 四站点全部 import 该模块（replay=bus.ts／progress+complete=ops-task.ts／doctor=doctor-ledgers.ts）
  // 相对说明符两种形态都认：bus.ts/doctor-ledgers.ts 在 src/ 下写 "./bus/path-guard.js"，
  // ops-task.ts 在 src/bus/ 下写 "./path-guard.js"——同一文件同一实现，路径形态不同不算分叉。
  for (const [rel, fn] of [
    ["server/src/bus.ts", "resolvePayloadRef"],
    ["server/src/bus/ops-task.ts", "guardClientPath"],
    ["server/src/doctor-ledgers.ts", "payloadRefWithin"],
  ] as const) {
    assert.match(read(rel), new RegExp(`import \\{[^}]*\\b${fn}\\b[^}]*\\} from "(?:\\./)?(?:bus/)?path-guard\\.js"`), `${rel} 须从 path-guard 模块导入 ${fn}（四站点共用同一实现）`);
  }
  // ③ 旧判据不得残留：ops-task 里不得再有裸 existsSync 守卫入参；bus.ts 里不得再直接 path.join 拼 payload_ref
  assert.ok(!/if \(!fs\.existsSync\(args\.(result_ref|artifact_ref)\)\)/.test(read("server/src/bus/ops-task.ts")), "ops-task 不得残留裸 existsSync 守卫（旧病本体）");
  // ③b 光 import 不够——**必须真调用**（MUT-72-6 钉此：把 guard 换成直通 String() 后
  // import 仍在、行为已无，行为锚在别的用例红；本结构锚让「调用被摘掉」本身也直接可见）。
  const opsTaskSrc = read("server/src/bus/ops-task.ts");
  // 2 处调用（progress 的 artifact_ref ＋ complete 的 result_ref）——import 行不计（import 后无 "("）
  assert.equal((opsTaskSrc.match(/guardClientPath\(/g) ?? []).length, 2, "ops-task 两站点（progress artifact_ref／complete result_ref）各真调用一次 guardClientPath——只有 import 不算接入");
  assert.ok(!/path\.join\(w\.root, "\.agent-bus", payloadRefToPath/.test(read("server/src/bus.ts")), "bus.ts 不得再直接 path.join 拼 payload_ref（收敛到 resolvePayloadRef）");
});

test("acc-72⑤：读侧 payload_ref 越出 <ws>/.agent-bus/ → 不读（与 scan.js 同一判据）", async () => {
  const { payloadRefWithin } = await import("../../server/src/bus/path-guard.js");
  const busDir = path.join("C:", "ws", ".agent-bus");
  assert.equal(payloadRefWithin(busDir, "events/e1.json"), true, "正常外置载荷引用在界内");
  assert.equal(payloadRefWithin(busDir, "events\\e1.json"), true, "反斜杠旧形态归一后仍在界内");
  assert.equal(payloadRefWithin(busDir, "../outside.json"), false, ".. 逃逸必须拒");
  assert.equal(payloadRefWithin(busDir, "events/../../outside.json"), false, "多级 .. 逃逸必须拒");
  assert.equal(payloadRefWithin(busDir, "C:/Windows/win.ini"), false, "根外绝对路径必须拒");
  // ★判别力要害（MUT-72-4 钉此）：**根内**绝对路径也必须拒——引用是相对 <busDir> 的，
  // 绝对路径是契约违例而非「运气不好落在界外」。只测根外绝对路径的话，删掉 isAbsolute 判据
  // 在 Windows 上仍绿（path.resolve 本来就把它解到界外）＝锚对该变异零判别力。
  const insideAbs = path.resolve(busDir, "events/e1.json");
  assert.equal(payloadRefWithin(busDir, insideAbs), false, "根内绝对路径同样拒（引用须为相对形态——MUT-72-4 判别点）");
  assert.equal(payloadRefWithin(busDir, "/etc/passwd"), false, "POSIX 绝对路径拒");
});

test("acc-72④：warn 档只告警不拒（回滚面——先观察再切 enforce）", () => {
  const env = env0();
  try {
    const ws = env.ws("ws1");
    fs.writeFileSync(path.join(env.root, "warn-out.txt"), "x", "utf8");
    const id = inflight(env);
    // 切 warn 档（等价于 config.json 写 path_guard_mode:"warn" 后 rt.load()）
    env.rt.pathGuardMode = "warn";
    const r = env.rt.opComplete(env.principal("B"), { task_id: id, result_ref: path.join(ws, "..", "warn-out.txt"), workspace_root: ws });
    assert.equal(r.ok, true, "warn 档不得拒（回滚面：观察期照常收尾）");
    assert.ok(env.rt.reconcileWarnings.some((w) => w.includes("越出工作区边界")), `warn 档须落告警（实测：${JSON.stringify(env.rt.reconcileWarnings)}）`);
  } finally {
    cleanupAccEnv(env);
  }
});

test("acc-72④b：enforce 档缺省即拒（默认安全向——warn 必须显式配，不许静默降级）", () => {
  const env = env0();
  try {
    assert.equal(env.rt.pathGuardMode, "enforce", "未配 config 时默认 enforce（安全向缺省）");
  } finally {
    cleanupAccEnv(env);
  }
});

test("acc-72⑤b：两侧判据矢量表双向一致——server payloadRefWithin 与插件 scan.js payloadRefWithin 同判", async () => {
  const { payloadRefWithin: serverWithin } = await import("../../server/src/bus/path-guard.js");
  const { payloadRefWithin: pluginWithin } = (await import("../../plugins/dsh-agent-bus-bridge/src/scan.js")) as {
    payloadRefWithin: (busDir: string, ref: string) => boolean;
  };
  const busDir = path.join("C:", "ws", ".agent-bus");
  // 矢量表：界内 4 例 / 界外 6 例——两侧必须逐例同判（任一侧改判据＝本锚红）
  const vectors: [string, boolean][] = [
    ["events/e1.json", true],
    ["events\\e1.json", true],
    ["events/sub/e1.json", true],
    ["payload-digests.jsonl", true],
    ["../outside.json", false],
    ["events/../../outside.json", false],
    ["C:/Windows/win.ini", false],
    ["/etc/passwd", false],
    ["", false],
    ["..", false],
  ];
  for (const [ref, want] of vectors) {
    assert.equal(serverWithin(busDir, ref), want, `server 侧判据：${JSON.stringify(ref)} 应 ${want}`);
    assert.equal(pluginWithin(busDir, ref), want, `插件侧判据：${JSON.stringify(ref)} 应 ${want}（两侧同构，改一侧必红）`);
    assert.equal(serverWithin(busDir, ref), pluginWithin(busDir, ref), `两侧对 ${JSON.stringify(ref)} 判据必须一致`);
  }
  // ★结构锚（MUT-72-8 钉此）：行为矢量在 Windows 上抓不住「插件侧删掉反斜杠归一」——
  // NT 路径层原生把 \ 当分隔符，归不归一结果同。故判据的**存在**另立一条结构断言：
  // 插件 payloadRefWithin 体内必须同时持「反斜杠归一」与「绝对路径拦截」两句（跨平台恒可判）。
  const repoRoot = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "..");
  const scanSrc = fs.readFileSync(path.join(repoRoot, "plugins/dsh-agent-bus-bridge/src/scan.js"), "utf8");
  const body = scanSrc.slice(scanSrc.indexOf("export function payloadRefWithin"));
  const bodyEnd = body.indexOf("\n}");
  const pred = body.slice(0, bodyEnd);
  assert.ok(pred.includes("replace(/\\\\/g, \"/\")"), "插件判据体内须有反斜杠归一（旧台账形态必须可解析——删掉即红）");
  assert.match(pred, /path\.isAbsolute\(rel\)/, "插件判据体内须有绝对路径拦截（引用是相对 busDir 的）");
  // 诚实登记：行为矢量在 Windows 上对「归一」一项不具判别力（同 acc-41② 跨平台注记），
  // Linux/macOS 宿主（CI 的 Ubuntu/macOS job）才咬得住；本结构锚补 Windows 面的那一半。
});
