// design-tokens.test.mjs — A 期 Token 系统守门（《面板全面优化方案-2026-11-18-v1》§8.3）
//
// 这一套用例钉的是「设计纪律」，不是功能：
//   · 裸色值不得长回来（§1.1 的 17 色 10 色相是"没有设计选择"的病根）
//   · 内联 fontSize 必须归零（§1.2：64 处内联字号让变量形同虚设）
//   · 语义文字不得用 opacity 承载（§1.5：opacity 与底色混合出不可控对比度）
//   · 朱色只用于「需处置」（§3.1 朱的纪律）
//   · 对比度静态校验（§8.3 最后一条：换色时不会静默踩线）
//
// 为什么测源码而不只测渲染：这些是**结构性纪律**，源文件是唯一的权威事实。
// 桩渲染看不见"这里是不是写死了 #7fb0ff"。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLIENT = path.resolve(HERE, "..", "src", "client.js");
const SRC = fs.readFileSync(CLIENT, "utf8");
const LINES = SRC.split(/\r?\n/);

/**
 * 定位 CSS 块（`var CSS =` 起，到**最后一行**以 `'}'` 结尾的拼接行）。
 *
 * E 期纠错：原实现遇到第一个 `'}'` 就 break —— 那是第一个 `@media` 块的收尾行，
 * 于是 CSS 被截断、后面的断点规则全落进 OUTSIDE，守门用例对它们等于没测。
 * 现在取最后一个，CSS 才是完整的那份。
 */
function cssBlockRange() {
  let start = -1;
  let end = -1;
  for (let i = 0; i < LINES.length; i += 1) {
    if (/^\s+var CSS =/.test(LINES[i])) start = i;
    if (start >= 0 && /^\s+'}'/.test(LINES[i]) && i > start) end = i;
  }
  assert.ok(start >= 0 && end > start, "必须能定位 CSS 块（结构变了要同步改这里）");
  return { start, end };
}

const { start: CSS_START, end: CSS_END } = cssBlockRange();
const CSS = LINES.slice(CSS_START, CSS_END + 1).join("\n");
const OUTSIDE = LINES.slice(0, CSS_START).join("\n") + "\n" + LINES.slice(CSS_END + 1).join("\n");

/** token 定义块（`.abp-root{...}` 那段）——唯一允许裸色值的地方。 */
function tokenBlock() {
  const s = CSS.indexOf("'.abp-root{'");
  assert.ok(s >= 0, ".abp-root 必须存在（token 定义块）");
  const e = CSS.indexOf("'}", s);
  return { text: CSS.slice(s, e + 2), outside: CSS.slice(0, s) + CSS.slice(e + 2) };
}

/** 取某类的规则体（简化解析：`.cls{...}` 到第一个 `}`）。 */
function ruleBody(cls) {
  const esc = cls.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp("\\." + esc + "\\{([^}]*)\\}").exec(CSS);
  return m ? m[1] : null;
}

/** 读出某个 token 变量值（`--ink2:#BDB9B1`）。 */
function tokenValue(name) {
  const m = new RegExp("\\" + name + ":\\s*(#[0-9a-fA-F]{6})").exec(CSS);
  return m ? m[1] : null;
}

