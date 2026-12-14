// release-candidate.mjs — 生成可审计发布候选包、SPDX SBOM 与校验和；绝不真实发布。
// 只从公开快照树出包（见 assertSnapshotTree）。
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { resolveNpmCli } from "./lib/npm-cli.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const SERVER = path.join(ROOT, "server");

export function sha256File(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

export function publicManifest(pkg) {
  const out = { ...pkg };
  delete out.private;
  // 发布包剥离开发 scripts（12-12 P1）：test/lint/typecheck/prepack 等指向 ../tests、tsx，
  // 装到用户机器上跑不通；npm 页面与包内 package.json 只剩运行时真实可用的东西。
  delete out.scripts;
  delete out.devDependencies;
  delete out.overrides;
  return out;
}

function pkgNameOf(key) {
  const marker = "node_modules/";
  const i = key.lastIndexOf(marker);
  return i >= 0 ? key.slice(i + marker.length) : key;
}

export function makeSbom({ pkg, lock, files, created }) {
  const rootId = "SPDXRef-Package-agent-bus";
  const packages = [{
    SPDXID: rootId,
    name: pkg.name,
    versionInfo: pkg.version,
    downloadLocation: "NOASSERTION",
    filesAnalyzed: false,
    licenseConcluded: pkg.license ?? "NOASSERTION",
    licenseDeclared: pkg.license ?? "NOASSERTION",
    copyrightText: "NOASSERTION",
  }];
  for (const [key, value] of Object.entries(lock.packages ?? {})) {
    if (key === "" || !key.includes("node_modules/")) continue;
    packages.push({
      SPDXID: `SPDXRef-Package-${packages.length}`,
      name: pkgNameOf(key),
      versionInfo: value.version ?? "NOASSERTION",
      downloadLocation: "NOASSERTION",
      filesAnalyzed: false,
      licenseConcluded: value.license ?? "NOASSERTION",
      licenseDeclared: value.license ?? "NOASSERTION",
      copyrightText: "NOASSERTION",
    });
  }
  return {
    spdxVersion: "SPDX-2.3",
    dataLicense: "CC0-1.0",
    SPDXID: "SPDXRef-DOCUMENT",
    name: `${pkg.name}@${pkg.version}`,
    documentNamespace: `https://github.com/wenliang9527/CentralSecretariat/releases/${pkg.name}@${pkg.version}#${created}`,
    creationInfo: { created, creators: ["Tool: release-candidate.mjs"] },
    packages,
    files: files.map((f) => ({
      SPDXID: `SPDXRef-File-${files.indexOf(f)}`,
      fileName: f.path,
      checksums: [{ algorithm: "SHA256", checksumValue: f.sha256 }],
      licenseConcluded: "NOASSERTION",
      licenseInfoInFiles: ["NOASSERTION"],
      copyrightText: "NOASSERTION",
    })),
    relationships: [{ spdxElementId: "SPDXRef-DOCUMENT", relationshipType: "DESCRIBES", relatedSpdxElement: rootId }],
  };
}

function npm(args, cwd = ROOT) {
  return execFileSync(process.execPath, [resolveNpmCli(), ...args], { cwd, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
}

/** 比较两份构建产物（fresh＝新鲜构建，stale＝现成 dist），返回漂移清单；空数组＝一致。
 *  build-info.json 只比 src_hash（built_at 每次构建必变）；*.map 不比（sources 相对路径随
 *  输出位置而变，且 map 不进发布包）。 */
export function distDrift(freshDir, staleDir) {
  const list = (dir) => {
    const out = new Map();
    const walk = (d, rel) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, e.name);
        const r = rel === "" ? e.name : `${rel}/${e.name}`;
        if (e.isDirectory()) walk(full, r);
        else if (!e.name.endsWith(".map")) out.set(r, fs.readFileSync(full));
      }
    };
    walk(dir, "");
    return out;
  };
  const fresh = list(freshDir);
  const stale = list(staleDir);
  const srcHashOf = (b) => {
    try {
      return JSON.parse(b.toString("utf8")).src_hash;
    } catch {
      return undefined;
    }
  };
  const drift = [];
  for (const [rel, buf] of fresh) {
    const cur = stale.get(rel);
    if (rel === "build-info.json") {
      if (cur === undefined || srcHashOf(cur) !== srcHashOf(buf)) drift.push(rel);
    } else if (cur === undefined) drift.push(`${rel}（dist 缺失）`);
    else if (!cur.equals(buf)) drift.push(rel);
  }
  for (const rel of stale.keys()) if (!fresh.has(rel)) drift.push(`${rel}（dist 多余）`);
  return drift;
}

/** 出包过程的临时目录：新鲜度闸的重建目录与暂存目录都落在这里，用完即删。
 *  落在输出目录旁边、不取系统临时目录——受限沙箱里，会话内新装的二进制只能写工作区内，
 *  取系统临时目录时「装完依赖就出包」必败（2026-12-13 发布实跑连败 4 次：esbuild 往系统临时
 *  目录写产物报 Access is denied）。输出目录旁边一定写得出，默认位置（artifacts 目录）两棵树
 *  都已被 .gitignore 盖住。 */
function makeScratch(outDir) {
  const parent = path.dirname(outDir);
  fs.mkdirSync(parent, { recursive: true });
  return fs.mkdtempSync(path.join(parent, `.${path.basename(outDir)}-scratch-`));
}

