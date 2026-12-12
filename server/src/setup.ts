// setup.ts — bus setup：IDE 配置、可选 AGENTS 投放与隔离验证。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { execFileSync, spawn } from "node:child_process";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { createInterface } from "node:readline/promises";
import { runtimePaths, writeRuntime, stableShimEntry } from "./runtime.js";
import { resolveNpmCli } from "./npm-cli.js";
export { runtimePaths, writeRuntime } from "./runtime.js";

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.resolve(moduleDir, "..");
const require = createRequire(import.meta.url);
const bundled = path.basename(moduleDir) === "dist";
const TSX = bundled ? "" : path.join(path.dirname(require.resolve("tsx/package.json")), "dist", "cli.mjs");
const BUS = bundled ? path.join(SERVER, "dist", "bus.mjs") : path.join(SERVER, "bin", "bus.ts");
const BUS_ARGS = bundled ? [BUS] : [TSX, BUS];
const agentsTemplate = (lang: SetupOptions["lang"]) => path.join(SERVER, "templates", lang === "en" ? "AGENTS-workspace.en.md" : "AGENTS-workspace.md");

export const SUPPORTED_IDES = ["zcode", "dsh", "kimi", "codex", "cline", "opencode", "mcode", "mimo", "trae", "cursor", "claude-code"] as const;
export const UNSUPPORTED_IDES: Record<string, string> = {
  minimax: "配置路径在实录与模板间冲突，首版不猜写",
  step: "首版配置形态未核实",
};

export interface SetupOptions {
  ide: string;
  workspace: string;
  dryRun: boolean;
  yes: boolean;
  withAgents: boolean;
  profile?: string;
  lang?: "zh" | "en";
}
export interface SetupPlan {
  ide: string;
  workspace: string;
  mode: "json" | "toml" | "cli" | "dsh" | "jsonc" | "guided";
  configPath?: string;
  configText?: string;
  command?: string[];
  agentsPath?: string;
  agentsText?: string;
  notes: string[];
}

export function assertSupportedNode(version = process.version): void {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!m) throw new Error(`无法解析 Node 版本：${version}`);
  const major = Number(m[1]);
  const minor = Number(m[2]);
  if (major < 22 || (major === 22 && minor < 5)) {
    throw new Error(`Node >=22.5 required / 要求；current / 当前 ${version}。请升级 Node 后重试 / upgrade Node and retry.`);
  }
}

export function npxCacheWarning(env: NodeJS.ProcessEnv = process.env, entry = process.argv[1]): string | undefined {
  const ua = env.npm_config_user_agent ?? "";
  if (!/\bnpx\b/i.test(ua) && !/[\\/]_npx[\\/]/i.test(entry ?? "")) return undefined;
  return "检测到 npx 临时缓存运行 / npx cache detected：写入的 shim 路径可能随 npm 缓存清理失效。建议先 npm install -g @wenliang9527/agent-bus，再运行 bus setup / install globally before real writes.";
}

/** npx 态真写入 fail-closed（0.1.1 复核批）：dry-run 只给预览＋警告（零副作用，放行）；
 *  `--yes` 真写入则直接拒——npx 缓存路径写进 IDE 配置是「首触最顺、最晚炸」的陷阱
 *  （npm 清缓存/哈希变化后 IDE 报 shim ENOENT，且报错发生在 IDE 里不易归因），
 *  静默警告不够：新人不会读 notes。fail-closed 把陷阱挡在写入之前，出路＝全局安装。
 *  只咬「真写入会落盘的」json/toml/cli 模式；guided 模式不写配置文件，不拦。 */
export function assertNpxRealWriteAllowed(opts: SetupOptions, plan: Pick<SetupPlan, "mode">, env: NodeJS.ProcessEnv = process.env, entry = process.argv[1]): void {
  if (opts.dryRun) return;
  if (plan.mode === "guided") return;
  const npx = npxCacheWarning(env, entry);
  if (npx) {
    throw new Error(
      `拒绝在 npx 临时缓存态写入 IDE 配置 / refusing to write IDE config from npx cache（${plan.mode} 模式会落盘）：${npx}\n` +
      "正路：npm install -g @wenliang9527/agent-bus 后运行 bus setup；预览请加 --dry-run。 / Install globally, or use --dry-run.",
    );
  }
}

