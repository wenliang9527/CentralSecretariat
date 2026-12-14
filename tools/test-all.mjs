// test-all.mjs — 一键测试矩阵（#2）
//
// 顺序跑全部 30 套件矩阵，汇总退出码。用法：node tools/test-all.mjs [--profile full|quick] [--skip-sentinel] [--fail-fast] [--platform all|windows|linux|darwin]
// --profile quick 固定四件：typecheck／facade／doc-anchors／smoke --skip-install；不替代全矩阵。
// 默认 Windows 跑全套，Linux/macOS 跑各自 POSIX 安全子集；显式 --platform all 可强制全套。
// --platform linux/darwin 只替换 server 套件；套件注册表仍是同一份，CI 不手抄清单。
// 退出码：任一套件非 0 即非 0（首败即停可用 --fail-fast）。
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveNpmCli } from "./lib/npm-cli.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const npmCli = resolveNpmCli();
const failFast = process.argv.includes("--fail-fast");
const skipSentinel = process.argv.includes("--skip-sentinel");
const platformIdx = process.argv.indexOf("--platform");
const platform = platformIdx >= 0 ? process.argv[platformIdx + 1] : process.platform === "win32" ? "windows" : process.platform === "darwin" ? "darwin" : "linux";
if (!["all", "windows", "linux", "darwin"].includes(platform)) {
  console.error(`未知 --platform：${platform ?? "（缺值）"}（all|windows|linux|darwin）`);
  process.exit(2);
}
const profileIdx = process.argv.indexOf("--profile");
const profile = profileIdx >= 0 ? process.argv[profileIdx + 1] : "full";
if (!["full", "quick"].includes(profile)) {
  console.error(`未知 --profile：${profile ?? "（缺值）"}（full|quick）`);
  process.exit(2);
}
const relatedIdx = process.argv.indexOf("--related");
const relatedPath = relatedIdx >= 0 ? process.argv[relatedIdx + 1] : undefined;
if (relatedIdx >= 0 && !relatedPath) {
  console.error("--related 需要路径；未配置显式映射时不自动扩面");
  process.exit(2);
}

