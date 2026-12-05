// quickstart.ts — 新手隔离演示：临时 home/端口/工作区中跑通一次完整任务闭环。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { execFileSync, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.resolve(moduleDir, "..");
const bundled = path.basename(moduleDir) === "dist";
const require = createRequire(import.meta.url);
const TSX = bundled ? "" : path.join(path.dirname(require.resolve("tsx/package.json")), "dist", "cli.mjs");
const BUS = bundled ? path.join(SERVER, "dist", "bus.mjs") : path.join(SERVER, "bin", "bus.ts");
const BUS_ARGS = bundled ? [BUS] : [TSX, BUS];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface QuickstartResult {
  terminal: string;
  task_id: string;
  steps: string[];
  cleaned: boolean;
  temp_root: string;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      if (addr === null || typeof addr === "string") { reject(new Error("无法获取空闲端口")); return; }
      s.close((e) => e ? reject(e) : resolve(addr.port));
    });
  });
}

async function waitReady(port: number): Promise<void> {
  for (let i = 0; i < 200; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(200) });
      const j = await r.json() as { status?: string };
      if (j.status === "ready") return;
    } catch {}
    await sleep(50);
  }
  throw new Error("quickstart 隔离总线启动超时");
}

export async function runQuickstart(argv: string[] = []): Promise<QuickstartResult> {
  if (argv.includes("--help")) {
    console.log("用法：bus quickstart [--json]");
    console.log("在临时 home、端口和工作区中自动跑通 delegate → claim → progress → complete，不接触真实总线。");
    return { terminal: "help", task_id: "", steps: [], cleaned: true, temp_root: "" };
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bus-quickstart-"));
  const home = path.join(root, "home");
  const workspace = path.join(root, "workspace");
  const resultRef = path.join(workspace, "demo-result.txt");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  const port = await freePort();
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ port }));
  const env = { ...process.env, AGENT_BUS_HOME: home };
  const runBus = (args: string[]) => execFileSync(process.execPath, [...BUS_ARGS, ...args], { env, stdio: "ignore" });
  let child: ReturnType<typeof spawn> | undefined;
  let cleaned = false;
  let result: QuickstartResult | undefined;
  try {
    runBus(["init", "--ide", "cursor", "--name", "bus-demo-a", "--mask-token"]);
    runBus(["init", "--ide", "cursor", "--name", "bus-demo-b", "--mask-token"]);
    const principals = JSON.parse(fs.readFileSync(path.join(home, "principals.json"), "utf8")) as { issued: Array<{ name: string; agent_id: string }> };
    const a = principals.issued.find((p) => p.name === "bus-demo-a");
    const b = principals.issued.find((p) => p.name === "bus-demo-b");
    if (!a?.agent_id || !b?.agent_id) throw new Error("quickstart 身份初始化失败");
    child = spawn(process.execPath, [...BUS_ARGS, "up"], { env, stdio: "ignore", windowsHide: true });
    await waitReady(port);
    const tokens = JSON.parse(fs.readFileSync(path.join(home, "tokens.json"), "utf8")).tokens as Record<string, { token: string }>;
    const { Client, StreamableHTTPClientTransport } = await import("@modelcontextprotocol/client") as unknown as {
      Client: new (info: { name: string; version: string }) => {
        connect(t: unknown): Promise<void>;
        callTool(a: { name: string; arguments?: Record<string, unknown> }): Promise<{ isError?: boolean; content?: Array<{ text?: string }> }>;
        close(): Promise<void>;
      };
      StreamableHTTPClientTransport: new (url: string, opts?: { requestInit?: { headers?: Record<string, string> } }) => unknown;
    };
    const call = async (tokenKey: string, name: string, args: Record<string, unknown>) => {
      const client = new Client({ name: "bus-quickstart", version: "0.1.0" });
      const token = tokens[tokenKey]?.token;
      if (!token) throw new Error(`quickstart 缺少 token：${tokenKey}`);
      try {
        await client.connect(new StreamableHTTPClientTransport(`http://127.0.0.1:${port}/mcp`, {
          requestInit: { headers: { Authorization: `Bearer ${token}` } },
        }));
        const result = await client.callTool({ name, arguments: args });
        if (result.isError) throw new Error(`${name} 失败：${result.content?.map((c) => c.text ?? "").join("\n")}`);
        return result.content?.map((c) => c.text ?? "").join("\n") ?? "";
      } finally {
        await client.close().catch(() => {});
      }
    };
    const steps: string[] = [];
    await call("cursor:bus-demo-a", "bus_status", { workspace_root: workspace.replaceAll("\\", "/") });
    steps.push("bus_status");
    const delegated = await call("cursor:bus-demo-a", "bus_delegate", { to: b.agent_id, intent: "quickstart 演示任务：请读取并回复收到，不修改任何文件。", preset: "simple" });
    steps.push("bus_delegate");
    const taskId = /"task_id":"([^"]+)"/.exec(delegated)?.[1];
    if (!taskId) throw new Error("quickstart 未返回 task_id");
    await call("cursor:bus-demo-b", "bus_status", { workspace_root: workspace.replaceAll("\\", "/") });
    await call("cursor:bus-demo-b", "bus_claim", { task_id: taskId });
    steps.push("bus_claim");
    await call("cursor:bus-demo-b", "bus_progress", { task_id: taskId, summary: "quickstart 已读取任务" });
    steps.push("bus_progress");
    fs.writeFileSync(resultRef, "收到；未修改任何文件。\n", "utf8");
    await call("cursor:bus-demo-b", "bus_complete", { task_id: taskId, result_ref: resultRef, summary: "收到；未修改任何文件" });
    steps.push("bus_complete");
    const finalText = await call("cursor:bus-demo-a", "bus_status", { workspace_root: workspace.replaceAll("\\", "/") });
    steps.push("delegator_status");
    const finalLine = finalText.split("\n").find((line) => line.startsWith("{"));
    const digest = finalLine ? JSON.parse(finalLine) as { events?: Array<{ kind?: string; task_id?: string }> } : {};
    if (!digest.events?.some((e) => e.kind === "task.completed" && e.task_id === taskId)) throw new Error("quickstart 委派方未收到 completed 事件");
    result = { terminal: "completed", task_id: taskId, steps, cleaned: false, temp_root: root };
  } finally {
    try { runBus(["down"]); } catch {}
    child?.kill();
    fs.rmSync(root, { recursive: true, force: true });
    cleaned = !fs.existsSync(root);
    if (result) result.cleaned = cleaned;
  }
  if (!result) throw new Error("quickstart 未产生结果");
  return result;
}
