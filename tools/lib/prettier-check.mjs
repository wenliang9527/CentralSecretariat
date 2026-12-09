// tools/lib/prettier-check.mjs — QX-02 format:check 门（线B③ t-0478）
//
// 白名单过渡策略（方案卷 §六·QX-02 方案第 2 条）：存量未格式化文件（基线 229 个，
// 2026-12-08 QX-02 开工基线）跳过检查不阻塞；新文件或已修复出册的文件必须过 prettier。
// 白名单真源：tools/lib/prettier-allowed-baseline.txt（只减不增；文件重排后可出册）。
// 增量语义：无参数＝检查 git 工作树改动文件（staged+unstaged+untracked，若无 git 则退全量）；
// 全量检查：node tools/lib/prettier-check.mjs --all。
// 退出码：0＝白名单外全合格；1＝有违规；2＝prettier 异常退出（判不了≠没问题，t-0482 二检）。
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PRETTIER = path.join(ROOT, "node_modules", "prettier", "bin", "prettier.cjs");

// 与根 package.json format:check 的 glob 保持一致（单真源：这里定义，script 引用本脚本）。
const GLOBS = [
  // 产物目录排除（0.3.0 快照三面实咬）：server/dist、panel/dist 是构建产物（esbuild 单行/长行），
  // 不该进格式门——门扫的是源不是产物。
  "!server/dist/**",
  "!plugins/zcode-bus-panel/panel/dist/**",
  "server/src/**/*.ts",
  "server/bin/**/*.ts",
  "tests/**/*.ts",
  "tools/**/*.mjs",
  "packages/**/*.mjs",
  "plugins/**/*.mjs",
  "!plugins/zcode-bus-panel/panel/dist/**",
  "eslint.config.mjs",
];

const BASELINE = new Set(
  fs
    .readFileSync(path.join(ROOT, "tools/lib/prettier-allowed-baseline.txt"), "utf8")
    .split(/\r?\n/)
    .map((s) => s.trim().replaceAll("\\", "/"))
    .filter(Boolean),
);

function changedFiles() {
  // git 工作树改动面（含 untracked）；解析失败返回 null＝退全量。
  const r = spawnSync("git", ["status", "--porcelain", "--untracked-files=all"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  if (r.status !== 0 || !r.stdout) return null;
  return r.stdout
    .split(/\r?\n/)
    .map((line) => line.slice(3).trim().replaceAll("\\", "/"))
    .filter((f) => f && (/\.(ts|mjs)$/.test(f) || f === "eslint.config.mjs"));
}

/** 解析原始输出→违规文件相对路径列表（t-0482 二检 P2-1 行为锚面）：
 *  按「行尾路径 token」提取——--list-different 纯路径行直取；即使形态漂移回 --check 的
 *  warn 行（strip ANSI 后残留 "[warn] " 前缀）也提取出纯文件名（前缀脏串经 exists 过滤
 *  ＝当初恒空假绿的真正机制，此处免疫）。变异「解析被绕过/恒空」在 facade 行为锚必红
 *  （结构锚「字样在不在」被左相实测证伪：保留字样＋badFiles 恒空，锚 22/22 绿而假绿复活）。 */
export function parseOffending(raw, root = ROOT, exists = (f) => fs.existsSync(path.resolve(root, f))) {
  const out = String(raw).replace(/\x1b\[[0-9;]*m/g, "");
  return out
    .split(/\r?\n/)
    .map((l) => {
      const m = l.trim().match(/([A-Za-z0-9_@/\\.-]+\.(?:ts|mjs))$/);
      return m ? m[1].replaceAll("\\", "/") : "";
    })
    .filter((l) => l && exists(l));
}

/** 判定→退出码（t-0482 二检 P2-2 行为锚面）：prettier status 2＝异常退出（配置坏等）——
 *  「判不了」必须显式红，不得说成 PASS。返回 { code, pass, offending }。
 *  exists 可注入（行为锚样本不必真实存在）。 */
export function decideVerdict({ status, raw }, root = ROOT, baseline = BASELINE, exists) {
  if (status === 2) {
    return {
      code: 2,
      pass: false,
      offending: [],
      reason: "prettier 异常退出（status 2，配置坏/内部错）——判不了≠没问题",
    };
  }
  const badFiles = parseOffending(raw, root, exists);
  const offending = badFiles.filter((f) => {
    const rel = path.relative(root, path.resolve(root, f)).replaceAll("\\", "/");
    return !baseline.has(rel);
  });
  return { code: offending.length > 0 ? 1 : 0, pass: offending.length === 0, offending, badFiles };
}

// 主模块守卫（t-0482 二检实锚）：本文件被 facade 行为锚 await import 取 parseOffending/decideVerdict——
// 无守卫时 import 即执行整门（spawn＋process.exit 把调用进程一起带走＝测试进程静默消失，
// test-import-graph.mjs 头注「无守卫时 await import 即真跑一轮」同型课）。守卫判定与该件同款。
const isMain = (() => {
  try {
    return import.meta.url === pathToFileURL(process.argv[1] ?? "").href;
  } catch {
    return false;
  }
})();

if (isMain) run();

function run() {
  const all = process.argv.includes("--all");
  let targets;
  if (all) {
    targets = null; // 用 glob 全量
  } else {
    const changed = changedFiles();
    if (!changed) {
      targets = null;
    } else {
      // 只检查：不在基线的改动文件。零改动（或全在基线）＝直接绿。
      targets = changed.filter((f) => !BASELINE.has(f));
      console.log(
        `[format:check] 改动 ${changed.length} 个源文件，其中 ${targets.length} 个不在存量白名单（须过 prettier）`,
      );
      if (targets.length === 0) {
        console.log("[format:check] PASS（改动面全为白名单存量或无改动）");
        process.exit(0);
      }
    }
  }

  // prettier 子命令用 --list-different（t-0480 左相 P1 终稿）：输出＝每行一个违规文件相对路径，
  // 零装饰零前缀——--check 的 warn 行带 ANSI 色码（CI=true 环境必开色），前缀 startsWith 判据
  // 永不命中＝恒真门假绿（右相独立复验：同树同命令违规文件报「PASS 0 违规」）。
  // env NO_COLOR=1 双保险（防未来版本输出形态变化）；strip ANSI 兜底在 parseOffending 内。
  const args = ["--list-different", ...(targets ?? GLOBS)];
  const r = spawnSync(process.execPath, [PRETTIER, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, NO_COLOR: "1" },
  });
  // 活性对照（t-0480 必改 1 自证判据）：造一个未格式化文件→本门必须 exit 1；删掉→exit 0。
  const verdict = decideVerdict({ status: r.status, raw: (r.stdout || "") + (r.stderr || "") });
  const badFiles = verdict.badFiles ?? [];
  const offending = verdict.offending;

  if (verdict.code === 2) {
    console.error(`[format:check] ${verdict.reason}`);
    console.error(String(r.stderr || "").slice(0, 800));
    process.exit(2);
  }

  if (offending.length === 0) {
    console.log(
      `[format:check] PASS${all ? "（全量）" : ""}：白名单外 0 违规${badFiles.length ? `（白名单存量 ${badFiles.length} 个未格式化，不阻塞）` : ""}`,
    );
    process.exit(0);
  }

  console.error(`[format:check] FAIL：以下 ${offending.length} 个文件未过 prettier（白名单外）：`);
  for (const f of offending) console.error(`  ${f}`);
  console.error(`修复：npx prettier --write ${offending.join(" ")}`);
  process.exit(1);
}
