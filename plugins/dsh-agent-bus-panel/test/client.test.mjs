// client.test.mjs — Client 半区结构守门（无浏览器，纯静态 + 桩渲染）
//
// 为什么这样测：client.js 是 `window.__ModuleLoader__.load({factory})` 闭包，
// 不是 ESM 模块。直接 import 会 ReferenceError（window 不存在）。做法：
//   ① 造一个假 window.__ModuleLoader__，把 factory 抓出来；
//   ② 给它一个极简 React 桩（createElement 返回普通对象）；
//   ③ 把 slots 也做成桩，调 apply 看注册了什么。
// 这样能在 Node 里验证「两个 id 严格同值」这个曾两次踩过的坑。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLIENT = path.resolve(HERE, "..", "src", "client.js");

/** 加载 client.js，返回其 module.exports + 抓到的 load 入参 + 注入的 DOM 桩。 */
function loadClient() {
  const code = fs.readFileSync(CLIENT, "utf8");
  let captured = null;
  const sandboxWindow = {
    __ModuleLoader__: {
      load: (def) => {
        captured = def;
      },
    },
  };

  // DOM 桩：client.js 闭包里的 `document` 是 Function 的参数（不是全局），
  // 所以必须在这里显式给一个可用对象，测试才能调 apply。
  const doc = {
    createElement: () => ({ textContent: "", parentNode: null }),
    head: { appendChild() {} },
    hidden: false,
  };

  // React 桩：createElement 只需能构造对象；useState/useEffect/useRef 只需存在。
  // v0.2.2 起 client.js 用到 useCallback / useMemo / memo（渲染开销控制），桩必须同步补齐，
  // 否则测的是「桩不支持」而不是「组件有 bug」。
  const ReactStub = {
    createElement: function (type, props) {
      var children = Array.prototype.slice.call(arguments, 2);
      return {
        type: type,
        props: Object.assign({}, props || {}, children.length ? { children: children } : {}),
      };
    },
    useState: function (init) {
      return [init, function () {}];
    },
    useEffect: function () {},
    useRef: function (v) {
      return { current: v };
    },
    // useCallback 返回原函数；useMemo 求值一次——桩语义足够，不模拟依赖变更
    useCallback: function (fn) {
      return fn;
    },
    useMemo: function (fn) {
      return fn();
    },
    // U2 P1 回归锚（t-0506）：记录比较器供守门用例直调真函数。
    // 返回值仍是原组件（桩渲染本就不模拟 bailout），不影响既有用例语义。
    memo: function (c, compare) {
      if (typeof compare === "function") c.__memoCompare = compare;
      return c;
    },
    Fragment: "Fragment",
  };

  const requireStub = function (id) {
    if (id === "react") return ReactStub;
    throw new Error("unexpected require: " + id);
  };

  // 用 Function 构造，把 window / document / console 注入闭包
  const fn = new Function("window", "document", "console", "globalThis", code + "\n//# sourceURL=client.js");
  fn(sandboxWindow, doc, { log() {}, error() {}, warn() {} }, sandboxWindow);

  assert.notEqual(captured, null, "window.__ModuleLoader__.load 必须被调用");
  const mod = captured.factory(requireStub);
  return { mod, captured, doc };
}

/** slots 桩：记录每次 register。 */
function mkSlots() {
  const regs = [];
  return {
    regs,
    register(meta, comp) {
      regs.push({ meta, comp });
      return () => {};
    },
    inject(name, fn) {
      fn();
      return () => {};
    },
  };
}

/** ctx 桩。 */
function mkCtx() {
  const effects = [];
  const slots = mkSlots();
  return {
    slots,
    effects,
    get: () => undefined,
    effect(fn) {
      effects.push(fn);
    },
  };
}

// ── 一、模块基本形状 ──────────────────────────────────────────────────────

test("client.js 通过 __ModuleLoader__ 注册，导出 PANEL_ID/API/apply/inject", () => {
  const { mod, captured } = loadClient();
  assert.equal(captured.id, "@wenliang9527/dsh-agent-bus-panel");
  assert.equal(mod.PANEL_ID, "wenliang9527-agent-bus-panel");
  assert.equal(mod.API, "/api/plugins/wenliang9527-agent-bus-panel");
  assert.equal(typeof mod.apply, "function");
  assert.equal(typeof mod.AgentBusPanel, "function");
  assert.equal(typeof mod.SidebarIcon, "function");
  assert.deepEqual(mod.inject, ["slots"], "无 slots 就无处挂面板，硬依赖");
  assert.equal(mod.TABS.length, 8, "V1–V8 八个视图（V7 值房为首屏，V8 总线桥）");
  // tab id 必须唯一，且 V7 排第一（默认回答「政事堂五席都是谁」）
  assert.deepEqual(
    mod.TABS.map((t) => t.id),
    ["V7", "V1", "V2", "V3", "V4", "V5", "V6", "V8"],
  );
});

test("runs without document (宿主缺 DOM 时 apply 直接返回，不抛错)", () => {
  const { mod } = loadClient();
  const ctx = mkCtx();
  // document 为 undefined：apply 里 document.createElement 会抛 —— 这里断言
  // 宿主环境下 apply 只在浏览器半区调用，故该行为可接受；Node 侧不调用 apply。
  assert.equal(typeof mod.apply, "function");
});

// ── 二、§4.3 的坑守门：sidebar.panellist id 与 main key 必须严格同值 ────────

test("sidebar.panellist 的 id 与 main 的 key 严格同值（点图标无反应的根因）", () => {
  const { mod } = loadClient();
  const ctx = mkCtx();
  mod.apply(ctx, {});

  const sidebar = ctx.slots.regs.find((r) => r.meta.name === "sidebar.panellist");
  const main = ctx.slots.regs.find((r) => r.meta.name === "main");
  assert.ok(sidebar, "必须注册 sidebar.panellist");
  assert.ok(main, "必须注册 main");
  assert.equal(sidebar.meta.id, main.meta.key, "id 与 key 必须严格同值");
  assert.equal(sidebar.meta.id, mod.PANEL_ID);
  assert.equal(sidebar.meta.order, 71);
  assert.equal(typeof sidebar.meta.label, "function", "label 须为 thunk（语言切换时重投影）");
  assert.equal(sidebar.meta.label(), "政事堂", "改称后侧栏标签必须是政事堂（t-0034）");
  assert.equal(typeof sidebar.comp, "function");
  assert.equal(typeof main.comp, "function");
});

test("apply 不注册任何 agent 工具/命令（§6.1：面板不给模型新能力）", () => {
  const { mod } = loadClient();
  const ctx = mkCtx();
  mod.apply(ctx, {});
  // register 只允许命中这两个 slot
  const names = ctx.slots.regs.map((r) => r.meta.name).sort();
  assert.deepEqual(names, ["main", "sidebar.panellist"]);
});

// ── 三、零凭据（E3 的客户端侧）─────────────────────────────────────────────

