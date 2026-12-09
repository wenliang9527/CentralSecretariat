// client-core.js — dsh-agent-bus-panel · Client 判据纯函数层（QX-03 线A② 拆分件④，t-0484）
//
// 拆分边界（方案卷 §六·QX-03「panel client 按视图／状态／API／渲染拆分，构建产物保持不变」）：
// 宿主 ModuleLoader 是**单 bundle 硬约束**——boot graph 每插件只挂一个 clientPath（dsh-client-modules
// resolveMeta 实锚），浏览器闭包禁 ESM import，双 load 块的子 id 不在 HMR 失效面（invalidate 只按
// graph 条目 id）。故拆分形态＝**判据纯函数出册到本文件**（ESM，宿主半区与 Node 测试同源直 import）；
// client.js 主壳保持唯一 load 块（视图组件与装配层——闭包+React 语义强耦合面不抽），并从本文件
// **复制判据实现**——不行，违反单真源。终案：本文件是判据真源，client.js 的同形实现删除，
// 测试改造为「行为锚走 client.js 导出面（运行时真值）＋单真源结构锚钉两文件一致性」。
//
// 等价性纪律（修复原则⑦）：client.js 的运行时实现与本文件保持逐字同形（除缩进/注释）；
// client.test 的「双真源一致性锚」逐函数钉住——漂移即红。抽不动的（React 钩子面 useStable/
// memoView/getJson 的 fetch 语义）不搬，留在主壳。

/** 类名拼接（truthy 入参跳过）。 */
export function cls() {
  var out = [];
  for (var i = 0; i < arguments.length; i++) if (arguments[i]) out.push(arguments[i]);
  return out.join(" ");
}

/** 取路径末段作显示名（`d:/example-project` → `example-project`），完整路径放 title。 */
export function baseName(key) {
  var s = String(key || "")
    .replace(/\\/g, "/")
    .replace(/\/+$/, "");
  var parts = s.split("/").filter(Boolean);
  return parts.length ? parts[parts.length - 1] : s;
}

/** 父级路径（`d:/a/b/c` → `d:/a/b`），用于副标题。 */
export function parentPath(key) {
  var s = String(key || "")
    .replace(/\\/g, "/")
    .replace(/\/+$/, "");
  var i = s.lastIndexOf("/");
  return i > 0 ? s.slice(0, i) : "";
}

export function fmtTime(iso) {
  if (typeof iso !== "string") return "-";
  var m = /T(\d{2}:\d{2}:\d{2})/.exec(iso);
  return m ? m[1] : iso;
}

export function fmtSecs(ms) {
  if (typeof ms !== "number" || !isFinite(ms)) return "-";
  var s = Math.round(ms / 1000);
  if (Math.abs(s) < 90) return s + "s";
  return Math.round(s / 60) + "min";
}

/**
 * 距今多久（人读）。入参是**绝对时刻** ISO 串（服务端只下发 last_seen_at）。
 * 相对时间在前端现算——它本来就该随钟走，不该由服务端每轮重算下发
 * （那样内容每秒都不同，会击穿 useStable/memo 的内容比较）。
 */
export function fmtAgo(iso) {
  if (typeof iso !== "string" || iso === "") return "从未";
  var ms = Date.parse(iso);
  if (!isFinite(ms)) return "从未";
  var s = Math.round((Date.now() - ms) / 1000);
  if (s < 0) s = 0;
  if (s < 60) return s + " 秒前";
  if (s < 3600) return Math.round(s / 60) + " 分钟前";
  if (s < 86400) return Math.round(s / 3600) + " 小时前";
  return Math.round(s / 86400) + " 天前";
}

/**
 * 会话 id 短形式：`session-` 前缀保留 + 前 8 位。
 * 与 bridge.js shortSession 同款口径（两包各自实现，防跨包依赖）；
 * 池矩阵用它把 36 字符 uuid 压成可扫读的形状徽，全值挂 title。
 */
export function shortSession(sid) {
  if (typeof sid !== "string" || sid === "") return "-";
  var m = /^session-([0-9a-fA-F-]+)$/.exec(sid);
  if (m) return "session-" + m[1].slice(0, 8);
  // 非 session- 形状（如 zcode 的 sess_*）原样截短显示，不改判据——
  // 可路由与否由 snapshot.poolsView 的 routable 决定，这里只管排版
  return sid.length > 16 ? sid.slice(0, 14) + "…" : sid;
}

