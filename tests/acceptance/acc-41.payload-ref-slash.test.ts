// acc-41.payload-ref-slash.test.ts — 外置载荷引用口径统一正斜杠（2026-11-23 外审 ①F）：
// ① 写入侧：payload_ref 一律 `events/<event_id>.json`——旧码 path.join("events", …) 在 Windows
//    产出反斜杠（实测存量台账 145/145 全是 `events\\e123.json`）。引用是台账**永续字段**且是
//    跨语言读面（server TS／面板 JS／桥 JS／外部脚本／直接读台账），口径必须在写侧定死。
// ② 读侧：**存量反斜杠引用必须仍可解析**（只改写侧＝旧账外置载荷全部读不出→水合失败→拒建，
//    比不改更坏）。故本条含手造旧形态反斜杠 ref 的水合成功对照。
//
// 【本锚判别力如实登记（自测所得，勿当万全）】：
//   · ② 是**跨平台回归锚**，在 Windows 上不具判别力——NT 路径层原生接受 "\" 作分隔符，
//     故删掉读侧归一（MUT-B：`String(ev.payload_ref)` 直传）后本锚仍绿。它在 Linux/macOS
//     宿主上才有判别力（那里 "events\e1.json" 不是目录分隔符，必读不出）。
//   · 故「读侧确实走归一函数」由 ① 的同函数直断言承担：把归一写错（MUT-B'：`replace(/\\/g, "")`
//     反斜杠删而不换成 /）→ ① 红。两个锚分工，缺一不可。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { setupAccEnv, cleanupAccEnv, T0, type AccEnv } from "./helpers.js";
import { createRuntime } from "../../server/src/bus.js";
import { payloadRefOf, payloadRefToPath, writeJsonAtomic, SCHEMA_VERSION } from "../../server/src/store.js";

const iso = (ms: number): string => new Date(ms).toISOString();
/** 超 512B 阈值（DEFAULTS.payloadExternalThresholdBytes）的意图正文 */
const LONG = "外置载荷引用口径验收：".padEnd(700, "超过 512B 触发外置。");

/** 合成单工作区 home（写盘后另起 runtime 用；hydration 需要 roster 身份） */
function syntheticHome(): { home: string; ws: string } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc41-"));
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc41-ws-"));
  const now = new Date(T0 as number).toISOString();
  const token = "tok-1";
  writeJsonAtomic(path.join(home, "workspaces.json"), { schema_version: SCHEMA_VERSION, workspaces: [{ key: ws.toLowerCase(), root: ws }] });
  writeJsonAtomic(path.join(home, "principals.json"), {
    schema_version: SCHEMA_VERSION,
    principals: [
      {
        agent_id: "A1",
        token_hash: createHash("sha256").update(token, "utf8").digest("hex"),
        ide: "zcode",
        cursor: 0,
        workspace_roots: [],
        joined: false,
        created_at: now,
        schema_version: SCHEMA_VERSION,
      },
    ],
    issued: [{ ide: "zcode", name: "bus-zcode-1", token, agent_id: "A1", at: now }],
  });
  fs.mkdirSync(path.join(ws, ".agent-bus", "events"), { recursive: true });
  return { home, ws };
}