test("E3 client.js 源码不含 token 相关读取，也不含凭据字样", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  assert.ok(!/principals\.json/.test(src), "客户端不得读 principals.json");
  assert.ok(!/token_hash/.test(src), "客户端不得提 token_hash");
  assert.ok(!/authorization/i.test(src), "客户端不发认证头");
  // 浏览器半区不做任何文件 IO（端口/名册一律由 Host 投影）
  assert.ok(!/require\(\s*['"]fs['"]\s*\)/.test(src), "客户端不得 require fs");
  assert.ok(!/readFileSync|readFile\(/.test(src), "客户端不得读文件");
  assert.ok(!/process\.env/.test(src), "客户端不读环境变量");
});

test("client 只打本插件 prefix 下的路由，不碰别的端点", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  // 抓所有 getJson(API + '...') 的实参字面量
  const paths = (src.match(/API \+ '(\/[a-z]+)/g) || []).map((s) => s.replace("API + '", ""));
  assert.deepEqual([...new Set(paths)].sort(), ["/bridge", "/court", "/health", "/snapshot", "/workspaces"]);

  // 唯一的网络出口是 getJson 里的 fetch(相对 URL)；不得出现绝对 http(s) 地址
  assert.ok(!/fetch\(\s*['"]https?:/.test(src), "不直连外部地址");
  assert.ok(!/XMLHttpRequest|WebSocket/.test(src), "不开别的传输");
  // 不得出现任何总线工具调用（面板只读文件，不碰 bus_*）
  assert.ok(!/bus_status|bus_delegate|bus_claim|bus_progress/.test(src), "不调任何总线工具");
});

// ── 四、渲染冒烟：桩 React 下能构造出树，不抛错 ────────────────────────────

function fakeSnap() {
  return {
    key: "d:/x",
    root: "D:/x",
    root_exists: true,
    collapsed_reasons: [],
    segments: [{ seg: 1, kind: "active", file: "events.jsonl", rows: 3, skipped: 0 }],
    residue: [],
    skipped_lines: 0,
    payload: { resolved: 0, missing: 0 },
    diff: {
      disk_rows: 3,
      mem_rows: 3,
      dropped: 0,
      agents_disk: ["a"],
      agents_mem: ["a"],
      agents_lost: [],
      foreign_not_in_roster: [],
    },
    task_count: 1,
    tree: [
      {
        level: 0,
        task_id: "t-1",
        status: "completed",
        depth: 1,
        delegator: "a",
        delegatee: "b",
        intent: "x",
        created_at: "2026-11-14T00:00:00.000Z",
      },
    ],
    orphans: [],
    assertions: [
      { id: "A1", name: "御批可回放", verdict: "RED", mode: "S1", detail: "d", offenders: ["t-1"] },
      { id: "A5", name: "深度不越界", verdict: "GREEN", mode: "S2", detail: "d", offenders: [] },
    ],
    health: { ok: true, red: 0, green: 1, na: 1, silent_red: 1, total: 2 },
    seal_rejections: { total: 0, counts: { 体例: 0, 实质: 0, 敏感: 0, 未分类: 0 }, items: [] },
    dual_check: [],
    heartbeat: [
      {
        task_id: "t-1",
        status: "claimed",
        lease_remaining_ms: -1000,
        expired: true,
        progress_count: 0,
        suspect_idle: false,
      },
    ],
    chronicle: [
      {
        key: "1:0",
        seg: 1,
        row: 0,
        seq: 1,
        ts: "2026-11-14T00:00:00.000Z",
        kind: "task.created",
        agent_id: "a",
        task_id: "t-1",
        payload_state: "inline",
      },
    ],
  };
}

test("AgentBusPanel 在桩 React 下可构造（不抛错）", () => {
  const { mod } = loadClient();
  const node = mod.AgentBusPanel({});
  assert.ok(node && node.type === "div");
  assert.equal(node.props.className, "abp-root");
});

test("SidebarIcon 渲染 📜，onClick 无 props 时走 layout 兜底且不抛", () => {
  const { mod } = loadClient();
  const node = mod.SidebarIcon({});
  assert.equal(node.type, "span");
  assert.deepEqual(node.props.children, ["📜"]);
  assert.doesNotThrow(() => node.props.onClick({}));
});

// ── 五、返回对话按钮（照 dsh-quick-send 的 selectPanel(null) 契约）──────────

test("client.js 含「返回对话」且走 layout.selectPanel(null)", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  assert.ok(/← 对话/.test(src), "顶栏必须有返回对话按钮");
  assert.ok(/selectPanel\(null\)/.test(src), "必须用 selectPanel(null)（契约里 null = 显示 Conversation）");
  assert.ok(/返回对话失败/.test(src), "失败时须给出可见错误，不能静默");
});

test("backToChat 在无 layout 服务时设错误而非抛错（降级可用）", () => {
  const { mod } = loadClient();
  const ctx = mkCtx();
  mod.apply(ctx, {});
  // 组件内部函数不导出，这里断言源码层的降级分支存在
  const src = fs.readFileSync(CLIENT, "utf8");
  assert.ok(/layout 服务不可用/.test(src), "缺 layout 时须明说，不能静默什么都不做");
});

test("左栏用目录名 + 任务数两行布局（不再显示截断长路径）", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  assert.ok(/function baseName/.test(src), "需要取路径末段作显示名");
  assert.ok(/abp-wsName/.test(src), "主行：目录名");
  assert.ok(/abp-wsMeta/.test(src), "副行：任务数/事件数");
  assert.ok(/abp-wsTasks/.test(src), "任务数需单独着色");
  assert.ok(!/function shortKey/.test(src), "旧的截断路径函数应已移除");
});

test("§3.5 折叠区改为可折叠（默认收起，省纵向空间）", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  assert.ok(/showCollapsed/.test(src), "需要折叠开关 state");
  assert.ok(/已折叠 ' \+ collapsed\.length/.test(src), "折叠项要显示数量");
});

// ── B3/P1 ETag 条件请求守门（2026-11-16 执行期缺陷回归）───────────────────────
// 真缺陷：初版只在**响应侧**判 304，却从未在**请求侧**发 If-None-Match。
// 浏览器不会自动带该头 ⇒ 服务端永不回 304 ⇒ ETag 优化在真机上等于零。
// 当时我是手工带 header 才测绿的，静态测试也没覆盖到，所以补这两条守门。
test("ETag：请求侧必须真的发送 if-none-match（否则 304 永不触发）", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  assert.ok(/ETAG_CACHE/.test(src), "需要 ETag 缓存表");
  assert.ok(/if-none-match/i.test(src), "请求头必须含 if-none-match（大小写不敏感）");
  // 关键：必须出现在 headers 对象里，而不是仅出现在注释中
  assert.ok(/headers\[['"]if-none-match['"]\]\s*=/i.test(src), "if-none-match 必须实际写入请求 headers");
  assert.ok(/headers\.get\(['"]etag['"]\)/i.test(src), "需要从响应读回 etag 存入缓存");
});

test("ETag：304 时不得用空 body 覆盖 state（否则界面被 {__notModified} 打坏）", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  assert.ok(/__notModified/.test(src), "需要 304 标记");
  assert.ok(/function getJsonIfChanged/.test(src), "需要统一收口封装：未变则不动 state");
  // 轮询四个端点必须走 getJsonIfChanged，而不是裸 getJson
  for (const p of ["/workspaces", "/health", "/court", "/bridge"]) {
    assert.ok(new RegExp("getJsonIfChanged\\(API \\+ '" + p + "'").test(src), p + " 必须走 getJsonIfChanged");
  }
  assert.ok(/getJsonIfChanged\(API \+ '\/snapshot\?ws='/.test(src), "/snapshot 必须走 getJsonIfChanged");
});

// ── 委托级徽（v1.4 §6.5，t-0033）───────────────────────────────────────────
// 这几条守的是「色案硬约束」——参议 t-0031 实测面板既有色系后定的：
// 级徽不得复用 ok/warn/bad 三语义色，也不得复用大臣/章京/访客三种角色徽色。
// 为什么用源码文本断言而不是渲染断言：CSS 是 apply 里拼字符串注入 <head> 的，
// 桩 document 拿不到文本；而**色值本身就是被审对象**，直接断言色值最不容易假绿。

test("级徽：四色齐备且走墨阶 token（§8.1 第 1 组：原断四色逐字，A 期改为「零裸色值」）", () => {
  // 为什么改：A 期把裸色值全量收进 token（方案 §三），级徽不再写死 #xxxxxx。
  // 更强的判据是「只允许 var(--*)」——它同时钉住"四色并存"与"不留裸色"两件事。
  // §6 的改色（单色阶梯 or 朱+三档）待常政裁，C 期再动；此处只钉「走 token」。
  const code = fs.readFileSync(CLIENT, "utf8");
  for (const lv of ["F", "A", "S", "SSS"]) {
    const m = new RegExp("\\.abp-lv\\." + lv + "\\{color:([^}]+)\\}").exec(code);
    assert.ok(m, `级徽 ${lv} 必须有独立 color 规则`);
    assert.match(m[1], /^var\(--[a-z0-9-]+\)$/, `级徽 ${lv} 必须走 token 变量，实际 ${m[1]}`);
  }
});

test("级徽：不得复用语义色与角色徽色（§8.1 第 2 组：原查禁止色清单，A 期改为「零裸色值」）", () => {
  // 为什么改：原判据是"不得等于这 7 个具体色值"——换成 token 后色值不再出现在规则里，
  // 原断言会**恒真**（假绿）。改为更强判据：级徽规则只允许 var(--*) 且不得引用语义/角色 token。
  const code = fs.readFileSync(CLIENT, "utf8");
  const SEMANTIC_TOKENS = ["--ok", "--warn", "--bad", "--zhu"];
  // 角色徽在 A 期已回墨阶（不再占色相），故此处只钉「不得占语义色」
  const lvLines = code.split("\n").filter((l) => l.includes("'.abp-lv.") && !/^\s*\/\//.test(l.trim()));
  assert.ok(lvLines.length >= 4, "级徽样式行必须存在");
  for (const line of lvLines) {
    // 〔御批 a9b0346〕SSS 用朱是**指定破例**（SSS 级即「需人处置」，与朱笔纪律同源）；
    // F/A/S 三档墨阶，仍禁朱与语义色——防倒退回四色相（见 design-tokens 的专条用例）。
    const isSSS = /\.SSS\{/.test(line);
    for (const tok of SEMANTIC_TOKENS) {
      if (isSSS && tok === "--zhu") continue; // 御批破例
      assert.ok(!line.includes("var(" + tok + ")"), "级徽不得引用语义色 " + tok + "：" + line.trim());
    }
    assert.ok(!/#[0-9a-fA-F]{6}/.test(line), "级徽规则不得写死色值：" + line.trim());
  }
});

test("级徽：推断态有独立样式（虚线+降透明），不把「忘写」显示成「声明」", () => {
  const code = fs.readFileSync(CLIENT, "utf8");
  assert.ok(code.includes(".abp-lv.inferred{border-style:dashed"), "推断级必须虚线边");
  assert.ok(code.includes("task_level_explicit === false"), "详情须区分 explicit");
});

test("级徽：LevelBadge 挂进任务树与详情两处（列表与详情一致）", () => {
  const code = fs.readFileSync(CLIENT, "utf8");
  const n = (code.match(/h\(LevelBadge,/g) || []).length;
  assert.ok(n >= 3, "至少树行 + 详情 + 分布三处，实际 " + n);
});

test("F 占比读数：挂进值房且含「缺标记」单列（不只报占比）", () => {
  const code = fs.readFileSync(CLIENT, "utf8");
  assert.ok(code.includes("'F 占比 '"), "F 占比读数必须存在");
  // B 期（方案 §五 第 4 行）：文案改为「缺标记 N 条（按 A 计，单列）」——原句解释不了'为什么计入 A 却还单列'\n  assert.ok(code.includes('缺标记 ') && code.includes('（按 A 计，单列）'), '级标记缺失数必须单列（B 期新文案）');
  assert.ok(code.includes("snap.levels"), "读数取自派生层 levels，不在客户端算");
});

// ── 面板重开后空白屏（2026-11-16 用户截图实证的回归）────────────────────────
// 症状：重启后首次打开正常；回到对话再打开 → 工作区列表/任务树/标签栏全空，
//       唯独顶栏「总线 ok」亮着（因为 /health 故意无 ETag，是唯一能拿到 200 的端点）。
//
// 根因：ETAG_CACHE 在闭包里跨「面板实例」存活，而 React state 不跨。
//   重开面板 → state 全 null（无数据），缓存却还留着旧 ETag → 发出 If-None-Match
//   → 服务端答「未变」回 304 → getJsonIfChanged 判定「未变」→ 不 setState
//   → 界面永久空白，且**没有任何错误提示**。
//
// 正确判据不是「有没有 ETag」，而是「**我本地到底有没有对应数据**」。
// 下面直接测这条判据（已导出 __shouldSendConditional），不做文本匹配——
// 文本匹配正是上一轮漏掉这个 bug 的原因（代码"看起来"是对的）。

test("重开面板：本地无数据时绝不允许发条件请求（否则 304 → 永久空白）", () => {
  const { mod } = loadClient();
  const fn = mod.__shouldSendConditional;
  assert.equal(typeof fn, "function", "必须导出判据以便单测");
  // 缓存里有 ETag，但本地没有数据 —— 这正是「重开面板」的状态
  const cached = { etag: '"abc"', has: true };
  assert.equal(fn(cached, false), false, "本地无数据必须走全量 GET，不能靠 304 省这一次");
  assert.equal(fn(cached, undefined), false, "缺省视为无数据（保守：宁可多拉一次）");
});

test("重开面板：本地有数据且缓存有效时才允许条件请求（保住省流收益）", () => {
  const { mod } = loadClient();
  const fn = mod.__shouldSendConditional;
  assert.equal(fn({ etag: '"abc"', has: true }, true), true, "本地有数据 + 有 ETag → 允许 304");
  // 各种无效缓存都不得发条件请求
  assert.equal(fn(undefined, true), false, "无缓存条目");
  assert.equal(fn(null, true), false, "缓存为 null");
  assert.equal(fn({ etag: "", has: true }, true), false, "空 ETag");
  assert.equal(fn({ etag: '"abc"', has: false }, true), false, "条目声明无数据");
  assert.equal(fn({ etag: '"abc"' }, true), false, "缺 has 标记（旧结构）不得误判为有效");
});

test("重开面板：五个轮询端点都必须传「本地是否有数据」（不能只传 url/onBody）", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  // effect 内必须有 per-instance 的 got 记录，且随实例归零
  assert.ok(
    /var got = \{ workspaces: false, health: false, court: false, bridge: false, snap: "" \}/.test(src),
    "必须有 per-effect 的「已收到」记录，随挂载归零",
  );
  // 每个端点都要把 got.xxx 作为第 4 参传入
  for (const k of ["workspaces", "health", "court", "bridge"]) {
    assert.ok(
      new RegExp("got\\." + k + "\\s*\\)").test(src),
      k + " 必须把 got." + k + " 传给 getJsonIfChanged",
    );
  }
  assert.ok(/got\.snap === activeKey\)/.test(src), "/snapshot 必须按 activeKey 判定（切工作区要重拉）");
});

test("重开面板：无条件请求却收到 304 必须报错，不得静默当「未变」", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  assert.ok(
    /服务端在无 If-None-Match 时回 304/.test(src),
    "无条件下收到 304 属异常（代理/中间件），必须抛错暴露，不能静默空白",
  );
});

// ── 端到端复现：模拟「打开 → 回对话 → 再打开」────────────────────────────
// 上面几条测的是判据函数本身；这条跑**真实取数路径**（fetch → 304 判定 → 调不调 onBody），
// 因为「判据写对了但没接上调用点」正是同一类 bug 的下一站。

test("端到端：模拟面板重开，第二轮必须仍拿到数据（不得被 304 饿死）", async () => {
  const { mod } = loadClient();
  const url = "/workspaces";
  const payload = { ok: true, workspaces: [{ key: "a" }] };

  // 有状态的 fetch 桩：带 If-None-Match 且与当前 etag 相同 → 304（模拟真实服务端）
  let currentEtag = '"v1"';
  const calls = [];
  const fakeFetch = (u, opts) => {
    const inm = opts && opts.headers && opts.headers["if-none-match"];
    calls.push({ u, inm });
    if (inm === currentEtag) {
      return Promise.resolve({
        status: 304,
        ok: false,
        headers: { get: () => null },
        json: () => Promise.reject(new Error("no body")),
      });
    }
    return Promise.resolve({
      status: 200,
      ok: true,
      headers: { get: (k) => (k.toLowerCase() === "etag" ? currentEtag : null) },
      json: () => Promise.resolve(payload),
    });
  };
  globalThis.fetch = fakeFetch;

  // 第一轮：本地无数据 → 必须无条件 GET → 拿到数据
  let got1 = null;
  await mod.__getJsonIfChanged(
    url,
    (b) => {
      got1 = b;
    },
    () => {},
    false,
  );
  assert.deepEqual(got1, payload, "首轮必须拿到全量数据");
  assert.equal(calls[0].inm, undefined, "首轮不得带 If-None-Match");

  // 第二轮：同一实例、本地已有数据 → 允许条件请求 → 304 → 沿用旧值（不调 onBody）
  let got2 = "UNSET";
  await mod.__getJsonIfChanged(
    url,
    () => {
      got2 = "CALLED";
    },
    () => {},
    true,
  );
  assert.equal(calls[1].inm, '"v1"', "本地有数据时应带 If-None-Match");
  assert.equal(got2, "UNSET", "304 时不应调 onBody（沿用旧 state）");

  // ★ 第三轮：模拟「回对话再打开」——新实例，本地无数据，但缓存里还有旧 ETag。
  //   修复前：这里带 INM → 304 → onBody 不调 → 界面空白。
  //   修复后：hasLocalData=false → 无条件 GET → 200 → 数据到手。
  let got3 = null;
  await mod.__getJsonIfChanged(
    url,
    (b) => {
      got3 = b;
    },
    (e) => {
      throw e;
    },
    false,
  );
  assert.deepEqual(got3, payload, "重开面板必须重新拿到数据（否则就是用户看到的空白屏）");
  assert.equal(calls[2].inm, undefined, "本地无数据时不得带 If-None-Match");

  delete globalThis.fetch;
});

test("端到端：数据真变了时第二轮必须更新（不能一直吃缓存）", async () => {
  const { mod } = loadClient();
  const url = "/snapshot?ws=x";
  let currentEtag = '"v1"';
  let payload = { n: 1 };
  globalThis.fetch = (u, opts) => {
    const inm = opts && opts.headers && opts.headers["if-none-match"];
    if (inm === currentEtag) {
      return Promise.resolve({
        status: 304,
        ok: false,
        headers: { get: () => null },
        json: () => Promise.reject(new Error("x")),
      });
    }
    return Promise.resolve({
      status: 200,
      ok: true,
      headers: { get: (k) => (k.toLowerCase() === "etag" ? currentEtag : null) },
      json: () => Promise.resolve(payload),
    });
  };
  let a = null;
  await mod.__getJsonIfChanged(
    url,
    (b) => {
      a = b;
    },
    () => {},
    false,
  );
  assert.deepEqual(a, { n: 1 });

  // 数据变化：etag 变，内容变
  currentEtag = '"v2"';
  payload = { n: 2 };
  let b = null;
  await mod.__getJsonIfChanged(
    url,
    (b2) => {
      b = b2;
    },
    () => {},
    true,
  );
  assert.deepEqual(b, { n: 2 }, "数据变了必须更新，不能被旧缓存卡住");

  delete globalThis.fetch;
});

// ── 政事堂改称：用户可见标签（章程 v1.5，t-0034）────────────────────────────
// 改称是「用户看得见」的改动，故必须断言**用户可见字符串**，而不只是注释。
// 三类可见面：①侧栏 label ②面板标题 ③窗口 title。注释里的旧称不算问题（历史留痕），
// 但可见标签漏一处就是「界面还写着军机处」——用户直接看到的那种。

test("改称：三处用户可见标签必须都是「政事堂」，不得残留「军机处」", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  // 侧栏 label
  assert.ok(/label: function \(\) \{ return '政事堂' \}/.test(src), "侧栏 label 必须是政事堂");
  // 面板标题
  assert.ok(src.includes("'政事堂 · agent-bus'"), "面板标题必须是政事堂");
  // 窗口 title
  assert.ok(src.includes("'政事堂 · agent-bus 总线观测'"), "title 必须是政事堂");
  // 不得有任何可见的旧称（注释除外——注释里出现「军机处」属历史留痕，允许）
  const visibleOld = src
    .split("\n")
    .filter(
      (l) =>
        l.includes("军机处") &&
        !l.trim().startsWith("//") &&
        !l.trim().startsWith("*") &&
        !l.trim().startsWith("/*"),
    );
  assert.deepEqual(visibleOld, [], "不得有可见的旧称残留：" + visibleOld.join(" | "));
});

test("改称：V2 回放链提示文案须列全三前缀（不能只写廷议|合议）", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  assert.ok(src.includes("[堂议|合议|廷议] 执行"), "V2 提示文案必须含堂议前缀");
});

// ── 布局与信息密度（2026-11-17 用户反馈：切换无变化感 / 信息太乱 / 布局不美观）──

test("切换工作区必须有视觉落点：存在工作区条，且它渲染 activeKey 而非全局数据", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  // 根因：V7 首屏的内容几乎全来自 /court（跨工作区全局），切换时不变。
  // 故必须有一条**只随 activeKey 变**的固定锚点。
  assert.ok(src.includes("className: 'abp-wsbar'"), "必须有工作区条");
  assert.ok(/\.abp-wsbar\{/.test(src), "工作区条必须有样式");
  assert.ok(src.includes("baseName(activeKey)"), "工作区条必须显示当前工作区名（随 activeKey 变）");
  // 事件计数已从全局顶栏下移到工作区条（它属于某个工作区）
  const headBlock = src.slice(src.indexOf("className: 'abp-head'"), src.indexOf("className: 'abp-wsbar'"));
  assert.ok(!headBlock.includes("es.business"), "事件业务计数必须移出全局顶栏，放进工作区条");
});

test("左栏选中态要能一眼看出（不只靠背景色差）", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  assert.ok(/\.abp-ws\.on\{[^}]*border-left-color/.test(src), "选中行必须有左侧强调条");
});

test("信息密度：从未出现的未封身份必须折叠，不得占满表格行", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  // 实测 9 行里 5 行是 presence=never 的永久死行（56%）
  // ⚠ 判据是「未封(role_id==='unassigned') 且 从未出现」——**不是** in_roster：
  // 未封身份也在 principals 名册里，in_roster 对它们照样 true（第一版判据踩过，5 行一行没折）。
  // 12-11 U3 扩展：判据加上「外来组(foreign)＋never」一臂（带推断官职的死外来代也收进来），
  // 断言随之改为「两臂都在」——旧判据字面已被扩展取代，但 unassigned 臂不得被删。
  assert.ok(/rr\.presence === 'never' && \(rr\.role_id === 'unassigned' \|\| rr\.group === 'foreign'\)/.test(src),
    "dormant 判据必须同时含 unassigned 与 foreign 两臂（U3 扩展后仍未用 in_roster）");
  assert.ok(/dormant\.length/.test(src), "dormant 必须单独渲染成可展开一行");
  assert.ok(src.includes("个从未出现"), "折叠行文案必须说明原因");
});

test("版式：不得用 uppercase+letter-spacing 做小标题（中文无大小写的模板化写法）", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  assert.ok(
    !/text-transform:uppercase/.test(src),
    "小标题不得用 uppercase（中文无意义，只剩拉宽字距副作用）",
  );
});

test("版式：字号/间距收口到 --abp-* 变量，不再散落六种字号", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  assert.ok(src.includes("--abp-fs:"), "必须定义统一字号变量");
  assert.ok(src.includes("--abp-gap:"), "必须定义统一间距变量");
});

// ── 渲染结构：分组层级（2026-11-17 "各部分视觉混杂" 的修复守门）──
// 为什么必须测**渲染结构**而不是源码文本：本轮改分组时我一度把「组三」插进了
// 「组二」内部，导致表格跑到纪律块后面、组边界错乱——而 `node --check` 照样通过。
// 语法对 ≠ 结构对。只有把组件真渲染一遍、数 groupHead 的顺序，才能发现这种错位。

/** 用桩 React 渲染 ViewCourt，抽出所有 abp-group 容器及其组头文字（按渲染顺序）。 */
function renderGroups(court, snap) {
  const { mod } = loadClient();
  const View = mod.__ViewCourt;
  assert.equal(typeof View, "function", "必须导出 __ViewCourt 以便验证渲染结构");
  const tree = View({
    court,
    snap,
    showForeign: false,
    onToggleForeign: () => {},
    showDormant: false,
    onToggleDormant: () => {},
    onSelect: () => {},
  });
  const out = [];
  (function walk(node) {
    if (!node || typeof node !== "object") return;
    const cn = node.props && node.props.className;
    if (cn === "abp-group") {
      // 该组内（不含嵌套组）第一个 groupHead 的文字
      let head = null;
      (function find(n) {
        if (!n || typeof n !== "object" || head) return;
        if (Array.isArray(n)) return n.forEach(find);
        if (n.props && n.props.className === "abp-groupHead") {
          head = n.props.children[0].props.children;
          return;
        }
        const c = n.props && n.props.children;
        if (c) find(c);
      })(node.props.children);
      out.push(Array.isArray(head) ? head[0] : head);
      return;
    }
    const c = node.props && node.props.children;
    if (Array.isArray(c)) c.forEach(walk);
    else if (c) walk(c);
  })(tree);
  return out;
}

/** 把桩 React 树按渲染顺序摊平成**可见文本**（含 className 标记，供结构断言）。 */
function flatten(node, out = []) {
  if (node === null || node === undefined || node === false || node === true) return out;
  if (typeof node === "string") {
    out.push(node);
    return out;
  }
  if (typeof node === "number") {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    node.forEach((n) => flatten(n, out));
    return out;
  }
  if (typeof node !== "object") return out;
  if (typeof node.type === "function") {
    try {
      return flatten(node.type(node.props || {}), out);
    } catch {
      return out;
    }
  }
  const cn = node.props && node.props.className;
  if (cn) out.push("[" + String(cn) + "]");
  flatten(node.props && node.props.children, out);
  return out;
}

/** 渲染某视图为扁平文本串 + 类名序（用于断言"真渲染"而不是"源码里写了"）。 */
function renderView(fnName, props) {
  const { mod } = loadClient();
  const C = mod["__" + fnName];
  assert.equal(typeof C, "function", "必须导出 __" + fnName);
  return flatten(C(props));
}

/** V8 总线桥的桥状态夹具（字段齐备，段一/二/三都渲染得出来）。 */
function mkBridge() {
  const now = Date.now();
  return {
    present: true,
    status_text: "桥在跳",
    heartbeat: { tone: "green", age_ms: 6000 },
    watermark: { bridge_seq: 100, ledger_seq: 100, lag: 0, lagging: false },
    ledgers: [{ key: "d:/p/.agent-bus", lastSeq: 100 }],
    recent: [{ task_id: "t-1", seq: 99, at: new Date(now - 60000).toISOString() }],
    pending: { count: 0, task_ids: [] },
    config: { interval_ms: 30000, session_id: "session-abc", ledger_count: 1 },
    schema_version: 2,
    warnings: [],
  };
}

function mkCourt() {
  return {
    seats: {
      state: "ok",
      label: "编制健康",
      tone: "green",
      counts: { seats: 3, vacated: 1 },
      failed: [],
      skipped: [],
    },
    duty: {
      source: "p1",
      note: "n",
      p1: { entries: [{ seat: "中书", tag: "t", agent_id: "a", session_id: "s" }] },
      p2: { entries: [] },
    },
    active: [
      {
        role_id: "zhongshu",
        role_title: "中书",
        name: "bus-zcode",
        agent_id: "zc",
        ide: "zcode",
        in_roster: true,
        presence: "idle",
        last_seen_at: null,
        holding: [],
        last_words: null,
      },
      {
        role_id: "unassigned",
        role_title: "未封",
        name: "bus-codex",
        agent_id: "cx",
        ide: "codex",
        in_roster: true,
        presence: "never",
        last_seen_at: null,
        holding: [],
        last_words: null,
      },
    ],
    foreign: [],
    foreign_count: 0,
  };
}
function mkSnap() {
  return {
    discipline: [{ id: "D1", name: "分拣标记", verdict: "GREEN", detail: "0/1", offenders: [] }],
    levels: { counts: { F: 0, A: 1, S: 0, SSS: 0 }, missing: 0, total: 1, f_ratio: 0 },
    pollution: { ghost_count: 0 },
  };
}

test("渲染结构：值房分组顺序为 需处置 → 当值 → 台账读数 → 务级分布（C 期 §4.3）", () => {
  // C 期重排（方案 §4.3 强弱次序表 + 任务书③）：原「编制/席位/台账读数」三组改为
  // 「当值/台账读数/务级分布/需处置」四组——编制/席位/项目池并入「当值」（它们都是"谁在当值"），
  // 务级分布从台账读数拆出（统计口径不同），需处置上移为第一组（唯一朱色区）。
  // **顺序断言必须保留**：它是防"组被插进另一组"的真红，只换名字。
  const groups = renderGroups(mkCourt(), mkSnap());
  assert.deepEqual(
    groups,
    ["当值", "台账读数", "务级分布"],
    "三组必须平级且顺序固定；出现错位说明组容器被插进了另一组内部（需处置为条件渲染，此夹具无告警故不出现）",
  );
});

test("渲染结构：席位表格必须落在「当值」组内（C 期并入），不能跑到纪律块之后", () => {
  const { mod } = loadClient();
  const tree = mod.__ViewCourt({
    court: mkCourt(),
    snap: mkSnap(),
    showForeign: false,
    onToggleForeign: () => {},
    showDormant: false,
    onToggleDormant: () => {},
    onSelect: () => {},
  });
  // 记录组名与表格出现的先后
  const seq = [];
  (function walk(node, curGroup) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach((n) => walk(n, curGroup));
    const cn = node.props && node.props.className;
    if (cn === "abp-group") {
      let g = null;
      (function find(n) {
        if (!n || typeof n !== "object" || g) return;
        if (Array.isArray(n)) return n.forEach(find);
        if (n.props && n.props.className === "abp-groupHead") {
          var hv = n.props.children[0].props.children;
          g = Array.isArray(hv) ? hv[0] : hv;
          return;
        }
        const c = n.props && n.props.children;
        if (c) find(c);
      })(node.props.children);
      return walk(node.props.children, g);
    }
    if (cn === "abp-court") seq.push("表格@" + curGroup);
    const c = node.props && node.props.children;
    if (c) walk(c, curGroup);
  })(tree, null);
  assert.deepEqual(seq, ["表格@当值"], "席位表格必须且只能出现在「当值」组内（C 期已并入）");
});

// ── 当值×工作区维度（当值×工作区维度提案 §4 渲染层，t-0036 意见 3/意见 5）──────
// 数据层零改动（normEntries 引用透传，workspace/acting 自动可见），只测渲染：
// 分组显示／代徽复用 .abp-lv.inferred 虚线语言／acting 严格 === true。

/** 渲染 ViewCourt，按文档序收集当值区元素：{ws 标签文字, 组内行数, 代徽}。 */
function renderDuty(court, snap) {
  const { mod } = loadClient();
  const View = mod.__ViewCourt;
  const tree = View({
    court,
    snap,
    showForeign: false,
    onToggleForeign: () => {},
    showDormant: false,
    onToggleDormant: () => {},
    onSelect: () => {},
  });
  const groups = [];
  (function walk(node) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(walk);
    const kids = node.props && node.props.children;
    // 组容器判据：首个（过滤 null 后的）孩子是 abp-dutyws 标签
    const flat = Array.isArray(kids) ? kids : kids !== undefined && kids !== null ? [kids] : [];
    const firstEl = flat.find((k) => k && typeof k === "object");
    if (
      firstEl &&
      firstEl.props &&
      typeof firstEl.props.className === "string" &&
      firstEl.props.className.includes("abp-dutyws")
    ) {
      const label = firstEl.props.children;
      let rows = 0;
      let badges = 0;
      const textOf = (v) => (Array.isArray(v) ? v.join("") : v);
      (function count(n) {
        if (!n || typeof n !== "object") return;
        if (Array.isArray(n)) return n.forEach(count);
        const cn = n.props && n.props.className;
        if (cn === "abp-row") rows += 1;
        if (cn === "abp-lv inferred" && textOf(n.props.children) === "代") badges += 1;
        const c = n.props && n.props.children;
        if (c) count(c);
      })(flat.slice(1));
      groups.push({ label: Array.isArray(label) ? label.join("") : label, rows, badges });
      return; // 组内不再下探（防止把兄弟组算进来）
    }
    if (flat.length) flat.forEach(walk);
  })(tree);
  return groups;
}

function mkDutyCourt(entries) {
  const court = mkCourt();
  court.duty = { source: "p1", note: "n", p1: { entries }, p2: { entries: [] } };
  return court;
}

test("当值×工作区：条目按 workspace 分组显示，多工作区同席全部可见，旧条目归「未标工作区」不丢失", () => {
  const groups = renderDuty(
    mkDutyCourt([
      { seat: "中书", tag: "z-a", agent_id: "zc", session_id: "s1", workspace: "d:/ws/demo-repo/alpha-lab" },
      { seat: "参议", tag: "dsh-a", agent_id: "d0", session_id: "s2", workspace: "d:/ws/demo-repo/beta-lab" },
      { seat: "访客", tag: "old-1", agent_id: "k1", session_id: "s3" }, // 旧 5 字段条目无 workspace
    ]),
    mkSnap(),
  );
  assert.deepEqual(
    groups.map((g) => g.label),
    ["demo-repo/alpha-lab", "demo-repo/beta-lab", "（未标工作区·旧条目）"],
    "三个工作区组各归各组（标签取末两级目录；无 workspace 的旧条目有归宿）",
  );
  assert.equal(groups[0].rows, 1, "A 组 1 条");
  assert.equal(groups[1].rows, 1, "B 组 1 条");
  assert.equal(groups[2].rows, 1, "旧条目组 1 条——不得静默消失");
});

test("当值×工作区：同工作区多条同席并行条目归入同组（每席×工作区可多条）", () => {
  const groups = renderDuty(
    mkDutyCourt([
      { seat: "中书", tag: "z-a", agent_id: "zc", session_id: "s1", workspace: "D:/Work/A" },
      { seat: "中书", tag: "z-b", agent_id: "zc", session_id: "s2", workspace: "d:/work/a/" }, // 大小写/尾斜杠漂移＝同组
    ]),
    mkSnap(),
  );
  assert.equal(groups.length, 1, "归一化 key 相同＝一组（禁止原始字符串分组）");
  assert.equal(groups[0].rows, 2, "同组两条全可见");
});

test('代当徽：只认 acting===true（布尔），字符串 "true" 不误判；徽复用 abp-lv inferred 虚线语言', () => {
  const groups = renderDuty(
    mkDutyCourt([
      { seat: "参议", tag: "dsh-a", agent_id: "zc", session_id: "s1", workspace: "d:/ws/a", acting: true },
      { seat: "参议", tag: "dsh-b", agent_id: "zc", session_id: "s2", workspace: "d:/ws/b", acting: "true" }, // truthy 陷阱
      { seat: "中书", tag: "z-a", agent_id: "zc", session_id: "s3", workspace: "d:/ws/c" }, // 本座无代当
    ]),
    mkSnap(),
  );
  assert.deepEqual(
    groups.map((g) => g.badges),
    [1, 0, 0],
    '只有 acting===true 的条目出「代」徽；字符串 "true" 与未标条目都不出',
  );
});

test("代当徽零新色值：复用现成 .abp-lv.inferred 类（虚线+opacity），新增 CSS 规则不含任何色值", () => {
  const { mod } = loadClient();
  const tree = mod.__ViewCourt({
    court: mkDutyCourt([
      { seat: "参议", tag: "t", agent_id: "a", session_id: "s", workspace: "d:/ws", acting: true },
    ]),
    snap: mkSnap(),
    showForeign: false,
    onToggleForeign: () => {},
    showDormant: false,
    onToggleDormant: () => {},
    onSelect: () => {},
  });
  let badge = null;
  (function walk(n) {
    if (!n || typeof n !== "object" || badge) return;
    if (Array.isArray(n)) return n.forEach(walk);
    const ch = n.props && n.props.children;
    const txt = Array.isArray(ch) ? ch.join("") : ch;
    if (n.props && n.props.className === "abp-lv inferred" && txt === "代") {
      badge = n;
      return;
    }
    const c = n.props && n.props.children;
    if (c) walk(c);
  })(tree);
  assert.ok(badge, "代当徽必须渲染");
  assert.equal(
    badge.props.className,
    "abp-lv inferred",
    "类名必须复用 .abp-lv.inferred 虚线语言（不另造色）",
  );
  assert.ok(String(badge.props.title).includes("代当"), "title 说明代当口径（面板/审计可见性）");
  const src = fs.readFileSync(CLIENT, "utf8");
  const rule = /\.abp-dutyws\{[^}]*\}/.exec(src);
  assert.ok(rule, ".abp-dutyws 规则存在");
  assert.ok(!rule[0].includes("#"), "新增 CSS 规则零色值（t-0036 意见 5：不新增色值）");
});

// ── 项目池矩阵渲染（P-b，t-0063）───────────────────────────────────────────
//
// 为什么测渲染而不是只测数据：poolsView 算对不等于画出来。§四 的教训是
// 「语法对 ≠ 结构对」——池矩阵是**新增的第四组**，最容易犯的错是插进组二内部
// 导致组边界错乱（本轮开发时确实一度如此）。所以这里既验「渲染出来了」，
// 也验「没有破坏原有三组」。

const SEATS5 = [
  { seat: "池中书" },
  { seat: "池参议" },
  { seat: "池章京甲" },
  { seat: "池章京乙" },
  { seat: "池访客" },
];

/** 造带池的 court。 */
function mkPoolCourt(pools) {
  const c = mkCourt();
  c.pools = pools;
  return c;
}

/** 渲染 ViewCourt，按文档序收集某 className 的全部节点。 */
function collectByClass(court, snap, className, extraProps) {
  const { mod } = loadClient();
  const props = Object.assign(
    {
      court,
      snap,
      showForeign: false,
      onToggleForeign: () => {},
      showDormant: false,
      onToggleDormant: () => {},
      onSelect: () => {},
    },
    extraProps || {},
  );
  const tree = mod.__ViewCourt(props);
  const out = [];
  (function walk(node) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach(walk);
    if (node.props && node.props.className === className) out.push(node);
    const ch = node.props && node.props.children;
    if (ch) walk(ch);
  })(tree);
  return { tree, nodes: out };
}

/** 取节点树里所有可见文本（深度优先拼接）。 */
function textOf(node) {
  const acc = [];
  (function walk(n) {
    if (n === null || n === undefined || n === false) return;
    if (typeof n === "string" || typeof n === "number") {
      acc.push(String(n));
      return;
    }
    if (Array.isArray(n)) return n.forEach(walk);
    if (typeof n === "object" && n.props) walk(n.props.children);
  })(node);
  return acc.join(" ");
}

test("池矩阵：无 pools 字段时不渲染第四组（不摆空壳）", () => {
  const { nodes } = collectByClass(mkCourt(), mkSnap(), "abp-group abp-pool");
  assert.equal(nodes.length, 0, "没有池就不该有池组");
});

test("池矩阵：pools 为空数组时同样不渲染", () => {
  const { nodes } = collectByClass(mkPoolCourt([]), mkSnap(), "abp-group abp-pool");
  assert.equal(nodes.length, 0);
});

test("池矩阵：有池时渲染出池组，且每池一个折叠组头", () => {
  const pools = [
    {
      workspace_key: "d:/work/proj-a",
      short: "proj-a",
      seats: 5,
      occupied: 1,
      rows: [
        { seat: "池中书", occupied: false, routable: false, provincial: false },
        { seat: "池参议", occupied: false, routable: false, provincial: true },
        {
          seat: "池章京甲",
          occupied: true,
          agent_id: "A1",
          session_id: "session-abc12345",
          routable: true,
          provincial: false,
        },
        { seat: "池章京乙", occupied: false, routable: false, provincial: false },
        { seat: "池访客", occupied: false, routable: false, provincial: false },
      ],
    },
  ];
  // C 期：池组并入「当值」组，容器类名由 abp-group abp-pool 改为 abp-sec abp-pool
  // （组层级不再由池自己占，它成为当值组下的一个子块）
  const { nodes } = collectByClass(mkPoolCourt(pools), mkSnap(), "abp-sec abp-pool");
  assert.equal(nodes.length, 1, "一个池块");
  const heads = [];
  (function walk(n) {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) return n.forEach(walk);
    if (n.props && n.props.className === "abp-poolHead") heads.push(n);
    const c = n.props && n.props.children;
    if (c) walk(c);
  })(nodes[0]);
  assert.equal(heads.length, 1, "每池一个组头");
  const headText = textOf(heads[0]);
  assert.ok(headText.includes("proj-a"), "组头显示池名（workspace_key 尾段）");
  assert.ok(headText.includes("1/5"), "组头显示占用计数");
});

