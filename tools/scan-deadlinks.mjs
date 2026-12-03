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
// exit 0＝零死链；exit 1＝有死链（--quiet 供矩阵：只打汇总行不逐条；--report＝首跑清点模式）。
// 快照树自动适配（左相 t-0413 P1 修法）：树根有 .agent-bus-snapshot 标记（export-oss 生成）
// 即自动跳过仓路径面——快照是主仓子集，反引号仓路径面在子集里天然不可比（lessons/CHANGELOG
// 引用的 tools/ 脚本不随快照）；--snapshot 旗标保留为手动强制。docs 面两模式照跑。
// 已知限界（t-0413 P2-6）：首段实存判据使插件内相对路径等 ~213 处不入强面（--report 可清点；
// 随快照面 0 条，非本轮缺陷）。
// 已知限界：.ts/.mjs 源码内字符串引用不在扫描面（外审 ②D 条款原文限定 md 面引用完整性）。
//
// 乙批扩面（2026-12-02 t-0412 单B·乙1，外部审查 P1-2 根因根治）：反引号内**仓相对路径**
// 判存——`skills/agent-bus/` 类无 .md 路径此前漏网（现行面只抓 docs 前缀与反引号 .md 名）。
// 候选豁免＝通配(*)／行号后缀(剥后再判存)／docs 前缀(归既有面双位基名判)／绝对路径(盘符·
// ~·http)／占位符(<>)／通配与命令模板(*{}$())／命令选项(- 开头)／相对导航(./ ../)。
// **docs/archive/ 历史卷整域豁免**——历史卷按当时实况记录，不按现役文件面追杀（「留根活链」
// 同理的「历史卷不追杀」；左相 t-0409 实测 archive 38 条属此类，强面存量集中在 docs 根与仓根层）。
//
// 四批扩面（2026-12-03 左相 t-0420 回检①建议·承 P1-1 课）：markdown 相对链接按**源卷自身目录**
// 解析判存——源域＝docs 根层（docs/ 直接子文件）＋tests 全层 .md（此前面只认 docs/ 前缀引用与
// 反引号仓路径，卷内相对写法 ](archive/…) ](acceptance/…) 全仓 135 条出扫描面＝盲区；盲区不撒谎
// 但也不看守，本面补上）。判据照渲染语义：path.resolve(源卷目录, 目标) 实存即活——docs/-前缀
// 写法从 docs 根层卷内出发解析为 docs/docs/…（P1-1 同型病根），本面如实判死，不吃「留根活链」
// 宽口径（那是对根层 README 的）。archive 域豁免（源卷在 docs/archive/ 不扫，同「历史卷不追杀」）；
// 快照树整面跳过（子集裁件索引＝过程件投影，左相 t-0420 回检④，同仓路径面待遇）。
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
// 乙批扩面状态
const deadRepo = [];
let checkedRepo = 0;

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