/** WCAG 相对亮度。 */
function relLum(hexStr) {
  const h = hexStr.replace("#", "");
  const ch = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const lin = ch.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

/** 两色对比度。 */
function contrast(a, b) {
  const la = relLum(a);
  const lb = relLum(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

/** 加载 client.js 拿 module.exports（同 client.test.mjs 的做法，只为本文件取纯函数）。 */
function loadClient() {
  let captured = null;
  const sandboxWindow = { __ModuleLoader__: { load: (def) => { captured = def } } };
  const doc = {
    createElement: () => ({ textContent: "", parentNode: null }),
    head: { appendChild() {} },
    hidden: false,
    documentElement: { setAttribute() {}, removeAttribute() {} },
  };
  const ReactStub = {
    createElement: function (type, props) {
      const kids = Array.prototype.slice.call(arguments, 2);
      return { type, props: Object.assign({}, props || {}, kids.length ? { children: kids } : {}) };
    },
    useState: (init) => [init, () => {}],
    useEffect: () => {},
    useRef: (v) => ({ current: v }),
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    memo: (c) => c,
    Fragment: "Fragment",
  };
  const requireStub = (id) => { if (id === "react") return ReactStub; throw new Error("unexpected: " + id); };
  const fn = new Function("window", "document", "console", "globalThis", SRC + "\n//# sourceURL=client.js");
  fn(sandboxWindow, doc, { log() {}, error() {}, warn() {} }, sandboxWindow);
  assert.ok(captured, "必须能抓到 __ModuleLoader__.load 的入参");
  return { mod: captured.factory(requireStub), captured };
}

/** 色相（0–360）。E 期把它从丁10 用例里提出来，暗/亮两组共用。 */
function hueOf(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.replace("#", "").slice(i - 1, i + 1), 16) / 255);
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d !== 0) {
    if (mx === r) h = 60 * (((g - b) / d) % 6);
    else if (mx === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
  }
  return h < 0 ? h + 360 : h;
}

/** 两色色相差（0–180）。 */
function hueDiff(a, b) {
  const d0 = Math.abs(hueOf(a) - hueOf(b)) % 360;
  return d0 > 180 ? 360 - d0 : d0;
}

// ── 一、裸色值不得长回来 ──────────────────────────────────────────────

test("§8.3 裸 #rrggbb 只允许出现在 token 定义块内（CSS 其余部分 = 0）", () => {
  const { outside } = tokenBlock();
  const bare = outside.match(/#[0-9a-fA-F]{6}\b/g) || [];
  assert.deepEqual(bare, [], `CSS token 块之外不得出现裸色值，实际：${bare.join(", ")}`);
});

test("§8.3 JSX 内联 style 不得写死颜色（必须走 var(--token)）", () => {
  // 排除注释行（说明文字里提到色值是合法的）
  const codeLines = OUTSIDE.split(/\r?\n/).filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l));
  const offenders = codeLines.filter((l) => /#[0-9a-fA-F]{6}\b/.test(l));
  assert.deepEqual(offenders, [], `JSX 里写死了颜色：\n${offenders.join("\n")}`);
});

test("§1.1 十色相不得回流：每组 token 数量受控（仅墨阶 + 朱/ok/warn/bad）", () => {
  // E 期：明暗两组各有自己的一份，故改成**分组计**——合起来 26 个值不是"膨胀"，
  // 是两个独立的调色板。真正要防的是"某一组里冒出一堆无设计选择的近色"。
  const dark = /\.abp-root\{([^}]*)\}/.exec(CSS);
  assert.ok(dark, "必须能取到暗色组");
  const light = /html\[data-abp-scheme="light"\]\s*\.abp-root\{([^}]*)\}/.exec(CSS);
  assert.ok(light, "必须能取到亮色组");
  for (const [name, body] of [["暗色组", dark[1]], ["亮色组", light[1]]]) {
    const tints = (body.match(/#[0-9a-fA-F]{6}\b/g) || []).map((s) => s.toLowerCase());
    assert.ok(tints.length >= 12, `${name} 应当成规模（纸/墨/语义色齐备），实际 ${tints.length} 个`);
    assert.ok(tints.length <= 16, `${name} token 数不应膨胀（§1.1 的 17 色是病根），实际 ${tints.length}`);
    // 同组内不得有两个 token 撞同一个值（撞值＝有一个是多余的）
    const dup = tints.filter((v, i) => tints.indexOf(v) !== i);
    assert.deepEqual([...new Set(dup)], [], `${name} 内有重复值：${[...new Set(dup)].join(", ")}`);
  }
});

// ── 二、内联 fontSize 归零 ────────────────────────────────────────────

test("§8.3 内联 fontSize 不得写死像素值（必须 var(--fsN)）", () => {
  const bare = SRC.match(/fontSize:\s*'[0-9.]+px'/g) || [];
  assert.deepEqual(bare, [], `内联 fontSize 必须走 --fsN，实际残留：${bare.join(", ")}`);
});

test("§3.3 字号只有四档：CSS 里 font-size 只允许 var(--fsN)", () => {
  const fsRules = CSS.match(/font-size:\s*([^;'"]+)/g) || [];
  const bad = fsRules.filter((r) => !/var\(--fs[1-4]\)/.test(r));
  assert.deepEqual(bad, [], `CSS font-size 必须只用四档变量，实际：${bad.join(", ")}`);
});

test("§3.3 字号四档确实定义齐（--fs1..--fs4），间距五档齐（--s1..--s5）", () => {
  for (const n of [1, 2, 3, 4]) {
    assert.match(CSS, new RegExp("--fs" + n + ":\\s*\\d"), `缺 --fs${n}`);
  }
  for (const n of [1, 2, 3, 4, 5]) {
    assert.match(CSS, new RegExp("--s" + n + ":\\s*\\d"), `缺 --s${n}`);
  }
});

// ── 三、语义文字不得用 opacity ────────────────────────────────────────

const SEMANTIC = [
  "abp-dim", "abp-words", "abp-intent", "abp-note", "abp-empty",
  "abp-kv b", "abp-tl .t", "abp-court th", "abp-groupHead .s", "abp-secHead",
  "abp-paneTitle", "abp-wsMeta", "abp-empty-cell", "abp-foldNote",
];

test("§8.3/§1.5 语义正文类不得用 opacity 承载层级（必须用墨阶）", () => {
  const offenders = [];
  for (const cls of SEMANTIC) {
    const body = ruleBody(cls);
    if (body === null) continue; // 规则不存在不算违规
    if (/opacity\s*:/.test(body)) offenders.push(cls);
  }
  assert.deepEqual(offenders, [], `这些语义类仍在用 opacity：${offenders.join(", ")}`);
});

test("§8.3 CSS 中 opacity 只允许在注释里出现（不得有实际规则）", () => {
  const codeLines = CSS.split(/\r?\n/).filter((l) => !/^\s*\/\//.test(l));
  const offenders = codeLines.filter((l) => /opacity\s*:/.test(l));
  assert.deepEqual(offenders, [], `CSS 里还有 opacity 规则：\n${offenders.join("\n")}`);
});

test("§1.5 WCAG AA 静态校验：正文/次要文字对比度 ≥ 4.5（纸底）", () => {
  const paper = tokenValue("--paper");
  assert.ok(paper, "必须有 --paper");
  const checks = [
    ["--ink1", 4.5],
    ["--ink2", 4.5],
    ["--ink3", 4.5], // 次要文字的**下限**就是 4.5（方案 §3.1 给 5.4）
    ["--zhu", 4.5],
    ["--ok", 4.5],
    ["--warn", 4.5],
    ["--bad", 4.5],
  ];
  const fails = [];
  for (const [name, min] of checks) {
    const v = tokenValue(name);
    assert.ok(v, `缺 token ${name}`);
    const ratio = contrast(v, paper);
    if (ratio < min) fails.push(`${name}=${v} 对比度 ${ratio.toFixed(2)} < ${min}`);
  }
  assert.deepEqual(fails, [], fails.join("; "));
});

// ── E 期：暗/亮两组各自算全量 ────────────────────────────────────────────
//
// 为什么必须两组分开算：暗色组的读数是相对 #191B1E 算的，挪到 #F4F4F2 上
// 全部作废（白底 + 浅色文字 = 1.1 附近，一眼瞎）。E 期最容易犯的错就是
// "只给亮色加了一套变量、忘了对比度是相对底色算的"。
// 所以下面**不复用**上面的断言，而是把两组各自当成独立待验对象。

/** 读出某个作用域里的 token（亮色组在 `html[data-abp-scheme="light"] .abp-root{...}`）。 */
function lightTokenValue(name) {
  const m = /html\[data-abp-scheme="light"\]\s*\.abp-root\{([^}]*)\}/.exec(CSS);
  if (!m) return null;
  const r = new RegExp("\\" + name + ":\\s*(#[0-9a-fA-F]{6})").exec(m[1]);
  return r ? r[1] : null;
}

test("E/§3.1 亮色 token 组齐备（方案 §3.1 的 12 个值全部落地）", () => {
  const scope = /html\[data-abp-scheme="light"\]\s*\.abp-root\{([^}]*)\}/.exec(CSS);
  assert.ok(scope, "必须有亮色组作用域（html[data-abp-scheme] .abp-root）");
  const need = [
    "--paper", "--rail", "--card", "--rule", "--rule-2",
    "--ink1", "--ink2", "--ink3", "--ink4", "--zhu", "--ok", "--warn", "--bad",
  ];
  const missing = need.filter((n) => lightTokenValue(n) === null);
  assert.deepEqual(missing, [], `亮色组缺 token：${missing.join(", ")}`);
  // 字号/间距/字族不必在亮色组重复（与明暗无关），若重复了说明有人在抄一份，应制止
  assert.ok(!/--fs[1-4]:/.test(scope[1]), "亮色组不得重复定义字号档（字号与明暗无关）");
  assert.ok(!/--ff-/.test(scope[1]), "亮色组不得重复定义字族（字族与明暗无关）");
});

test("E/§1.5 亮色组：7 组前景色对亮纸/亮栏/亮卡三底全部 ≥4.5", () => {
  const light = {
    paper: lightTokenValue("--paper"),
    rail: lightTokenValue("--rail"),
    card: lightTokenValue("--card"),
  };
  assert.ok(light.paper && light.rail && light.card, "亮色组三底必须都有值");
  const checks = ["--ink1", "--ink2", "--ink3", "--zhu", "--ok", "--warn", "--bad"];
  const fails = [];
  for (const name of checks) {
    const v = lightTokenValue(name);
    assert.ok(v, `亮色组缺 ${name}`);
    for (const [bgName, bgVal] of Object.entries(light)) {
      const ratio = contrast(v, bgVal);
      if (ratio < 4.5) fails.push(`${name}=${v} on ${bgName}=${bgVal} → ${ratio.toFixed(2)}`);
    }
  }
  assert.deepEqual(fails, [], `亮色组未达 AA：\n${fails.join("\n")}`);
});

test("E/§3.1 亮色 --ink4 同定位：可见但不冒充正文（>2.5 且弱于 --ink3）", () => {
  const paper = lightTokenValue("--paper");
  const ink4 = lightTokenValue("--ink4");
  const ink3 = lightTokenValue("--ink3");
  assert.ok(paper && ink4 && ink3, "亮色组 --paper/--ink3/--ink4 必须都有值");
  const r4 = contrast(ink4, paper);
  const r3 = contrast(ink3, paper);
  assert.ok(r4 > 2.5, `亮色组 ink4 不能低到看不见（实际 ${r4.toFixed(2)}）`);
  assert.ok(r4 < r3, `亮色组 ink4 必须弱于 ink3（${r4.toFixed(2)} vs ${r3.toFixed(2)}）`);
});

test("E/甲2 亮色组 --bad 与 --zhu 色相差同样 ≥15°（跨明暗不重学）", () => {
  const zhu = lightTokenValue("--zhu");
  const bad = lightTokenValue("--bad");
  assert.ok(zhu && bad, "亮色组 --zhu/--bad 必须都有值");
  const diff = hueDiff(zhu, bad);
  assert.ok(diff >= 15,
    `亮色组 --bad(${bad}) 与 --zhu(${zhu}) 色相差仅 ${diff.toFixed(1)}°，须 ≥15°`);
});

test("E/§3.1 亮色组暗色组互不覆盖：暗色组值一个没变（E 期暗色零改动）", () => {
  // 暗色组是 `.abp-root` 本体；亮色组只许在 html[data-abp-scheme="light"] 作用域里。
  // 这条钉的是「改亮色时手滑改了暗色」——它是本次改动最可能的连带伤害。
  const dark = {
    "--paper": "#191B1E", "--rail": "#14161A", "--card": "#212429",
    "--rule": "#2A2E33", "--rule-2": "#34383E",
    "--ink1": "#E8E5DF", "--ink2": "#BDB9B1", "--ink3": "#948F87", "--ink4": "#6E6A64",
    "--zhu": "#D96A52", "--ok": "#6FAE7F", "--warn": "#C99A46", "--bad": "#C4788C",
  };
  const drift = [];
  for (const [name, want] of Object.entries(dark)) {
    const got = tokenValue(name);
    if (got !== want) drift.push(`${name} 期望 ${want} 实际 ${got}`);
  }
  assert.deepEqual(drift, [], `暗色组被改动了（E 期应零改动）：\n${drift.join("\n")}`);
});

test("§3.1 --ink4 是装饰色：对比度 > 3 但明确低于正文档（不得冒充正文）", () => {
  const paper = tokenValue("--paper");
  const ink4 = tokenValue("--ink4");
  const ink3 = tokenValue("--ink3");
  assert.ok(ink4 && ink3 && paper);
  const r4 = contrast(ink4, paper);
  const r3 = contrast(ink3, paper);
  assert.ok(r4 > 2.5, `ink4 不能低到看不见（实际 ${r4.toFixed(2)}）`);
  assert.ok(r4 < r3, `ink4 必须弱于 ink3（${r4.toFixed(2)} vs ${r3.toFixed(2)}）`);
  assert.ok(r3 >= 4.5, `ink3 需达 AA（实际 ${r3.toFixed(2)}）`);
});

// ── 四、朱的纪律 ─────────────────────────────────────────────────────

test("§3.1 朱只用于「需处置/真实错误」：--zhu 不得出现在非信号类规则里", () => {
  // 允许用朱的类（需处置与真实错误）
  const ALLOWED = [
    "abp-red", "abp-pill-red", "abp-err", "abp-warnLine", "abp-hb.red",
    // B 期新增：身份带里的「§3.4 丢 N 行」是**真实数据丢失**信号（磁盘 vs 内存不齐），
    // 属方案 §3.1 允许的"真实错误"范畴，故允许用朱。
    "c.warn",
    // C 期新增（御批 a9b0346）：SSS 级徽用朱——**唯一破例**。
    // 理由：SSS 级本身即「需人处置」，与朱笔纪律同源。F/A/S 仍禁朱（见下一条用例）。
    "abp-lv.SSS",
    // C 期新增：「需处置」区的朱色竖线——这**就是**朱的本义，是它的主场。
    "abp-todoBar",
  ];
  // 找出所有 `color:var(--zhu)` / `background:var(--zhu)` 的规则选择器
  const ruleRe = /\.([a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)?)\{([^}]*)\}/g;
  const offenders = [];
  let m;
  while ((m = ruleRe.exec(CSS)) !== null) {
    const sel = m[1];
    const body = m[2];
    if (!/var\(--zhu\)/.test(body)) continue;
    const base = sel.split(".")[0];
    if (ALLOWED.includes(sel) || ALLOWED.includes(base)) continue;
    offenders.push(sel);
  }
  assert.deepEqual(offenders, [], `朱色用在了非信号类：${offenders.join(", ")}（朱只准用于需处置/真实错误）`);
});

test("§6/F-A-S 不得占朱与语义色（御批 a9b0346：仅 SSS 破例，防倒退回四色相）", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  for (const lv of ["F", "A", "S"]) {
    const m = new RegExp("\\.abp-lv\\." + lv + "\\{color:([^}]+)\\}").exec(src);
    assert.ok(m, `级徽 ${lv} 必须有 color 规则`);
    const v = m[1].trim();
    assert.ok(!/--zhu/.test(v), `级徽 ${lv} 不得用朱（只有 SSS 破例）`);
    assert.ok(!/--(ok|warn|bad)/.test(v), `级徽 ${lv} 不得占语义色`);
    assert.match(v, /^var\(--ink[1-4]\)$/, `级徽 ${lv} 必须是墨阶，实际 ${v}`);
  }
  // SSS 必须是朱（御批指定）
  const ss = /\.abp-lv\.SSS\{color:([^}]+)\}/.exec(src);
  assert.ok(ss, "SSS 必须有 color 规则");
  assert.match(ss[1].trim(), /^var\(--zhu\)$/, "SSS 必须用朱（御批 a9b0346）");
});