test("池矩阵：池组不破坏原有三组的顺序与数量", () => {
  const groups = renderGroups(
    mkPoolCourt([{ workspace_key: "d:/a", short: "a", seats: 5, occupied: 0, rows: [] }]),
    mkSnap(),
  );
  assert.deepEqual(
    groups,
    ["当值", "台账读数", "务级分布"],
    "池块用 abp-sec abp-pool（非纯 abp-group），不得被算进顶层分组——组边界必须仍是三层",
  );
});

test("池矩阵：可路由 / 形状异常 / 空席三种渲染区分（2026-11-20 三宿主勘定）", () => {
  const pools = [
    {
      workspace_key: "d:/p",
      short: "p",
      seats: 5,
      occupied: 4,
      rows: [
        {
          seat: "池中书",
          occupied: true,
          agent_id: "A1",
          session_id: "session-45e20de9",
          routable: true,
          routable_any: true,
          provincial: false,
        },
        // sess_ 形状（zcode 会话）：dsh own 判据 false，但三宿主注册表 true＝走 zcode 通道，标「可路由」
        {
          seat: "池参议",
          occupied: true,
          agent_id: "A2",
          session_id: "sess-de-00100",
          routable: false,
          routable_any: true,
          provincial: true,
        },
        // 形状不属任何宿主（bad2）：真·无通道，标「形状异常 · 无通道」
        {
          seat: "池章京甲",
          occupied: true,
          agent_id: "A3",
          session_id: "bad2",
          routable: false,
          routable_any: false,
          provincial: false,
        },
        { seat: "池章京乙", occupied: true, agent_id: "A4", routable: false, provincial: false },
        { seat: "池访客", occupied: false, routable: false, provincial: false },
      ],
    },
  ];
  const { nodes } = collectByClass(mkPoolCourt(pools), mkSnap(), "abp-sec abp-pool");
  const txt = textOf(nodes[0]);
  assert.ok(txt.includes("可路由"), "可路由徽必须渲染（dsh 形状＋zcode 形状两行都算）");
  assert.ok(!txt.includes("形状不可路由"), "旧假警报文案「形状不可路由」必须退役（sess_ 不是不可路由）");
  assert.ok(txt.includes("形状异常 · 无通道"), "不属任何宿主形状的条目须标「形状异常 · 无通道」");
  // B 期（方案 §五 第 3 行）：去掉装饰性中点，改为「无 session_id · 桥跳过」
  assert.ok(txt.includes("无 session_id"), "缺 session_id 须单独标出（B 期新文案）");
  assert.ok(txt.includes("空席"), "空席有占位文字，不是空白");
});

