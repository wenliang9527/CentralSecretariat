// release-candidate 纯函数回归：校验和与 SPDX SBOM 形状。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sha256File, makeSbom, publicManifest } from "./release-candidate.mjs";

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
