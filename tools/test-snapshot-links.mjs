// test-snapshot-links.mjs — 快照独立 Markdown 相对链接门。
// scan-deadlinks 在 snapshotMode 下跳过相对链接面；本脚本只补这一面，不解除快照豁免。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argIdx = process.argv.indexOf("--root");
const root = path.resolve(argIdx >= 0 && process.argv[argIdx + 1] ? process.argv[argIdx + 1] : ROOT);
const quiet = process.argv.includes("--quiet");
const skipDirs = new Set([".git", "node_modules", ".agent-bus", "dist"]);

function walk(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.isDirectory()) {
      if (!skipDirs.has(ent.name)) walk(path.join(dir, ent.name), out);
    } else if (ent.isFile() && ent.name.endsWith(".md")) {
      out.push(path.join(dir, ent.name));
    }
  }
  return out;
}

function stripCode(text) {
  return text
    .replace(/```[\s\S]*?```/g, "\n")
    .replace(/`[^`\n]*`/g, "″");
}

const files = walk(root);
const dead = [];
let checked = 0;
for (const file of files) {
  const rel = path.relative(root, file).replaceAll("\\", "/");
  const text = stripCode(fs.readFileSync(file, "utf8"));
  for (const m of text.matchAll(/\]\(([^)\s]+)\)/g)) {
    const href = m[1];
    if (/^(?:https?:|mailto:|#|[A-Za-z]:[\\/]|\/)/i.test(href)) continue;
    const clean = href.split("#")[0].split("?")[0];
    if (clean === "") continue;
    checked += 1;
    const target = path.resolve(path.dirname(file), clean);
    if (!fs.existsSync(target)) dead.push({ from: rel, href, target: path.relative(root, target).replaceAll("\\", "/") });
  }
}

if (!quiet) {
  for (const d of dead) console.error(`[snapshot-link] ${d.from} → ${d.href}（缺失 ${d.target}）`);
  console.log(`${dead.length === 0 ? "✓" : "✗"} 快照相对链接：${checked} 处，死链 ${dead.length} 处`);
}
process.exit(dead.length === 0 ? 0 : 1);
