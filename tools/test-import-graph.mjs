// test-import-graph.mjs — bus-watch 导入面冒烟（2026-12-01 全排互检 t-0403 左相 P1 根治件）。
//
// 咬住什么：①模块图完整——bus-watch.mjs 被**真 import**时不炸（ERR_MODULE_NOT_FOUND 即红）。
//   存量盲区实证（左相 t-0403）：矩阵十行全是「抽源码字符串」或 import 树内已有件，bus-watch
//   在 OSS 导出树里 import 断了矩阵照样满绿——没有任何一行真 import 它。本行补上该面。
// ②import 守卫在位——源码结构锚断言 `import.meta.url === pathToFileURL` 判据在源（左相实弹事故：
//   无守卫时 await import 即真起值守器一轮、抬五席游标；守卫在位＝import 冒烟本身才安全）。
//   结构锚排在 import 动作**之前**：守卫被拆时先红，不会先把真值守器跑起来。
// 用法：node --test tools/test-import-graph.mjs（主仓与 OSS 导出树都可跑——两树都带全套件）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const HERE = path.dirname(fileURLToPath(import.meta.url));

test("结构锚：bus-watch import 守卫在位（无守卫＝import 即真起值守器——t-0403 左相实弹事故面）", () => {
  const src = readFileSync(path.join(HERE, "bus-watch.mjs"), "utf8");
  assert.match(
    src,
    /import\.meta\.url === pathToFileURL\(path\.resolve\(process\.argv\[1\]\)\)\.href/,
    "import 守卫判据在源（被拆即红）",
  );
  assert.match(src, /if \(invokedDirectly\)/, "守卫分支包裹 main() 调用");
});

test("导入面冒烟：bus-watch.mjs 真 import 不炸（模块图完整——OSS 树残件即红）", async () => {
  const mod = await import("./bus-watch.mjs");
  assert.ok(mod !== undefined, "import 成功（守卫在位：不执行守卫动作，只验模块图）");
});

// SX-02 补（t-0463 P1-4）：server/ 跨界 import 的 tools/ 件必须入 export-oss INCLUDE_TOOLS
// 白名单——导出树只带白名单件，漏登记＝OSS 树 tsc/build 全炸（左相实弹 exit 2/exit 1）。
// 没有这条锚，下一次新增跨界 import 还会再犯（本锚对漏登记件直接红）。
test("跨界 import 白名单锚：server/ 静态 import 的 tools/ 件必须在 INCLUDE_TOOLS 内", () => {
  // 快照守卫（0.2.3 发布线实锚）：export-oss.mjs 本体不随快照（扫描器源码自指豁免），
  // 快照树／CI 快照仓无此件——白名单真源缺席时锚无从判起，skip（守卫语义＝OSS 导出前
  // 主树必跑，漏登记由主树全矩阵咬住；与 ci.yml「快照仓缺 export-oss.mjs 自动跳过」同口径）。
  const ossPath = path.join(HERE, "export-oss.mjs");
  if (!existsSync(ossPath)) return;
  const ossSrc = readFileSync(ossPath, "utf8");
  const m = ossSrc.match(/const INCLUDE_TOOLS = \[([\s\S]*?)\];/);
  assert.ok(m, "export-oss.mjs 的 INCLUDE_TOOLS 表可解析");
  const listed = new Set([...m[1].matchAll(/"(tools\/[^"]+)"/g)].map((x) => x[1]));
  assert.ok(listed.size > 0, "INCLUDE_TOOLS 至少一条（表被清空本身即异常）");
  // 扫 server/** 源码的相对跨界 import（../../tools/… 与 ../../../tools/…），逐件断言在册。
  // 只认静态 import/导出 from 语句——动态 import 与注释不误伤；deep-glob 手写避免引依赖。
  const serverRoot = path.join(HERE, "..", "server");
  const offenders = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === "node_modules" || e.name === "dist") continue;
        walk(p);
      } else if (/\.(ts|mts|mjs)$/.test(e.name)) {
        const src = readFileSync(p, "utf8");
        for (const mm of src.matchAll(/from\s+"((?:\.\.\/)+tools\/[^"]+)"/g)) {
          const rel = path
            .relative(path.join(HERE, ".."), path.resolve(path.dirname(p), mm[1]))
            .replaceAll("\\", "/");
          if (!listed.has(rel))
            offenders.push(`${path.relative(serverRoot, p).replaceAll("\\", "/")} → ${rel}`);
        }
      }
    }
  };
  walk(serverRoot);
  assert.deepEqual(
    offenders,
    [],
    `server/ 跨界 import 的 tools/ 件全部须入 export-oss INCLUDE_TOOLS 白名单（漏登记＝OSS 导出树 tsc/build 炸）：\n${offenders.join("\n")}`,
  );
});

