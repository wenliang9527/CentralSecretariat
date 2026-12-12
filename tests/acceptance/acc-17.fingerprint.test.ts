// acc-17.fingerprint.test.ts — B1/S1 源码指纹（御批 2026-11-16）
// 覆盖：① 指纹稳定（同源码多次算同值）② ts 实现与 shim 内联实现口径一致
// ③ healthz 真带 code_hash/src_hash/bin_hash ④ 旧上游判为旧代码 ⑤ 指纹随源码内容变化；bin-only 错配不阻断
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
import { codeFingerprint, codeFingerprints } from "../../server/src/codefingerprint.js";
import {
  connectShimProcess,
  rmSyncRobust,
  startIsolatedBus,
  tmpRoot,
  type ShimClientHandle,
} from "./helpers.js";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const serverDir = path.join(repoRoot, "server");
const srcDir = path.join(serverDir, "src");
const PORT_BASE = Number(process.env.BUS_TEST_PORT_BASE ?? 18500);
const FAKE_OLD_PORT = PORT_BASE + 90;
const FAKE_NEW_PORT = PORT_BASE + 91;

/** 在系统临时目录建源码副本，并用 junction/symlink 复用真实 node_modules；测试结束后删除。 */
function makeTempServer(): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc17-src-"));
  fs.cpSync(srcDir, path.join(tmp, "src"), { recursive: true });
  fs.cpSync(path.join(serverDir, "bin"), path.join(tmp, "bin"), { recursive: true });
  fs.symlinkSync(
    path.join(serverDir, "node_modules"),
    path.join(tmp, "node_modules"),
    process.platform === "win32" ? "junction" : "dir",
  );
  return tmp;
}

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
function expectedFingerprint(serverRoot = serverDir): string {
  const srcRoot = path.join(serverRoot, "src");
  const binDir = path.join(serverRoot, "bin");
  const h = createHash("sha256");
  for (const [dir, prefix] of [
    [srcRoot, ""],
    [binDir, "bin/"],
  ]) {
    const files: Array<[string, string]> = []; // [绝对路径, 相对路径]
    const collect = (d: string, relBase: string): void => {
      const entries = fs
        .readdirSync(d, { withFileTypes: true })
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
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
  assert.equal(
    codeFingerprint(),
    expectedFingerprint(),
    "实现与文档口径（[bin/]name+NUL+文件内容+NUL，排序，sha256 前 12）不符",
  );
});

test("B1-b2 src/bin 指纹分离：bin 改动不影响 src 主指纹", () => {
  const tempServer = makeTempServer();
  try {
    const before = codeFingerprints(tempServer);
    const target = path.join(tempServer, "bin", "bus.ts");
    const orig = fs.readFileSync(target, "utf8");
    try {
      fs.writeFileSync(target, orig + "\n// bin-fingerprint-probe\n", "utf8");
      const after = codeFingerprints(tempServer);
      assert.equal(after.src, before.src, "bin 改动不得改变 src 主指纹");
      assert.notEqual(after.bin, before.bin, "bin 改动必须反映到 bin 辅助指纹");
      assert.notEqual(after.combined, before.combined, "combined 历史口径仍应变化");
    } finally {
      fs.writeFileSync(target, orig, "utf8");
    }
  } finally {
    fs.rmSync(tempServer, { recursive: true, force: true });
  }
});

test("B1-c 指纹随源码**内容**变化：改内容必变、只改 mtime 必不变（内容哈希口径，t-0234 御批）", () => {
  const tempServer = makeTempServer();
  try {
    const before = codeFingerprint(tempServer);
    const target = path.join(tempServer, "src", "codefingerprint.ts");
    const st = fs.statSync(target);
    const orig = fs.readFileSync(target, "utf8");

    // ① 只改 mtime、不改内容 → 必须**稳定**
    try {
      const future = new Date(st.mtimeMs + 5000);
      fs.utimesSync(target, future, future);
      assert.equal(codeFingerprint(tempServer), before, "同内容异 mtime 必须同值");
    } finally {
      fs.utimesSync(target, st.atime, st.mtime);
    }

    // ② 真改内容 → 必须变
    try {
      fs.writeFileSync(target, orig + "\n// fingerprint-probe\n", "utf8");
      assert.notEqual(codeFingerprint(tempServer), before, "内容变化必须反映到指纹");
    } finally {
      fs.writeFileSync(target, orig, "utf8");
    }

    // ③ 内容还原后 → 回到原值
    assert.equal(fs.readFileSync(target, "utf8"), orig, "内容须逐字节还原");
    assert.equal(codeFingerprint(tempServer), before, "内容还原后指纹必须回原值");
    assert.equal(codeFingerprint(tempServer), expectedFingerprint(tempServer), "复原后指纹仍与盘态口径一致");
  } finally {
    fs.rmSync(tempServer, { recursive: true, force: true });
  }
});

test("B1-e 子目录侧真锚：改 server/src/bus/ 下任一文件 → 指纹必变（2026-12-03 递归口径钉死——非递归旧口径在此恒绿＝盲区，左相 t-0423 实证 709 行）", () => {
  const tempServer = makeTempServer();
  try {
    const target = path.join(tempServer, "src", "bus", "gates.ts");
    const orig = fs.readFileSync(target, "utf8");
    const before = codeFingerprint(tempServer);
    try {
      fs.writeFileSync(target, orig + "\n// fingerprint-subdir-probe\n", "utf8");
      assert.notEqual(codeFingerprint(tempServer), before, "子目录文件内容变化必须反映到指纹（递归口径）");
    } finally {
      fs.writeFileSync(target, orig, "utf8");
    }
    assert.equal(fs.readFileSync(target, "utf8"), orig, "内容须逐字节还原");
    assert.equal(codeFingerprint(tempServer), before, "内容还原后指纹必须回原值");
  } finally {
    fs.rmSync(tempServer, { recursive: true, force: true });
  }
});

test("B1-d 旧上游拦截判据：healthz 无 code_hash ⇒ 必须判为旧代码", async () => {
  // 起一个「旧版」假 healthz（无 code_hash），验证判据
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        name: "agent-bus",
        version: "0.1.0",
        schema_version: 1,
        pid: 1,
        port: FAKE_OLD_PORT,
        status: "ready",
      }),
    );
  });
  await new Promise<void>((r) => srv.listen(FAKE_OLD_PORT, "127.0.0.1", r));
  try {
    const info = (await fetch(`http://127.0.0.1:${FAKE_OLD_PORT}/healthz`).then((r) => r.json())) as Record<
      string,
      unknown
    >;
    assert.equal(typeof info.code_hash, "undefined", "旧上游没有 code_hash 字段");
    // shim 的判定：无该字段 ⇒ 返回"旧代码"错误（不是放行）
    const isOldUpstream = typeof info.code_hash !== "string";
    assert.equal(isOldUpstream, true, "无 code_hash 必须判为旧代码（上游启动早于指纹支持）");
  } finally {
    srv.close();
  }
});

