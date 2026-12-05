// info-preserved.test.mjs — 「信息不丢」超集守门（方案 §8.3 最后一条，最高优先硬关卡）
//
// 为什么这条最重要（方案原话）：
//   样式重构最常见的失败不是「不好看」，而是**悄悄少了一行信息**，而没人发现。
//
// 做法：把当前 V7 值房渲染出的**全部文本节点**收集成集合，
//   与基线比对。B 期起改为**双轨判据**（见下）。
//
// ── 双轨判据（B 期升级）──────────────────────────────────────────────────
// 单轨「⊇ 全部基线」在 B 期会**误报**：方案 §五 明确要求改 6 处文案
// （如「session_id 缺失·桥将跳过」→「无 session_id · 桥跳过」）。
// 若每次改文案都得整份重采基线，这条关卡就退化成"记录当下长什么样"，失去防丢能力。
//
// 所以拆成两轨：
//   ① **硬轨**：改后 ⊇ (git 基线 − 已登记文案改动)。任何**未登记**的节点消失 = 真丢信息 = 红。
//   ② **改轨**：已登记的每条改动，必须有对应新文案出现在改后文本里，
//      且（若声明了）原句要素仍在 title 中——防"说是改了其实删了"。
//
// 已登记改动＝`fixtures/v7-text-changes.json`，每条含 from/to/why。
// 新增文案改动必须同时更新该清单（这是有意的摩擦：改文案要过一道手续）。
//
// ── 两个基线文件的分工（别混）────────────────────────────────────────────
//   fixtures/v7-text-baseline.git.json  = **硬轨锚**，内容取自 A 期交付态 git:831b521，
//                                          永不追改。它是"信息不丢"的基准线。
//   fixtures/v7-text-baseline.json      = **滚动快照**，记录当前长什么样 + 历次变更留痕
//                                          （history 字段）。仅供追溯，不参与硬轨判定。
// 为什么分开：若让硬轨锚跟着每次改文案滚动，它就会退化成"记录当下"，
// 再也抓不到"悄悄少一行信息"——这正是本条关卡存在的唯一理由。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLIENT = path.resolve(HERE, "..", "src", "client.js");
const BASELINE_GIT = path.resolve(HERE, "fixtures", "v7-text-baseline.git.json");
const BASELINE_CUR = path.resolve(HERE, "fixtures", "v7-text-baseline.json");
const CHANGES = path.resolve(HERE, "fixtures", "v7-text-changes.json");

/** 加载 client.js（与 client.test.mjs 同款桩）。 */
function loadClient() {
  const code = fs.readFileSync(CLIENT, "utf8");
  let captured = null;
  const sandboxWindow = { __ModuleLoader__: { load: (def) => { captured = def } } };
  const doc = { createElement: () => ({ textContent: "", parentNode: null }), head: { appendChild() {} }, hidden: false };
  const ReactStub = {
    createElement: function (type, props) {
      const children = Array.prototype.slice.call(arguments, 2);
      return { type, props: Object.assign({}, props || {}, children.length ? { children } : {}) };
    },
    useState: (init) => [init, () => {}],
    useEffect: () => {},
    useRef: (v) => ({ current: v }),
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    memo: (c) => c,
    Fragment: "Fragment",
  };
  const requireStub = (id) => {
    if (id === "react") return ReactStub;
    throw new Error("unexpected require: " + id);
  };
  const fn = new Function("window", "document", "console", "globalThis", code + "\n//# sourceURL=client.js");
  fn(sandboxWindow, doc, { log() {}, error() {}, warn() {} }, sandboxWindow);
  assert.notEqual(captured, null, "__ModuleLoader__.load 必须被调用");
  return captured.factory(requireStub);
}

/** 收集渲染树里的所有文本节点（去空白、去纯符号）与全部 title 串。 */
function collect(node, texts = [], titles = []) {
  if (node === null || node === undefined || node === false || node === true) return { texts, titles };
  if (typeof node === "string") {
    const t = node.trim();
    if (t !== "" && !/^[▸▾·—\-/、，。:：\s]+$/.test(t)) texts.push(t);
    return { texts, titles };
  }
  if (typeof node === "number") { texts.push(String(node)); return { texts, titles }; }
  if (Array.isArray(node)) { for (const n of node) collect(n, texts, titles); return { texts, titles }; }
  if (typeof node === "object" && node.props) {
    if (typeof node.props.title === "string" && node.props.title !== "") titles.push(node.props.title);
    collect(node.props.children, texts, titles);
  }
  return { texts, titles };
}

