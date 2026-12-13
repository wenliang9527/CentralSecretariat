// release-candidate 回归：校验和、SPDX SBOM 形状、dist 新鲜度闸。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { sha256File, makeSbom, publicManifest, distDrift } from "./release-candidate.mjs";

test("release-candidate① sha256File 稳定且随内容变化", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "release-hash-"));
  try {
    const file = path.join(tmp, "a.txt");
    fs.writeFileSync(file, "alpha");
    const a = sha256File(file);
    assert.match(a, /^[a-f0-9]{64}$/);
    assert.equal(sha256File(file), a);
    fs.writeFileSync(file, "beta");
    assert.notEqual(sha256File(file), a);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("release-candidate② 发布清单移除 private 且不改源对象", () => {
  const source = { name: "agent-bus", version: "0.1.0", private: true };
  const pub = publicManifest(source);
  assert.equal(pub.private, undefined);
  assert.equal(source.private, true);
  assert.equal(pub.name, "agent-bus");
});

test("release-candidate③ SBOM 含根包与 lockfile 依赖", () => {
  const pkg = { name: "agent-bus", version: "0.1.0", license: "MIT", dependencies: { zod: "^4.2.0" } };
  const lock = {
    packages: {
      "": { name: "agent-bus", version: "0.1.0", license: "MIT" },
      "node_modules/zod": { version: "4.2.0", license: "MIT" },
    },
  };
  const sbom = makeSbom({ pkg, lock, files: [{ path: "dist/bus.mjs", sha256: "a".repeat(64) }], created: "2026-12-05T00:00:00.000Z" });
  assert.equal(sbom.spdxVersion, "SPDX-2.3");
  assert.equal(sbom.name, "agent-bus@0.1.0");
  assert.ok(sbom.packages.some((p) => p.name === "agent-bus"));
  assert.ok(sbom.packages.some((p) => p.name === "zod" && p.versionInfo === "4.2.0"));
  assert.equal(sbom.files[0].fileName, "dist/bus.mjs");
});

test("release-candidate④ distDrift：代码/模板/插件漂移、缺失、多余、烙值变都要报；built_at 与 *.map 不算", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "release-drift-"));
  try {
    const fresh = path.join(tmp, "fresh");
    const stale = path.join(tmp, "stale");
    const put = (dir, rel, data) => {
      const p = path.join(dir, rel);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, data);
    };
    put(fresh, "build-info.json", '{"src_hash":"abc","built_at":"2026-12-13T00:00:00.000Z"}');
    put(fresh, "bus.mjs", "code-v2");
    put(fresh, "bus.mjs.map", '{"sources":["../../server/src/a.ts"]}');
    put(fresh, "shim.mjs", "shim");
    put(fresh, "templates/skill-body.md", "body-v2");
    put(fresh, "plugins/p/src/a.js", "plugin-v2");
    // 逐字节一致（仅 built_at 与 map 的相对路径不同）＝放行
    put(stale, "build-info.json", '{"src_hash":"abc","built_at":"2026-12-13T09:00:00.000Z"}');
    put(stale, "bus.mjs", "code-v2");
    put(stale, "bus.mjs.map", '{"sources":["../src/a.ts"]}');
    put(stale, "shim.mjs", "shim");
    put(stale, "templates/skill-body.md", "body-v2");
    put(stale, "plugins/p/src/a.js", "plugin-v2");
    assert.deepEqual(distDrift(fresh, stale), []);
    // 改了源码没重建
    put(stale, "bus.mjs", "code-v1");
    assert.deepEqual(distDrift(fresh, stale), ["bus.mjs"]);
    // 改了模板没重建
    put(stale, "bus.mjs", "code-v2");
    put(stale, "templates/skill-body.md", "body-v1");
    assert.deepEqual(distDrift(fresh, stale), ["templates/skill-body.md"]);
    // 改了插件没重建
    put(stale, "templates/skill-body.md", "body-v2");
    put(stale, "plugins/p/src/a.js", "plugin-v1");
    assert.deepEqual(distDrift(fresh, stale), ["plugins/p/src/a.js"]);
    // 产物缺失／多余／烙值变（src 改了但 dist 是另一次构建）
    fs.rmSync(path.join(stale, "plugins", "p", "src", "a.js"));
    put(stale, "plugins/p/src/a.js", "plugin-v2");
    fs.rmSync(path.join(stale, "shim.mjs"));
    put(stale, "http.mjs", "dead-entry");
    put(stale, "build-info.json", '{"src_hash":"old","built_at":"2026-12-13T09:00:00.000Z"}');
    const drift = distDrift(fresh, stale);
    for (const want of ["build-info.json", "shim.mjs（dist 缺失）", "http.mjs（dist 多余）"]) {
      assert.ok(drift.includes(want), `应报：${want}；实得 ${JSON.stringify(drift)}`);
    }
    assert.equal(drift.length, 3, `不得多报：${JSON.stringify(drift)}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("release-candidate⑤ 同一份源码独立构建两次必须逐字节一致（新鲜度闸不误伤合法发布）", () => {
  const serverDir = path.resolve(import.meta.dirname, "..", "server");
  const build = path.join(serverDir, "scripts", "build.mjs");
  execFileSync(process.execPath, [build], { cwd: serverDir, stdio: "pipe" });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "release-fresh-"));
  try {
    execFileSync(process.execPath, [build, "--out", tmp], { cwd: serverDir, stdio: "pipe" });
    const drift = distDrift(tmp, path.join(serverDir, "dist"));
    assert.deepEqual(drift, [], "两次独立构建的产物不一致——新鲜度闸会拒发每一次合法发布");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 });
  }
});
