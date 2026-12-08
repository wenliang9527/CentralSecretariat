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

// ---- RLY-02（Phase 2 线B④，t-0468）：revokePrincipal 两阶段提交（事务日志）----
// 病灶（方案卷 §五·RLY-02 步骤 2）：三面删除（principals 双表＋tokens.json）顺序执行、无任何
// 崩溃恢复——savePrincipals 落盘后、saveTokensFile 之前进程死＝**半吊销态**（认证主表已删＝
// 401 已生效，但 tokens.json 明文残留＝明文凭据泄漏面仍在；反向残留则身份复活）。
// 修法：**两阶段提交**——第 1 阶段写事务日志（revoke-tx.jsonl，append-only，含待删 agent_id
// 与三面快照计数）；第 2 阶段逐面执行；全部完成后删日志。崩溃后启动对账按日志**续删**（幂等
// 重放：filter 对已删面是 no-op），日志消失＝事务完成。回滚面：日志可忽略（旧文件格式兼容）。

/** 吊销事务日志路径（<home>/revoke-tx.jsonl）。 */
export const REVOKE_TX_FILE = "revoke-tx.jsonl";

export function revokeTxPath(home: string): string {
  return path.join(home, REVOKE_TX_FILE);
}

/** 对账安全上限：单次启动最多折叠的事务行数（防失控日志把启动拖死；触发即落告警）。 */
export const REVOKE_TX_RECONCILE_LIMIT = 64;

/** 可注入观察钩子（acc-74①-b P1-2「日志先行」锚用）：applyRevokeFace 之前读盘可观测
 *  prepared 中间态；默认 no-op，测试注入。返回后继续执行面。 */
export let revokeApplyObserver: (() => void) | null = null;
export function setRevokeApplyObserver(fn: (() => void) | null): void {
  revokeApplyObserver = fn;
}

/** 单笔事务形态（P1-3 多笔语义：tx_id 唯一标识一笔，done 折叠不删文件）。 */
export interface RevokeTxEntry {
  txId: string;
  agentId: string;
  startedAt: string;
}

/** 读所有未完成（prepared）事务——按文件行序（先来先服务），坏行跳过（同 outbox fail-safe）。
 *  done 行不返回；**不做 per-agent 最后行折叠**：同一 agent 多笔并存也逐笔返回（对账逐笔
 *  apply 幂等无害，少一笔才是事故——P1-3「静默丢弃另一笔」病灶的读侧根治）。 */
export function readPendingRevokeTxs(home: string): RevokeTxEntry[] {
  let raw: string;
  try {
    raw = fs.readFileSync(revokeTxPath(home), "utf8");
  } catch {
    return []; // 无日志＝无未完成事务（常态）
  }
  const out: RevokeTxEntry[] = [];
  for (const line of raw.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const j = JSON.parse(line) as { tx_id?: unknown; agent_id?: unknown; state?: unknown; started_at?: unknown };
      if (typeof j.agent_id === "string" && j.agent_id !== "" && j.state === "prepared") {
        out.push({
          txId: typeof j.tx_id === "string" && j.tx_id !== "" ? j.tx_id : `tx-${j.agent_id}`,
          agentId: j.agent_id,
          startedAt: typeof j.started_at === "string" ? j.started_at : "",
        });
      }
    } catch {
      continue; // 坏行跳过（尾行截断容忍同口径）
    }
  }
  return out;
}

/** 兼容旧读面：取第一笔（对账与告警主消费走 readPendingRevokeTxs）。 */
export function readPendingRevokeTx(home: string): RevokeTxEntry | null {
  return readPendingRevokeTxs(home)[0] ?? null;
}

