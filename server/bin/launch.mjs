// launch.mjs — bin 共用启动器：优先 dist，开发态回退 tsx。
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";

export function launch(entry, argv = process.argv.slice(2), distEntry) {
  const require = createRequire(import.meta.url);
  const useDist = distEntry && fs.existsSync(distEntry);
  let nodeArgs;
  if (useDist) {
    nodeArgs = [distEntry, ...argv];
  } else {
    let tsx;
    try {
      tsx = require.resolve("tsx/package.json");
    } catch {
      console.error(
        "[agent-bus] dist 产物缺失，且当前安装未包含开发依赖 tsx。请重新安装或运行 npm run build。",
      );
      process.exit(1);
    }
    nodeArgs = [path.join(path.dirname(tsx), "dist", "cli.mjs"), entry, ...argv];
  }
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