function homePath(...parts: string[]): string {
  return path.join(os.homedir(), ...parts);
}
function appDataPath(...parts: string[]): string {
  const base = process.env.APPDATA ?? homePath("AppData", "Roaming");
  return path.join(base, ...parts);
}
function dshProfile(opts: SetupOptions): string {
  return path.resolve(opts.profile ?? path.join(os.homedir(), ".dsh", "profiles", "desktop"));
}
function mimoConfigPath(): string {
  return process.env.MIMOCODE_CONFIG ?? path.join(os.homedir(), ".config", "mimocode", "mimocode.jsonc");
}
function dshPanelPluginDir(): string {
  return bundled
    ? path.join(SERVER, "dist", "plugins", "dsh-agent-bus-panel")
    : path.resolve(SERVER, "..", "plugins", "dsh-agent-bus-panel");
}
function mimoBlock(agent: string): string {
  const launcher = runtimePaths().launcher.replaceAll("\\", "/");
  return [
    "// >>> agent-bus setup >>>",
    '"agent-bus": {',
    '  "type": "stdio",',
    `  "command": ["node", "${launcher}", "--agent", "${agent}"],`,
    '  "environment": {},',
    '  "enabled": true',
    "}",
    "// <<< agent-bus setup <<<",
  ].join("\n");
}
function mergeMimoJsonc(old: string, agent: string): string {
  const block = mimoBlock(agent);
  if (old.includes("// >>> agent-bus setup >>>")) {
    return old.replace(/\/\/ >>> agent-bus setup >>>[\s\S]*?\/\/ <<< agent-bus setup <<<\n?/, `${block}\n`);
  }
  if (old.trim() === "") return `{\n  "mcp": {\n    ${block}\n  }\n}\n`;
  const mcp = /["']?mcp["']?\s*:\s*\{/.exec(old);
  if (mcp) {
    const at = mcp.index + mcp[0].length;
    return `${old.slice(0, at)}\n    ${block},${old.slice(at)}`;
  }
  const close = old.lastIndexOf("}");
  if (close >= 0) return `${old.slice(0, close)},\n  "mcp": {\n    ${block}\n  }\n${old.slice(close)}`;
  throw new Error("MiMo JSONC 结构无法识别；为避免破坏注释，已拒绝写入");
}
function entry(agent: string) {
  return stableShimEntry(agent);
}
function markedToml(agent: string): string {
  const launcher = runtimePaths().launcher.replaceAll("\\", "/");
  return [
    "# >>> agent-bus setup >>>",
    "[mcp_servers.agent-bus]",
    'command = "node"',
    `args = ['${launcher}', '--agent', '${agent}']`,
    "startup_timeout_sec = 30",
    "# <<< agent-bus setup <<<",
    "",
  ].join("\n");
}

export function planSetup(opts: SetupOptions): SetupPlan {
  const workspace = path.resolve(opts.workspace);
  const agent = `bus-${opts.ide}`;
  const notes: string[] = [];
  const npxWarning = npxCacheWarning();
  if (npxWarning) notes.push(npxWarning);
  let mode: SetupPlan["mode"];
  let configPath: string | undefined;
  let configText: string | undefined;
  let command: string[] | undefined;

  switch (opts.ide) {
    case "cursor":
      mode = "json"; configPath = path.join(workspace, ".cursor", "mcp.json"); break;
    case "kimi":
      mode = "json"; configPath = homePath(".kimi-code", "mcp.json"); break;
    case "cline":
      mode = "json"; configPath = homePath(".cline", "data", "settings", "cline_mcp_settings.json"); break;
    case "opencode":
      mode = "json"; configPath = homePath(".opencode", "opencode.json"); break;
    case "mcode": {
      const root = process.env.MCodeRoot;
      if (!root) throw new Error("mcode 需要设置 MCodeRoot 环境变量指向其 dataDir");
      mode = "json"; configPath = path.join(root, "mcp.json"); break;
    }
    case "trae":
      mode = "json"; configPath = appDataPath("Trae CN", "User", "mcp.json"); break;
    case "zcode":
      mode = "json"; configPath = homePath(".zcode", "cli", "config.json"); break;
    case "codex":
      mode = "toml"; configPath = homePath(".codex", "config.toml"); configText = markedToml(agent); break;
    case "claude-code":
      mode = "cli";
      command = ["claude", "mcp", "add", "--scope", "user", "--transport", "stdio", "agent-bus", "--", "node", runtimePaths().launcher, "--agent", agent];
      notes.push("将调用 claude CLI；同名条目可能被覆盖");
      break;
    case "dsh":
      mode = "dsh";
      configPath = path.join(dshProfile(opts), "package.json");
      notes.push(`将在 ${dshProfile(opts)} 安装 DSH panel 并追加 cordis patch（bridge 仍用 tools/install-host-plugin.mjs）`);
      break;
    case "mimo":
      mode = "jsonc";
      configPath = mimoConfigPath();
      configText = mergeMimoJsonc(fs.existsSync(configPath) ? fs.readFileSync(configPath, "utf8") : "", agent);
      notes.push("MiMo 使用 JSONC 标记段合并，保留注释；结构无法识别时拒绝写入");
      break;
    default: {
      const supported = `支持的 IDE：${SUPPORTED_IDES.join("/")}`;
      if (opts.ide === "vscode" || opts.ide === "copilot") {
        throw new Error(
          `VS Code（Copilot）未适配 setup：\n${supported}。\n` +
            "可用通用 stdio 配置（command=node，args=[<launcher>,--agent,bus-vscode]）或 HTTP 直连，见 docs/IDE接入指南 §5。",
        );
      }
      throw new Error(`${UNSUPPORTED_IDES[opts.ide] ?? `不支持的 IDE：${opts.ide}`}\n${supported}`);
    }
  }

  if (mode === "json" && configPath) {
    const existing = fs.existsSync(configPath) ? fs.readFileSync(configPath, "utf8") : "";
    const doc = existing.trim() === "" ? {} : JSON.parse(existing);
    if (opts.ide === "zcode") {
      doc.mcp ??= {};
      doc.mcp.servers ??= {};
      doc.mcp.servers["agent-bus"] = entry(agent);
    } else {
      doc.mcpServers ??= {};
      doc.mcpServers["agent-bus"] = entry(agent);
    }
    configText = JSON.stringify(doc, null, 2) + "\n";
  }

  if (configPath) notes.push(fs.existsSync(configPath) ? "配置文件已存在，将备份后合并" : "将新建配置文件");
  notes.push("首次观测会在项目根创建 .agent-bus/ 台账目录（建议加入项目 .gitignore，勿提交）");
  notes.push("将刷新稳定 shim launcher 与 runtime 指针");
  const agentsPath = path.join(workspace, "AGENTS.md");
  const agentsText = opts.withAgents ? fs.readFileSync(agentsTemplate(opts.lang), "utf8") : undefined;
  if (opts.withAgents) {
    const old = fs.existsSync(agentsPath) ? fs.readFileSync(agentsPath, "utf8") : "";
    if (old.includes("# --- agent-bus begin ---")) notes.push("AGENTS.md 已含 agent-bus 标记段，将跳过");
    else if (old !== "") notes.push("AGENTS.md 已存在，将备份并追加 agent-bus 标记段");
    else notes.push("将新建 AGENTS.md 并写入 agent-bus 标记段");
  }
  return { ide: opts.ide, workspace, mode, configPath, configText, command, agentsPath, agentsText, notes };
}

function writeWithBackup(file: string, text: string): string | undefined {
  const backup = fs.existsSync(file) ? `${file}.bak-agent-bus-${Date.now()}` : undefined;
  if (backup) fs.copyFileSync(file, backup);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, "utf8");
  return backup;
}