test("acc-41①：外置载荷写入侧引用一律正斜杠——盘上字节无反斜杠且文件就地可取", () => {
  const env: AccEnv = setupAccEnv([
    { id: "A", ide: "zcode", token: "tok-A" },
    { id: "B", ide: "claude-code", token: "tok-B" },
  ]);
  try {
    const ws1 = env.ws("ws1");
    const taskId = env.rt.opDelegate(env.principal("A"), { to: "B", intent: LONG, workspace_root: ws1 }).task_id;
    // 直接 delegate 落 task.created 一行；payload 超阈值必然外置
    const raw = fs.readFileSync(path.join(ws1, ".agent-bus", "events.jsonl"), "utf8");
    const line = raw.split("\n").find((l) => l.includes(`"task_id":"${taskId}"`) && l.includes("payload_ref"));
    assert.ok(line !== undefined, "task.created 行已外置（>512B）——旧码此处 payload_ref 是反斜杠");
    // 盘上**字节**断言：引用字段里不得出现反斜杠（\u005c）。用正则直查序列化文本，
    // 不经 JSON.parse——parse 会把 "events\\\\e1.json" 还原成 events\e1.json，看不出原文口径。
    assert.match(line, /"payload_ref":"events\/[^"\\]+"/, `payload_ref 必须是 events/<id>.json 形态；实际行=${line.slice(0, 200)}`);
    assert.equal(line.includes('"payload_ref":"events\\\\'), false, "盘上字节不得出现反斜杠引用（旧码形态）");
    const parsed = JSON.parse(line) as { payload_ref: string; event_id: string; payload_mtime_ms?: number };
    const ref = parsed.payload_ref;
    assert.equal(ref, payloadRefOf(parsed.event_id), "引用与 payloadRefOf(event_id) 一致（写侧单一产出点）");
    assert.equal(ref, `events/${parsed.event_id}.json`, "文件名随 event_id（非 task_id）");
    // 文件就地可取（正斜杠 Ref 直接 join 可打开，不经任何 replace）
    const file = path.join(ws1, ".agent-bus", ref);
    assert.equal(fs.existsSync(file), true, "外置载荷文件按正斜杠引用可直接定位");
    assert.equal(typeof parsed.payload_mtime_ms, "number", "外置行须持久化 payload mtime（GC/doctor 同源）");
    assert.ok(Math.abs(parsed.payload_mtime_ms! - fs.statSync(file).mtimeMs) < 1000, "payload_mtime_ms 与文件 mtime 同源");
    assert.match(fs.readFileSync(file, "utf8"), /外置载荷引用口径验收/, "载荷正文在位");
    // 归一函数对两种形态等价（读侧兼容的单一实现点）
    assert.equal(payloadRefToPath("events\\e1.json"), "events/e1.json", "反斜杠旧形态归一");
    assert.equal(payloadRefToPath("events/e1.json"), "events/e1.json", "正斜杠新形态幂等");
  } finally {
    cleanupAccEnv(env);
  }
});

test("acc-41②：手造反斜杠旧引用水合成功对照——改读侧不得牺牲存量台账（回归锚）", () => {
  const { home, ws } = syntheticHome();
  try {
    const busDir = path.join(ws, ".agent-bus");
    // 旧形态：payload_ref 用**反斜杠**（存量台账实际形态），载荷文件按 events/<id>.json 落盘
    fs.writeFileSync(path.join(busDir, "events", "e1.json"), JSON.stringify({ to: "A1", intent: LONG }), "utf8");
    fs.writeFileSync(
      path.join(busDir, "events.jsonl"),
      `${JSON.stringify({
        seq: 1,
        event_id: "e1",
        ts: iso(T0 as number),
        kind: "task.created",
        task_id: "t-legacy",
        agent_id: "A1",
        workspace_root: ws,
        payload_ref: "events\\e1.json", // ← 反斜杠旧形态（台账永续字段）
        schema_version: SCHEMA_VERSION,
      })}\n`,
      "utf8",
    );
    // 快照缺席＝硬杀形态：任务态只能靠「重放＋水合」重建
    fs.rmSync(path.join(busDir, "state.json"), { force: true });
    const rt = createRuntime({ home, now: () => T0 as number });
    rt.load();
    const ctx = [...rt.ws.values()].find((c) => c.tasks.has("t-legacy"));
    assert.ok(ctx !== undefined, "反斜杠旧引用必须仍能水合重建任务（否则改口径＝存量台账全废）");
    const t = ctx.tasks.get("t-legacy")!;
    assert.equal(t.delegatee, "A1", "to 水合回任务（非空意图任务——水合失败会是拒建/空意图）");
    assert.match(t.intent, /外置载荷引用口径验收/, "intent 正文经反斜杠引用水合回来");
    assert.equal(rt.reconcileWarnings.join("\n").includes("外置载荷水合失败"), false, "零水合失败告警");
    rt.close();
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(ws, { recursive: true, force: true });
  }
});
