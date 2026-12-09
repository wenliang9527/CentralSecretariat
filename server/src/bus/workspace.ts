// workspace.ts — 工作区注册/观测/解析＋systemPrincipal/close（bus.ts 拆分步 2/5）
//
// factory 注入纪律同 ops-skeleton.ts（细案 §三 v2）：deps 解构同名＝函数体逐字零逻辑变更。
// deps 按逐函数闭包引用实核定（左相 t-0423 表基础上补 opts.streamOpts——registerWorkspace
// 的 EventStream 构造捕获它，实测表漏项以源码为准）。
import { BusError } from "./errors.js";
import type { ClientInfoSelfReport, Runtime, WorkspaceCtx } from "../bus.js";
import type { Principal } from "../store.js";
import { SCHEMA_VERSION, saveWorkspacesFile, EventStream, LedgerStore, SnapshotStore } from "../store.js";

/** resolveAndObserve 消费的内部舱口窄面（bus.ts RuntimeInternals 本地接口的结构投影——
 *  舱口七件签名零变化约束不变，此处只声明本模块实际调用的三件） */
interface InternalsForWorkspace {
  registerWorkspace(key: string, root: string): WorkspaceCtx;
  observe(principal: Principal, key: string): void;
  emit(ctx: WorkspaceCtx, partial: { kind: "agent.joined"; agent_id: string; ide?: string; model?: string; run_id?: string; payload?: Record<string, unknown> }): unknown;
}

export interface WorkspaceDeps {
  home: string;
  nowFn: () => number;
  rt: Runtime;
  ix: () => InternalsForWorkspace;
  streamOpts: { segmentSize?: number; activeSegments?: number } | undefined;
}

export function wireWorkspace(deps: WorkspaceDeps) {
  const { home, nowFn, rt, ix, streamOpts } = deps;
  function displayRootOf(key: string): string {
    return rt.workspaces.workspaces.find((w) => w.key === key)?.root ?? key;
  }

  function registerWorkspace(key: string, root: string): WorkspaceCtx {
    let ctx = rt.ws.get(key);
    if (ctx) return ctx;
    ctx = {
      key,
      root,
      stream: new EventStream(root, {
        ...(streamOpts ?? {}),
        onRotated: () => {
          // 轮转后强制快照：跨段任务状态由 state.json 兜底（活跃段重放覆盖不到归档历史）
          ctx!.snapshot.write([...ctx!.tasks.values()], nowFn());
          rt.seq.persist();
        },
      }),
      ledger: new LedgerStore(root),
      // HX-04 崩点三（t-0483）：快照自带覆盖水位，注入 seq 取值器——写快照时记下
      // 「已覆盖到哪条事件」，重启重放据此只补水位之后的封段（不重放更旧的 created，否则
      // 会把已推进的任务打回 ready）。
      snapshot: new SnapshotStore(root, () => rt.seq.current),
      tasks: new Map(),
    };
    for (const t of ctx.snapshot.tasks) ctx.tasks.set(t.task_id, t);
    rt.ws.set(key, ctx);
    // 注册表
    if (!rt.workspaces.workspaces.some((w) => w.key === key)) {
      rt.workspaces.workspaces.push({ key, root });
      saveWorkspacesFile(home, rt.workspaces);
    }
    return ctx;
  }

  function observe(principal: Principal, key: string): void {
    if (!principal.workspace_roots.includes(key)) {
      principal.workspace_roots.push(key);
      rt.savePrincipals();
    }
  }

  function systemPrincipal(): Principal {
    // 定时器动作的代理主体（事件 agent_id = system）
    return { agent_id: "system", token_hash: "", ide: "system", cursor: 0, workspace_roots: [], joined: true, created_at: "", schema_version: SCHEMA_VERSION };
  }

  function close(): void {
    for (const ctx of rt.ws.values()) {
      ctx.snapshot.write([...ctx.tasks.values()], nowFn());
      ctx.stream.close();
    }
    rt.seq.persist();
    rt.savePrincipals();
    saveWorkspacesFile(home, rt.workspaces);
  }

  function resolveAndObserve(principal: Principal, param: string | undefined, info?: ClientInfoSelfReport, clientCwd?: string): WorkspaceCtx {
    const res = rt.resolveFor(principal, param, clientCwd);
    if (!res.ok) {
      if (res.code === "WORKSPACE_AMBIGUOUS") {
        throw new BusError("WORKSPACE_AMBIGUOUS", `你已观测到 ${res.known.length} 个工作区且本次未传 workspace_root`, { known_workspaces: res.known, advice: "传当前 cwd 绝对路径（新会话带 client_cwd 时 shim 会自动附带，观测集内后代唯一命中即自动归一）" });
      }
      throw new BusError("VALIDATION_ERROR", "尚无已知工作区：请传 workspace_root（当前 cwd 绝对路径）", { known_workspaces: res.known });
    }
    const ctx = ix().registerWorkspace(res.key, res.root);
    ix().observe(principal, res.key);
    // B23：预注册不广播，首请求才发 agent.joined
    if (!principal.joined) {
      principal.joined = true;
      rt.savePrincipals();
      ix().emit(ctx, { kind: "agent.joined", agent_id: principal.agent_id, ide: principal.ide, model: info?.model, run_id: info?.run_id, payload: { agent_id: principal.agent_id, ide: principal.ide } });
    }
    return ctx;
  }

  return { displayRootOf, registerWorkspace, observe, systemPrincipal, close, resolveAndObserve };
}
export type WorkspaceOps = ReturnType<typeof wireWorkspace>;
