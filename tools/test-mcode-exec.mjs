// test-mcode-exec.mjs — mcode exec 转正纯函数回归（t-0401，全排施工件·御史；挂矩阵候右相集成接线）。
// 与 test-codex-exec.mjs（extract 法）不同：本件测 tools/lib/mcode-exec.mjs 纯 ESM 模块——直接
// import 即签名漂移即红（extract 单真源法专为 bus-watch.mjs 内嵌函数设计，本模块无此需要）。
// 咬住四面：findMcodeCliPosix 候选序与全空 throw（探针注入口）/buildMcodeExecCmdline 两形态
// （resume 无 -s/-C／新会话 -s workspace-write ＋-C＋null 兜 REPO）/parseMcodeExecOut 终态判定
// ／如实纪律（头注「未实证」声明在位＋禁集 shell:true、execSync——t-0340 同款）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMcodeCliPosix, buildMcodeExecCmdline, parseMcodeExecOut } from "./lib/mcode-exec.mjs";

const MODULE_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "lib", "mcode-exec.mjs");
const src = readFileSync(MODULE_PATH, "utf8");
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."); // 与 mcode-exec.mjs REPO 同算（tools/lib 上两级＝仓根）

// ---------- ① findMcodeCliPosix ----------

test("findMcodeCliPosix·PATH 探针命中即止：minimax 先探（命中不再探第二候选名）", () => {
  const calls = [];
  const r = findMcodeCliPosix({
    probe: (name) => {
      calls.push(name);
      return name === "minimax" ? "/opt/mm/bin/minimax" : null;
    },
  });
  assert.equal(r, "/opt/mm/bin/minimax");
  assert.deepEqual(calls, ["minimax"], "命中即止——第二候选名 minimax-code 不再探（首探即胜语义）");
});

test("findMcodeCliPosix·PATH 全空 → 文件位候选：~/.minimax-code/bin 实检命中", () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "bus-mcode-home-"));
  try {
    const fake = path.join(home, ".minimax-code", "bin", "minimax-code");
    mkdirSync(path.dirname(fake), { recursive: true });
    writeFileSync(fake, "#!/bin/sh\n");
    const r = findMcodeCliPosix({ homeDir: home, probe: () => null });
    assert.equal(r, fake);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("findMcodeCliPosix·文件位次序：~/.minimax-code/bin → ~/.local/bin → 系统位兜底（systemBins 注入断言序）", () => {
  // 用户位全空（临时空 home）＋probe 恒 null → 兜底进注入的系统位；候选序＝.minimax-code/bin
  // 先于 .local/bin，任一命中即止——两目录分别造文件，断言各次命中正确位。
  const home = mkdtempSync(path.join(os.tmpdir(), "bus-mcode-empty-"));
  const sysA = mkdtempSync(path.join(os.tmpdir(), "bus-mcode-sysA-"));
  const sysB = mkdtempSync(path.join(os.tmpdir(), "bus-mcode-sysB-"));
  try {
    const inLocal = path.join(home, ".local", "bin", "minimax");
    mkdirSync(path.dirname(inLocal), { recursive: true });
    writeFileSync(inLocal, "#!/bin/sh\n");
    const inSys = path.join(sysA, "minimax-code");
    writeFileSync(inSys, "#!/bin/sh\n");
    // ~/.local/bin 命中先于系统位
    assert.equal(findMcodeCliPosix({ homeDir: home, probe: () => null, systemBins: [sysA, sysB] }), inLocal);
    // ~/.local/bin 空时系统位兜底（sysA 内 minimax-code）
    rmSync(inLocal);
    assert.equal(findMcodeCliPosix({ homeDir: home, probe: () => null, systemBins: [sysA, sysB] }), inSys);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(sysA, { recursive: true, force: true });
    rmSync(sysB, { recursive: true, force: true });
  }
});

test("findMcodeCliPosix·候选序咬死：两目录同时有货 → ~/.minimax-code/bin 先于 ~/.local/bin（t-0403 M6 补锚——原用例名承诺次序但断言只验『各次单独命中』，次序颠倒恒绿）", () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "bus-mcode-order-"));
  try {
    const inCode = path.join(home, ".minimax-code", "bin", "minimax");
    const inLocal = path.join(home, ".local", "bin", "minimax");
    mkdirSync(path.dirname(inCode), { recursive: true });
    mkdirSync(path.dirname(inLocal), { recursive: true });
    writeFileSync(inCode, "#!/bin/sh\n");
    writeFileSync(inLocal, "#!/bin/sh\n");
    assert.equal(
      findMcodeCliPosix({ homeDir: home, probe: () => null }),
      inCode,
      "两目录同时有货必须命中候选序首位（.minimax-code/bin）——颠倒即红",
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("findMcodeCliPosix·目录陷阱：同名目录不得当 CLI（t-0403 P2 共担吸收——existsSync/accessSync 对目录全过，isFile() 判据在位）", () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "bus-mcode-dirt-"));
  const sys = mkdtempSync(path.join(os.tmpdir(), "bus-mcode-dirt-sys-"));
  try {
    const dirTrap = path.join(home, ".minimax-code", "bin", "minimax");
    mkdirSync(dirTrap, { recursive: true }); // 误建目录/包管理器残留壳
    const real = path.join(sys, "minimax-code");
    writeFileSync(real, "#!/bin/sh\n");
    // 目录位命中被 isFile() 跳过 → 落到系统位真文件
    assert.equal(findMcodeCliPosix({ homeDir: home, probe: () => null, systemBins: [sys] }), real, "目录不挡道——后续候选位照常探测");
    // 全部候选都只有目录 → throw（不返回目录路径）
    rmSync(real);
    assert.throws(() => findMcodeCliPosix({ homeDir: home, probe: () => null, systemBins: [sys] }), /未找到 MiniMax Code CLI/, "目录命中不得冒充实体");
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(sys, { recursive: true, force: true });
  }
});

