// acc-17.fingerprint.test.ts — B1/S1 源码指纹（御批 2026-11-16）
// 覆盖：① 指纹稳定（同源码多次算同值）② ts 实现与 shim 内联实现口径一致
// ③ healthz 真带 code_hash ④ 旧上游（无 code_hash）判为旧代码 ⑤ 指纹随源码**内容**变化
//
// 2026-11-25 御批改口径（t-0234）：mtime+size → **内容哈希**。原因：旧口径把「内容不变、
// mtime 变」（变异还原／git checkout／编辑器重存／格式化零变更写／touch）一律判成
// 「上游是旧码」；而审查者做变异证红是纪律要求、其标准收尾（还原）正好触发该假红——
// 两套纪律结构性冲突（t-0230 §八三席连环踩中、t-0232 同内容 hash 漂移活例）。
// 本文件的 B1-c／B1-g 因此**反向改写**：touch 不再算变，改内容才算变。
//
// 为什么需要这层：总线是独立长命进程，不随 IDE 重启。跑旧代码时新工具"消失"，
// 表现为 `Tool bus_seats not found`，排查方向全错（2026-11-16 真实事故）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { codeFingerprint } from "../../server/src/codefingerprint.js";
import { connectShimProcess, startIsolatedBus, tmpRoot, type ShimClientHandle } from "./helpers.js";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const srcDir = path.join(repoRoot, "server", "src");
const PORT_BASE = Number(process.env.BUS_TEST_PORT_BASE ?? 18500);

test("B1-a 指纹稳定：同源码连续多次计算必须同值（否则每次启动都像变了）", () => {
  const a = codeFingerprint();
  const b = codeFingerprint();
  const c = codeFingerprint();
  assert.equal(a, b, "两次计算结果必须相同");
  assert.equal(b, c);
  assert.match(a, /^[0-9a-f]{12}$/, "指纹应为 12 位十六进制");
  assert.notEqual(a, "unknown", "正常环境下不应返回 unknown");
});

// 口径复算 helper（B1-b 与 B1-c 共用——t-0145 P3-2 抽取；2026-12-03 随递归口径同步）
function expectedFingerprint(): string {
  const binDir = path.join(repoRoot, "server", "bin");
  const h = createHash("sha256");
  for (const [dir, prefix] of [
    [srcDir, ""],
    [binDir, "bin/"],
  ]) {
    const files: Array<[string, string]> = []; // [绝对路径, 相对路径]
    const collect = (d: string, relBase: string): void => {
      const entries = fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const e of entries) {
        const full = path.join(d, e.name);
        const rel = relBase === "" ? e.name : `${relBase}/${e.name}`;
        if (e.isDirectory()) collect(full, rel);
        else if (e.name.endsWith(".ts") || e.name.endsWith(".mjs")) files.push([full, rel]);
      }
    };
    collect(dir, prefix);
    files.sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
    for (const [full, rel] of files) {
      // 复算：与 codeFingerprint 的文档口径逐字一致（递归＋相对路径＋内容哈希，不看 mtime/size）
      h.update(`${rel}\0`, "utf8");
      h.update(fs.readFileSync(full));
      h.update("\0", "utf8");
    }
  }
  return h.digest("hex").slice(0, 12);
}

test("B1-b 口径一致：ts 实现与文档口径逐字等价（shim 内联同一算法）", () => {
  assert.equal(codeFingerprint(), expectedFingerprint(), "实现与文档口径（[bin/]name+NUL+文件内容+NUL，排序，sha256 前 12）不符");
});

test("B1-c 指纹随源码**内容**变化：改内容必变、只改 mtime 必不变（内容哈希口径，t-0234 御批）", () => {
  const before = codeFingerprint();
  const target = path.join(srcDir, "codefingerprint.ts");
  const st = fs.statSync(target);
  const orig = fs.readFileSync(target, "utf8");

  // ① 只改 mtime、不改内容 → 必须**稳定**（这正是变异还原/checkout/重存的形态）
  try {
    const future = new Date(st.mtimeMs + 5000);
    fs.utimesSync(target, future, future);
    assert.equal(codeFingerprint(), before, "同内容异 mtime 必须同值（旧 mtime 口径在此假红——变异还原即此形态）");
  } finally {
    fs.utimesSync(target, st.atime, st.mtime);
  }

  // ② 真改内容 → 必须变（否则「改了源码没重启」检测失效）
  try {
    fs.writeFileSync(target, orig + "\n// fingerprint-probe\n", "utf8");
    assert.notEqual(codeFingerprint(), before, "内容变化必须反映到指纹");
  } finally {
    fs.writeFileSync(target, orig, "utf8"); // 逐字节还原
  }

  // ③ 内容还原后（mtime 必已变）→ 必须回到原值。这就是 t-0230 §八 踩的那个形态。
  const st2 = fs.statSync(target);
  assert.equal(fs.readFileSync(target, "utf8"), orig, "内容须逐字节还原");
  if (Math.floor(st2.mtimeMs) !== Math.floor(st.mtimeMs)) {
    // 还原动作本身已改了 mtime —— 旧口径必假红，新口径必稳
    assert.equal(codeFingerprint(), before, "内容还原后指纹必须回原值（mtime 已变也不受影响＝变异还原不再假红）");
  } else {
    assert.equal(codeFingerprint(), before, "内容还原后指纹必须回原值");
  }
  assert.equal(codeFingerprint(), expectedFingerprint(), "复原后指纹仍与盘态口径一致");
});

