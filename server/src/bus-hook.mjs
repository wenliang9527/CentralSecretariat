// bus-hook.mjs — 通用 IDE hook 脚本（P1；可独立执行。统一此名）
// 职责（§3.8.4 / §11）：把 IDE 生命周期高频信号写进 ~/.agent-bus/hooks.log（D8 铁律：不进 events.jsonl），
// 并在 PostToolUse 任意工具调用时向总线续约 lease（§3.4 盲区的终态修复）。
// P0 阶段不接线；本文件为 P1 接线模板。stdin 读 JSON，stdout 不产出模型可见内容。
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const home = process.env["AGENT_BUS_HOME"] ?? path.join(os.homedir(), ".agent-bus");
const hooksLog = path.join(home, "hooks.log");

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", () => {
  try {
    const evt = JSON.parse(input || "{}");
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      agent_id: process.env["BUS_AGENT_ID"] ?? "unknown",
      event: evt.hook_event_name ?? evt.event ?? "unknown",
      tool: evt.tool_name ?? null,
      renewed: false,
      inject_bytes: 0,
    });
    fs.appendFileSync(hooksLog, line + "\n", "utf8");
  } catch {
    // hook 失败绝不阻塞 IDE（fail-open；阻断类 hook 另行配置）
  }
  process.exit(0);
});
