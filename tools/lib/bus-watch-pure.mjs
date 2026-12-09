// tools/lib/bus-watch-pure.mjs — bus-watch 纯函数层（QX-03 线A② 拆分第一层，t-0484）
//
// 拆分纪律（方案卷 §六·QX-03）：bus-watch.mjs（1432 行）按 discover/deliver/cursor/watch-loop
// 拆分保留单一席位表。本模块是拆分第一步：**纯函数层出册**——这些函数零 IO、零外部态，
// 原先内嵌在 bus-watch.mjs，五个测试用「读全文抽函数体 eval」的 extract 法测（脆弱：签名漂移
// 靠报错才知道，且 bus-watch.mjs 里 import 不可用导致函数不能直接引用模块态）。
// 出册后测试改为**直 import**（源码单真源不变——测试不复制实现），extract 法退役。
//
// 本模块**不得** import bus-watch.mjs（会真跑值守器——import 守卫挡着但依赖方向也不对：
// 纯函数层是被 bus-watch 反向依赖的底座）。依赖只允许 node 内置与字面量。
//
// 迁移纪律：**逐字搬迁，零逻辑变更**（2026-12-08 基线）。bus-watch.mjs 保留 re-export 以保
// 既有测试抽取面平滑过渡（test-all 矩阵行不拆，测试文件改造随本批）。

// ── mimo exec 纯函数（test-mimo-exec.mjs 咬住的两面）────────────────────────
// 命令行拼装（参数数组由 Node 自做 Windows 引号转义＝sid 注入面治本）＋终态判定。
function buildMimoExecCmdline(cliCmd, sid, cueFile) {
  return [
    cliCmd,
    "run",
    "--session",
    sid,
    "--dangerously-skip-permissions",
    "--format",
    "json",
    `A cue message for you has been saved to the local file ${cueFile.replace(/\\/g, "/")} . Read that file with your Read tool and follow the instructions inside it. After finishing, reply with: exec-cue-done`,
  ];
}
function parseMimoExecOut(code, out) {
  const hasFinish = /"type"\s*:\s*"step-finish"/.test(out ?? "");
  if (code !== 0 || !hasFinish) {
    return {
      ok: false,
      detail: `exit=${code}${hasFinish ? "" : "，无 step-finish 终态"}：${(out ?? "").slice(0, 200)}`,
    };
  }
  return { ok: true, detail: "exit=0 step-finish" };
}
// sid 白名单（t-0340 左相 P1-1 纵深②）：`&`/`|`/`>`/`%…%` 等命令注入字符一律拒——exec 侧不投（拍窗兜底接力）。
// 写入侧治本（opCheckin session_id 软警告）在 server 侧，与本拦截分工＝写入侧警、执行侧拦。
const MIMO_SID_RE = /^ses_[A-Za-z0-9._-]+$/;

