// test-mimo-posix.mjs — mimo 席 POSIX 形态层回归（t-0400 全排施工件·左相；常政 2026-12-01 全排旨）。
// 先例 test-mimo-exec extract 法的镜像：本件**直接 import 真源**（tools/lib/mimo-posix.mjs 是纯函数库，
// 无副作用、无顶层 IO，故不需要 extract 抽取——比抽函数 eval 更强的单真源锚：签名/语义漂移即红）。
// 咬住四面：①候选表非空且全绝对路径 ②CLI 全空环境 throw 可读错（口径同 findMimoCli「exec 回落不可用」）
// ③XDG/homedir 展开正确（$XDG_CONFIG_HOME 优先、缺省 ~/.config）④源码面结构锚：代码行零 .cmd／零 APPDATA
// （POSIX 形态差——.cmd 批处理与 %APPDATA% 概念在 POSIX 均无效，回归即红）。
// 用法：node --test tools/test-mimo-posix.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  findMimoCliPosix,
  mimoGatewayCandidates,
  MIMO_CLI_NAMES,
  MIMO_CLI_FIXED_DIRS,
  MIMO_GATEWAY_FILENAME,
} from "./lib/mimo-posix.mjs";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "lib", "mimo-posix.mjs");

/** 取源码「仅代码行」：先剥块注释（/** … *\/）与行注释，再按行过空——注释里的历史形态不计数。 */
function codeOnly(src) {
  const noBlock = src.replace(/\/\*[\s\S]*?\*\//g, "");
  return noBlock
    .split("\n")
    .map((l) => l.replace(/\/\/.*$/, "").trim())
    .filter((l) => l !== "");
}

function tmpDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), "mimo-posix-" + tag + "-"));
}

test("①mimoGatewayCandidates：候选表非空、去重、全绝对路径", () => {
  const home = "/home/tester";
  const c = mimoGatewayCandidates({ home, env: {} });
  assert.ok(Array.isArray(c), "返回数组");
  assert.ok(c.length >= 2, "候选非空（至少扁平隐藏目录＋XDG 位）");
  for (const p of c) {
    assert.equal(typeof p, "string");
    assert.ok(path.isAbsolute(p), "绝对路径（POSIX 语义下不得有相对候选）：" + p);
    assert.ok(p.endsWith(MIMO_GATEWAY_FILENAME), "文件名恒 agent-gateway.json：" + p);
  }
  assert.equal(new Set(c).size, c.length, "零重复候选");
  // 首位＝任务点名的扁平隐藏目录形态
  assert.equal(c[0], path.join(home, ".xiaomi-mimo", MIMO_GATEWAY_FILENAME), "首位 ~/.xiaomi-mimo");
});

test("①XDG_CONFIG_HOME 优先于 ~/.config（含 macOS Application Support 位）", () => {
  const home = "/home/tester";
  const c = mimoGatewayCandidates({ home, env: { XDG_CONFIG_HOME: "/xdg/cfg" } });
  assert.ok(c.some((p) => p === path.join("/xdg/cfg", "Xiaomi MiMo", MIMO_GATEWAY_FILENAME)), "$XDG_CONFIG_HOME/<productName> 在候选内");
  assert.ok(!c.some((p) => p.startsWith(path.join(home, ".config"))), "XDG 显式给出时不并列 ~/.config（避免假候选）");
  assert.ok(c.some((p) => p.includes("Library") && p.includes("Application Support")), "macOS Electron userData 位在候选内");
  // 缺省（env 无 XDG）回落到 ~/.config
  const c2 = mimoGatewayCandidates({ home, env: {} });
  assert.ok(c2.some((p) => p === path.join(home, ".config", "Xiaomi MiMo", MIMO_GATEWAY_FILENAME)), "缺省 XDG＝~/.config");
});

test("②findMimoCliPosix：全空环境 throw，文案含「exec 回落不可用」与其后手（拍窗兜底）语义", () => {
  const home = tmpDir("empty");
  let err = null;
  try {
    findMimoCliPosix({ env: {}, home, fixedDirs: [] }); // 空 PATH ＋ 无固定位＝CLI 确实没有
  } catch (e) { err = e; }
  assert.ok(err instanceof Error, "必须 throw（不得静默返回 undefined 让调用方投到空地址）");
  assert.match(err.message, /未找到 mimo CLI 实体/, "文案点名找不到实体");
  assert.match(err.message, /exec 回落不可用/, "口径同 bus-watch findMimoCli（调用方据此接力拍窗兜底）");
  assert.match(err.message, /考据卷/, "指出依据（Linux x64 build 存在但须实机装并进 PATH）——可读错");
});