function installDshPanel(opts: SetupOptions): { written: string[]; backups: string[] } {
  const profile = dshProfile(opts);
  const pluginDir = dshPanelPluginDir();
  if (!fs.existsSync(pluginDir)) throw new Error(`DSH panel 插件目录不存在：${pluginDir}`);
  const pkgFile = path.join(profile, "package.json");
  const patchFile = path.join(profile, "cordis.patch.yml");
  const pkg = fs.existsSync(pkgFile) ? JSON.parse(fs.readFileSync(pkgFile, "utf8")) : { dependencies: {} };
  pkg.dependencies ??= {};
  const pm = fs.existsSync(path.join(profile, "pnpm-lock.yaml")) ? "pnpm" : "npm";
  pkg.dependencies["@wenliang9527/dsh-agent-bus-panel"] = `${pm === "pnpm" ? "link" : "file"}:${pluginDir.replaceAll("\\", "/")}`;
  const backups: string[] = [];
  const pkgBackup = writeWithBackup(pkgFile, JSON.stringify(pkg, null, 2) + "\n");
  if (pkgBackup) backups.push(pkgBackup);
  const block = `\n- insert:\n    - id: wenliang9527-agent-bus-panel\n      name: '@wenliang9527/dsh-agent-bus-panel'\n`;
  const oldPatch = fs.existsSync(patchFile) ? fs.readFileSync(patchFile, "utf8") : "";
  if (!oldPatch.includes(block.trim())) {
    const patchBackup = writeWithBackup(patchFile, `${oldPatch}${oldPatch.endsWith("\n") || oldPatch === "" ? "" : "\n"}${block}`);
    if (patchBackup) backups.push(patchBackup);
  }
  if (pm === "npm") execFileSync(process.execPath, [resolveNpmCli(), "install"], { cwd: profile, stdio: "ignore" });
  else execFileSync(pm, ["install"], { cwd: profile, stdio: "ignore" });
  return { written: [pkgFile, patchFile], backups };
}