// ── codex exec 纯函数（test-codex-exec.mjs 咬住的面）────────────────────────
// 两形态实锚差（t-0354 实考据）：顶层 exec 有 -s/--sandbox 与 -C/--cd；exec **resume 无此二项**（0.168.0
// 实锚，硬传即参数错）——resume 形态沙箱走 config.toml 默认（继承原会话档）；--ephemeral 两形态都禁。
function buildCodexExecCmdline(cliCmd, threadId, outFile, wsDir, cue, fallbackDir) {
  const common = ["--skip-git-repo-check", "--json", "-o", outFile];
  if (threadId) {
    // resume 形态：exec resume [OPTIONS] [SESSION_ID] [PROMPT]——无 -s/-C（实锚），prompt 收尾
    return [cliCmd, "exec", "resume", threadId, ...common, cue];
  }
  // 新会话形态：exec [OPTIONS] [PROMPT]——-s workspace-write（执行面收紧）＋-C 锚工作区。
  // 右相 t-0354 检 P1 代修（同源非独立，御史复验）：SEATS codex 行 ws:null，null 传 spawn args 在
  // Windows 被转成字面量 "null" → `codex exec -C null` 目录不存在必败 → pending 重投死循环。
  // 兜 fallbackDir（值守器启动锚定的仓库根＝代跑单的正当 cwd）；测试与现役参数脱节课：六锚原用真
  // 路径没咬住 null 形态，test-codex-exec 补 null 形态锚。fallbackDir 由调用方传入（本模块零仓库
  // 路径耦合——纯函数层不得引用 REPO 模块态）。
  return [cliCmd, "exec", "-s", "workspace-write", "-C", wsDir ?? fallbackDir, ...common, cue];
}
function parseCodexExecOut(code, out) {
  const hasFinish = /"type"\s*:\s*"turn\.completed"/.test(out ?? "");
  const threadM = (out ?? "").match(/"type"\s*:\s*"thread\.started"\s*,\s*"thread_id"\s*:\s*"([0-9a-f-]+)"/);
  if (code !== 0 || !hasFinish) {
    return {
      ok: false,
      threadId: threadM?.[1] ?? null,
      detail: `exit=${code}${hasFinish ? "" : "，无 turn.completed 终态"}：${(out ?? "").slice(0, 200)}`,
    };
  }
  return { ok: true, threadId: threadM?.[1] ?? null, detail: "exit=0 turn.completed" };
}

// ── codex queue 查重纯函数（test-codex-exec.mjs 的 queue 面）────────────────
function codexQueueSeqAnchor(cue) {
  const m = String(cue ?? "").match(/seq (\d+)→/);
  return m ? m[1] : null; // cue 首行「（seq 2694→2694）」——同批重投 seq 恒同；无锚不查（降级照投）
}
function codexQueueHit(rows, seqAnchor) {
  if (!seqAnchor) return null;
  const needle = `seq ${seqAnchor}→`;
  return rows.filter((p) => typeof p === "string" && p.includes(needle)).length;
}

// ── 乙'消费证据探针纯函数（test-consume-evidence.mjs 咬住的三面）────────────
// 「判失能不判关窗」——目标席是否还在消费，证据在盘上不在 presence 里。codex 三面：队列积压行数
// ＋最旧行龄＋投递 pending 龄。
function extractQueueSeq(payload) {
  const m = String(payload ?? "").match(/seq (\d+)→/);
  return m ? Number(m[1]) : null;
}
function backlogBySeq(rows, nowMs, maxAgeMs = 24 * 3_600_000) {
  // 清点积压：total/bySeq/最旧行龄/stale（行龄超 maxAgeMs——默认 24h）。行形态兼容裸 payload
  // 串与 {payload_json, created_at_ms} 两态（测试夹具）。
  let oldestAgeMs = 0;
  const bySeq = {};
  let stale = 0;
  for (const r of rows ?? []) {
    const payload = typeof r === "string" ? r : r?.payload_json;
    if (typeof payload !== "string") continue;
    const seq = extractQueueSeq(payload);
    const key = seq === null ? "?" : String(seq);
    bySeq[key] = (bySeq[key] ?? 0) + 1;
    const createdAt = typeof r === "object" ? Number(r?.created_at_ms ?? 0) : 0;
    const age = createdAt > 0 ? Math.max(0, nowMs - createdAt) : 0;
    if (age > oldestAgeMs) oldestAgeMs = age;
    if (createdAt > 0 && nowMs - createdAt > maxAgeMs) stale += 1;
  }
  const total = Object.values(bySeq).reduce((a, b) => a + b, 0);
  return { total, stale, bySeq, oldestAgeMs };
}
const STALL_MIN_BACKLOG = 10; // 积压 ≥10 行＝连续多批无人接（正常 writerHeld 期 1–3 行内消化，误报线留余量）
const STALL_MIN_AGE_MS = 24 * 3_600_000; // 最旧行 ≥24h（任务侧 A10=1h，24h 前的批必已终态）
function judgeConsumptionStall(
  backlog,
  { minBacklog = STALL_MIN_BACKLOG, minAgeMs = STALL_MIN_AGE_MS } = {},
) {
  // 「疑似未消费」判据（左相 t-0421 他案三）：积压达量且最旧行超龄。只报疑似不定性关窗
  // （池乙 t-0422 边界③）；降级安全向：行无时间戳（oldestAgeMs=0）不判停滞。
  if (!backlog || backlog.total < minBacklog) return { stalled: false };
  if (backlog.oldestAgeMs < minAgeMs) return { stalled: false };
  return {
    stalled: true,
    reason: `疑似未消费：队列积压 ${backlog.total} 条（最旧 ${Math.round(backlog.oldestAgeMs / 3_600_000)}h）——目标席可能失能（乙'消费证据），催办会自动跟进，建议人工复核`,
  };
}