// ——乙批扩面：反引号内仓相对路径（含 / 的 token）判存——
const repoPathRe = /`([^`\s]+\/[^`\s]+)`/g;
const stripLineNo = (s) => s.replace(/:\d+(-\d+)?(,\d+(-\d+)?)*/g, "").replace(/[\/\\]+$/, ""); // 全局剥行号（单行/区间/双标/逗号连号 :3,10 与 :3-4,82-92）＋尾斜杠
const isRepoPathCandidate = (s) => {
  if (s.startsWith("~") || /^https?:/i.test(s) || /^[A-Za-z]:[\\/]/.test(s)) return false; // 宿主 home／URL／绝对盘符
  if (/^docs[\/\\]/i.test(s)) return false; // docs 前缀归既有面（双位基名判）
  if (/[<>]/.test(s) || s.includes("*") || s.startsWith("-")) return false; // 占位符／通配／命令选项
  if (/^\.\.?[\/\\]/.test(s)) return false; // 相对导航（./ ../）
  if (s.includes("…") || s.includes("...")) return false; // 省略写法（server/templates/…）
  if (/[{}$()]/.test(s)) return false; // 命令模板与行文括号
  if (s.startsWith("@") || s.startsWith("/")) return false; // npm scope 包名／URL path 或 Unix 绝对
  // 首段必须在仓根实存——把行文里的斜杠词组（progress/complete/fail、seq/new/pending、
  // enabled/disabled 等）与 npm 包名挡在门外；代价是「首段就拼错」的引用漏报（可接受，
  // 那类引用整体不可解析，与行文词组同域）。左相 t-0409 干跑 143→20 量级的关键一刀。
  const head = s.split(/[\/\\]/)[0];
  return head.length > 0 && fs.existsSync(path.join(ROOT, head));
};
// 强面豁免白名单（「文件→token」粒度，登记须带缘由注；首跑清点 2026-12-02，20→15 条豁免＋1 修文＋判定增强活化 3＋单A 修 1＋省略号排除 1）
const EXEMPT_REPO = new Set([
  "docs/ZCode-dsh宿主推送面考据-御史-20261129.md→tools/list", // MCP 方法名（tools/list），非路径
  "docs/堂议意见-下一阶段优化方向-左相-20261130.md→tools/list", // 同上
  "docs/检单-t-0406-收单先估v1.12复审-左相-20261202.md→tests/acceptance/zz-probe-t0406.test.ts", // 探针用毕即删（纪律），检单如实留痕
  "docs/检单-t-0408-收单先估v1.12复检-左相-20261202.md→tests/acceptance/zz-probe-t0408.test.ts", // 同上
  "docs/堂议意见-门面外部审查处置-左相-20261202.md→templates/AGENTS-fragment.md", // 引语：错误形态原文（判读证据，非引用）
  "docs/堂议方案-门面外部审查十四项处置-右相-20261202.md→templates/AGENTS-fragment.md", // 同上（甲1 判读引语）
  "docs/MiMo-Code-CLI考据-exec形态与第二通道拟案-御史-20261128.md→packages/cli/src/cli/cmd/", // MiMo 上游仓路径（考据如实记录，非本仓）
  "docs/MiMo-Code-CLI考据-exec形态与第二通道拟案-御史-20261128.md→packages/shared/src/global.ts", // 同上
  "docs/WSL本地预验报告-server套件Linux可移植性-御史-20261128.md→node_modules/.bin/tsx.cmd", // server/node_modules 省略前缀写法（报告如实记录）
  "docs/WSL本地预验报告-server套件Linux可移植性-御史-20261128.md→export/wsl-run.log", // 已删件（2026-12-02 常政裁删），报告留痕
  "docs/堂议意见-下一阶段优化方向-左相-20261130.md→.tmp-diag/oss-probe", // 临时探针路径留痕
  "docs/复核-t-0352-左相核吸收批落台账-20261129.md→.tmp-diag/t0352mut/", // 同上
  "docs/执行卷-t-0363-池席与名册ws判据-左相-20261130.md→.tmp-diag/t0363/", // 同上
  "docs/CentralSecretariat-agent-bus-plan.md→node_modules/.bin/tsx", // server/node_modules 省略前缀写法
  "docs/堂议意见-下一阶段优化方向-左相-20261130.md→export/oss-snapshot", // 已删重建件（12-01 收尾删旧树），意见卷如实留痕
]);

// ——四批扩面状态：markdown 相对链接按源卷目录解析（docs 根层＋tests 层）——
const deadRel = [];
let checkedRel = 0;
// 第四面豁免白名单（「文件→目标」粒度，登记须带缘由注；首跑清点 2026-12-03）——
// 引语/示例代码等非活链形态若被误捕在此登记。
const EXEMPT_REL = new Set([]);

const reportMode = process.argv.includes("--report");
const snapshotMode =
  process.argv.includes("--snapshot") || fs.existsSync(path.join(ROOT, ".agent-bus-snapshot"));
for (const file of allMd) {
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    continue;
  }
  // ——乙批扩面：反引号仓相对路径判存（docs/archive/ 历史卷域豁免；--snapshot 快照树跳过）——
  const relPath = path.relative(ROOT, file).replaceAll("\\", "/");
  if (!relPath.startsWith("docs/archive/") && !snapshotMode) {
    for (const m of text.matchAll(repoPathRe)) {
      const token = m[1];
      if (!isRepoPathCandidate(token)) continue;
      checkedRepo += 1;
      const target = stripLineNo(token);
      if (!fs.existsSync(path.join(ROOT, target))) {
        // 前缀命中：无扩展名单号引用（tests/acceptance/acc-37）——目录内存在以该名开头的实文件即活
        let prefixHit = false;
        try {
          const dir = path.join(ROOT, path.dirname(target));
          const base = path.basename(target);
          prefixHit = fs.readdirSync(dir).some((n) => n.startsWith(base) && n !== base);
        } catch { /* 目录不存在＝无前缀命中 */ }
        if (!prefixHit) {
          const key = `${relPath}→${token}`;
          if (!EXEMPT_REPO.has(key)) deadRepo.push({ from: relPath, ref: token });
        }
      }
    }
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

// ——第四面主循环：docs 根层＋tests 全层，markdown 相对链接按源卷自身目录解析——
if (!snapshotMode) {
  const docsRootMd = fs
    .readdirSync(docsDir)
    .filter((n) => n.endsWith(".md"))
    .map((n) => path.join(docsDir, n));
  const testsMd = walkMd(path.join(ROOT, "tests"));
  const relLinkRe = /\]\(([^)\s]+)\)/g;
  for (const file of [...docsRootMd, ...testsMd]) {
    const relPath = path.relative(ROOT, file).replaceAll("\\", "/");
    let text = "";
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const m of text
      .replace(/```[\s\S]*?```/g, "\n") // 剥围栏代码块（内文非活链——引语/错误形态原文如实不判，t-0420 回检②同款）
      .replace(/`[^`\n]*`/g, "″") // 剥行内代码段（同上；占位符防相邻拼接成假链）
      .matchAll(relLinkRe)) {
      const target = m[1];
      if (/^(https?:|mailto:|#|[A-Za-z]:[\\/]|~|\/)/i.test(target)) continue; // 外链／纯锚／绝对路径（盘符·~·Unix 根）
      if (target.includes("…") || target.includes("...")) continue; // 省略写法（示例代码形态）
      if (target.startsWith("<")) continue; // <> 尖括号形态
      checkedRel += 1;
      const bare = target.split("#")[0]; // 剥页内锚
      if (!bare) continue;
      if (!fs.existsSync(path.resolve(path.dirname(file), bare))) {
        const key = `${relPath}→${target}`;
        if (!EXEMPT_REL.has(key)) deadRel.push({ from: relPath, ref: target });
      }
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

// 仓路径面去重（同引用多处报一次）
const seenRepo = new Set();
const uniqRepo = deadRepo.filter((d) => {
  const k = `${d.from}→${d.ref}`;
  if (seenRepo.has(k)) return false;
  seenRepo.add(k);
  return true;
});

// 第四面去重（同引用多处报一次）
const seenRel = new Set();
const uniqRel = deadRel.filter((d) => {
  const k = `${d.from}→${d.ref}`;
  if (seenRel.has(k)) return false;
  seenRel.add(k);
  return true;
});

if (reportMode) {
  console.log(`[report] docs 面 ${checked} 引用（死 ${uniq.length}）｜仓路径面 ${checkedRepo} 候选（死 ${uniqRepo.length}）｜相对链接面 ${checkedRel} 条（死 ${uniqRel.length}）`);
  for (const d of uniqRepo) console.log(`  [repo] ${d.from} → ${d.ref}`);
  for (const d of uniqRel) console.log(`  [rel] ${d.from} → ${d.ref}`);
  process.exit(uniq.length === 0 && uniqRepo.length === 0 && uniqRel.length === 0 ? 0 : 1);
}

if (uniq.length === 0 && uniqRepo.length === 0 && uniqRel.length === 0) {
  console.log(`✓ docs 死链扫描：${checked} 处 .md 引用＋${checkedRepo} 处仓路径引用＋${checkedRel} 处相对链接全活（双位基准面＋反引号仓路径面＋相对链接面）`);
  process.exit(0);
}
console.log(`✗ docs 死链扫描：docs 面 ${uniq.length} 处（查 ${checked}）＋仓路径面 ${uniqRepo.length} 处（查 ${checkedRepo}）＋相对链接面 ${uniqRel.length} 处（查 ${checkedRel}）：`);
for (const d of uniq.slice(0, 100)) {
  console.log(`  ${d.from} → ${d.ref}`);
}
for (const d of uniqRepo.slice(0, 100)) {
  console.log(`  [repo] ${d.from} → ${d.ref}`);
}
for (const d of uniqRel.slice(0, 100)) {
  console.log(`  [rel] ${d.from} → ${d.ref}`);
}
if (uniq.length > 100 || uniqRepo.length > 100 || uniqRel.length > 100)
  console.log(`  …等 ${uniq.length + uniqRepo.length + uniqRel.length} 处`);
process.exit(1);
