// acc-67 — DX-05：SKILL brief/full、版本锚与 tools/list／bus_status 字节预算。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { startIsolatedBus } from "./helpers.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const require = createRequire(path.join(repoRoot, "server", "package.json"));
const { Client, StreamableHTTPClientTransport } = require("@modelcontextprotocol/client") as typeof import("@modelcontextprotocol/client");

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const a = s.address();
      if (a === null || typeof a === "string") return reject(new Error("no port"));
      s.close((e) => e ? reject(e) : resolve(a.port));
    });
  });
}

test("acc-67① tools/list ≤12KB，首次 status ≤8KB，后续 ≤1KB，full 可显式获取", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc67-"));
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc67-ws-"));
  const port = await freePort();
  const bus = await startIsolatedBus(home, port, "bus-cursor");
  try {
    const tokens = JSON.parse(fs.readFileSync(path.join(home, "tokens.json"), "utf8")).tokens;
    const token = Object.values(tokens)[0]!.token;
    const client = new Client({ name: "acc67", version: "0.1.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }));
    const tools = await client.listTools();
    const toolsBytes = Buffer.byteLength(JSON.stringify(tools));
    assert.ok(toolsBytes <= 12 * 1024, `tools/list ${toolsBytes}B > 12KB`);

    const first = await client.callTool({ name: "bus_status", arguments: { workspace_root: ws } });
    const firstBytes = Buffer.byteLength(JSON.stringify(first));
    assert.ok(firstBytes <= 8 * 1024, `首次 bus_status ${firstBytes}B > 8KB`);
    const firstText = (first.content ?? []).map((c) => c.text ?? "").join("\n");
    for (const kw of ["bus_status", "bus_delegate", "workspace_root", "敏感门", "full"]) {
      assert.ok(firstText.includes(kw), `brief 缺 ${kw}`);
    }

    const second = await client.callTool({ name: "bus_status", arguments: { workspace_root: ws } });
    assert.ok(Buffer.byteLength(JSON.stringify(second)) <= 1024, "后续 status 应 ≤1KB");

    const full = await client.callTool({ name: "bus_status", arguments: { workspace_root: ws, skill: "full" } });
    const fullText = (full.content ?? []).map((c) => c.text ?? "").join("\n");
    assert.ok(fullText.includes("组织章程"), "full 应返回完整条款");
    await client.close();
  } finally {
    bus.stop();
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(ws, { recursive: true, force: true });
  }
});
