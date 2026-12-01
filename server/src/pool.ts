// pool.ts — 项目身份池（P-b，《项目身份池与会话级身份提案-v1》§2，t-0043 (c) 案定案）
//
// 一句话：**每项目一套身份编制（默认 5 席），池定义＋席占用（occupancy）同文件**，
// 集中存放 `<home>/identity-pools/<safe-wsKey>.json`（t-0041 硬约束 2 方案 A：server 写入面只覆盖 home）。
//
// ── 关键定案（审链留痕）───────────────────────────────────────────────────
//   · **池席不进 duty.json**（t-0043 硬冲突 A/B，采参议 (c) 案）：DutyEntry.seal 必填＋generateTag
//     无 seal 即崩——池席「无封号」塞进 P2 表＝写成功读不回；占用落池文件，双源查询两条干净路径；
//   · **池席无 seal**：不适用 V2 名册校验（不是朝堂编制），opCheckin 池路径不走 sealMismatch——
//     校验＝「workspace 必填＋归一 ＋ 池内该席空闲」；CheckinResult.seal 池路径填 "pool" 占位（仅回执）；
//   · **「池」前缀席名**（t-0042 三硬冲突消解）：池中书/池参议/池章京甲/池章京乙/池访客——全局 seats
//     find 不会误命中；前缀是迁移期消歧手段，终态（御史制）去前缀（提案 §10）；
//   · **池内互斥**＝occupancy 同席至多一条（复用 opCheckin「同席×工作区」互斥语义，判定面在池文件）；
//   · **池休眠随项目整体挂起**（§6.6）：无独立 idle 判定、桥自动挂印不适用池占用——占用可见＋显式接印；
//   · **workspace_roots 校验**（§2.2 定案）：调用方 principal 需观测过本项目（join 时序由点卯仪式
//     第一步 bus_status 保证）；pool 文件名做安全化（registry key 含冒号/斜杠不能直接做文件名）。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { SCHEMA_VERSION, writeJsonAtomic } from "./store.js";
import { normalizeWorkspaceRoot } from "./workspace.js";

export const POOL_SCHEMA_VERSION = 1;

/** 池席位定义（默认 5 席模板，常政钦定沿用现行称谓＋「池」前缀——t-0042 定案） */
export interface PoolSeatDef {
  seat: string;
  desc?: string;
}

/** 席占用（领取记录；occupancy 同席至多一条＝池内互斥） */
export interface PoolOccupancy {
  seat: string;
  agent_id: string;
  tag?: string; // 池席 as_tag 即席名本身（不经 generateTag seal 链，t-0043 件 B）；预留显式 tag
  session_id?: string; // 桥池路由源（P-b）：池席 session_id 入路由
  claimed_at: string; // UTC ISO Z
  acting?: boolean; // 代当（本源身份认他席）——仅显式 acting:true 落字段（默认不写≠默认 true，t-0060 §5.3.2 注释对齐）；留字段与 duty 口径对齐
  bridge_seen_at?: string; // 桥心跳（写池文件；自动挂印不适用池占用）
}

export interface PoolFile {
  schema_version: number;
  workspace_key: string; // registry 同款小写 key（归一化写入）
  seats: PoolSeatDef[];
  occupancy: PoolOccupancy[];
}

/** 默认 5 席模板（常政钦定；项目建军件可覆盖——KEYuser 可改特色席） */
export const DEFAULT_POOL_SEATS: PoolSeatDef[] = [
  { seat: "池中书", desc: "本项目入口/分拣/旨意承接（全局中书仍是转呈枢纽，池中书是就地入口）" },
  { seat: "池参议", desc: "本项目复核组织——只做项目内自查/组织复核，不构成跨源 L1 独立复核；组织复核属「省审」（章程 §85 项目层）" },
  { seat: "池章京甲", desc: "执行岗（编制岗位，持久——与台账一次性章京工位不同层）" },
  { seat: "池章京乙", desc: "并行执行岗" },
  { seat: "池访客", desc: "机动/临时协作：到场领活、走人离席（与全局访客语义同族）" },
];

