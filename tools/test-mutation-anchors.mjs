// test-mutation-anchors.mjs — 变异锚健康看守（2026-12-03，左相 t-0423 检 P1-3 的门面收口）
//
// 病：11-28 拆 verdict.ts/chain.ts 时 16 发变异锚没随迁——from 串在源码里漂移失配（缩进/相邻行
// 变化），MISS 现役 6 天无人发现：mut-*.mjs 有「锚未命中即红」的判据，但它们①不在 test-all 矩阵
// ②真跑需 worktree（主树护栏拒跑）——于是变异面从所有自动门里静默掉出。
//
// 本看守器＝**锚健康层**（秒级，零变异执行）：逐套件逐发复算 `from` 串在其 `file` 里的命中数，
// 命中 ≥1＝活；=0＝MISS 即红（file 不可读也算红）。真跑证红绿仍属 mut-*.mjs（worktree 内手工批），
// 两层分工：本件管「锚还在不在」，mut-*.mjs 管「变异红不红」。
// 用法：node --test tools/test-mutation-anchors.mjs（挂 test-all 矩阵与 CI）。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// mut-t0199 的锚内联在脚本 MUTS[] 里（无 muts.json），锚健康由其自身结构保证——本看守器只收
// muts.json 外置形态的七套（mut-acc43/44/45/46/47/4849）。t-0199 单后来三席拆分施工时其锚面
// 已随 99fc4a4/27904f9 系列修毕闭环，不在本件扩面。
const SUITES = ["mut-acc43", "mut-acc44", "mut-acc45", "mut-acc46", "mut-acc47", "mut-acc4849", "mut-acc62", "mut-acc63", "mut-acc72", "mut-acc73", "mut-tx01a", "mut-acc75"];

for (const suite of SUITES) {
  const file = path.join(ROOT, "tools", `${suite}.muts.json`);
  test(`${suite}: 全发锚命中（from 串在其 file 里存在——拆分/重构必须随迁锚，MISS 即红）`, () => {
    const doc = JSON.parse(fs.readFileSync(file, "utf8"));
    const arr = Array.isArray(doc) ? doc : doc.mutations ?? doc.muts ?? [];
    assert.ok(arr.length > 0, `${suite}.muts.json 无变异条目（文件损坏？）`);
    for (const m of arr) {
      const abs = path.join(ROOT, m.file);
      let src;
      try {
        src = fs.readFileSync(abs, "utf8");
      } catch {
        assert.fail(`${suite}/${m.id}：file 不可读（${m.file}）——锚指向的文件不存在`);
      }
      const hits = src.split(m.from).length - 1;
      assert.ok(
        hits >= 1,
        `${suite}/${m.id}（${m.name}）：from 锚在 ${m.file} 中 0 命中——源码重构/拆分后锚未随迁（11-28 verdict/chain 迁出的同型病）。修法＝按现文件字面重锚 from 或同步改 file 字段，然后 worktree 内真跑该套件证红`,
      );
    }
  });
}