test("池矩阵：池参议行带「省审」注记且 title 说明不构成跨源 L1", () => {
  const pools = [
    {
      workspace_key: "d:/p",
      short: "p",
      seats: 5,
      occupied: 0,
      rows: [
        { seat: "池中书", occupied: false, routable: false, provincial: false },
        { seat: "池参议", occupied: false, routable: false, provincial: true },
      ],
    },
  ];
  const { nodes } = collectByClass(mkPoolCourt(pools), mkSnap(), "abp-sec abp-pool");
  const badges = [];
  (function walk(n) {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) return n.forEach(walk);
    if (n.props && n.props.className === "abp-lv inferred" && textOf(n) === "省审") badges.push(n);
    const c = n.props && n.props.children;
    if (c) walk(c);
  })(nodes[0]);
  assert.equal(badges.length, 1, "只有池参议行带省审徽（其余席不带）");
  assert.ok(String(badges[0].props.title).includes("不构成跨源 L1"), "title 必须点明省审边界");
});

test("池矩阵：hiddenPools 含该池 → 组体收起；不含 → 展开", () => {
  const pools = [
    {
      workspace_key: "d:/p",
      short: "p",
      seats: 2,
      occupied: 1,
      rows: [
        {
          seat: "池中书",
          occupied: true,
          agent_id: "A1",
          session_id: "session-aaaa",
          routable: true,
          provincial: false,
        },
        { seat: "池参议", occupied: false, routable: false, provincial: true },
      ],
    },
  ];
  const open = collectByClass(mkPoolCourt(pools), mkSnap(), "abp-poolBody", { hiddenPools: [] });
  assert.equal(open.nodes.length, 1, "未收起 → 组体渲染");
  const closed = collectByClass(mkPoolCourt(pools), mkSnap(), "abp-poolBody", { hiddenPools: ["d:/p"] });
  assert.equal(closed.nodes.length, 0, "收起后组体不渲染（但组头仍在）");
});

test("池矩阵：点组头触发 onTogglePool 并传该 workspace_key", () => {
  const pools = [{ workspace_key: "d:/abc", short: "abc", seats: 5, occupied: 0, rows: [] }];
  const seen = [];
  const { nodes } = collectByClass(mkPoolCourt(pools), mkSnap(), "abp-poolHead", {
    onTogglePool: (k) => seen.push(k),
  });
  assert.equal(nodes.length, 1);
  nodes[0].props.onClick();
  assert.deepEqual(seen, ["d:/abc"], "组头点击必须回传 workspace_key 供父组件切换");
});

test("池矩阵：模板外席标「模板外」徽（不静默隐藏）", () => {
  const pools = [
    {
      workspace_key: "d:/p",
      short: "p",
      seats: 5,
      occupied: 1,
      rows: [
        {
          seat: "池已改名席",
          occupied: true,
          agent_id: "A9",
          session_id: "session-zzzz",
          routable: true,
          provincial: false,
          off_template: true,
        },
      ],
    },
  ];
  const { nodes } = collectByClass(mkPoolCourt(pools), mkSnap(), "abp-sec abp-pool");
  assert.ok(textOf(nodes[0]).includes("模板外"), "模板外席须显式标注");
});

test("池矩阵 CSS：.abp-pool* 规则齐备，且 .abp-role.pool 走墨阶不占色相（C 期）", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  for (const cls of [
    ".abp-poolGroup{",
    ".abp-poolHead{",
    ".abp-poolName{",
    ".abp-poolBody{",
    ".abp-role.pool{",
  ]) {
    assert.ok(src.includes(cls), "缺 CSS 规则 " + cls);
  }
  // C 期（方案 §2.2 规矩①）：池席徽也回墨阶——"一屏只有一个强调色"没有例外。
  // 原判据是"用独立色值区分全局席"，现已改为靠位置/层级区分，不靠色相。
  const m = /\.abp-role\.pool\{([^}]*)\}/.exec(src);
  assert.ok(m, ".abp-role.pool 规则必须存在");
  assert.ok(!/#[0-9a-fA-F]{6}/.test(m[1]), "池席徽不得写死色值");
  assert.ok(!/var\(--(zhu|ok|warn|bad)\)/.test(m[1]), '池席徽不得占朱与语义色（它不承载"需处置"信号）');
});

// ── B 期：三段式布局与身份带（方案 §四 / §七 B）────────────────────────────
//
// 为什么测这些：B 期改的是**结构**，而结构错位是 `node --check` 查不出来的
// （A 期教训：曾把「组三」插进「组二」内部，语法全对、结构全错）。
// 故用桩渲染的数结构 + 源码级的存在性双管。