/** 池文件名安全化：registry key 含 ":"/"/" 不能直接做文件名——保留可读前缀＋hash 防碰撞/超长 */
export function poolFileNameOf(wsKey: string): string {
  const safe = wsKey.replace(/[^a-z0-9._-]/g, "_").slice(0, 40).replace(/_+$/, "");
  const h = crypto.createHash("sha256").update(wsKey, "utf8").digest("hex").slice(0, 8);
  return `${safe || "pool"}-${h}.json`;
}

export function poolDirOf(home: string): string {
  return path.join(home, "identity-pools");
}

export function poolPathOf(home: string, wsKey: string): string {
  return path.join(poolDirOf(home), poolFileNameOf(wsKey));
}

/** 按 registry key 读池（规范化；读不到 → undefined；坏 JSON → undefined 不抛——点卯入口不能死） */
export function loadPool(home: string, wsKey: string): PoolFile | undefined {
  let text: string;
  try {
    text = fs.readFileSync(poolPathOf(home, wsKey), "utf8");
  } catch {
    return undefined;
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // BOM 坑（PowerShell 手编三连）
  try {
    const parsed = JSON.parse(text) as Partial<PoolFile>;
    if (parsed === null || typeof parsed !== "object" || !Array.isArray(parsed.seats)) return undefined;
    return {
      schema_version: POOL_SCHEMA_VERSION,
      workspace_key: typeof parsed.workspace_key === "string" ? parsed.workspace_key : wsKey,
      seats: parsed.seats.filter((s) => s !== null && typeof s === "object" && typeof (s as PoolSeatDef).seat === "string"),
      occupancy: Array.isArray(parsed.occupancy)
        ? parsed.occupancy.filter(
            (o) =>
              o !== null && typeof o === "object" &&
              typeof (o as PoolOccupancy).seat === "string" && typeof (o as PoolOccupancy).agent_id === "string",
          )
        : [],
    };
  } catch {
    return undefined;
  }
}

export function savePool(home: string, wsKey: string, pool: PoolFile): void {
  fs.mkdirSync(poolDirOf(home), { recursive: true });
  writeJsonAtomic(poolPathOf(home, wsKey), pool);
}

/** 列全部池（面板池矩阵／桥池路由源：一次 readdir） */
export function listPools(home: string): PoolFile[] {
  let names: string[];
  try {
    names = fs.readdirSync(poolDirOf(home));
  } catch {
    return [];
  }
  const out: PoolFile[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(poolDirOf(home), name), "utf8")) as Partial<PoolFile>;
      if (parsed !== null && typeof parsed === "object" && Array.isArray(parsed.seats) && typeof parsed.workspace_key === "string") {
        out.push({
          schema_version: POOL_SCHEMA_VERSION,
          workspace_key: parsed.workspace_key,
          seats: parsed.seats,
          occupancy: Array.isArray(parsed.occupancy) ? parsed.occupancy : [],
        });
      }
    } catch {
      /* 坏池文件跳过不抛（面板/路由不能因一个坏文件死） */
    }
  }
  return out;
}

/**
 * 铸池（设分堂）：存在即原样返回不覆盖（幂等——重复设分堂不重置占用）。
 * @returns {pool, minted}
 */
export function mintPool(home: string, wsKey: string, seats: PoolSeatDef[] = DEFAULT_POOL_SEATS): { pool: PoolFile; minted: boolean } {
  const existing = loadPool(home, wsKey);
  if (existing !== undefined) return { pool: existing, minted: false };
  const pool: PoolFile = { schema_version: POOL_SCHEMA_VERSION, workspace_key: wsKey, seats, occupancy: [] };
  savePool(home, wsKey, pool);
  return { pool, minted: true };
}

/** workspace 参数 → 池查找键（缺失即拒的「缺失」由调用方判；这里只归一） */
export function normalizePoolWsKey(raw: string): string {
  return normalizeWorkspaceRoot(raw).key;
}
