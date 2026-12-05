// install-host-plugin.mjs — DSH/zcode 插件安装向导；默认只规划，--yes 才写入/执行。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { resolveNpmCli } from "./lib/npm-cli.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLUGINS = path.join(ROOT, "plugins");

function parse() {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      host: { type: "string" },
      plugin: { type: "string" },
      profile: { type: "string" },
      workspace: { type: "string" },
      agent: { type: "string" },
      session: { type: "string" },
      "zcode-cli": { type: "string" },
      "dry-run": { type: "boolean" },
      yes: { type: "boolean" },
      json: { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  if (values.help) return { help: true };
  if (!["dsh", "zcode"].includes(values.host)) throw new Error("--host 必须为 dsh 或 zcode");
  if (!["bridge", "panel"].includes(values.plugin)) throw new Error("--plugin 必须为 bridge 或 panel");
  if (values.host === "dsh" && values.plugin === "bridge" && (!values.workspace || !values.agent || !values.session)) {
    throw new Error("DSH bridge 需要 --workspace、--agent、--session");
  }
  return { help: false, ...values };
}

function backup(file) {
  if (!fs.existsSync(file)) return undefined;
  const bak = `${file}.bak-agent-bus-${Date.now()}`;
  fs.copyFileSync(file, bak);
  return bak;
}

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, "utf8");
}

function mergePackage(file, name, value) {
  const doc = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { dependencies: {} };
  doc.dependencies ??= {};
  doc.dependencies[name] = value;
  write(file, JSON.stringify(doc, null, 2) + "\n");
}

function patchBlock(hostPlugin, opts) {
  if (hostPlugin === "panel") {
    return `\n- insert:\n    - id: wenliang9527-agent-bus-panel\n      name: '@wenliang9527/dsh-agent-bus-panel'\n`;
  }
  const busDir = path.join(path.resolve(opts.workspace), ".agent-bus").replaceAll("\\", "/");
  return `\n- insert:\n    - id: wenliang9527-agent-bus-bridge\n      name: '@wenliang9527/dsh-agent-bus-bridge'\n      config:\n        busDirs:\n          - '${busDir}'\n        agentId: '${opts.agent}'\n        sessionId: '${opts.session}'\n        dryRun: true\n`;
}

function planDsh(opts) {
  const profile = path.resolve(opts.profile ?? path.join(os.homedir(), ".dsh", "profiles", "desktop"));
  const name = opts.plugin === "bridge" ? "@wenliang9527/dsh-agent-bus-bridge" : "@wenliang9527/dsh-agent-bus-panel";
  const pluginDir = path.join(PLUGINS, opts.plugin === "bridge" ? "dsh-agent-bus-bridge" : "dsh-agent-bus-panel");
  const pkgFile = path.join(profile, "package.json");
  const patchFile = path.join(profile, "cordis.patch.yml");
  const block = patchBlock(opts.plugin, opts);
  const pm = fs.existsSync(path.join(profile, "pnpm-lock.yaml")) ? "pnpm" : "npm";
  return {
    host: "dsh", plugin: opts.plugin, profile, pluginDir, name, pkgFile, patchFile, block, pm,
    actions: [`merge ${pkgFile}`, `append ${patchFile}`, `${pm} install`],
  };
}

function zcodeCli() {
  const candidates = [
    process.env.ZCODE_CLI,
    process.platform === "win32" ? "<Zcode 安装目录>/resources/glm/zcode.cjs" : undefined,
    "zcode",
  ].filter(Boolean);
  return candidates[0];
}

function planZcode(opts) {
  const cli = opts["zcode-cli"] ?? zcodeCli();
  if (!cli) throw new Error("找不到 zcode CLI；请传 --zcode-cli 或设置 ZCODE_CLI");
  const marketplace = PLUGINS;
  const commands = cli.endsWith(".cjs") || cli.endsWith(".js")
    ? [[process.execPath, cli, "plugins", "marketplace", "add", marketplace], [process.execPath, cli, "plugins", "install", "bus-panel@centralsecretariat-local"]]
    : [[cli, "plugins", "marketplace", "add", marketplace], [cli, "plugins", "install", "bus-panel@centralsecretariat-local"]];
  return { host: "zcode", plugin: "panel", cli, marketplace, commands, actions: commands.map((c) => c.join(" ")) };
}

function run(command, args, cwd) {
  const r = spawnSync(command, args, { stdio: "inherit", shell: false, cwd });
  if (r.status !== 0) throw new Error(`命令失败：${command} ${args.join(" ")}`);
}

function main() {
  const opts = parse();
  if (opts.help) {
    console.log("用法：node tools/install-host-plugin.mjs --host dsh|zcode --plugin bridge|panel [--dry-run] [--yes]");
    console.log("DSH bridge 另需 --workspace <项目根> --agent <agent_id> --session <session_id> [--profile <profile目录>]");
    return;
  }
  const plan = opts.host === "dsh" ? planDsh(opts) : planZcode(opts);
  if (opts["dry-run"]) {
    if (opts.json) console.log(JSON.stringify(plan, null, 2));
    else for (const a of plan.actions) console.log(`[dry-run] ${a}`);
    return;
  }
  if (!opts.yes) throw new Error("未传 --yes；先加 --dry-run 查看计划");

  const backups = [];
  if (plan.host === "dsh") {
    const pkgBackup = backup(plan.pkgFile);
    if (pkgBackup) backups.push(pkgBackup);
    mergePackage(plan.pkgFile, plan.name, `${plan.pm === "pnpm" ? "link" : "file"}:${plan.pluginDir.replaceAll("\\", "/")}`);
    const oldPatch = fs.existsSync(plan.patchFile) ? fs.readFileSync(plan.patchFile, "utf8") : "";
    if (!oldPatch.includes(plan.block.trim())) {
      const patchBackup = backup(plan.patchFile);
      if (patchBackup) backups.push(patchBackup);
      write(plan.patchFile, `${oldPatch}${oldPatch.endsWith("\n") || oldPatch === "" ? "" : "\n"}${plan.block}`);
    }
    if (plan.pm === "npm") run(process.execPath, [resolveNpmCli(), "install"], plan.profile);
    else run(plan.pm, ["install"], plan.profile);
  } else {
    for (const [cmd, ...args] of plan.commands) run(cmd, args);
  }
  console.log(`[install] ✓ ${plan.host}/${plan.plugin}`);
  for (const b of backups) console.log(`  备份：${b}`);
  console.log("下一步：完全退出并重启宿主，然后验证插件自检/面板。");
}

try { main(); }
catch (e) { console.error(`[install] ✗ ${e instanceof Error ? e.message : String(e)}`); process.exit(1); }
