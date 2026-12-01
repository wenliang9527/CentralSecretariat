// acc-49.error-text.test.ts — token P2-6「错误文案瘦身」（t-0265 左相件）契约
//
// 痛点：wrapError 的错误主文案常达 130–280 显示列（单条 JSON 一坨长句），
// 模型每次踩错都要为它付一次满了的 prompt 读费。
// 目标（本单）：主文案 ≤2 行；WORKSPACE_AMBIGUOUS 的列表截 3 条＋「另有 N 个」计数行。
// **反目标（明令不动）**：错误指引语义是可调试性投资——「修好 config.json 后 bus restart」
// 这类下一步指引只许挪位置（提到第 2 行），不许删。
//
// 覆盖：
//   · 契约①：**全部** BusError 站点的主文案 ≤2 行（不是抽查——扫 bus.ts 全量正则提取）
//   · 契约②：拆行不删字——第 1 行＋第 2 行拼回来与原文同内容（只多换行符）
//   · 契约③：指引存活——含「——」站点拆出的第 2 行必须仍在最终文本里（不被吞）
//   · 契约④：WORKSPACE_AMBIGUOUS 列表截 3 条＋计数行（长列表场景实测）
//   · 契约⑤：短列表不截（≤3 条原样保留，不该为了整齐无损变有损）
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { SCHEMA_VERSION, writeJsonAtomic } from "../../server/src/store.js";
import { formatErrorText, splitHeadline } from "../../server/src/tools.js";
import { createRuntime, BusError } from "../../server/src/bus.js";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
// B 级拆分随动（2026-11-28 B4）：BusError 站点迁 bus/ 子模块后扫描面同步扩展——
// bus.ts ＋ server/src/bus/*.ts 全量（拆分不逃契约面；新增模块自动纳入）。
const busSrc = [
  "bus.ts",
  ...fs.readdirSync(path.join(repoRoot, "server", "src", "bus")).filter((f) => f.endsWith(".ts")).map((f) => `bus/${f}`),
].map((f) => fs.readFileSync(path.join(repoRoot, "server", "src", ...f.split("/")), "utf8")).join("\n");

/** 全量提取 bus.ts＋bus/ 拆分模块里的 BusError 站点（正则与实现同源口径：code + 字面量 message） */
function allBusErrorMessages(): { code: string; message: string }[] {
  const re = /new BusError\(\s*"([A-Z_]+)"\s*,\s*(`[\s\S]*?`|"(?:[^"\\]|\\.)*")/g;
  const out: { code: string; message: string }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(busSrc)) !== null) {
    const raw = m[2]!;
    // 模板字面量里的 ${...} 表达式：以占位符替换（只关心文案骨架，不关心实参长度）
    const message = raw.slice(1, -1).replace(/\$\{[^}]*\}/g, "XX").replace(/\\n/g, " ");
    out.push({ code: m[1]!, message });
  }
  return out;
}

test("acc-49 ①：全部 BusError 主文案拆行后 ≤2 行（全量扫 bus.ts＋bus/ 拆分模块，非抽查）", () => {
  const sites = allBusErrorMessages();
  assert.ok(sites.length >= 90, `应提取到全部站点（实测 ${sites.length}）`);
  const over = sites.filter((s) => splitHeadline(s.message, {}).length > 2);
  assert.deepEqual(over.map((s) => s.code), [], `存在 >2 行的错误主文案：${JSON.stringify(over.map((s) => s.message.slice(0, 40)))}`);
});

test("acc-49 ②：拆行不删字——两行拼回与原文等价（只多一个换行，不改内容）", () => {
  const sites = allBusErrorMessages();
  const split = sites.filter((s) => splitHeadline(s.message, {}).length === 2);
  assert.ok(split.length >= 20, `应有相当数量站点发生拆行（实测 ${split.length}）`);
  for (const s of split) {
    const lines = splitHeadline(s.message, {});
    const rejoined = lines.join("——");
    assert.equal(rejoined, s.message.trim(), `拆行丢了字：${s.message.slice(0, 60)}`);
  }
});

