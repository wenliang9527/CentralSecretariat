# 贡献指南

欢迎参与。本卷讲清三件事：怎么把项目跑起来、改动要走什么纪律、提交前查什么。

主仓文档导航见 [docs/README.md](docs/README.md)；运维、探针与验证脚本索引见 [tools/README.md](tools/README.md)。

## 环境与首次跑通

- **Node ≥ 22.5**（engines 下界）；Windows 开发为主（哨兵/面板路径按 Windows 布局）。
- 一键跑通全新环境冒烟（装依赖 → 起总线 → MCP 握手 → bus_status 闭环，全程隔离不碰真总线）：

  ```
  node tools/smoke-fresh-install.mjs
  ```

  冒烟汇总全部通过即环境就绪（步数随 `--skip-install` 与依赖还原分支变化，以脚本末行自报为准）。它抓出的典型坑（`.bin/tsx` 在 Windows 是 bash shim、init 后
  认证 401 等）都已修复在源里——你撞到的任何一步失败请优先报 issue。

## 开发者阅读地图（四问速查）

1. **第一次改代码前跑什么**：`cd server && npm install` → `npm run typecheck` → 改后 `npm test`（server 套件）。仓根脚本（`npm run lint`／`format:check`／`docs:check`／`node tools/test-all.mjs`）另需在**仓根**执行一次 `npm install`（根 devDependencies：eslint/prettier/typescript-eslint）；只装 server 时 `npm run lint` 会报 `eslint 不是内部或外部命令`。
2. **一次 `bus_status` 请求经过哪些文件**：`server/src/shim.mjs`（stdio 壳＋自铸兜底）→ `http.ts`（HTTP/鉴权/bus.lock）→ `tools.ts`（schema 双载体）→ `bus.ts`（编排）→ `bus/ops-*.ts`（各工具实现）→ `store.ts`（台账/快照/seq）。
3. **核心与宿主适配边界**：`server/src`＝总线核心；`packages/wake-core`＝唤醒候选纯函数层（桥/面板/hook 共用）；`plugins/*`＝宿主适配（桥/面板）；`tools/*`＝运维与测试（宿主形态 lib 在 `tools/lib/`）。
4. **改哪必须跑哪**：写路径（`store.ts`/`bus.ts`）先读文件头铁律注释再跑全矩阵；池/当值/席位三域跑全矩阵（域间交叉断言，见「测试敏感区」）；唤醒链 → wake-core＋canary-wake＋ledger-stats；桥 → 桥套件；面板 → 面板套件＋bundle 哨兵。

### `server/src/bus/` 模块地图

`bus.ts` 只做运行时组装与对外类型；工具行为按域拆在 `bus/`：

| 模块 | 职责 |
|---|---|
| `ops-skeleton.ts` | 骨架档／详情档装配 |
| `ops-task.ts` | 认领、进度、完成、失败、取消 |
| `ops-delegate.ts` | 委派、自主链接续、复核路由 |
| `ops-duty.ts` | 点卯、挂印、当值查询 |
| `lease-gates.ts` | 租约、会话、项目本位闸 |
| `maintenance.ts` | 扫描、催办、GC、维护 |
| `events.ts` | 事件写入与重放投影 |
| `chain.ts`／`verdict.ts` | 自主链与裁决数据结构 |
| `sensitive-gate.ts`／`gates.ts` | 敏感门与复核门 |
| `duty.ts`／`workspace.ts` | 当值与工作区解析 |
| `skill.ts`／`util.ts` | SKILL 下发与通用纯函数 |

查旧卷里的 `bus.ts:行号` 时不要直接套到当前文件；先用 `git show <旧提交>:server/src/bus.ts` 看对应版本，再按函数名搜索现役模块。

## 仓布局

| 目录 | 内容 | 测试 |
|---|---|---|
| `server/` | 总线核心（TypeScript，MCP server＋CLI） | `server/ npm test`（tsx --test，外引 `../tests/`） |
| `packages/wake-core/` | 唤醒层单核（桥/面板/hook 共用的 scan/filter） | `packages/wake-core/ npm test` |
| `plugins/dsh-agent-bus-bridge/` | DSH 宿主桥（多工作区唤醒/心跳/探活） | `plugins/… npm test` |
| `plugins/dsh-agent-bus-panel/` | DSH 面板 | `plugins/… npm test` |
| `plugins/zcode-bus-panel/` | zcode 面板 | `node --test test/*.test.mjs` |
| `tests/` | 验收测试＋契约 fixture（**根布局必须保持**——server 测试外引 `../tests/`） | — |
| `tools/` | 冒烟/哨兵/矩阵/导出等工具脚本 | 实弹直跑 |

