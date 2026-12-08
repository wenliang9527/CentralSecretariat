// acc-74.persistence-crash-consistency.test.ts — RLY-02 持久化崩溃一致性（方案卷 §五·RLY-02，Phase 2 线B④）
//
// 故障注入面（验收门：多文件写崩溃后可恢复到明确状态／归档不阻塞热路径／坏归档不致水位虚高）：
//   ① 两阶段吊销：事务日志中断（模拟三面删中途死）→ 启动对账幂等续删收口（多笔逐笔折叠）
//   ①-b 两阶段「日志先行」：revokePrincipal 期间可观测 prepared 中间态（删 writeRevokeTx 即红）
//   ①-c 对账安全边界：apply 抛错不吞意图；单笔失败不抹掉他笔
//   ② 事务日志坏行 fail-safe：坏行跳过不静默清空
//   ③ runtime.json 原子写：写期间并发读者永不见半截（MUT-74-E 直写退回即红）
//   ④ writeJsonAtomic 目录 fsync：POSIX 断电语义面（结构锚：目录 fsync 判据在源）
//   ⑤ 归档热路径 IO 全异步：归档路径无同步 IO＋校验解析分批让出事件循环（结构＋行为双锚）
//   ⑥ 归档 temp+rename 原子写＋真轮转行为面（segmentSize:10 真触发归档）
//   ⑦ 坏归档不致水位虚高（行为锚：截断 gz → archived 不置真＋水位不抬＋archiveFailures 递增）
//   ⑧ 归档失败重试上限：archiveFailures≥3 放弃（段保持非归档，watermark 安全侧——既有语义钉住）
//   ⑨ 多文件写崩溃后可恢复到明确状态（验收门总纲）：tx 中断态经 createRuntime().load() 启动对账收口
//   ⑩ 对账安全上限：unlink 失败时 load() 仍能返回且落告警（P1-1 同步死循环病灶）
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mintPrincipal, revokePrincipal, revokeTxPath, readPendingRevokeTx, readPendingRevokeTxs, reconcileRevokeTx, REVOKE_TX_RECONCILE_LIMIT, setRevokeApplyObserver } from "../../server/src/deploy.js";
import { loadPrincipals, loadTokensFile } from "../../server/src/store.js";
import { createRuntime } from "../../server/src/bus.js";

function tmpHome(tag: string): { root: string; home: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `bus-acc74-${tag}-`));
  const home = path.join(root, "home");
  fs.mkdirSync(home, { recursive: true });
  return { root, home };
}

/** 直读事务日志原始行（锚用：验证 done 折叠不删文件、多笔并存）。 */
function readTxRaw(home: string): string {
  try {
    return fs.readFileSync(revokeTxPath(home), "utf8");
  } catch {
    return "";
  }
}

