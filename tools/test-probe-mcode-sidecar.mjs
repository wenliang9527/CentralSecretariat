// test-probe-mcode-sidecar.mjs — sidecar 探针纯函数回归（左相 t-0351 P2-4：探针 78 行零覆盖收口）。
// 先例 test-mimo-exec.mjs（t-0341 同款盲区——「工具测不到自己」第二例）：不起真 HTTP，抽探针源码
// 纯函数注入 mock 断言＋源码面结构性锚（AGENT_BUS_HOME 同源/畸形分支在/无 execSync）。
// 用法：node tools/test-probe-mcode-sidecar.mjs（test-all.mjs 矩阵第十行）
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const PROBE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "probe-mcode-sidecar.mjs");
const src = readFileSync(PROBE, "utf8");

function extract(name) {
  const m = src.match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`));
  if (!m) throw new Error(`probe-mcode-sidecar.mjs 里找不到 function ${name}——签名漂移？`);
  return m[0];
}
const factory = new Function(
  "fs", "MANIFEST",
  `${extract("readSidecarPort")}\nreturn { readSidecarPort };`
);
const pickFactory = new Function(`${extract("pickSession")}\nreturn { pickSession };`);
const { pickSession } = pickFactory();

function portWith(content) {
  const fs = { readFileSync: () => { if (content === null) { const e = new Error("ENOENT"); e.code = "ENOENT"; throw e; } return content; } };
  return factory(fs, "C:/x/mcode-sidecar-manifest.json").readSidecarPort();
}

test("readSidecarPort：合法 manifest → 端口；缺失/坏 JSON/非法 host/port → null（四态全咬）", () => {
  assert.equal(portWith(JSON.stringify({ host: "127.0.0.1", port: 56892 })), 56892, "合法形态读出端口");
  assert.equal(portWith(null), null, "文件不在场 → null");
  assert.equal(portWith("{not json"), null, "坏 JSON → null");
  assert.equal(portWith(JSON.stringify({ host: "0.0.0.0", port: 1234 })), null, "host 非 127.0.0.1 → null（左相 t-0351 §3.2 夹具②）");
  assert.equal(portWith(JSON.stringify({ host: "127.0.0.1", port: 0 })), null, "port 0 非法 → null（夹具③）");
});

test("pickSession：唯一命中/多命中取最近/全局唯一保守采纳/零命中多会话宁可不投", () => {
  const ws = "d:/work/x";
  assert.equal(pickSession([{ session_id: "a", workspace_dir: "D:\\WORK\\X" }], ws).id, "a", "唯一命中（反斜杠归一）");
  const two = [
    { session_id: "old", workspace_dir: "d:/work/x", updated_at: 1 },
    { session_id: "new", workspace_dir: "d:/work/x", updated_at: 9 },
  ];
  assert.equal(pickSession(two, ws).id, "new", "多命中取 updated_at 最大");
  assert.equal(pickSession([{ session_id: "solo", foo: 1 }], ws).id, "solo", "字段未锚＋全局唯一 → 保守采纳");
  assert.equal(pickSession([{ session_id: "a", foo: 1 }, { session_id: "b", foo: 2 }], ws).id, null, "零命中＋全局多个 → null 宁可不投");
});

test("源码面结构性锚：AGENT_BUS_HOME 同源读＋畸形分支在＋无 execSync（t-0351 P2-1/P2-3/P2-2 回归锚）", () => {
  assert.match(src, /process\.env\.AGENT_BUS_HOME/, "HOME 解析读 AGENT_BUS_HOME（与 bus-watch.mjs:78 同源——P2-1）");
  assert.match(src, /fs\.existsSync\(MANIFEST\)/, "port null 时 existsSync 分支在（畸形 manifest ≠ 态0——P2-3）");
  assert.ok(!/\bexecSync\s*\(/.test(src), "探针无 execSync（隐式 shell 同禁——P2-2 同款纪律）");
  assert.ok(!/逐行同源/.test(src) || /readSidecarPort\/sidecarFetch/.test(src), "同源声明函数名实存（P3-2 笔误防回归）");
});

test("产品行为锚：子进程实跑探针——态0 exit 0＋坏 manifest exit 1（左相 t-0352 P2-1：M4 条件取反变异曾绿，exit code 与文案不被断言咬）", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "probe-behavior-"));
  try {
    fsMockMk(tmp);
    const env = { ...process.env, AGENT_BUS_HOME: tmp };
    const r0 = spawnSync(process.execPath, [PROBE], { encoding: "utf8", env, timeout: 15_000 });
    assert.equal(r0.status, 0, "态0（manifest 不在场）exit 0");
    assert.match(r0.stdout ?? "", /不在场/, "态0 文案含「不在场」");
    writeFileSync(path.join(tmp, "hook-state", "mcode-sidecar-manifest.json"), "{not json");
    const r1 = spawnSync(process.execPath, [PROBE], { encoding: "utf8", env, timeout: 15_000 });
    assert.equal(r1.status, 1, "坏 manifest（在场但不可用）必须 exit 1——不得静默降级成态0（P2-3 行为面）");
    assert.match(r1.stdout ?? "", /内容不可用/, "坏 manifest 文案指「内容不可用」");
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

// 子进程夹具脚手架（挂在文件尾，避免污染上方 extract 面）
function fsMockMk(tmp) { mkdirSync(path.join(tmp, "hook-state"), { recursive: true }); }