const SUITES = [
  { name: "typecheck（TypeScript 类型门）", cwd: "server", cmd: "npm", args: ["run", "typecheck"] },
  { name: "server（总线核心＋验收测试）", cwd: "server", cmd: "npm", args: ["test"], posixArgs: ["run", "test:posix"] },
  { name: "wake-core（唤醒单核）", cwd: "packages/wake-core", cmd: "npm", args: ["test"] },
  { name: "dsh-agent-bus-bridge（DSH 桥）", cwd: "plugins/dsh-agent-bus-bridge", cmd: "npm", args: ["test"] },
  { name: "dsh-agent-bus-panel（DSH 面板）", cwd: "plugins/dsh-agent-bus-panel", cmd: "npm", args: ["test"] },
  { name: "zcode-bus-panel（zcode 面板）", cwd: "plugins/zcode-bus-panel", cmd: "node", args: ["--test", "test/bundle-fresh.test.mjs", "test/bus-panel.test.mjs"] },
  // 唤醒链金丝雀**自测**入矩阵（2026-11-23 外审 ②B）：金丝雀报绿时没人会怀疑它，
  // 一个恒绿的看门狗比没有看门狗更坏——故必须把它自己的负例夹具也纳入红灯面。
  // 注意入矩阵的是 test-canary-wake.mjs（隔离夹具、确定性强），**不是** canary-wake.mjs
  // 本体：后者 audit 模式读真 home，属现场值守工具（node tools/canary-wake.mjs 独跑），
  // 放进矩阵会让 CI/他机因「本机没装面板」随机变红——两件事，别混。
  { name: "canary-wake（唤醒链金丝雀自测）", cwd: ".", cmd: "node", args: ["--test", "tools/test-canary-wake.mjs"] },
  // mimo exec 纯函数回归入矩阵（t-0341 左相 P2-1：bus-watch 零测试覆盖收口——抽 buildMimoExecCmdline/
  // parseMimoExecOut 纯函数，咬住 P1-1 注入面治本锚与终态判定；不起真 CLI）。
  { name: "mimo-exec（MiMo exec 回落纯函数）", cwd: ".", cmd: "node", args: ["--test", "tools/test-mimo-exec.mjs"] },
  // judgeSeat 清口回归入矩阵（2026-11-28 t-0344 滞后重复注入治理）：值守判读唯一真相源此前零测试
  // 覆盖（t-0340 P2-1 结构性缺口同族）——claimed 清口（新）＋终态/水位/首装三口回归＋反向防误扩锚。
  { name: "wake-judge（值守判读清口回归）", cwd: ".", cmd: "node", args: ["--test", "tools/test-wake-core-judge.mjs"] },
  // codex exec 备胎纯函数回归入矩阵（t-0354，常政 11-29 御裁「2 准实施」）：buildCodexExecCmdline 两形态
  // （resume 无 -s/-C 实锚差／新会话 -s workspace-write 收紧）＋parseCodexExecOut 终态判定＋触发判据结构性
  // 锚＋禁集防回归——先例 test-mimo-exec extract 法，源码单真源。
  { name: "codex-exec（codex exec 备胎纯函数）", cwd: ".", cmd: "node", args: ["--test", "tools/test-codex-exec.mjs"] },
  // 乙'消费证据探针纯函数（IDE 关闭检测批 2026-12-03 御批「批准」，左相 t-0421 他案三）：判失能
  // 不判关窗——队列积压＋行龄判据；含 deliverCodex 集成点结构锚（拆钩即红）。
  { name: "consume-evidence（乙'消费证据纯函数）", cwd: ".", cmd: "node", args: ["--test", "tools/test-consume-evidence.mjs"] },
  // mimo/mcode POSIX 形态层（2026-12-01 全排 t-0400/t-0401 施工件，t-0403 P2-1 挂行）：CLI 探测与
  // exec 命令行纯函数面（目录陷阱锚含——t-0403 共担吸收）。
  { name: "mimo-posix（mimo 席 POSIX 形态层）", cwd: ".", cmd: "node", args: ["--test", "tools/test-mimo-posix.mjs"] },
  { name: "mcode-exec（mcode exec 转正纯函数）", cwd: ".", cmd: "node", args: ["--test", "tools/test-mcode-exec.mjs"] },
  // 导入面冒烟（t-0403 左相 P1 根治）：bus-watch 真 import 不炸＋import 守卫在位——「矩阵全绿但
  // OSS 导出树残件」盲区的看守（OSS 树内同样可跑）。
  { name: "import-graph（bus-watch 导入面冒烟）", cwd: ".", cmd: "node", args: ["--test", "tools/test-import-graph.mjs"] },
  // watch-seats（值守圈席位清单加载器，t-0364 外置主体戊案）：安全向三条款（坏清单保留现役）＋ide 白名单
  // ＋双判据 ws 过滤（归一在函数内）＋席位集 diff——先例 test-mimo-exec 纯函数面。
  { name: "watch-seats（值守席位清单）", cwd: ".", cmd: "node", args: ["--test", "tools/test-watch-seats.mjs"] },
  // 桥近窗投递查重（t-0365 双通道白醒轻量缓解，常政裁 2026-11-30）：kimi 出口投递前只读查 bridge.log
  // 尾窗同任务号——桥已投即本轮暂避（游标不动，窗过期自动补投，闸只延迟不吞单）。结构锚钉挂闸顺序
  // （必须在 writeCursor 之前，否则 seq 推进＝吞单）。
  { name: "bridge-dedup（桥近窗查重）", cwd: ".", cmd: "node", args: ["--test", "tools/test-bridge-dedup.mjs"] },
  // sidecar 探针纯函数回归（2026-11-29 左相 t-0351 P2-4：「工具测不到自己」第二例收口——探针 78 行
  // 零覆盖，仿 test-mimo-exec extract 法抽纯函数＋源码面结构性锚三件）。
  { name: "mcode-probe（sidecar 探针回归）", cwd: ".", cmd: "node", args: ["--test", "tools/test-probe-mcode-sidecar.mjs"] },
  // 量尺 [J] 三缺陷回归（批 2b，左相 t-0355）：拟案 §3.3 缺陷①②③在现役 [J] 里相互遮蔽——
  // ②把催办行整条丢弃，③轮不到触发（真账唯一两条 nudge 行恰先被②跳过），只看真账数字无法判断
  // 修没修对。故用隔离夹具逐条钉住，并加合体用例（真值 3 一次对齐）。
  { name: "ledger-stats（量尺 [J] 唤醒账回归）", cwd: ".", cmd: "node", args: ["--test", "tools/test-ledger-stats.mjs"] },
  // 判分器自测（C-1 排批件，t-0368 御批 2026-11-30）：E1 四算子（eval-text judge）＋E2 judge
  // （＋checkArgs.toPeer）＋crossCheck 事件流对账——固定答卷夹具零 token，不起真模型。
  // 含 EV-09 教训自洽锚：旧卷（尝试 claim 被拒）在新判据下依然红＋首秀卷绿＋现役 spec 漂移哨
  // ——评测最危险的状态是恒绿（左相 lessons），判分器自身判定正确从此有看守。
  { name: "eval-judge（判分器自测·E1＋E2 算子）", cwd: ".", cmd: "node", args: ["--test", "tools/test-eval-judge.mjs"] },
  // 池席发现与名册的 ws 判据回归（t-0363，左相 2026-11-30）：两处都是**潜伏缺陷**——
  // 现网同 agent 只在一个 ws 有池 occupancy（KEYuser 池已清空），bug 不显形；须隔离夹具造出
  // 「同 agent 两 ws 都有池条目」才咬得住。含结构锚防「复刻与真源码漂移」。
  { name: "pool-ws-scope（池席 ws 判据回归）", cwd: ".", cmd: "node", args: ["--test", "tools/test-pool-ws-scope.mjs"] },
  // docs 卫生套件（外审二轮 D 件·t-0184）：--quiet 供矩阵（只留汇总行）；exit 非零＝有死链。
  // 注意：本套件红＝docs 引用面真死链，与代码测试红性质不同——见红先辨套件类型再报。
  { name: "docs-deadlinks（docs 死链扫描）", cwd: ".", cmd: "node", args: ["tools/scan-deadlinks.mjs", "--quiet"] },
  // 条文在场锚（2026-12-02 拆分纪律 v1.12 堂议落地件）：章程＋SKILL 双载体的「收单先估」条文
  // 在场——文档纪律的变异面看守（「改章程没同步 SKILL」同型坑），两载体都随 OSS 导出，快照树可跑。
  { name: "doc-anchors（章程/SKILL 条文在场锚）", cwd: ".", cmd: "node", args: ["--test", "tools/test-doc-anchors.mjs"] },
  // 变异锚健康看守（2026-12-03 左相 t-0423 P1-3 的门面收口）：11-28 拆 verdict/chain 时 16 发
  // 锚未随迁、MISS 静默 6 天（mut-*.mjs 有判据但不在矩阵且需 worktree＝从所有自动门掉出）——
  // 本行管「锚还在不在」（秒级复算 from×file 命中），真跑证红绿仍属 mut-*.mjs（worktree 手工批）。
  { name: "mutation-anchors（变异锚健康看守）", cwd: ".", cmd: "node", args: ["--test", "tools/test-mutation-anchors.mjs"] },
  // 门面数字一致性锚（外审判读 P0 制度化，2026-12-04 常政准）：engines／SUITES 行数／验收矩阵
  // 卷数·最大卷号全部从单真源派生，断言 README/CONTRIBUTING/头注门面同串——「改码不扫同串＝
  // 半改」的制度化看守（README 计数半改/五套件/Node≥20/冒烟 13-13 五连犯后立此锚）。
  // 纯文件读零依赖，跨平台安全（CI 双 job 行）。
  { name: "facade-consistency（门面数字一致性锚）", cwd: ".", cmd: "node", args: ["--test", "tools/test-facade-consistency.mjs"] },
  { name: "release-candidate（发布候选 SBOM／校验和）", cwd: ".", cmd: "node", args: ["--test", "tools/test-release-candidate.mjs"] },
  { name: "release-workflow（发布 workflow 静态锚）", cwd: ".", cmd: "node", args: ["--test", "tools/test-release-workflow.mjs"] },
  // lint 面锚（2026-12-13 资深视角体检 P1：插件约 1.2 万行 .js 此前不在任何静态检查面）：静态层钉
  // 「每个插件 .js 都在 lint 面内且恰好落一个运行环境块」；实跑层用 ESLint Node API 对探针真跑
  // （未定义变量按环境报 error）——根依赖未装时实跑层跳过，CI 的 lint job 另跑本件补上这一层。
  { name: "lint-face（插件 .js 静态检查面锚）", cwd: ".", cmd: "node", args: ["--test", "tools/test-lint-face.mjs"] },
  // TX-01A 故障注入回归（Phase 3 线 A①，方案卷 §六·TX-01A 原文验收门）：Phase 1 那六次审查期
  // 临时复现脚本在审查结束后就没了——脚本不进矩阵，下一个人改回旧写法时没有任何东西会红。本行把
  // 六 P1 场景（HX-01/02/03/04/06＋RLY-03）＋SX-03×HX-01 联合锚固化成正式门，独立成卷可单跑：
  //   cd server && node node_modules/tsx/dist/cli.mjs --test ../tests/injection/tx-01a.fault-injection.test.ts
  // 失败用例自带「最小复现命令」提示（--test-name-pattern）。⚠ HX-04 崩点三现挂 todo（施工期实测
  // 揪出 HX-04 未闭合该窗，已作 P1 上报）——todo 计 pass 但汇总里可见，修好后摘掉 todo 即转真绿。
  { name: "tx-01a（故障注入回归·六 P1 场景）", cwd: "server", cmd: "node", args: ["node_modules/tsx/dist/cli.mjs", "--test", "../tests/injection/tx-01a.fault-injection.test.ts"] },
  // base.ts 原语微测（QX-02 覆盖率提额附带件 t-0480）：叶模块纯函数直测 15 例，同时注册
  // test-coverage.mjs COVERAGE_SUITES 首位（c8 per-file 数字是 THRESHOLDS 提额的实证面）。
  //   cd server && node node_modules/tsx/dist/cli.mjs --test tests/unit/base-primitives.test.ts
  { name: "base-primitives（store/base.ts 原语微测）", cwd: "server", cmd: "node", args: ["node_modules/tsx/dist/cli.mjs", "--test", "tests/unit/base-primitives.test.ts"] },
  // sensitive-gate 微测（coverage 门回血件：funcs/branches 短板面——首期档 65/70 原已破无人发现，
  // coverage job 不在批验收面的流程缺口如实留痕）。
  { name: "sensitive-gate（敏感门判定语义微测）", cwd: "server", cmd: "node", args: ["node_modules/tsx/dist/cli.mjs", "--test", "tests/unit/sensitive-gate.test.ts"] },
];

