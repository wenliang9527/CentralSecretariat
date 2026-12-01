// contract.test.ts — §7.3 九条契约 fixture 全量执行（验收 8 的载体）
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runFixture, type FixtureDef } from "./fixture-runner.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtureFiles = fs.readdirSync(here).filter((f) => f.endsWith(".json")).sort();

test("fixture 清单完整（§7.3 v2.5 共 9 条）", () => {
  assert.equal(fixtureFiles.length, 9, `期望 9 条 fixture，实际 ${fixtureFiles.length}：${fixtureFiles.join(", ")}`);
});

for (const f of fixtureFiles) {
  const def = JSON.parse(fs.readFileSync(path.join(here, f), "utf8")) as FixtureDef;
  test(`契约 ${def.id}：${def.title}`, async () => {
    const r = await runFixture(def);
    assert.equal(r.ok, true, r.error);
  });
}
