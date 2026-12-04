// acc-63.bootstrap-gate-revoke.test.ts — SECURITY 件（2026-12-04 常政旨「继续开工」，SECURITY §3
// 两处承诺销账）：①`bootstrap_enabled` 开关——config.json 写 false → POST /bootstrap 404 掩存在性
// （此前「当前无开关，可在反代/防火墙层拦」）；②吊销即时面——`POST /revoke`（Bearer 必须）＝
// 内存＋principals.json＋tokens.json 三面同步删，吊销后该身份全部 token **立即** 401（此前
// 「吊销无即时面：stop→改盘→up 三步才干净——运行中 server 的内存命中不重读盘」）。锚＝mut-acc63。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { mintPrincipal, revokePrincipal } from "../../server/src/deploy.js";
import { loadPrincipals, loadTokensFile, saveConfig, loadConfigChecked, type LoadedConfig } from "../../server/src/store.js";
import { startServer, type StartResult } from "../../server/src/http.js";

const PORT_BASE = Number(process.env.BUS_TEST_PORT_BASE ?? 18500);

function tmpHome(tag: string): { root: string; home: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `bus-acc63-${tag}-`));
  const home = path.join(root, "home");
  fs.mkdirSync(home, { recursive: true });
  return { root, home };
}

/** 写 config.json（saveConfig 只管 port/strict_session——开关面测试直接写文件） */
function writeConfig(home: string, port: number, extra: Record<string, unknown>): void {
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ schema_version: 1, port, ...extra }));
}

async function fetchRetry(url: string, init: RequestInit = {}, tries = 3): Promise<Response> {
  let lastErr: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await fetch(url, { ...init, signal: AbortSignal.timeout(5000) });
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  throw lastErr;
}

async function bootstrap(port: number, body: unknown): Promise<{ status: number; json: { agent_id?: string; token?: string; error?: string } }> {
  const r = await fetchRetry(`http://127.0.0.1:${port}/bootstrap`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: r.status, json: (await r.json()) as { agent_id?: string; token?: string; error?: string } };
}

async function revoke(port: number, token: string | null, agentId: string): Promise<{ status: number; json: { ok?: boolean; agent_id?: string; issued_removed?: number; tokens_removed?: number; mem_removed?: number; self_revoked?: boolean; error?: string; message?: string } }> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token !== null) headers["authorization"] = `Bearer ${token}`;
  const r = await fetchRetry(`http://127.0.0.1:${port}/revoke`, {
    method: "POST",
    headers,
    body: JSON.stringify({ agent_id: agentId }),
  });
  return { status: r.status, json: (await r.json()) as { ok?: boolean; agent_id?: string; issued_removed?: number; tokens_removed?: number; mem_removed?: number; self_revoked?: boolean; error?: string; message?: string } };
}

async function stateStatus(port: number, token: string): Promise<number> {
  const r = await fetchRetry(`http://127.0.0.1:${port}/state`, { headers: { authorization: `Bearer ${token}` } });
  return r.status;
}

