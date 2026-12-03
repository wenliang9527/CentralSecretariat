// acc-60.with-seats.test.ts — bus init --with-seats 样例编制（2026-12-03 新人路径批·单乙，堂议汇总 §四）
//
// 病根（左相 t-0414 实弹证毕）：seats.json 样例若写死 seal，在全新机上 100% 撞 V2「名册查无此人」——
// seal 是每台机器 bus init 时生成的值（issued[].name），任何「可复制的死 JSON 样例」必然失真。
// 正解＝init 时按刚铸身份自动生成过 V0–V10 校验的样例（机制装好、剧本断层的同型病正解）＋端到端测试锚
// （冒烟 checkin 覆盖为 0 的补课：本件锚③即全局席点卯 E2E）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { validateSeatsDoc } from "../../server/src/seats.js";
import { loadPrincipals, saveConfig } from "../../server/src/store.js";
import { startServer, type StartResult } from "../../server/src/http.js";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const serverDir = path.join(repoRoot, "server");
const tsxCli = path.join(serverDir, "node_modules", "tsx", "dist", "cli.mjs");
const busTs = path.join(serverDir, "bin", "bus.ts");
const clientRequire = createRequire(path.join(serverDir, "package.json"));
const { Client } = clientRequire("@modelcontextprotocol/client") as typeof import("@modelcontextprotocol/client");
const { StdioClientTransport } = clientRequire("@modelcontextprotocol/client/stdio") as typeof import("@modelcontextprotocol/client/stdio");

const PORT_BASE = Number(process.env.BUS_TEST_PORT_BASE ?? 18500);

function tmpHome(tag: string): { root: string; home: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `bus-acc60-${tag}-`));
  const home = path.join(root, "home");
  fs.mkdirSync(home, { recursive: true });
  return { root, home };
}

function runInit(home: string, extraArgs: string[] = []): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, [tsxCli, busTs, "init", "--ide", "cursor", "--name", "bus-cursor", ...extraArgs], {
    encoding: "utf8",
    env: { ...process.env, AGENT_BUS_HOME: home },
    timeout: 60_000,
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function issuedSeals(home: string): Set<string> {
  const p = loadPrincipals(home);
  return new Set(p.issued.map((i) => i.name).filter((n): n is string => typeof n === "string"));
}

test("锚① init --with-seats 生成样例编制：落盘＋validateSeatsDoc 全绿（V2 对真名册非降级）", () => {
  const { root, home } = tmpHome("a");
  try {
    const r = runInit(home, ["--with-seats"]);
    assert.equal(r.status, 0, `init exit=${r.status}：${(r.stderr || r.stdout).slice(0, 200)}`);
    const file = path.join(home, "seats.json");
    assert.equal(fs.existsSync(file), true, "seats.json 已生成");
    const doc = JSON.parse(fs.readFileSync(file, "utf8"));
    const model = validateSeatsDoc(doc, issuedSeals(home));
    assert.equal(model.state, "ok", `校验态=${model.state}：${model.errors.join("；")}`);
    assert.equal(model.v2_skipped, false, "V2 真验（样例封号须真在名册）");
    assert.equal(model.seats[0]!.seat, "主理", "样例席位名＝主理");
    assert.equal(model.seats[0]!.seal, "bus-cursor", "样例封号＝本机 init 刚铸的 name（V2 自洽的根据）");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("锚② 幂等不覆盖：已有 seats.json 时 --with-seats 不动它（不覆盖人审中的编制）", () => {
  const { root, home } = tmpHome("b");
  try {
    const file = path.join(home, "seats.json");
    const existing = JSON.stringify({ schema_version: 1, seats: [{ seat: "旧席", seal: "旧封号", duty: ["entry"], review: "none", channels: [], bindings: {} }], vacated: [] });
    fs.writeFileSync(file, existing, "utf8");
    const r = runInit(home, ["--with-seats"]);
    assert.equal(r.status, 0, `init exit=${r.status}`);
    const after = fs.readFileSync(file, "utf8");
    assert.equal(after, existing, "已有清单逐字节未动");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("锚③ shim 端到端：init --with-seats 后点「主理」全局席即绿（新人第一动作补课）", async () => {
  const { root, home } = tmpHome("c");
  let srv: StartResult | null = null;
  let shim: { client: InstanceType<typeof Client>; close(): Promise<void> } | null = null;
  try {
    const r0 = runInit(home, ["--with-seats"]);
    assert.equal(r0.status, 0, `init exit=${r0.status}`);
    saveConfig(home, PORT_BASE + 60);
    srv = await startServer({ home, port: PORT_BASE + 60 });
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (typeof v === "string") env[k] = v;
    env["AGENT_BUS_HOME"] = home;
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [tsxCli, path.join(serverDir, "src", "shim.mjs"), "--agent", "bus-cursor"],
      env,
      stderr: "pipe",
    });
    const client = new Client({ name: "acc60-ide-sim", version: "0.1.0" });
    await client.connect(transport);
    shim = { client, close: () => client.close() };
    const r = (await shim.client.callTool({ name: "bus_checkin", arguments: { seat: "主理" } })) as { isError?: boolean; content: { text: string }[] };
    assert.notEqual(r.isError, true, `点卯应绿（${r.content?.[0]?.text?.slice(0, 150)}）`);
    assert.match(JSON.stringify(r), /主理/, `点卯回执含席位名（got ${JSON.stringify(r).slice(0, 200)}）`);
  } finally {
    if (shim) await shim.close();
    if (srv) await srv.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test(`收尾：无 ${PORT_BASE + 60} 段孤儿总线`, async () => {
  await new Promise((r) => setTimeout(r, 500));
  const alive = await fetch(`http://127.0.0.1:${PORT_BASE + 60}/healthz`, { signal: AbortSignal.timeout(2000) })
    .then((r) => r.json())
    .then((j) => j?.name === "agent-bus")
    .catch(() => false);
  assert.equal(alive, false, `端口 ${PORT_BASE + 60} 仍残留总线实例（测试清理失败）`);
});
