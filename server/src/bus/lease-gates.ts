// lease-gates.ts — 任务定位＋租约三闸（D1 fencing）（bus.ts 拆分步 2/5）
//
// factory 注入纪律同 ops-skeleton.ts（细案 §三 v2）：deps 解构同名＝函数体逐字零逻辑变更。
// deps 实测＝仅 rt（sessionOfTag 经 duty.js import）。
import { BusError } from "./errors.js";
import type { Runtime, WorkspaceCtx } from "../bus.js";
import type { Principal, Task } from "../store.js";
import { sessionOfTag } from "./duty.js";
import { isTerminal } from "./util.js";

export interface LeaseGatesDeps {
  rt: Runtime;
}

export function wireLeaseGates(deps: LeaseGatesDeps) {
  const { rt } = deps;
  function findTaskFor(principal: Principal, taskId: string): { ctx: WorkspaceCtx; task: Task } {
    // 先在 resolved/已观测工作区内找；跨工作区（未观测）即看不到（v1 隔离，B19）
    for (const key of principal.workspace_roots) {
      const ctx = rt.ws.get(key);
      const t = ctx?.tasks.get(taskId);
      if (ctx && t) return { ctx, task: t };
    }
    throw new BusError("TASK_NOT_FOUND", `任务不存在或不在你可见的工作区内：${taskId}（先 bus_status 查 holding/delegated_updates 里你持有的单）`, { task_id: taskId });
  }

  function checkLeaseForWrite(task: Task, agent: Principal): void {
    if (isTerminal(task.status)) {
      throw new BusError("TASK_TERMINAL", `任务已终态（${task.status}），不可再写入`, { task_id: task.task_id, terminal: task.status });
    }
    if (task.lease_owner === agent.agent_id) {
      if (task.status !== "claimed" && task.status !== "working") {
        // 拥有者字段残留异常态：按 LEASE_LOST 处理
        throw new BusError("LEASE_LOST", `租约已失效（当前 status=${task.status}），请从最后一个完整 artifact 继续`, {
          task_id: task.task_id,
          status: task.status,
          last_artifact: task.artifacts.at(-1)?.path ?? null,
          advice: "重新 bus_claim 认领后继续",
        });
      }
      return; // 现任 owner：epoch 天然匹配
    }
    if (task.owner_history.includes(agent.agent_id)) {
      // 曾是 owner：被回收/被接手（epoch 已变）→ LEASE_LOST（D1）
      throw new BusError("LEASE_LOST", `租约已被回收或被他人接手（当前 status=${task.status}${task.lease_owner ? `，持有者=${task.lease_owner}` : ""}）`, {
        task_id: task.task_id,
        status: task.status,
        holder: task.lease_owner ?? null,
        last_artifact: task.artifacts.at(-1)?.path ?? null,
        advice: "从最后一个完整 artifact 重开 session 继续，或放弃",
      });
    }
    throw new BusError("NOT_LEASE_OWNER", `你不是该任务的租约持有者（当前 owner=${task.lease_owner ?? "无"}；接手须等租约过期让出，或由 owner 取消后重认领）`, {
      task_id: task.task_id,
      owner: task.lease_owner ?? null,
    });
  }

  function checkLeaseOwnerEpoch(task: Task, agent: Principal): void {
    // 与 checkLeaseForWrite 相同语义；保留两个名字以贴合文档措辞（epoch 匹配＝现任 owner）
    checkLeaseForWrite(task, agent);
  }

  /** 池席护栏（立项卷方案 A·常政御批「全批」2026-11-22）：租约会话一致性——checkLeaseForWrite
   *  是 agent_id 级（IDE 级身份多会话共享），同 agent_id 的另一会话可冒领 claim 者名下任务的
   *  progress/complete/fail/cancel（t-0142 错置实弹：全面检查会话 sess-de-00007 冒领 KEYuser
   *  池书 sess-de-00008 承办单的 complete，seq 911）。claim 阶段 strict 已防（as_tag 须操作者
   *  自己点过的 tag）；此闸堵收尾/续约/取消端。
   *  放行三口：①无 as_tag（strict 宽限「已持有租约允许无 as_tag 收尾」现状语义保留）；②操作者
   *  tag == task.holder_session（claim/最近 progress 者本人）；③双 tag 解析到同一会话（防御）。
   *  接印不误伤：接印者等租约过期回 ready 后重新 claim（holder_session 随新 claim 更新）——
   *  章程现役接印流程语义。task.holder_session 为空（旧数据/无 as_tag claim）保守放行。 */
  function checkLeaseSession(task: Task, sessionTag: string | undefined, ctxKey?: string, agentId?: string): void {
    if (sessionTag === undefined) return;
    if (task.holder_session === undefined || task.holder_session === "") return;
    if (task.holder_session === sessionTag) {
      // P-s3-b（2026-11-23）：tag 字符串相等不再直放——同席名双会话（同 agent 两开同席、接印换 sid）
      // 时 tag 相等但占用 sid 已易主，旧会话冒领收尾/续约即 t-0142 形态。双方 sid 都解析得到才判
      // （任一侧缺 sid＝宁缺毋错维持放行——护栏不造新阻塞）。
      const sidOpNow = sessionOfTag(rt, sessionTag, ctxKey, agentId);
      // 比对锚=claim 时定格的 task.holder_sid（当前占用位查询在接印后会返回新会话 sid，
      // 二次反查同一条目恒相等——首版探针实证，须用定格值）。
      const sidAtClaim = task.holder_sid ?? null;
      if (sidOpNow !== null && sidAtClaim !== null && sidOpNow !== sidAtClaim) {
        throw new BusError(
          "LEASE_SESSION_MISMATCH",
          `同席名双会话冒领拦截（P-s3-b）：tag=${sessionTag} 当前占用 sid=${sidOpNow}，而租约 claim 时该席占用 sid=${task.holder_sid ?? "?"}——席已被另一会话接印/复用，旧会话不得继续操作在飞任务。接手请等租约过期后重领（epoch 新纪元），或由原会话收尾。`,
          { task_id: task.task_id, holder_session: task.holder_session, holder_sid: sidAtClaim, operator_tag: sessionTag, operator_sid: sidOpNow },
        );
      }
      return;
    }
    const sidOp = sessionOfTag(rt, sessionTag, ctxKey, agentId);
    const sidHolder = sessionOfTag(rt, task.holder_session, ctxKey, agentId);
    if (sidOp !== null && sidOp === sidHolder) return; // 同会话多 tag（防御口③；ws＋agent 精确解析——跨池同席名按任务工作区池优先）
    throw new BusError(
      "LEASE_SESSION_MISMATCH",
      `任务租约属会话（holder_session=${task.holder_session}），而操作者 tag=${sessionTag} 是同一 agent_id 的另一会话——多会话不得互相冒领收尾/续约/取消（t-0142 错置实弹护栏）。本人收尾请用 claim 时的 as_tag，或省略 as_tag（宽限条款）收尾。`,
      { task_id: task.task_id, holder_session: task.holder_session, operator_tag: sessionTag },
    );
  }

  return { findTaskFor, checkLeaseForWrite, checkLeaseOwnerEpoch, checkLeaseSession };
}
export type LeaseGatesOps = ReturnType<typeof wireLeaseGates>;
