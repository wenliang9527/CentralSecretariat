// index.js — dsh-agent-bus-panel · Host 半区
//
// 职责极窄：把只读路由挂到宿主 webServer，别的什么都不做。
//   · 不注册任何 agent 工具（names.tools = []）——面板不给模型新能力（§6.1）
//   · 不调任何 bus_* 工具、不写 .agent-bus/、不读 token（§6.2/§6.3）
//   · 不注入 prompt、不调模型 → 零 token（§6.1）
//
// 路由实现全在 routes.js / snapshot.js / reader.js / derive.js，本文件只做挂载与
// 与宿主 cordis 生命周期的对接（照 dsh-quick-send 已验模式：apply + ctx.effect）。
import { registerRoutes, PREFIX } from "./routes.js";
import { defaultHome } from "./snapshot.js";

export const name = "wenliang9527-agent-bus-panel";

// inject 保持空数组是**有意的**（同 quick-send 的理由）：本插件是 Web 插件，
// 实际运行必有 webServer；但若声明硬依赖，在无 HTTP 载体的组合里 apply 永不
// 执行。这里用 ctx.get 探测 + ctx.inject 等待，属「降级可用」。
export const inject = [];

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{home?:string, hiddenWorkspaces?:string[]}} [config]
 */
export function apply(ctx, config) {
  const cfg = config && typeof config === "object" ? config : {};
  const home =
    typeof cfg.home === "string" && cfg.home.trim() !== "" ? cfg.home.trim() : defaultHome();
  const hiddenWorkspaces = Array.isArray(cfg.hiddenWorkspaces)
    ? cfg.hiddenWorkspaces.filter((s) => typeof s === "string")
    : [];

  const mount = (webServer, targetCtx) => {
    if (webServer === undefined || webServer === null || typeof webServer.register !== "function") {
      return;
    }
    // targetCtx 是 ctx.inject 回调给的子作用域：真实 cordis 上它有 effect，
    // 但这是外部对象，**不能假定**（宿主版本差异会静默换成别的形状）。
    // 优先用子作用域的 effect（随该作用域一并卸载），否则回落到根 ctx。
    const effCtx =
      targetCtx !== undefined && targetCtx !== null && typeof targetCtx.effect === "function"
        ? targetCtx
        : ctx;
    if (typeof effCtx.effect !== "function") return; // 无生命周期钩子：宁可不挂，也不留下无主路由
    effCtx.effect(
      () => {
        try {
          return registerRoutes(webServer, {
            home,
            hiddenWorkspaces,
          });
        } catch (error) {
          // 最可能的成因（实测过、非臆测）：本插件被挂了两遍。
          //   dsh-app-boot 的 applyEntryPatches 对 `insert` 是 data.push(...insert)，
          //   **不按 id 去重**；只要包同时出现在 dsh.profile.bundles 与本 profile 的
          //   cordis.patch.yml 里，同一 id 就会进两次 → 第二次 register 撞上
          //   `webserver: duplicate prefix route` 直接抛。
          // 这不是数据问题，是配置重复；给出可执行的处置而不是让启动失败。
          const msg = error instanceof Error ? error.message : String(error);
          ctx.logger?.warn?.(
            `[agent-bus-panel] 路由注册失败：${msg}\n` +
              `  若提示 duplicate prefix route，说明本插件被插了两遍：请把它从\n` +
              `  profile 的 dsh.profile.bundles 列表里移除（只保留 cordis.patch.yml 的\n` +
              `  insert 块），或反过来二选一，然后重启 DSH。\n` +
              `  ——面板本身零写盘、零 token，重复挂载不会损坏任何数据。`,
          );
          return undefined;
        }
      },
      `dsh-agent-bus-panel: ${PREFIX}`,
    );
  };

  const wsNow = typeof ctx.get === "function" ? ctx.get("webServer") : undefined;
  if (wsNow !== undefined) {
    mount(wsNow, ctx);
  } else if (typeof ctx.inject === "function") {
    ctx.inject(["webServer"], (sub) => {
      const w =
        sub && sub.webServer !== undefined
          ? sub.webServer
          : sub && typeof sub.get === "function"
            ? sub.get("webServer")
            : undefined;
      if (w !== undefined) mount(w, sub);
    });
  }

  ctx.logger?.info?.(
    `[agent-bus-panel] host ready　prefix=${PREFIX}　home=${home}` +
      (hiddenWorkspaces.length ? `　hidden=${hiddenWorkspaces.length}` : ""),
  );
}

export default { name, inject, apply };