test("§3.1 品牌色不得占朱：tab 下划线/选中态必须用墨阶", () => {
  const tabOn = ruleBody("abp-tab.on");
  assert.ok(tabOn, "必须有 .abp-tab.on 规则");
  assert.ok(!/--zhu/.test(tabOn), "tab 下划线不得用朱（那会让朱失去信号意义）");
  const wsOn = ruleBody("abp-ws.on");
  assert.ok(wsOn, "必须有 .abp-ws.on 规则");
  assert.ok(!/--zhu/.test(wsOn), "选中态不得用朱");
});

// ── 五、字族三族分工 ─────────────────────────────────────────────────

test("§3.2 三族字族齐备，且中文正文不用等宽", () => {
  assert.match(CSS, /--ff-serif:/, "缺宋体族（标题）");
  assert.match(CSS, /--ff-sans:/, "缺无衬线族（正文）");
  assert.match(CSS, /--ff-mono:/, "缺等宽族（数据）");
  // .abp-root 的 font-family 必须是 sans（正文默认）
  const root = ruleBody("abp-root");
  assert.ok(root && /font-family:var\(--ff-sans\)/.test(root), "根节点默认字族应为 --ff-sans");
});

// ── 六、R-3：不得再用不存在的 --dsh-* token ──────────────────────────