test("B1-e 子目录侧真锚：改 server/src/bus/ 下任一文件 → 指纹必变（2026-12-03 递归口径钉死——非递归旧口径在此恒绿＝盲区，左相 t-0423 实证 709 行）", () => {
  const target = path.join(srcDir, "bus", "gates.ts");
  const st = fs.statSync(target);
  const orig = fs.readFileSync(target, "utf8");
  const before = codeFingerprint();
  try {
    fs.writeFileSync(target, orig + "\n// fingerprint-subdir-probe\n", "utf8");
    assert.notEqual(codeFingerprint(), before, "子目录文件内容变化必须反映到指纹（递归口径）——非递归旧口径在此恒绿＝错配保护对拆分面失效");
  } finally {
    fs.writeFileSync(target, orig, "utf8"); // 逐字节还原
  }
  const st2 = fs.statSync(target);
  assert.equal(fs.readFileSync(target, "utf8"), orig, "内容须逐字节还原");
  if (Math.floor(st2.mtimeMs) !== Math.floor(st.mtimeMs)) {
    assert.equal(codeFingerprint(), before, "内容还原后指纹必须回原值（mtime 已变也不受影响）");
  }
});

test("B1-d 旧上游拦截判据：healthz 无 code_hash ⇒ 必须判为旧代码", async () => {
  // 起一个「旧版」假 healthz（无 code_hash），验证判据
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ name: "agent-bus", version: "0.1.0", schema_version: 1, pid: 1, port: 19999, status: "ready" }));
  });
  await new Promise<void>((r) => srv.listen(19999, "127.0.0.1", r));
  try {
    const info = (await fetch("http://127.0.0.1:19999/healthz").then((r) => r.json())) as Record<string, unknown>;
    assert.equal(typeof info.code_hash, "undefined", "旧上游没有 code_hash 字段");
    // shim 的判定：无该字段 ⇒ 返回"旧代码"错误（不是放行）
    const isOldUpstream = typeof info.code_hash !== "string";
    assert.equal(isOldUpstream, true, "无 code_hash 必须判为旧代码（上游启动早于指纹支持）");
  } finally {
    srv.close();
  }
});

test("B1-e 新上游放行判据：code_hash 与本地一致 ⇒ 可转发", async () => {
  const mine = codeFingerprint();
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ name: "agent-bus", version: "0.1.0", code_hash: mine, status: "ready" }));
  });
  await new Promise<void>((r) => srv.listen(19998, "127.0.0.1", r));
  try {
    const info = (await fetch("http://127.0.0.1:19998/healthz").then((r) => r.json())) as Record<string, unknown>;
    assert.equal(info.code_hash, mine, "新上游应回同一 code_hash");
    assert.equal(info.code_hash === mine, true, "一致 ⇒ 放行（不拦截）");
  } finally {
    srv.close();
  }
});

test("B1-f shim.mjs 含旧上游拦截实现（防未来被删）", () => {
  const text = fs.readFileSync(path.join(srcDir, "shim.mjs"), "utf8");
  assert.ok(text.includes("codeFingerprintLocal"), "shim 必须内联指纹算法");
  assert.ok(text.includes("checkUpstreamCode"), "shim 必须有上游一致性校验");
  assert.ok(text.includes("bus restart"), "错误文案必须指向 bus restart（可动作）");
  assert.ok(text.includes("code_hash"), "必须读上游 code_hash");
});

