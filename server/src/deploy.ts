// deploy.ts — bus init：预注册 principal（token + agent_id 铸造）＋ 各 IDE 配置片段（§4/§5.2）
// CLI 优先；文件直改走「备份 → 标记段幂等替换 → 写后回读校验 → 失败回滚 → 写入前检测 git 跟踪」。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { SCHEMA_VERSION, loadPrincipals, savePrincipals, loadTokensFile, saveTokensFile, migratePlainTokens, type PrincipalsFile } from "./store.js";

const IDE_PREFIX: Record<string, string> = {
  "claude-code": "cc",
  cursor: "cursor",
  codex: "codex",
  minimax: "mm",
  zcode: "zc",
  opencode: "oc",
};

export interface InitInput {
  home: string;
  ide: string;
  name?: string;
  capabilities?: Record<string, unknown>;
}

export interface InitOutput {
  agent_id: string;
  /** 明文 token（签发与幂等复用都返回，真源在 tokens.json）；tokens.json 被删＝遗失，返回空串（重铸即换 agent_id） */
  token: string;
  created: boolean; // false = 幂等复用（身份不换）
}

/** bus init：幂等铸造。同 (ide, name) 重复运行 → 复用已发身份（不换发）。
 *  #12 v2（2026-12-01，开源轮前置）：明文 token 落专用密钥文件 tokens.json，principals.json
 *  的 issued[] 只落 token_hash——元数据与密钥分家，误分享 principals.json 不再泄漏 token。
 *  幂等复用从 tokens.json 取回明文（体验与旧版一致）；tokens.json 被删＝明文遗失，
 *  返回空串提示重铸（重铸即换 agent_id）。存量旧条目由 migratePlainTokens 自动搬家。 */
export function mintPrincipal(input: InitInput): InitOutput {
  const { home, ide } = input;
  const name = input.name ?? ide;
  migratePlainTokens(home); // 存量明文搬家（幂等 no-op 二次跑）
  const data = loadPrincipals(home);
  const existing = data.issued.find((i) => i.ide === ide && i.name === name);
  if (existing) {
    // 双读：tokens.json 优先（本件迁移后的正形态）→ 旧条目明文退回（未迁移过的 home）
    const t = loadTokensFile(home).tokens[`${ide}:${name}`];
    return { agent_id: existing.agent_id, token: t?.token ?? existing.token ?? "", created: false };
  }

  const prefix = IDE_PREFIX[ide] ?? ide.slice(0, 4).toLowerCase();
  const agent_id = `${prefix}-${crypto.randomBytes(2).toString("hex")}`;
  const token = crypto.randomBytes(32).toString("hex");
  const token_hash = crypto.createHash("sha256").update(token, "utf8").digest("hex");
  data.issued.push({ ide, name, token_hash, agent_id, at: new Date().toISOString() });
  upsertPrincipal(data, { agent_id, token_hash, ide, capabilities: input.capabilities });
  const tf = loadTokensFile(home);
  tf.tokens[`${ide}:${name}`] = { token, agent_id, at: new Date().toISOString() };
  saveTokensFile(home, tf);
  savePrincipals(home, data);
  return { agent_id, token, created: true };
}

/** 零 init 自铸（2026-12-01 常政令，MCP 接入面减负）：POST /bootstrap 与 shim 无身份时调用——
 *  给本机回环进程一个能用的身份，人不在场。幂等复用与 mintPrincipal 一致；tokens.json 明文遗失态
 *  （issued 在、明文没了）自动重铸——人工 init 路径的「删条目重铸」指引在无人值守场景没有意义，
 *  语义同款（agent_id 换新、旧 principal 条目保留成孤儿，与手工重铸今日行为一致）。
 *  安全形态：server 只绑 127.0.0.1＋host/origin 守卫先行——铸造面信任本机进程（SECURITY §2）。 */
export function bootstrapPrincipal(input: InitInput): InitOutput {
  const m = mintPrincipal(input);
  if (m.token !== "") return m;
  const name = input.name ?? input.ide;
  const data = loadPrincipals(input.home);
  data.issued = data.issued.filter((i) => !(i.ide === input.ide && i.name === name));
  savePrincipals(input.home, data);
  return mintPrincipal(input);
}

function upsertPrincipal(data: PrincipalsFile, minted: { agent_id: string; token_hash: string; ide: string; capabilities?: Record<string, unknown> }): void {
  const found = data.principals.find((p) => p.agent_id === minted.agent_id);
  if (found) return;
  data.principals.push({
    agent_id: minted.agent_id,
    token_hash: minted.token_hash,
    ide: minted.ide,
    capabilities: minted.capabilities,
    cursor: 0,
    workspace_roots: [],
    joined: false, // B23：预注册不广播，首请求才发 agent.joined
    created_at: new Date().toISOString(),
    schema_version: SCHEMA_VERSION,
  });
}

// ---------------------------------------------------------------------------
// git 跟踪检测（§4：写入前检测目标文件是否被 git 跟踪，是则拒绝写 token）
// ---------------------------------------------------------------------------

