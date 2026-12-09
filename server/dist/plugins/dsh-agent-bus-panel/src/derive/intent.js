// intent.js — 派生层标记文法与委托分级：堂议前缀等价组／E 承接单判据／务级文法／级分布读数。
// 自 derive.js 抽件（2026-12-04 外审批拆分件③·右相自营；行为零变化＝字面搬运）。

// ── §5.2 五条断言的文法基座 ───────────────────────────────────────────────

/**
 * 堂议系标记前缀的**等价组**（正则片段，不带括号）。
 *
 * 三个前缀同义，缺一不可：
 *   `廷议`＝战时模式（三省六部十步，休眠中，但历史台账里有）
 *   `合议`＝政事堂改称前（2026-11-16 之前）的日常档名，**存量永久双认**
 *   `堂议`＝政事堂改称后（2026-11-16 起）的日常档名
 *
 * 为什么抽成常量：这三个前缀此前散在 3 个正则里（E 承接单判据、A1 文案、A2 轮次），
 * 改称时只要漏一处就会出现「A1 认堂议、A2 不认堂议#N」这类半拉子状态——
 * 而这类不一致的症状是**某条断言悄悄恒 N/A**（N/A 是失效，比红更坏，见 A1 注释）。
 * 单源常量让「加第四个前缀」变成一处改动。
 *
 * ⚠ 顺序无关（三前缀无公共前缀，不会互相吞），但仍按时间序排列便于阅读。
 */
export const TANG_PREFIX_SRC = "廷议|合议|堂议";

/** E 承接单前缀正则（`^[廷议|合议|堂议] 执行`），由 TANG_PREFIX_SRC 生成。 */
const HANDOFF_RE = new RegExp(`^\\[(?:${TANG_PREFIX_SRC})\\]\\s*执行`);

/** 重报轮次正则（`[廷议#N]` / `[合议#N]` / `[堂议#N]`），由 TANG_PREFIX_SRC 生成。 */
export const ROUND_RE = new RegExp(`\\[(?:${TANG_PREFIX_SRC})#(\\d+)`);

/**
 * 判定某 intent 是否为 **E 承接单**（执行类委派）——A1 只该查这一类。
 *
 * 依据旧卷 §6.10 标记文法（顺序固定）：
 *   T₀ 首审  `[廷议] 〈旨意〉…`                        ← 提审，不带御批（不该被判 A1）
 *   R_k 重报 `[廷议#N] …`                              ← 重审，同样不带御批
 *   E 承接   `[廷议] 执行〈方案 vN〉[御批…][准奏…]`      ← **只有这一型**必须带两类标记
 * 政事堂下日常用 `[堂议]`（2026-11-16 改称前称 `[合议]`，存量等价保留），
 * 战时仍用 `[廷议]`——三前缀等价，见 TANG_PREFIX_SRC。
 *
 * 判据取「前缀后紧跟『执行』」而非「intent 里含御批」——后者等于拿被测对象自证，没检。
 *
 * @param {string|undefined} intent
 * @returns {boolean}
 */
export function isHandoffIntent(intent) {
  if (typeof intent !== "string") return false;
  return HANDOFF_RE.test(intent);
}

// ── 委托分级（章程 v1.4 §2 / 提案 §3.5、§6.5）─────────────────────────────
//
// 四级：F 免检直办 / A 普通（默认）/ S 重委托 / SSS 最高。v1 只落 F、A，S 与 SSS 预留。
// 缺标记＝按 A 显示，但**必须单独计入「级标记缺失数」**——「忘写」与「有意按 A 办」
// 在台账上不可区分，只报占比会把忘写静默洗成默认（参议 t-0031 意见 2）。

/** 全部委托级（高→低，供展示排序用）。 */
export const TASK_LEVELS = ["SSS", "S", "A", "F"];

/**
 * `[务级:F|A|S|SSS]` 文法正则。
 *
 * ⚠ **长 token 必须前置**（`SSS` 排在 `S` 前）。正则 alternation 是「从左到右首匹配
 * 胜出」，不是最长匹配——写成 `(F|A|S|SSS)` 时 `[务级:SSS]` 会被 `S` 吃掉，剩 `SS`
 * 落进 `[^\]]*` 尾注。这与 `[复核:L1s]` 被 `L1` 吞掉是**同一个坑**
 * （参议 t-0032 用 PowerShell 四输入实测过），故此处从源头按长 token 排序。
 */
export const LEVEL_RE = /\[务级:(SSS|F|A|S)[^\]]*\]/;

/**
 * 解析任务的委托级。缺标记 → `{level:"A", explicit:false}`（按默认显示但标记为推断）。
 * @param {string|undefined} intent
 * @returns {{level:'F'|'A'|'S'|'SSS', explicit:boolean}}
 */
export function parseTaskLevel(intent) {
  if (typeof intent !== "string") return { level: "A", explicit: false };
  const m = LEVEL_RE.exec(intent);
  if (m === null) return { level: "A", explicit: false };
  return { level: m[1], explicit: true };
}

/**
 * 委托级分布读数（面板「F 级占比」＋「级标记缺失数」）。
 *
 * 为什么两个数都要给：F 级免复核且触发宽松（章程 v1.4 §2），**占比本身就是压力**——
 * 一个 80% 走 F 的台账不用谁去查，一看就知道闸门失守（提案 §7 R-g）。
 * 而 missing 单独报，是因为缺标记在 counts 里已被算进 A，只给占比就看不见「忘写」。
 *
 * @param {Map<string, object>} tasks deriveTasks() 的产物
 * @returns {{total:number, counts:object, missing:number, f_ratio:number, detail:string}}
 */
export function deriveLevelStats(tasks) {
  const counts = { F: 0, A: 0, S: 0, SSS: 0 };
  let missing = 0;
  for (const t of tasks.values()) {
    const { level, explicit } = parseTaskLevel(t.intent);
    counts[level] += 1;
    if (!explicit) missing += 1;
  }
  const total = tasks.size;
  return {
    total,
    counts,
    missing,
    f_ratio: total === 0 ? 0 : Math.round((counts.F / total) * 1000) / 10,
    detail: `F ${counts.F} / A ${counts.A} / S ${counts.S} / SSS ${counts.SSS}（共 ${total}）`,
  };
}

/**
 * 判定某 intent 是否为双检任务。
 * @param {string} intent
 * @returns {boolean}
 */
export function isDualCheck(intent) {
  return intent.includes("技术检") || intent.includes("需求检") || intent.includes("[覆奏]");
}
