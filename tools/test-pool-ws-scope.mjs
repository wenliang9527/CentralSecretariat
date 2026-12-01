// test-pool-ws-scope.mjs — 池席发现与名册的 ws 判据回归（t-0363，左相 2026-11-30）。
//
// 为什么单独立这个文件：被测的两处都是「潜伏缺陷」——现网三个池文件里同 agent 只在一个 ws
// 有 occupancy（KEYuser 池今已清空），故 bug 不显形。必须用隔离夹具把「同 agent 两 ws 都有池条目」
// 这个形态造出来才咬得住。旧码在该形态下返回 readdir 首命中（目录序平台相关），实测拿到别区 sid。
//
// 覆盖：
//   ①discoverPoolSeat 按 workspace_key 过滤（同 agent 两 ws → 拿本 ws 的）；
//   ②discoverPoolSeat 零命中抛「未在座」；
//   ③discoverPoolSeat 缺 workspace_key 的池文件不参与匹配（不猜）；
//   ④loadRoster 分 ws（跨 ws 池占用不进本 ws 名册）；
//   ⑤loadRoster 旧语义向后兼容（ws 省略＝全收）；
//   ⑥loadRoster 全局身份（seats/principals）不分 ws 照旧全收。
//
// extract 法：不 mock bus-watch（它有顶层副作用），按源码抽纯逻辑复刻探针——
// 与 test-mimo-exec / test-probe-mcode-sidecar 同款先例。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

// 造一个隔离 home：两池文件同 agent 不同 ws（正是 bug 形态）
// 临时目录登记表：测试跑完统一清（否则每跑一次在 .tmp-diag 留一堆空壳——本单实测攒了 70 个）
const TEMP_DIRS = [];
process.on("exit", () => {
  for (const d of TEMP_DIRS) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 尽力 */ } }
});

function mkHome(pools) {
  fs.mkdirSync(path.join(HERE, "..", ".tmp-diag"), { recursive: true });
  const home = fs.mkdtempSync(path.join(HERE, "..", ".tmp-diag", "poolws-"));
  TEMP_DIRS.push(home);
  fs.mkdirSync(path.join(home, "identity-pools"), { recursive: true });
  for (const [name, body] of Object.entries(pools)) {
    fs.writeFileSync(path.join(home, "identity-pools", name), JSON.stringify(body));
  }
  return home;
}

// 复刻改后 discoverPoolSeat 的判据（源码同源：bus-watch.mjs discoverPoolSeat 段）
function discoverReplica(home, seat) {
  const poolDir = path.join(home, "identity-pools");
  let files = [];
  try { files = fs.readdirSync(poolDir).filter((f) => f.endsWith(".json")); } catch { /* 无池 */ }
  const normPoolWs = (p) => String(p ?? "").replace(/\\/g, "/").toLowerCase().replace(/\/+$/, "");
  const wantWs = normPoolWs(seat.ws);
  const hits = [];
  let wsKeyMissing = 0;
  for (const f of files) {
    let p;
    try { p = JSON.parse(fs.readFileSync(path.join(poolDir, f), "utf8")); } catch { continue; }
    const fileWs = normPoolWs(p?.workspace_key);
    if (fileWs === "") { wsKeyMissing += 1; continue; }
    if (fileWs !== wantWs) continue;
    const occ = (p?.occupancy ?? []).find((o) => o?.agent_id === seat.agent);
    if (occ) hits.push({ file: f, occ });
  }
  if (hits.length === 0) throw new Error(`未在座（wsKeyMissing=${wsKeyMissing}）`);
  if (hits.length > 1) hits.sort((a, b) => String(b.occ.claimed_at ?? "").localeCompare(String(a.occ.claimed_at ?? "")));
  return hits[0].occ.session_id ?? `pool:${hits[0].file}`;
}

const TWO_POOLS = {
  "aaa-first.json": { schema_version: 1, workspace_key: "d:/proj/ws-a", occupancy: [{ agent_id: "mimo-demo", session_id: "ses_AAAA" }] },
  "zzz-second.json": { schema_version: 1, workspace_key: "d:/proj/ws-b", occupancy: [{ agent_id: "mimo-demo", session_id: "ses_BBBB" }] },
};