一键全矩阵（含哨兵前置清障）：

```
node tools/test-all.mjs          # 29 套件矩阵顺序跑；Windows 全套，非 Windows 默认 POSIX profile（含 tsc）
node tools/test-all.mjs --fail-fast   # 首败即停
```

根 `package.json` 提供同一批入口的根级别名（转发 server/tools；各包依赖仍需子目录安装）：
`npm test`（全矩阵）／`npm run test:quick`（日常快验）／`npm run typecheck`（tsc --noEmit）／`npm run smoke`／`npm run docs:check`。

日常快验用 quick（固定 typecheck／facade／doc-anchors／smoke `--skip-install`，目标 ≤60 秒）；提交/发布用全矩阵。quick 不替代全矩阵，`--related <path>` 仅在存在显式映射时附加验收卷，未配置映射时不猜测、不自动扩面。

server 测试默认文件级并发：`acc-17` 的指纹变异只在临时源码副本上进行，不污染 `acc-11` shim 读取的真实 `server/src`。单文件调试仍可单独运行。

server 套件按文件单跑（改哪跑哪，免等全量约 3–5 分钟；套件口径＝tsx --test 外引 `../tests/`）：

```
cd server && npx tsx --test ../tests/acceptance/acc-14.delegate-name.test.ts
```

面板三依赖（`@modelcontextprotocol/ext-apps`／`server`／`zod`）**仅 bundle 漂移哨兵需要**：
缺省时该哨兵自动 skip（开源快照态属预期，CI 同此路径）；要真跑哨兵＝
`cd plugins/zcode-bus-panel/panel && npm install && npm run build`。其余套件零外部依赖，装完
server 即可全矩阵。

## 行尾与编辑器

- 仓库统一 **LF**（`.gitattributes` 钉死；Windows 脚本 .bat/.cmd/.ps1 例外 CRLF）。
- 编辑器请装 EditorConfig 支持（`.editorconfig` 已配：utf-8 无 BOM、LF、md 保留行尾双空格）。
- **BOM 纪律**：任何 JSON 文件不得带 UTF-8 BOM（宿主曾静默 inactive 不报错——`.editorconfig`
  的 charset=utf-8 就是防这个）。写文件的工具如果输出 BOM，写完请验。

## 改动纪律（§8.2 变异证红）

行为码改动（不只是文案/注释）必须证明「测试真的在测」：

1. 先让新/改测试在未改码前红（或改完码后植入反向变异红一次）；
2. 还原后全绿；
3. 变异用 try/finally 或明确还原步骤，**提交前 `git grep "MUT-"` 零残留**；
4. 恒绿变异（怎么改测试都绿）＝测试没长牙，重写断言。

纯文案（报错消息、注释）与文档不需要证红，但 `npm test` 全绿仍是门槛。

**变异/探针的工作树隔离（2026-11-23 新增）**：审查者做变异证红/探针一律在独立 worktree
（`git worktree add ../<repo>-verify-<单号> HEAD`），共享主树对审查者只读，检毕
`git worktree remove`——共享主树 stash/变异曾致撞车四起（stash 卷走作者在途改动、
变异态滞留触发指纹闸连环假红）。并行跑测试须分段：`BUS_TEST_PORT_BASE=N`（acc-11 端口
与子进程 env 随行）＋哨兵 `node tools/test-orphan-sentinel.mjs --port-base N` 同段清障
（默认 18500 段；全段击杀会误杀他树测试总线）。详见 docs/lessons.md §10、docs/已知限制.md #7d。

**谁开谁收＋空壳体检（2026-11-27 新增）**：开 worktree 的会话在任务收账时自己
`git worktree remove ../<repo>-verify-<单号>`（一条命令连目录带登记一次清——只手删目录
不走 git 命令，磁盘会剩空壳）。大收线后顺手体检一条命令：`git worktree list` 对照
`ls -d ../CentralSecretariat-*`，**不在 list 里的目录即空壳，直接删（零风险）**。
2026-11-27 实证：更早批次攒下 7 个空壳已清；t-0305 收线时正规摘除无残留（活干完就收的正面样本）。

**检单须逐条说明本节哪几条适用**（全表面清单纪律，2026-11-25 外审判读-T3Code 三③落地）：改了什么就要在本节与「同步」条里指出哪些条命中——「改了 A 没想到 B」是本仓最常见缺陷形态，漏指＝检单不完整。新增状态的检单另加一问：出口在哪、从哪看得见（只进不出是 bug）。