/** dist 新鲜度闸。本件 npm pack 用 --ignore-scripts，不触发 prepack，打的就是现成 dist。
 *  2026-12-13 自伤实锚：变异自证把 dist/shim.mjs 留在改动态，源文件已还原而候选照打不误，
 *  差一点把带变异代码的包当成候选；维护者「改了源码/模板/插件没重建」是同一种事故。
 *  在临时目录做一次新鲜构建，与现成 dist 逐字节比对（不动 server/dist——生产总线正从
 *  那里跑）；不一致即拒发：宁可拒发，不许发旧。 */
function assertDistFresh(scratch) {
  const fresh = path.join(scratch, "fresh");
  execFileSync(process.execPath, [path.join(SERVER, "scripts", "build.mjs"), "--out", fresh], { cwd: SERVER, stdio: "pipe" });
  const drift = distDrift(fresh, path.join(SERVER, "dist"));
  if (drift.length > 0) {
    const more = drift.length > 8 ? ` 等 ${drift.length} 项` : "";
    throw new Error(`dist 陈旧：与当前源码的新鲜构建不一致（${drift.slice(0, 8).join("、")}${more}）——先运行 npm --prefix server run build`);
  }
}

/** 发布包只能从公开快照树出。公开仓经 export-oss.mjs 的净化替换与泄露扫描门，主仓没有——
 *  从主仓出包等于把本机真实 agent id／session tag／机器路径随包发到 npm。2026-12-13 实锚：
 *  发布流程写的是「快照仓目录内出包」，实际历次都在主仓跑，0.3.4 及更早的包都带着这些内容。
 *  快照树的标记文件＝.agent-bus-snapshot（导出器在扫描门 PASS 之后写入，见 export-oss.mjs）。
 *  这里只认仓根的标记，不往下找子目录。 */
export function assertSnapshotTree(root = ROOT) {
  if (!fs.existsSync(path.join(root, ".agent-bus-snapshot"))) {
    throw new Error(
      [
        "拒绝生成发布候选：本树不是公开快照树（仓根缺 .agent-bus-snapshot）。",
        "npm 包必须与 GitHub Release 的 tag 同源——公开快照经净化替换与泄露扫描门，主仓没有，",
        "从主仓出包会把本机真实 agent id／session tag／机器路径随包发到 npm。",
        "正路：主仓提交 → node tools/export-oss.mjs → 镜像到公开快照仓并推送 → CI 全绿 →",
        "在快照仓目录内 npm ci --prefix server && npm --prefix server run build && node tools/release-candidate.mjs（RELEASING §6）。",
      ].join("\n"),
    );
  }
}

export function createCandidate(outDir) {
  assertSnapshotTree();
  if (!fs.existsSync(path.join(SERVER, "dist", "bus.mjs"))) throw new Error("缺 dist/bus.mjs；先运行 npm --prefix server run build");
  const scratch = makeScratch(outDir);
  try {
    return packFromStage(outDir, scratch);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 });
  }
}

function packFromStage(outDir, scratch) {
  assertDistFresh(scratch);
  fs.mkdirSync(outDir, { recursive: true });
  const sourcePack = JSON.parse(npm(["pack", "--json", "--ignore-scripts", "--pack-destination", outDir], SERVER))[0];
  const sourcePkg = JSON.parse(fs.readFileSync(path.join(SERVER, "package.json"), "utf8"));
  const pkg = publicManifest(sourcePkg);
  const lock = JSON.parse(fs.readFileSync(path.join(SERVER, "package-lock.json"), "utf8"));
  const stage = path.join(scratch, "stage");
  fs.mkdirSync(stage, { recursive: true });
  try {
    for (const f of sourcePack.files) {
      const dest = path.join(stage, f.path);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(SERVER, f.path), dest);
    }
    fs.writeFileSync(path.join(stage, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
    fs.rmSync(path.join(outDir, sourcePack.filename), { force: true });
    const pack = JSON.parse(npm(["pack", "--json", "--ignore-scripts", "--pack-destination", outDir], stage))[0];
    const created = new Date().toISOString();
    const tarball = path.join(outDir, pack.filename);
    const files = pack.files.map((f) => ({ path: f.path, sha256: sha256File(path.join(stage, f.path)) }));
    const sbom = makeSbom({ pkg, lock, files, created });
    const sbomPath = path.join(outDir, "sbom.spdx.json");
    fs.writeFileSync(sbomPath, JSON.stringify(sbom, null, 2) + "\n");
    const sumsPath = path.join(outDir, "SHA256SUMS");
    fs.writeFileSync(sumsPath, `${sha256File(tarball)}  ${pack.filename}\n${sha256File(sbomPath)}  sbom.spdx.json\n`);
    const summary = {
      name: pkg.name,
      version: pkg.version,
      created,
      tarball: pack.filename,
      sha256: sha256File(tarball),
      file_count: pack.files.length,
      unpacked_bytes: pack.unpackedSize,
      sbom: "sbom.spdx.json",
      checksums: "SHA256SUMS",
      private_removed: true,
    };
    fs.writeFileSync(path.join(outDir, "candidate.json"), JSON.stringify(summary, null, 2) + "\n");
    return summary;
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const i = args.indexOf("--out");
  const out = path.resolve(i >= 0 && args[i + 1] ? args[i + 1] : path.join(ROOT, "artifacts", "release-candidate"));
  try {
    const summary = createCandidate(out);
    console.log(JSON.stringify(summary, null, 2));
  } catch (err) {
    // 闸类失败只打原因不打栈：读者要的是「去哪跑／先做什么」，不是 at 文件行号。
    // 子进程（新鲜构建）失败时把它的 stderr 一并带出——否则只见「命令失败」见不到是哪一步。
    const detail = err instanceof Error && err.stderr ? `\n${String(err.stderr).trim()}` : "";
    console.error((err instanceof Error ? err.message : String(err)) + detail);
    process.exit(1);
  }
}