async function promptLine(question: string): Promise<string> {
  if (!process.stdin.isTTY) return "";
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return (await rl.question(question)).trim(); }
  finally { rl.close(); }
}

async function confirm(question: string, yes: boolean): Promise<boolean> {
  if (yes) return true;
  if (!process.stdin.isTTY) return false;
  return (await promptLine(`${question} [y/N] `)).toLowerCase() === "y";
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      if (addr === null || typeof addr === "string") { reject(new Error("无法获取空闲端口")); return; }
      s.close((e) => e ? reject(e) : resolve(addr.port));
    });
  });
}

async function verifyIsolated(ide: string, workspace: string): Promise<void> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "bus-setup-verify-"));
  const port = await freePort();
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ port }));
  const env = { ...process.env, AGENT_BUS_HOME: home };
  const run = (args: string[]) => execFileSync(process.execPath, [...BUS_ARGS, ...args], { env, stdio: "ignore" });
  let child: ReturnType<typeof spawn> | undefined;
  try {
    run(["init", "--ide", ide, "--name", `bus-${ide}`]);
    child = spawn(process.execPath, [...BUS_ARGS, "up"], { env, stdio: "ignore", windowsHide: true });
    let ready = false;
    for (let i = 0; i < 120; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(200) });
        const j = await r.json() as { status?: string };
        if (j.status === "ready") { ready = true; break; }
      } catch {}
      await new Promise((r) => setTimeout(r, 50));
    }
    if (!ready) throw new Error("隔离总线启动超时");
    const tokens = JSON.parse(fs.readFileSync(path.join(home, "tokens.json"), "utf8")).tokens as Record<string, { token: string }>;
    const token = Object.values(tokens)[0]!.token;
    const { Client, StreamableHTTPClientTransport } = await import("@modelcontextprotocol/client");
    const client = new Client({ name: "bus-setup-verify", version: "0.1.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }));
    const res = await client.callTool({ name: "bus_status", arguments: { workspace_root: workspace } });
    await client.close();
    if (res.isError) throw new Error("隔离 bus_status 验证失败");
  } finally {
    try { run(["down"]); } catch {}
    child?.kill();
    fs.rmSync(home, { recursive: true, force: true });
  }
}