test("②′findMimoCliPosix：PATH 命中即返（which 缺席也能扫出来——内置扫描兜底）", () => {
  const home = tmpDir("path");
  const bin = tmpDir("bin");
  const fake = path.join(bin, MIMO_CLI_NAMES[0]);
  fs.writeFileSync(fake, "#!/bin/sh\nexit 0\n");
  try { fs.chmodSync(fake, 0o755); } catch { /* Windows 无 exec 位，F_OK 语义即够 */ }
  const got = findMimoCliPosix({ env: { PATH: bin }, home, fixedDirs: [] });
  assert.equal(got, fake, "PATH 扫描命中路径逐字返回");
  assert.ok(path.isAbsolute(got), "返回恒绝对路径");
});

test("②″findMimoCliPosix：PATH 空则走固定位兜底（~ 展开；两实体名都试）", () => {
  const home = tmpDir("fixed");
  const localBin = path.join(home, ".local", "bin");
  fs.mkdirSync(localBin, { recursive: true });
  const fake = path.join(localBin, MIMO_CLI_NAMES[1]); // 第二实体名 mimocode（Linux x64 直装包名）
  fs.writeFileSync(fake, "#!/bin/sh\n");
  try { fs.chmodSync(fake, 0o755); } catch { /* Windows 无 exec 位，F_OK 语义即够 */ }
  const got = findMimoCliPosix({ env: {}, home }); // 固定位用库内默认表（含 ~/.local/bin）
  assert.equal(got, fake, "~/.local/bin 兜底命中（~ 按注入 home 展开，不读真 home）");
  assert.ok(MIMO_CLI_FIXED_DIRS.includes("~/.local/bin"), "默认固定位表含 ~/.local/bin");
});

test("②‴findMimoCliPosix：目录陷阱——同名目录不得当 CLI（t-0403 P2 共担吸收：X_OK 管权限位不管文件类型，isFile() 判据在位）", () => {
  const home = tmpDir("dirt");
  const localBin = path.join(home, ".local", "bin");
  const dirTrap = path.join(localBin, MIMO_CLI_NAMES[0]);
  fs.mkdirSync(dirTrap, { recursive: true }); // 误建目录/包管理器残留壳
  const sysBin = tmpDir("dirt-sys");
  const real = path.join(sysBin, MIMO_CLI_NAMES[0]);
  fs.writeFileSync(real, "#!/bin/sh\n");
  try { fs.chmodSync(real, 0o755); } catch { /* 同上 */ }
  // 目录位命中被 isFile() 跳过 → 固定位后续目录照常探测
  const got = findMimoCliPosix({ env: {}, home, fixedDirs: [path.join(home, ".local", "bin"), sysBin] });
  assert.equal(got, real, "目录不挡道——固定位表后续目录照常探测");
  // 全部候选都只有目录 → throw（不返回目录路径）
  fs.rmSync(real, { force: true });
  assert.throws(
    () => findMimoCliPosix({ env: {}, home, fixedDirs: [path.join(home, ".local", "bin"), sysBin] }),
    /未找到 mimo CLI 实体/,
    "目录命中不得冒充实体（spawn EISDIR 前置拦）",
  );
});

test("④源码面结构锚：代码行零 .cmd、零 APPDATA／APPDATA 概念不外溢（POSIX 形态差）", () => {
  const src = fs.readFileSync(SRC, "utf8");
  const codeLines = codeOnly(src);
  for (const l of codeLines) {
    assert.ok(!/\.cmd\b/.test(l), ".cmd 在 POSIX 无效（注释提及历史不计数）：" + l.trim());
    assert.ok(!/APPDATA/i.test(l), "%APPDATA% 概念在 POSIX 不存在（对应物 $XDG_CONFIG_HOME）：" + l.trim());
  }
  // 平台无关依赖面：只 import 四件标准库，禁引 bus-watch（零冲突并行纪律）
  for (const l of codeLines.filter((x) => /^import /.test(x))) {
    assert.match(l, /^import (?:(?:fs|os|path) from "node:(?:fs|os|path)"|\{ spawnSync \} from "node:child_process");$/, "只许标准库四 import：" + l);
  }
  assert.ok(!/bus-watch/.test(codeLines.join("\n")), "零依赖 bus-watch.mjs（并行零冲突：接线归右相）");
});

test("④″纯函数纪律：库无顶层 IO/无全局可变态（可重复调用、可并发探针复用）", () => {
  const src = fs.readFileSync(SRC, "utf8");
  const codeLines = codeOnly(src);
  const topLevelWrites = codeLines.filter((l) => /^(fs\.(write|mkdir|append|unlink|rm)\w*|\s*let\s)/.test(l));
  for (const l of topLevelWrites) assert.ok(!/^fs\./.test(l), "库内零落盘（探测层不写盘）：" + l);
  // 缓存口径留在调用侧（bus-watch 10 分钟惯例）——库内不得出现时间缓存变量
  assert.ok(!/@\s*at|Cache\s*=|lastAt/.test(codeLines.join("\n")), "库内无时间缓存变量（缓存归调用侧）");
});
