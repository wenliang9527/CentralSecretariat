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
import { loadPrincipals, loadTokensFile, saveConfig, saveTokensFile, loadConfigChecked, type LoadedConfig } from "../../server/src/store.js";
import { startServer, bootstrapWindowForTest, type StartResult } from "../../server/src/http.js";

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
    // ★SX-02 红锚副件：admin capability 文件在位 → A（普通身份）凭 capability 跨身份吊销 B
    //   → 200 正例（capability 判据三面同改：http /revoke／bin revoke CLI／本锚）。
    //   capability 文件＝<home>/admin-capability.json（{ schema_version, granted_at } 存在即授权；
    //   吊销成功后文件保留——capability 是常驻授权非一次性票，回收＝删文件）。
    fs.writeFileSync(path.join(home, "admin-capability.json"), JSON.stringify({ schema_version: 1, granted_at: new Date().toISOString() }));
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
    // ★SX-02 新增分针②：吊销成功后 capability 文件保留（常驻授权非一次性票——回收＝删文件）
    assert.ok(fs.existsSync(path.join(home, "admin-capability.json")), "capability 文件不随吊销消费");
  } finally {
    if (srv) await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("acc-63④-负 跨身份吊销默认拒（SX-02 红转绿核心）：普通 token 吊销他人 → 403 FORBIDDEN，目标身份不受累", async () => {
  const { root, home } = tmpHome("d2");
  let srv: StartResult | null = null;
  try {
    saveConfig(home, PORT_BASE + 50);
    const a = mintPrincipal({ home, ide: "zcode", name: "bus-zcode" });
    const b = mintPrincipal({ home, ide: "dsh", name: "bus-dsh" });
    srv = await startServer({ home, port: PORT_BASE + 50 });
    const r = await revoke(PORT_BASE + 50, a.token, b.agent_id);
    assert.equal(r.status, 403, "★SX-02：跨身份吊销默认拒（此前任意 token 可吊销任意身份＝SECURITY §3 旧叙事）");
    assert.equal(r.json.error, "FORBIDDEN");
    assert.match(r.json.message ?? "", /admin/, "拒因点名 admin capability 通道（可行动性）");
    assert.equal(await stateStatus(PORT_BASE + 50, b.token), 200, "被吊销目标不受累（拒在闸门，不产生半吊销）");
    const diskP = loadPrincipals(home);
    assert.equal(diskP.issued.some((i) => i.agent_id === b.agent_id), true, "盘面 issued 未删");
    assert.equal(Object.values(loadTokensFile(home).tokens).some((e) => e.agent_id === b.agent_id), true, "盘面 tokens 未删");
    // 无 capability 文件时自吊销不受此闸（⑦ 语义不变）
    const self = await revoke(PORT_BASE + 50, a.token, a.agent_id);
    assert.equal(self.status, 200, "自吊销（轮换语义）不须 capability——默认 self 放行");
    assert.equal(self.json.self_revoked, true);
  } finally {
    if (srv) await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("acc-63④-坏 capability 文件降级＝无授权（SX-02 安全向）：坏 JSON/缺 granted_at/顶层非对象 → 跨身份仍 403 不静默放行", async () => {
  const { root, home } = tmpHome("d3");
  let srv: StartResult | null = null;
  try {
    saveConfig(home, PORT_BASE + 50);
    const a = mintPrincipal({ home, ide: "zcode", name: "bus-zcode" });
    const b = mintPrincipal({ home, ide: "dsh", name: "bus-dsh" });
    for (const [tag, content] of [
      ["badjson", "{ not json"],
      ["notobject", JSON.stringify(["admin"])],
      ["missing-field", JSON.stringify({ schema_version: 1 })],
    ] as const) {
      fs.writeFileSync(path.join(home, "admin-capability.json"), content);
      srv = await startServer({ home, port: PORT_BASE + 51 });
      const r = await revoke(PORT_BASE + 51, a.token, b.agent_id);
      assert.equal(r.status, 403, `${tag}：坏 capability 不得当作授权（安全向——宁可重铸不可误放）`);
      await srv.close();
      srv = null;
      // 盘面清理放下一轮 mint 前（同 home 复铸三态——revokePrincipal 拒在闸门未删盘， principals/tokens 仍在）
    }
  } finally {
    if (srv) await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("acc-63⑤ 查无此 agent → 404 AGENT_NOT_FOUND 显式报错（静默成功比报错危险）——SX-02 后走 admin 通道（capability 在位）保留原语义", async () => {
  const { root, home } = tmpHome("e");
  let srv: StartResult | null = null;
  try {
    saveConfig(home, PORT_BASE + 50);
    const a = mintPrincipal({ home, ide: "zcode", name: "bus-zcode" });
    // SX-02 后查无此 agent 的 404 走 admin 通道（跨身份）——403 先于 404（不向无授权者泄露名册成员关系）
    fs.writeFileSync(path.join(home, "admin-capability.json"), JSON.stringify({ schema_version: 1, granted_at: new Date().toISOString() }));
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

// ---- SX-02 件二（Phase 2 线B③，2026-12-07）：/bootstrap 限流＋名称校验 ----
// 限流形态＝每进程滑动窗（内存计数，无持久面——单机单实例回环面，重启即清零）：
// 默认 20 次/分钟（config.json bootstrap_rate_limit 可调；0＝关闭限流回旧态）。
// 名称校验＝长度 1..64＋字符集 [A-Za-z0-9._-]（bus-<ide> 惯例全兼容；拒绝 shell 元字符/空格/超长——
// agent_id 前缀与 tokens.json key 都由它派生，坏名不可入盘）。429 TOO_MANY_REQUESTS／400 INVALID。

async function bootstrapRaw(port: number, body: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const r = await fetchRetry(`http://127.0.0.1:${port}/bootstrap`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: r.status, json: (await r.json().catch(() => ({}))) as Record<string, unknown> };
}

test("acc-63⑨ 名称校验（SX-02）：超长/空格/shell 元字符/非空串校验 → 400 INVALID，坏名不落盘", async () => {
  const { root, home } = tmpHome("i");
  let srv: StartResult | null = null;
  try {
    saveConfig(home, PORT_BASE + 52);
    srv = await startServer({ home, port: PORT_BASE + 52 });
    const bad = [
      ["超长", "x".repeat(65)],
      ["空格", "has space"],
      ["shell 元字符", 'a" & calc & "b'],
      ["路径穿越", "../etc/passwd"],
      ["空串", ""],
      ["非字符串", 12345],
    ] as const;
    for (const [tag, name] of bad) {
      const r = await bootstrapRaw(PORT_BASE + 52, { ide: "cursor", name });
      assert.equal(r.status, 400, `${tag}（${JSON.stringify(name)}）→ 400`);
      assert.equal(r.json.error, "INVALID");
    }
    const disk = loadPrincipals(home);
    assert.equal(disk.issued.length, 0, "坏名一枚未落盘");
    // 合法名照常（边界内 64 长度＋惯例字符集全兼容）
    const ok = await bootstrapRaw(PORT_BASE + 52, { ide: "cursor", name: "bus-cursor" });
    assert.equal(ok.status, 200, "合法名（边界 64 内＋惯例字符集）照常自铸");
    assert.equal(loadPrincipals(home).issued.length, 1);
  } finally {
    if (srv) await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("acc-63⑨-b ide 与 name 同判据（t-0463 P1-2）：ide 穿越/超长/含换行 → 400 且零落盘；审计行无换行注入（server stdout 行数不变）", async () => {
  const { root, home } = tmpHome("i2");
  let srv: StartResult | null = null;
  try {
    saveConfig(home, PORT_BASE + 52);
    srv = await startServer({ home, port: PORT_BASE + 52 });
    const bad = [
      ["穿越", "../../evil"],
      ["含换行", "x\n[revoke] agent_id=zc-demo issued-=1 tokens-=1 mem-=1 by=zc-demo name=evil agent_id=x"],
      ["含回车", "x\r\nfake"],
      ["shell 元字符", 'a" & calc & "b'],
      ["超长", "x".repeat(65)],
      ["空格", "has space"],
    ] as const;
    for (const [tag, ide] of bad) {
      const r = await bootstrapRaw(PORT_BASE + 52, { ide, name: "bus-cursor" });
      assert.equal(r.status, 400, `${tag}（${JSON.stringify(ide).slice(0, 40)}…）→ 400（ide 与 name 同判据——旧版 ide 裸奔可污染 agent_id/tokens key 并伪造审计行）`);
      assert.equal(r.json.error, "INVALID");
    }
    assert.equal(loadPrincipals(home).issued.length, 0, "坏 ide 一枚未落盘");
    // 合法 ide 照常；缺省 ide＝name（既有行为不破）
    const ok = await bootstrapRaw(PORT_BASE + 52, { ide: "cursor", name: "bus-c2" });
    assert.equal(ok.status, 200, "合法 ide 照常");
    const ok2 = await bootstrapRaw(PORT_BASE + 52, { name: "bus-c3" });
    assert.equal(ok2.status, 200, "缺省 ide＝name（零配置体验不破）");
  } finally {
    if (srv) await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("acc-63⑩ 限流（SX-02）：lim=已用+2 → 2 发新铸过、第 3 发 429；幂等复用不计新铸额（窗满后复用照 200）", async () => {
  const { root, home } = tmpHome("j");
  let srv: StartResult | null = null;
  try {
    // bootstrapWindow 是每进程共享内存计数（本进程此前锚已自铸若干次）——lim 取「当前已用+2」，
    // 断言与窗共享语义自洽（不假设从零起算）。
    const pre = bootstrapWindowForTest().length;
    const lim = pre + 2;
    writeConfig(home, PORT_BASE + 52, { bootstrap_rate_limit: lim });
    srv = await startServer({ home, port: PORT_BASE + 52 });
    const first = await bootstrapRaw(PORT_BASE + 52, { ide: "cursor", name: "lim-a" });
    assert.equal(first.status, 200, "窗内第 1 发新铸过");
    const second = await bootstrapRaw(PORT_BASE + 52, { ide: "cursor", name: "lim-b" });
    assert.equal(second.status, 200, "窗内第 2 发新铸过");
    const third = await bootstrapRaw(PORT_BASE + 52, { ide: "cursor", name: "lim-c" });
    assert.equal(third.status, 429, "★SX-02：窗满后新铸被限流（此前无限流＝本机恶意进程可无限铸身份撑爆名册）");
    assert.equal((third.json as { error?: string }).error, "TOO_MANY_REQUESTS");
    // 幂等复用不计额：窗已满仍可复用既有身份（零配置接入体验不破）
    const reuse = await bootstrapRaw(PORT_BASE + 52, { ide: "cursor", name: "lim-a" });
    assert.equal(reuse.status, 200, "窗满后幂等复用照 200（不占新铸额）");
    assert.equal((reuse.json as { created?: boolean }).created, false);
  } finally {
    if (srv) await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("acc-63⑩-b 明文遗失路径不绕过限流（t-0463 P1-3）：删 tokens.json 后同名 bootstrap 第 2 轮起 429 且 principals 计数不增", async () => {
  const { root, home } = tmpHome("j2");
  let srv: StartResult | null = null;
  try {
    // lim=已用+2：第 1 发新铸过；删 tokens.json（明文遗失→bootstrapPrincipal 删条目重铸＝真新铸）
    // 后同名再铸，第 2 轮（窗满后）必须 429——旧判据「预检见 issued 即放行」被此路径完整绕过。
    const pre = bootstrapWindowForTest().length;
    const lim = pre + 1;
    writeConfig(home, PORT_BASE + 52, { bootstrap_rate_limit: lim });
    srv = await startServer({ home, port: PORT_BASE + 52 });
    const first = await bootstrapRaw(PORT_BASE + 52, { ide: "cursor", name: "lim-x" });
    assert.equal(first.status, 200, "第 1 发新铸过（窗内）");
    const agentId1 = (first.json as { agent_id?: string }).agent_id;
    // 删 tokens.json＝明文遗失（bootstrapPrincipal 将删 issued 条目重铸换新 agent_id）
    fs.rmSync(path.join(home, "tokens.json"), { force: true });
    const second = await bootstrapRaw(PORT_BASE + 52, { ide: "cursor", name: "lim-x" });
    assert.equal(second.status, 429, `★明文遗失重铸＝真新铸必须占额被限（旧判据白嫖窗口堵死；实测 ${second.status}）`);
    assert.equal((second.json as { error?: string }).error, "TOO_MANY_REQUESTS");
    const disk = loadPrincipals(home);
    assert.equal(disk.issued.length, 1, "429 后零铸造——principals 计数不增（撑爆名册路径封死）");
    assert.equal(disk.issued[0]!.agent_id, agentId1, "首铸条目未被意外触碰");
  } finally {
    if (srv) await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---- SX-02 件三（Phase 2 线B③）：ACL 探测／PS 缺失降级／非 Windows 跳过／0600 钉锚 ----
// 探测层=tools/lib/security-probe.mjs（纯函数面直 import；doctor --security 是它的 CLI 出口）。
import { probeWindowsAcl, posixTokenFileMode } from "../../tools/lib/security-probe.mjs";
import { execFileSync } from "node:child_process";

test("acc-63⑬ ACL 探测（win32 实弹）：现役 tokens.json 探测不抛错、verdict 三值之一（归一化白名单后本机用户不误报过宽）——原⑨（t-0463 P2-2 锚号去重）", () => {
  if (process.platform !== "win32") return; // 非 Windows 跳过（⑫锚覆盖语义）
  const r = probeWindowsAcl(path.join(os.homedir(), ".agent-bus", "tokens.json"));
  assert.ok(["safe", "too-wide", "unknown"].includes(r.verdict), `verdict=${r.verdict} 三值之一`);
  assert.ok(r.detail.length > 0);
  // 归一化自证：若报过宽，名单里不得出现本机用户自身的任一形态（短名/域名全名）
  if (r.verdict === "too-wide" && r.wideAccounts) {
    const me = os.userInfo().username.toLowerCase();
    const meShort = me.split("\\").pop()!;
    for (const w of r.wideAccounts) {
      assert.equal(w.toLowerCase().split("\\").pop()!.startsWith(meShort.split("$")[0]!), false, `过宽名单含本机用户自身：${w}（白名单归一化失效）`);
    }
  }
});

test("acc-63⑭ ACL 降级（PowerShell 缺失/执行失败）→ verdict=unknown 显式降级不静默当 safe——原⑩（t-0463 P2-2 锚号去重）", () => {
  if (process.platform !== "win32") return;
  const r = probeWindowsAcl("Z:\definitely\not\exist\no-such-file.json");
  assert.equal(r.verdict, "unknown", "不可达路径＝探测不可用（不误判 safe）");
  assert.match(r.detail, /探测不可用|PowerShell/);
});

test("acc-63⑮ 非 Windows 跳过注明：probeWindowsAcl 在 posix 返回 unknown＋注明文案（方案卷 §五.4）——原⑪", { skip: process.platform === "win32" ? "win32 无跳过语义" : false }, () => {
  const r = probeWindowsAcl("/tmp/x.json");
  assert.equal(r.verdict, "unknown");
  assert.match(r.detail, /跳过/);
});

test("acc-63⑰ ACL 可读告警线（t-0463 P2-1）：Everyone:(R) → verdict=too-wide——tokens.json 是明文凭据，读权限即泄漏面（旧判据只看写权限漏报 safe）", () => {
  if (process.platform !== "win32") return; // probeWindowsAcl 依赖 Get-Acl（win32 面）
  // 真文件 icacls 构造：断继承（/inheritance:r）再独授 Everyone:(R)——不断继承会带入 tmpdir
  // 父目录的继承条目（实测沙箱组 (M) 条目混入判读）。读告警＋写更高档双档判读。
  // 两档断言（0.2.3 CI 首过实锚：GitHub Windows runner 的 powershell.exe Get-Acl 探测失败＝
  // probe 设计内安全降级 verdict=unknown——锚按环境能力分档，两分支都有效：
  // PS 在→too-wide＋拒因点名读权限（本地真机全判据）；探测不可用→unknown 且 detail 点名
  // 降级因（「探测失败绝不误报 safe」的安全语义本身也锚住）。
  const { root } = tmpHome("acl-read");
  try {
    const f = path.join(root, "tokens-acl-probe.json");
    fs.writeFileSync(f, "{}");
    execFileSync("icacls", [f, "/inheritance:r"], { stdio: "pipe" });
    execFileSync("icacls", [f, "/grant", "Everyone:(R)"], { stdio: "pipe" });
    const r = probeWindowsAcl(f);
    if (r.verdict === "unknown") {
      // 探测不可用环境（runner）：断安全降级语义——绝不降级成 safe，detail 点名原因
      assert.match(r.detail, /探测不可用|PowerShell/i, `★探测不可用时 detail 必须点名原因（实测 detail=${r.detail}）`);
      return;
    }
    assert.equal(r.verdict, "too-wide", `★Everyone 只读必须 too-wide（明文凭据读权限＝泄漏面；实测 verdict=${r.verdict} detail=${r.detail}）`);
    assert.match(r.detail, /读权限|泄漏/i, "拒因点名读权限泄漏面（方案卷 §五.3「可读」口径）");
  } finally {
    // 无 junction（纯 tmp 文件），rmSync 直删安全（检单 §七教训不涉）
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("acc-63⑯ 0600 钉锚（POSIX）：tokens.json 经 saveTokensFile 落盘后 group/other 三位全零；Windows 返回 null（ACL 面接管）——原⑫", () => {
  const m = posixTokenFileMode(path.join(os.homedir(), ".agent-bus", "tokens.json"));
  if (process.platform === "win32") {
    assert.equal(m, null, "Windows 无 POSIX 位——ACL 探测面接管");
    return;
  }
  // POSIX：临时 home 实写一枚（saveTokensFile → stat 判 mode）
  const { root, home } = tmpHome("acl-posix");
  try {
    const tf = { schema_version: 1, tokens: { "t:x": { token: "a".repeat(64), agent_id: "x-1", at: new Date().toISOString() } } };
    saveTokensFile(home, tf);
    const m2 = posixTokenFileMode(path.join(home, "tokens.json"));
    assert.ok(m2 && m2.mode !== null);
    assert.equal(m2!.narrow, true, `落盘 mode=0${m2!.mode!.toString(8)}——group/other 应全零（0600 收敛）`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---- SX-02 修订（t-0465，t-0463 T1）：CLI 面**真 spawn 锚**——吊销闸三面之一此前零锚，
// 被 pick 策略完整架空（左相实弹：无 capability 跨身份吊销 exit 0、目标真死）。
// ★必须异步 spawn：同进程内 spawnSync 会阻塞 server 事件循环＝假死锁（左相实测 SIGTERM
// 假绿——请求根本没发出）。CLI 以 tsx 起源码入口（startIsolatedBus 同款）。
import { spawn } from "node:child_process";
import { waitHealthyPort, killBusHome } from "./helpers.js";

function runRevokeCli(home: string, agentId: string): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const serverRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "..", "server");
    const tsxCli = path.join(serverRoot, "node_modules", "tsx", "dist", "cli.mjs");
    const child = spawn(process.execPath, [tsxCli, path.join(serverRoot, "bin", "bus.ts"), "revoke", "--agent", agentId], {
      env: { ...process.env, AGENT_BUS_HOME: home },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout!.on("data", (d: Buffer) => { out += d.toString(); });
    child.stderr!.on("data", (d: Buffer) => { out += d.toString(); });
    child.on("close", (code) => resolve({ code, out }));
    child.on("error", () => resolve({ code: null, out }));
  });
}

async function waitStdoutIdle(port: number, timeoutMs = 8000): Promise<void> {
  // CLI 落地判据：端口活跃身份计数稳定（吊销成功→401 即可判，无需 stdout 解析）
  void port;
  await new Promise((r) => setTimeout(r, Math.min(timeoutMs, 500)));
}

test("acc-63⑱ CLI 面（t-0463 T1 必改1）：无 capability 跨身份 revoke CLI → exit 8 且目标 /state 仍 200（真 spawn 异步——假死锁面显式避开）", async () => {
  const { root, home } = tmpHome("cli1");
  let stop: (() => void) | null = null;
  try {
    saveConfig(home, PORT_BASE + 53);
    const a = mintPrincipal({ home, ide: "zcode", name: "bus-zcode" });
    const b = mintPrincipal({ home, ide: "dsh", name: "bus-dsh" });
    // capability 不在位（tmpHome 新 home 默认无）——writeConfig 只写 port
    writeConfig(home, PORT_BASE + 53, {});
    const serverRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "..", "server");
    const tsxCli = path.join(serverRoot, "node_modules", "tsx", "dist", "cli.mjs");
    const child = spawn(process.execPath, [tsxCli, path.join(serverRoot, "bin", "bus.ts"), "up"], {
      env: { ...process.env, AGENT_BUS_HOME: home },
      stdio: "ignore",
    });
    stop = () => {
      killBusHome(home);
      if (child.exitCode === null && !child.killed) child.kill("SIGKILL");
    };
    assert.equal(await waitHealthyPort(PORT_BASE + 53, 30_000), true, "隔离总线 ready");
    const cli = await runRevokeCli(home, b.agent_id);
    assert.equal(cli.code, 8, `★无 capability 跨身份 CLI 吊销必须 exit 8（旧 pick 策略把此面架空成 exit 0——T1 修法后闸拦；实测 code=${cli.code} out=${cli.out.slice(0, 200)}）`);
    assert.match(cli.out, /403|仅可吊销自己|admin/, "拒因点名 self-only／capability 通道");
    assert.equal(await stateStatus(PORT_BASE + 53, b.token), 200, "目标身份不受累（拒在闸门零半吊销）");
    assert.equal(await stateStatus(PORT_BASE + 53, a.token), 200, "调用方不受累");
  } finally {
    stop?.();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("acc-63⑲ CLI 面（t-0463 T1 必改1）：有 capability 跨身份 revoke CLI → exit 0 且目标 /state 401（CLI 吊销真生效——三面同改闭环）", async () => {
  const { root, home } = tmpHome("cli2");
  let stop: (() => void) | null = null;
  try {
    saveConfig(home, PORT_BASE + 53);
    const a = mintPrincipal({ home, ide: "zcode", name: "bus-zcode" });
    const b = mintPrincipal({ home, ide: "dsh", name: "bus-dsh" });
    fs.writeFileSync(path.join(home, "admin-capability.json"), JSON.stringify({ schema_version: 1, granted_at: new Date().toISOString() }));
    writeConfig(home, PORT_BASE + 53, {});
    const serverRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "..", "server");
    const tsxCli = path.join(serverRoot, "node_modules", "tsx", "dist", "cli.mjs");
    const child = spawn(process.execPath, [tsxCli, path.join(serverRoot, "bin", "bus.ts"), "up"], {
      env: { ...process.env, AGENT_BUS_HOME: home },
      stdio: "ignore",
    });
    stop = () => {
      killBusHome(home);
      if (child.exitCode === null && !child.killed) child.kill("SIGKILL");
    };
    assert.equal(await waitHealthyPort(PORT_BASE + 53, 30_000), true, "隔离总线 ready");
    const cli = await runRevokeCli(home, b.agent_id);
    assert.equal(cli.code, 0, `有 capability 跨身份 CLI 吊销放行（capability 是常驻授权；实测 code=${cli.code} out=${cli.out.slice(0, 200)}）`);
    await waitStdoutIdle(PORT_BASE + 53);
    assert.equal(await stateStatus(PORT_BASE + 53, b.token), 401, "★CLI 吊销真生效：目标 /state 立即 401（内存＋盘三面同步删）");
  } finally {
    stop?.();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