test("① discoverPoolSeat 按 workspace_key 过滤：同 agent 两 ws → 拿本 ws 的（旧码拿 readdir 首命中）", () => {
  const home = mkHome(TWO_POOLS);
  // aaa-first 在 readdir 序靠前，旧码会返回 ses_AAAA（错投）
  assert.equal(discoverReplica(home, { agent: "mimo-demo", ws: "d:/proj/ws-b" }), "ses_BBBB", "ws-b 席必须拿到 ws-b 的 sid");
  assert.equal(discoverReplica(home, { agent: "mimo-demo", ws: "d:/proj/ws-a" }), "ses_AAAA", "ws-a 席必须拿到 ws-a 的 sid");
});

test("①b ws 归一：反斜杠/大写/尾斜杠不得影响匹配", () => {
  const home = mkHome(TWO_POOLS);
  assert.equal(discoverReplica(home, { agent: "mimo-demo", ws: "D:\\proj\\WS-B\\" }), "ses_BBBB");
});

test("② 零命中抛「未在座」（沿用原语义，不静默返回 undefined）", () => {
  const home = mkHome(TWO_POOLS);
  assert.throws(() => discoverReplica(home, { agent: "nobody", ws: "d:/proj/ws-a" }), /未在座/);
  assert.throws(() => discoverReplica(home, { agent: "mimo-demo", ws: "d:/proj/ws-c" }), /未在座/, "ws 不符也是零命中");
});

test("③ 池文件缺 workspace_key → 不参与匹配（不猜、不兜底全收）", () => {
  const home = mkHome({
    "no-ws.json": { schema_version: 1, occupancy: [{ agent_id: "mimo-demo", session_id: "ses_NO_WS" }] },
  });
  assert.throws(() => discoverReplica(home, { agent: "mimo-demo", ws: "d:/proj/ws-a" }), /未在座/, "缺 ws 键的池文件不得成为投递依据");
});

test("③b 同 ws 多命中取 claimed_at 最新（不赌目录序）", () => {
  const home = mkHome({
    "p1.json": { schema_version: 1, workspace_key: "d:/proj/ws-a", occupancy: [{ agent_id: "x", session_id: "ses_OLD", claimed_at: "2026-01-01T00:00:00Z" }] },
    "p2.json": { schema_version: 1, workspace_key: "d:/proj/ws-a", occupancy: [{ agent_id: "x", session_id: "ses_NEW", claimed_at: "2026-06-01T00:00:00Z" }] },
  });
  assert.equal(discoverReplica(home, { agent: "x", ws: "d:/proj/ws-a" }), "ses_NEW");
});

// ---------- loadRoster 分 ws（wake-core.mjs）----------
// 直接 import 真实现（wake-core 是纯库、无顶层副作用），不复制。
const { loadRoster } = await import(pathToFileURL(path.join(ROOT, "tools", "lib", "wake-core.mjs")).href);

function mkRosterHome() {
  fs.mkdirSync(path.join(HERE, "..", ".tmp-diag"), { recursive: true });
  const home = fs.mkdtempSync(path.join(HERE, "..", ".tmp-diag", "rosterws-"));
  TEMP_DIRS.push(home);
  fs.mkdirSync(path.join(home, "identity-pools"), { recursive: true });
  fs.writeFileSync(path.join(home, "seats.json"), JSON.stringify({ schema_version: 1, seats: [{ agent_id: "seat-global" }], vacated: [] }));
  fs.writeFileSync(path.join(home, "principals.json"), JSON.stringify({ schema_version: 1, principals: [{ agent_id: "principal-global" }], issued: [] }));
  fs.writeFileSync(path.join(home, "identity-pools", "pool-a.json"), JSON.stringify({ schema_version: 1, workspace_key: "d:/proj/ws-a", occupancy: [{ agent_id: "only-in-A", session_id: "sA" }] }));
  fs.writeFileSync(path.join(home, "identity-pools", "pool-b.json"), JSON.stringify({ schema_version: 1, workspace_key: "d:/proj/ws-b", occupancy: [{ agent_id: "only-in-B", session_id: "sB" }] }));
  return home;
}

