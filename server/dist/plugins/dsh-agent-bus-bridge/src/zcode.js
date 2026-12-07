// zcode.js — zcode 通道（桥 v1.0 / Z2 推启动，《总线唤醒-zcode推启动-需求单-v1》常政 2026-11-18 御批）。
//
// 一句话：payload.to 命中 zcodeAgentId 的候选，桥 **spawn zcode CLI 推启动**——
//   `node <zcodeCliPath> --resume <sid> --prompt "<触发词>" --mode yolo --json`
// 与 kimi 通道完全同构（§2），唯投递介质从 HTTP POST 换成跨宿主进程派生。
//
// ── 通道判别＝session_id 形状（物理事实，不认席位名；三宿主互斥）──────────────
//   · dsh  宿主形状：`session-<uuid>`（连字符）→ dsh 通道（route.js 既有逻辑）
//   · kimi 宿主形状：`session_<uuid>`（下划线）→ kimi 通道（kimi.js）
//   · zcode 宿主形状：`sess_<uuid>`  → 本通道
//
// ── §4 前置勘定结论（一手实测 2026-11-18，本通道成立的根据）──────────────────
//   1. `where zcode` 无 PATH shim；`ZCode.exe --resume` **不解析参数**——直接拉起桌面 GUI
//      （Electron 初始化日志实证），不可用作 CLI。
//   2. 真 CLI 入口＝桌面自带 node 脚本 `<Zcode 安装目录>/resources/glm/zcode.cjs`：
//      `node <该文件> --version` → 0.17.1（exit 0）。**机器相关路径不硬编码**，
//      一律走 config.zcodeCliPath（resolveConfig 开启时缺它即显式失败）。
//   3. 契约面：`--resume <sessionId>`（帮助原文「Resume a persisted session by sessionId
//      (sess_...)」）、`-p/--prompt`、`--mode`（--prompt 缺省即 yolo，显式传防上游漂移）、
//      `--json`（机器可读输出）。**需求单 §2 的 `--output-format json` 实为 `--json`，
//      已照实实现并记入实现说明（勘定偏差①）。**
//   4. 失败形状（A4 依据）：`--resume` 畸形/不存在的 sid → stderr 首行
//      `Error: Session not found: <sid>`，真实退出码 1（硬失败，会话确死）。
//   5. 会话宿主：`~/.zcode/cli/agents/sess_*`（按会话一目录）；数据宿主 D:\Zdata\.zcode\v2。
//
// ── 勘定偏差②（参议 t-0086 一手实测 2026-11-18，推翻「直接 spawn 即可」的乐观结论）──
// **`--version` 通 ≠ 通道可用（假绿陷阱）**：`--version`/`--help` 走不需要 provider 运行时的
// 早退分支（bundle 内 requiresProviderRuntime() 对它们返回 false），拿它验活必假绿。
// 真正带 `--prompt` 时 bundle 先定位 Built-in Provider Config：
//   dirname(realpath(entrypoint)) 下的 provider/zcode-builtin.json，
//   或该目录上溯五级的 config/provider/zcode-builtin.json。
// 桌面安装下 entrypoint＝<Zcode 安装目录>/resources/glm/zcode.cjs，两条候选分别是
//   <Zcode 安装目录>/resources/glm/provider/zcode-builtin.json（不存在）
//   D:/config/provider/zcode-builtin.json（不存在）——上溯层级算错，
// 真实文件在 <Zcode 安装目录>/resources/config/provider/zcode-builtin.json。
// 于是 `--prompt` 一律在「无法定位 CLI ZCode Built-in Provider Config」处失败（exit 1），
// 与「会话不存在」同码不同因，按会话错误分诊会误判。
//
// 解法＝显式注入两枚 env，缺任一只在 provider 层失败（实测矩阵见 test/zcode.test.mjs）：
//   · ZCODE_BUILTIN_PROVIDER_CONFIG_FILE   → <Zcode>/resources/config/provider/zcode-builtin.json
//   · ZCODE_PERSONAL_PROVIDER_CONFIG_FILE  → <Zdata>/.zcode/v2/provider_config.json
// 两者都是机器相关路径，一律走 config.zcodeEnv，不硬编码。
// 且「builtin-only」的失败首行是「ZCode Built-in skipped (not-due)」仍 exit 1——报错文本
// 不能当判据，故 classifyZcodeExit 只认「Session not found」这一条硬失败特征串。
//
// ── 投递语义：spawn＋宽限窗裁决 ─────────────────────────────────────────────
// `--prompt` 会**同步跑完一整轮**（agentic 任务可达分钟级），桥 tick 不能等它跑完。
// 裁决：spawn 后只等 graceMs（默认 5s）——
//   · 窗口内退出/报错 → 分类返回（硬失败/瞬时态，tick 照 kimi 口径分诊）；
//   · 窗口内仍在跑 → {ok:true, status:"spawned"}（投递成立，记 injected）；
//     之后的退出结果经 onLateExit 只记日志（迟到失败不影响已成立投递）。
// 同会话并发防踩：inFlight 集合（tick 的 runtime 持有）——同 sid 上一发 CLI 未收尾时
// 返回 busy（留队下轮再试），不并发两个 CLI 写同一会话。
import { spawn } from "node:child_process";
import { SESSION_SHAPE_RES } from "../../../packages/wake-core/src/index.js";
import { normalizeDuty, normalizeWsKey, readOnDuty, readPoolEntries } from "./route.js";

