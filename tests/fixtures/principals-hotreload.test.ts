// principals-hotreload.test.ts — E1 冒烟实弹抓出的真缺陷回归（server 补铸身份热重载）
//
// 缺陷史：rt.principals 只在 server 构造期加载——bus init（CLI 独立进程）在总线常驻
// 期间补铸身份后，server 内存态不知新 token → 所有带新 token 的 MCP 调用 401。
// 修复：findPrincipal miss 时比对 principals.json mtime，变了才整表重载
// （与 reloadDutyIfChanged 同款 mtime 口径姿势）。
// 测试法：直接调 mintPrincipal（bus init 的真函数，独立进程落盘语义），不经 rt.savePrincipals。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRuntime } from "../../server/src/bus.js";
import { mintPrincipal } from "../../server/src/deploy.js";

function tmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "bus-principals-hotreload-"));
}

test("E1 冒烟回归：总线常驻期间 bus init 补铸身份 → 立即可认证（401 修复）", async () => {
  const home = tmpHome();
  try {
    const rt = createRuntime({ home }); // server 启动：此时 principals.json 尚不存在
    assert.equal(rt.principals.principals.length, 0, "启动时空编制");

    // CLI 侧补铸（独立进程语义：mintPrincipal 自己读改写盘，server 内存无感知）
    await new Promise((r) => setTimeout(r, 10)); // mtime 时钟精度保险
    const minted = mintPrincipal({ home, ide: "zcode", name: "hotreload" });
    assert.equal(minted.created, true);

    // 修复行为：miss → mtime 变化 → 重载 → 命中
    const p = rt.findPrincipal(minted.token);
    assert.ok(p, "补铸身份的 token 必须立即可认证（修复前这里 401）");
    assert.equal(p.agent_id, minted.agent_id);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("E1 冒烟回归：补铸不丢既有身份（重载整表替换非清空）", async () => {
  const home = tmpHome();
  try {
    const rt = createRuntime({ home });
    const first = mintPrincipal({ home, ide: "zcode", name: "first" });
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(rt.findPrincipal(first.token), "首个身份（启动后补铸）命中");

    const second = mintPrincipal({ home, ide: "zcode", name: "second" });
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(rt.findPrincipal(first.token), "第二次补铸后旧身份仍在（整表重载）");
    assert.ok(rt.findPrincipal(second.token), "第二次补铸身份命中");
    assert.notEqual(first.agent_id, second.agent_id);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("t-0145 R1：补铸后他人（既有会话）先写 savePrincipals → 补铸身份不被抹掉", async () => {
  const home = tmpHome();
  try {
    const a = mintPrincipal({ home, ide: "zcode", name: "existing" }); // A 铸于 server 起之前（真实「既有会话」序）
    await new Promise((r) => setTimeout(r, 10));
    const rt = createRuntime({ home }); // server 起：内存有 A，mtime 认知=T_a
    const b = mintPrincipal({ home, ide: "zcode", name: "late-init" }); // 总线常驻期 CLI 补铸 B（server 内存不知，盘上 mtime 变）
    await new Promise((r) => setTimeout(r, 10));

    // 既有会话先发请求：findPrincipal(A) 命中（**不触发重载**——内存有 A）→ opStatus 尾部 savePrincipals
    assert.ok(rt.findPrincipal(a.token), "既有身份命中");
    rt.savePrincipals(); // 写前护栏应触发（T_b≠T_a）→ 重载合并 → 写；变异后直接覆盖写 → B 消失

    const disk = JSON.parse(fs.readFileSync(path.join(home, "principals.json"), "utf8"));
    assert.ok(disk.issued.some((i: { agent_id: string }) => i.agent_id === a.agent_id), "A 仍在盘");
    assert.ok(disk.issued.some((i: { agent_id: string }) => i.agent_id === b.agent_id), "补铸身份 B 不被整表覆盖抹掉（修复前这里消失）");
    assert.ok(rt.findPrincipal(b.token), "B 可认证（401 不变永久）");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("t-0145 R2：opStatus 经孤儿引用写 cursor → 写点现取生效（盘上与返回值一致）", async () => {
  const home = tmpHome();
  try {
    const rt = createRuntime({ home });
    const a = mintPrincipal({ home, ide: "zcode", name: "holder" });
    await new Promise((r) => setTimeout(r, 10));
    const pOld = rt.findPrincipal(a.token); // 旧数组内引用
    assert.ok(pOld);

    const b = mintPrincipal({ home, ide: "zcode", name: "later" });
    await new Promise((r) => setTimeout(r, 10));
    rt.findPrincipal("陌生 token 不命中"); // miss → mtime 变 → 整表重载 → pOld 孤儿化

    const ret = rt.opStatus(pOld!, { workspace_root: home.replace(/\\/g, "/") }); // 真链：写点现取（修复）→ cursor 进新表；变异 cur=pOld → 写孤儿
    const disk = JSON.parse(fs.readFileSync(path.join(home, "principals.json"), "utf8"));
    const diskA = disk.principals.find((p: { agent_id: string }) => p.agent_id === a.agent_id);
    assert.equal(diskA.cursor, ret.you.cursor, "盘上 cursor 与返回值一致（写点现取；变异 cur=pOld 时盘上=0≠返回 999999）");
    assert.ok(ret.you.cursor > 0, "cursor 真实推进");
    assert.ok(disk.issued.some((i: { agent_id: string }) => i.agent_id === b.agent_id), "B 仍在盘");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
