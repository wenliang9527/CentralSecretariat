// test-mimo-exec.mjs — MiMo exec 回落纯函数回归（t-0341 左相 P2-1：bus-watch 零测试覆盖收口）。
// 纯函数断言，不起真 CLI（先例 test-canary-wake.mjs）：咬住 buildMimoExecCmdline 的参数数组引号转义
// 面（sid 含 & | > % 只是普通参数＝注入面治本锚）、parseMimoExecOut 终态判定、cue 路径 ASCII 化拼接。
// 用法：node tools/test-mimo-exec.mjs（test-all.mjs 矩阵第八行——t-0341 P2-1 同批挂入）
// QX-03 拆分（t-0484）：纯函数出册 tools/lib/bus-watch-pure.mjs——本测试改直 import（extract 法退役：
// 「读全文抽函数体 eval」签名漂移要靠运行时报错才知道，直 import 加载期即咬）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildMimoExecCmdline, parseMimoExecOut } from "./lib/bus-watch-pure.mjs";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 结构锚仍读两处源码：主壳 bus-watch.mjs（deliverMimoExec 引用面）＋pure 模块（常量面）。
const HERE = path.dirname(fileURLToPath(import.meta.url));
const src = readFileSync(path.join(HERE, "bus-watch.mjs"), "utf8");
const pureSrc = readFileSync(path.join(HERE, "lib", "bus-watch-pure.mjs"), "utf8");

test("buildMimoExecCmdline：参数数组形态——sid 含命令注入字符也只是普通参数（P1-1 治本锚）", () => {
  const cli = "C:\\tools\\mimo.cmd";
  const evilSids = [
    'ses_x & echo PWNED > C:/tmp/PWNED.txt',      // 左相实弹载荷形态
    'ses_x | calc',                                // 管道
    'ses_x > C:/tmp/override.txt',                 // 重定向
    'ses_x %COMSPEC:~0,0%evil',                    // 百分号展开
    'ses_x" & calc & "y',                          // 带引号断链
  ];
  for (const sid of evilSids) {
    const args = buildMimoExecCmdline(cli, sid, "C:/hook-state/mimo-exec-cue-1.md");
    assert.ok(Array.isArray(args), "须返回参数数组（非单串）——Node 自做 Windows 引号转义");
    assert.equal(args.length, 8, "数组长度固定（cli+run+--session+sid+skip-permissions+--format+json+指路消息）");
    assert.equal(args[3], sid, "sid 逐字进数组位——不做任何 shell 语义拼接");
    // 关键断言：数组里没有任何元素承担「命令连接符」语义——`&` 只存在于 sid 元素内部，spawn 层会转义
    const sidIdx = args.indexOf(sid);
    assert.ok(sidIdx >= 0);
    assert.equal(args[sidIdx - 1], "--session");
  }
});

test("buildMimoExecCmdline：固定参数面（skip-permissions/--format json/cue 指路正斜杠化）", () => {
  const args = buildMimoExecCmdline("C:\\tools\\mimo.cmd", "ses_abc123", "C:\\hook-state\\cue-9.md");
  assert.equal(args[0], "C:\\tools\\mimo.cmd");
  assert.deepEqual(args.slice(1, 3), ["run", "--session"]);
  assert.deepEqual(args.slice(4, 7), ["--dangerously-skip-permissions", "--format", "json"]);
  const msg = args[7];
  assert.match(msg, /C:\/hook-state\/cue-9\.md/, "cue 路径正斜杠化（反斜杠转 cmd 转义面）");
  assert.match(msg, /exec-cue-done/, "收轮词在");
});

test("parseMimoExecOut：exit 0＋step-finish 双条件（缺一即败，报错带原因）", () => {
  assert.deepEqual(parseMimoExecOut(0, '{"type":"step-finish","part":{"reason":"stop"}}'), { ok: true, detail: "exit=0 step-finish" });
  const r1 = parseMimoExecOut(0, '{"type":"step_start"}');
  assert.equal(r1.ok, false);
  assert.match(r1.detail, /无 step-finish 终态/);
  const r2 = parseMimoExecOut(1, '{"type":"step-finish"}');
  assert.equal(r2.ok, false);
  assert.match(r2.detail, /exit=1/);
  const r3 = parseMimoExecOut(0, "");
  assert.equal(r3.ok, false);
});

test("白名单守卫在源码面（MIMO_SID_RE 存在且 deliverMimoExec 引用）——结构性锚", () => {
  // QX-03 拆分（t-0484）：MIMO_SID_RE 出册 bus-watch-pure.mjs；deliverMimoExec 仍在 bus-watch.mjs
  // （引用面锚两处分开钉：常量在 pure 模块、引用在主壳）。
  assert.match(pureSrc, /const MIMO_SID_RE = \/\^ses_\[A-Za-z0-9\._-\]\+\$\//, "MIMO_SID_RE 白名单常量在（bus-watch-pure.mjs）");
  assert.match(src, /mimoSidCompliant\(sid\)|MIMO_SID_RE\.test\(sid\)/, "deliverMimoExec 引用白名单（不合格 sid throw）——引用形态随拆分升级为 mimoSidCompliant 包装判定");
  assert.match(src, /ComSpec \?\? "cmd\.exe"/, "spawn 走 ComSpec 参数数组形态（P1-1 治本）");
  // shell:true 面检：代码行（非注释）零出现——t-0340 栏4 三席同款参数数组纪律，唯一例外已消灭。
  // 左相 t-0351 P2-2 乙案：禁集扩到 execSync（——Windows 经 cmd 执行的「隐式 shell」，结构性锚
  // 原先看不见它；16b1203 曾引入已被甲案 execFileSync 替换，此处防回归）。
  const codeLines = src.split("\n").filter((l) => !/^\s*\/\//.test(l) && !l.trim().startsWith("*"));
  assert.ok(codeLines.every((l) => !/shell:\s*true/.test(l)), "代码行无 shell:true（注释提及历史不计数）");
  assert.ok(codeLines.every((l) => !/\bexecSync\s*\(/.test(l)), "代码行无 execSync（隐式 shell 同禁——用 execFileSync 参数数组形态）");
});
