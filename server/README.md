# agent-bus

CentralSecretariat 的单机多 IDE／多 Agent 协作总线核心包。提供 MCP Streamable HTTP 服务、stdio shim、CLI、席位/租约/任务台账与诊断能力。

## 安装

```bash
npm install -g @wenliang9527/agent-bus
bus --help
npx @wenliang9527/agent-bus setup --ide cursor --workspace <项目根绝对路径> --dry-run
```

要求 Node ≥22.5；setup 写入前会预检。`npx` 缓存路径可能随清理失效，长期使用建议全局安装。

源码开发路径：

```bash
npm install
node bin/bus.mjs --help
```

源码包保留 `private:true` 防日常误发布；正式发布由受控 workflow 对候选 tarball 执行。

## 构建与验证

```bash
npm run build
node dist/bus.mjs --help
node ../tools/bench-dx.mjs --check
```

`npm pack` 会先自动构建；安装包默认运行 `dist/bus.mjs`，源码入口仍保留供开发调试。

## 推荐接入

```bash
node bin/bus.mjs setup --ide cursor --workspace <项目根绝对路径> --dry-run
node bin/bus.mjs setup --ide cursor --workspace <项目根绝对路径> --yes --with-agents
```

1. setup 写入 stdio shim 配置，并可投放项目根 `AGENTS.md`。
2. 新开会话调用 `bus_status`，显式传 `workspace_root`。
3. 说“点卯”完成席位报到。

stdio shim 首次调用会自动拉起总线并自铸身份，无需预先 `bus init` 或 `bus up`。仅 HTTP 直连需要先运行：

```bash
node bin/bus.mjs init --ide cursor --name bus-cursor
node bin/bus.mjs up
node bin/bus.mjs doctor --check
```

## 常用命令

```bash
node bin/bus.mjs up
node bin/bus.mjs down
node bin/bus.mjs restart
node bin/bus.mjs doctor --full
node bin/bus.mjs log --all
node bin/bus.mjs forget <workspace> --dry-run
```

## 数据与安全

- 全局数据：`~/.agent-bus/`（可用 `AGENT_BUS_HOME` 覆盖）。
- 项目台账：`<workspace>/.agent-bus/`。
- 明文 token 仅在 `tokens.json`（POSIX `0o600`）；不要提交或外发。
- `bus init` 日志默认脱敏；HTTP snippet 保留明文，展示时可用 `--mask-token`。
- 本项目按单机本地信任模型设计，不应暴露到局域网或公网。

完整说明见公开仓库 [README.md](https://github.com/wenliang9527/CentralSecretariat/blob/main/README.md) 与 [SECURITY.md](https://github.com/wenliang9527/CentralSecretariat/blob/main/SECURITY.md)。
