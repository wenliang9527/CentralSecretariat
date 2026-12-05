// npm-cli.ts — 跨平台定位 npm 的 JS 入口，避免 Windows 直接 spawn npm.cmd 的 ENOENT。
import fs from "node:fs";
import path from "node:path";

export function resolveNpmCli(execPath = process.execPath, env = process.env): string {
  const execDir = path.dirname(execPath);
  const candidates: string[] = [];
  if (env.npm_execpath) candidates.push(env.npm_execpath);
  candidates.push(path.join(execDir, "node_modules", "npm", "bin", "npm-cli.js"));
  candidates.push(path.resolve(execDir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"));
  const pathValue = env.PATH ?? env.Path ?? "";
  for (const dir of pathValue.split(path.delimiter).filter(Boolean)) {
    const shim = path.join(dir, process.platform === "win32" ? "npm.cmd" : "npm");
    if (!fs.existsSync(shim)) continue;
    try {
      const real = fs.realpathSync(shim);
      if (real.endsWith(`${path.sep}npm-cli.js`)) candidates.push(real);
    } catch {}
    candidates.push(path.resolve(dir, "..", "node_modules", "npm", "bin", "npm-cli.js"));
  }
  const found = [...new Set(candidates)].find((p) => fs.existsSync(p));
  if (!found) throw new Error(`找不到 npm-cli.js；已探测：${[...new Set(candidates)].join(" | ")}`);
  return found;
}