test("B1-e2 新上游放行判据：code_hash 与本地一致 ⇒ 可转发", async () => {
  const mine = codeFingerprint();
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ name: "agent-bus", version: "0.1.0", code_hash: mine, status: "ready" }));
  });
  await new Promise<void>((r) => srv.listen(FAKE_NEW_PORT, "127.0.0.1", r));
  try {
    const info = (await fetch(`http://127.0.0.1:${FAKE_NEW_PORT}/healthz`).then((r) => r.json())) as Record<
      string,
      unknown
    >;
    assert.equal(info.code_hash, mine, "新上游应回同一 code_hash");
    assert.equal(info.code_hash === mine, true, "一致 ⇒ 放行（不拦截）");
  } finally {
    srv.close();
  }
});

test("B1-f shim.mjs 含旧上游拦截实现（防未来被删）", () => {
  const text = fs.readFileSync(path.join(srcDir, "shim.mjs"), "utf8");
  assert.ok(text.includes("codeFingerprintsLocal"), "shim 必须内联 src/bin 指纹算法");
  assert.ok(text.includes("checkUpstreamCode"), "shim 必须有上游一致性校验");
  assert.ok(text.includes("bus restart"), "错误文案必须指向 bus restart（可动作）");
  assert.ok(text.includes("code_hash"), "必须读上游 code_hash");
  assert.ok(text.includes("src_hash"), "必须优先读上游 src_hash");
  assert.ok(text.includes("bin_hash"), "必须读取 bin_hash 并只提示不阻断");
});

