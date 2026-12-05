#!/usr/bin/env node
// 稳定 shim launcher：IDE 只认这个固定路径，真实包位置由 runtime.json 指向。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const home = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const runtimeFile = path.join(home, "runtime.json");
let info;
try {
  info = JSON.parse(fs.readFileSync(runtimeFile, "utf8"));
} catch (e) {
  console.error(`[agent-bus] 无法读取 ${runtimeFile}：${e instanceof Error ? e.message : String(e)}`);
  console.error("[agent-bus] 请运行 bus refresh-runtime 修复稳定 launcher 指针。");
  process.exit(1);
}
const shim = path.resolve(info.package_root, info.shim);
if (!fs.existsSync(shim)) {
  console.error(`[agent-bus] runtime 指向的 shim 不存在：${shim}`);
  console.error("[agent-bus] 请运行 bus refresh-runtime 修复稳定 launcher 指针。");
  process.exit(1);
}
const child = spawn(process.execPath, [shim, ...process.argv.slice(2)], {
  stdio: "inherit",
  env: process.env,
  windowsHide: true,
});
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
child.on("error", (e) => {
  console.error(`[agent-bus] shim 启动失败：${e.message}`);
  process.exit(1);
});
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
