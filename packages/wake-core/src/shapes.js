// shapes.js — session id 形状注册表（P2 结构批拟案 v2 §2.2；堂议意见 5.3「六份逐字守门」收口）。
//
// 三宿主会话 id 形状（互斥）：dsh `session-<uuid>`／zcode `sess_<uuid>`／kimi `session_<uuid>`。
// 历史教训：此正则曾在桥 route/kimi/zcode＋面板 client/reader/snapshot 共 **六份**副本——
// 改一处忘五处＝三连病温床。本表为**唯一真相源**：消费者 import 本表（或 seats.json channels
// 扩展字段覆盖，拟案 §2.2 三步迁移「能力先就位、数据后写入」），不再自持副本。

/** 内置默认形状表（逐字对齐桥 route.js:85 / kimi.js:24 / zcode.js:59 原正则——守门用例钉死 source 串）。 */
export const SESSION_SHAPE_RES = {
  dsh: /^session-[A-Za-z0-9._-]+$/,
  zcode: /^sess_[A-Za-z0-9._-]+$/,
  kimi: /^session_[A-Za-z0-9._-]+$/,
};

/**
 * 解析 seats.json 席位的 channels 字段（拟案 §2.2 两形态）：
 * · 字符串数组（存量形态）→ 每通道名映射到内置默认形状表；未知名 → 不到形状（返回条目不含该通道）；
 * · 对象形态（扩展）→ { 通道名: { sessionIdRe: "…" } }，new RegExp 编译（非法即抛，调用方须先过 V10）。
 *
 * @param {unknown} channels seats 条目的 channels 字段原值
 * @returns {Record<string, RegExp>} 通道名 → 形状正则
 */
export function parseSessionChannels(channels) {
  if (Array.isArray(channels)) {
    const out = {};
    for (const name of channels) {
      if (typeof name === "string" && SESSION_SHAPE_RES[name] !== undefined) out[name] = SESSION_SHAPE_RES[name];
    }
    return out;
  }
  if (channels !== null && typeof channels === "object") {
    const out = {};
    for (const [name, def] of Object.entries(channels)) {
      if (def !== null && typeof def === "object" && typeof def.sessionIdRe === "string" && def.sessionIdRe !== "") {
        out[name] = new RegExp(def.sessionIdRe);
      }
    }
    return out;
  }
  return {};
}

/**
 * session_id 是否命中通道形状集合（任一命中即 true）。
 * @param {unknown} value
 * @param {Record<string, RegExp>} patterns
 */
export function matchesAnyShape(value, patterns) {
  if (typeof value !== "string") return false;
  const v = value.trim();
  if (v === "") return false;
  return Object.values(patterns).some((re) => re.test(v));
}
