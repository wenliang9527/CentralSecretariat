// test-doc-anchors.mjs — 条文在场锚（2026-12-02 拆分纪律 v1.12 堂议落地件，常政御批「批准，按推荐方法来」）。
//
// 咬住什么：文档型纪律的变异面。v1（关键词版）判别力不足——左相 t-0406 P2-2 五发弱变异实证：
// 单删章程 §2 bullet 或单删 SKILL ②′ 步骤都绿（版本史行/工具行同词兜住，「悄悄弱化一句话」挡不住）。
// v2（本版）改**按行断言**：章程 §2 拆分纪律 bullet 行内四语义齐＋版本史 v1.12 行在场；
// SKILL 接手方 B ②′ 行内收单先估＋两拍＋报毕自领齐——单删任一载体正文行即红。
// 章程、skill-body 和 skills stub 都随 OSS 导出（分别由 INCLUDE_DOCS、server/、skills/ 携带），主仓与快照树都可跑。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");

test("章程在场锚：§2 拆分纪律 bullet 行内四语义齐（按行断言——单删该行即红）", () => {
  const src = readFileSync(path.join(REPO, "docs", "政事堂-日常章程-v1.md"), "utf8");
  const line = src.split("\n").find((l) => l.startsWith("- **拆分纪律（收单先估"));
  assert.ok(line, "§2 拆分纪律 bullet 行在场（整行被删即红）");
  for (const kw of ["收单先估", "两拍报", "报毕自领", "沉默即继续", "无人可接"]) {
    assert.ok(line.includes(kw), `条款行语义「${kw}」在场（行内弱化即红）`);
  }
  assert.match(src, /^v1\.12（2026-12-02，右相执笔/m, "版本史 v1.12 行在场（含时长阈值舍弃留痕）");
});

test("SKILL 在场锚：接手方 B ②′ 收单先估行内两拍语义齐＋工具行两拍＋版本标记 v3.5.0（投影载体）", () => {
  const src = readFileSync(path.join(REPO, "server", "templates", "skill-body.md"), "utf8");
  const line = src.split("\n").find((l) => l.includes("**接手方 B**"));
  assert.ok(line, "接手方 B 流程行在场");
  for (const kw of ["收单先估", "两拍", "报毕自领", "无人可接"]) {
    assert.ok(line.includes(kw), `B②′ 行语义「${kw}」在场（投影行弱化即红）`);
  }
  // t-0408 P2-3：工具行（bus_progress 表项）是各席翻工具表先看到的冗余载体——单列断言防回退
  const toolRow = src.split("\n").find((l) => l.startsWith("| `bus_progress"));
  assert.ok(toolRow, "bus_progress 工具行在场");
  assert.ok(toolRow.includes("两拍"), "工具行两拍语义在场（回退单拍即红——t-0408 P2-3）");
  assert.match(src, /skill-body-v3\.5\.0/, "版本标记 v3.5.0（条款变更须 bump 让 stub 下发新正文）");
});

test("skills stub 锚：触发头、两拍工具行和真源版本标记一致", () => {
  const stub = readFileSync(path.join(REPO, "skills", "agent-bus", "SKILL.md"), "utf8");
  const src = readFileSync(path.join(REPO, "server", "templates", "skill-body.md"), "utf8");
  assert.ok(stub.startsWith("---\nname: agent-bus\ndescription: "), "技能触发头在场");
  assert.ok(stub.includes("点卯") && stub.includes("bus_status"), "触发说明含总线入口词");
  const toolRow = stub.split("\n").find((l) => l.startsWith("| `bus_progress"));
  assert.ok(toolRow, "stub 的 bus_progress 工具行在场");
  assert.ok(toolRow.includes("两拍"), "stub 工具行保留两拍提醒");
  const marker = (text) => text.split("\n").find((l) => l.startsWith("<!-- agent-bus skill-body-v"));
  assert.ok(marker(stub), "stub 版本标记在场");
  assert.equal(marker(stub), marker(src), "stub 版本标记与 skill-body 真源一致");
});
