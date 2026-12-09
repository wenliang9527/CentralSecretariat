// helpers.ts — 验收测试共享工具（临时目录＋固定 token principal 注入）
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { SCHEMA_VERSION, writeJsonAtomic, type PrincipalsFile } from "../../server/src/store.js";
import { createRuntime, type Runtime, type Principal } from "../../server/src/bus.js";

export const T0 = 1_760_000_000_000;

export interface AccEnv {
  root: string;
  home: string;
  now(): number;
  advance(ms: number): void;
  ws(name: string): string;
  rt: Runtime;
  principal(id: string): Principal;
  restart(): void;
}

export function setupAccEnv(
  ids: { id: string; ide: string; token: string }[],
  opts: { streamOpts?: { segmentSize?: number; activeSegments?: number }; scanIntervalMs?: number } = {},
): AccEnv {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc-"));
  const home = path.join(root, "home");
  fs.mkdirSync(home, { recursive: true });
  const pf: PrincipalsFile = { schema_version: SCHEMA_VERSION, principals: [], issued: [] };
  for (const p of ids) {
    pf.principals.push({
      agent_id: p.id,
      token_hash: createHash("sha256").update(p.token, "utf8").digest("hex"),
      ide: p.ide,
      cursor: 0,
      workspace_roots: [],
      joined: false,
      created_at: new Date(T0).toISOString(),
      schema_version: SCHEMA_VERSION,
    });
  }
  writeJsonAtomic(path.join(home, "principals.json"), pf);
  // 解析层拟案 v2（t-0122 堂议③＋御史 L2）：acc 存量环境默认关 as_tag_infer——存量用例钉的是
  // session_tag/strict 机制基线（「flag 关＝与旧版逐字节一致」验收由本默认兑现）；infer 开的行为
  // 语义由 acc-25 专测覆盖（默认开环境：不写 config.json 即 infer on）。
  writeJsonAtomic(path.join(home, "config.json"), { schema_version: SCHEMA_VERSION, port: 17341, as_tag_infer: false });

  let nowMs = T0;
  const rt = createRuntime({ home, now: () => nowMs, streamOpts: opts.streamOpts, scanIntervalMs: opts.scanIntervalMs });
  rt.load();
  const wsDirs = new Map<string, string>();
  const principalCache = new Map<string, Principal>();
  for (const p of ids) {
    const found = rt.findPrincipal(p.token);
    if (found) principalCache.set(p.id, found);
  }
  return {
    root,
    home,
    now: () => nowMs,
    advance(ms: number) {
      nowMs += ms;
    },
    ws(name: string) {
      let dir = wsDirs.get(name);
      if (!dir) {
        dir = path.join(root, name);
        fs.mkdirSync(dir, { recursive: true });
        wsDirs.set(name, dir);
      }
      return dir;
    },
    get rt() {
      return rt;
    },
    principal(id: string) {
      const p = principalCache.get(id);
      if (!p) throw new Error(`未知 principal ${id}`);
      return p;
    },
    restart() {
      rt.close();
      const rt2 = createRuntime({ home, now: () => nowMs, streamOpts: opts.streamOpts, scanIntervalMs: opts.scanIntervalMs });
      rt2.load();
      // 替换闭包内对象：调用方需重新 env.principal(id)（findPrincipal 返回新实例）
      Object.assign(rt, rt2);
      for (const p of ids) {
        const found = rt.findPrincipal(p.token);
        if (found) principalCache.set(p.id, found);
      }
    },
  };
}

export function cleanupAccEnv(env: AccEnv): void {
  env.rt.close();
  fs.rmSync(env.root, { recursive: true, force: true });
}

