# bus-panel — 总线唤醒·面板心跳通道（M4）

常驻侧栏面板：**零 token 轮询**总线账本，命中 `to=本席` 定向单 → **哑弹门铃制**自动唤醒当值会话
（窗口实时可见、无确认框）。规格《总线唤醒-面板心跳通道-需求单-v1.md（内部过程卷，不随开源快照）》（御批 90ef989；v0.4.0 终验 t-0107）。

## 终局架构（v0.4.0 哑弹门铃制，2026-11-19 常政实测定案）

```
总线来单 → 面板命中（~21s，零 token 轮询）
         → 哑弹轮按铃（CLI spawn 一发头less轮，唯一动作＝CronCreate 一次性定时任务
           delayMinutes=1、prompt=唤醒 cue；哑弹轮不 bus_status、不处理任务）
         → 宿主 ≤60s 注入 cue（第一方特权：无确认框、窗口实时可见「由定时任务发送」标注）
         → 当值会话窗口内可见地：认领 → 工作 → 回执
```

- **CLI 只当门铃不碰任务**（常政裁定）：任务全部在当值会话窗口内可见地完成。
- 同窗多靶不重复按铃：cue 剧本首步 `bus_status` 覆盖全部待办；CronCreate
  「already belongs to a scheduled task」报错＝铃已在途。
- 失败分诊（L1 t-0099 §2 修复后）：verdict 归一字符串；暂态（busy/超时）保留 cue＋`retryable=true`
  下轮重报，硬失败（session-not-found 等）停投记账。

## 三通道矩阵（终态）

| 通道 | 覆盖 | 延迟 | 可见性 |
|---|---|---|---|
| M2 Stop-hook | 干活中收轮 | 0 | 会话续轮 |
| Z2 桥推（未开通） | idle＋桌面关 | ≤30s | headless |
| A6 值守转发器（备胎，paused） | idle | ＝节奏 | SendToSession 气泡 |
| **M4 本面板（主通道）** | **桌面开着** | 检测 ~20s＋门铃 ≤60s | **定时任务注入，实时可见** |

## 构建

```bash
cd panel && npm install && npm run build   # 产出 dist/panel.html ＋ dist/server.bundle.mjs
```

- server 产物**构建期内联**桥 `filter.js`/`classify`/`hydrate`/`buildZcodeArgs`/`classifyZcodeExit`
  （单一真相源）与 cue 模板（`templates/cue-总线唤醒.md` 剥注释）——安装态不依赖仓库路径。
- 桥源码/cue 模板/server 改动后必须重新 build：`node test/bundle-fresh.test.mjs`（漂移哨兵）会红。
  哨兵对调用方 cwd 不敏感（build.mjs 顶部 chdir＋esbuild 动态导入，L1 t-0099 §4.1）。

## 测试

```bash
node test/bus-panel.test.mjs     # 20 例（门控/三重抑制/外置 hydrate/重报语义/cliWake verdict 形状/门铃 prompt/…）
node test/bundle-fresh.test.mjs  # 漂移哨兵（双 cwd 均须绿）
```

## 安装（zcode CLI 正规流，勿手搓注册表）

```bash
# 仓库市场清单已就位：plugins/marketplace.json（source=./zcode-bus-panel）
node <Zcode 安装目录>/resources/glm/zcode.cjs plugins marketplace add "<repo 根>/plugins"
node <Zcode 安装目录>/resources/glm/zcode.cjs plugins install bus-panel@centralsecretariat-local   # 装完即 enabled
node <Zcode 安装目录>/resources/glm/zcode.cjs plugins update  bus-panel@centralsecretariat-local   # 升级
```

生效粒度＝**新开会话**（老对话不加载）；面板进程换代后须重调 `panel` 工具重开
（升级随面板重开自然生效）。会话里说「打开总线面板」或调 `panel` 工具即开。

## 门控（A3，已登记降级为工作区级）

server 为每会话独立实例（session isolation 默认），门控＝`ZCODE_PROJECT_DIR`（宿主注入）归一后
对齐 duty 正印条目 workspace 才自动投。纵深防御＝`cliWake` 对 `bad-session-id` 早退兜底；
cue 尾自带「非当值会话见字即弃」自检句。

## 已知边界（诚实登记）

- 门控**工作区级**非会话级（hostContext 无会话标识、MCP env 无 sid，勘1/勘2）。
- 面板端 ack 竞态：宿主确认框超时后送达不记账（claimed→done 收敛兜底，仅统计口径）。
- 面板进程被杀＝surface 断链，须重调 `panel` 工具重开（升级流程：build→plugins update→重开面板）。
- 一会话只能绑一个自动化（CronCreate 硬约束）；一次性任务完成后自动解除。
