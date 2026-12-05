// acc-66 — DX-04：token 日志脱敏、HTTP snippet 明文可用、tokens.json 0600。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { writeJsonAtomic } from "../../server/src/store/base.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const serverDir = path.join(repoRoot, "server");
const tsx = path.join(serverDir, "node_modules", "tsx", "dist", "cli.mjs");
const bus = path.join(serverDir, "bin", "bus.ts");

function init(home: string, extra: string[] = []): string {
  return execFileSync(process.execPath, [tsx, bus, "init", "--ide", "cursor", "--name", "bus-cursor", ...extra], {
    env: { ...process.env, AGENT_BUS_HOME: home }, encoding: "utf8",
  });
}
function tokenOf(home: string): string {
  const doc = JSON.parse(fs.readFileSync(path.join(home, "tokens.json"), "utf8"));
  return doc.tokens["cursor:bus-cursor"].token;
}

test("acc-66① 默认 snippet 保留明文，日志行脱敏", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc66-"));
  try {
    const out = init(home);
    const token = tokenOf(home);
    assert.ok(out.includes(token), "HTTP snippet 必须保留可复制明文");
    const logLine = out.split("\n").find((l) => l.startsWith("[agent-bus] token="));
    assert.ok(logLine);
    assert.ok(!logLine.includes(token), "token 日志行不得泄漏完整值");
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test("acc-66② --mask-token 只脱敏展示", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc66-"));
  try {
    const out = init(home, ["--mask-token"]);
    const token = tokenOf(home);
    assert.ok(!out.includes(token));
    assert.match(out, /token=[a-f0-9]{4}…[a-f0-9]{4}（64 位）/);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test("acc-66③ --write 始终写完整片段，POSIX 权限 0600", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc66-"));
  try {
    const file = path.join(home, "mcp.json");
    init(home, ["--mask-token", "--write", file]);
    const token = tokenOf(home);
    assert.ok(fs.readFileSync(file, "utf8").includes(token));
    if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test("acc-66④ writeJsonAtomic 可选 mode 只影响目标文件", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc66-mode-"));
  try {
    const secret = path.join(dir, "secret.json");
    const normal = path.join(dir, "normal.json");
    writeJsonAtomic(secret, { a: 1 }, 0o600);
    writeJsonAtomic(normal, { a: 1 });
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(secret).mode & 0o777, 0o600);
      assert.notEqual(fs.statSync(normal).mode & 0o777, 0o600);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