export async function applySetup(opts: SetupOptions): Promise<{ plan: SetupPlan; written: string[]; backups: string[]; verified: boolean }> {
  assertSupportedNode();
  const plan = planSetup(opts);
  const written: string[] = [];
  const backups: string[] = [];
  if (opts.dryRun) return { plan, written, backups, verified: false };
  assertNpxRealWriteAllowed(opts, plan);
  if (!(await confirm(`将按 ${plan.mode} 模式配置 ${plan.ide}，继续？`, opts.yes))) {
    throw new Error("已取消");
  }

  const runtime = writeRuntime();
  written.push(runtime.launcher, runtime.runtime);
  if (plan.mode === "json" && plan.configPath && plan.configText !== undefined) {
    const backup = writeWithBackup(plan.configPath, plan.configText);
    if (backup) backups.push(backup);
    written.push(plan.configPath);
  } else if (plan.mode === "toml" && plan.configPath && plan.configText !== undefined) {
    const old = fs.existsSync(plan.configPath) ? fs.readFileSync(plan.configPath, "utf8") : "";
    const next = /# >>> agent-bus setup >>>[\s\S]*?# <<< agent-bus setup <<<\n?/.test(old)
      ? old.replace(/# >>> agent-bus setup >>>[\s\S]*?# <<< agent-bus setup <<<\n?/, plan.configText)
      : `${old}${old.endsWith("\n") || old === "" ? "" : "\n"}${plan.configText}`;
    const backup = writeWithBackup(plan.configPath, next);
    if (backup) backups.push(backup);
    written.push(plan.configPath);
  } else if (plan.mode === "jsonc" && plan.configPath && plan.configText !== undefined) {
    const backup = writeWithBackup(plan.configPath, plan.configText);
    if (backup) backups.push(backup);
    written.push(plan.configPath);
  } else if (plan.mode === "dsh") {
    const installed = installDshPanel(opts);
    written.push(...installed.written);
    backups.push(...installed.backups);
  } else if (plan.mode === "cli" && plan.command) {
    execFileSync(plan.command[0]!, plan.command.slice(1), { stdio: "inherit" });
    written.push("claude mcp CLI");
  } else if (plan.mode === "guided") {
    for (const note of plan.notes) console.log(`[setup] ${note}`);
  }

  if (plan.agentsText && plan.agentsPath) {
    const old = fs.existsSync(plan.agentsPath) ? fs.readFileSync(plan.agentsPath, "utf8") : "";
    if (!old.includes("# --- agent-bus begin ---")) {
      const section = /# --- agent-bus begin ---[\s\S]*?# --- agent-bus end ---/.exec(plan.agentsText)?.[0] ?? plan.agentsText;
      const next = old === "" ? plan.agentsText : `${old}${old.endsWith("\n") ? "\n" : "\n\n"}${section}\n`;
      const backup = writeWithBackup(plan.agentsPath, next);
      if (backup) backups.push(backup);
      written.push(plan.agentsPath);
    }
  }

  await verifyIsolated(plan.ide, plan.workspace);
  return { plan, written, backups, verified: true };
}

export async function runSetup(argv: string[]): Promise<void> {
  const lang: "zh" | "en" = argv.includes("--lang=en") || (argv.includes("--lang") && argv[argv.indexOf("--lang") + 1] === "en") ? "en" : "zh";
  if (argv.includes("--help")) {
    if (lang === "en") {
      console.log("Usage: bus setup [--ide <ide>] [--workspace <absolute-path>] [--dry-run] [--yes] [--with-agents] [--lang en|zh]");
      console.log(`Supported IDEs: ${SUPPORTED_IDES.join("/")}; minimax/step are not supported yet.`);
      console.log("Workspace defaults to the current directory. In an interactive terminal, omitting --ide opens a supported-IDE prompt.");
      console.log("Requires Node >=22.5. npx cache runs only allow --dry-run; install globally before writing real configuration.");
    } else {
      console.log("用法：bus setup [--ide <ide>] [--workspace <绝对路径>] [--dry-run] [--yes] [--with-agents] [--lang en|zh]");
      console.log(`支持的 IDE：${SUPPORTED_IDES.join("/")}；minimax/step 暂不支持（理由见 docs/已知限制）。`);
      console.log("省略 --workspace 时默认当前目录；省略 --ide 时在交互终端中列出支持名单。");
      console.log("要求：Node >=22.5；npx 缓存态只许 --dry-run 预览，真写入请先 npm install -g @wenliang9527/agent-bus。");
    }
    return;
  }
  const { values } = parseArgs({
    args: argv,
    options: {
      ide: { type: "string" },
      workspace: { type: "string" },
      "dry-run": { type: "boolean" },
      yes: { type: "boolean" },
      "with-agents": { type: "boolean" },
      profile: { type: "string" },
      lang: { type: "string" },
    },
  });
  const normalizeIde = (raw: string): string => {
    // 大小写与常见别名归一（12-12 P2）：`--ide Cursor`/`claude` 不该判「不支持」。
    const lower = raw.trim().toLowerCase();
    const ALIASES: Record<string, string> = {
      claude: "claude-code",
      "claude code": "claude-code",
      claude_code: "claude-code",
      "kimi-code": "kimi",
      "opencode-desktop": "opencode",
    };
    return ALIASES[lower] ?? lower;
  };
  let ide = values.ide !== undefined ? normalizeIde(values.ide) : undefined;
  let workspace = values.workspace;
  if (!ide) {
    if (!process.stdin.isTTY) throw new Error(lang === "en" ? `--ide is required in a non-interactive terminal. Supported: ${SUPPORTED_IDES.join("/")}` : `--ide 必填（非交互终端）。支持：${SUPPORTED_IDES.join("/")}`);
    ide = await promptLine(lang === "en" ? `IDE [${SUPPORTED_IDES.join("/")}]: ` : `IDE [${SUPPORTED_IDES.join("/")}]: `);
    if (!ide) throw new Error(lang === "en" ? "No IDE selected" : "未选择 IDE");
    ide = normalizeIde(ide);
  }
  if (!workspace) {
    const cwd = process.cwd();
    workspace = process.stdin.isTTY ? (await promptLine(`工作区 [${cwd}]: `) || cwd) : cwd;
  }
  const result = await applySetup({
    ide,
    workspace: path.resolve(workspace),
    dryRun: Boolean(values["dry-run"]),
    yes: Boolean(values.yes),
    withAgents: Boolean(values["with-agents"]),
    profile: values.profile,
    lang,
  });
  if (values["dry-run"]) {
    console.log(JSON.stringify(result.plan, null, 2));
    return;
  }
  for (const note of result.plan.notes) console.log(`[setup] ${note}`);
  if (lang === "en") {
    console.log(`[setup] ✓ ${result.plan.ide} configured; ${result.written.length} item(s) written; isolated verification ${result.verified ? "passed" : "skipped"}`);
    for (const b of result.backups) console.log(`  backup: ${b}`);
    console.log("Next: open a new IDE session and say \"check in\".");
  } else {
    console.log(`[setup] ✓ ${result.plan.ide} 接入完成；写入 ${result.written.length} 项，隔离验证 ${result.verified ? "通过" : "未运行"}`);
    for (const f of result.written) console.log(`  - ${f}`);
    for (const b of result.backups) console.log(`  备份：${b}`);
    console.log("下一步：新开会话说「点卯」。");
  }
}