test("B1-g shim 指纹每次现算（行为）：改内容立即拦、只改 mtime 不拦（t-0234 内容哈希口径）", async () => {
  // 真 shim＋真隔离总线，但源码扰动只落在临时副本，绝不写主树 server/src。
  const home = tmpRoot("bus-acc17-shimhash-");
  const tempServer = makeTempServer();
  const wsDir = path.join(home, "ws1").replaceAll("\\", "/");
  fs.mkdirSync(wsDir, { recursive: true });
  const target = path.join(tempServer, "src", "workspace.ts");
  const saved = fs.statSync(target);
  const orig = fs.readFileSync(target, "utf8");
  let dirty = false;
  let shim: ShimClientHandle | null = null;
  const bus = await startIsolatedBus(home, PORT_BASE + 1, "cursor-main");
  try {
    shim = await connectShimProcess(home, "cursor-main", path.join(tempServer, "src", "shim.mjs"));
    const call = async (): Promise<{ isError?: boolean; content: { text: string }[] }> =>
      (await shim!.client.callTool({ name: "bus_status", arguments: { workspace_root: wsDir } })) as {
        isError?: boolean;
        content: { text: string }[];
      };
    const base = await call();
    assert.notEqual(base.isError, true, "基线：临时源码==真实上游，转发正常");

    const future = new Date(saved.mtimeMs + 5000);
    fs.utimesSync(target, future, future);
    dirty = true;
    const touched = await call();
    assert.notEqual(touched.isError, true, "只改 mtime 不得拦（内容哈希口径）");

    // bin-only 错配只提示不阻断：CLI 文案/入口变化不应让全席工具调用失效。
    const binTarget = path.join(tempServer, "bin", "bus.ts");
    const binOrig = fs.readFileSync(binTarget, "utf8");
    try {
      fs.writeFileSync(binTarget, binOrig + "\n// bin-only-probe\n", "utf8");
      const binOnly = await call();
      assert.notEqual(binOnly.isError, true, "bin 指纹不一致只提示，不阻断工具转发");
    } finally {
      fs.writeFileSync(binTarget, binOrig, "utf8");
    }

    fs.writeFileSync(target, orig + "\n// shim-probe\n", "utf8");
    const mismatched = await call();
    assert.equal(mismatched.isError, true, "临时源码内容变化 → 同一 shim 进程下一调用立即拦下");
    assert.match(
      mismatched.content[0]!.text,
      /总线代码指纹不一致/,
      "错配必须用分型前缀（12-09 晚笔 2：不再挂「总线启动中」误导前缀）",
    );
    assert.match(mismatched.content[0]!.text, /不是同一份/, "错配文案新形状（「磁盘源码不一致」旧形状已改）");

    fs.writeFileSync(target, orig, "utf8");
    fs.utimesSync(target, saved.atime, saved.mtime);
    dirty = false;
    const restored = await call();
    assert.notEqual(restored.isError, true, "还原内容后恢复转发");

    // ④ 再次错配必须重新提示：匹配轮要清空一次性缓存，不能同一旧上游永久放行。
    fs.writeFileSync(target, orig + "\n// shim-probe-again\n", "utf8");
    dirty = true;
    const mismatchedAgain = await call();
    assert.equal(mismatchedAgain.isError, true, "错配→匹配→再次错配必须重新阻断");
    assert.match(mismatchedAgain.content[0]!.text, /总线代码指纹不一致/);
    fs.writeFileSync(target, orig, "utf8");
    fs.utimesSync(target, saved.atime, saved.mtime);
    dirty = false;
  } finally {
    if (dirty) {
      fs.writeFileSync(target, orig, "utf8");
      fs.utimesSync(target, saved.atime, saved.mtime);
    }
    if (shim) await shim.close();
    bus.stop();
    // SIGKILL 后子进程临终写盘可恰落 rm 扫描窗（12-09 CI ubuntu ENOTEMPTY 实锚）——抗竞态删
    await rmSyncRobust(tempServer);
    await rmSyncRobust(home);
  }
});

