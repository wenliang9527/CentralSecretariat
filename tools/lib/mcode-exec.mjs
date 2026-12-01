// mcode-exec.mjs — mcode 席 exec 路线转正纯函数层（t-0401，全排施工件·御史；零冲突并行——
// 不碰 bus-watch.mjs，接线右相集成）。参照 buildCodexExecCmdline／parseCodexExecOut 同构
// （t-0354 codex exec 备胎先例：参数数组纪律、-o 落盘、wsDir null 兜 REPO、prompt 收尾）。
//
// ★如实声明（勿虚写已验证）：mcode CLI（MiniMax Code）exec **真实参数与终态行形态未实证**——
//   桌面端 11-27「四否一定」判的是桌面形态，不适用 CLI 版；CLI 三平台存在见考据卷
//   docs/宿主唤醒通道Linux-macOS形态考据-20261201.md §一。本层是**候选形态载体**：
//   参数面（exec resume／-s workspace-write／-C／--skip-git-repo-check／--json -o）与终态判定
//   （turn.completed＋thread.started uuid 形态）均按 codex exec 同构暂定，候 Linux 实机探针
//   （help-hash 留痕惯例同 probeCodexExecHelpHash）定谳后再定稿；接线层须以探针结果为准。
// findMcodeCliPosix 仅管 POSIX（Windows 侧 mcode 席走桌面拍窗形态不变）。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".."); // 仓库根（tools/lib/ 上两级）——wsDir null 兜底同 bus-watch REPO 语义

/** 默认 PATH 探针：`which <name>`（POSIX）。返回绝对路径或 null；which 不存在/超时/未命中 → null。 */
function defaultWhichProbe(name, env) {
  try {
    const r = spawnSync("which", [name], { encoding: "utf8", timeout: 10_000, windowsHide: true, ...(env ? { env } : {}) });
    const p = typeof r.stdout === "string" ? r.stdout.trim() : "";
    return r.status === 0 && p !== "" ? p : null;
  } catch {
    return null; // which 不存在（如裸 Windows）→ 探测失败走文件位候选
  }
}

/**
 * ① MiniMax Code CLI 实体探测（POSIX）。候选序＝PATH（which minimax／minimax-code，命中即用）→
 * ~/.minimax-code/bin 常见位 → ~/.local/bin／/usr/local/bin／/usr/bin 兜底（existsSync 实检）。
 * 全空 throw 可读错（调用方显式降级，不静默转桌面形态——桌面与 CLI 形态分家如实）。
 * opts（测试注入口，生产零参直调）：{ env?, homeDir?, probe?, systemBins? }——probe 换 which 探针
 * （测试钉死），homeDir 换家目录（测试隔离），env 透传 spawnSync（PATH 注入用），systemBins 换
 * 系统位候选目录（默认 /usr/local/bin、/usr/bin；测试注临时目录使兜底命中可确定性断言）。
 */
export function findMcodeCliPosix(opts = {}) {
  const home = opts.homeDir ?? os.homedir();
  const env = opts.env
    ? { ...process.env, ...opts.env }
    : undefined;
  const probe = opts.probe ?? defaultWhichProbe;
  const names = ["minimax", "minimax-code"];
  // PATH 探针先（which 命中＝已在 PATH，信其输出不做 existsSync——MSYS 式路径 node fs 解不了，信任 which 语义）
  for (const n of names) {
    const hit = probe(n, env);
    if (typeof hit === "string" && hit !== "") return hit;
  }
  // 文件位候选（existsSync 实检）——systemBins 注入口：系统位默认两处，测试换临时目录
  const systemBins = opts.systemBins ?? ["/usr/local/bin", "/usr/bin"];
  const fsCandidates = [
    path.join(home, ".minimax-code", "bin"),
    path.join(home, ".local", "bin"),
    ...systemBins,
  ];
  for (const dir of fsCandidates) {
    for (const n of names) {
      const p = path.join(dir, n);
      // t-0403 左相 P2 共担吸收：existsSync 对目录返 true——目录命中 spawn 必 EISDIR，补 isFile()
      if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
    }
  }
  throw new Error(
    `未找到 MiniMax Code CLI（minimax／minimax-code）：已探 PATH（which）、~/.minimax-code/bin、~/.local/bin、/usr/local/bin、/usr/bin 全空——请安装 MiniMax Code CLI 或将可执行文件加入 PATH`,
  );
}

/**
 * ② 构造 mcode exec 命令行（参数数组纪律：argv 层无 shell 语义，注入字符只是普通参数）。
 * 两形态同构 codex（t-0354）：
 *   resume 形态（threadId 非空）：exec resume <threadId> ＋公共护栏＋prompt 收尾——无 -s/-C
 *     （codex resume 子命令无此选项的实锚差；mcode CLI 同款候选，探针定谳）；
 *   新会话形态（threadId null）：exec -s workspace-write -C <wsDir> ＋公共护栏＋prompt 收尾——
 *     wsDir null 兜 REPO（t-0354 P1 课：null 进 spawn 被 Windows 转字面量 "null" 必败→重投死循环）。
 * 公共护栏：--skip-git-repo-check --json -o <outFile>（outFile 落盘供回执对账，同 codex -o 惯例；
 * 签名位＝cliCmd, threadId, outFile, wsDir, cue——与 buildCodexExecCmdline 同序）。
 */
export function buildMcodeExecCmdline(cliCmd, threadId, outFile, wsDir, cue) {
  const common = ["--skip-git-repo-check", "--json", "-o", outFile];
  if (threadId) {
    return [cliCmd, "exec", "resume", threadId, ...common, cue];
  }
  return [cliCmd, "exec", "-s", "workspace-write", "-C", wsDir ?? REPO, ...common, cue];
}

/**
 * ③ exec 输出终态判定（turn.completed 同构基础判定，形态候探针定谳）：
 *    ok＝exit 0 且输出含 turn.completed 终态行；threadId＝thread.started 行 uuid 抽取
 *    （codex 同构——mcode 真实 thread id 形态未实证，探针后调整）；detail＝失败时可读片段（头 200 字）。
 */
export function parseMcodeExecOut(code, out) {
  const hasFinish = /"type"\s*:\s*"turn\.completed"/.test(out ?? "");
  const threadM = (out ?? "").match(/"type"\s*:\s*"thread\.started"\s*,\s*"thread_id"\s*:\s*"([0-9a-f-]+)"/);
  if (code !== 0 || !hasFinish) {
    return { ok: false, threadId: threadM?.[1] ?? null, detail: `exit=${code}${hasFinish ? "" : "，无 turn.completed 终态"}：${(out ?? "").slice(0, 200)}` };
  }
  return { ok: true, threadId: threadM?.[1] ?? null, detail: "exit=0 turn.completed" };
}