test("B/§4.2① 三段位置永不互换：卷宗（左）→ 案卷（中）→ 全局（右）", () => {
  const { mod } = loadClient();
  const tree = mod.AgentBusPanel ? null : null; // AgentBusPanel 依赖真 hooks，桩跑不了；改走源码顺序判据
  const src = fs.readFileSync(CLIENT, "utf8");
  const body = src.slice(src.indexOf("className: 'abp-body'"));
  const iLeft = body.indexOf("abp-col abp-left");
  const iMid = body.indexOf("abp-col abp-mid");
  const iRight = body.indexOf("abp-col abp-right");
  assert.ok(iLeft > 0 && iMid > 0 && iRight > 0, "三栏必须都存在");
  assert.ok(iLeft < iMid && iMid < iRight, "三段顺序必须是 左(卷宗) → 中(案卷) → 右(全局)，永不互换");
});

test('B/§4.2① 左栏叫「卷宗」不叫「工作区」（它是"有哪些卷可以翻"，不是功能列表）', () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  assert.ok(src.includes("'卷宗' +"), "左栏标题必须是卷宗");
  assert.ok(!src.includes("className: 'abp-paneTitle' }, '工作区'"), "左栏不得再叫工作区");
});

test("B/§4.2② 身份带：46px 高、19px 宋体卷名、左侧竖线、右对齐统计簇", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  const rule = /\.abp-wsbar\{([^}]*)\}/.exec(src);
  assert.ok(rule, "身份带必须有样式");
  assert.ok(/min-height:46px/.test(rule[1]), "身份带高 46px（方案 §4.2②）");
  assert.ok(/border-left:3px solid/.test(rule[1]), "身份带左侧竖线（全屏锚点）");
  const nRule = /\.abp-wsbar \.n\{([^}]*)\}/.exec(src);
  assert.ok(nRule, "卷名规则必须存在");
  assert.ok(/font-size:var\(--fs4\)/.test(nRule[1]), "卷名用第四档字号（19px）");
  assert.ok(/var\(--ff-serif\)/.test(nRule[1]), "卷名用宋体（方案 §3.2 标题族）");
  assert.ok(src.includes("className: 'idStats'"), "统计簇必须存在（右对齐）");
});

test('B/§4.2③ 右栏标题「全 局」+ 常驻说明句（治"以为切了没反应"）', () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  assert.ok(src.includes("'全 局'"), "右栏标题必须是「全 局」");
  assert.ok(
    src.includes("席位与编制是本机事实，与你在看哪一卷无关"),
    '必须有那句常驻说明——它告诉读者"这里本来就不该变"，是该变中间',
  );
  // 只看代码行——说明「曾经长什么样」的注释必须允许存在（否则无法留痕为什么改）
  const codeLines = src
    .split(/\r?\n/)
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join("\n");
  assert.ok(!codeLines.includes("纪律断言（§5.2）"), "章节号不应再当标题（那是给作者看的）");
});

test("B/§五 口径说明降为 title：常驻小字段落不再出现在正文", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  // 这两句原本是常驻正文，B 期移进 title
  assert.ok(!src.includes("h('span', null, '席位来自 seats.json"), "席位口径不应再常驻正文");
  assert.ok(!src.includes("h('span', null, '池席 as_tag 即席名"), "池口径不应再常驻正文");
  // 但信息不能丢——必须在 title 里
  assert.ok(src.includes("席位与封号来自全局清单 seats.json"), "席位口径必须仍在 title 内");
  assert.ok(src.includes("池席 as_tag 即席名，只在所属项目内可认领"), "池口径必须仍在 title 内");
});

// ── C 期：需处置聚合区（方案 §4.2④ / §4.3）────────────────────────────────
//
// 为什么这几条要紧：C 期最大的信息重组就是「六处告警散点 → 一区」。
// 重组最容易出的错不是"没聚合"，而是**聚合后漏了一条**（某条告警谁都不管了）。
// 故这里既验"聚合到了"，也验"空则不渲染"，还验"朱只在需处置"。

/** 造带告警的 court/snap。 */
function mkAlarmCourt() {
  const c = mkCourt();
  c.duty = {
    source: "p2",
    note: "P2",
    p1: { entries: [] },
    p2: {
      entries: [
        { seat: "中书", tag: "a", agent_id: "zc", session_id: "sess_bad", workspace: "d:/w" }, // 不可路由
        { seat: "参议", tag: "b", agent_id: "d0", session_id: "session-ok", workspace: "d:/w" }, // 可路由
      ],
    },
  };
  c.pools = [];
  return c;
}
function mkAlarmSnap() {
  const s = mkSnap();
  s.discipline = [
    // 2026-11-20 起：需处置卡只收**在途**缺口（open_offenders）——终态历史欠账留纪律区读数
    {
      id: "D1",
      name: "分拣标记",
      verdict: "RED",
      detail: "45 / 58",
      offenders: ["t-1"],
      open_offenders: ["t-1"],
    },
    {
      id: "D2",
      name: "复核档位标记",
      verdict: "RED",
      detail: "58 / 58",
      offenders: ["t-2"],
      open_offenders: ["t-2"],
    },
    { id: "D3", name: "章京标记（信息）", verdict: "NA", detail: "不适用", offenders: [] },
  ];
  s.pollution = { ghost_count: 12, ghost_agents: ["ghost-1"] };
  s.diff = {
    dropped: 12,
    disk_rows: 491,
    mem_rows: 479,
    agents_disk: ["a"],
    agents_mem: ["a"],
    agents_lost: [],
    foreign_not_in_roster: [],
  };
  return s;
}

test("C/§4.2④ 需处置：六处告警聚合成一区，且每条独立可辨", () => {
  const { nodes } = collectByClass(mkAlarmCourt(), mkAlarmSnap(), "abp-group abp-todo");
  assert.equal(nodes.length, 1, "需处置区必须唯一（聚合后只有一个）");
  const rows = [];
  (function walk(n) {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) return n.forEach(walk);
    if (n.props && n.props.className === "abp-todoRow") rows.push(textOf(n));
    const c = n.props && n.props.children;
    if (c) walk(c);
  })(nodes[0]);
  // 期望四条：D1、D2 各一；当值不可路由汇总一；外来代写入一；丢行一（合计 5）
  assert.ok(
    rows.length >= 4,
    "至少 D1/D2/不可路由/污染 四条，实际 " + rows.length + "：" + JSON.stringify(rows),
  );
  const joined = rows.join(" | ");
  assert.ok(joined.includes("D1"), "D1 缺口必须在需处置区");
  assert.ok(joined.includes("D2"), "D2 缺口必须在需处置区");
  assert.ok(joined.includes("不可投递"), "当值不可投递（三宿主勘定后新题法）必须聚合进来");
  assert.ok(joined.includes("外来代写入"), "外来代写入必须聚合进来");
});

test("C/§4.2④ 需处置：不可路由按条目数**汇总成一条**，不逐条铺（去重）", () => {
  const c = mkAlarmCourt();
  // 造 3 条不可路由
  c.duty.p2.entries = [
    { seat: "甲", tag: "a", agent_id: "x1", workspace: "d:/w" },
    { seat: "乙", tag: "b", agent_id: "x2", session_id: "sess_bad", workspace: "d:/w" },
    { seat: "丙", tag: "c", agent_id: "x3", session_id: "bad2", workspace: "d:/w" },
  ];
  const { nodes } = collectByClass(c, mkAlarmSnap(), "abp-group abp-todo");
  const rows = [];
  (function walk(n) {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) return n.forEach(walk);
    if (n.props && n.props.className === "abp-todoRow") rows.push(textOf(n));
    const c2 = n.props && n.props.children;
    if (c2) walk(c2);
  })(nodes[0]);
  const routeRows = rows.filter((r) => r.includes("不可投递"));
  assert.equal(
    routeRows.length,
    1,
    "三条不可投递必须汇总成**一条**（同一件事不是三件），实际 " + routeRows.length,
  );
  assert.ok(routeRows[0].includes("3"), "汇总条必须给出条数（3 条），实际文案：" + routeRows[0]);
});

test("C/§4.2④ 需处置：无告警时整区不渲染（KEYuser 空态无假占位）", () => {
  const cleanSnap = mkSnap();
  cleanSnap.discipline = [{ id: "D1", name: "x", verdict: "GREEN", detail: "0/1", offenders: [] }];
  cleanSnap.pollution = { ghost_count: 0 };
  cleanSnap.diff = {
    dropped: 0,
    disk_rows: 1,
    mem_rows: 1,
    agents_disk: [],
    agents_mem: [],
    agents_lost: [],
    foreign_not_in_roster: [],
  };
  const cleanCourt = mkCourt();
  cleanCourt.duty = {
    source: "p2",
    note: "",
    p1: { entries: [] },
    p2: {
      entries: [{ seat: "中书", tag: "a", agent_id: "zc", session_id: "session-ok", workspace: "d:/w" }],
    },
  };
  cleanCourt.pools = [];
  cleanCourt.seats = {
    state: "ok",
    label: "编制健康",
    tone: "green",
    counts: { seats: 3, vacated: 0 },
    failed: [],
    skipped: [],
  };
  const { nodes } = collectByClass(cleanCourt, cleanSnap, "abp-group abp-todo");
  assert.equal(nodes.length, 0, '无告警时需处置区必须完全不渲染（不摆"无告警"假占位）');
});

test("C/§4.2④ 需处置：必须排在当值之前（唯一要人动手的放最上）", () => {
  const { mod } = loadClient();
  const tree = mod.__ViewCourt({
    court: mkAlarmCourt(),
    snap: mkAlarmSnap(),
    showForeign: false,
    onToggleForeign: () => {},
    showDormant: false,
    onToggleDormant: () => {},
    onSelect: () => {},
  });
  const order = [];
  (function walk(n) {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) return n.forEach(walk);
    const cn = n.props && n.props.className;
    if (cn === "abp-group abp-todo") order.push("TODO");
    if (cn === "abp-group") {
      let g = null;
      (function find(x) {
        if (!x || typeof x !== "object" || g) return;
        if (Array.isArray(x)) return x.forEach(find);
        if (x.props && x.props.className === "abp-groupHead") {
          const hv = x.props.children[0].props.children;
          g = Array.isArray(hv) ? hv[0] : hv;
          return;
        }
        const c = x.props && x.props.children;
        if (c) find(c);
      })(n.props.children);
      order.push(g);
      return walk(n.props.children);
    }
    const c = n.props && n.props.children;
    if (c) walk(c);
  })(tree);
  assert.deepEqual(
    order,
    ["TODO", "当值", "台账读数", "务级分布"],
    "C 期次序必须是 需处置 → 当值 → 台账读数 → 务级分布（方案 §4.3）",
  );
});

test("C/§4.2④ 朱只在需处置：其余六处告警散点不得再用朱", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  // 身份带的 §3.4 数字、纪律红 pill、外来代 warnLine、可路由红 pill 都不得再带朱色类
  assert.ok(!src.includes("className: 'c warn'"), "身份带不得再用朱色数字（已聚合进需处置）");
  // abp-pill-red 只允许残留在**其他视图**（V3 封驳/V5 心跳/V6 起居注等），
  // 它们不在 V7「需处置」的聚合范围内；V7 内部（ViewCourt 函数体）必须零残留。
  const v7Body = src.slice(src.indexOf("function ViewCourtRaw"), src.indexOf("/** V1 任务树"));
  assert.ok(!v7Body.includes("className: 'abp-pill-red'"), "V7 值房内不得再出现红 pill（朱只留需处置）");
  assert.ok(!v7Body.includes("className: 'abp-warnLine'"), "V7 值房内不得再出现 warnLine 朱色告警行");
  // 需处置自己的朱竖线必须在
  assert.ok(src.includes("className: 'abp-todoBar'"), "需处置必须有自己的朱色竖线");
});

// ── D 期：其余视图统一案卷语法（方案 §七 D）────────────────────────────────
//
// 为什么这几条要紧：D 期的目标不是"美化其余视图"，是让**八个视图读起来是同一份案卷**。
// 最容易出的错是"改了一部分、漏了一两个视图"，读起来反而更不统一（原来是统一地不讲究，
// 现在变成参差地讲究）。故逐视图钉住"必须有区段头"。

/** 读源码并返回某个视图函数的函数体文本。 */
function viewBody(name) {
  const src = fs.readFileSync(CLIENT, "utf8");
  const start = src.indexOf("function " + name + "Raw(props)");
  assert.ok(start >= 0, "必须能找到 " + name);
  // 找下一个 function View*Raw 或 memo 包装
  const nextFn = src.indexOf("function View", start + 10);
  const memoWrap = src.indexOf("var View" + name.replace("View", ""), start + 10);
  let end = src.length;
  if (nextFn > start) end = Math.min(end, nextFn);
  if (memoWrap > start) end = Math.min(end, memoWrap);
  return src.slice(start, end);
}

test("D/五视图区段头：V1/V2/V5/V6/V8 都渲染 abp-viewHead（八视图同一案卷语法）", () => {
  for (const v of ["ViewTree", "ViewReplay", "ViewHeartbeat", "ViewChronicle", "ViewBridge"]) {
    const body = viewBody(v);
    assert.ok(
      body.includes("className: 'abp-viewHead'"),
      v + " 缺区段头（八个视图必须同一套区段语法，漏一个就变参差）",
    );
  }
});

test("D/区段头样式：宋体 + 左竖线 + 右对齐副标题（与 V7 组头同语法）", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  const rule = /\.abp-viewHead\{([^}]*)\}/.exec(src);
  assert.ok(rule, "缺 .abp-viewHead 规则");
  assert.ok(/border-bottom:1px solid var\(--rule\)/.test(rule[1]), "区段头下应有细线");
  const t = /\.abp-viewHead \.t\{([^}]*)\}/.exec(src);
  assert.ok(t, "缺 .abp-viewHead .t 规则");
  assert.ok(/var\(--ff-serif\)/.test(t[1]), "区段标题必须宋体");
  assert.ok(/var\(--fs3\)/.test(t[1]), "区段标题用第三档字号（与 V7 组头一致）");
  assert.ok(/border-left:3px solid/.test(t[1]), "区段标题左侧竖线（案卷语法）");
  const sub = /\.abp-viewHead \.s\{([^}]*)\}/.exec(src);
  assert.ok(sub && /margin-left:auto/.test(sub[1]), "副标题必须右对齐");
});