/**
 * 富夹具：刻意造出**尽可能多**的可见分支（每多覆盖一个分支，超集判据就多守一处）。
 * 与 `test/_capture-baseline.mjs` 的夹具**必须同源**——否则基线与实测不同源，判据失效。
 */
function richCourt() {
  return {
    seats: { state: "ok", label: "编制健康", tone: "green", counts: { seats: 3, vacated: 1 }, failed: [], skipped: [] },
    duty: {
      source: "p2",
      note: "P2 duty 表为权威（P0 单表化）",
      p1: { entries: [] },
      p2: {
        entries: [
          { seat: "中书", tag: "session-tag-demo", agent_id: "zc-demo", session_id: "sess_abc", workspace: "d:/work/ws1" },
          { seat: "参议", tag: "session-tag-demo", agent_id: "dsh-demo", session_id: "session-45e2", workspace: "d:/work/ws1", acting: true },
          { seat: "章京", tag: "zcode-x", agent_id: "zx", workspace: "d:/work/ws2" },
        ],
      },
    },
    active: [
      { role_id: "zhongshu", role_title: "中书", name: "bus-zcode", agent_id: "zc-demo", ide: "zcode", in_roster: true, presence: "recent", last_seen_at: new Date(Date.now() - 60000).toISOString(), holding: [{ task_id: "t-1", status: "working" }], last_words: { summary: "正在复核", task_id: "t-1" } },
      { role_id: "canyi", role_title: "参议", name: "bus-dsh", agent_id: "dsh-demo", ide: "dsh", in_roster: true, presence: "active", last_seen_at: new Date(Date.now() - 5000).toISOString(), holding: [], last_words: null },
      { role_id: "zhangjing", role_title: "章京", name: "w-001", agent_id: "zj-1", ide: "codex", in_roster: false, presence: "idle", last_seen_at: null, holding: [], last_words: null },
      { role_id: "unassigned", role_title: "未封", name: "bus-codex", agent_id: "codex-demo", ide: "codex", in_roster: true, presence: "never", last_seen_at: null, holding: [], last_words: null },
    ],
    court: [],
    foreign: [
      { role_id: "quzhi", role_title: "去职", name: "bus-old", agent_id: "old-1", ide: "zcode", in_roster: false, presence: "idle", last_seen_at: null, holding: [], last_words: null },
    ],
    foreign_count: 1,
    foreign_with_actions: 0,
    pools: [
      {
        workspace_key: "d:/work/ws1",
        short: "ws1",
        seats: 5,
        occupied: 2,
        rows: [
          { seat: "池中书", occupied: true, agent_id: "dsh-demo", session_id: "session-45e2", routable: true, provincial: false },
          { seat: "池参议", occupied: false, routable: false, provincial: true },
          { seat: "池章京甲", occupied: true, agent_id: "zc-demo", session_id: "sess_abc", routable: false, provincial: false, acting: true },
          { seat: "池章京乙", occupied: false, routable: false, provincial: false },
          { seat: "池访客", occupied: false, routable: false, provincial: false, off_template: true },
        ],
      },
    ],
  };
}

function richSnap() {
  return {
    discipline: [
      { id: "D1", name: "分拣标记", verdict: "RED", detail: "13 / 58", offenders: ["t-1", "t-2"] },
      { id: "D2", name: "复核档位标记", verdict: "GREEN", detail: "58 / 58", offenders: [] },
      { id: "D3", name: "章京／检席标记（信息）", verdict: "NA", detail: "不适用", offenders: [] },
    ],
    levels: { counts: { F: 1, A: 50, S: 6, SSS: 1 }, missing: 49, total: 58, f_ratio: 0.017 },
    pollution: { ghost_count: 12 },
    diff: { dropped: 3 },
  };
}