// ── 桥近窗投递查重纯函数（test-bridge-dedup.mjs 咬住的三件）────────────────
// 窗口常量随函数出册（旧形态 BRIDGE_DEDUP_WINDOW_MS 是 bus-watch 模块态——纯函数层自带默认，
// 调用方（bus-watch 主壳）保持原值 10min 不变）。
const BRIDGE_DEDUP_WINDOW_MS = 10 * 60 * 1000; // 桥 tick 2min＋受方认领秒~分钟——10min 窗盖住全部竞态；超窗补投兜底
function bridgeWakeTaskAnchors(cue) {
  const hits = String(cue ?? "").match(/\bt-\d{3,6}/g);
  return hits ? [...new Set(hits)] : []; // cue「定向单：t-0365」——多单抽全、去重
}
function bridgeLogRecentHitRows(lines, anchors, nowMs) {
  const windowMs = BRIDGE_DEDUP_WINDOW_MS;
  if (anchors.length === 0) return [];
  return lines.filter((line) => {
    const m = line.match(/^(\d{4}-\d{2}-\d{2}T[\d:.]+Z)/);
    if (!m) return false;
    const t = Date.parse(m[1]);
    if (!Number.isFinite(t) || nowMs - t > windowMs) return false;
    return anchors.some((a) => line.includes(`"taskId":"${a}"`)); // 只认投递面记录，池心跳/tick 杂行不命中
  });
}

// ── 池席 discover 判据纯函数（test-pool-ws-scope.mjs 咬住）──────────────────
// t-0363：按池文件 workspace_key 过滤（不再「在场门卫」）；全量扫完再判（不首个 return）；
// 零命中抛「未在座」；条目 workspace_key 缺失/非法不参与匹配并留痕。
function pickPoolSeatOccupancy(rows, agentId, wantWs) {
  const norm = (p) =>
    String(p ?? "")
      .replace(/\\/g, "/")
      .toLowerCase()
      .replace(/\/+$/, "");
  const want = norm(wantWs);
  const hits = [];
  let wsKeyMissing = 0;
  for (const p of rows ?? []) {
    const fileWs = norm(p?.workspace_key);
    if (fileWs === "") {
      wsKeyMissing += 1;
      continue;
    }
    if (fileWs !== want) continue;
    const occ = (p?.occupancy ?? []).find((o) => o?.agent_id === agentId);
    if (occ) hits.push({ file: p?.__file ?? "?", occ });
  }
  return { hits, wsKeyMissing };
}

// ── mimo exec sid 白名单（纵深②）────────────────────────────────────────────
function mimoSidCompliant(sid) {
  return typeof sid === "string" && MIMO_SID_RE.test(sid);
}

export {
  buildMimoExecCmdline,
  parseMimoExecOut,
  MIMO_SID_RE,
  mimoSidCompliant,
  buildCodexExecCmdline,
  parseCodexExecOut,
  codexQueueSeqAnchor,
  codexQueueHit,
  extractQueueSeq,
  backlogBySeq,
  judgeConsumptionStall,
  STALL_MIN_BACKLOG,
  STALL_MIN_AGE_MS,
  bridgeWakeTaskAnchors,
  bridgeLogRecentHitRows,
  BRIDGE_DEDUP_WINDOW_MS,
  pickPoolSeatOccupancy,
};