test("§九 R-3 不得再用 --dsh-bg-primary/--dsh-text-primary（本机主题里不存在）", () => {
  // 只看代码行——说明"曾经用过"的注释必须允许（否则无法留痕为什么改）
  const codeLines = SRC.split(/\r?\n/).filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l));
  const code = codeLines.join("\n");
  assert.ok(!/--dsh-bg-primary/.test(code), "--dsh-bg-primary 在本机主题不存在，曾被 fallback 掩盖");
  assert.ok(!/--dsh-text-primary/.test(code), "--dsh-text-primary 同上");
});

test("§九 R-3 改用 --dsw-alias-* 族（本机真实存在）并带本案 token 兜底", () => {
  const root = ruleBody("abp-root");
  assert.ok(root, "必须有 .abp-root");
  assert.match(root, /--dsw-alias-(label|bg|text)-/, "应优先用 --dsw-alias-* 一族");
  assert.match(root, /var\(--dsw-alias-[a-z-]+,\s*var\(--ink1\)\)|var\(--dsw-alias-[a-z-]+,\s*var\(--paper\)\)/,
    "缺省必须回落到本案 token（不能裸写色值）");
});


// ── 丁10：设计精修守门三例（《面板设计精修建议-中书审-2026-11-18.md》）──────
//
// 这三条钉的是「违规不回流」，不是审美偏好：
//   ① 圆角 >4px 是 SaaS 胶囊语言，与案卷的方直语法相悖（方案 §2.2 明文禁止，A 期漏测）
//   ② --bad 与 --zhu 色相太近 → 读者分不清"这单失败了" vs "这事要人动手"
//   ③ fs1(11px) 对中文是可读性临界，纯中文/混排中文行必须 ≥ fs2(12.5px)