function renderNow() {
  const mod = loadClient();
  const View = mod.__ViewCourt;
  assert.equal(typeof View, "function", "必须导出 __ViewCourt");
  const tree = View({
    court: richCourt(),
    snap: richSnap(),
    showForeign: true,
    onToggleForeign: () => {},
    showDormant: true,
    onToggleDormant: () => {},
    hiddenPools: [],
    onTogglePool: () => {},
    onSelect: () => {},
  });
  const { texts, titles } = collect(tree);
  return { texts: new Set(texts), titles };
}

// ── 轨①：硬轨（未登记消失 = 真丢信息）────────────────────────────────────

test("§8.3 信息不丢·硬轨：除已登记文案改动外，改后文本节点必须 ⊇ git 基线", () => {
  assert.ok(fs.existsSync(BASELINE_GIT), `git 基线必须存在：${BASELINE_GIT}（A 期交付态 413b8a8 的不变锚）`);
  const baseline = JSON.parse(fs.readFileSync(BASELINE_GIT, "utf8"));
  const gitTexts = new Set(baseline.texts);

  const registered = fs.existsSync(CHANGES) ? JSON.parse(fs.readFileSync(CHANGES, "utf8")) : { changes: [] };
  const allowedGone = new Set((registered.changes ?? []).map((c) => c.from));
  // 登记项必须真的在 git 基线里（防登记一个不存在的串来偷偷放宽判据）
  const bogus = [...allowedGone].filter((f) => !gitTexts.has(f));
  assert.deepEqual(bogus, [], `登记了基线里本来就没有的文案（疑似用来放宽判据）：${bogus.join(" | ")}`);

  const now = renderNow();
  const missing = [...gitTexts].filter((t) => !now.texts.has(t) && !allowedGone.has(t));
  assert.deepEqual(
    missing,
    [],
    `改后丢失了基线里的文本节点（且未在 v7-text-changes.json 登记）：\n` +
      missing.map((m) => `  - ${JSON.stringify(m)}`).join("\n"),
  );
});

// ── 轨②：改轨（登记项必须有对应新文案，且原句要素仍在 title）─────────────

test("§8.3 信息不丢·改轨：每条已登记改动都必须有新文案落地（防'说是改了其实删了'）", () => {
  assert.ok(fs.existsSync(CHANGES), `改动登记清单必须存在：${CHANGES}`);
  const { changes } = JSON.parse(fs.readFileSync(CHANGES, "utf8"));
  assert.ok(Array.isArray(changes) && changes.length > 0, "登记清单不得为空");
  const now = renderNow();

  const fails = [];
  for (const c of changes) {
    assert.ok(typeof c.from === "string" && typeof c.to === "string" && typeof c.why === "string",
      `每条登记须含 from/to/why：${JSON.stringify(c)}`);
    const toPresent = now.texts.has(c.to) || [...now.texts].some((t) => t.includes(c.to));
    if (!toPresent) fails.push(`新文案未出现：${JSON.stringify(c.to)}（原因：${c.why}）`);
    // 若声明了 titleMustContain，则原句要素必须仍在某个 title 里
    if (Array.isArray(c.titleMustContain)) {
      for (const frag of c.titleMustContain) {
        const inTitle = now.titles.some((t) => t.includes(frag));
        if (!inTitle) fails.push(`原句要素既不在正文也不在 title（真丢了）：${JSON.stringify(frag)}`);
      }
    }
  }
  assert.deepEqual(fails, [], fails.join("\n"));
});

test("§8.3 信息不丢：基线本身非空且规模合理（防空基线造成恒真假绿）", () => {
  for (const f of [BASELINE_GIT, BASELINE_CUR]) {
    if (!fs.existsSync(f)) continue;
    const b = JSON.parse(fs.readFileSync(f, "utf8"));
    assert.ok(Array.isArray(b.texts), `${path.basename(f)} texts 必须是数组`);
    assert.ok(b.texts.length >= 30, `${path.basename(f)} 文本节点太少（${b.texts.length}）——夹具没点亮分支会让判据形同虚设`);
    assert.ok(typeof b.captured_at === "string" && b.captured_at !== "", `${path.basename(f)} 须带采集时间`);
  }
});