/** zcode 宿主会话 id 形状：`sess_<uuid>`（与 dsh `session-`、kimi `session_` 互斥）。
 *  形状正则收拢至 wake-core shapes.js 唯一真相源（P2 结构批——六副本收口）。 */
export function isZcodeSessionId(value) {
  return typeof value === "string" && SESSION_SHAPE_RES.zcode.test(value.trim());
}

/** spawn 后等「早退」的窗口：窗口内退出＝按退出结果分诊；窗口后仍在跑＝投递成立。 */
export const ZCODE_SPAWN_GRACE_MS = 5_000;
/** spawn 进程保险丝：agentic 轮次上限（到点 kill）；防挂死的 CLI 永驻进程表。 */
export const ZCODE_SPAWN_TIMEOUT_MS = 15 * 60_000;
/** stderr/stdout 收集上限：只够认错误首行，防大输出吃内存。 */
const OUTPUT_CAP = 8 * 1024;

/** 这些投递失败码＝「暂不投」（环境暂时不在/机器忙），留队列下轮再试，不当硬失败。 */
export const ZCODE_TRANSIENT_CODES = new Set([
  "spawn-missing-runtime", // node 不在 PATH（宿主进程 PATH 因部署而异）——环境修好重试有意义
  "spawn-error", // spawn 系统层失败（权限等）——同上，留队
  "spawn-timeout", // 保险丝 kill——机器慢/CLI 挂死，留队重试
  "zcode-wake-threw", // 桥侧未预期异常——与 kimi-wake-threw 同判瞬时
  "busy", // 同 sid 上一发 CLI 仍在跑——下轮再投，绝不并发写同一会话
]);

/**
 * 瞬时判定（与 isKimiTransient 同口径）：集合内或未认识的一律不算瞬时——
 * 未认识的退出码按硬失败出队留痕（台账任务还在，zcode 侧 hook 环/下次交互仍可捡起＝回落双保险，
 * 与 kimi 通道「未知码硬失败」同命运，消除不对称）。
 *
 * @param {unknown} code
 * @returns {boolean}
 */
export function isZcodeTransient(code) {
  return typeof code === "string" && ZCODE_TRANSIENT_CODES.has(code);
}

/** 路由来源（日志/报告用）。 */
export const ZCODE_ROUTE_SOURCE = {
  /** 命中 zcode 形状条目 */
  onDuty: "on-duty:zcode",
  /** 无 zcode 形状条目／无一匹配本账工作区 → 不投 */
  blocked: "blocked:zcode",
};