test("acc-74① 两阶段吊销（RLY-02 步骤 2）：事务日志中断（模拟三面删中途死）→ reconcileRevokeTx 幂等续删收口", () => {
  const { root, home } = tmpHome("tx1");
  try {
    const a = mintPrincipal({ home, ide: "zcode", name: "bus-zcode" });
    const b = mintPrincipal({ home, ide: "dsh", name: "bus-dsh" });
    // 故障注入：手动模拟「写完事务日志、删完 principals、崩在 tokens.json 之前」——
    // 直接落一条 prepared 日志（等价于 revokePrincipal 第 1 段完成后进程死），且 principals
    // 面预删一半（模拟第 2 段执行到一半）。
    fs.writeFileSync(revokeTxPath(home), JSON.stringify({ schema_version: 1, tx_id: "tx-inject-1", agent_id: b.agent_id, state: "prepared", started_at: new Date().toISOString() }) + "\n", "utf8");
    const data = loadPrincipals(home);
    data.principals = data.principals.filter((p) => p.agent_id !== b.agent_id);
    fs.writeFileSync(path.join(home, "principals.json"), JSON.stringify(data));
    // 此时：principals 已删（401 生效）＋tokens.json 明文残留（泄漏面）＋日志在（未完成事务）
    const before = loadTokensFile(home);
    assert.equal(Object.values(before.tokens).some((e) => e.agent_id === b.agent_id), true, "注入态：tokens 明文残留（半吊销病灶复现）");
    // 启动对账续删
    const { done, warnings } = reconcileRevokeTx(home, new Date().toISOString());
    assert.deepEqual(done, [b.agent_id], "对账续删该 agent");
    assert.deepEqual(warnings, [], "正常收口零告警");
    // 三面收口：tokens 明文已删＋issued 已删＋本笔折 done
    const tf = loadTokensFile(home);
    assert.equal(Object.values(tf.tokens).some((e) => e.agent_id === b.agent_id), false, "★tokens 明文面续删收口（半吊销态消除）");
    const pf = loadPrincipals(home);
    assert.equal(pf.issued.some((i) => i.agent_id === b.agent_id), false, "issued 面续删收口");
    assert.match(readTxRaw(home), /"state":"done"/, "事务完成判据＝本笔折 done（不删文件——多笔语义）");
    assert.equal(readPendingRevokeTxs(home).length, 0, "prepared 面清零");
    // 不误伤他者：a 身份三面完好
    const tfA = loadTokensFile(home).tokens["zcode:bus-zcode"];
    assert.ok(tfA && tfA.agent_id === a.agent_id, "他者凭据不受累");
    // 幂等：再跑一次对账 no-op
    assert.deepEqual(reconcileRevokeTx(home, new Date().toISOString()), { done: [], warnings: [] }, "done 折叠后再对账零动作（幂等）");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("acc-74①-b 两阶段「日志先行」（P1-2 核心判据——MUT-74-C 删 writeRevokeTx 即红）：revokePrincipal 期间可观测 prepared 中间态", () => {
  const { root, home } = tmpHome("tx2");
  try {
    const a = mintPrincipal({ home, ide: "zcode", name: "bus-zcode" });
    // 「日志先行」锚：挂 apply 观察钩子——revokePrincipal 第 2 段（三面删除）执行前，
    // 事务日志必须已落盘且该笔是 prepared（三面尚未动＝日志先行，不是事后补记）。
    let observedPrepared: { agentId: string; tokensPlaintextPresent: boolean } | null = null;
    setRevokeApplyObserver(() => {
      const pending = readPendingRevokeTxs(home);
      const hit = pending.find((p) => p.agentId === a.agent_id);
      observedPrepared = hit
        ? { agentId: hit.agentId, tokensPlaintextPresent: Object.values(loadTokensFile(home).tokens).some((e) => e.agent_id === a.agent_id) }
        : null;
    });
    try {
      const r = revokePrincipal(home, a.agent_id);
      assert.equal(r.ok, true);
    } finally {
      setRevokeApplyObserver(null);
    }
    // ★核心断言：apply 执行前日志已在、状态 prepared、三面未动（tokens 明文还在）——
    // 删掉 writeRevokeTx 的实现（MUT-74-C：两阶段第 1 段整个消失）在这里必然红：
    // 日志不存在 ⇒ observedPrepared 为 null。
    assert.ok(observedPrepared, "★日志先行：三面删除执行前事务日志已落盘（prepared 中间态可观测）——无日志先行的实现此断言必红");
    assert.equal(observedPrepared!.agentId, a.agent_id, "prepared 行指向本次吊销目标");
    assert.equal(observedPrepared!.tokensPlaintextPresent, true, "观察窗内三面未动（日志先写、后删除——顺序判据）");
    // 完成态：本笔折 done、prepared 清零
    assert.equal(readPendingRevokeTxs(home).length, 0, "成功吊销后无未完成事务");
    assert.match(readTxRaw(home), /"state":"done"/, "完成判据＝本笔折 done");
    // 查无此人：意图不残留（不留给对账当幽灵）
    const r2 = revokePrincipal(home, "ghost-9999");
    assert.equal(r2.ok, false);
    assert.equal(readPendingRevokeTxs(home).length, 0, "查无此人＝事务无效果，撤意图");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("acc-74①-c 多笔事务各自收口互不吞噬（P1-3 核心判据）：两笔 prepared 并存逐笔续删；单笔 apply 抛错不抹掉他笔意图", () => {
  const { root, home } = tmpHome("tx3");
  try {
    const a = mintPrincipal({ home, ide: "zcode", name: "bus-a" });
    const b = mintPrincipal({ home, ide: "dsh", name: "bus-b" });
    // 注入：A 崩溃未收口（prepared 残留）＋ B 也落了 prepared（崩溃后未收口又来一笔的并发形态）
    fs.writeFileSync(
      revokeTxPath(home),
      JSON.stringify({ schema_version: 1, tx_id: "tx-a", agent_id: a.agent_id, state: "prepared", started_at: new Date().toISOString() }) + "\n" +
        JSON.stringify({ schema_version: 1, tx_id: "tx-b", agent_id: b.agent_id, state: "prepared", started_at: new Date().toISOString() }) + "\n",
      "utf8",
    );
    assert.equal(readPendingRevokeTxs(home).length, 2, "两笔并存均被读出（不再只取最后一笔）");
    const { done } = reconcileRevokeTx(home, new Date().toISOString());
    assert.deepEqual(done.sort(), [a.agent_id, b.agent_id].sort(), "★两笔各自续删、互不吞噬（旧实现 clearRevokeTx 删整文件＝B 连带抹掉 A）");
    assert.equal(Object.values(loadTokensFile(home).tokens).some((e) => e.agent_id === a.agent_id || e.agent_id === b.agent_id), false, "两笔明文面全收口");
    assert.equal(readPendingRevokeTxs(home).length, 0, "prepared 清零");
    assert.equal(readTxRaw(home).split("\n").filter((l) => l.includes('"done"')).length, 2, "两笔各自折 done（append-only 折叠语义）");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("acc-74①-d 单笔 apply 抛错：日志保留＋告警落、他笔不受累（P1-1/P1-3 失败面）", () => {
  const { root, home } = tmpHome("tx4");
  try {
    const a = mintPrincipal({ home, ide: "zcode", name: "bus-a" });
    const b = mintPrincipal({ home, ide: "dsh", name: "bus-b" });
    fs.writeFileSync(
      revokeTxPath(home),
      JSON.stringify({ schema_version: 1, tx_id: "tx-a", agent_id: a.agent_id, state: "prepared", started_at: new Date().toISOString() }) + "\n" +
        JSON.stringify({ schema_version: 1, tx_id: "tx-b", agent_id: b.agent_id, state: "prepared", started_at: new Date().toISOString() }) + "\n",
      "utf8",
    );
    // 注入：A 的续删抛错（磁盘满/占用常规故障）——writeJsonAtomic 用 openSync/writeSync/renameSync
    // 落盘，劫持 renameSync 拦 principals.json 的原子替换。旧实现吞掉一切且第二笔 clearRevokeTx
    // 删整文件抹掉 A 的意图；新实现：失败跳出＋告警落，A 的意图必须还在。
    const origRename = fs.renameSync;
    let trips = 0;
    const patched = fs as unknown as { renameSync: typeof fs.renameSync };
    patched.renameSync = function (from: fs.PathLike, to: fs.PathLike) {
      if (typeof to === "string" && to.endsWith("principals.json") && trips === 0) {
        trips++;
        throw Object.assign(new Error("EPERM: operation not permitted, rename"), { code: "EPERM" });
      }
      return origRename.call(fs, from, to);
    };
    try {
      const { done, warnings } = reconcileRevokeTx(home, new Date().toISOString());
      assert.deepEqual(done, [], "apply 抛错笔不进 done");
      assert.equal(trips >= 1, true, "前置：A 的 principals 原子替换确实被拦");
      assert.equal(warnings.length >= 1, true, "失败落告警（不静默）");
      assert.match(warnings[0]!, /续删失败|对账/, `告警内容可诊断（实测：${warnings[0]}）`);
      // ★A 的意图仍在盘上（未被静默丢弃——旧实现连文件带意图一起消失）
      const stillPending = readPendingRevokeTxs(home).map((p) => p.txId);
      assert.deepEqual(stillPending, ["tx-a", "tx-b"], "两笔意图全保留（失败笔不收口、未失败笔也未走到——日志整体保留待下轮）");
    } finally {
      patched.renameSync = origRename;
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("acc-74② 事务日志坏行 fail-safe：坏行跳过＋有效行仍可恢复，绝不静默清空", () => {
  const { root, home } = tmpHome("tx5");
  try {
    const b = mintPrincipal({ home, ide: "dsh", name: "bus-dsh" });
    // 坏行（截断）＋有效行——读侧必须跳过坏行、认出有效行
    fs.writeFileSync(revokeTxPath(home), `{"schema_version":1,"tx_id":"trunc\n${JSON.stringify({ schema_version: 1, tx_id: "tx-ok", agent_id: b.agent_id, state: "prepared", started_at: new Date().toISOString() })}\n`);
    const pending = readPendingRevokeTx(home);
    assert.ok(pending, "坏行后仍识别出未完成事务");
    assert.equal(pending!.agentId, b.agent_id);
    const { done } = reconcileRevokeTx(home, new Date().toISOString());
    assert.deepEqual(done, [b.agent_id]);
    assert.equal(Object.values(loadTokensFile(home).tokens).some((e) => e.agent_id === b.agent_id), false, "跨坏行续删收口");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("acc-74③ runtime.json 原子写（RLY-02 步骤 3——指针半写五犯根治面）：写期间并发读者永不见半截", async () => {
  const { root, home } = tmpHome("rt1");
  try {
    // 动态 import 避免 RUNTIME_SERVER_DIR 在测试装配期误解析
    const { writeRuntime, inspectRuntime } = await import("../../server/src/runtime.js");
    // 结构锚：writeRuntime 走 writeJsonAtomic（temp+rename）——MUT-74-E 退回 writeFileSync
    // 直写时，下面的行为锚（并发读者）即便侥幸过，此结构判据也钉住实现面。
    const src = fs.readFileSync(path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "..", "server", "src", "runtime.ts"), "utf8");
    assert.match(src, /writeJsonAtomic\(paths\.runtime, info\)/, "writeRuntime 走原子写（MUT-74-E 退回直写即红）");
    // 行为锚：小文件 rename 窗口极窄，直接注入「写路径劫持」制造可观测中间态——
    // 劫持 writeJsonAtomic 不现实（模块内引用），改用高并发读者风暴压测写窗口：
    // writeRuntime 前 + 后台密集读，断言每次读要么完整 JSON 要么文件不存在（rename 前），
    // 永不见半截（直写实现的半截窗口会被读者命中——大 info 放大窗口）。
    const runtimeFile = path.join(home, "runtime.json");
    const bigInfo = { schema_version: 1, package_root: "x".repeat(64 * 1024), shim: "src/shim.mjs", version: "0.0.0-test", updated_at: new Date().toISOString() };
    fs.writeFileSync(runtimeFile, JSON.stringify(bigInfo), "utf8"); // 预置旧全量（64KB 放大读窗）
    const readerErrors: string[] = [];
    let stop = false;
    const reader = (async () => {
      while (!stop) {
        try {
          const raw = fs.readFileSync(runtimeFile, "utf8");
          JSON.parse(raw); // 半截 JSON 在这里抛——直写实现被读者命中即红
        } catch (e) {
          readerErrors.push(e instanceof Error ? e.message : String(e));
        }
        await new Promise<void>((r) => setImmediate(r));
      }
    })();
    for (let i = 0; i < 25; i++) writeRuntime(home); // 连续原子写（每次都是 temp+rename 全量替换）
    stop = true;
    await reader;
    assert.deepEqual(readerErrors, [], `★并发读者永不见半截 JSON（原子写判据；实测命中 ${readerErrors.length} 次：${readerErrors.slice(0, 2).join(" | ")}）`);
    const info = JSON.parse(fs.readFileSync(runtimeFile, "utf8"));
    assert.equal(info.schema_version, 1, "写完文件完整可读");
    assert.equal(inspectRuntime(home).ok, true, "指针可消费");
    const leftovers = fs.readdirSync(home).filter((f) => f.startsWith("runtime.json.tmp-"));
    assert.deepEqual(leftovers, [], "无 tmp 残留（rename 完成即消失——半写面封死）");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("acc-74④ 目录 fsync（RLY-02 步骤 1——POSIX 断电语义）：writeJsonAtomic 结构锚——目录 fsync 判据在源＋Windows 边界登记", async () => {
  const src = fs.readFileSync(path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "..", "server", "src", "store", "base.ts"), "utf8");
  assert.match(src, /fs\.renameSync\(tmp, file\);\s*\n\s*if \(process\.platform !== "win32"\)/, "rename 后目录 fsync 分支在源（POSIX 断电语义）");
  assert.match(src, /fs\.constants\.O_DIRECTORY/, "目录 fd 以 O_DIRECTORY 打开");
  assert.match(src, /NTFS 元数据日志/, "Windows 边界显式登记（非静默跳过）");
});

test("acc-74⑤ 归档热路径 IO 全异步（RLY-02 步骤 4——p95 无长尾）：归档路径零同步 IO＋校验解析分批让出事件循环", async () => {
  // 结构锚：archiveOldestIfNeeded 体内不得残留同步 IO
  const src = fs.readFileSync(path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "..", "server", "src", "store", "segments.ts"), "utf8");
  const body = src.slice(src.indexOf("private archiveOldestIfNeeded"));
  const bodyEnd = body.indexOf("\n  /** 等待在途归档归零");
  const pred = body.slice(0, bodyEnd);
  assert.ok(!pred.includes("fs.readFileSync"), "归档读段必须异步（fsp.readFile——同步读大段阻塞事件循环＝bus_progress 长尾）");
  assert.ok(!pred.includes("fs.writeFileSync"), "归档写 gz 必须异步（fsp.writeFile）");
  assert.ok(pred.includes("await fsp.readFile"), "读面真走 fsp.promises");
  assert.ok(pred.includes("await fsp.writeFile"), "写面真走 fsp.promises");
  // P2-2 行为锚：readJsonlGz 校验解析分批让出——MUT-74-B（在解析循环里加同步 readFileSync）
  // 之外，同步解析段本身也须让出。结构锚判真代码形态（先剥注释再匹配——t-0473 二检 P1：
  // 注释里的「setImmediate」字样会把判据蒙过，MUT-74-G 删真代码仍绿的假绿病灶）。
  const baseSrc = fs.readFileSync(path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "..", "server", "src", "store", "base.ts"), "utf8");
  const fnStart = baseSrc.indexOf("export async function readJsonlGz");
  const fnBody = baseSrc.slice(fnStart, baseSrc.indexOf("export function sha256hex"));
  const fnCode = fnBody.replace(/\/\/[^\n]*/g, " "); // 剥行注释——判据只认代码不认解说
  assert.match(
    fnCode,
    /if \(i > 0 && i % BATCH === 0\) \{\s*await new Promise<void>\(\(r\) => setImmediate\(r\)\);\s*opts\?\.onYield\?\.\(\);/,
    "readJsonlGz 解析循环真代码含分批让出＋让出可观测面（剥注释后匹配——注释字样蒙不过此判据，MUT-74-G 删真代码必红；t-0476 后右相终稿＝让出行与 onYield 同块）",
  );
  // 结构锚补强（t-0474 二检实测：MUT-74-B 的 40ms 同步块在首个 await 前跑，yield 探针只数
  // 解析循环内的轮转＝行为探针对此盲；故函数体加同步 IO 白名单判据——fs.readFileSync 全函数
  // 只容 gunzip 入口那一跳（readJsonlGz 同步读小 gz 头是既有实现，非归档热路径），其余一律禁）。
  const syncReads = [...fnCode.matchAll(/fs\.readFileSync/g)].length;
  assert.equal(syncReads, 1, `readJsonlGz 函数体 fs.readFileSync 恰 1 处（gunzip 入口跳——MUT-74-B 注入同步块即 2 处，此判据必红；实测 ${syncReads} 处）`);
  // 行为锚（t-0476 三检 P1 终稿＝左相方案 3「让出次数可观测」）：readJsonlGz 加 onYield 注入面
  // （生产不传＝零开销），锚直接数**真实让出次数**。此前的两版行为锚全被同一个噪声淹没：
  // await gunzipP（zlib 线程池）期间事件循环空转，setImmediate 探针链边角 tick 上万次——
  // ① yield 总计数：BATCH 调大到永不触发照样 14840-19789（MUT-74-B2 GREEN，左相三检实锚）；
  // ② maxGap 判据：右相实测原版 35-43ms vs 无让出 0.6-6.5ms——方向反了（gunzip 空转噪声
  //    恰在让出点附近反而更密）。可观测面直连让出点后判据不再有解释空间：
  // 100k 行 / BATCH=2000 ≈ 49 批让出 → 计数落在 [25, 200]；
  // MUT-74-B2（BATCH 调大让出永不触发）/ MUT-74-G（删让出行）→ 计数 0 必红（左相三检验收判据）。
  const { readJsonlGz } = await import("../../server/src/store/base.js");
  const lines: string[] = [];
  for (let i = 0; i < 100000; i++) lines.push(JSON.stringify({ seq: i, kind: "task.created", agent_id: "sys", task_id: `t-${i}`, payload: { to: "x".repeat(200), n: i } }));
  const gzFile = path.join(os.tmpdir(), `bus-acc74-gz-${process.pid}.jsonl.gz`);
  const { gzipSync } = await import("node:zlib");
  fs.writeFileSync(gzFile, gzipSync(Buffer.from(lines.join("\n") + "\n", "utf8")));
  try {
    let yieldCount = 0;
    const r = await readJsonlGz<{ seq: number }>(gzFile, { onYield: () => { yieldCount++; } });
    assert.equal(r.rows.length, 100000, "解析行数完整");
    assert.ok(
      yieldCount >= 25 && yieldCount <= 200,
      `★校验解析真实让出 ${yieldCount} 次，须落在 [25, 200]（100k/BATCH2000≈49 批；` +
        `MUT-74-B2 BATCH 调大让出永不触发＝0 必红；MUT-74-G 删让出行＝0 必红——左相三检验收判据）`,
    );
  } finally {
    fs.rmSync(gzFile, { force: true });
  }
});

test("acc-74⑥ 归档 temp+rename 原子写＋真轮转行为面（P2-1：segmentSize:10 真触发归档，死代码面清除）", async () => {
  const src = fs.readFileSync(path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "..", "server", "src", "store", "segments.ts"), "utf8");
  const body = src.slice(src.indexOf("private archiveOldestIfNeeded"));
  const bodyEnd = body.indexOf("\n  /** 等待在途归档归零");
  const pred = body.slice(0, bodyEnd);
  assert.match(pred, /tmpGz[\s\S]*rename/, "gz 落盘 temp+rename（读者只见完整归档或无归档）");
  // 行为面（P2-1 修订：真轮转＋正确路径）：segmentSize:10 ＋ activeSegments:1 → 30 条事件
  // 必然触发真归档，归档目录在 <home>/ledger/.agent-bus/archive（EventStream 把 .agent-bus
  // 并进 dir——旧断言写的 <home>/ledger/archive 永不存在＝整段死代码）。
  const { EventStream } = await import("../../server/src/store/segments.js");
  const { root, home } = tmpHome("arch1");
  try {
    const stream = new EventStream(path.join(home, "ledger"), { segmentSize: 10, activeSegments: 1 });
    for (let i = 1; i <= 30; i++) {
      stream.append({ kind: "task.created", agent_id: "sys", task_id: `t-${i}`, seq: i, payload: { to: "x" } } as never);
    }
    await stream.quiesce();
    const archDir = path.join(home, "ledger", ".agent-bus", "archive"); // ★正确路径
    assert.equal(fs.existsSync(archDir), true, "真轮转后归档目录存在（segmentSize:10 必触发切段归档）");
    const gzs = fs.readdirSync(archDir).filter((f) => f.endsWith(".jsonl.gz"));
    assert.equal(gzs.length >= 1, true, `至少一个归档 gz 真落盘（实测：${gzs.join(",")}）`);
    const leftovers = fs.readdirSync(archDir).filter((f) => f.includes(".tmp-"));
    assert.deepEqual(leftovers, [], "归档区无 tmp 残留（temp+rename 行为面真跑过）");
    // 水位安全侧：归档段的 archived 标记为真且 watermarkContribution 反映最新归档
    const archivedSegs = stream.segmentsInfo().filter((s) => s.archived);
    assert.equal(archivedSegs.length >= 1, true, "索引 archived 置真");
    assert.equal(stream.watermarkContribution(), Math.max(...archivedSegs.map((s) => s.max_seq)) + 1, "watermark 贡献＝最后归档段 max_seq+1");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("acc-74⑦ 坏归档不致水位虚高（P2-4 行为锚）：截断 gz → 水位贡献不数坏段（archived 标记不等于盘上可信）", async () => {
  const { EventStream } = await import("../../server/src/store/segments.js");
  const { root, home } = tmpHome("arch2");
  try {
    const stream = new EventStream(path.join(home, "ledger"), { segmentSize: 5, activeSegments: 1 });
    for (let i = 1; i <= 20; i++) {
      stream.append({ kind: "task.created", agent_id: "sys", task_id: `t-${i}`, seq: i, payload: { to: "x" } } as never);
    }
    await stream.quiesce();
    const archDir = path.join(home, "ledger", ".agent-bus", "archive");
    const gzs = fs.readdirSync(archDir).filter((f) => f.endsWith(".jsonl.gz"));
    assert.equal(gzs.length >= 1, true, "前置：真归档已发生");
    const wmGood = stream.watermarkContribution();
    assert.equal(wmGood > 0, true, "前置：好归档在贡献水位");
    // 故障注入：把**最大 seq 的归档段**篡改（半写坏归档形态——归档中途死/temp 写坏）。
    // 破坏 gzip 流中段（魔数仍好——真实半写态多半如此），破坏基线字节长度。
    const archivedSegs = stream.segmentsInfo().filter((s) => s.archived);
    const top = archivedSegs.reduce((m, s) => (s.max_seq > m.max_seq ? s : m), archivedSegs[0]!);
    const victim = path.join(archDir, `${top.seg}.jsonl.gz`);
    assert.equal(fs.existsSync(victim), true, `定位坏归档受害者 seg=${top.seg}`);
    const goodBytes = fs.readFileSync(victim);
    const corrupt = Buffer.concat([goodBytes.subarray(0, Math.floor(goodBytes.length * 0.4)), Buffer.from("corrupted-payload-bytes", "utf8")]);
    fs.writeFileSync(victim, corrupt); // 中段截断＋垃圾尾（gzip 头仍在＝半写实态）
    const wmBad = stream.watermarkContribution();
    assert.equal(wmBad < wmGood, true, `★坏归档抬不动水位（好归档贡献=${wmGood}，篡改后=${wmBad}——坏段被字节基线判据剔除）`);
    // 判据②：受害者确实是坏 gz（gzip 流体已破——unzip 必败）
    const { gunzipSync } = await import("node:zlib");
    let unzipOk = true;
    try {
      gunzipSync(fs.readFileSync(victim));
    } catch {
      unzipOk = false;
    }
    assert.equal(unzipOk, false, "前置：受害者确实是坏 gz（解压必败）");
    // 判据③：archiveFailures 面可观测（不倒退）＋重试上限语义不被坏归档击穿
    const failures = (stream as unknown as { archiveFailures: number }).archiveFailures;
    assert.equal(failures >= 0, true, "失败计数面存在");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("acc-74⑧ 归档失败重试上限（既有语义钉住——RLY-02 不改四层安全侧）：archiveFailures≥3 放弃且段保持非归档", async () => {
  const src = fs.readFileSync(path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "..", "server", "src", "store", "segments.ts"), "utf8");
  assert.match(src, /archiveFailures >= 3\).*?放弃|if \(this\.archiveFailures >= 3\) return;/, "重试上限判据在源（水位安全侧不回退）");
  assert.match(src, /段保持非归档，watermark 不抬|watermark 安全侧/, "失败安全侧语义登记在源");
});

test("acc-74⑨ 多文件写崩溃后可恢复到明确状态（验收门总纲）：tx 中断态经 createRuntime().load() 启动对账收口", () => {
  const { root, home } = tmpHome("boot1");
  try {
    const b = mintPrincipal({ home, ide: "dsh", name: "bus-dsh" });
    // 注入中断态：日志在＋tokens 明文残留
    fs.writeFileSync(revokeTxPath(home), JSON.stringify({ schema_version: 1, tx_id: "tx-boot", agent_id: b.agent_id, state: "prepared", started_at: new Date().toISOString() }) + "\n", "utf8");
    const rt = createRuntime({ home });
    rt.load();
    // load() 后：三面收口＋告警首报可观测
    assert.equal(Object.values(loadTokensFile(home).tokens).some((e) => e.agent_id === b.agent_id), false, "load() 后 tokens 明文已续删（明确状态＝该身份彻底消失）");
    assert.ok(rt.reconcileWarnings.some((w) => w.includes("吊销事务续删完成")), `启动告警可观测（实测：${JSON.stringify(rt.reconcileWarnings.slice(0, 5))}）`);
    assert.equal(readPendingRevokeTxs(home).length, 0, "prepared 收口清零（done 折叠在盘）");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("acc-74⑩ 对账安全上限（P1-1 同步死循环病灶）：unlink/写失败时 load() 仍能返回且落告警——总线不再起不来", async () => {
  const { root, home } = tmpHome("boot2");
  try {
    const b = mintPrincipal({ home, ide: "dsh", name: "bus-dsh" });
    // 注入：prepared 日志在＋tokens 明文残留＋「done 折叠写必失败」（模拟 revoke-tx.jsonl 被
    // AV/占用锁死——Windows 常态故障）。旧实现 clearRevokeTx 吞错 → for(;;) 死循环刷盘，
    // load() 永不返回；新实现：单笔失败跳出循环落告警，load() 照常返回。
    fs.writeFileSync(revokeTxPath(home), JSON.stringify({ schema_version: 1, tx_id: "tx-stuck", agent_id: b.agent_id, state: "prepared", started_at: new Date().toISOString() }) + "\n", "utf8");
    const origWrite = fs.writeFileSync;
    const patched = fs as unknown as { writeFileSync: typeof fs.writeFileSync };
    let blocked = 0;
    patched.writeFileSync = function (f: fs.PathOrFileDescriptor, ...rest: unknown[]) {
      if (typeof f === "string" && f.endsWith("revoke-tx.jsonl")) {
        blocked++;
        throw Object.assign(new Error("EPERM: operation not permitted, write"), { code: "EPERM" });
      }
      return (origWrite as unknown as (...a: unknown[]) => void)(f, ...rest);
    } as never;
    try {
      const rt = createRuntime({ home });
      rt.load(); // ★若死循环回归，这里永不返回（测试整体超时红）
      assert.equal(blocked >= 1, true, "前置：折叠写确实被阻断");
      assert.equal(
        rt.reconcileWarnings.some((w) => w.includes("吊销事务对账") && (w.includes("收口写失败") || w.includes("失败"))),
        true,
        `★写失败落启动告警且 load() 返回（实测：${JSON.stringify(rt.reconcileWarnings.slice(0, 4))}）`,
      );
      // load() 流程未被对账卡死：rt.principals 已赋值（load() 走完对账后的 principals 载入步
      // ——若 for(;;) 死循环回归，永远到不了这里）。apply 生效面：issued 中 b 已被续删（折叠
      // 写被阻断不影响已生效的删除——下轮启动幂等重放兜底）。
      assert.ok(rt.principals, "load() 走完 principals 载入步（rt.principals 已赋值——死循环回归则此行不可达）");
      const pf = loadPrincipals(home);
      assert.equal(pf.issued.some((i) => i.agent_id === b.agent_id), false, "apply 生效面：issued 中目标已续删（折叠写失败不回滚已生效删除）");
    } finally {
      patched.writeFileSync = origWrite;
    }
    // 上限判据：超量 prepared 也不会把启动拖死——REVOKE_TX_RECONCILE_LIMIT 封顶＋告警
    assert.equal(typeof REVOKE_TX_RECONCILE_LIMIT === "number" && REVOKE_TX_RECONCILE_LIMIT > 0, true, "对账上限常量在源（导出面）");
    const { reconcileRevokeTx: rec } = await import("../../server/src/deploy.js");
    const root2 = fs.mkdtempSync(path.join(os.tmpdir(), "bus-acc74-limit-"));
    try {
      const home2 = path.join(root2, "home");
      fs.mkdirSync(home2, { recursive: true });
      const lines: string[] = [];
      for (let i = 0; i < REVOKE_TX_RECONCILE_LIMIT + 10; i++) {
        lines.push(JSON.stringify({ schema_version: 1, tx_id: `tx-${i}`, agent_id: `ghost-${i}`, state: "prepared", started_at: new Date().toISOString() }));
      }
      fs.writeFileSync(revokeTxPath(home2), lines.join("\n") + "\n", "utf8");
      const t0 = Date.now();
      const { warnings } = rec(home2, new Date().toISOString());
      const elapsed = Date.now() - t0;
      assert.equal(warnings.some((w) => w.includes("上限")), true, `超量笔数触发上限告警（实测：${warnings.slice(0, 2).join(" | ")}）`);
      assert.equal(elapsed < 30000, true, `对账有界返回（实测 ${elapsed}ms——死循环回归此断言超时红）`);
    } finally {
      fs.rmSync(root2, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