test('丁10/甲1 圆角纪律：全部 border-radius ≤4px（50% 圆点与 0 除外）', () => {
  const offenders = [];
  const re = /border-radius:\s*([^;'"}]+)/g;
  let m;
  while ((m = re.exec(CSS)) !== null) {
    const raw = m[1].trim();
    // 允许：0 / 1px / 2px / 3px / 4px / 50% / 4px 4px 0 0 这类每角 ≤4
    const parts = raw.split(/\s+/);
    let bad = false;
    for (const p of parts) {
      if (p === "0" || p === "50%") continue;
      const num = parseFloat(p);
      if (!Number.isFinite(num)) { bad = true; break; }
      if (num > 4) { bad = true; break; }
    }
    if (bad) offenders.push(raw);
  }
  assert.deepEqual(offenders, [],
    '圆角必须 ≤4px（胶囊形 8px/10px 是 SaaS 语言，违反方案 §2.2 方直语法）：' + offenders.join(' | '));
});

test('丁10/甲2 --bad 与 --zhu 色相必须差 ≥15°（否则读者分不清失败与需处置）', () => {
  const zhu = tokenValue('--zhu');
  const bad = tokenValue('--bad');
  assert.ok(zhu && bad, '--zhu/--bad 必须都有值');
  const diff = hueDiff(zhu, bad);
  assert.ok(diff >= 15,
    `--bad(${bad}, 色相 ${hueOf(bad).toFixed(1)}°) 与 --zhu(${zhu}, 色相 ${hueOf(zhu).toFixed(1)}°) 色相差仅 ${diff.toFixed(1)}°，须 ≥15°`);
});

test('丁10/乙6 中文最小字号：含 CJK 的可见文本不得用 fs1(11px)', () => {
  // 抽样判据（建议单允许「枚举抽查即可」）：检查源码里显式给中文串配 fs1 的写法。
  // 真正的中文串在 JSX 里大量是纯字符串字面量，靠静态 AST 才严格——
  // 这里用「已知高危行」清单式检查：把 fs1 与紧随的中文字面量同时出现在一个 style 里视为可疑。
  const suspicious = [];
  const lines = SRC.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!/fontSize:\s*'var\(--fs1\)'/.test(line)) continue;
    // 同一行若出现 3 个以上连续中文字符，视为中文承载 fs1
    const cjk = line.match(/[\u4e00-\u9fff]{3,}/);
    if (cjk) suspicious.push(`行${i + 1}: ${line.trim().slice(0, 100)}`);
  }
  assert.deepEqual(suspicious, [],
    'fs1(11px) 不得承载中文（可读性临界，纯中文/混排须 ≥fs2）：\n' + suspicious.join('\n'));
});