/**
 * 子进程收尾分类（**纯函数**；喂 exit 信息即可单测）。
 *
 * A4 失败分诊的裁决器：
 *   · 被信号/保险丝 kill → spawn-timeout（瞬时）；
 *   · exit 0 → 成功；
 *   · stderr 含 `Session not found` → session-not-found（**硬失败**：会话确死，
 *     照 kimi 404 口径出队留痕，等 zcode 重新点卯换 sid）；
 *   · 其余非零退出 → zcode-exit-<n>（未认识码＝硬失败，与 kimi 同命运）。
 *
 * @param {{code:number|null, signal:NodeJS.Signals|null, stderr:string}} info
 * @returns {{ok:true} | {ok:false, code:string, detail:string}}
 */
export function classifyZcodeExit({ code, signal, stderr }) {
  if (signal !== null && signal !== undefined) {
    return { ok: false, code: "spawn-timeout", detail: `CLI 进程被 ${signal} 终止（保险丝或外部 kill）` };
  }
  if (code === 0) return { ok: true };
  const tail = typeof stderr === "string" ? stderr : "";
  const firstLine = tail.split(/\r?\n/).find((l) => l.trim() !== "") ?? "";
  if (/Session not found/i.test(tail)) {
    return { ok: false, code: "session-not-found", detail: firstLine.slice(0, 300) || "Session not found（stderr）" };
  }
  return { ok: false, code: `zcode-exit-${code}`, detail: firstLine.slice(0, 300) || `CLI 退出码 ${code}` };
}

/**
 * 解 zcode 通道路由（**纯函数**；与 resolveKimiRoute 同构，只换形状判别）。
 *
 * 在 duty＋池占用里找 **zcode 形状（sess_*）** 的条目，按 workspace 归一化 key 匹配本账；
 * 无条目／无一匹配 → blocked（不投，绝不回落——「投错会话比不投更坏」同铁律，
 * 且 zcode blocked **不回落 dsh 通道**（红线③））。
 *
 * @param {object|undefined} doc duty.json 解析产物
 * @param {{readReason?:string, ledgerWorkspace?:string|string[], poolEntries?:object[]}} opts
 * @returns {{sessionId:string|undefined, source:string, note:string, routable:object[], skipped:object[], diagnostics:string[]}}
 */
export function resolveZcodeRoute(doc, { readReason, ledgerWorkspace, poolEntries } = {}) {
  const diagnostics = [];
  void readReason; // 读失败与「无条目」对 zcode 通道同义（同 kimi 口径），不细分
  const dutyRows = doc === undefined ? [] : normalizeDuty(doc.duty);
  const poolRows = Array.isArray(poolEntries) ? poolEntries : [];
  const zcodeRows = [
    ...dutyRows.filter((r) => isZcodeSessionId(r.sessionId)).map((r) => ({ ...r, fromPool: false })),
    ...poolRows.filter((p) => isZcodeSessionId(p.sessionId)).map((p) => ({ ...p, fromPool: true })),
  ];
  if (zcodeRows.length === 0) {
    return {
      sessionId: undefined,
      source: ZCODE_ROUTE_SOURCE.blocked,
      note: "无 zcode 形状（sess_*）条目——zcode 未点卯或桌面端未入座",
      routable: [],
      skipped: [],
      diagnostics,
    };
  }

  const wantKeys = (Array.isArray(ledgerWorkspace) ? ledgerWorkspace : [ledgerWorkspace])
    .filter((w) => typeof w === "string" && w.trim() !== "")
    .map((w) => normalizeWsKey(w));
  if (wantKeys.length > 0) {
    const matched = zcodeRows.filter((r) => r.workspace !== undefined && wantKeys.includes(normalizeWsKey(r.workspace)));
    if (matched.length === 0) {
      diagnostics.push(`${zcodeRows.length} 条 zcode 条目无一匹配本账工作区（${wantKeys.join("、")}）——不投`);
      return {
        sessionId: undefined,
        source: ZCODE_ROUTE_SOURCE.blocked,
        note: `zcode 条目无一匹配本账工作区（${wantKeys.join("、")}）`,
        routable: [],
        skipped: zcodeRows,
        diagnostics,
      };
    }
    const picked = matched[0];
    if (matched.length > 1) {
      diagnostics.push(`命中 ${matched.length} 条 zcode 条目，取首条 ${picked.seat || "（池席）"}（${picked.sessionId}）`);
    }
    return {
      sessionId: picked.sessionId,
      source: ZCODE_ROUTE_SOURCE.onDuty,
      note: `zcode 当值命中（workspace=${picked.workspace}）：${picked.seat || "（池席）"}${picked.fromPool ? "［池］" : ""}`,
      routable: matched,
      skipped: zcodeRows.filter((r) => r !== picked),
      diagnostics,
    };
  }

  // 未带本账工作区＝旧行为（取首条），与 resolveRoute/resolveKimiRoute 同语义
  const picked = zcodeRows[0];
  return {
    sessionId: picked.sessionId,
    source: ZCODE_ROUTE_SOURCE.onDuty,
    note: `zcode 当值命中：${picked.seat || "（池席）"}${picked.fromPool ? "［池］" : ""}`,
    routable: zcodeRows,
    skipped: [],
    diagnostics,
  };
}

