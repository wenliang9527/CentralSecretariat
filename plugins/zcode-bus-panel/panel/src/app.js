/**
 * 总线面板（M4 面板心跳通道）面板逻辑。
 *
 * 规格：《docs/总线唤醒-面板心跳通道-需求单-v1.md》（御批 90ef989）§2：
 *   30s setInterval → callServerTool("bus_check")（server 读 duty＋账本，零 token）→
 *   命中且 canAutoSend → app.sendMessage（可见 user 消息，宿主自动开轮）→ bus_ack_send 记账。
 * 只依赖官方 ext-apps SDK（照 quick-send 纪律：不碰 window.zcode）。
 */
import { App, applyDocumentTheme } from "@modelcontextprotocol/ext-apps";

const app = new App({ name: "bus-panel", version: "0.1.0" }, {});
const POLL_MS = 30_000;
let autoSend = true;
let polling = false;

const logEl = document.getElementById("log");
const gateEl = document.getElementById("gate");
const dutyEl = document.getElementById("duty");
const statsEl = document.getElementById("stats");
const autoEl = document.getElementById("auto");
const checkBtn = document.getElementById("check");
document.getElementById("hint").textContent = `${POLL_MS / 1000}s`;

function log(tag, msg, cls) {
  const line = document.createElement("div");
  const t = new Date().toLocaleTimeString("zh-CN", { hour12: false });
  line.innerHTML = `<span class="t">[${t}]</span><span class="tag ${cls || ""}">${tag}</span>`;
  line.appendChild(document.createTextNode(msg));
  logEl.appendChild(line);
  while (logEl.childElementCount > 120) logEl.removeChild(logEl.firstChild);
  logEl.scrollTop = logEl.scrollHeight;
}

function applyTheme() {
  const ctx = app.getHostContext?.();
  const theme = ctx?.theme === "dark" ? "dark" : "light";
  document.documentElement.dataset.theme = theme;
  applyDocumentTheme(theme);
}
app.addEventListener("hostcontextchanged", applyTheme);

async function checkOnce() {
  if (polling) return;
  polling = true;
  try {
    const res = await app.callServerTool({ name: "bus_check", arguments: {} });
    const data = JSON.parse((res.content ?? []).map((c) => (c.type === "text" ? c.text : "")).join("") || "{}");
    renderGate(data);
    if (data.gate?.error) {
      log("ERR", String(data.gate.error).split("\n").slice(-1)[0], "err");
      return;
    }
    if (!data.gate?.match) {
      log("门控", `本工作区非 zcode 当值工作区（projectDir=${data.gate?.projectDir || "?"}，当值 zcode 条目=${data.gate?.dutyZcodeEntries ?? 0}）——只展示不投`, "warn");
      return;
    }
    const s = data.stats ?? {};
    log("轮询", `seq≤${data.gate.ledgerMax ?? "?"} 新行=${s.newRows ?? 0} 命中=${s.hit ?? 0}（自产=${s.self ?? 0} 他席=${s.other ?? 0} 非单=${s.ghost ?? 0} 已办=${s.done ?? 0}${s.backlog ? ` 首扫积压=${s.backlog}` : ""}）`);
    // #5 扩全工作区（2026-11-23 圈选）：他账待办摘要——值守撤岗后知情面（只展示不投）
    if (Array.isArray(data.otherWs) && data.otherWs.length > 0) {
      for (const w of data.otherWs) {
        const name = String(w.ws ?? "").split("/").filter(Boolean).pop() ?? w.ws;
        const sidShort = w.sid ? `·${String(w.sid).slice(-6)}` : "";
        log("他账", `${name}${sidShort}：定向 ${w.hit ?? 0}／回报 ${w.reports ?? 0}（seq≤${w.seqTo ?? "?"}）——本面板只展示，投递仍归该账当值会话`, "warn");
      }
    }
    if (data.canAutoSend && data.cue) {
      if (!autoSend) { log("停投", `命中 ${data.hits.length} 条但自动投递已关`, "warn"); return; }
      try {
        const r = await app.sendMessage({ role: "user", content: [{ type: "text", text: data.cue }] });
        if (r?.isError) {
          log("投递", "sendMessage isError——宿主拒绝", "err");
          await app.callServerTool({ name: "bus_send_fail", arguments: { tasks: data.hits, why: "isError" } });
        } else {
          log("投递", `已注入可见 cue（${data.hits.length} 条：${data.hits.map((h) => h.taskId).join("、")}）`, "ok");
          await app.callServerTool({ name: "bus_ack_send", arguments: { tasks: data.hits } });
        }
      } catch (se) {
        const why = String(se?.message ?? se).slice(0, 200);
        log("投递", `THREW: ${why}（下轮自动重报）`, "err");
        try { await app.callServerTool({ name: "bus_send_fail", arguments: { tasks: data.hits, why } }); } catch { /* 尽力而为 */ }
      }
    }
  } catch (e) {
    log("ERR", e?.message ?? String(e), "err");
  } finally {
    polling = false;
  }
}

function renderGate(data) {
  const g = data.gate ?? {};
  gateEl.textContent = g.match ? "已接当值" : "非当值工作区";
  gateEl.className = "pill " + (g.match ? "ok" : "warn");
  dutyEl.textContent = g.match ? `正印 sid=${g.dutySid ?? "?"} · ws=${g.dutyWorkspace ?? "?"}` : "";
  const s = data.stats;
  statsEl.textContent = s ? `本轮增量：新行 ${s.newRows}，命中 ${s.hit}，自产 ${s.self}，他席 ${s.other}，已办 ${s.done}` : "";
}

autoEl.onchange = () => {
  autoSend = autoEl.checked;
  log("开关", `自动投递＝${autoSend ? "开" : "关"}`);
};
checkBtn.onclick = () => void checkOnce();

void main();
async function main() {
  try {
    await app.connect();
    applyTheme();
    log("boot", "面板已连接宿主——轮询启动", "ok");
    await checkOnce();
    setInterval(() => void checkOnce(), POLL_MS);
  } catch (e) {
    log("boot", "connect 失败：" + (e?.message ?? e), "err");
  }
}