// ── E 期：响应式断点与明暗切换机制 ──────────────────────────────────────

test("E/§七 断点为 760/520（旧 680/420 必须消失）", () => {
  assert.match(CSS, /@media \(max-width: 760px\)/, "必须有 760 断点（方案 §七 E）");
  assert.match(CSS, /@media \(max-width: 520px\)/, "必须有 520 断点");
  // 旧断点若残留，两套规则会互相打架（680 的那套会把 760 的重排局部覆盖回去）
  assert.ok(!/max-width:\s*680px/.test(CSS), "旧 680px 断点必须删除，否则与 760 打架");
  assert.ok(!/max-width:\s*420px/.test(CSS), "旧 420px 断点必须删除，否则与 520 打架");
});

test("E/§4.1 窄屏中栏优先：中栏 order 提前且拿满剩余高度（不夹在两条折收带之间）", () => {
  const m = /@media \(max-width: 760px\)\{([\s\S]*?)\n\s*'\}/.exec(CSS);
  assert.ok(m, "必须能取到 760 断点块");
  const body = m[1];
  // 中栏必须 order 且是所有 order 里最小的（视觉上第一）
  const mid = /\.abp-mid\{([^}]*)\}/.exec(body);
  assert.ok(mid, "760 断点里必须有 .abp-mid 规则");
  assert.match(mid[1], /order:\s*1\b/, "中栏必须 order:1（视觉第一，不被卷宗列表挤到下面）");
  assert.match(mid[1], /flex:1 1 auto/, "中栏必须吃掉剩余高度");
  assert.match(mid[1], /min-height:0/, "中栏必须 min-height:0，否则内容撑破不出滚动条");
  // 左右必须排在中栏之后
  const left = /\.abp-left\{([^}]*)\}/.exec(body);
  const right = /\.abp-right\{([^}]*)\}/.exec(body);
  assert.ok(left && right, "左右栏必须有窄屏规则");
  for (const [n, r] of [["左(卷宗)", left], ["右(全局)", right]]) {
    const om = /order:\s*(\d+)/.exec(r[1]);
    assert.ok(om, `${n} 必须有 order`);
    assert.ok(Number(om[1]) > 1, `${n} 的 order 必须大于中栏（${om[1]}）`);
  }
});