/** 两阶段·第 1 段：落事务日志（意图先行）。append-only 一笔一行（P1-3 多笔语义）。 */
function writeRevokeTx(home: string, agentId: string, nowIso: string): string {
  fs.mkdirSync(home, { recursive: true });
  const txId = `tx-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
  fs.appendFileSync(revokeTxPath(home), JSON.stringify({ schema_version: SCHEMA_VERSION, tx_id: txId, agent_id: agentId, state: "prepared", started_at: nowIso }) + "\n", "utf8");
  return txId;
}

/** 两阶段·第 3 段：事务完成**改写状态行**为 done（不删文件——删整文件会连带抹掉并存的其他
 *  prepared 笔，P1-3 病灶）。返回三态（t-0473 二检 P2-1：false 一词两种含义会误导调用方）：
 *  · "folded"：本笔折 done 成功；
 *  · "absent"：目标行不在盘（已被并发收口）——非失败态，调用方不告警；
 *  · "failed"：读/写失败（磁盘满/占用）——调用方落告警并跳出循环，下轮启动重试。 */
function clearRevokeTx(home: string, txId: string): "folded" | "absent" | "failed" {
  try {
    const raw = fs.readFileSync(revokeTxPath(home), "utf8");
    const lines = raw.split("\n").filter((l) => l.trim() !== "");
    const next: string[] = [];
    let hit = false;
    for (const line of lines) {
      try {
        const j = JSON.parse(line) as { tx_id?: unknown; state?: unknown };
        if (!hit && j.state === "prepared" && j.tx_id === txId) {
          const o = JSON.parse(line) as Record<string, unknown>;
          o.state = "done";
          o.done_at = new Date().toISOString();
          next.push(JSON.stringify(o));
          hit = true;
          continue;
        }
      } catch { /* 坏行原样保留 */ }
      next.push(line);
    }
    if (!hit) return "absent"; // 目标行不在（已被并发收口）：非失败态
    fs.writeFileSync(revokeTxPath(home), next.join("\n") + "\n", "utf8");
    return "folded";
  } catch {
    return "failed"; // 读/写失败：如实报败（P1-1：调用方跳出循环落告警，下轮启动重试）
  }
}

/** 启动对账挂点：逐笔幂等续删（三面 filter 对已删面是 no-op）→ 按 tx_id 折叠 done。
 *  返回续删的 agent_id 列表（调用方落启动期告警）＋未收口告警。
 *  P1-1：循环有上限（REVOKE_TX_RECONCILE_LIMIT）＋单笔失败即跳出（日志保留，下轮启动重试）
 *  ——宁可留未完成事务，不可让总线起不来。上限判定单点在循环头部（t-0473 二检 P2-2：
 *  两处判定＝下次改上限漏一处）。 */
export function reconcileRevokeTx(home: string, nowIso: string): { done: string[]; warnings: string[] } {
  const done: string[] = [];
  const warnings: string[] = [];
  let iterations = 0;
  for (;;) {
    const pending = readPendingRevokeTxs(home);
    if (pending.length === 0) break;
    if (iterations >= REVOKE_TX_RECONCILE_LIMIT) {
      warnings.push(`吊销事务对账达上限 ${REVOKE_TX_RECONCILE_LIMIT} 笔仍有 ${pending.length} 笔未收口——余下留待下次启动重试`);
      break;
    }
    iterations += 1;
    const tx = pending[0]!;
    let failed = false;
    try {
      applyRevokeFace(home, tx.agentId);
    } catch (e) {
      failed = true; // apply 抛错（磁盘满/占用）：日志保留（意图不丢），跳出循环落告警
      warnings.push(`吊销事务续删失败 tx=${tx.txId} agent=${tx.agentId}：${e instanceof Error ? e.message : String(e)}（日志保留，下次启动重试）`);
    }
    if (!failed) {
      if (revokeApplyObserver) revokeApplyObserver(); // P1-2 锚：apply 后、done 折叠前的可观测窗口
      const folded = clearRevokeTx(home, tx.txId);
      if (folded === "failed") {
        warnings.push(`吊销事务收口写失败 tx=${tx.txId} agent=${tx.agentId}（apply 已生效、日志未折——幂等续删下轮启动重试兜底）`);
        break; // P1-1：写不进即跳出——绝不无限重试刷盘
      }
      // folded / absent 均按本笔收口计（absent＝已被并发收口，非失败态不告警）
      if (!done.includes(tx.agentId)) done.push(tx.agentId);
    } else {
      break;
    }
  }
  void nowIso;
  return { done, warnings };
}

/** 三面执行体（两阶段·第 2 段）——revokePrincipal 与启动对账 reconcileRevokeTx 共用：
 *  幂等（filter/delete 对已删面是 no-op），崩溃后重放安全。 */
function applyRevokeFace(home: string, agentId: string): { issuedRemoved: number; tokensRemoved: number; principalsRemoved: number } {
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
  if (issuedRemoved > 0 || principalsRemoved > 0) savePrincipals(home, data);
  if (tokensRemoved > 0) saveTokensFile(home, tf);
  return { issuedRemoved, tokensRemoved, principalsRemoved };
}

export function revokePrincipal(home: string, agentId: string): { ok: true; issuedRemoved: number; tokensRemoved: number; principalsRemoved: number } | { ok: false; message: string } {
  // RLY-02 两阶段第 1 段：意图先行（先落日志再动手——崩在任意点，启动对账都能续删收口）
  const txId = writeRevokeTx(home, agentId, new Date().toISOString());
  if (revokeApplyObserver) revokeApplyObserver(); // P1-2 锚观察窗：日志已落、三面未动
  const r = applyRevokeFace(home, agentId);
  if (r.issuedRemoved === 0 && r.principalsRemoved === 0 && r.tokensRemoved === 0) {
    clearRevokeTx(home, txId); // 查无此人＝事务无效果，撤意图（不留给对账当幽灵）
    return { ok: false, message: `查无此 agent_id：${agentId}（bus_seats/duty 可查在编名单）` };
  }
  clearRevokeTx(home, txId); // 第 3 段：完成判据＝本笔折 done（不删文件——并存他笔不受累）
  return { ok: true, ...r };
}

// ---- SX-02 admin capability（Phase 2 线B③，2026-12-07 常政「Phase 2 先开工」）----
// 吊销闸判据单源：跨身份吊销须本机 admin capability 文件在位（<home>/admin-capability.json，
// { schema_version, granted_at } 且 granted_at 为合法时间串——缺字段/坏 JSON/非对象一律视为无授权，
// 安全向宁可重铸不误放）。capability 是**常驻授权**非一次性票：吊销成功不消费文件，回收＝删文件。
// 老三步（stop→改盘→up）保留为无授权兜底（SECURITY §3 如实登记）。bin revoke CLI 与 /revoke
// 端点共用本函数（同判据三面同改——「修一处红三处」防清单）。
export const ADMIN_CAPABILITY_FILE = "admin-capability.json";

/** admin capability 判定（单源判据）。合法文件＝JSON 对象＋granted_at 非空字符串（形态宽松：
 *  Date.parse 可解析才认——乱串视为无授权）；读不到/坏文件＝false（安全向）。 */
export function hasAdminCapability(home: string): boolean {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(home, ADMIN_CAPABILITY_FILE), "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return false; // 读不到/坏 JSON/空文件＝无授权（不静默放行）
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return false;
  const grantedAt = (raw as { granted_at?: unknown }).granted_at;
  return typeof grantedAt === "string" && grantedAt.trim() !== "" && !Number.isNaN(Date.parse(grantedAt));
}

/** SX-02 限流预检：该 (ide,name) 是否已签发（幂等复用形态）——限流闸只拦**新铸**，复用照 200
 *  不占额（零配置接入体验不破；判据与 mintPrincipal 幂等键一致）。 */
export function isKnownIssued(home: string, ide: string, name: string): boolean {
  return loadPrincipals(home).issued.some((i) => i.ide === ide && i.name === name);
}

/** 授权提示文案（403 可行动性）：怎么给授权、无授权时怎么吊销。三面共用同一句。 */
export function adminCapabilityHint(): string {
  return `跨身份吊销须 admin capability：在 ~/.agent-bus/admin-capability.json 写 {"granted_at":"<ISO 时间>"}（常驻授权，回收＝删文件）；无授权时只可吊销自己（轮换＝bus init 重铸），或老三步 stop→改盘→up`;
}