/**
 * 读盘 + 解 zcode 路由（tick 每轮调；与 route.loadRoute / kimi.loadKimiRoute 同构）。
 *
 * @param {{onDutyPath:string, ledgerWorkspace?:string|string[], busHome?:string}} opts
 * @returns {ReturnType<typeof resolveZcodeRoute>}
 */
export function loadZcodeRoute({ onDutyPath, ledgerWorkspace, busHome }) {
  const { doc, reason } = readOnDuty(onDutyPath);
  const poolEntries = typeof busHome === "string" && busHome !== "" ? readPoolEntries(busHome) : undefined;
  return resolveZcodeRoute(doc, { readReason: reason, ledgerWorkspace, poolEntries });
}

/** 组装 CLI 参数（K1 指针纪律：text＝触发词原样，不加工不夹带）。导出供测试钉形状。 */
export function buildZcodeArgs(sessionId, text) {
  return ["--resume", sessionId, "--prompt", text, "--mode", "yolo", "--json"];
}

function capped(chunk, state) {
  if (state.length >= OUTPUT_CAP) return;
  state += typeof chunk === "string" ? chunk : chunk.toString("utf8");
  if (state.length > OUTPUT_CAP) state = state.slice(0, OUTPUT_CAP);
  return state;
}

/**
 * zcode 通道投递：spawn `node <cli> --resume <sid> --prompt <text> --mode yolo --json`。
 * 成功 {ok:true, status:"spawned", pid}；失败 {ok:false, code, detail}，**绝不抛**。
 * 语义对齐 wakeKimi 的返回形状，tick 复用同一套失败分诊（no-route/瞬时/硬失败/busy）。
 *
 * 宽限窗裁决见文件头。迟到收尾经 onLateExit 交给调用方（tick 只记日志）。
 *
 * @param {{sessionId:string, text:string, zcodeCliPath:string, nodePath?:string,
 *          env?:Record<string,string>, cwd?:string,
 *          spawnImpl?:typeof spawn, graceMs?:number, timeoutMs?:number,
 *          inFlight?:Set<string>, onLateExit?:(verdict:object)=>void}} params
 * @returns {Promise<{ok:true, status:string, pid:number} | {ok:false, code:string, detail:string}>}
 */