export function tmpRoot(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** rmSync 抗竞态版（12-09 CI ubuntu 首跑实锚 ENOTEMPTY）：总线子进程收到 SIGKILL 到真死之间
 *  仍可能有临终写盘（心跳/state.json 落盘）恰落 rm 扫描窗——「目录非空」一拍重试即过。
 *  async 版（setTimeout 退避），在 test 的 async finally 里 await 使用。 */
export async function rmSyncRobust(p: string, attempts = 6): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      fs.rmSync(p, { recursive: true, force: true });
      return;
    } catch (e) {
      if (i >= attempts - 1) throw e;
      await new Promise((r) => setTimeout(r, 50 * (i + 1)));
    }
  }
}

// ── 真 shim 测试座架（acc-11 同款手法提为共享；t-0059 §五.1「B1-f 纯文本断言零判别力」的补测基建）──
import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { mintPrincipal } from "../../server/src/deploy.js";
import { readJson, processAlive, saveConfig, type BusLockContent } from "../../server/src/store.js";

const harnessServerDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "server");
const harnessTsxCli = path.join(harnessServerDir, "node_modules", "tsx", "dist", "cli.mjs");
const harnessShimJs = path.join(harnessServerDir, "src", "shim.mjs");
const harnessClientRequire = createRequire(path.join(harnessServerDir, "package.json"));

export interface ShimClientHandle {
  client: import("@modelcontextprotocol/client").Client;
  close(): Promise<void>;
}

/** 以 IDE 的方式启动真 shim（stdio 子进程，AGENT_BUS_HOME=home），返回已连接 MCP client */
export function connectShimProcess(home: string, agent: string, shimJs = harnessShimJs): Promise<ShimClientHandle> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (typeof v === "string") env[k] = v;
  env["AGENT_BUS_HOME"] = home;
  const { Client } = harnessClientRequire("@modelcontextprotocol/client") as typeof import("@modelcontextprotocol/client");
  const { StdioClientTransport } = harnessClientRequire("@modelcontextprotocol/client/stdio") as typeof import("@modelcontextprotocol/client/stdio");
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [harnessTsxCli, shimJs, "--agent", agent],
    env,
    stderr: "pipe",
  });
  const client = new Client({ name: "helpers-shim-sim", version: "0.1.0" });
  return client.connect(transport).then(() => ({ client, close: () => client.close() }));
}

/** 轮询 127.0.0.1:<port>/healthz 至 ready */
export function waitHealthyPort(port: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  const tick = (): Promise<boolean> =>
    fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1000) })
      .then((r) => r.json())
      .then((j) => j?.name === "agent-bus" && j?.status === "ready")
      .catch(() => false);
  return (async () => {
    while (Date.now() < deadline) {
      if (await tick()) return true;
      await new Promise((r) => setTimeout(r, 300));
    }
    return false;
  })();
}

/** 杀掉 home 里 bus.lock 指向的总线实例（防 185xx 段孤儿） */
export function killBusHome(home: string): void {
  const lock = readJson<BusLockContent>(path.join(home, "bus.lock"));
  if (lock?.pid && processAlive(lock.pid)) {
    try {
      process.kill(lock.pid);
    } catch {
      /* 已死 */
    }
  }
}

/** 隔离 home＋指定端口起真总线（bin 入口，spawn 后台），配好 principal；返回 stop 收尾函数 */
export async function startIsolatedBus(home: string, port: number, agent: string): Promise<{ stop: () => void }> {
  saveConfig(home, port);
  mintPrincipal({ home, ide: "cursor", name: agent });
  const child: ChildProcess = spawn(process.execPath, [harnessTsxCli, path.join(harnessServerDir, "bin", "bus.ts"), "up"], {
    env: { ...process.env, AGENT_BUS_HOME: home },
    stdio: "ignore",
  });
  const ready = await waitHealthyPort(port, 30000);
  if (!ready) {
    killBusHome(home);
    throw new Error(`隔离总线 ${port} 30s 未 ready`);
  }
  return {
    stop: () => {
      killBusHome(home);
      if (child.exitCode === null && !child.killed) child.kill("SIGKILL");
    },
  };
}