test("B1-h 变异还原不再假红：改内容→改回（mtime 必已变）→指纹回原值（t-0230 §八 场景复现）", () => {
  const tempServer = makeTempServer();
  try {
    const before = codeFingerprint(tempServer);
    const target = path.join(tempServer, "src", "codefingerprint.ts");
    const orig = fs.readFileSync(target, "utf8");
    const st = fs.statSync(target);
    try {
      fs.writeFileSync(
        target,
        orig.replace("export function codeFingerprint", "export function codeFingerprintMUT"),
        "utf8",
      );
      assert.notEqual(codeFingerprint(tempServer), before, "变异后指纹必须变（变异真被感知）");
      fs.writeFileSync(target, orig, "utf8");
      const stAfter = fs.statSync(target);
      assert.equal(fs.readFileSync(target, "utf8"), orig, "内容逐字节还原（等同 git checkout）");
      assert.equal(codeFingerprint(tempServer), before, "还原后指纹必须回原值——旧口径此处假红");
      if (Math.floor(stAfter.mtimeMs) === Math.floor(st.mtimeMs)) {
        fs.utimesSync(target, new Date(st.mtimeMs + 60_000), new Date(st.mtimeMs + 60_000));
        assert.equal(codeFingerprint(tempServer), before, "mtime 再变一次仍必须稳（内容未变）");
      }
    } finally {
      fs.writeFileSync(target, orig, "utf8");
      fs.utimesSync(target, st.atime, st.mtime);
    }
    assert.equal(codeFingerprint(tempServer), before, "收尾：完全复原");
  } finally {
    fs.rmSync(tempServer, { recursive: true, force: true });
  }
});

// ---- 12-09 晚 DSH 插件批：指纹域统一（build-info 烙值）＋shim 双面兼容 ----
// 真根因：bundled 上游曾报 dist 产物集 hash，源码态 shim 现算 src 面——两域结构性永不交汇
// （bundle 字节≠src 字节），叠加「同一错配只报一次」＝每个 shim 进程第一调必红（左相每重开
// 会话点卯第一调必红的「总线错误反复」）。治本＝build 落盘 dist/build-info.json 烙 build 时
// src 指纹，bundled 进程报烙值；shim 双面比对任一命中放行。

test("B1-i bundled 烙值语义：报出的 src_hash＝build-info 烙值（build 时 src 状态，非 dist 产物集 hash）", () => {
  const tempServer = makeTempServer();
  try {
    fs.mkdirSync(path.join(tempServer, "dist"), { recursive: true });
    fs.writeFileSync(
      path.join(tempServer, "dist", "build-info.json"),
      JSON.stringify({ src_hash: "baadf00d1234", built_at: "2026-12-09T00:00:00Z" }),
      "utf8",
    );
    const fp = codeFingerprints(tempServer, true);
    assert.equal(fp.src, "baadf00d1234", "bundled 进程必须报烙值＝「进程跑的码对应的 src 状态」");
  } finally {
    fs.rmSync(tempServer, { recursive: true, force: true });
  }
});

test("B1-j bundled 陈旧 build：烙值≠磁盘现算 src ⇒ 报陈旧烙值（shim 拦截方向正确——旧码被照亮）", () => {
  const tempServer = makeTempServer();
  try {
    fs.mkdirSync(path.join(tempServer, "dist"), { recursive: true });
    fs.writeFileSync(
      path.join(tempServer, "dist", "build-info.json"),
      JSON.stringify({ src_hash: "dead0000beef", built_at: "2026-12-01T00:00:00Z" }),
      "utf8",
    );
    const bundledFp = codeFingerprints(tempServer, true);
    const diskSrc = codeFingerprints(tempServer).src; // 非 bundled＝src 面现算
    assert.equal(bundledFp.src, "dead0000beef", "陈旧烙值原样报出（不静默漂移到现算值）");
    assert.notEqual(bundledFp.src, diskSrc, "陈旧 build 的 src_hash ≠ 磁盘 src ⇒ shim 必拦（旧码不再漏网）");
  } finally {
    fs.rmSync(tempServer, { recursive: true, force: true });
  }
});