const quickSuite = (prefix) => SUITES.find((s) => s.name.startsWith(prefix));
const QUICK_SUITES = [
  quickSuite("typecheck"),
  quickSuite("facade-consistency"),
  quickSuite("doc-anchors"),
  { name: "smoke（全新机冒烟 --skip-install）", cwd: ".", cmd: "node", args: ["tools/smoke-fresh-install.mjs", "--skip-install"] },
].filter(Boolean);
const selectedSuites = profile === "quick" ? QUICK_SUITES : SUITES;

let failed = 0;
const rows = [];

// 败套件取证（外审 P2，2026-12-04 常政准）：spawnSync+inherit 旧态下套件输出实时滚过，
// 汇总只剩一个布尔（387/388 只见 acc-11③ 红、不见断言内容）——改 spawn 捕获＋逐块转发
// （实时可见性保持），失败套件的输出尾窗随汇总重印。
const TAIL_CAP_LINES = 400;
const TAIL_CAP_BYTES = 2 * 1024 * 1024;
function runSuite(s) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const useNpm = s.cmd === "npm";
    const args = (platform === "linux" || platform === "darwin") && s.posixArgs ? s.posixArgs : s.args;
    const child = spawn(useNpm ? process.execPath : s.cmd, useNpm ? [npmCli, ...args] : args, {
      cwd: path.join(ROOT, s.cwd),
      shell: false,
    });
    let chunks = [];
    let lines = 0;
    let tailBytes = 0;
    const feed = (chunk) => {
      process.stdout.write(chunk);
      chunks.push(chunk);
      tailBytes += chunk.length;
      lines += chunk.toString().split("\n").length - 1;
      // 尾窗双闸：行数（常规滚动）＋字节（无换行病态流——检单 t-0446 P2-3：连续无换行
      // 输出按行计恒 0，单行闸永不淘汰，2MiB 探针全量滞留＝内存无界）
      while ((lines > TAIL_CAP_LINES || tailBytes > TAIL_CAP_BYTES) && chunks.length > 1) {
        const oldest = chunks.shift();
        lines -= oldest.toString().split("\n").length - 1;
        tailBytes -= oldest.length;
      }
    };
    child.stdout.on("data", feed);
    child.stderr.on("data", feed);
    child.on("error", (e) => {
      process.stdout.write(`[test-all] spawn 失败：${e.message}\n`);
      resolve({ code: -1, secs: "0.0", tail: `spawn 失败：${e.message}` });
    });
    child.on("close", (code) => {
      resolve({ code: code ?? -1, secs: ((Date.now() - t0) / 1000).toFixed(1), tail: chunks.join("") });
    });
  });
}