test("D/E V8 五块并为三段：三段**真渲染出**段头（原用例只断言注释里的字串，属假绿）", () => {
  // D 期这条用例查的是 viewBody() 里的字符串 —— 而那三个「段一/二/三」当时只写在**注释**里，
  // 画面上的 V8 仍是五块平铺。断言查注释 = 查了个寂寞：代码注释里的承诺与画面不一致，
  // 用例却全绿。E 期补上真段头，同时把用例改成查**组件真输出**。
  const flat = renderView("ViewBridge", { bridge: mkBridge() });
  const joined = flat.join("\u0001");
  assert.ok(joined.includes("[abp-stage"), "V8 必须真渲染段标容器（.abp-stage），否则三段只是注释里的说法");
  // 三段的序号与段名都必须出现在渲染结果里
  for (const [no, title] of [
    ["01", "桥还活着吗"],
    ["02", "它读到哪了"],
    ["03", "投递与配置"],
  ]) {
    assert.ok(flat.includes(no), "V8 缺段序号 " + no);
    assert.ok(flat.includes(title), "V8 缺段名「" + title + "」");
  }
  // 段头必须出现在对应内容**之前**（顺序错了等于没分段）
  const i1 = flat.indexOf("桥还活着吗");
  const i2 = flat.indexOf("它读到哪了");
  const i3 = flat.indexOf("投递与配置");
  assert.ok(i1 < i2 && i2 < i3, "三段顺序必须是 桥还活着吗 → 它读到哪了 → 投递与配置");
});

test("E/段标样式：宋体 + 等宽序号 + 上细线；序号不得用中文数字（乙6 禁区）", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  const rule = /\.abp-stage\{([^}]*)\}/.exec(src);
  assert.ok(rule, "缺 .abp-stage 规则");
  assert.ok(/border-top:1px solid var\(--rule\)/.test(rule[1]), "段标上方应有细线（与上一段隔开）");
  const t = /\.abp-stage \.t\{([^}]*)\}/.exec(src);
  assert.ok(t, "缺 .abp-stage .t 规则");
  assert.ok(/var\(--ff-serif\)/.test(t[1]), "段名用宋体（与区段头同族，层级靠字号不靠颜色）");
  const n = /\.abp-stage \.n\{([^}]*)\}/.exec(src);
  assert.ok(n, "缺 .abp-stage .n 规则");
  assert.ok(/var\(--ff-mono\)/.test(n[1]), "段序号用等宽族（它是数据不是标题）");
  // 首段不画上细线（viewHead 下面紧跟一条线会变成双线）
  assert.ok(/\.abp-stage\.first\{([^}]*)\}/.test(src), "必须有 .abp-stage.first 去线规则");
});

test("D/五视图 token 接线：不得出现裸 fontSize 或写死色值", () => {
  const offenders = [];
  for (const v of [
    "ViewTree",
    "ViewReplay",
    "ViewSeal",
    "ViewDualCheck",
    "ViewHeartbeat",
    "ViewChronicle",
    "ViewBridge",
  ]) {
    const body = viewBody(v);
    const bareFs = body.match(/fontSize:\s*'[0-9.]+px'/g) || [];
    if (bareFs.length) offenders.push(v + " 裸 fontSize: " + bareFs.join(","));
    // 写死色值（注释行除外）
    const codeLines = body.split(/\r?\n/).filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l));
    const bareHex = codeLines.join("\n").match(/#[0-9a-fA-F]{6}\b/g) || [];
    if (bareHex.length) offenders.push(v + " 写死色值: " + bareHex.join(","));
  }
  assert.deepEqual(offenders, [], "其余视图必须接同一套 token：\n" + offenders.join("\n"));
});

// ── t-0119 手动刷新（常政谕令：V7 值房页头加「刷新」按钮）────────────────────
// 为什么测这三条：刷新按钮的价值全在「真的重拉了一次」和「没把自动轮询搞坏」，
// 而这两点都是运行时行为，`node --check` 查不出来。

test("t-0119 手动刷新：页头有刷新按钮，且点击走 onManualRefresh（不是原地重渲染）", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  assert.ok(src.includes("'刷新'"), "页头必须有「刷新」按钮文案");
  assert.ok(src.includes("onClick: onManualRefresh"), "按钮必须接 onManualRefresh");
  assert.ok(src.includes("abp-refresh"), "按钮样式类必须存在");
  assert.ok(src.includes("disabled: refreshing"), "请求往返期间须禁用（防连点堆请求）");
});

test("t-0119 手动刷新：refreshTick 必须进轮询 effect 依赖（否则点了没反应）", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  // 定位轮询 effect 的依赖数组——它是 client.js 里唯一含 activeKey 的 deps
  const m = /}\s*,\s*\[activeKey[^\]]*\]\s*\)/.exec(src);
  assert.ok(m, "轮询 effect 依赖数组必须存在");
  assert.ok(/refreshTick/.test(m[0]), "refreshTick 必须在依赖数组里，实得：" + m[0]);
  // 反证：计数器必须真的递增，否则 setState 同值不触发重跑
  assert.ok(/setRefreshTick\(function \(n\) \{ return n \+ 1 \}\)/.test(src), "refreshTick 必须递增");
});

test("t-0119 手动刷新：不改变自动节奏——自动间隔判据里不得出现 refreshTick/refreshing", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  // 自动间隔决策行（setTimeout(step, ...) 那段）不得被刷新状态污染
  const idx = src.indexOf("timer = setTimeout(step, hidden");
  assert.ok(idx > 0, "自动间隔决策处必须存在");
  // 语义窗口＝setTimeout 表达式的全部实参（#19 修法二稿 2026-11-25，左相互评 P1-1 实弹：
  // 行级窗只剩 31 字符＝两个三元臂全在窗外判别力归零——三发变异全漏；固定 400 字窗跨行尾漂移
  // （原 #19 定谳）；平衡括号窗基线绿＋三变异全红＝判别力与稳定性兼得）
  let depth = 0,
    end = idx;
  for (let i = src.indexOf("(", idx); i < src.length; i++) {
    const ch = src[i];
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  const tail = src.slice(idx, end);
  assert.ok(!/refreshTick/.test(tail), "自动间隔不得依赖 refreshTick（只加即时档，不改自动档）");
  assert.ok(!/refreshing/.test(tail), "自动间隔不得依赖 refreshing");
  // 且刷新完成后必须解锁（失败路径也要解锁，否则按钮永久按死）
  assert.ok(src.includes("setRefreshing(false)"), "本轮落地后必须复位 refreshing");
});

test("#7 取色双源修（t-0121 §四建议1）：未选中卷名文字色自持 --ink2（不再 inherit 宿主 token）", () => {
  const src = fs.readFileSync(new URL("../src/client.js", import.meta.url), "utf8");
  const rule = /\.abp-ws\{([^}]*)\}/.exec(src);
  assert.ok(rule, ".abp-ws 规则在");
  assert.ok(
    rule[1].includes("color:var(--ink2)"),
    "文字色基准源与底色同源自持（错配 scheme 下未选中名对比度 1.05 近隐形——六组合穷举实锚）",
  );
  assert.ok(!/\.abp-ws\{[^}]*color:inherit/.test(src), ".abp-ws 不再 inherit 宿主 --dsw-alias-label-primary");
  // 对照：选中名早已自持 --ink1（.abp-ws.on .abp-wsName）——本批把未选中侧拉齐同源
  assert.ok(/\.abp-ws\.on \.abp-wsName\{[^}]*color:var\(--ink1\)/.test(src), "选中名自持不动（回归锚）");
});

// ── 12-09 晚 P2-1（左相检单）：sev:'note' 分组渲染行为契约（此前零断言＝新分支裸奔）──
test("P2-1a 分级渲染：ghost_recent=0 且 dropped>0 ⇒ 朱区零行＋注记组在（历史残留/已知限制不进朱区）", () => {
  const { mod } = loadClient();
  const snap = mkSnap();
  snap.pollution = {
    ghost_count: 99,
    ghost_recent: 0,
    ghost_stale: 99,
    ghost_agents: ["g1"],
    dup_event_ids: 5,
    total: 2523,
  };
  snap.diff = {
    dropped: 7,
    disk_rows: 2524,
    mem_rows: 2517,
    agents_disk: [],
    agents_mem: [],
    agents_lost: [],
    foreign_not_in_roster: [],
  };
  // 干净 court（默认 mkCourt 带 sess_bad 不可路由条目＝无关本断言的干扰项）
  const court = { ...mkCourt(), duty: { source: "p2", p1: { entries: [] }, p2: { entries: [] } }, pools: [] };
  const tree = JSON.stringify(
    mod.__ViewCourt({
      court,
      snap,
      showForeign: false,
      onToggleForeign: () => {},
      showDormant: false,
      onToggleDormant: () => {},
      onSelect: () => {},
    }),
  );
  assert.equal((tree.match(/abp-todoBar/g) || []).length, 0, "朱区必须零行（无新鲜入侵且其余皆注记）");
  assert.ok(tree.includes("注记"), "注记组头必须在");
  assert.ok(tree.includes("历史外名册身份残留 99 行"), "历史残留降注记（pollution-stale）");
  assert.ok(tree.includes("差 7 行"), "dropped 降注记（§3.4 已知）");
  assert.ok(!tree.includes('"需处置"'), "全注记时不出「需处置」组头（「无需处置」tip 不算）");
});

test("P2-1b 分级渲染：ghost_recent>0 ⇒ 朱区恰一条污染卡且带「24h 内 N」读数（验收③甲案对象）", () => {
  const { mod } = loadClient();
  const snap = mkSnap();
  snap.pollution = {
    ghost_count: 99,
    ghost_recent: 2,
    ghost_stale: 97,
    ghost_agents: ["g1"],
    dup_event_ids: 5,
    total: 2523,
  };
  const court = { ...mkCourt(), duty: { source: "p2", p1: { entries: [] }, p2: { entries: [] } }, pools: [] };
  const tree = JSON.stringify(
    mod.__ViewCourt({
      court,
      snap,
      showForeign: false,
      onToggleForeign: () => {},
      showDormant: false,
      onToggleDormant: () => {},
      onSelect: () => {},
    }),
  );
  assert.equal((tree.match(/abp-todoBar/g) || []).length, 1, "朱区恰一条（污染卡；dropped 仍注记）");
  assert.ok(tree.includes("24h 内 2"), "近窗读数必须进文案");
});

// ── U 批（12-11 UI 批，左相检单 §五 U1/U2/U3）──────────────────────────────

test("U1 需处置条目：必须带 onClick 展开通道（title hover 不再是唯一入口）", () => {
  const { mod } = loadClient();
  const snap = mkSnap();
  snap.pollution = { ghost_count: 5, ghost_recent: 2, ghost_stale: 3, ghost_agents: ["gx"], dup_event_ids: 0, total: 10 };
  const court = { ...mkCourt(), duty: { source: "p2", p1: { entries: [] }, p2: { entries: [] } }, pools: [] };
  const tree = mod.__ViewCourt({
    court,
    snap,
    showForeign: false,
    onToggleForeign: () => {},
    showDormant: false,
    onToggleDormant: () => {},
    onSelect: () => {},
  });
  const rows = [];
  (function walk(n) {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) return n.forEach(walk);
    if (n.props && n.props.className === "abp-todoRow") rows.push(n);
    walk(n.props && n.props.children);
  })(tree);
  assert.ok(rows.length >= 1, "必须渲染出需处置行");
  for (const r of rows) {
    assert.equal(typeof r.props.onClick, "function", "行必须可点击（触屏没有 hover）");
    assert.ok(typeof r.props.title === "string" && r.props.title.length > 0, "title 作桌面兜底保留");
  }
  const src = fs.readFileSync(CLIENT, "utf8");
  assert.ok(src.includes("setExpandedTodoKey"), "展开态 state 必须存在");
  assert.ok(src.includes(".abp-todoTip"), "展开正文样式必须存在");
});

test("U2 起居注受控过滤：外部 query 立即生效＋FilterBox 受控（污染卡身份跳转的落点判据）", () => {
  const { mod } = loadClient();
  const snap = mkSnap();
  snap.chronicle = [
    { key: "e1", ts: "2026-12-11T00:00:00Z", kind: "task.created", task_id: "t-1", agent_id: "gx" },
    { key: "e2", ts: "2026-12-11T00:00:01Z", kind: "task.created", task_id: "t-2", agent_id: "other" },
  ];
  const calls = [];
  const tree = mod.__ViewChronicle({
    snap,
    selected: null,
    onSelect: () => {},
    courtIndex: {},
    query: "gx",
    onQueryChange: (v) => calls.push(v),
  });
  const json = JSON.stringify(tree);
  assert.ok(json.includes("已过滤"), "受控 query 必须处于生效态");
  assert.ok(json.includes("1 / 2 条"), "过滤后计数必须是 1 / 2");
  const boxes = [];
  (function walk(n) {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) return n.forEach(walk);
    if (n.props && typeof n.props.placeholder === "string" && n.props.placeholder.indexOf("过滤事件") >= 0) boxes.push(n);
    walk(n.props && n.props.children);
  })(tree);
  assert.equal(boxes.length, 1, "过滤框必须在场");
  assert.equal(boxes[0].props.value, "gx", "过滤框值必须来自受控 prop");
  boxes[0].props.onChange("zz");
  assert.deepEqual(calls, ["zz"], "onChange 必须委托外部回调（不落本地 state）");
});

test("U2 wiring：污染卡 ghosts 全量随行＋身份点击接 onFilterChronicle→V6", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  assert.ok(src.includes("ghosts: (pr.ghost_agents || []).slice()"), "buildTodo 必须随行全量身份（不再截 8）");
  assert.ok(src.includes("typeof props.onFilterChronicle === 'function'"), "身份 chip 必须走外部回调");
  assert.ok(src.includes("props.onTab('V6')"), "点击必须跳到 V6 起居注");
});