export async function wakeZcode({
  sessionId,
  text,
  zcodeCliPath,
  nodePath = "node",
  env,
  cwd,
  spawnImpl = spawn,
  graceMs = ZCODE_SPAWN_GRACE_MS,
  timeoutMs = ZCODE_SPAWN_TIMEOUT_MS,
  inFlight,
  onLateExit,
}) {
  if (!isZcodeSessionId(sessionId)) {
    return { ok: false, code: "bad-session-id", detail: `zcode sessionId 形状不对（${String(sessionId)}）` };
  }
  if (typeof text !== "string" || text.trim() === "") {
    return { ok: false, code: "bad-text", detail: "text 必须是非空字符串" };
  }
  if (typeof zcodeCliPath !== "string" || zcodeCliPath.trim() === "") {
    return { ok: false, code: "not-configured", detail: "缺 zcodeCliPath（config 校验应已拦住；这是防御）" };
  }
  if (inFlight instanceof Set && inFlight.has(sessionId)) {
    return { ok: false, code: "busy", detail: `同会话（${sessionId}）上一发 CLI 仍在跑——不并发写同一会话` };
  }

  const args = buildZcodeArgs(sessionId, text);
  // env：显式注入两枚 provider 配置路径（见文件头勘定偏差②）。**继承宿主 env 再覆盖**——
  // CLI 还需要 PATH/HOME/USERPROFILE 等；不传 env 时走 Node 默认继承（env 为 undefined）。
  const spawnEnv =
    env !== undefined && env !== null && typeof env === "object" && Object.keys(env).length > 0
      ? { ...process.env, ...env }
      : undefined;
  let child;
  try {
    child = spawnImpl(nodePath, [zcodeCliPath, ...args], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      ...(spawnEnv !== undefined ? { env: spawnEnv } : {}),
      ...(typeof cwd === "string" && cwd !== "" ? { cwd } : {}),
      timeout: timeoutMs, // Node spawn 自带保险丝：到点 kill（close 会带 signal）
    });
  } catch (error) {
    return {
      ok: false,
      code: "spawn-error",
      detail: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
    };
  }

  let stdoutTail = "";
  let stderrTail = "";
  let earlyError = null;
  if (child.stdout && typeof child.stdout.on === "function") {
    child.stdout.on("data", (c) => {
      stdoutTail = capped(c, stdoutTail) ?? stdoutTail;
    });
  }
  if (child.stderr && typeof child.stderr.on === "function") {
    child.stderr.on("data", (c) => {
      stderrTail = capped(c, stderrTail) ?? stderrTail;
    });
  }

  const settle = (info) => classifyZcodeExit({ ...info, stderr: stderrTail });
  inFlight instanceof Set && child.pid !== undefined && inFlight.add(sessionId);

  const result = await new Promise((resolve) => {
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      // 宽限窗内仍活着＝投递成立；迟到收尾交给 onLateExit（不阻塞 tick）
      finish({ ok: true, status: "spawned", pid: child.pid });
      child.once("close", (code, signal) => {
        if (inFlight instanceof Set) inFlight.delete(sessionId);
        const verdict = settle({ code, signal });
        if (verdict.ok !== true) onLateExit?.(verdict);
      });
      child.once("error", () => {
        if (inFlight instanceof Set) inFlight.delete(sessionId);
      });
    }, Math.max(0, graceMs));

    child.once("error", (error) => {
      // ENOENT＝node 不可执行（宿主进程 PATH 没有 node）——环境问题，瞬时态留队
      const code = error && typeof error === "object" && error.code === "ENOENT" ? "spawn-missing-runtime" : "spawn-error";
      earlyError = { ok: false, code, detail: `${error.name ?? "Error"}: ${error.message ?? String(error)}` };
      if (inFlight instanceof Set) inFlight.delete(sessionId);
      finish(earlyError);
    });
    child.once("close", (code, signal) => {
      if (inFlight instanceof Set) inFlight.delete(sessionId);
      finish(settle({ code, signal }));
    });
  });

  void stdoutTail; // stdout 只留审计能力；当前判据只看 exit/stderr
  return result;
}