test("acc-49 ③：指引存活——第 2 行必须在最终文本里出现（拆行是搬位置不是删内容）", () => {
  const msg = "本项目不允许此操作——修好 config.json 后 bus restart";
  const text = formatErrorText("VALIDATION_ERROR", msg, {});
  assert.ok(text.includes("本项目不允许此操作"), "第 1 行在");
  assert.ok(text.includes("修好 config.json 后 bus restart"), "第 2 行（指引）在——指引是调试投资，不得删");
  assert.equal(text.split("\n").length, 2, "恰两行（ERROR 前缀行内换行后共两行主体）");
});

test("acc-49 ④：WORKSPACE_AMBIGUOUS 长列表——known_workspaces 截 3 条＋「另有 N 个」计数", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc49-"));
  const home = path.join(root, "home");
  fs.mkdirSync(home, { recursive: true });
  writeJsonAtomic(path.join(home, "principals.json"), {
    schema_version: SCHEMA_VERSION,
    principals: [{ agent_id: "A", token_hash: createHash("sha256").update("tok-A", "utf8").digest("hex"), ide: "dsh", cursor: 0, workspace_roots: [], joined: false, created_at: new Date().toISOString(), schema_version: SCHEMA_VERSION }],
    issued: [],
  });
  writeJsonAtomic(path.join(home, "config.json"), { schema_version: SCHEMA_VERSION, port: 17341, as_tag_infer: false });
  const rt = createRuntime({ home, now: () => 1_760_000_000_000 });
  rt.load();
  try {
    const A = rt.findPrincipal("tok-A")!;
    for (let i = 0; i < 5; i++) {
      const d = path.join(root, "workspace-with-a-fairly-long-name-" + i);
      fs.mkdirSync(d, { recursive: true });
      rt.join(A, d);
    }
    let err: BusError | null = null;
    try {
      rt.opClaim(A, { task_id: "t-1" });
    } catch (e) {
      err = e as BusError;
    }
    assert.ok(err instanceof BusError && err.code === "WORKSPACE_AMBIGUOUS", "应抛 WORKSPACE_AMBIGUOUS");
    const text = formatErrorText(err.code, err.message, err.details);
    // 计数行
    assert.ok(text.includes("known_workspaces 另有 2 个未列"), `应有计数行（实测：${text}）`);
    // 截断后只剩 3 条路径
    const jsonPart = text.slice(text.indexOf("| ") + 2);
    const parsed = JSON.parse(jsonPart.slice(0, jsonPart.lastIndexOf("}") + 1)) as { known_workspaces: string[] };
    assert.equal(parsed.known_workspaces.length, 3, "长列表截到 3 条");
    // 主文案仍 ≤2 行（advice 提为第 2 行）
    assert.equal(err.message.split("——").length, 1, "原文无分隔线");
    const lines = splitHeadline(err.message, err.details);
    assert.equal(lines.length, 2, "advice 被提为第 2 行");
    assert.ok(text.includes(lines[1]!), "第 2 行在最终文本里");
    // advice 不在 details 段重复（提上去就不再说一遍）
    assert.ok(!jsonPart.includes("\"advice\""), "advice 已提到正文，details 段不重复");
    // 瘦身效果实测（相对未瘦身原文）
    const rawLen = err.message.length + JSON.stringify(err.details).length;
    const slimLen = text.length;
    assert.ok(slimLen < rawLen, `应比未瘦身更短（原 ${rawLen} → 今 ${slimLen}）`);
  } finally {
    rt.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("acc-49 ⑤：短列表不截——≤3 条的 details 数组原样保留（不为整齐把无损变有损）", () => {
  const text = formatErrorText("VALIDATION_ERROR", "短列表探针", { known_workspaces: ["a", "b"] });
  assert.ok(text.includes('"a"') && text.includes('"b"'), "两条都保留");
  assert.ok(!text.includes("另有"), "无计数行（没截就不该说截了）");
});