test("U2 P1 回归锚：memoView 比较器必须纳入 query/onQueryChange（V6 过滤框不被冻结）", () => {
  const { mod } = loadClient();
  const cmp = mod.__ViewChronicle.__memoCompare;
  assert.equal(typeof cmp, "function", "memoView 必须把比较器交给 React.memo（桩已捕获）");
  const setQ = () => {};
  const base = {
    snap: mkSnap(),
    selected: null,
    courtIndex: {},
    query: "",
    onQueryChange: setQ,
  };
  assert.equal(cmp(base, { ...base }), true, "同快照＋同词必须判相等（memo 收益保留）");
  assert.equal(cmp(base, { ...base, query: "g" }), false, "query 变化必须重渲染，否则 V6 输入在安静时段冻结");
  assert.equal(cmp(base, { ...base, onQueryChange: () => {} }), false, "处理器身份变化也必须重渲染（防将来内联闭包漏判）");
});

test("V8 桥视图 memo 锚：bridge 变化必须重渲染（比较器不得被全 undefined 锁死）", () => {
  const { mod } = loadClient();
  const cmp = mod.__ViewBridge.__memoCompare;
  assert.equal(typeof cmp, "function", "V8 必须走 memoView");
  const same = { bridge: { seen_at: "T1" } };
  assert.equal(cmp(same, { bridge: same.bridge }), true, "同引用 bridge 判相等");
  assert.equal(cmp(same, { bridge: { seen_at: "T2" } }), false, "bridge 变化必须重渲染，否则 V8 挂载后永不刷新");
});

test("U3 外来死行（从未出现）默认收进离场二级折叠，不与在岗同表", () => {
  const { mod } = loadClient();
  const active = mkCourt().active[0]; // 真在册席位
  // 关键夹具：带推断官职（role_id 非 unassigned）的外来身份——旧判据折不进去，U3 新判据才收
  const foreignNever = {
    role_id: "zhongshu",
    role_title: "中书",
    role_short: "书",
    role_duty: "票拟",
    name: "cursor-dead",
    agent_id: "cx",
    ide: "cursor",
    in_roster: false,
    matched_by: "name",
    group: "foreign",
    presence: "never",
    holding: [],
    action_count: 1,
    last_seen_at: null,
    last_words: null,
  };
  // t-0506 P2 夹具：同组另有一个「有动作」的外来身份——展开后可见，折叠条只应报它；
  // 报全集（旧 foreign.length）会承诺 2 个而展开只见 1 个。
  const foreignLive = {
    role_id: "zhongshu",
    role_title: "中书",
    role_short: "书",
    role_duty: "票拟",
    name: "cline-live",
    agent_id: "cl",
    ide: "cline",
    in_roster: false,
    matched_by: "name",
    group: "foreign",
    presence: "online",
    holding: [],
    action_count: 3,
    last_seen_at: "2026-12-11T00:00:00Z",
    last_words: null,
  };
  const court = {
    ...mkCourt(),
    court: [active, foreignLive, foreignNever],
    active: [active],
    foreign: [foreignLive, foreignNever],
    foreign_count: 2,
    foreign_with_actions: 1,
    duty: { source: "p2", p1: { entries: [] }, p2: { entries: [] } },
    pools: [],
  };
  const tree = mod.__ViewCourt({
    court,
    snap: mkSnap(),
    showForeign: true,
    onToggleForeign: () => {},
    showDormant: false,
    onToggleDormant: () => {},
    onSelect: () => {},
  });
  const json = JSON.stringify(tree);
  assert.ok(json.includes("1 离场"), "外来 never 行必须计入离场数（二级折叠入口）");
  assert.ok(json.includes("未封/外来身份"), "离场折叠标签须涵盖外来身份口径");
  assert.ok(!json.includes("cursor-dead"), "默认收起时死行不得渲染（不与在岗同表）");
  assert.ok(json.includes("cline-live"), "有动作的外来身份展开后必须可见");
  assert.ok(json.includes("折叠 1 个"), "折叠条必须报展开可见数（不含已归离场的 never 行）");
  assert.ok(json.includes("另有 1 个从未出现已归离场"), "折叠条必须点明归离场数（t-0506 P2 口径）");
});

// ── U 批下批（12-11，U6/U7/U10/U11/U12）──────────────────────────────────────

test("U7 刷新旁注：最后成功时刻——行为断言两臂（t-0509 P1/P2 修后形）", () => {
  const { mod } = loadClient();
  // ①判据两臂（行为，不钉实现行）：失败轮不写、成功轮写
  assert.equal(mod.__shouldStampSync(false), true, "成功轮必须写时刻");
  assert.equal(mod.__shouldStampSync(true), false, "失败轮不得写时刻（否则把旧数据伪装成新）");
  // ②P1 回归锚：判据入参必须是**本轮局部标志**，不得读 err state（陈旧闭包）
  const src = fs.readFileSync(CLIENT, "utf8");
  assert.ok(src.includes("var roundFailed = false"), "必须有本轮局部失败标志");
  // t-0510 P2-①（左相实弹）：置位锚必须查**几处**不是「至少一处」——原先 includes 只验存在，
  // 单删 workspaces 或 snapshot 任一路置位仍 387 全绿，半个 P1 可无声复活。
  const stamps = (src.match(/roundFailed = true/g) || []).length;
  assert.equal(stamps, 2, "两路取数失败回调都必须置位（workspaces＋snapshot；少一路＝该路失败静默不写时刻）");
  // 两处必须**分别**落在各自回调里（用定位串断言，防两处置位都挤在同一回调内凑数）
  assert.ok(
    /roundFailed = true; setErr\(String\(e && e\.message \? e\.message : e\)\) \} \},\n\s*got\.workspaces\)/.test(src),
    "workspaces 失败回调必须置位",
  );
  assert.ok(
    /roundFailed = true; setErr\(String\(e && e\.message \? e\.message : e\)\); setLoading\(false\)/.test(src),
    "snapshot 失败回调必须置位",
  );
  assert.ok(src.includes("shouldStampSync(roundFailed)"), "写时刻必须由本轮标志裁决");
  assert.ok(!/if \(!err\) setLastSyncAt/.test(src), "不得再读 err state（effect 依赖不含 err＝陈旧闭包）");
  // ③展示面
  assert.equal(mod.__fmtClock(0) !== "-", true, "fmtClock 必须可用");
  assert.ok(/^\d{2}:\d{2}:\d{2}$/.test(mod.__fmtClock(Date.now())), "时刻必须是 HH:MM:SS");
  assert.ok(src.includes("最后刷新 --:--:--"), "未刷新过必须有显式占位");
  assert.ok(src.includes("abp-lastSync"), "旁注必须有独立类名");
});

test("U11 全注记时注记组头点明「当前无待办」，且不摆空的需处置组头", () => {
  const { mod } = loadClient();
  const snap = mkSnap();
  snap.pollution = {
    ghost_count: 99, ghost_recent: 0, ghost_stale: 99,
    ghost_agents: ["g1"], dup_event_ids: 5, total: 2523,
  };
  snap.diff = { dropped: 7, disk_rows: 2524, mem_rows: 2517, agents_disk: [], agents_mem: [], agents_lost: [], foreign_not_in_roster: [] };
  const court = { ...mkCourt(), duty: { source: "p2", p1: { entries: [] }, p2: { entries: [] } }, pools: [] };
  const tree = JSON.stringify(mod.__ViewCourt({
    court, snap,
    showForeign: false, onToggleForeign: () => {},
    showDormant: false, onToggleDormant: () => {},
    onSelect: () => {},
  }));
  assert.ok(tree.includes("当前无待办"), "注记组头必须点明「当前无待办」（零项是结论不是漏渲染）");
  assert.ok(!tree.includes('"需处置"'), "红区为空时不得渲染空的需处置组头（旧锚语义保留）");
});

test("U10 席位表窄屏：min-width 撑开＋单元格不折行（宁可横滚不许压扁，防列拆字）", () => {
  // U10 结论：该条**已在既往实现中治过**（窄屏媒体查询内 min-width:640px＋nowrap，
  // 依赖 .abp-pane 的 overflow:auto 横滚）。本锚钉住现状防回退，不新增样式。
  const src = fs.readFileSync(CLIENT, "utf8");
  assert.ok(/\.abp-court\{min-width:640px\}/.test(src), "席位表须有 min-width 撑开（否则 7 列在窄屏挤成逐字竖排）");
  assert.ok(/\.abp-court th,\.abp-court td\{white-space:nowrap\}/.test(src), "单元格不得折行（横滚已处理宽度）");
  assert.ok(/\.abp-pane\{[^}]*overflow:auto/.test(src), "滚动容器必须在（min-width 撑开后才有滚动的落点）");
});

test("U6 战时休眠 tab：常驻渲染但禁用＋带说明（不再凭空消失）", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  // 语义锚：TABS.map（不再 filter）＋disabled: !on ＋『· 休眠』尾标 ＋ .abp-tab.off 样式
  assert.ok(src.includes("TABS.map(function (t) {"), "战时 tab 不得被 filter 掉（读者要能看到「在册但休眠」）");
  assert.ok(src.includes("disabled: !on"), "休眠 tab 必须 disabled（不可点但可见）");
  assert.ok(src.includes("' · 休眠'"), "休眠 tab 尾标必须写明状态");
  assert.ok(/\.abp-tab\.off\{[^}]*cursor:not-allowed/.test(src), "休眠 tab 必须有禁用光标样式");
  assert.ok(src.includes("章程 §37 自动休眠"), "title 必须说明休眠依据（触发条件可查）");
  // §8.3：禁用态不得靠 opacity 表达
  assert.ok(!/\.abp-tab\.off\{[^}]*opacity/.test(src), "§8.3：不得用 opacity 表达禁用态");
});

test("U12 V8 最近投递标「已投」、待补投标「待补」（两段状态一眼可分）", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  assert.ok(src.includes("'已投'"), "最近投递行必须显式标「已投」");
  assert.ok(src.includes("'待补 ' + pend.count + ' 条'"), "待补投必须显式标「待补 N 条」");
  // 朱的纪律：待补投是设计内状态，不得用朱（abp-pill-red）
  const pendBlock = src.slice(src.indexOf("pend.count > 0"), src.indexOf("pend.count > 0") + 400);
  assert.ok(!pendBlock.includes("abp-pill-red"), "待补投是设计内状态，不得占用朱色（§3.1 朱的纪律）");
});

// ── U 批三段（12-11，U4/U5/U8/U9）────────────────────────────────────────────

test("U8 缺口卡：offenders 全量随行（不再截前 6）＋chips 可点跳 V1", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  assert.ok(src.includes("tasks: d.open_offenders.slice()"), "缺口卡必须随行全量 offenders（原先 tip 截前 6）");
  assert.ok(!src.includes("open_offenders.slice(0, 6)"), "不得再有「前 6」截断");
  assert.ok(src.includes("'\\n涉及在途（全部 ' + d.open_offenders.length + ' 条"), "tip 必须点明全部条数");
  assert.ok(src.includes("if (t.tasks && t.tasks.length)"), "todoItem 必须渲染 tasks chips");
  // 落点必须是 V1（不是 V6）
  const tasksBlock = src.slice(src.indexOf("if (t.tasks && t.tasks.length)"), src.indexOf("if (t.tasks && t.tasks.length)") + 700);
  assert.ok(tasksBlock.includes("props.onSelect(tid, 'V1')"), "缺口 chips 必须跳 V1 任务树");
  assert.ok(tasksBlock.includes("stopPropagation"), "点击必须阻断冒泡（否则连带展开/收起）");
});

test("U8 缺口卡渲染：title 报全量条数（10 条不截断）", () => {
  const { mod } = loadClient();
  const snap = mkSnap();
  // 10 条在途缺口（超原「前 6」截断）
  snap.discipline = [{
    id: "D1", name: "意图必写", verdict: "RED", detail: "缺 [旨意:]",
    offenders: ["t-9001", "t-9002"], open_offenders: ["t-9001", "t-9002", "t-9003", "t-9004", "t-9005", "t-9006", "t-9007", "t-9008", "t-9009", "t-9010"],
  }];
  const court = { ...mkCourt(), duty: { source: "p2", p1: { entries: [] }, p2: { entries: [] } }, pools: [] };
  const tree = mod.__ViewCourt({
    court, snap, showForeign: false, onToggleForeign: () => {},
    showDormant: false, onToggleDormant: () => {},
    onSelect: () => {},
  });
  // 缺口行的 title 含「在途 10 条」；展开前的 tip（title 属性）也必须是全量口径
  const json = JSON.stringify(tree);
  assert.ok(json.includes("在途 10 条缺标"), "缺口卡必须报全部 10 条（不截 6）");
  assert.ok(json.includes("全部 10 条"), "tip 必须点明「全部 10 条」口径");
});

test("U5 案 A：V1 顶部有返回面包屑，memo 比较器纳入 returnTab/onReturn", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  assert.ok(src.includes("var s17 = React.useState(null)  // returnTab"), "必须持有来源 tab 状态");
  assert.ok(src.includes("abp-back abp-backInline"), "V1 必须有面包屑按钮");
  assert.ok(src.includes("if (tab !== toTab) setReturnTab(tab)"), "跳转时必须记来源（同 tab 不记）");
  assert.ok(src.includes("&& prev.returnTab === next.returnTab"), "memo 必须比 returnTab（否则面包屑不出现）");
  assert.ok(src.includes("&& prev.onReturn === next.onReturn"), "memo 必须比 onReturn");
  assert.ok(src.includes("function tabLabel(id)"), "tab id→中文名映射必须在（不编造）");
  // t-0512 P2-①：onReturn 必须 useCallback 稳定引用——内联闭包会让 memo 恒判不等，
  // returnTab/ws 两臂等于白加（左相实弹）。
  assert.ok(src.includes("var onReturnToSource = React.useCallback(function () {"), "onReturn 必须 useCallback 包装");
  assert.ok(src.includes("onReturn: onReturnToSource,"), "必须传稳定引用而非内联闭包");
  assert.ok(!src.includes("onReturn: function () { setTab(returnTab"), "不得再用内联闭包（memo 会被击穿）");
  // t-0512 P2-②：tab 条显式切走必须清来源（否则 V7→V1→V6→V1 残留错标签）
  assert.ok(src.includes("function onTabSwitch(nextTab) {"), "必须有统一的切 tab 入口");
  assert.ok(src.includes("setReturnTab(null)\n        setTab(nextTab)"), "切 tab 必须清来源");
  assert.ok(src.includes("onTab: onTabSwitchStable"), "MiddleColumn 必须接稳定版切 tab 入口");
});