export function isGitTracked(file: string): boolean {
  try {
    const abs = path.resolve(file);
    const dir = path.dirname(abs);
    const rel = path.relative(dir, abs).replace(/\\/g, "/");
    const out = execFileSync("git", ["ls-files", "--", rel], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return out.trim().length > 0;
  } catch {
    return false; // 不在 git 仓库内或 git 不可用
  }
}

// ---------------------------------------------------------------------------
// 标记段幂等写入（TOML 尾部追加策略同构：标记段重复检测）
// ---------------------------------------------------------------------------

export const MARK_BEGIN = "# --- agent-bus begin ---";
export const MARK_END = "# --- agent-bus end ---";

/** 幂等替换标记段；写后回读校验；失败回滚。返回是否发生写入。 */
export function writeMarkedSection(file: string, sectionText: string): { written: boolean; rolledBack?: string } {
  if (isGitTracked(file)) {
    throw new Error(`拒绝写入：${file} 被 git 跟踪（token 不得进任何被跟踪文件，验收 6）`);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const original = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const re = new RegExp(`${escapeRegExp(MARK_BEGIN)}[\\s\\S]*?${escapeRegExp(MARK_END)}\\n?`);
  const section = `${MARK_BEGIN}\n${sectionText.trimEnd()}\n${MARK_END}\n`;
  let next: string;
  if (re.test(original)) {
    next = original.replace(re, section); // 幂等替换
  } else {
    next = original + (original.endsWith("\n") || original === "" ? "" : "\n") + section; // 尾部追加（TOML 恒安全位置）
  }
  if (next === original) return { written: false };
  const backup = `${file}.agent-bus-backup`;
  if (fs.existsSync(file)) fs.copyFileSync(file, backup);
  try {
    fs.writeFileSync(file, next, "utf8");
    const verify = fs.readFileSync(file, "utf8");
    if (verify !== next) throw new Error("写后回读不一致");
    return { written: true };
  } catch (e) {
    fs.writeFileSync(file, original, "utf8"); // 失败回滚
    return { written: false, rolledBack: e instanceof Error ? e.message : String(e) };
  }
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ---------------------------------------------------------------------------
// 配置片段生成（templates/ 同构；bus init 直接输出文本）
// ---------------------------------------------------------------------------

export function maskToken(token: string): string {
  if (token.length <= 8) return "*".repeat(token.length);
  return `${token.slice(0, 4)}…${token.slice(-4)}（${token.length} 位）`;
}

export function snippetFor(ide: string, name: string, token: string, port: number, opts: { maskToken?: boolean } = {}): string {
  const shown = opts.maskToken ? maskToken(token) : token;
  const url = `http://127.0.0.1:${port}/mcp`;
  const header = `Authorization: Bearer ${shown}`;
  switch (ide) {
    case "claude-code":
      return [
        "# 首选 CLI：",
        `#   claude mcp add --scope user --transport http ${name} ${url} --header "${header}"`,
        "# 文件直改（~/.claude.json 建议走 CLI，手改有丢更新竞态）：",
        JSON.stringify({ mcpServers: { [name]: { type: "http", url, headers: { Authorization: `Bearer ${shown}` } } } }, null, 2),
      ].join("\n");
    case "cursor":
      return ["// .cursor/mcp.json", JSON.stringify({ mcpServers: { [name]: { url, headers: { Authorization: `Bearer ${shown}` } } } }, null, 2)].join("\n");
    case "codex":
      return [
        "# ~/.codex/config.toml（尾部追加恒安全；也可 codex mcp add）",
        `[mcp_servers.${name}]`,
        `url = "${url}"`,
        `http_headers = { "Authorization" = "Bearer ${shown}" }`,
        "# startup_timeout_sec 默认 10s，shim 冷启需显式调大",
      ].join("\n");
    case "minimax":
      return ["// ~/.minimax/mcp.json（http/streamable-http/sse 均 url+headers）", JSON.stringify({ mcpServers: { [name]: { type: "http", url, headers: { Authorization: `Bearer ${shown}` } } } }, null, 2)].join("\n");
    default:
      return [`# ${ide}：通用 Streamable HTTP 配置`, `url = "${url}"`, `header = "${header}"`].join("\n");
  }
}

/** 身份吊销即时面（2026-12-04 常政旨「继续开工」，SECURITY §3「吊销无即时面」销账）：
 *  盘面三处同步删——principals.json 双表（`principals` 认证主表［findPrincipal 的 hash 比对源，
 *  不删＝吊销不成立；acc-63④ 首跑实锚］＋`issued` 签发记录表）＋tokens.json（值.agent_id 匹配
 *  的键全删）。运行中 server 的内存态由调用方（POST /revoke 路由）同步删（findPrincipal 先查
 *  内存命中，只删盘＝已热身份仍可用——SECURITY §3 缺口本体）。返回删除计数；三面全零＝查无
 *  此 agent_id（显式报错不静默）。 */
export function revokePrincipal(home: string, agentId: string): { ok: true; issuedRemoved: number; tokensRemoved: number; principalsRemoved: number } | { ok: false; message: string } {
  const data = loadPrincipals(home);
  const issuedBefore = data.issued.length;
  data.issued = data.issued.filter((i) => i.agent_id !== agentId);
  const issuedRemoved = issuedBefore - data.issued.length;
  const principalsBefore = data.principals.length;
  data.principals = data.principals.filter((p) => p.agent_id !== agentId);
  const principalsRemoved = principalsBefore - data.principals.length;
  const tf = loadTokensFile(home);
  let tokensRemoved = 0;
  for (const key of Object.keys(tf.tokens)) {
    if (tf.tokens[key]!.agent_id === agentId) {
      delete tf.tokens[key];
      tokensRemoved++;
    }
  }
  if (issuedRemoved === 0 && principalsRemoved === 0 && tokensRemoved === 0) {
    return { ok: false, message: `查无此 agent_id：${agentId}（bus_seats/duty 可查在编名单）` };
  }
  if (issuedRemoved > 0 || principalsRemoved > 0) savePrincipals(home, data);
  if (tokensRemoved > 0) saveTokensFile(home, tf);
  return { ok: true, issuedRemoved, tokensRemoved, principalsRemoved };
}
