#!/usr/bin/env node
// setup.mjs — bus setup 安装向导入口。
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launch } from "./launch.mjs";

const binDir = path.dirname(fileURLToPath(import.meta.url));
launch(
  path.join(binDir, "bus.ts"),
  ["setup", ...process.argv.slice(2)],
  path.join(binDir, "..", "dist", "bus.mjs"),
);
