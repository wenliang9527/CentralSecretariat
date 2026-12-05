// npm-cli.mjs — 跨平台定位 npm 的 JS 入口，供 test-all / smoke 以 process.execPath 直调。
// 优先沿用 npm 运行时注入的 npm_execpath；直接 `node tools/...` 时回退两种常见发行版布局。
import fs from "node:fs";
import path from "node:path";

export function npmCliCandidates(execPath = process.execPath, env = process.env, pathImpl = path) {
  const execDir = pathImpl.dirname(execPath);
  const candidates = [];
  if (env.npm_execpath) candidates.push(env.npm_execpath);
  candidates.push(pathImpl.join(execDir, "node_modules", "npm", "bin", "npm-cli.js"));
  candidates.push(pathImpl.resolve(execDir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"));
  return [...new Set(candidates)];
}

export function resolveNpmCli(execPath = process.execPath, env = process.env) {
  const candidates = npmCliCandidates(execPath, env);
  const pathValue = env.PATH ?? env.Path ?? "";
  for (const dir of pathValue.split(path.delimiter).filter(Boolean)) {
    const shim = path.join(dir, process.platform === "win32" ? "npm.cmd" : "npm");
    if (!fs.existsSync(shim)) continue;
    try {
      const real = fs.realpathSync(shim);
      if (real.endsWith(`${path.sep}npm-cli.js`)) candidates.push(real);
    } catch { /* 符号链接不可读时继续试布局候选 */ }
    candidates.push(path.resolve(dir, "..", "node_modules", "npm", "bin", "npm-cli.js"));
  }
  const found = [...new Set(candidates)].find((p) => fs.existsSync(p));
  if (!found) throw new Error(`找不到 npm-cli.js；已探测：${[...new Set(candidates)].join(" | ")}`);
  return found;
}
