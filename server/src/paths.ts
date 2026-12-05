// paths.ts — 源码／dist 双形态的路径真源。
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const bundled = path.basename(moduleDir) === "dist";

export const SERVER_DIR = bundled ? path.dirname(moduleDir) : path.resolve(moduleDir, "..");
export const TEMPLATES_DIR = bundled ? path.join(moduleDir, "templates") : path.join(SERVER_DIR, "templates");

export function templatePath(name: string): string {
  return path.join(TEMPLATES_DIR, name);
}

/** 返回当前 CLI 的 Node 启动参数；TS 形态走 tsx，dist 形态直接跑 mjs。 */
export function cliNodeArgs(): string[] {
  const entry = process.argv[1];
  if (!entry) throw new Error("无法定位 CLI 入口");
  const resolved = path.resolve(entry);
  if (!resolved.endsWith(".ts")) return [resolved];
  const require = createRequire(import.meta.url);
  const tsxPkg = require.resolve("tsx/package.json");
  return [path.join(path.dirname(tsxPkg), "dist", "cli.mjs"), resolved];
}
