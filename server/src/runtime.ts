// runtime.ts — 稳定 shim launcher 与当前包运行时的指针管理。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeJsonAtomic } from "./store/base.js"; // RLY-02：runtime.json 原子写（指针半写根治面）

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const bundled = path.basename(moduleDir) === "dist";
export const RUNTIME_SERVER_DIR = bundled ? path.dirname(moduleDir) : path.resolve(moduleDir, "..");

export interface RuntimeInfo {
  schema_version: 1;
  package_root: string;
  shim: string;
  version: string;
  updated_at: string;
}

export interface RuntimePaths {
  home: string;
  launcher: string;
  runtime: string;
}

export function runtimePaths(home = process.env.AGENT_BUS_HOME ? path.resolve(process.env.AGENT_BUS_HOME) : path.join(os.homedir(), ".agent-bus")): RuntimePaths {
  return {
    home,
    launcher: path.join(home, "bin", "agent-bus-shim.mjs"),
    runtime: path.join(home, "runtime.json"),
  };
}

export function currentRuntimeInfo(): RuntimeInfo {
  const pkg = JSON.parse(fs.readFileSync(path.join(RUNTIME_SERVER_DIR, "package.json"), "utf8")) as { version?: string };
  return {
    schema_version: 1,
    package_root: RUNTIME_SERVER_DIR,
    shim: bundled ? "dist/shim.mjs" : "src/shim.mjs",
    version: pkg.version ?? "0.0.0",
    updated_at: new Date().toISOString(),
  };
}

export function writeRuntime(home?: string): { launcher: string; runtime: string; info: RuntimeInfo } {
  const paths = runtimePaths(home);
  const info = currentRuntimeInfo();
  fs.mkdirSync(path.dirname(paths.launcher), { recursive: true });
  fs.copyFileSync(path.join(RUNTIME_SERVER_DIR, "bin", "shim-launcher.mjs"), paths.launcher);
  // RLY-02（t-0468）：runtime.json 改**原子写**（writeJsonAtomic＝temp+rename+fsync）——升级时
  // shim 指针半写已五犯（第五犯 bus-acc70-pack-ssXq8f）：writeFileSync 直写崩溃＝半截 JSON，
  // inspectRuntime 读坏指针全座 bus 起不来。原子写保证读者只见旧全量或新全量，无中间态。
  writeJsonAtomic(paths.runtime, info);
  return { launcher: paths.launcher, runtime: paths.runtime, info };
}

export function stableShimEntry(agent: string, home?: string) {
  return { command: "node", args: [runtimePaths(home).launcher.replaceAll("\\", "/"), "--agent", agent] };
}

export function inspectRuntime(home?: string): { ok: boolean; message?: string; package_root?: string; shim?: string } {
  const paths = runtimePaths(home);
  if (!fs.existsSync(paths.launcher)) return { ok: false, message: `稳定 launcher 缺失：${paths.launcher}；运行 bus setup 或 bus refresh-runtime` };
  if (!fs.existsSync(paths.runtime)) return { ok: false, message: `runtime 指针缺失：${paths.runtime}；运行 bus refresh-runtime` };
  try {
    const info = JSON.parse(fs.readFileSync(paths.runtime, "utf8")) as RuntimeInfo;
    const shim = path.resolve(info.package_root, info.shim);
    if (!fs.existsSync(shim)) return { ok: false, message: `runtime 指向的 shim 不存在：${shim}；运行 bus refresh-runtime` };
    return { ok: true, package_root: info.package_root, shim };
  } catch (e) {
    return { ok: false, message: `runtime 指针不可读：${e instanceof Error ? e.message : String(e)}；运行 bus refresh-runtime` };
  }
}