test("B1-k bundled 旧 dist 无烙值 ⇒ fallback 现算 dist 产物集（12-09 前行为，shim 双面兼容）", () => {
  const tempServer = makeTempServer();
  try {
    fs.mkdirSync(path.join(tempServer, "dist"), { recursive: true });
    fs.writeFileSync(path.join(tempServer, "dist", "bus.mjs"), "console.log('bundle');\n", "utf8");
    const fp = codeFingerprints(tempServer, true);
    const h = createHash("sha256");
    h.update("bus.mjs\0", "utf8");
    h.update(fs.readFileSync(path.join(tempServer, "dist", "bus.mjs")));
    h.update("\0", "utf8");
    assert.equal(fp.src, h.digest("hex").slice(0, 12), "无烙值旧 dist 回落 dist 面（旧行为）");
  } finally {
    fs.rmSync(tempServer, { recursive: true, force: true });
  }
});

test("B1-n bundled＋烙值＋无 src（发布包形态）⇒ 回退 dist 面且不落 unknown（12-12 P0 真因锚）", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc17-distonly-"));
  try {
    // 发布包只带 dist/（无 src/）——旧实现在此 readdirSync 抛 ENOENT → 指纹落 unknown →
    // shim 与上游永远失配（每个新会话首调必红）。本用例钉死回退 dist 面的行为。
    fs.mkdirSync(path.join(tmp, "dist"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "bin"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "dist", "bus.mjs"), "console.log('bundle');\n", "utf8");
    fs.writeFileSync(
      path.join(tmp, "dist", "build-info.json"),
      JSON.stringify({ src_hash: "77341bbaccf7", built_at: "2026-12-11T00:00:00Z" }),
      "utf8",
    );
    const fp = codeFingerprints(tmp, true);
    assert.notEqual(fp.src, "unknown", "发布包（无 src/）不得落 unknown——旧实现抛异常即此病");
    const h = createHash("sha256");
    h.update("bus.mjs\0", "utf8");
    h.update(fs.readFileSync(path.join(tmp, "dist", "bus.mjs")));
    h.update("\0", "utf8");
    assert.equal(fp.src, h.digest("hex").slice(0, 12), "无 src 可算 → 回退 dist 产物集哈希（与 shim 的 dist 面同域）");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("B1-m shim 三面比对与文案分型在场＋build 烙值落盘在场（防未来被删）", () => {
  const shimText = fs.readFileSync(path.join(srcDir, "shim.mjs"), "utf8");
  assert.ok(
    shimText.includes("upSrcHash === mine.src") &&
      shimText.includes("mine.dist !== null && upSrcHash === mine.dist") &&
      shimText.includes("mine.stamp !== null && upSrcHash === mine.stamp"),
    "shim 必须三面比对（src 面＋dist 兼容面＋bundled 烙值面任一命中）",
  );
  assert.ok(shimText.includes("总线代码指纹不一致"), "错配必须用分型前缀（不再挂「总线启动中/未运行」）");
  assert.ok(
    shimText.includes("npm --prefix"),
    "源码态错配文案必须给可执行 restart 命令（npm --prefix <serverDir> 形态）",
  );
  assert.ok(shimText.includes("bus setup --ide"), "错配文案必须含 shim 陈旧自愈路径");
  assert.ok(
    shimText.includes("本机总线可能仍在运行旧版本"),
    "发布态（bundled）文案必须给终端用户路径（bus restart），不带内部值守话术",
  );
  const buildText = fs.readFileSync(path.join(serverDir, "scripts", "build.mjs"), "utf8");
  assert.ok(buildText.includes("build-info.json"), "build 必须落盘烙值（bundled 指纹域统一的前提）");
});