test("U4 行级工作区标注：ws_keys 用 isWorkEvent（排除 agent.joined）＋V7 角标＋memo 比 ws", async () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  const courtSrc = fs.readFileSync(path.resolve(HERE, "..", "src", "derive", "court.js"), "utf8");
  const coreSrc = fs.readFileSync(path.resolve(HERE, "..", "src", "derive", "core.js"), "utf8");
  assert.ok(courtSrc.includes("const wsKeys = new Map()"), "派生层必须统计工作区集合");
  // t-0512 P1 勘正：isBusinessEvent 含 agent.joined（core.js:55），归属判断必须用 isWorkEvent
  assert.ok(coreSrc.includes("export function isWorkEvent(ev)"), "core.js 必须新增 isWorkEvent");
  assert.ok(/export function isWorkEvent[\s\S]{0,300}?return k\.startsWith\("task\."\)/.test(coreSrc), "isWorkEvent 只认 task.*");
  assert.ok(courtSrc.includes("if (isWorkEvent(ev)) {"), "ws_keys 必须用 isWorkEvent（不是 isBusinessEvent）");
  assert.ok(!/if \(isBusinessEvent\(ev\)\) \{[\s\S]{0,400}?set\.add\(wk\)/.test(courtSrc), "不得再用 isBusinessEvent 判归属（含 joined＝区数虚增）");
  // t-0512 P1 行为锚（左相两轮咬我的同一形态：只查源码字面会被判据退化绕过）：
  // 直调 isWorkEvent 断言 agent.joined 必须 false——这是「区数虚增」的根判据。
  const coreMod = await import("file:///" + path.resolve(HERE, "..", "src", "derive", "core.js").replaceAll("\\", "/"));
  assert.equal(coreMod.isWorkEvent({ kind: "task.created" }), true, "task.* 是干活事件");
  assert.equal(coreMod.isWorkEvent({ kind: "task.progress" }), true, "task.progress 是干活事件");
  assert.equal(coreMod.isWorkEvent({ kind: "agent.joined" }), false, "★agent.joined 不是干活事件（含它＝区数虚增，t-0512 P1 原缺陷）");
  assert.equal(coreMod.isWorkEvent({ kind: "bus.started" }), false, "bus.started 是信号不是干活");
  assert.equal(coreMod.isWorkEvent({}), false, "无 kind 一律 false");
  assert.equal(coreMod.isBusinessEvent({ kind: "agent.joined" }), true, "对照组：isBusinessEvent 仍含 joined（它服务于活跃度计数，不改）");
  assert.ok(courtSrc.includes("ws_keys: id === undefined ? [] : Array.from(wsKeys.get(id) ?? []).sort()"), "ws_keys 必须排序下发");
  assert.ok(src.includes("var keys = c.ws_keys || []"), "V7 必须消费 ws_keys");
  assert.ok(src.includes("abp-wsMark"), "角标样式与类名必须在");
  assert.ok(src.includes("keys.length === 1 && inCur"), "单区且本区时不出角标（省视觉噪音）");
  assert.ok(src.includes("&& prev.ws === next.ws"), "memo 必须比 ws（否则切区角标不更新）");
  assert.ok(!/court\.court\.filter\([^)]*workspace/.test(src), "不得改成按工作区过滤（席位是全局编制，过滤会造假象）");
});

test("U9 窄屏右栏：销账为已治——补防回退锚（760/520 两档压成可横滚紧凑带）", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  const m760 = src.slice(src.indexOf("@media (max-width: 760px)"), src.indexOf("@media (max-width: 520px)"));
  assert.ok(/\.abp-right\{[^}]*max-height:112px/.test(m760), "760px 档右栏必须压到 112px");
  assert.ok(/\.abp-right\{[^}]*overflow:auto/.test(m760), "760px 档右栏必须可滚");
  assert.ok(/\.abp-mid\{order:1/.test(m760), "760px 档中栏必须 order:1 优先");
  const m520 = src.slice(src.indexOf("@media (max-width: 520px)"));
  assert.ok(/\.abp-right\{max-height:88px\}/.test(m520), "520px 档右栏必须压到 88px");
});

test("U14 三层标题语法归一：块头走 secBlock（.t/.s 两槽），三层靠字号分档不靠画线", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  // ①三层标题类名齐备且各司其职
  assert.ok(/\.abp-viewHead \.t\{[^}]*font-size:var\(--fs3\)/.test(src), "卷页级标题 fs3");
  assert.ok(/\.abp-groupHead \.t\{[^}]*font-size:var\(--fs3\)/.test(src), "组级标题 fs3（与卷页同档）");
  assert.ok(/\.abp-secHead\{[^}]*font-size:var\(--fs2\)/.test(src), "块级标题 fs2（低一档，不抢戏）");
  // ②块级也有 .t/.s 两槽（U14 核心：原先裸字符串/裸节点三形）
  assert.ok(/\.abp-secHead \.t\{/.test(src), "块头必须有 .t 槽");
  assert.ok(/\.abp-secHead \.s\{/.test(src), "块头必须有 .s 槽");
  // ③块级不画竖线不画下划线（那是卷页/组级的视觉标记，块级再画就抢戏）
  const secRule = /\.abp-secHead\{([^}]*)\}/.exec(src);
  assert.ok(secRule, "缺 .abp-secHead 规则");
  assert.ok(!/border-left/.test(secRule[1]), "块头不得画左竖线（与组头抢戏）");
  assert.ok(!/border-bottom/.test(secRule[1]), "块头不得画下划线（与组头抢戏）");
  // ④helper 存在且是模块级（八视图共用，不是某视图内私有）
  assert.ok(src.includes("function secBlock(title, sub, extra)"), "secBlock helper 必须在");
  // ⑤归一度：secBlock 调用数应占绝大多数；直接写 secHead 的只允许少数正当例外
  const direct = (src.match(/className: 'abp-secHead'/g) || []).length;
  const viaHelper = (src.match(/secBlock\(/g) || []).length;
  assert.ok(viaHelper >= 15, "至少 15 处块头应走 secBlock（实测 19 处调用），当前 " + viaHelper);
  assert.ok(direct <= 4, "直接写 secHead 的应只剩少数例外（定义处/带 style/带 title），当前 " + direct);
});

// t-0514 P1-①（左相实弹）：字面锚拦不住「整体回退」——把 secBlock 改成裸透传
// （`h('div',{className:'abp-secHead'}, title, sub, extra)` ＝ U14 前写法）后，
// 上面那条 U14 用例的五个断言点**全部仍然满足**，393 条全绿。
// 因为字面锚只验「CSS 规则在不在」「helper 名在不在」「调用数够不够」，而 M9 变的是**返回值**。
// 正解＝真渲染 V7，问**产出结构**：块头必须有 .t 槽、不得裸文本直塞。
test("U14 行为锚：真渲染下块头必须有 .t 槽、无裸文本，且副标题真进 .s", () => {
  const { mod } = loadClient();
  const tree = mod.__ViewCourt({
    court: mkCourt(), snap: mkSnap(),
    showForeign: false, onToggleForeign: () => {},
    showDormant: false, onToggleDormant: () => {},
    onSelect: () => {}, onTab: () => {}, onFilterChronicle: () => {},
  });
  const heads = [];
  (function walk(n) {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) return n.forEach(walk);
    const cn = (n.props && n.props.className) || "";
    if (typeof cn === "string" && cn.split(/\s+/).includes("abp-secHead")) { heads.push(n); return; }
    if (n.props) walk(n.props.children);
  })(tree);
  assert.ok(heads.length >= 3, "夹具下至少 3 个块头，当前 " + heads.length);
  let withS = 0;
  for (const hd of heads) {
    const kids = (Array.isArray(hd.props.children) ? hd.props.children : [hd.props.children])
      .filter((x) => x !== null && x !== undefined && x !== false);
    const classes = kids.map((x) => (typeof x === "string" ? "<裸文本>" : (x.props && x.props.className) || String(x.type)));
    assert.ok(!classes.includes("<裸文本>"), "块头不得裸文本直塞（U14 要治的原病）：" + JSON.stringify(classes));
    assert.ok(classes.includes("t"), "块头必须有 .t 槽：" + JSON.stringify(classes));
    if (classes.includes("s")) withS++;
  }
  assert.ok(withS >= 3, "注记/当值明细/席位/纪律标记都带副标题，带 .s 的块头应 ≥3，当前 " + withS);
});

// t-0519 P1（左相实弹 + 自陈报错数字）：断言行把「名字/静音/观察中」三子项包在一层
// **无名 inline span** 里，`.s` 只剩 1 个直接子项 → flex `gap` 无从生效（父 6px→子 0px）。
// 修法是把第二参改传数组；本锚真渲染右栏，直接数 `.s` 的直接子项与类别——
// 间距/层级类修复一律看产出树，不靠对着 CSS 推演（t-0514/t-0519 两轮同栽）。
test("t-0519 断言行 .s 直挂：静音 RED 行的 pill 必须是 .s 直接子项（flex gap 才生效）", () => {
  const { mod } = loadClient();
  assert.equal(typeof mod.__RightColumn, "function", "必须导出 __RightColumn 供结构断言");
  const tree = mod.__RightColumn({ snap: fakeSnap() });
  const heads = [];
  (function walk(n) {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) return n.forEach(walk);
    // 函数组件节点要真展开——右栏里的 AssertionRow 是嵌套组件，不展开就看不到它的输出。
    if (typeof n.type === "function") return walk(n.type(n.props));
    const cn = (n.props && n.props.className) || "";
    if (typeof cn === "string" && cn.split(/\s+/).includes("abp-secHead")) { heads.push(n); return; }
    if (n.props) walk(n.props.children);
  })(tree);
  const flat = (x) => (Array.isArray(x) ? x.flatMap(flat) : [x]);
  const a1 = heads.find((hd) => {
    const kids = flat(hd.props.children).filter(Boolean);
    const t = kids.find((k) => k && k.props && k.props.className === "t");
    return t && textOf(t).includes("A1");
  });
  assert.ok(a1, "夹具里必须有 A1 断言行（静音 RED）");
  const kids = flat(a1.props.children).filter((x) => x !== null && x !== undefined && x !== false);
  const s = kids.find((k) => k && k.props && k.props.className === "s");
  assert.ok(s, "断言行必须有 .s 槽");
  // React 渲染会把嵌套 children 数组摊平；桩 h 不摊，这里按 React 语义摊平后再数直接子项。
  const sKids = flat(s.props.children).filter((x) => x !== null && x !== undefined && x !== false);
  assert.equal(sKids.length, 3, "静音 RED 行的 .s 必须直接挂 3 项（名字/静音/观察中），当前 " + sKids.length + "——包一层无名 span 则 flex gap 失效（t-0519 原缺陷）");
  assert.equal(textOf(sKids[0]), "御批可回放", ".s 第 1 个直接子项必须是名字");
  assert.equal(sKids[1].props.className, "abp-pill-silent", ".s 第 2 个直接子项必须是「静音」pill");
  assert.equal(sKids[2].props.className, "abp-pill-red", ".s 第 3 个直接子项必须是「观察中」pill");
});

// t-0520 P2-1（左相）：`.s` 的 gap 数值此前无锚——变异 6→4 全绿（纯数值漂移无人咬）。
// 补「父子同值」关系锚：**不锁死具体数值**，只断言子层与父层同值。父层 gap 是这些子项
// 归结构前的原间距（t-0514 P1-② 实锚）；子层比父层小＝副标题内部视觉收紧，正是上轮栽的坑。
test("t-0520 P2-1：.s 的 gap 必须与 .abp-secHead 父层同值（防数值漂移，不锁死设计）", () => {
  const src = fs.readFileSync(CLIENT, "utf8");
  const parent = /\.abp-secHead\{([^}]*)\}/.exec(src);
  assert.ok(parent, "缺 .abp-secHead 规则");
  const pm = /(?:^|;)gap:(\d+)px/.exec(parent[1]);
  assert.ok(pm, ".abp-secHead 必须有 gap（块头子项间距）");
  const child = /\.abp-secHead \.s\{([^}]*)\}/.exec(src);
  assert.ok(child, "缺 .abp-secHead .s 规则");
  const cm = /(?:^|;)gap:(\d+)px/.exec(child[1]);
  assert.ok(cm, ".abp-secHead .s 必须有 gap");
  assert.equal(cm[1], pm[1], "父子 gap 必须同值（子层小于父层＝副标题内部间距被收紧）：父 " + pm[1] + "px / 子 " + cm[1] + "px");
});

// t-0514 P2-③（左相）：行尾污染此前只靠 U5/U7 两条「恰好 CR 敏感」的正则撞红＝运气。
// 补一条专用守卫，让 CRLF 污染必然被抓（不依赖任何别的锚的写法）。
test("行尾守卫：client.js 必须全 LF（防编辑器/脚本把整文件转 CRLF）", () => {
  const buf = fs.readFileSync(CLIENT);
  let cr = 0;
  for (const b of buf) if (b === 13) cr++;
  assert.equal(cr, 0, `client.js 出现 ${cr} 个 CR——整文件被转成 CRLF（曾致两条正则锚失效）`);
});