## 提 PR 的流程

1. 从 `main` 切分支（`git switch -c fix/<主题>`），一个提交只做一件事；提交语用中文，首行写「干了什么＋判据」。
2. 提交前至少跑：`cd server && npm run typecheck`、`npm run docs:check`、`node tools/test-all.mjs --profile quick`（快验 ≤60 秒）；改 server 源码/写路径/池·当值·席位三域请跑全矩阵。
3. 行为码改动按「§8.2 变异证红」证明测试真的在测（先红后绿），提交前 `git grep "MUT-"` 零残留。
4. 推送分支开 PR：PR 模板会问「改了什么/怎么验证的/影响面」；CI 七 job 全绿才可合并。
5. 提问与设计讨论走 GitHub Issues（本仓未开 Discussions）；安全问题**不要开公开 issue**，按 [SECURITY.md](SECURITY.md) 走私密通报。

## 提交规范

- 单提交单主题；中文提交语（项目惯例），首行讲清「干了什么＋判据」。
- 报错文案遵循「可行动性」：说清现象还要说下一步怎么办（server 的 `BusError` 文案是对照基准，不硬编码条数）。
- 涉及新文档：同步 `docs/` 与根 README 导航；涉及新能力：CHANGELOG.md 的 Unreleased 段加行。
- 新限制（使用者会撞的墙）：补进 [docs/已知限制.md](docs/已知限制.md)，现象/根因/绕行三段式。
- 新建文档软规：每段一行、单行不超过 400 字；不折改存量卷，也不机器化校验此软规。
- 注释两层化（外审 P1 窄版约定，2026-12-04）：**不变量/硬约束放句首**，历史出处（任务号/日期/
  事故背景）放句尾括注或挪 lessons——新人扫读先见规则再见典故；文件头注首行保持「本文件管什么
  ＋铁律」格式（store.ts/tools.ts 为基准样）。存量中段史注被变异锚/lessons 互引承重，不批量迁移。
- 完成回报的 `result_ref` 只写主仓内已提交文件的路径；产物是提交的写提交号，不写工作树路径或目录（外审判读卷六②规约，2026-11-25）。只存事件流的回执在七天内落成主仓文件（`tools/recover-receipts.mjs` 可回捞）——外置载荷七日 GC 删时不留摘要（已知限制 #20）。

## 维护者口径（新人可跳过本节）

- 金丝雀 `--live` 的判据是送达证据；宰相层认领受项目本位闸限制属于设计内，不应标成假红或缺陷。
- README 的「任务零丢失」不作承诺：2026-11-23 左相检勘记录三账共 8 单终态且从未被认领、另有 2 单在途，事件跨度 9.2 天；自造探针单已剔除。这是历史核验背景，不是当前保证。
- `bus_lease_table` 是第 11 个工具；此前 README「与 `bus_status` 等十工具并列」是维护者计数口径，已从用户简介迁出。

## 远端与 CI（发布流）

- 对外形态唯一出口＝净化快照：`node tools/export-oss.mjs`（净化替换＋泄露扫描门 FAIL 即止＋CI workflow 带过）→ `robocopy ... /MIR /XD .git` 镜像到 `export/oss-ci` → `git push origin main`。
- 公开仓 `wenliang9527/CentralSecretariat` 已转 PUBLIC（2026-12-09）；主仓工作树仍**不直推**远端（docs 过程卷/reference 等不可外推面）。
- **完整发布链**（升段→本地门禁→快照→镜像→CI 七 job→三资产→GitHub Release→npm）见 [docs/RELEASING.md](docs/RELEASING.md)。
- CI 步骤序铁律：**npm ci 先于任何 npx 工具调用**——无 node_modules 时裸 `npx tsc` 按包名解析会装同名废弃包 tsc@2.0.4（首跑两腿全红于此，2026-12-01）。
- 镜像必须带 `/XD .git`——裸 `/MIR` 会把公开仓的 `.git` 换掉（origin/history/tags 全失）。

## 测试敏感区

- 改 `server/src/store.ts` / `bus.ts` 的写路径前，先读文件头铁律注释（append-only、
  temp+rename fsync 口径）——那里面的 S-c/P-0 护栏是踩过坑换来的。
- 池（pool.ts）/当值（duty）/席位（seats.ts）三域的改动建议跑全矩阵而非单套件（域间有
  交叉断言）。
