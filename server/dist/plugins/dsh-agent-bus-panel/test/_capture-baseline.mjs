// _capture-baseline.mjs — 采集 V7 文本节点基线（用于「信息不丢」超集守门）
//
// 用法：node test/_capture-baseline.mjs
//
// 关键纪律：基线必须在**目标快照**上采集。默认取 git HEAD 版本的 client.js
// （即"改动前"），这样才能证明"改后 ⊇ 改前"。
// 若显式传 --from-worktree，则用当前工作树（只在你确认改动不含信息删减时才这么做）。
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PANEL = path.resolve(HERE, "..");
const REPO = path.resolve(PANEL, "..", "..");
const CLIENT_REL = "plugins/dsh-agent-bus-panel/src/client.js";
const BASELINE = path.resolve(HERE, "fixtures", "v7-text-baseline.json");

const fromWorktree = process.argv.includes("--from-worktree");
let code;
let sourceCommit;
let sourceLabel;

if (fromWorktree) {
  code = fs.readFileSync(path.join(PANEL, "src", "client.js"), "utf8");
  sourceCommit = (() => { try { return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: REPO, encoding: "utf8" }).trim(); } catch { return "unknown"; } })();
  sourceLabel = "worktree";
} else {
  sourceCommit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: REPO, encoding: "utf8" }).trim();
  code = execFileSync("git", ["show", `${sourceCommit}:${CLIENT_REL}`], { cwd: REPO, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  sourceLabel = `git:${sourceCommit}`;
}

// ── 与 info-preserved.test.mjs 完全同款的桩（保证同源判定） ─────────────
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
const mod = captured.factory(requireStub);

// ── 与测试文件同款的富夹具（这里内联一份，避免循环依赖） ────────────────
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
function collectText(node, out = []) {
  if (node === null || node === undefined || node === false || node === true) return out;
  if (typeof node === "string") {
    const t = node.trim();
    if (t !== "" && !/^[▸▾·—\-/、，。:：\s]+$/.test(t)) out.push(t);
    return out;
  }
  if (typeof node === "number") { out.push(String(node)); return out; }
  if (Array.isArray(node)) { for (const n of node) collectText(n, out); return out; }
  if (typeof node === "object" && node.props) collectText(node.props.children, out);
  return out;
}

const View = mod.__ViewCourt;
if (typeof View !== "function") {
  console.error("FAIL: client 未导出 __ViewCourt");
  process.exit(1);
}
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
const texts = [...new Set(collectText(tree))].sort();

fs.mkdirSync(path.dirname(BASELINE), { recursive: true });
// 变更留痕：为什么基线与上一版不同（每次改基线必须说明，否则超集关卡会慢慢失去意义）
const rationale = process.env.BASELINE_RATIONALE || "";
const prev = fs.existsSync(BASELINE) ? JSON.parse(fs.readFileSync(BASELINE, "utf8")) : null;
const history = Array.isArray(prev?.history) ? prev.history.slice() : [];
if (rationale !== "") {
  const prevTexts = new Set(prev?.texts ?? []);
  const nowTexts = new Set(texts);
  const removed = [...prevTexts].filter((t) => !nowTexts.has(t));
  const added = [...nowTexts].filter((t) => !prevTexts.has(t));
  history.push({
    at: new Date().toISOString(),
    rationale,
    removed,
    added,
  });
}

fs.writeFileSync(
  BASELINE,
  JSON.stringify({ captured_at: new Date().toISOString(), source_commit: sourceLabel, count: texts.length, texts, history }, null, 1),
  "utf8",
);
if (history.length) {
  const last = history[history.length - 1];
  console.log(`  变更留痕：移除 ${last.removed.length} / 新增 ${last.added.length}`);
  for (const r of last.removed) console.log(`    - ${JSON.stringify(r)}`);
  for (const a of last.added) console.log(`    + ${JSON.stringify(a)}`);
}
console.log(`基线已写入 ${BASELINE}`);
console.log(`  来源 = ${sourceLabel}`);
console.log(`  文本节点 ${texts.length} 个`);
console.log("  前 8 个:", texts.slice(0, 8).map((t) => JSON.stringify(t)).join(" "));