/**
 * 深比较两个 JSON 值（仅用于轮询结果判重：数据是纯 JSON，无函数/循环引用）。
 * 对数组按序比、对对象按键集比。规模在几十 KB 级，每 2s 一次可接受。
 */
export function sameJson(a, b) {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  var aIsArr = Array.isArray(a);
  if (aIsArr !== Array.isArray(b)) return false;
  if (aIsArr) {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i += 1) if (!sameJson(a[i], b[i])) return false;
    return true;
  }
  var ka = Object.keys(a);
  var kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (var j = 0; j < ka.length; j += 1) {
    var k = ka[j];
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (!sameJson(a[k], b[k])) return false;
  }
  return true;
}

/** 战时态判据（B4/P5）：在场（active/recent）ide 数 ≥3。 */
export function wartimeEnabledOf(court) {
  try {
    if (!court || !Array.isArray(court)) return false;
    var ides = {};
    for (var i = 0; i < court.length; i++) {
      var c = court[i];
      if (!c || !c.ide) continue;
      // 只看「在场」的：active/recent；久无动作与从未出现的会话不算在场
      if (c.presence !== "active" && c.presence !== "recent") continue;
      ides[c.ide] = true;
    }
    return Object.keys(ides).length >= 3;
  } catch (e) {
    return false;
  }
}

/**
 * B4/P5：是否显示某 tab。
 * 战时视图（V3/V4）在当前编制下永远无数据——占着 2/8 的 tab 宽度。
 * 但**不删代码**：章程 §37 写明 fleet 扩编后战时可重启，删除会让重启时无视图可用。
 */
export function shouldShowTab(tab, wartimeEnabled) {
  return tab.wartime === true ? wartimeEnabled === true : true;
}

/**
 * 是否允许发条件请求（`If-None-Match`）。
 *
 * **这是本轮修复的核心判据，抽成纯函数以便单测**——否则这条 bug 只能靠肉眼复查，
 * 而它恰恰是「肉眼看起来完全正确」的那一类（代码逻辑自洽，只是前提假设错了：
 * 假设「有 ETag 缓存」⇒「本地有数据」，面板重开后该假设不成立）。
 *
 * 两个条件必须同时满足：
 *   ① 调用方声明本地**确有**该 url 的数据（`hasLocalData`）；
 *   ② 缓存表里有该 url 的 ETag 条目。
 * 只看 ② 就会重开面板后空屏（304 但无数据可沿用）。
 *
 * @param {{etag:string, has:boolean}|undefined} cacheEntry
 * @param {boolean} hasLocalData
 * @returns {boolean}
 */
export function shouldSendConditional(cacheEntry, hasLocalData) {
  if (hasLocalData !== true) return false; // 本地没数据 → 必须拿全量，无条件请求
  if (cacheEntry === undefined || cacheEntry === null) return false;
  if (typeof cacheEntry.etag !== "string" || cacheEntry.etag === "") return false;
  return cacheEntry.has === true;
}

/** 明暗方案判据（E 期）：快照 active.colorScheme === 'light' 才亮，否则一律暗（取不到快照也暗）。 */
export function schemeOf(snapshot) {
  try {
    if (snapshot && snapshot.active && snapshot.active.colorScheme === "light") return "light";
  } catch (e) {
    /* 快照形状变了就按暗色办 */
  }
  return "dark";
}

/** 视图过滤命中判据（B2/M1）：q 空恒真；字段 null/undefined 跳过；大小写不敏感子串。 */
export function hitQuery(q, fields) {
  if (!q) return true;
  var needle = q.toLowerCase();
  for (var i = 0; i < fields.length; i++) {
    var f = fields[i];
    if (f !== undefined && f !== null && String(f).toLowerCase().indexOf(needle) >= 0) return true;
  }
  return false;
}

/** 状态徽记表（九态）。 */
export const STATUS_MARK = {
  completed: "✓",
  failed: "✗",
  cancelled: "⊘",
  expired: "⌛",
  ready: "○",
  claimed: "◐",
  working: "◑",
  blocked: "▣",
  unknown: "?",
};

/** 在线状态（推断）→ 中文 + 配色类。presence 见 derive.js PRESENCE。 */
export const PRESENCE_TEXT = {
  active: "活跃",
  recent: "近期",
  idle: "久无动作",
  never: "从未出现",
  system: "系统",
};