test("findMcodeCliPosix·全空 throw 可读错：点名四个已探位（不静默降级——桌面与 CLI 形态分家）", () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "bus-mcode-none-"));
  try {
    assert.throws(
      () => findMcodeCliPosix({ homeDir: home, probe: () => null }),
      (e) => /未找到 MiniMax Code CLI/.test(e.message) && /PATH/.test(e.message) && /\.minimax-code\/bin/.test(e.message) && /\/usr\/local\/bin/.test(e.message),
      "错误文案须点名候选位（可读排障）",
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

// ---------- ② buildMcodeExecCmdline ----------

test("buildMcodeExecCmdline·resume 形态：exec resume <thread> ＋公共护栏，无 -s/-C（codex 同构候选）＋prompt 收尾", () => {
  const args = buildMcodeExecCmdline("minimax", "01a2263a-8283-7b42-84dd-665266e9e4ce", "/hs/mcode-exec-t.last.txt", "/ws", "cue text");
  assert.ok(Array.isArray(args), "须返回参数数组（非单串）——参数数组纪律同 mimo/codex 先例");
  assert.deepEqual(args.slice(0, 4), ["minimax", "exec", "resume", "01a2263a-8283-7b42-84dd-665266e9e4ce"]);
  assert.equal(args.indexOf("-s"), -1, "resume 形态禁 -s（同 codex resume 实锚差的同构候选）");
  assert.equal(args.indexOf("-C"), -1, "resume 形态禁 -C");
  assert.ok(args.includes("--skip-git-repo-check"), "公共护栏 --skip-git-repo-check 在位（t-0403 M8 补锚——原用例全程无断言，去掉恒绿）");
  assert.deepEqual(args.slice(args.indexOf("--json"), args.indexOf("--json") + 2), ["--json", "-o"]);
  assert.equal(args[args.indexOf("-o") + 1], "/hs/mcode-exec-t.last.txt", "outFile 在位（回执对账落盘）");
  assert.equal(args.at(-1), "cue text", "prompt 收尾");
});

test("buildMcodeExecCmdline·新会话形态：exec ＋-s workspace-write ＋-C 锚工作区", () => {
  const args = buildMcodeExecCmdline("minimax", null, "/hs/mcode-exec-new.last.txt", "/WORK/x", "cue text");
  assert.deepEqual(args.slice(0, 2), ["minimax", "exec"]);
  assert.deepEqual(args.slice(2, 4), ["-s", "workspace-write"], "执行面收紧（无头态不 bypass）");
  assert.deepEqual(args.slice(4, 6), ["-C", "/WORK/x"]);
  assert.equal(args.at(-1), "cue text");
});

test("buildMcodeExecCmdline·wsDir=null 兜 REPO（t-0354 P1 课同款：null 进 spawn 必败死循环）", () => {
  const args = buildMcodeExecCmdline("minimax", null, "/hs/o.txt", null, "cue");
  const i = args.indexOf("-C");
  assert.notEqual(i, -1);
  assert.equal(args[i + 1], REPO, "wsDir=null 时兜仓库根——不得为 null/字面量 \"null\"");
});

test("buildMcodeExecCmdline·threadId 注入字符只是普通参数（argv 层无 shell 语义，MIMO_SID_RE 课纵深）", () => {
  const evil = 'abc" & calc & "x';
  const args = buildMcodeExecCmdline("minimax", evil, "/hs/o.txt", "/ws", "cue");
  assert.equal(args[3], evil, "逐字进数组位——spawn 层转义，无 shell 拼接");
});

// ---------- ③ parseMcodeExecOut ----------

test("parseMcodeExecOut：exit 0＋turn.completed 双条件＋thread_id uuid 抽取（codex 同构基础判定）", () => {
  const good = '{"type":"thread.started","thread_id":"01a2263a-8283-7b42-84dd-665266e9e4ce"}\n{"type":"turn.completed","usage":{"output_tokens":7}}';
  assert.deepEqual(parseMcodeExecOut(0, good), { ok: true, threadId: "01a2263a-8283-7b42-84dd-665266e9e4ce", detail: "exit=0 turn.completed" });
  const r1 = parseMcodeExecOut(0, '{"type":"thread.started","thread_id":"01a2263a-8283-7b42-84dd-665266e9e4ce"}');
  assert.equal(r1.ok, false);
  assert.match(r1.detail, /无 turn\.completed 终态/);
  assert.equal(r1.threadId, "01a2263a-8283-7b42-84dd-665266e9e4ce", "失败态仍回 threadId（断点续投素材）");
  const r2 = parseMcodeExecOut(1, good);
  assert.equal(r2.ok, false);
  assert.match(r2.detail, /exit=1/);
  const r3 = parseMcodeExecOut(0, "");
  assert.equal(r3.ok, false);
  assert.equal(r3.threadId, null);
  assert.equal(parseMcodeExecOut(0, null).ok, false, "null 输出安全");
});

// ---------- ④ 如实纪律与禁集 ----------

test("如实纪律：头注「未实证／候探针定谳」声明在位——候选形态载体不得虚写已验证", () => {
  assert.match(src, /未实证/, "exec 参数与终态形态未实证声明（勿虚写已验证）");
  assert.match(src, /候.*探针|探针.*定谳|Linux 实机探针/, "候 Linux 实机探针的处置指引在位");
  assert.match(src, /不适用 CLI 版|不适用.*CLI/, "桌面端「四否一定」不外推 CLI 的划界在位");
});

test("禁集：模块代码行无 shell:true／无 execSync（t-0340 三席同款纪律防回归）", () => {
  const codeLines = src.split("\n").filter((l) => !/^\s*\/\//.test(l) && !l.trim().startsWith("*"));
  assert.ok(codeLines.every((l) => !/shell:\s*true/.test(l)), "无 shell:true（spawnSync 只用于 which 探针且默认无 shell）");
  assert.ok(codeLines.every((l) => !/\bexecSync\s*\(/.test(l)), "无 execSync（隐式 shell 同禁）");
});
