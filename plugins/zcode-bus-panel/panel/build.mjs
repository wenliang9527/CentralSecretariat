/**
 * 离线打包（照 quick-send build.mjs 同款纪律）：
 *   ① dist/panel.html —— esbuild 内联 app.js＋SDK（≤4MiB，零外部引用）
 *   ② dist/server.bundle.mjs —— esbuild 打包 server.mjs，把桥 filter/scan（单一真相源）
 *      与 cue 模板（templates/cue-总线唤醒.md 剥注释）内联进产物；MCP SDK/zod 保持 external
 *      （安装态从 panel/node_modules 运行时解析）。
 *   --check：构建到临时目录与 dist 逐字节比对，不一致 exit 1（漂移哨兵测试的判据）。
 * 模板/桥源码改动后必须重新 build——test/bundle-fresh.test.mjs 会红。
 */
import { readFile, writeFile, mkdir, mkdtemp, readdir } from "node:fs/promises";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// L1 t-0099 §4.1：esbuild 把 entry 相对 process.cwd() 记进产物首行注释——cwd 不同逐字节比对恒假红。
// 必须在 import esbuild 之前 chdir：ESM 静态导入提升会让 esbuild 服务在 chdir 前固化 cwd（实测 byte 4 假红），
// 故 esbuild 用动态导入。统一 cwd=panel/，产物与调用方 cwd 无关（后续所有路径均绝对，不受影响）。
process.chdir(here);
const { build } = await import("esbuild");
const pluginRoot = resolve(here, "..");
const repoRoot = resolve(pluginRoot, "..", "..");
const OUT_DIR = join(here, "dist");
const MAX_BYTES = 4 * 1024 * 1024;
const CHECK = process.argv.includes("--check");

// cue 模板单一真相源：读仓库模板，剥 HTML 注释（与 hook buildCue 同纪律）
const cueRaw = await readFile(join(repoRoot, "templates", "cue-总线唤醒.md"), "utf8");
const cueText = cueRaw.replace(/<!--[\s\S]*?-->/g, "").trim();

const serverBundle = await build({
  entryPoints: [join(here, "server", "server.mjs")],
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node20",
  minify: false, // server 产物可读性优先（排障要看）
  write: false,
  legalComments: "none",
  outfile: "server.bundle.mjs",
  define: { "process.env.BUS_PANEL_CUE": JSON.stringify(cueText), "process.env.NODE_ENV": '"production"' },
  external: ["@modelcontextprotocol/*", "zod"],
});

const panelBundle = await build({
  entryPoints: [join(here, "src", "app.js")],
  bundle: true,
  format: "esm",
  target: ["es2022", "chrome120", "safari17"],
  minify: true,
  write: false,
  legalComments: "none",
  outfile: "panel.bundle.js",
  define: { "process.env.NODE_ENV": '"production"' },
});
const js = panelBundle.outputFiles[0].text;
let html = await readFile(join(here, "src", "panel.html"), "utf8");
html = html.replace(
  /\s*<script type="module" src="\.\/app\.js"><\/script>\s*/,
  () => `\n    <script type="module">\n${js}\n    </script>\n  `,
);
if (/<script[^>]+src="\.\/app\.js"/.test(html)) {
  console.error("[build] 未能内联脚本入口：panel.html 的 script 标签形态与预期不符");
  process.exit(1);
}
if (/src=["']https?:|href=["']https?:|@import|url\(["']?https?:/.test(html)) {
  console.error("[build] 面板资源出现外部引用（CDN/远程字体）——必须完全离线");
  process.exit(1);
}
const htmlBytes = Buffer.byteLength(html, "utf8");
if (htmlBytes > MAX_BYTES) {
  console.error(`[build] dist/panel.html ${htmlBytes} bytes 超过 4 MiB 上限`);
  process.exit(1);
}

if (CHECK) {
  // 漂移哨兵：临时目录重建，与 dist 逐字节比对（顶部已统一 chdir，产物与调用方 cwd 无关）
  const tmp = await mkdtemp(join(tmpdir(), "bus-panel-check-"));
  try {
    const serverOut = serverBundle.outputFiles[0].text;
    const existing = await readFile(join(OUT_DIR, "server.bundle.mjs"), "utf8").catch(() => null);
    const existingHtml = await readFile(join(OUT_DIR, "panel.html"), "utf8").catch(() => null);
    const stale = [];
    if (existing !== serverOut) stale.push("panel/dist/server.bundle.mjs（桥源码/cue 模板/server 有改动）");
    if (existingHtml !== html) stale.push("panel/dist/panel.html（面板源码有改动）");
    if (stale.length) {
      console.error("[check] 产物过期，请重新 npm run build：\n  - " + stale.join("\n  - "));
      process.exit(1);
    }
    console.log("[check] dist 产物与源码一致（漂移哨兵绿）");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  process.exit(0);
}

await mkdir(OUT_DIR, { recursive: true });
await writeFile(join(OUT_DIR, "panel.html"), html, "utf8");
await writeFile(join(OUT_DIR, "server.bundle.mjs"), serverBundle.outputFiles[0].text, "utf8");
console.log(`[build] dist/panel.html ${htmlBytes.toLocaleString()} bytes；dist/server.bundle.mjs ${(serverBundle.outputFiles[0].text.length).toLocaleString()} chars（cue ${cueText.length} chars 内联、桥 filter/scan 已打包）`);