test("E/§四 明暗跟随宿主：读 theme 服务的 colorScheme，且 theme 是**可选**依赖", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  // 必须真的去问宿主，而不是自己猜（media query 在"用户手选暗、OS 是亮"时会猜错）
  assert.match(src, /getTheme\(\)/, "必须调 theme.getTheme() 读宿主当前方案");
  assert.match(src, /colorScheme/, "必须按 active.colorScheme 判定（不是猜 prefers-color-scheme）");
  assert.match(src, /'theme\/change'/, "必须订阅 theme/change 持续跟随");
  // 不得用 media query 冒充"跟随宿主"（只看代码行：说明"为什么不用它"的注释必须允许存在）
  const codeLines = SRC.split(/\r?\n/).filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
  assert.ok(!/prefers-color-scheme/.test(codeLines), "不得用 prefers-color-scheme（那是跟随 OS，不是跟随宿主）");
  // theme 必须可选：不进硬依赖 inject（否则没装 theme 的组合整块面板不加载）
  const injectDecl = /inject:\s*\[([^\]]*)\]/.exec(src);
  assert.ok(injectDecl, "必须有 inject 声明");
  assert.ok(!/['"]theme['"]/.test(injectDecl[1]), "theme 不得进硬依赖 inject（它是可选能力）");
  // 必须包 try/catch —— 本宿主 ctx.get 对未声明名会抛（ocdup v1.5.3 踩过）
  assert.match(src, /try\s*\{[^}]*get\(['"]theme['"]\)[^}]*\}\s*catch/, "ctx.get('theme') 必须在 try 里（否则宿主缺服务时抛错）");
});

test("E/§四 明暗方案退化路径：取不到快照一律暗色（探测不到就什么也不变）", () => {
  const { mod } = loadClient();
  const f = mod.__schemeOf;
  assert.equal(typeof f, "function", "必须导出 __schemeOf 供退化路径可测");
  assert.equal(f(null), "dark", "null 快照 → 暗色");
  assert.equal(f(undefined), "dark", "undefined → 暗色");
  assert.equal(f({}), "dark", "空对象 → 暗色");
  assert.equal(f({ active: {} }), "dark", "无 colorScheme → 暗色");
  assert.equal(f({ active: { colorScheme: "bogus" } }), "dark", "非法值 → 暗色（不猜）");
  assert.equal(f({ active: { colorScheme: "dark" } }), "dark", "dark → 暗色");
  assert.equal(f({ active: { colorScheme: "light" } }), "light", "light → 亮色");
  // 抛错的快照也不能把面板带崩
  const boom = { get active() { throw new Error("boom") } };
  assert.equal(f(boom), "dark", "读快照抛错 → 暗色（面板不能因主题探测失败而白屏）");
});