function runSentinel() {
  if (skipSentinel) return true;
  const sent = spawnSync("node", [path.join(ROOT, "tools", "test-orphan-sentinel.mjs"), "--quiet"], { cwd: ROOT, stdio: "inherit" });
  if (sent.status === 0) return true;
  console.error(`✘ [哨兵] 185xx 段孤儿清障失败，中止矩阵（防连坐）`);
  return false;
}

console.log(`[test-all] profile=${profile}${relatedPath ? ` related=${relatedPath}（无显式映射，不自动扩面）` : ""}`);
if (!runSentinel()) process.exit(1);
for (const s of selectedSuites) {
  // t-0145 P2-3：core 快照只含 server/wake-core（无 plugins/）——目录不存在标 skip 可见
  // 而非 ✘（读者首跑不再 4 红误判坏仓）。与 wake-core 守门④ 条件 skip 同款姿势。
  if (!fs.existsSync(path.join(ROOT, s.cwd))) {
    rows.push({ name: s.name, code: "skip", secs: "-" });
    console.log(`\n◌ SKIP ${s.name}（目录不存在——core 快照不含宿主插件，属预期）`);
    continue;
  }
  console.log(`\n▶ ${s.name}`);
  const r = await runSuite(s);
  rows.push({ name: s.name, code: r.code, secs: r.secs });
  // server 套件会起 185xx 隔离总线；其余套件不启动总线，矩阵入口清一次即可。
  if ((s.cwd === "server" || s.name.startsWith("smoke")) && !runSentinel()) process.exit(1);
  if (r.code !== 0) {
    failed++;
    const tailLines = r.tail.split("\n");
    console.log(`\n----- ✘ 败套件输出尾窗（${s.name}，末 ${Math.min(tailLines.length, 80)} 行）-----`);
    console.log(tailLines.slice(-80).join("\n"));
    if (failFast) break;
  }
}

console.log("\n===== 测试矩阵汇总 =====");
for (const r of rows) {
  if (r.code === "skip") { console.log(`◌ ${r.name}（skip：目录不存在）`); continue; }
  console.log(`${r.code === 0 ? "✓" : "✘"} ${r.name}（${r.secs}s${r.code === 0 ? "" : `，exit ${r.code}`}）`);
}
process.exit(failed > 0 ? 1 : 0);
