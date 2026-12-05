// build.mjs — 将 CLI 与 HTTP 服务打包为可直接运行的 ESM 产物。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const outIdx = args.indexOf("--out");
const outDir = path.resolve(outIdx >= 0 && args[outIdx + 1] ? args[outIdx + 1] : path.join(serverDir, "dist"));
const lockDir = `${outDir}.build-lock`;
const tmpDir = `${outDir}.tmp-${process.pid}`;
const backupDir = `${outDir}.bak-${process.pid}`;

for (let i = 0; ; i++) {
  try { fs.mkdirSync(lockDir); break; }
  catch (e) {
    if (e.code !== "EEXIST" || i >= 100) throw e;
    await new Promise((r) => setTimeout(r, 20));
  }
}

try {
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.rmSync(backupDir, { recursive: true, force: true });
  fs.mkdirSync(tmpDir, { recursive: true });

  await build({
    entryPoints: {
      bus: path.join(serverDir, "bin", "bus.ts"),
      http: path.join(serverDir, "src", "http.ts"),
    },
    outdir: tmpDir,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    packages: "external",
    sourcemap: true,
    sourcesContent: false,
    outExtension: { ".js": ".mjs" },
    logLevel: "info",
  });

  fs.cpSync(path.join(serverDir, "templates"), path.join(tmpDir, "templates"), { recursive: true });
  fs.copyFileSync(path.join(serverDir, "src", "shim.mjs"), path.join(tmpDir, "shim.mjs"));
  for (const name of ["dsh-agent-bus-bridge", "dsh-agent-bus-panel"]) {
    fs.cpSync(path.join(serverDir, "..", "plugins", name), path.join(tmpDir, "plugins", name), { recursive: true });
  }
  if (fs.existsSync(outDir)) fs.renameSync(outDir, backupDir);
  try { fs.renameSync(tmpDir, outDir); }
  catch (e) {
    if (fs.existsSync(backupDir)) fs.renameSync(backupDir, outDir);
    throw e;
  }
  fs.rmSync(backupDir, { recursive: true, force: true });
  console.log(`build ok → ${outDir}`);
} finally {
  fs.rmSync(lockDir, { recursive: true, force: true });
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
