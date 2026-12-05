// acc-57.token-hash-issued.test.ts — #12 token 哈希化（渐进版，2026-12-01，开源轮前置）：
// issued[] 新签发只落 token_hash 不落明文——principals.json 明文静默风险面收敛；明文仅在
// 首次签发返回值一次性出现（错过不补，重铸即换 agent_id）；存量旧条目（明文）渐进兼容零扰动。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import { createHash } from "node:crypto";
import { mintPrincipal } from "../../server/src/deploy.js";
import { loadPrincipals, loadTokensFile, saveConfig, SCHEMA_VERSION, writeJsonAtomic, type PrincipalsFile } from "../../server/src/store.js";
import { createRuntime } from "../../server/src/bus.js";
import { startServer, type StartResult } from "../../server/src/http.js";
import { checkRuntime, probeServerHealthz } from "../../server/src/doctor.js";
import { codeFingerprints } from "../../server/src/codefingerprint.js";

function tmpHome(tag: string): { root: string; home: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `bus-acc57-${tag}-`));
  const home = path.join(root, "home");
  fs.mkdirSync(home, { recursive: true });
  return { root, home };
}

test("锚① 新签发 hash-only 落盘：issued 无 token 键、明文进 tokens.json、hash 同源", () => {
  const { root, home } = tmpHome("a");
  try {
    const m = mintPrincipal({ home, ide: "zcode", name: "bus-zcode" });
    assert.match(m.token, /^[0-9a-f]{64}$/, "首次签发返回明文");
    const disk = loadPrincipals(home);
    const e = disk.issued[0]!;
    assert.equal(e.agent_id, m.agent_id);
    assert.equal("token" in e, false, "issued 条目不得落明文 token（#12：元数据与密钥分家）");
    const sha = createHash("sha256").update(m.token, "utf8").digest("hex");
    assert.equal(e.token_hash, sha, "issued.token_hash＝明文的 sha256（同口径）");
    assert.equal(disk.principals[0]!.token_hash, sha, "principals 与 issued 同源同值");
    const tf = loadTokensFile(home);
    assert.equal(tf.tokens["zcode:bus-zcode"]?.token, m.token, "明文真源在 tokens.json");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("锚② 幂等复用双读：tokens.json 在→拿回同一明文；tokens.json 被删→空串指引重铸", () => {
  const { root, home } = tmpHome("b");
  try {
    const m1 = mintPrincipal({ home, ide: "cursor", name: "cursor-main" });
    const m2 = mintPrincipal({ home, ide: "cursor", name: "cursor-main" });
    assert.equal(m2.created, false);
    assert.equal(m2.agent_id, m1.agent_id, "幂等复用＝身份不变");
    assert.equal(m2.token, m1.token, "tokens.json 在 → 复用拿回同一明文（体验与旧版一致）");
    // 态二：tokens.json 被删（明文遗失）→ 空串＋身份仍稳定
    fs.rmSync(path.join(home, "tokens.json"));
    const m3 = mintPrincipal({ home, ide: "cursor", name: "cursor-main" });
    assert.equal(m3.agent_id, m1.agent_id);
    assert.equal(m3.token, "", "明文遗失 → 无可返（重铸即换 agent_id）");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("锚③ 存量迁移：旧形态明文条目→mint 触发搬家（tokens.json 生成＋issued 明文字段消失＋hash 补算）", () => {
  const { root, home } = tmpHome("c");
  try {
    const pf: PrincipalsFile = {
      schema_version: SCHEMA_VERSION,
      principals: [],
      issued: [{ ide: "dsh", name: "bus-dsh", token: "legacy-plain-token", agent_id: "dsh-legacy", at: "2026-11-13T00:00:00.000Z" }],
    };
    writeJsonAtomic(path.join(home, "principals.json"), pf);
    const m = mintPrincipal({ home, ide: "dsh", name: "bus-dsh" });
    assert.equal(m.created, false);
    assert.equal(m.token, "legacy-plain-token", "复用返回原明文（迁移是搬家非重铸）");
    assert.equal(m.agent_id, "dsh-legacy");
    const disk = loadPrincipals(home);
    const e = disk.issued[0]!;
    assert.equal("token" in e, false, "迁移后 issued 明文字段已删");
    assert.equal(e.token_hash, createHash("sha256").update("legacy-plain-token", "utf8").digest("hex"), "迁移补算 token_hash");
    assert.equal(loadTokensFile(home).tokens["dsh:bus-dsh"]?.token, "legacy-plain-token", "明文已搬进 tokens.json");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("锚④ 端到端：落盘 hash 后验证面照常认明文（createRuntime findPrincipal）", () => {
  const { root, home } = tmpHome("d");
  try {
    const m = mintPrincipal({ home, ide: "zcode", name: "bus-zcode" });
    const rt = createRuntime({ home });
    rt.load();
    const p = rt.findPrincipal(m.token);
    assert.ok(p, "验证面用落盘 token_hash 认出明文 Bearer");
    assert.equal(p?.agent_id, m.agent_id);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("锚⑥ startServer up 时自动迁移：旧形态 issued 明文搬家、席位零感知", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc57-f-"));
  let srv: StartResult | null = null;
  try {
    const home = path.join(root, "home");
    fs.mkdirSync(home, { recursive: true });
    // 手工造旧形态 home：issued 带明文＋principals 带对应 hash（老版本产物形态）
    const token = "up-migrate-plain-token";
    const pf: PrincipalsFile = {
      schema_version: SCHEMA_VERSION,
      principals: [{
        agent_id: "zc-mig", token_hash: createHash("sha256").update(token, "utf8").digest("hex"),
        ide: "zcode", cursor: 0, workspace_roots: [], joined: false,
        created_at: "2026-11-13T00:00:00.000Z", schema_version: SCHEMA_VERSION,
      }],
      issued: [{ ide: "zcode", name: "bus-zcode", token, agent_id: "zc-mig", at: "2026-11-13T00:00:00.000Z" }],
    };
    writeJsonAtomic(path.join(home, "principals.json"), pf);
    saveConfig(home, 18358);
    srv = await startServer({ home }); // up 即迁移
    const disk = loadPrincipals(home);
    assert.equal("token" in disk.issued[0]!, false, "up 后 issued 明文字段已删");
    assert.equal(loadTokensFile(home).tokens["zcode:bus-zcode"]?.token, token, "明文已搬进 tokens.json");
    assert.equal(disk.issued[0]!.token_hash, createHash("sha256").update(token, "utf8").digest("hex"), "hash 补算与 principals 同源");
  } finally {
    if (srv) await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("锚⑤ doctor 双读两态：tokens.json 正常→探针照常；明文遗失→降级提示不静默", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc57-e-"));
  let srv: StartResult | null = null;
  try {
    const home = path.join(root, "home");
    fs.mkdirSync(home, { recursive: true });
    const m = mintPrincipal({ home, ide: "zcode", name: "bus-zcode" });
    saveConfig(home, 18357);
    srv = await startServer({ home });
    // 态一：tokens.json 正常（正形态）→ 探针从 tokens.json 拿明文照常跑
    const r1 = await checkRuntime(home);
    assert.equal(r1.healthy, true);
    assert.equal(r1.bus_status_ok, true, "tokens.json 在 → 探针照常");
    // 态二：删 tokens.json（明文遗失）且 issued 无明文 → 降级提示（healthz 仍健康）
    fs.rmSync(path.join(home, "tokens.json"));
    const r2 = await checkRuntime(home);
    assert.equal(r2.healthy, true, "healthz 无需 token，仍健康");
    assert.match(r2.message ?? "", /明文/, "降级提示点名无明文可探");
    assert.equal(r2.tools, undefined, "探针未跑");
    void m;
  } finally {
    if (srv) await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("锚⑥ doctor 指纹比对：上游 code_hash 与盘上不一致时不再假绿", async () => {
  const { root, home } = tmpHome("f");
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ name: "agent-bus", status: "ready", code_hash: "mismatch", pid: 1, started_at: new Date().toISOString() }));
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const addr = srv.address();
    assert.ok(addr && typeof addr === "object");
    saveConfig(home, addr.port);
    const full = await probeServerHealthz(home);
    assert.equal(full.level, "red", `doctor --full 必须识别旧上游：${JSON.stringify(full)}`);
    assert.match(full.detail, /code_hash/);
    assert.match(full.fix ?? "", /restart/);
    const runtime = await checkRuntime(home);
    assert.equal(runtime.healthy, false, `doctor --check 必须与 shim 同判据：${JSON.stringify(runtime)}`);
    assert.match(runtime.message ?? "", /code_hash/);
  } finally {
    await new Promise<void>((r) => srv.close(() => r()));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("锚⑦ doctor 指纹分级：src 一致、bin 不一致只黄档不假红", async () => {
  const { root, home } = tmpHome("g");
  const disk = codeFingerprints();
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ name: "agent-bus", status: "ready", code_hash: disk.combined, src_hash: disk.src, bin_hash: "bin-mismatch", pid: 1, started_at: new Date().toISOString() }));
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  try {
    const addr = srv.address();
    assert.ok(addr && typeof addr === "object");
    saveConfig(home, addr.port);
    const full = await probeServerHealthz(home);
    assert.equal(full.level, "yellow", `bin-only 错配只应黄档：${JSON.stringify(full)}`);
    assert.match(full.detail, /bin_hash/);
    const runtime = await checkRuntime(home);
    assert.equal(runtime.healthy, true, `bin-only 错配不应判 unhealthy：${JSON.stringify(runtime)}`);
    assert.equal(runtime.src_hash_match, true);
    assert.equal(runtime.bin_hash_match, false);
    assert.match(runtime.message ?? "", /bin_hash/);
  } finally {
    await new Promise<void>((r) => srv.close(() => r()));
    fs.rmSync(root, { recursive: true, force: true });
  }
});
