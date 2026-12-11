// court.js — V7 值房（朝堂表／分组）＋V6 起居注。
// 自 derive.js 抽件（2026-12-04 外审批拆分件③·右相自营；行为零变化＝字面搬运）。
import { TERMINAL, isBusinessEvent, isWorkEvent } from "./core.js";

// ── V7 值房（政事堂五席都是谁 + 谁在干什么）───────────────────────────────

/** 在线状态阈值（推断，非事实——见 deriveCourt 返回值说明） */
export const PRESENCE = {
  /** 最近 N ms 内有动作 → 活跃 */
  activeMs: 5 * 60 * 1000,
  /** 超过 N ms 无动作 → 疑似离线 */
  idleMs: 30 * 60 * 1000,
};

/**
 * 朝堂表：把「名册 + 官职 + 事件流」合成一张「谁是谁、在干什么」的表。
 *
 * ⚠ 诚实边界：总线**不提供每个 agent 的在线状态**（`bus.lock` 只有总线自己的 pid/port）。
 * 所以 `presence` 是**推断**——由「该身份最后一次事件距今多久」得出，不是事实。
 * 界面必须标明这一点，不能让用户误以为「离线」＝确认未连接。
 *
 * ⚠ 分组：实测本机曾出现 29 个 `cursor-*` 外来代（R-A7 开发期 E2E 副作用），
 * 它们在册与否决定展示位置——**外来代默认折叠**，否则真正的五席被淹没。
 * 这沿用 §5.1 V1 的「外来代如实呈现、但不冒充在朝」口径。
 *
 * @param {object[]} courtRows roles.buildCourt() 的输出
 * @param {object[]} events
 * @param {Map<string,object>} tasks deriveTasks() 的输出
 * @param {number} [nowMs]
 * @returns {object[]}
 */
export function deriveCourt(courtRows, events, tasks, nowMs = Date.now()) {
  // 每个身份的最后活动时间 + 最后一条自述
  const lastAt = new Map(); // agent_id -> ms
  const lastName = new Map(); // agent_id -> 最后一条 progress summary
  const actionCount = new Map(); // agent_id -> 业务事件数
  // U4（12-11 UI 批）：该身份**有业务事件的**工作区集合。
  // 为什么要有它：/court 是跨工作区汇总（身份与 seq 空间本就全局），读者在 V7 看到某席时
  // 分不清「这行动作是哪个区的」。加这个字段供界面做**行级标注**（如「2 区」角标），
  // 而不是做「只看本卷」过滤——过滤会造出「切到 keyuser 只剩 2 席」的假象（席位是全局编制）。
  const wsKeys = new Map(); // agent_id -> Set<workspace_root>
  for (const ev of events) {
    const id = ev?.agent_id;
    if (typeof id !== "string") continue;
    const ms = Date.parse(ev.ts ?? "") || 0;
    if (ms > 0 && ms > (lastAt.get(id) ?? 0)) lastAt.set(id, ms);
    if (isBusinessEvent(ev)) {
      actionCount.set(id, (actionCount.get(id) ?? 0) + 1);
    }
    // U4：工作区归属只看**干活事件**（t-0512 P1 勘正）——原先误用 isBusinessEvent，
    // 而它把 agent.joined 也算进来（core.js:55 明写），于是「只在 A 区点卯过、之后全在
    // B 区干活」的席位会被算成两区都有动作，区数虚增（左相实测 45/54 身份受影响）。
    // 归属判断要的是「在该区干过活」，故用 isWorkEvent（只认 task.*）。
    if (isWorkEvent(ev)) {
      const wk = typeof ev.workspace_root === "string" ? ev.workspace_root : "";
      if (wk !== "") {
        let set = wsKeys.get(id);
        if (!set) {
          set = new Set();
          wsKeys.set(id, set);
        }
        set.add(wk);
      }
    }
    if (ev.kind === "task.progress" && typeof ev.payload?.summary === "string" && ev.payload.summary !== "") {
      if (ms >= (lastAt.get(id) ?? 0)) {
        lastName.set(id, { at: ev.ts, summary: ev.payload.summary, task_id: ev.task_id });
      }
    }
  }

  return courtRows.map((row) => {
    const id = row.agent_id;
    const ms = id === undefined ? undefined : lastAt.get(id);
    // ⚠ sinceMs 只用于**服务端判定档位**，绝不放进返回值：
    //   它是「相对现在」的量，每秒都在变 → 一旦下发，客户端做内容比较时永远判不等，
    //   useStable / React.memo 全部击穿（v0.2.2 实测踩过：court.0.last_seen_ms 4261271→4261295）。
    //   下发给客户端的只有**绝对时刻** last_seen_at（事件发生时刻，永不改变），
    //   相对时间由前端用 last_seen_at 现算——那份「多久前」本身就该随时间刷新。
    const sinceMs = ms === undefined ? undefined : nowMs - ms;

    let presence;
    if (id === "system") presence = "system";
    else if (sinceMs === undefined) presence = "never"; // 从无事件
    else if (sinceMs <= PRESENCE.activeMs) presence = "active";
    else if (sinceMs <= PRESENCE.idleMs) presence = "recent";
    else presence = "idle";

    // 该身份当前持有的任务（非终态 + 它是最后动过的/被委派的）
    const holding = [];
    if (id !== undefined) {
      for (const t of tasks.values()) {
        if (TERMINAL.has(t.status)) continue;
        const isHolder = t.last_actor === id || t.owner_history.includes(id);
        const isDelegatee = t.delegatee === id && t.status === "ready"; // 待接单也算「在它手上」
        if (isHolder || isDelegatee) {
          holding.push({
            task_id: t.task_id,
            status: t.status,
            intent_head: typeof t.intent === "string" ? t.intent.replace(/\s+/g, " ").slice(0, 80) : undefined,
          });
        }
      }
    }

    return {
      role_id: row.role.id,
      role_title: row.role.title,
      role_short: row.role.short,
      role_duty: row.role.duty,
      rank: row.role.rank,
      name: row.name,
      agent_id: row.agent_id,
      ide: row.ide,
      matched_by: row.matchedBy,
      in_roster: row.in_roster,
      /** 显式归档（左相 t-0126 R4）：与 in_roster 正交——归档席仍在册，编制面独立分组 */
      archived: row.archived === true,
      /** 章京已退役（单任务干完即散；仍在折叠区可查，不删——台账要能事后追） */
      zj_retired: row.zj_retired === true,
      /**
       * 现役（名册在册）vs 外来代（仅在历史事件里出现）——决定是否默认折叠。
       * 例外一：章京（工位会话）本就不在 issued 名册，但按章程 v1 §1 是编制内席位，
       *   **必须进前排**，否则「值房牌位」看不见章京＝纸面功能（判据：matchedBy==="zhangjing"）。
       * 例外二（压在例外一之上）：**退役章京**（名下已无在跑任务）落折叠区。
       *   否则「干完即散」只是纸面——前排会按月堆满死章京，与 29 个 cursor-* 同病。
       * 例外〇（压在全部之上，左相 t-0126 R4）：**显式归档**独立成组——归档席有正式出身
       *   与历史（in_roster 保持 true），既不进前排也**绝不落 foreign**（与真外来代两种语义）。
       */
      group: row.archived === true
        ? "archived"
        : (row.in_roster || row.matchedBy === "zhangjing") && row.zj_retired !== true ? "active" : "foreign",
      presence,
      // 不再下发 last_seen_ms（相对量，每秒变，会击穿前端内容比较）。
      // 只给绝对时刻，由前端算「多久前」。
      last_seen_at: ms === undefined ? undefined : new Date(ms).toISOString(),
      action_count: id === undefined ? 0 : (actionCount.get(id) ?? 0),
      last_words: id === undefined ? undefined : lastName.get(id),
      holding,
      // U4：该身份有业务事件的工作区（去重、排序后下发，供界面行级标注）。
      // 空数组＝没有业务事件（从未出现/只有 joined），界面不渲染角标。
      ws_keys: id === undefined ? [] : Array.from(wsKeys.get(id) ?? []).sort(),
    };
  });
}

