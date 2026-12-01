// probe-mcode-sidecar.mjs — MCode sidecar 三态链激活验收探针（2026-11-29，plans/mcode-cdp-inject-plan-v2.md 实弹验收①②步）
//
// 用途：常政带三环境变量重启桌面端后，跑本探针即可定态，不用等 bus-watch 轮询：
//   态1 sidecar 活  ＝ manifest 在场＋GET /session/search 可达（2xx 或 4xx 都算活着——4xx=路由/参数面形变，HTTP 面已起）
//   态0 未激活      ＝ manifest 不在场＝拍窗兜底态现役（合法态，exit 0）
//   挂              ＝ manifest 在场但 HTTP 不可达（桌面端起了变量没带上／端口漂移）
// 只读零写入（不 POST 消息——真发单走 bus-watch 靶单步骤③）。探测口径与 tools/bus-watch.mjs
// readSidecarPort/sidecarFetch 同源（左相 t-0351 P3-2 勘正：原注「readSidecarFetch」系凭记忆笔误，
// 两文件均无此名——凭记忆写函数名课二犯在案，写承重句前先 grep）；HOME 解析与 bus-watch.mjs:78
// 同款读 AGENT_BUS_HOME（P2-1 勘正：原硬编码 homedir 在 AGENT_BUS_HOME 场景静默读错文件报合法态0）。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HOME = process.env.AGENT_BUS_HOME || path.join(os.homedir(), ".agent-bus");
const HOOK_STATE = path.join(HOME, "hook-state");
const MANIFEST = path.join(HOOK_STATE, "mcode-sidecar-manifest.json");

function readSidecarPort() {
  try {
    const m = JSON.parse(fs.readFileSync(MANIFEST, "utf8"));
    return m?.host === "127.0.0.1" && Number.isFinite(m?.port) && m.port > 0 ? m.port : null;
  } catch { return null; }
}

async function sidecarFetch(port, pathName, timeoutMs = 8000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    return await fetch(`http://127.0.0.1:${port}${pathName}`, { signal: ac.signal });
  } finally { clearTimeout(t); }
}

// 与 bus-watch sidecarPickSession 同款过滤（dry 探路由替身：只列表不投递）
function pickSession(rows, wsKey) {
  const idOf = (r) => r?.session_id ?? r?.sessionId ?? r?.id;
  const norm = (s) => String(s ?? "").replace(/\\/g, "/").toLowerCase();
  const hit = rows.filter((r) => [r?.workspace_dir, r?.workspaceDir, r?.cwd, r?.workspace].some((v) => norm(v) === wsKey));
  if (hit.length === 1) return { id: idOf(hit[0]), note: "workspace_dir 命中唯一" };
  if (hit.length > 1) {
    hit.sort((a, b) => (b?.updated_at ?? 0) - (a?.updated_at ?? 0));
    return { id: idOf(hit[0]), note: `workspace_dir 命中 ${hit.length} 个，取最近活跃` };
  }
  if (rows.length === 1) return { id: idOf(rows[0]), note: "字段未锚，全局唯一会话保守采纳" };
  return { id: null, note: `workspace 零命中且全局 ${rows.length} 个会话——宁可不投` };
}

const port = readSidecarPort();
if (port === null) {
  // 左相 t-0351 P2-3 勘正：null 有两来源——文件真不在场（合法态0）与文件在场但解析/校验失败
  // （坏 JSON / host 非 127.0.0.1 / port 非法＝有人带变量写坏了，是要人查的信号，不得静默降级）。
  // bus-watch deliverMcode 同情形有 existsSync 分支（bus-watch.mjs:380），此处对齐。
  if (fs.existsSync(MANIFEST)) {
    console.log(`挂：manifest 在场但内容不可用（坏 JSON / host 非 127.0.0.1 / port 非法）——${MANIFEST}`);
    console.log("不是「未激活」，是写坏了或桌面端换了字段名：核三环境变量与 manifest 实际内容，修不好删文件即回态0。");
    process.exit(1);
  }
  console.log("态0：manifest 不在场＝sidecar 未激活，拍窗兜底态现役（合法态）。");
  console.log("激活＝带三环境变量重启桌面端（见 plans/mcode-cdp-inject-plan-v2.md 常政操作指引）：");
  console.log('  MAVIS_ELECTRON_ENABLE_DIAGNOSTIC_SIDECAR="1"');
  console.log('  MAVIS_ELECTRON_DIAGNOSTIC_MANIFEST="' + MANIFEST + '"');
  console.log('  MAVIS_ELECTRON_DIAGNOSTIC_PORT="0"');
  process.exit(0);
}
console.log(`manifest 在场：127.0.0.1:${port}（验收①过——落盘面通）`);
const wsKey = process.argv[2] ?? "<repo 根>";
try {
  const res = await sidecarFetch(port, "/minimax-desktop/api/v1/session/search");
  if (!res.ok) {
    console.log(`态1（部分）：HTTP ${res.status}——sidecar 活着（HTTP 面已起），但路由/参数面形变（4xx），核端点口径与 bus-watch.mjs:333 是否漂移。`);
    process.exit(1);
  }
  const body = await res.json().catch(() => null);
  const rows = Array.isArray(body?.data) ? body.data : Array.isArray(body?.sessions) ? body.sessions : Array.isArray(body) ? body : [];
  console.log(`态1 全通：GET /session/search 2xx，会话 ${rows.length} 个（验收②过——路由通）。`);
  const pick = pickSession(rows, wsKey);
  console.log(`项目过滤（${wsKey}）：${pick.note}${pick.id ? `，session_id=${pick.id}` : "，无投递目标"}`);
  console.log("下一步＝验收③真发靶单（bus-watch 面板派单指名 mcod-demo）＋④无参重启回落拍窗（manifest 消失即态0）。");
} catch (e) {
  const code = e?.cause?.code ?? e?.name ?? String(e);
  console.log(`挂：manifest 在场但 HTTP 不可达（${code}）。`);
  if (code === "ECONNREFUSED") {
    console.log("常见形态＝残留 manifest：桌面端后来无变量重启但 manifest 未自动清理（11-27 御史实弹即留过残留）——");
    console.log("先核桌面端是否带三变量启动：没带则删残留文件即回态0（bus-watch 每轮不再白撞死端口）；带了则查防火墙/端口。");
  } else {
    console.log("桌面端带变量启动了吗？端口是否被防火墙拦？");
  }
  process.exit(1);
}