test("④ loadRoster 分 ws：跨 ws 池占用不进本 ws 名册（幽灵判据跨项目失效面收口）", () => {
  const home = mkRosterHome();
  const a = loadRoster(home, "d:/proj/ws-a");
  assert.ok(a.has("only-in-A"), "本 ws 的池占用必须在内");
  assert.ok(!a.has("only-in-B"), "他 ws 的池占用必须不在内（旧码会收进来）");
  const b = loadRoster(home, "d:/proj/ws-b");
  assert.ok(b.has("only-in-B") && !b.has("only-in-A"), "反向同理");
});

test("⑤ loadRoster 旧语义向后兼容：ws 省略＝全收（不破坏既有调用方）", () => {
  const home = mkRosterHome();
  const all = loadRoster(home);
  assert.ok(all.has("only-in-A") && all.has("only-in-B"), "省略 ws 时保持旧行为全收");
});

test("⑥ 全局身份不分 ws：seats/principals/system 恒在", () => {
  const home = mkRosterHome();
  const a = loadRoster(home, "d:/proj/ws-a");
  assert.ok(a.has("system"), "system 恒含");
  assert.ok(a.has("seat-global"), "seats 是全局编制，不按 ws 过滤");
  assert.ok(a.has("principal-global"), "principals 是全局身份证，不按 ws 过滤");
});

test("⑥b loadRoster 传空串 ws 视同无值（防「传空串把名册清空」）", () => {
  const home = mkRosterHome();
  const r = loadRoster(home, "");
  assert.ok(r.has("only-in-A") && r.has("only-in-B"), "空串不当作一个 ws 去过滤");
});

// ---------- 结构锚：防「复刻与真源码漂移」 ----------
// 上面 ①–③b 测的是复刻逻辑。复刻有个天然风险：源码改了、复刻没跟着改，测试照样绿。
// 故加结构锚，把复刻所依赖的判据行逐字钉在真源码上——源码若被改掉任一判据，本锚先红。
test("⑦ 结构锚：discoverPoolSeat 的三条判据在真源码里逐字在位", () => {
  const src = fs.readFileSync(path.join(ROOT, "tools", "bus-watch.mjs"), "utf8");
  const i = src.indexOf("async function discoverPoolSeat");
  assert.ok(i > 0, "discoverPoolSeat 必须存在");
  const fn = src.slice(i, src.indexOf("\n}", i) + 2);
  assert.match(fn, /const fileWs = normPoolWs\(p\?\.workspace_key\)/, "★ws 锚必须取自池文件 workspace_key——取 seat.ws 即恒真自证，过滤形同虚设（2026-11-30 右相终检变异抓的盲区）");
  assert.match(fn, /if \(fileWs === ""\) \{ wsKeyMissing \+= 1; continue; \}/, "缺 workspace_key 的行必须跳过（不猜）");
  assert.match(fn, /if \(fileWs !== wantWs\) continue;/, "ws 不符必须跳过");
  assert.match(fn, /hits\.push\(\{ file: f, occ \}\)/, "命中必须收集（不是首个 return——不赌 readdir 序）");
  assert.match(fn, /hits\.length === 0[\s\S]{0,120}throw new Error/, "零命中必须抛（不静默）");
  assert.match(fn, /localeCompare/, "多命中必须按 claimed_at 排序，不赌目录序");
  assert.ok(!/if \(occ\) return /.test(fn), "★反锚：不得回到「首个命中即 return」——那正是本单修的 bug");
});

test("⑦b 结构锚：loadRoster 已收 ws 形参且池过滤在位", () => {
  const src = fs.readFileSync(path.join(ROOT, "tools", "lib", "wake-core.mjs"), "utf8");
  assert.match(src, /export function loadRoster\(HOME, ws\)/, "loadRoster 必须收 ws 形参");
  assert.match(src, /if \(wantWs !== null && normWsKey\(pool\?\.workspace_key\) !== wantWs\) continue;/, "池按 workspace_key 过滤");
  assert.match(src, /export function normWsKey/, "normWsKey 归一函数导出在位");
  assert.match(src, /const wantWs = ws === undefined \|\| ws === null \? null :/, "ws 省略＝旧语义（向后兼容）");
});