/**
 * 朝堂分组：现役前排、外来代折叠计数（不展开时只给数量，避免 29 行噪音）。
 * @param {object[]} court deriveCourt 的输出
 * @returns {{active:object[], foreign:object[], foreign_count:number, foreign_with_actions:number}}
 */
export function groupCourt(court) {
  const active = [];
  const foreign = [];
  const archived = [];
  for (const c of court) {
    if (c.group === "foreign") foreign.push(c);
    else if (c.group === "archived") archived.push(c); // 左相 t-0126 R4：归档独立组，不混 foreign
    else active.push(c);
  }
  return {
    active,
    foreign,
    archived,
    archived_count: archived.length,
    foreign_count: foreign.length,
    // 有多少外来代真的产生过业务动作（有动作的更值得看）
    foreign_with_actions: foreign.filter((c) => c.action_count > 0).length,
  };
}

// ── V6 起居注 ─────────────────────────────────────────────────────────────

/**
 * 起居注：按任务归并的原始时间线（不折叠、不改写）。
 * @param {object[]} events
 * @returns {object[]}
 */
export function deriveChronicle(events) {
  // B3/P1：只回界面与测试真正消费的字段。
  // ViewChronicle 用 ts/kind/task_id/agent_id/payload_state/key；seq 是**全局定位键**
  // （routes.test.mjs 用 c.seq===4 定位事件、UI 也用它对齐水位），必须保留。
  // 删掉的是 seg/row 两个纯冗余数值——它们已合成进 key 作列表 key，无需单独下发（每事件约 30B）。
  return events.map((ev) => ({
    key: `${ev._seg ?? 0}:${ev._row ?? 0}`,
    seq: ev.seq,
    ts: ev.ts,
    kind: ev.kind,
    agent_id: ev.agent_id,
    task_id: ev.task_id,
    payload_state: ev._payload_state,
    // 外来代判定留给上层（需要名册），此处只透传 agent_id
  }));
}