// ── QX-03 拆分件⑤（t-0484，方案卷 §六·QX-03 方案第 5 条）：import-graph 循环检测 ──────
// 「test-import-graph 从『能 import』扩面为循环检测——这是让该纪律长期成立的唯一办法」。
// 形态：静态解析 tools/ 与 server/src/ 的 ESM import/export-from 图（相对路径边），DFS 找环。
// 只认静态 import/导出 from 语句（动态 import 与注释不误伤）；node: 内置与裸包名跳过。
// 分层规则（方案卷「核心层不得反向依赖适配层」）：tools/lib/* 不得 import 回 tools/*.mjs 主壳、
// 不得 import tools/bus-watch.mjs（bus-watch-pure 头注已声明，此处机器化——反向边即红）。
function parseImports(file, src) {
  const edges = [];
  for (const m of src.matchAll(/(?:^|[;\n])\s*(?:import|export)[\s\S]*?from\s*["']([^"']+)["']/g)) {
    edges.push(m[1]);
  }
  for (const m of src.matchAll(/(?:^|[;\n])\s*import\s*\(\s*["']([^"']+)["']\s*\)/g)) {
    // 动态 import 也算边（bus-watch 的 node:sqlite try-import 只指向内置，不误伤）
    edges.push(m[1]);
  }
  const out = [];
  for (const spec of edges) {
    if (spec.startsWith("node:") || !spec.startsWith(".")) continue; // 内置/裸包跳过
    out.push(path.resolve(path.dirname(file), spec));
  }
  return out;
}

test("循环检测：tools/ 与 server/src/ 的模块导入图零环（QX-03⑤——静态解析相对边，DFS 找环）", () => {
  const roots = [path.join(HERE), path.join(HERE, "lib"), path.join(HERE, "..", "server", "src")];
  const files = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === "node_modules" || e.name === "dist" || e.name === "coverage") continue;
        walk(p);
      } else if (/\.(mjs|ts|mts)$/.test(e.name)) {
        files.push(p);
      }
    }
  };
  for (const r of roots) walk(r);
  const graph = new Map(); // file → resolved edges（只保留图内边）
  const inGraph = (f) =>
    files.includes(f) ||
    f.startsWith(path.join(HERE, "..", "server", "src") + path.sep) ||
    f.startsWith(HERE + path.sep) ||
    f === path.join(HERE, "..", "server", "src");
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    graph.set(f, parseImports(f, src).filter(inGraph));
  }
  // DFS 找环（白/灰/黑三色；找到即列环路径）
  const WHITE = 0,
    GRAY = 1,
    BLACK = 2;
  const color = new Map(files.map((f) => [f, WHITE]));
  const cycles = [];
  const stack = [];
  const dfs = (f) => {
    color.set(f, GRAY);
    stack.push(f);
    for (const next of graph.get(f) ?? []) {
      if (color.get(next) === GRAY) {
        const i = stack.indexOf(next);
        cycles.push(
          [...stack.slice(i), next]
            .map((x) => path.relative(path.join(HERE, ".."), x).replaceAll("\\", "/"))
            .join(" → "),
        );
      } else if (color.get(next) === WHITE) {
        dfs(next);
      }
    }
    stack.pop();
    color.set(f, BLACK);
  };
  for (const f of files) if (color.get(f) === WHITE) dfs(f);
  assert.deepEqual(
    cycles,
    [],
    `模块导入图必须零循环（QX-03⑤——发现环即红，修复＝抽公共底座或反向依赖改注入）：\n${cycles.join("\n")}`,
  );
});

test("分层规则：tools/lib/* 不得 import 回 tools/ 主壳或 bus-watch.mjs（核心层不得反向依赖适配层）", () => {
  const offenders = [];
  const libDir = path.join(HERE, "lib");
  for (const e of readdirSync(libDir, { withFileTypes: true })) {
    if (!e.isFile() || !/\.(mjs|ts)$/.test(e.name)) continue;
    const p = path.join(libDir, e.name);
    const src = readFileSync(p, "utf8");
    for (const target of parseImports(p, src)) {
      const rel = path.relative(HERE, target).replaceAll("\\", "/");
      // lib 内互依合法（bus-watch-cursor ← wake-core）；只咬「反向出 lib 回主壳/主文件」的边
      if (!rel.startsWith("lib/") && /\.(mjs)$/.test(rel))
        offenders.push(`tools/lib/${e.name} → tools/${rel}`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `核心层（tools/lib）不得反向依赖适配层（tools 主壳文件）：\n${offenders.join("\n")}`,
  );
});
