#!/usr/bin/env node
// setup.mjs — bus setup 安装向导入口。
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launch } from "./launch.mjs";

launch(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "setup.ts"));
