#!/usr/bin/env node
// bus.mjs — npm bin 启动器。
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launch } from "./launch.mjs";

const binDir = path.dirname(fileURLToPath(import.meta.url));
launch(path.join(binDir, "bus.ts"), process.argv.slice(2), path.join(binDir, "..", "dist", "bus.mjs"));
