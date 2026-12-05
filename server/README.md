# agent-bus

CentralSecretariat 的单机多 IDE／多 Agent 协作总线核心包。提供 MCP Streamable HTTP 服务、stdio shim、CLI、席位／租约／任务台账与诊断能力。

## 安装与上手

```bash
npm install -g @wenliang9527/agent-bus
bus setup --ide cursor --workspace /absolute/project/path --dry-run
bus setup --ide cursor --workspace /absolute/project/path --yes --with-agents
bus quickstart
bus --help --lang en
```

要求 Node ≥22.5；setup 写入前会预检。`npx` 临时缓存路径可能失效，真实写入会被拒绝；长期使用请全局安装。

`bus setup` 写入稳定 launcher（`~/.agent-bus/bin/agent-bus-shim.mjs`）和 runtime 指针。升级或更换 npm prefix 后运行 `bus refresh-runtime`。

## 宿主支持

- JSON 宿主：cursor／kimi／cline／opencode／mcode／trae／zcode。
- Codex：TOML 标记段，自动带 `startup_timeout_sec = 30`。
- Claude Code：调用 `claude mcp add`。
- DSH：自动安装 panel 并追加 cordis patch；bridge 使用插件安装器。
- MiMo：标记段合并 JSONC，保留注释；结构未知时拒绝写入。

## 构建与验证

```bash
npm install
npm run build
node dist/bus.mjs --help
node ../tools/bench-dx.mjs --check
```

发布包默认运行 `dist/`，不携带完整 `src/`，也不运行时依赖 `tsx`／`esbuild`。`npm pack` 会先自动构建；源码入口保留给开发调试。

## 常用命令

```bash
bus up
bus down
bus restart
bus refresh-runtime
bus quickstart
bus doctor --full
bus status --json
bus tasks --json
bus stats --json
bus log --all
bus forget <workspace> --dry-run
```

## 数据与安全

- 全局数据：`~/.agent-bus/`（可用 `AGENT_BUS_HOME` 覆盖）。
- 项目台账：`<workspace>/.agent-bus/`。
- 明文 token 仅在 `tokens.json`（POSIX `0o600`）；不要提交或外发。
- `bus init` 日志默认脱敏；HTTP snippet 保留明文，展示时可用 `--mask-token`。
- 本项目按单机本地信任模型设计，不应暴露到局域网或公网。

完整说明见公开仓库 [README.md](https://github.com/wenliang9527/CentralSecretariat/blob/main/README.md) 与 [SECURITY.md](https://github.com/wenliang9527/CentralSecretariat/blob/main/SECURITY.md)。