test("acc-63① 开关缺省＝开：无 bootstrap_enabled 键 → /bootstrap 200 正铸（向后兼容，acc-58 形态不变）且默认态 config_flags 零增量（boot 段不显）", async () => {
  const { root, home } = tmpHome("a");
  let srv: StartResult | null = null;
  try {
    saveConfig(home, PORT_BASE + 50);
    srv = await startServer({ home, port: PORT_BASE + 50 });
    assert.doesNotMatch(srv.runtime.configFlags, /boot=/, "默认态 boot 段不显（零增量守 acc-50⑭ 预算——CI 实锚 +14B 破线）；on 的在场由 /bootstrap 可达性自证");
    assert.match(srv.runtime.configFlags, /auto_chain=on/, "既有五段形态不变（acc-46 锚面全保）");
    const r = await bootstrap(PORT_BASE + 50, { ide: "cursor", name: "bus-cursor" });
    assert.equal(r.status, 200, "缺键＝合法缺省零噪音");
    assert.equal(r.json.created, true);
  } finally {
    if (srv) await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("acc-63② 开关关：bootstrap_enabled:false → /bootstrap 404 掩存在性（config_flags 显 boot=off 防静默关；改配置免重启——请求现读盘）", async () => {
  const { root, home } = tmpHome("b");
  let srv: StartResult | null = null;
  try {
    writeConfig(home, PORT_BASE + 50, { bootstrap_enabled: false });
    srv = await startServer({ home, port: PORT_BASE + 50 });
    assert.match(srv.runtime.configFlags, /boot=off/, "off 必显（防静默关——修法 3 精神；on 缺省不显）");
    const r = await bootstrap(PORT_BASE + 50, { ide: "cursor", name: "bus-cursor" });
    assert.equal(r.status, 404, "404 与未知路径同响应＝探不到端点存在");
    assert.equal(r.json.error, "NOT_FOUND");
    assert.equal(loadPrincipals(home).issued.length, 0, "零铸造发生");
    // 改配置免重启：盘上改回 true → 同一 server 立即恢复（请求现读 config）
    writeConfig(home, PORT_BASE + 50, { bootstrap_enabled: true });
    const r2 = await bootstrap(PORT_BASE + 50, { ide: "cursor", name: "bus-cursor" });
    assert.equal(r2.status, 200, "免重启即生效（低频端点每次 loadConfigChecked）");
  } finally {
    if (srv) await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("acc-63③ 开关类型非法：写 \"yes\" → 安全向回落开＋报警（boolFlags 统一校验族新成员）", async () => {
  const { root, home } = tmpHome("c");
  let srv: StartResult | null = null;
  try {
    writeConfig(home, PORT_BASE + 50, { bootstrap_enabled: "yes" });
    const cl = loadConfigChecked(home);
    assert.ok(cl.warnings.some((w) => w.includes("bootstrap_enabled")), "非法类型进报警面");
    assert.equal((cl.cfg as LoadedConfig).bootstrap_enabled, undefined, "删键＝回落默认语义（默认开）");
    srv = await startServer({ home, port: PORT_BASE + 50 });
    const r = await bootstrap(PORT_BASE + 50, { ide: "cursor", name: "bus-cursor" });
    assert.equal(r.status, 200, "回落开——防误配静默关断新人自铸通道");
  } finally {
    if (srv) await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("acc-63④ 吊销即时面（核心判据）：revoke 后该身份 token 立即 401（内存＋盘双删），三面计数齐", async () => {
  const { root, home } = tmpHome("d");
  let srv: StartResult | null = null;
  try {
    saveConfig(home, PORT_BASE + 50);
    const a = mintPrincipal({ home, ide: "zcode", name: "bus-zcode" });
    const b = mintPrincipal({ home, ide: "dsh", name: "bus-dsh" });
    srv = await startServer({ home, port: PORT_BASE + 50 });
    assert.equal(await stateStatus(PORT_BASE + 50, b.token), 200, "吊销前 B 的 token 可用");
    const r = await revoke(PORT_BASE + 50, a.token, b.agent_id);
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.issued_removed, 1, "principals 面");
    assert.equal(r.json.tokens_removed, 1, "tokens.json 面");
    assert.equal(r.json.mem_removed, 1, "内存面同步（SECURITY §3 缺口本体——findPrincipal 先查内存命中）");
    assert.equal(r.json.self_revoked, false);
    assert.equal(await stateStatus(PORT_BASE + 50, b.token), 401, "★吊销后 B 的 token 立即 401（不须重启——老三步销账）");
    const diskP = loadPrincipals(home);
    assert.equal(diskP.issued.some((i) => i.agent_id === b.agent_id), false, "盘面 issued 已删");
    assert.equal(Object.values(loadTokensFile(home).tokens).some((e) => e.agent_id === b.agent_id), false, "盘面 tokens 已删");
    assert.equal(diskP.issued.some((i) => i.agent_id === a.agent_id), true, "吊销方 A 不受累");
  } finally {
    if (srv) await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("acc-63⑤ 查无此 agent → 404 AGENT_NOT_FOUND 显式报错（静默成功比报错危险）", async () => {
  const { root, home } = tmpHome("e");
  let srv: StartResult | null = null;
  try {
    saveConfig(home, PORT_BASE + 50);
    const a = mintPrincipal({ home, ide: "zcode", name: "bus-zcode" });
    srv = await startServer({ home, port: PORT_BASE + 50 });
    const r = await revoke(PORT_BASE + 50, a.token, "ghost-9999");
    assert.equal(r.status, 404);
    assert.equal(r.json.error, "AGENT_NOT_FOUND");
    assert.match(r.json.message ?? "", /查无此 agent_id/);
  } finally {
    if (srv) await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("acc-63⑥ 无 Bearer → 401（破坏性操作不进无 Bearer 面——与 /bootstrap 的鸡生蛋理由相反）", async () => {
  const { root, home } = tmpHome("f");
  let srv: StartResult | null = null;
  try {
    saveConfig(home, PORT_BASE + 50);
    srv = await startServer({ home, port: PORT_BASE + 50 });
    const r = await revoke(PORT_BASE + 50, null, "someone");
    assert.equal(r.status, 401);
    assert.equal(r.json.error, "UNAUTHENTICATED");
  } finally {
    if (srv) await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("acc-63⑦ 吊销自己＝轮换语义：self_revoked:true 且吊完即死（后续请求 401）", async () => {
  const { root, home } = tmpHome("g");
  let srv: StartResult | null = null;
  try {
    saveConfig(home, PORT_BASE + 50);
    const a = mintPrincipal({ home, ide: "zcode", name: "bus-zcode" });
    srv = await startServer({ home, port: PORT_BASE + 50 });
    const r = await revoke(PORT_BASE + 50, a.token, a.agent_id);
    assert.equal(r.status, 200);
    assert.equal(r.json.self_revoked, true, "自吊提示（轮换：bus init 重铸新身份）");
    assert.equal(await stateStatus(PORT_BASE + 50, a.token), 401, "吊完即死——自吊不豁免");
  } finally {
    if (srv) await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("acc-63⑧ revokePrincipal 纯函数面：server 未起时可用（盘面直删）——双零命中显式拒", async () => {
  const { root, home } = tmpHome("h");
  try {
    const a = mintPrincipal({ home, ide: "zcode", name: "bus-zcode" });
    const r1 = revokePrincipal(home, "ghost-9999");
    assert.equal(r1.ok, false, "双零命中＝查无（不静默 ok）");
    const r2 = revokePrincipal(home, a.agent_id);
    assert.equal(r2.ok, true);
    assert.ok(r2.issuedRemoved >= 1 && r2.tokensRemoved >= 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
