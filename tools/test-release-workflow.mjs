// release workflow 静态锚：tag 目标、顺序发布、partial_release 与版本一致性。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const workflow = new URL("../.github/workflows/release.yml", import.meta.url);
const src = fs.existsSync(workflow) ? fs.readFileSync(workflow, "utf8") : "";
const withWorkflow = (name, fn) => test(name, { skip: src === "" ? "快照不含 release.yml" : false }, fn);

withWorkflow("release-workflow① gh release 显式绑定 workflow SHA", () => {
  assert.match(src, /gh release create[\s\S]*?--target\s+"?\$\{\{\s*github\.sha\s*\}\}"?/, "自动 tag 必须指向被验证的 workflow SHA");
});

withWorkflow("release-workflow② npm 与 GitHub 合并为单一顺序发布 job", () => {
  assert.doesNotMatch(src, /^\s{2}publish-npm:/m, "不得保留独立 publish-npm job");
  assert.doesNotMatch(src, /^\s{2}publish-github:/m, "不得保留独立 publish-github job");
  assert.match(src, /^\s{2}publish:/m, "应存在单一 publish job");
  assert.match(src, /^\s{4}needs:\s*candidate\s*$/m, "publish 必须依赖 candidate");
  const npmAt = src.indexOf("npm publish");
  const ghAt = src.indexOf("gh release create");
  assert.ok(npmAt >= 0 && ghAt >= 0 && npmAt < ghAt, "npm 必须先于 GitHub Release");
});

withWorkflow("release-workflow③ 半发布状态显式化", () => {
  assert.match(src, /partial_release/, "第二步失败必须明确报告 partial_release");
});

withWorkflow("release-workflow④ candidate 版本与 server/package.json 同源校验", () => {
  assert.match(src, /server\/package\.json/, "workflow 必须校验 candidate 与源包版本一致");
  assert.match(src, /v\$version/, "tag 名必须由 candidate version 派生");
});