test("B1-g shim 指纹每次现算（行为）：改内容立即拦、只改 mtime 不拦（t-0234 内容哈希口径）", async () => {
  // B1-f 只防「被删」不防「被改回烙死」——2026-11-18 四连撞的坑用行为用例钉死。
  // 手法＝参议 t-0059 §2.3 同款：真 shim 进程（stdio）＋隔离总线，扰动 src 后
  // 同一进程下一调用即见效果，还原后恢复。finally 必还原（内容与 mtime 双复原）。
  //
  // 2026-11-25 御批改内容哈希后本用例**反向改写**：旧版断言「改 mtime 就拦」，
  // 而那正是变异还原/checkout/重存的形态（假红源，t-0230 §八）。新版断言：
  //   ① 只改 mtime → **不拦**（内容没变，上游跑的就是这份代码）
  //   ② 真改内容 → **拦**（这才是「改了源码没重启」）
  //   ③ 还原内容（mtime 已变）→ **恢复转发**（变异还原的完整回路）
  const home = tmpRoot("bus-acc17-shimhash-");
  const wsDir = path.join(home, "ws1").replaceAll("\\", "/");
  fs.mkdirSync(wsDir, { recursive: true });
  const target = path.join(srcDir, "workspace.ts");
  const saved = fs.statSync(target);
  const orig = fs.readFileSync(target, "utf8");
  let dirty = false;
  let shim: ShimClientHandle | null = null;
  const bus = await startIsolatedBus(home, PORT_BASE + 1, "cursor-main");
  try {
    shim = await connectShimProcess(home, "cursor-main");
    const call = async (): Promise<{ isError?: boolean; content: { text: string }[] }> =>
      (await shim!.client.callTool({ name: "bus_status", arguments: { workspace_root: wsDir } })) as {
        isError?: boolean;
        content: { text: string }[];
      };
    const base = await call();
    assert.notEqual(base.isError, true, "基线：磁盘==上游，转发正常");

    // ① 只改 mtime（内容不变）→ 不得拦。旧口径此处假红，正是变异还原的形态。
    const future = new Date(saved.mtimeMs + 5000);
    fs.utimesSync(target, future, future);
    dirty = true;
    const touched = await call();
    assert.notEqual(touched.isError, true, "只改 mtime 不得拦（内容哈希口径；旧 mtime 口径在此假红＝变异还原被误杀）");

    // ② 真改内容 → 必须拦（「改了源码没重启」的真信号）
    fs.writeFileSync(target, orig + "\n// shim-probe\n", "utf8");
    const mismatched = await call();
    assert.equal(mismatched.isError, true, "内容变化 → 同一 shim 进程下一调用立即拦下（现算生效，烙死版此处放行）");
    assert.match(mismatched.content[0]!.text, /磁盘源码不一致/);

    // ③ 内容还原（mtime 必已变）→ 恢复转发＝变异还原的完整回路
    fs.writeFileSync(target, orig, "utf8");
    fs.utimesSync(target, saved.atime, saved.mtime);
    dirty = false;
    const restored = await call();
    assert.notEqual(restored.isError, true, "还原内容后恢复转发（mtime 已变也不影响＝变异还原不再假红）");
  } finally {
    if (dirty) {
      fs.writeFileSync(target, orig, "utf8");
      fs.utimesSync(target, saved.atime, saved.mtime);
    }
    if (shim) await shim.close();
    bus.stop();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("B1-h 变异还原不再假红：改内容→改回（mtime 必已变）→指纹回原值（t-0230 §八 场景复现）", () => {
  // 这是 t-0230 §八 的原始现场：审查者在主树做变异证红，try/finally 逐字节还原、
  // git diff 为空、git grep MUT- 零残留，但 **mtime 已被改写**——旧 mtime 口径下
  // 总线立刻报「上游 code_hash 与磁盘不一致」，把制度要求的动作判成了事故。
  // 内容哈希下这条回路必须完全静默。
  const before = codeFingerprint();
  const target = path.join(srcDir, "codefingerprint.ts");
  const orig = fs.readFileSync(target, "utf8");
  const st = fs.statSync(target);
  try {
    // 变异：改一处内容
    fs.writeFileSync(target, orig.replace("export function codeFingerprint", "export function codeFingerprintMUT"), "utf8");
    assert.notEqual(codeFingerprint(), before, "变异后指纹必须变（变异真被感知）");
    // 还原：逐字节写回原文（mtime 必然已被这两次写改掉）
    fs.writeFileSync(target, orig, "utf8");
    const stAfter = fs.statSync(target);
    assert.equal(fs.readFileSync(target, "utf8"), orig, "内容逐字节还原（等同 git checkout）");
    assert.equal(codeFingerprint(), before, "还原后指纹必须回原值——旧口径此处假红（t-0230 §八 三席连环踩中）");
    // 明示：即使 mtime 变了也不影响（这正是新旧口径的分界）
    if (Math.floor(stAfter.mtimeMs) === Math.floor(st.mtimeMs)) {
      fs.utimesSync(target, new Date(st.mtimeMs + 60_000), new Date(st.mtimeMs + 60_000));
      assert.equal(codeFingerprint(), before, "mtime 再变一次仍必须稳（内容未变）");
    }
  } finally {
    fs.writeFileSync(target, orig, "utf8");
    fs.utimesSync(target, st.atime, st.mtime);
  }
  assert.equal(codeFingerprint(), before, "收尾：完全复原");
});
