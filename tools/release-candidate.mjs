// release-candidate.mjs — 生成可审计发布候选包、SPDX SBOM 与校验和；绝不真实发布。
import fs from "node:fs";
import os from "node:os";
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

export function createCandidate(outDir) {
  if (!fs.existsSync(path.join(SERVER, "dist", "bus.mjs"))) throw new Error("缺 dist/bus.mjs；先运行 npm --prefix server run build");
  fs.mkdirSync(outDir, { recursive: true });
  const sourcePack = JSON.parse(npm(["pack", "--json", "--ignore-scripts", "--pack-destination", outDir], SERVER))[0];
  const sourcePkg = JSON.parse(fs.readFileSync(path.join(SERVER, "package.json"), "utf8"));
  const pkg = publicManifest(sourcePkg);
  const lock = JSON.parse(fs.readFileSync(path.join(SERVER, "package-lock.json"), "utf8"));
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bus-release-"));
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
  const summary = createCandidate(out);
  console.log(JSON.stringify(summary, null, 2));
}
