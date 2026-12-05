# dsh-agent-bus-panel · 值房

agent-bus（CentralSecretariat 多 IDE 协作总线）的**只读观测面板**。侧栏图标 📜 → 中央面板，
把「军机处」章程里那些**服务器不校验、只能事后靠人眼**的纪律，变成红绿二值与任务树。

> **零写盘、零凭据、零 token。** 面板只读本地 `.agent-bus/` 文件与 `GET /healthz`，
> 不注册任何 agent 工具、不注入 prompt、不调模型，因此**开着面板不产生任何 token 账单**。

---

## 一、它解决什么

章程（《军机处-日常章程 v1》§1 五席制 → §3 复核阶梯 L0/L1/L2 → §5 七条纪律）写得很细，
但**总线 server 一条都不强制**——它只保证事件不丢、租约不冲突。
于是纪律全靠人眼，人眼在几十个任务、多个 IDE、跨天时间线面前必然失效。

面板把这五条纪律做成可观测断言（A1–A5），并把六个关键视角（V1–V6）画出来。

## 二、八个视图

| # | 视图 | 看什么 |
|---|---|---|
| **V7** | **值房牌位**（首屏） | **军机处五席都是谁**：席位 / 封号 / IDE / 在册状态 / 最后动作 / 持有任务 / 最近一句 progress 自述。**在任章京在前排**（靠 `[章京:<slug>]` 标记认出）；退役章京与未解析身份（外来代）默认折叠 |
| V1 | 任务树 | 状态/深度/**席位徽标**的委派关系；磁盘 vs 总线内存差异徽标；孤儿任务显式列出 |
| V2 | 回放链 | E 级 intent 是否带 `[御批:已准 <日期>]` + `[准奏:<task_id>]`（提案 R1/R4） |
| V3 | 封驳链**·战时** | `体例:` / `实质:` / `敏感:` 分类计数与轮次（同上，军机处日常不产生封驳任务） |
| V4 | 覆奏双检**·战时** | F₁/F₂ 是否在六部**全终态后**派（军机处 L1 一检单两栏，不产生双检任务，故此视图只对战时模式有数据） |
| V5 | 心跳体检 | 租约倒计时；连续 `progress` 无产物 → 「疑似空转」 |
| V6 | 起居注 | 原始事件流（不折叠、不改写），载荷缺失显式标记 |
| V8 | **总线桥** | **桥活着没有**：心跳灯（`<90s` 绿／`<10min` 黄／更久红）、桥 `lastSeq` vs 台账最新（落后 >5 标黄）、最近投递 5 条、待补投队列、间隔与会话摘要。桥未装则显示「桥未运行」，**不报错** |

### V8 总线桥（M4 / t-0022）

桥的投递与心跳原本只在 `~/.dsh/agent-bus-bridge/` 的日志和状态文件里，UI 天然不可见。
V8 把它变成肉眼可验，不用再翻 `bridge.log`：

- **数据源全部只读**：桥的 `state.json`（每 tick 刷新）+ profile 的 `cordis.patch.yml`（摘要）+ 面板既有的台账 seq。
  **桥零改动、server 零改动**，面板一个字节都不写（`routes.test.mjs` 有哈希比对用例守着）。
- **优雅降级**：桥未装/停用/`state.json` 损坏 → 「桥未运行」，HTTP 仍 200（文件不存在是常态不是异常）；
  旧版桥缺 `injected`/`pending` 字段 → 空列表 + 黄字警告，不崩。
- 顶栏还有一枚心跳 chip（绿/黄/红）；**桥未装时不显示**，不给不装桥的用户添噪音。

### 谁在干什么

三条数据线索拼起来的：

1. **席位**来自全局清单 `~/.agent-bus/seats.json`（`src/seats.js` 校验 V0–V10，`src/roles.js` 派生）。**封号匹配优先**（章程：agent_id 换机即变，编制以封号为准），agent_id 只作本机回退；都不中显示原 id，**不伪造席位**。**清单缺失/损坏/校验失败 → 显示「编制未知」，绝不回落硬编码旧表**（回落＝静默使用过期数据，比空白更危险）。章京席**代码内置 + 台账 `[章京:<slug>]` 派生**，不入清单。
2. **持有任务**由事件流推导：非终态 + 它最后动过（`task.claimed`/`task.progress` 的 `agent_id`）或被委派待接单。
3. **最近一句**取自 `task.progress` 的 `payload.summary`——server 每条 progress 都带，是 agent 自述「我在做什么」的唯一来源（面板此前只累加计数把它丢了）。

> **在线状态是推断，不是事实**：总线不提供 per-agent 在线状态（`bus.lock` 只有总线自己的 pid/port）。面板用「该身份最后一次事件距今多久」分四档：活跃(<5min) / 近期(5–30min) / 久无动作(>30min) / 从未出现。界面已标注此边界。

### 界面导航

- **顶栏左侧「← 对话」**：回到对话页。机制＝`layout.selectPanel(null)`（与 `dsh-quick-send` 同一契约，`null` 即显示 Conversation）。失败会显式报错，不会静默。
- **左栏工作区**：主行＝目录名，副行＝`N 任务 · M 事件`。完整路径在悬浮提示里。
- **左栏 §3.5 折叠区**：默认收起成一行 `▸ 已折叠 N 个`，点击展开。折叠只影响展示，`workspaces.json` 零改写。

## 三、五条断言与静音模式

| # | 断言 | 红 = | 上线模式 |
|---|---|---|---|
| A1 | 御批可回放 | R1/R4 断链 | **静音 S1** |
| A2 | 封驳不超轮 | P4 超轮重报 | 告警 S2 |
| A3 | 修复不超轮 | P5 重复修复 | 告警 S2 |
| A4 | 双检后置 | P3 违规提前派检 | **静音 S1** |
| A5 | 深度不越界 | P2 树深预算失效 | 告警 S2 |

**A1/A4 首日必须静音**：它们检验的 `[御批:已准]` / `[准奏:]` 标记目前只写在提案里，
尚未写进 SKILL.md 并分发。约定未落地时任何任务都不会带标记 → 恒红。
静音态仍**如实计算** RED/GREEN，只是不计入总体健康度，并单独显示「静音中 N 项异常」。
翻挡需满足三条（标记定稿 + SKILL v2 分发 + 真机样本），见方案 §5.3。

## 四、安装（只挂 desktop profile）

```powershell
# 1. 建立链接（本仓源码开发模式，改完重启即可生效）
cd %USERPROFILE%\.dsh\profiles\desktop
# 在 package.json 的 dependencies 加入：
#   "@wenliang9527/dsh-agent-bus-panel": "link:<repo 根>/plugins/dsh-agent-bus-panel"
pnpm install

# 2. 在 cordis.patch.yml 末尾加一个 insert 块（内容见本包 cordis.patch.yml）
#    注意用编辑器追加，不要用 PowerShell Add-Content——$ 与续行符会被吞。

# 3. 完全退出 DSH 并重启（不是刷新窗口）
```

> ⚠ **不要在本文件之外再点启用**：本插件已由 profile patch 提供。若在 DSH「插件」列表里
> 再点一次启用，会二次插行到 bundles 列表，同一插件挂两遍（历史坑：serial/ocdup 两个面板同此）。

卸载：删掉 patch 里的 insert 块 + 删 `node_modules\@wenliang9527\dsh-agent-bus-panel`，重启。

## 五、接口（全部 GET，全部只读）

前缀 `/api/plugins/wenliang9527-agent-bus-panel`（naming 声明单条 `prefix`）：

| 路由 | 返回 |
|---|---|
| `GET /workspaces` | 白名单工作区；被 §3.5 折叠的项单列并带理由 |
| `GET /court` | **V7 值房牌位（跨工作区全局）**：每个身份的席位/在册/持有任务/最近自述 + 未解析身份分组 |
| `GET /snapshot?ws=<key>` | 派生快照：任务树 / 断言 / V3–V6 / 事件双计数 / §3.4 差异 / §3.1 载荷状态 |
| `GET /events?ws=<key>&limit=&task_id=` | 事件流（取最新 limit 条，可按任务过滤） |
| `GET /ledger?ws=<key>&limit=` | 终态台账原样 |
| `GET /roster` | 身份名册，**只有 ide/name/agent_id 三字段**（token 永不出库） |
| `GET /bridge` | **V8 总线桥（跨工作区全局）**：心跳档位/耗时、桥与台账的 seq 差值、最近投递、待补投、配置摘要。桥未装 → `present:false`，仍 200 |
| `GET /health` | 总线探活（Host 转发 `GET /healthz`，2s 超时） |

边界：非 GET → `405`；Host/Origin 非本机 → `403`；`ws` 未在 `workspaces.json` 注册 → `400`
（**绝不把参数拼进文件路径**）；`limit` 越界 → 钳到 `[1, 10000]`。

## 六、五处数据坑（面板为什么不能「直接读 events.jsonl」）

| 坑 | 现象 | 处置 |
|---|---|---|
| §3.1 | 长 `intent`（>512 B）被外置成 `events/<id>.json` | 解析 `payload_ref`；读不到标「载荷缺失」，绝不静默当空 |
| §3.2 | `seq` 会重复，`event_id` 是 `e<seq>` 会跨工作区撞号 | 主键用 `(seg, 行号)`；`seq` 只当显示字段 |
| §3.3 | `segments.json` 的 `min_seq/max_seq` 永远是 `0/0` | 按**文件名 seg 号**排序；同 seg 双份（归档中断）示警 |
| §3.4 | 总线重放去重会**丢行**（`seen` 跨工作区共享） | 一律以磁盘为准；差异做成徽标，绝不复制其去重逻辑 |
| §3.5 | `doctor` 把 `process.cwd()` 也注册成工作区 | 展示层三档折叠（G1 空壳 / G2 嵌套 / G3 显式）；注册表零改动 |

其中 §3.4 是**真实 server 缺陷**（本面板不修，守「零 server 改动」铁律）：实测某工作区磁盘 43 行、
总线内存只剩 26 行、21 个身份只剩 4 个。面板照磁盘显示并挂徽标，server 若修则徽标自动退化为交叉校验。

## 七、开发

```bash
npm test          # 222 个测试，八套：reader / derive / derive-court / roles / seats / routes / client / bridge
```

- `src/seats.js` — **编制校验层**：读 `~/.agent-bus/seats.json` + V0–V10 校验（纯函数 `validateSeats` + 读盘 `loadSeats`），产出「编制健康灯」
- `src/roles.js` — **席位映射**（由清单派生；封号优先、agent_id 回退；章京与未封是代码内置桶）
- `src/reader.js` — 读取层：分段合并、gz 归档、payload 外置、路径逃逸防护
- `src/derive.js` — 派生层：纯函数零 IO，任务树 / 断言 / 六视图 / V7 朝堂 / 事件双计数
- `src/snapshot.js` — 装配层：唯一「取数→拼装」实现，探针与路由共用
- `src/bridge.js` — 桥状态读取与派生（M4；纯读，deriveBridgeView 是纯函数）
- `src/routes.js` — Host HTTP 路由 + 边界守卫
- `src/index.js` — Host 挂载（只做挂载）
- `src/client.js` — 浏览器半区（`__ModuleLoader__` 闭包，禁 JSX/import）

离线对照工具：`node ../tools/probe-panel-data.mjs`（与本面板同源算法，输出人读报告或 `--json`）。
