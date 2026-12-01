// acc-50.watch-enroll.test.ts — 值守覆盖登记 CLI 四锚（t-0365 丙，常政裁「乙＋丙一起」；右相终检补锚）。
// 被测：server/bin/bus.ts watch-enroll 子命令——schema 校验（ide 白名单 #23）＋幂等查重＋原子写＋缺参用法。
// 隔离：AGENT_BUS_HOME=临时目录（bin/bus.ts:19 env 直读），绝不写真 home 清单。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const BUS_TS = path.join(ROOT, "server", "bin", "bus.ts");

function runEnroll(home: string, args: string[]) {
  return spawnSync(process.execPath, [path.join(ROOT, "server", "node_modules", "tsx", "dist", "cli.mjs"), BUS_TS, "watch-enroll", ...args], {
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, AGENT_BUS_HOME: home },
    windowsHide: true,
  });
}
function manifestOf(home: string): { seats: Array<{ ws: string; agent: string; ide: string; timeoutMs?: number }> } {
  return JSON.parse(fs.readFileSync(path.join(home, "hook-state", "watch-seats.json"), "utf8"));
}

const GOOD = ["--ws", "D:/proj/ws-x", "--agent", "kimi-demo", "--ide", "kimi"];

test("acc-50① 成功登记：合法参数写入清单（原子写产物在场）", () => {
  const home = fs.mkdtempSync(path.join(process.env["TEMP"] ?? ".", "enroll-"));
  const r = runEnroll(home, GOOD);
  assert.equal(r.status, 0, `stderr=${r.stderr?.slice(0, 200)}`);
  const doc = manifestOf(home);
  assert.equal(doc.seats.length, 1);
  assert.equal(doc.seats[0].agent, "kimi-demo");
  assert.equal(doc.seats[0].ide, "kimi");
});

test("acc-50② 幂等：同 ws+agent 重复登记→「已在圈」exit 0 且不重复加行", () => {
  const home = fs.mkdtempSync(path.join(process.env["TEMP"] ?? ".", "enroll-"));
  runEnroll(home, GOOD);
  const before = manifestOf(home).seats.length;
  const r = runEnroll(home, GOOD);
  assert.equal(r.status, 0);
  assert.match(r.stdout ?? "", /已在圈/);
  assert.equal(manifestOf(home).seats.length, before, "重复登记不得加行");
});

test("acc-50③ 白名单拒：ide=mimo（池席）→exit 非零＋清单不动（#23 池席不入清单）", () => {
  const home = fs.mkdtempSync(path.join(process.env["TEMP"] ?? ".", "enroll-"));
  const r = runEnroll(home, ["--ws", "D:/proj/ws-x", "--agent", "mimo-demo", "--ide", "mimo"]);
  assert.notEqual(r.status, 0);
  assert.match((r.stderr ?? "") + (r.stdout ?? ""), /白名单/);
  assert.ok(!fs.existsSync(path.join(home, "hook-state", "watch-seats.json")), "拒绝面不得写文件");
});

test("acc-50④ 缺参：无 --ws → exit 非零＋打印用法（不写盘）", () => {
  const home = fs.mkdtempSync(path.join(process.env["TEMP"] ?? ".", "enroll-"));
  const r = runEnroll(home, ["--agent", "kimi-demo", "--ide", "kimi"]);
  assert.notEqual(r.status, 0);
  assert.match((r.stderr ?? "") + (r.stdout ?? ""), /用法/);
  assert.ok(!fs.existsSync(path.join(home, "hook-state", "watch-seats.json")), "缺参面不得写文件");
});
