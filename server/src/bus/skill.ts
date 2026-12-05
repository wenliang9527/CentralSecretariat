// SKILL stub 化（orca B 吸收·甲案，2026-11-26 御裁「按推荐办」）——条款正文按版本下发
// ——B 级拆分 B1 顶层纯件（2026-11-28，拟案 v2 §1.4）迁自 bus.ts 顶层。
//
// 版本真源＝templates/skill-body.md 首行标记（server 与池 stub 都不另记版本号，防双源——
// 御史 t-0299 判读卷 §四.2 原文）；模板缺失＝skill 块整体缺席，读方零感知（orca
// 「Older runtimes send no next」降级哲学——开源快照/异地部署无模板不炸）。
// skillSeen 持久化于 <home>/skill-seen.json（挂账「重启重发一次」收口，2026-11-28）：重启后
// 不再重发全文；文件缺失/坏 JSON＝从零重发一次（旧内存态行为，无害降级）；写盘失败同样
// 降级回内存态。下发从「每会话恒载」降到「每 agent 每版本一次」的根治面不变。
import fs from "node:fs";
import path from "node:path";
import { writeJsonAtomic } from "../store.js";
import { templatePath } from "../paths.js";

const SKILL_BODY_PATH = templatePath("skill-body.md");
const SKILL_BRIEF_PATH = templatePath("skill-brief.md");
let skillCache: { version: string; brief: string; full: string } | null | undefined; // undefined=未加载 null=模板缺失/坏标记
let skillSeenCache: { path: string; map: Map<string, string> } | null = null; // agent_id → 已下发版本（按 home 隔离）
function skillSeenOf(home: string): { path: string; map: Map<string, string> } {
  const p = path.join(home, "skill-seen.json");
  if (skillSeenCache === null || skillSeenCache.path !== p) {
    const map = new Map<string, string>();
    try {
      const raw = JSON.parse(fs.readFileSync(p, "utf8")) as Record<string, unknown>;
      for (const k of Object.keys(raw)) if (typeof raw[k] === "string") map.set(k, raw[k] as string);
    } catch { /* 缺文件/坏 JSON＝全员首轮重发一次（无害） */ }
    skillSeenCache = { path: p, map };
  }
  return skillSeenCache;
}
export function skillBlockFor(agentId: string, home: string, mode: "brief" | "full" = "brief"): { version: string; body: string } | undefined {
  let cur = skillCache;
  if (cur === undefined) {
    try {
      const full = fs.readFileSync(SKILL_BODY_PATH, "utf8");
      const v = full.match(/skill-body-v(\d+\.\d+\.\d+)/)?.[1];
      let brief = full;
      try { brief = fs.readFileSync(SKILL_BRIEF_PATH, "utf8"); } catch { /* brief 缺失时降级 full */ }
      cur = v !== undefined ? { version: v, brief, full } : null;
    } catch { cur = null; }
    skillCache = cur;
  }
  if (cur === null) return undefined;
  const seen = skillSeenOf(home).map;
  const seenKey = mode === "full" ? `${cur.version}:full` : cur.version;
  if (seen.get(agentId) === seenKey) return undefined;
  seen.set(agentId, seenKey);
  try { writeJsonAtomic(skillSeenOf(home).path, Object.fromEntries(seen)); } catch { /* 写盘失败＝内存态降级 */ }
  return { version: cur.version, body: mode === "full" ? cur.full : cur.brief };
}
