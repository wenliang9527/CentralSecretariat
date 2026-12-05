// launch.mjs — bin 共用启动器：优先 dist，开发态回退 tsx。
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";

export function launch(entry, argv = process.argv.slice(2), distEntry) {
  const require = createRequire(import.meta.url);
  const useDist = distEntry && fs.existsSync(distEntry);
  const nodeArgs = useDist
    ? [distEntry, ...argv]
    : [path.join(path.dirname(require.resolve("tsx/package.json")), "dist", "cli.mjs"), entry, ...argv];
  const child = spawn(process.execPath, nodeArgs, {
    stdio: "inherit",
    env: process.env,
    windowsHide: true,
  });
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
  child.on("error", (e) => {
    console.error(`[agent-bus] 启动失败：${e.message}`);
    process.exit(1);
  });
  child.on("exit", (code, signal) => {
    if (signal) process.kill(process.pid, signal);
    else process.exit(code ?? 1);
  });
  return child;
}
