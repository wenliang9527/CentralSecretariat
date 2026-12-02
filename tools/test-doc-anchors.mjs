// test-doc-anchors.mjs — 条文在场锚（2026-12-02 拆分纪律 v1.12 堂议落地件，常政御批「批准，按推荐方法来」）。
//
// 咬住什么：文档型纪律的变异面——章程与 SKILL 双载体的「收单先估」条文在场。文档条文此前零机器
// 可检面（「改章程没同步 SKILL」同型的坑，章程附录 A 已有先例警示）；本件让「条文被删/被改名」
// 变红。两载体都随 OSS 导出（章程在 INCLUDE_DOCS、skill-body 随 server/），主仓与快照树都可跑。
// 变异：删任一载体的收单先估条文 → 对应锚红。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");

test("章程在场锚：收单先估条文在 docs/政事堂-日常章程-v1.md（v1.12 拆分纪律四语义齐）", () => {
  const src = readFileSync(path.join(REPO, "docs", "政事堂-日常章程-v1.md"), "utf8");
  assert.match(src, /收单先估/, "条文主标记在场（被删即红）");
  assert.match(src, /报毕自领/, "blocked 通道＋报毕自领语义在场");
  assert.match(src, /沉默即继续/, "默认不裁语义在场（凡要派单方多走一步的不进流程）");
  assert.match(src, /无人可接不必报/, "有人可接前置限闸在场（堂议分歧#4 采左相 §五）");
});

test("SKILL 在场锚：收单先估条文在 server/templates/skill-body.md（投影载体）", () => {
  const src = readFileSync(path.join(REPO, "server", "templates", "skill-body.md"), "utf8");
  assert.match(src, /收单先估/, "SKILL 投影载体条文在场（章程改了 SKILL 没同步＝同型坑）");
  assert.match(src, /skill-body-v3\.4\.0/, "版本标记 v3.4.0（条款变更须 bump 让 stub 下发新正文）");
});
