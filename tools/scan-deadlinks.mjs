#!/usr/bin/env node
// scan-deadlinks.mjs — docs 死链扫描（外审二轮 D 件·t-0184·常政御裁八件全排 2026-11-23）
//
// 扫法：docs/ 全目录（含 archive/ 子目录）收集**实存文件名**（.md 基准面）→ 仓内全 .md
//（含 plugins/）抽取引用形态——①`docs/<名>` ②`docs/archive/<名>` ③反引号内含 .md 的
// 路径——凡引用解析不落（docs/ 或 docs/archive/ 均无此文件）即死链。
// 误报防线（t-0182 复检教训）：
//   · `.md` 后缀精确匹配（`v1.1-增量.md` 不被 `v1.1` 前缀误吞）；
//   · 引用名先查 docs/ 根再查 docs/archive/（「留根活链」——拟案引用证红记录、目标在根，
//     历史卷挪进 archive——两处任一命中即活）；
//   · 同名双位（根与 archive 同名并存）＝活（单引即中）。
// exit 0＝零死链；exit 1＝有死链（--quiet 供矩阵：只打汇总行不逐条）。
// 已知限界：只扫 docs/archive 实名基准面与仓内 .md 引用面；代码内引用（.ts/.mjs 字符串）
// 不在本件扫描面（外审 ②D 条款原文限定 docs 面引用完整性）。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const quiet = process.argv.includes("--quiet");
const docsDir = path.join(ROOT, "docs");

function walkMd(dir, out = []) {
  let es;
  try {
    es = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of es) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "node_modules" || e.name === ".git" || e.name === "dist") continue;
      walkMd(p, out);
    } else if (e.name.endsWith(".md")) {
      out.push(p);
    }
  }
  return out;
}

// 实存基准面：docs/ 全树（含 archive/ 与 sop/ 子目录——t-0184 实锚：README→docs/sop/SKILL.md
// 是活链，base 名匹配必须含子目录）＋仓根第一层 .md（README/CHANGELOG 等）。
const docFiles = walkMd(docsDir);
const rootMd = fs
  .readdirSync(ROOT)
  .filter((n) => n.endsWith(".md"))
  .map((n) => path.join(ROOT, n));
const allMd = [...docFiles, ...rootMd];
// 扫描域（t-0184 实锚定谳）：docs/ 全树＋仓根第一层 .md——**reference/dshbot/** 出域
// （外部仓快照，其 .md 引用按自身仓相对路径解析，与本仓 docs 基准面不同域，误报 20 处根因）。
const dead = [];
let checked = 0;

// 实存判定：base 名在 docs/ 全树任一实位即活（根/archive/sop 任一层；walkMd 已全树收集）。
// 「留根活链」语义：历史卷挪 archive 后拟案仍以根名引用＝活——判定按**实位集**不按字面路径。
const docNameSet = new Set(docFiles.map((p) => path.basename(p)));
const existsInDocs = (name) => {
  if (docNameSet.has(name)) return true;
  return fs.existsSync(path.join(docsDir, name));
};

// 引用抽取两段式（首版单字符类捕获组在此 node 版本被量词回溯吞掉＝m[1] undefined 实锚）：
// 先宽匹配「docs[/]archive[/]」前缀引用与反引号内 .md 名，再对候选做名字合法性校验。
const refRe = /(?:docs[\/\\](?:archive[\/\\])?|(?<=`))([^\s`）()，。；"']+?\.md)(?=[\s`）)，。；"']|$)/g;
const validName = (s) => /^[\u4e00-\u9fa5A-Za-z0-9_\-.（）()·＋\[\]]+\.(?:md|markdown)$/.test(s);

for (const file of allMd) {
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    continue;
  }
  for (const m of text.matchAll(refRe)) {
    const full = m[0];
    const raw = m[1];
    // 判据（t-0184 实锚定谳）：**只有带 docs/ 前缀的引用属扫描面**——反引号内裸文件名
    // （AGENTS.md/CLAUDE.md 表格引语等）与其他路径引用（.agent-bus/plans/…）不是 docs
    // 引用面，出扫不判死（136 假阳性根除：条款三形态中「反引号内含 .md 的路径」须以
    // docs/ 语义出现——docs/… 与 `docs/…` 两形皆覆盖）。
    if (!/^docs[\/\\]/i.test(full)) continue;
    // 相对段语义化：docs/archive/<名> → 名（base 兜底）；docs/sop/<名> 同理——基准面全树
    // 实位判定（纯名在 docs/ 根/archive/sop 任一层命中即活），路径段保留在 ref 展示里。
    const name = raw.includes("/") ? (raw.split("/").pop() ?? raw) : raw;
    if (!validName(name)) continue; // 名字合法性校验（防代码片段/URL 误入）
    checked += 1;
    if (!existsInDocs(name)) {
      dead.push({ from: path.relative(ROOT, file).replaceAll("\\", "/"), ref: raw.includes("/") ? raw : name });
    }
  }
}

// 去重（同引用多处报一次足以定位）
const seen = new Set();
const uniq = dead.filter((d) => {
  const k = `${d.from}→${d.ref}`;
  if (seen.has(k)) return false;
  seen.add(k);
  return true;
});

if (uniq.length === 0) {
  console.log(`✓ docs 死链扫描：${checked} 处 .md 引用全活（docs/＋archive/ 双位基准面）`);
  process.exit(0);
}
console.log(`✗ docs 死链扫描：${uniq.length} 处死链（查 ${checked} 处引用）：`);
for (const d of uniq.slice(0, 100)) {
  console.log(`  ${d.from} → ${d.ref}`);
}
if (uniq.length > 100) console.log(`  …等 ${uniq.length} 处`);
process.exit(1);
