// client.js — dsh-agent-bus-panel · Client 半区（浏览器面板）
//
// 机制照 dsh-quick-send / dsh-serial-panel 已验模式：
//   sidebar.panellist   -> 侧栏图标（id 必须与下面 main 的 key 严格同值）
//   main (keyed, key=同 id) -> 中央面板本体
//
// 【坑，已两次踩过】宿主侧栏 PanelRow 自己绑 onClick → ctx.layout.selectPanel(id)，
// 而 selectPanel 只认「main keyed slot 里同一个 key」的注册项，缺 key 直接抛错
// 且界面毫无反应。故 PANEL_ID 一处定义、两处使用（client.test.mjs 有守门用例）。
//
// 数据全走 Host 半区只读路由（src/routes.js）：
//   GET /api/plugins/wenliang9527-agent-bus-panel/workspaces
//   GET /api/plugins/wenliang9527-agent-bus-panel/snapshot?ws=<key>
//   GET /api/plugins/wenliang9527-agent-bus-panel/health
// 零写盘、零 token（不调模型、不注入 prompt）。
//
// 闭包环境：React 走 require，禁 JSX/import。
window.__ModuleLoader__.load({
  id: '@wenliang9527/dsh-agent-bus-panel',
  factory: function (require) {
    var module = { exports: {} }
    var exports = module.exports

    var React = require('react')
    var h = React.createElement

    /** 侧栏面板 id：sidebar.panellist 与 main(keyed) 必须严格同值。 */
    var PANEL_ID = 'wenliang9527-agent-bus-panel'
    /** Host 路由前缀（与 src/routes.js PREFIX 一致）。 */
    var API = '/api/plugins/wenliang9527-agent-bus-panel'
    /** 轮询间隔：面板是只读文件 IO，2s 足够；切后台降到 6s。 */
    var POLL_MS = 2000
    var POLL_HIDDEN_MS = 6000
    /** 连续无变化时的退避上限（15s）——总线静着时没必要每 2s 全量拉 4 个端点。 */
    var IDLE_MAX_MS = 15000

    /** 应用根 ctx（供组件兜底取 layout 服务，不放 Hook 里避免数量抖动）。 */
    var ctxGet = null

    // ── 视图目录 ────────────────────────────────────────────────────────────
    var TABS = [
      { id: 'V7', label: '值房' },
      { id: 'V1', label: '任务树' },
      { id: 'V2', label: '回放链' },
      // B4/P5：V3/V4 是**战时模式**专属视图，而章程 §37 规定战时模式"自动休眠"
      // （触发条件＝≥3 跨源会话实际在场，现役常驻跨源仅 2，结构性不可能满足）。
      // 故默认隐藏、不删代码（战时可重启）：隐藏为 wartime:true，由 shouldShowTab 过滤。
      { id: 'V3', label: '封驳链·战时', wartime: true },
      { id: 'V4', label: '覆奏双检·战时', wartime: true },
      { id: 'V5', label: '心跳' },
      { id: 'V6', label: '起居注' },
      { id: 'V8', label: '总线桥' },
    ]

    /** tab id → 中文名（U5 面包屑用；查不到就回落 id 本身，不编造）。 */
    function tabLabel(id) {
      for (var i = 0; i < TABS.length; i++) if (TABS[i].id === id) return TABS[i].label
      return id || ''
    }

    /**
     * B4/P5：按章程判据推断战时模式是否开启。
     *
     * 章程 §37：战时触发＝多部门协同 **且 ≥3 跨源会话实际在场**；现役常驻跨源仅 2，
     * 故「自动休眠」。这里用同一判据算：活跃身份里出现 ≥3 个不同 ide 才算开。
     * 算不出来就返回 false（默认隐藏战时视图）——宁可少显示两个死 tab，
     * 也不要让空视图占着第一屏让人以为坏了。
     */
    function wartimeEnabledOf(court) {
      try {
        if (!court || !Array.isArray(court)) return false
        var ides = {}
        for (var i = 0; i < court.length; i++) {
          var c = court[i]
          if (!c || !c.ide) continue
          // 只看「在场」的：active/recent；久无动作与从未出现的会话不算在场
          if (c.presence !== 'active' && c.presence !== 'recent') continue
          ides[c.ide] = true
        }
        return Object.keys(ides).length >= 3
      } catch (e) {
        return false
      }
    }

    /**
     * B4/P5：是否显示某 tab。
     * 战时视图（V3/V4）在当前编制下永远无数据——占着 2/8 的 tab 宽度。
     * 但**不删代码**：章程 §37 写明 fleet 扩编后战时可重启，删除会让重启时无视图可用。
     */
    function shouldShowTab(tab, wartimeEnabled) {
      return tab.wartime === true ? wartimeEnabled === true : true
    }

    var STATUS_MARK = {
      completed: '✓', failed: '✗', cancelled: '⊘', expired: '⌛',
      ready: '○', claimed: '◐', working: '◑', blocked: '▣', unknown: '?',
    }

    /** 在线状态（推断）→ 中文 + 配色类。presence 见 derive.js PRESENCE。 */
    var PRESENCE_TEXT = {
      active: '活跃', recent: '近期', idle: '久无动作', never: '从未出现', system: '系统',
    }

    // ── CSS ─────────────────────────────────────────────────────────────────
    // ── CSS ─────────────────────────────────────────────────────────────────
    // A 期（《面板全面优化方案-2026-11-18-v1》§三/§七）：Token 系统落地。
    //
    // 三条硬规矩（方案 §2.2，写死）：
    //   ① 一屏只有一个强调色＝朱 --zhu，且**只用于「需人处置」**。
    //      红绿灯/角色徽/级徽一律回到墨阶——它们不是信号，是分类。
    //   ② 层级只用三样东西表达：字重、留白、一条细线。禁卡片/阴影/大圆角/渐变。
    //   ③ 字号只有四档（--fs1..--fs4），间距只有五档（--s1..--s5），
    //      全部经变量——改字号只动 4 个值，不再满屏找 11px/11.5px/12px。
    //
    // 对比度（WCAG AA，正文 ≥4.5）：
    //   ink1 13.7 / ink2 8.8 / ink3 5.4 / zhu 5.0 / ok 6.6 / warn 6.7 / bad 4.9（纸 #191B1E）
    //   ink4 3.2 —— **仅装饰，不承载语义**（方案 §3.1 明确划定）
    //
    // 为什么墨色带暖（#E8E5DF 不是 #E8E8E8）：纯灰在暗底上发电子感，微暖才像纸上的墨。
    // 这是全案唯一一处为气质牺牲中性，代价可接受（对比度反而更高）。
    var CSS =
      // ── Token 定义块（唯一允许出现裸色值的地方）──────────────────────────
      // R-3（方案 §九）：原先 client.js 用了 var(--dsh-bg-primary)/var(--dsh-text-primary)，
      // 这两个 token 在本机主题里**不存在**，一直靠 fallback 生效 ⇒ 面板实际不跟随宿主。
      // 改法：优先 --dsw-alias-*（本机真实存在的一族），缺省回落本案 token。
      '.abp-root{' +
        // 纸 / 墨四阶 + 朱一笔（暗色主案）
        '--paper:#191B1E;--rail:#14161A;--card:#212429;--rule:#2A2E33;--rule-2:#34383E;' +
        '--ink1:#E8E5DF;--ink2:#BDB9B1;--ink3:#948F87;--ink4:#6E6A64;' +
        '--zhu:#D96A52;--ok:#6FAE7F;--warn:#C99A46;--bad:#C4788C;' +
        // 字号四档 / 间距五档（方案 §3.3）
        '--fs1:11px;--fs2:12.5px;--fs3:14px;--fs4:19px;' +
        '--s1:4px;--s2:8px;--s3:12px;--s4:20px;--s5:32px;' +
        // 字族三族各司其职（方案 §3.2）：标题宋 / 正文黑 / 数据等宽
        '--ff-serif:"Noto Serif SC","Songti SC",serif;' +
        '--ff-sans:"Microsoft YaHei UI","Noto Sans SC",system-ui,sans-serif;' +
        '--ff-mono:ui-monospace,"Cascadia Mono",Consolas,monospace;' +
        // 兼容别名：既有规则里的 --abp-* 继续可用（A 期不删，避免一次动太多）
        '--abp-gap:var(--s3);--abp-line:1.55;' +
        '--abp-fs:var(--fs2);--abp-fs-sm:var(--fs1);--abp-fs-xs:var(--fs1);' +
        'display:flex;flex-direction:column;height:100%;min-width:0;min-height:0;' +
        'font-size:var(--fs2);font-family:var(--ff-sans);' +
        // 文字色仍取自宿主（--dsw-alias-label-primary 在本机真实存在，两种明暗下都是"近黑/近白"，
        // 落在本案 paper 上对比度都远超 AA）；**底色则改为自持 var(--paper)**——
        // 因为本案全部 AA 数字都是相对 paper 算的，若底色随宿主漂移，交付说明里的读数就不再成立。
        // （旧写法 var(--dsw-alias-bg-primary) 在本机 token 表里根本不存在，长期靠 fallback 生效，
        //   属 R-3 同类问题；本次顺手改成显式自持，不再依赖一个查不到的别名。）
        'color:var(--dsw-alias-label-primary,var(--ink1));background:var(--paper)}' +
      // ── 亮色 token 组（E 期，方案 §3.1 已备值）────────────────────────────
      // 触发条件不是 @media (prefers-color-scheme)，而是 <html data-abp-scheme="light">——
      // 由 apply() 读宿主 theme 服务的 active.colorScheme 后写上去（见下面的 resolveScheme）。
      // 为什么不用 media query：宿主有"系统/明/暗"三档偏好，OS 是亮而用户手工选暗时，
      // media query 会把面板点亮——那就不是"跟随宿主"而是"跟随操作系统"。
      //
      // 对比度（对本组 paper #F4F4F2 / rail #EAEAE6 / card #FBFBF9 三底全算过）：
      //   ink1 16.31/14.89/17.33  ink2 9.44/8.62/10.03  ink3 4.94/4.51/5.25
      //   zhu 5.62/5.14/5.98  ok 5.54/5.06/5.89  warn 5.78/5.27/6.14  bad 6.82/6.22/7.25
      //   ink4 2.99 —— 与暗色组同一定位：**仅装饰，不承载语义**
      // --bad 在亮色组同样与 --zhu 拉开色相：#9E2447 色相 342.8°，--zhu #A83E2C 色相 8.7°，
      // Δ25.9°（暗色组是 Δ26.5°，两组的"失败色"落在同一色相族，读者跨明暗不用重学）。
      'html[data-abp-scheme="light"] .abp-root{' +
        '--paper:#F4F4F2;--rail:#EAEAE6;--card:#FBFBF9;--rule:#DCDCD7;--rule-2:#C8C8C2;' +
        '--ink1:#15171A;--ink2:#3D4046;--ink3:#666A70;--ink4:#8A8E95;' +
        '--zhu:#A83E2C;--ok:#2E6E48;--warn:#7A5A16;--bad:#9E2447' +
      '}' +
      // ── 版式基线 ──
      // 小标题**不用 uppercase+letter-spacing**——中文无大小写，强制大写只剩拉宽字距的副作用，
      // 读起来更散。改用字重分层（这是方案 §2.2 规矩②的落地）。
      '.abp-head{display:flex;align-items:center;gap:var(--s2);padding:var(--s2) var(--s3);' +
        'border-bottom:1px solid var(--rule);flex-wrap:wrap;flex:0 0 auto}' +
      '.abp-title{font-weight:600;font-size:var(--fs3);margin-right:var(--s1);font-family:var(--ff-serif)}' +
      '.abp-chip{display:inline-flex;align-items:center;gap:var(--s1);padding:1px 7px;border-radius:4px;' +
        'font-size:var(--fs1);background:var(--card);white-space:nowrap}' +
      // 红绿灯回归墨阶（方案 §2.2 规矩①：它们不是信号是分类，不再占色相）
      '.abp-chip.ok{background:var(--card);color:var(--ink2)}' +
      '.abp-chip.warn{background:var(--card);color:var(--ink2)}' +
      '.abp-chip.bad{background:var(--card);color:var(--ink1)}' +
      '.abp-chip.mute{color:var(--ink3)}' +
      '.abp-body{display:flex;flex:1 1 auto;min-height:0;min-width:0}' +
      '.abp-col{display:flex;flex-direction:column;min-width:0;min-height:0;overflow:hidden}' +
      // 卷宗栏下沉一档底色（方案 §4.2 ①：它是「有哪些卷可翻」，不是功能列表）
      '.abp-left{flex:0 0 232px;border-right:1px solid var(--rule);background:var(--rail)}' +
      '.abp-mid{flex:1 1 auto}' +
      '.abp-right{flex:0 0 268px;border-left:1px solid var(--rule);background:var(--rail)}' +
      '.abp-pane{padding:var(--s2) var(--s3);overflow:auto;flex:1 1 auto;min-height:0}' +
      // 乙5 续：栏标题字号提档到 fs2（原来 fs1 的「全 局」偏小，与它作为区段锚点的地位不符）
      '.abp-paneTitle{font-size:var(--fs2);font-weight:600;color:var(--ink2);' +
        'padding:var(--s2) var(--s3) var(--s1);flex:0 0 auto;font-family:var(--ff-serif);letter-spacing:.04em}' +
      // #7 取色双源修（t-0121 §四建议1，2026-11-23 批三）：文字色基准源与底色同源自持——原
      // inherit 挂宿主 --dsw-alias-label-primary，与面板 data-abp-scheme 错配时未选中名对比度
      // 1.05/1.09 近隐形（六组合穷举两 ⚠ 行实锚）。选中名 .abp-ws.on 已自持 --ink1。
      '.abp-ws{display:block;width:100%;text-align:left;background:none;border:0;color:var(--ink2);' +
        'padding:6px 9px;border-radius:4px;cursor:pointer;font-size:var(--fs2);overflow:hidden;' +
        'border-left:2px solid transparent;margin-bottom:1px;font-family:inherit}' +
      // 丙9（切区变化感）：选中卷名升宋体 600——与未选中的黑体拉开**字族**差，
      // 切卷时字形也变，不只是底色变（方案 §4.2②"变化感"的延伸）。
      '.abp-wsName{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--fs2)}' +
      '.abp-ws.on .abp-wsName{font-family:var(--ff-serif);font-weight:600;color:var(--ink1)}' +
      '.abp-wsMeta{display:flex;gap:6px;font-size:var(--fs1);margin-top:1px;color:var(--ink3);' +
        'overflow:hidden;white-space:nowrap}' +
      '.abp-wsTasks{color:var(--ink2)}' +
      '.abp-folded{margin-top:var(--s2);border-top:1px solid var(--rule);padding-top:var(--s1)}' +
      '.abp-foldBtn{display:block;width:100%;text-align:left;background:none;border:0;color:inherit;' +
        'padding:var(--s1) var(--s2);border-radius:4px;cursor:pointer;font-size:var(--fs1);' +
        'color:var(--ink3);font-family:inherit}' +
      '.abp-foldBtn:hover{color:var(--ink2);background:var(--card)}' +
      '.abp-foldNote{font-size:var(--fs1);color:var(--ink3);padding:2px var(--s2) 0;line-height:1.4}' +
      '.abp-back{border:1px solid var(--rule-2);background:transparent;border-radius:4px;' +
        'padding:2px 9px;font-size:var(--fs1);color:var(--ink2);cursor:pointer;font-family:inherit;' +
        'white-space:nowrap;margin-right:2px}' +
      '.abp-back:hover{color:var(--ink1);border-color:var(--ink3)}' +
      // U5 案 A（12-11 UI 批）：视图内面包屑——复用 .abp-back 形状，但**含中文**，
      // 故字号升到 fs2（丁10/乙6 门：fs1 11px 不得载 CJK），并留出右侧间距与区段头对齐。
      '.abp-backInline{font-size:var(--fs2);margin-right:8px;flex:0 0 auto}' +
      // U4（12-11 UI 批）：行级「N 区」角标——墨阶描边小标，含数字不载中文（fs1 可）；
      // away（动作都不在当前工作区）用虚线边区分，仍不占朱（非需处置信号）。
      '.abp-wsMark{font-family:var(--ff-mono);font-size:var(--fs1);color:var(--ink3);' +
        'border:1px solid var(--rule-2);border-radius:2px;padding:0 3px;margin-left:4px;white-space:nowrap}' +
      '.abp-wsMark.away{border-style:dashed;color:var(--ink2)}' +
      // 手动刷新（t-0119）：与 .abp-back 同族外观，但语义是「拉一次」不是「走开」——
      // 故常态给 ink2、悬停升 ink1，不加语义色（它不承载"需处置"信号，同池席徽纪律）。
      '.abp-refresh{border:1px solid var(--rule-2);background:transparent;border-radius:4px;' +
        'padding:2px 9px;font-size:var(--fs1);color:var(--ink2);cursor:pointer;font-family:inherit;' +
        'white-space:nowrap;margin-right:2px}' +
      '.abp-refresh:hover{color:var(--ink1);border-color:var(--ink3)}' +
      '.abp-refresh:active{color:var(--ink1);border-color:var(--ink2)}' +
      // 禁用态用墨阶而非 opacity（§1.5：opacity 与底色混出不可控对比度，design-tokens 有守门用例）
      '.abp-refresh[disabled]{color:var(--ink4);border-color:var(--rule);cursor:default}' +
      '.abp-ws:hover{background:var(--card)}' +
      // 选中态：底色 + 左侧竖线（防退化断言要求 border-left-color 必须存在）
      '.abp-ws.on{background:var(--card);color:var(--ink1);border-left-color:var(--ink2)}' +
      '.abp-ws.collapsed{color:var(--ink4);font-style:italic}' +
      '.abp-tabs{display:flex;gap:2px;padding:6px var(--s2) 0;flex-wrap:wrap;flex:0 0 auto;' +
        'border-bottom:1px solid var(--rule)}' +
      // ── 身份带 idband（方案 §4.2 ② / B 期）：从「一行小字」升级为「一块大字号 + 左侧竖线」──
      // 现状 wsbar 目录名只有 14px、下面紧跟的都是全局面板 ⇒ 切换时变化被淹了。
      // 变化感 ∝ 变化块占屏面积 × 对比强度，不是靠加一条提示。
      //
      // **类名保留 abp-wsbar**（§8.2 防退化断言要求它存在且显示 activeKey）——
      // 身份带是它的升级版：改名可以，但"切区必变"这条判据不能丢。
      // 结构上由「单行 baseline 排布」改为「46px 高、三行分层」：
      //   卷名（19px 宋）／路径（11px 墨3）／右对齐统计（任务·业务·信号·丢失）
      '.abp-wsbar{display:flex;align-items:center;gap:var(--s3);padding:var(--s2) var(--s3) var(--s2) var(--s3);' +
        'flex:0 0 auto;min-height:46px;box-sizing:border-box;' +
        'border-bottom:1px solid var(--rule);border-left:3px solid var(--ink2);background:var(--paper)}' +
      // 左侧竖线 + 卷名成组（竖线是"这一块属于当前卷"的锚，方案 §4.3「全屏锚点」）
      '.abp-wsbar .idMain{display:flex;flex-direction:column;gap:1px;min-width:0;flex:1 1 auto}' +
      '.abp-wsbar .n{font-size:var(--fs4);font-weight:600;font-family:var(--ff-serif);letter-spacing:.01em;' +
        'line-height:1.15;color:var(--ink1);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.abp-wsbar .p{font-size:var(--fs1);color:var(--ink3);overflow:hidden;text-overflow:ellipsis;' +
        'white-space:nowrap;min-width:0}' +
      // 统计簇：右对齐，与卷名形成"锚点 + 读数"的两端结构
      '.abp-wsbar .idStats{display:flex;align-items:baseline;gap:var(--s2);flex:0 0 auto;white-space:nowrap}' +
      '.abp-wsbar .c{font-size:var(--fs1);color:var(--ink2)}' +
      '.abp-wsbar .c.warn{color:var(--zhu)}' +
      '.abp-tab{background:none;border:0;color:inherit;color:var(--ink3);padding:var(--s1) 9px;' +
        'border-radius:4px 4px 0 0;cursor:pointer;font-size:var(--fs2);font-family:inherit}' +
      '.abp-tab:hover{color:var(--ink1);background:var(--card)}' +
      '.abp-tab.on{color:var(--ink1);background:var(--card);box-shadow:inset 0 -2px 0 var(--ink2)}' +
      // U6（12-11 UI 批）：战时休眠 tab——灰＋虚线底边＋禁用光标，视觉上是「在册但不可用」，
      // 与「压根没有这个视图」区分开。用 rule-2 墨阶压暗（§8.3 禁 opacity），不占朱与语义色。
      '.abp-tab.off{color:var(--rule-2);cursor:not-allowed;' +
        'box-shadow:inset 0 -1px 0 var(--rule-2)}' +
      '.abp-tab.off:hover{color:var(--rule-2);background:none}' +
      // 乙7（行距呼吸）：「当值」组内四层嵌套全靠字号分层、行与行挤。
      // 条目行上下留白提到 s2（8px），行间节奏由「留白+字号」双承载。
      '.abp-row{display:flex;gap:7px;align-items:baseline;padding:var(--s1) var(--s1);border-radius:4px;cursor:pointer;' +
        'line-height:1.5}' +
      // 当值/池矩阵里的行再放宽一档（它们信息密度最高）
      '.abp-sec .abp-row{padding:var(--s2) var(--s1);gap:var(--s2)}' +
      '.abp-row{display:flex;gap:7px;align-items:baseline;padding:var(--s1) var(--s1);border-radius:4px;cursor:pointer}' +
      '.abp-row:hover{background:var(--card)}' +
      '.abp-row.on{background:var(--card)}' +
      '.abp-mono{font-family:var(--ff-mono);font-size:var(--fs1);user-select:text}' +
      // .abp-dim 保留类名（大量调用点依赖），语义从「降透明度」改为「次要墨色」——
      // 这是方案 §1.5 的核心修正：opacity 会让文字与底色混合出不可控的对比度，
      // 而 --ink3 已是算过的达标值（5.4）。
      '.abp-dim{color:var(--ink3)}' +
      // 甲1（方案 §2.2：圆角>4px 禁止）：badge 原 8px 是 SaaS 胶囊语言，与案卷方直语法相悖
      '.abp-badge{font-size:var(--fs1);padding:0 5px;border-radius:4px;background:var(--card);color:var(--ink2)}' +
      '.abp-green{color:var(--ok)}.abp-red{color:var(--zhu)}.abp-null{color:var(--ink4)}' +
      // 红 pill 是「要人动手」的标记 → 允许用朱；黄 pill 只是提示 → 回墨阶
      '.abp-pill-red{background:var(--card);color:var(--zhu);padding:0 5px;border-radius:4px;font-size:var(--fs1)}' +
      '.abp-pill-silent{background:var(--card);color:var(--ink2);padding:0 5px;border-radius:4px;font-size:var(--fs1)}' +
      '.abp-kv{display:flex;gap:var(--s2);padding:2px 0;font-size:var(--fs2)}' +
      '.abp-kv b{font-weight:500;color:var(--ink3);flex:0 0 auto;min-width:72px;max-width:40%;' +
        'font-size:var(--fs1);overflow-wrap:anywhere}' +
      '.abp-kv span{min-width:0;overflow-wrap:anywhere}' +
      '.abp-empty{color:var(--ink3);padding:var(--s4) var(--s1);text-align:center;font-size:var(--fs2)}' +
      '.abp-err{color:var(--zhu);padding:6px var(--s1);font-size:var(--fs2);white-space:pre-wrap}' +
      '.abp-sec{margin:0 0 var(--s3)}' +
      // ── 分组：层级由「左侧竖线 + 字重 + 留白」共同表达，不靠读者猜 ──
      // ── 需处置区（C 期核心，方案 §4.2④ / §4.3）──────────────────────────
      // 全屏唯一有朱色的地方。
      //
      // D 期定版（御批 2026-11-18：丙8 取版 2）：
      //   区标题独占**朱竖线**（锚点），条目降为 **6px 朱点 + 墨阶细线**。
      // 为什么不是每条一根朱竖线：一屏六根同规格朱线会稀释它，
      // 技能原则「大胆只用在一处」要求朱的稀缺性——区有线、条有点，形态上也做了层级区分。
      '.abp-todo{margin:0 0 var(--s4)}' +
      '.abp-todoRow{display:flex;gap:var(--s2);align-items:baseline;padding:3px 0 var(--s2);' +
        'font-size:var(--fs2);color:var(--ink1);line-height:1.5;border-bottom:1px solid var(--rule)}' +
      '.abp-todoBar{flex:0 0 6px;align-self:flex-start;height:6px;min-height:0;margin-top:5px;' +
        'background:var(--zhu);border-radius:50%}' +
      '.abp-todoText{min-width:0;overflow-wrap:anywhere}' +
      '.abp-todoText{min-width:0;overflow-wrap:anywhere}' +
      // U1/U2（12-11 UI 批）：条目点击展开解释（hover 的 title 触屏读不到）＋
      // 展开区身份 chips 可点跳起居注过滤。朱不加码：toggle 用墨阶、chip 用描边。
      '.abp-todoToggle{flex:0 0 auto;margin-left:auto;color:var(--ink4);font-size:var(--fs1);user-select:none}' +
      '.abp-todoTip{white-space:pre-wrap;font-size:var(--fs2);line-height:1.6;color:var(--ink3);' +
        'margin:0 0 var(--s2) 16px;padding-left:var(--s2);border-left:2px solid var(--rule)}' +
      '.abp-ghostIds{display:flex;flex-wrap:wrap;gap:4px;margin:0 0 var(--s3) 16px}' +
      '.abp-ghostId{font-family:var(--ff-mono);font-size:var(--fs1);color:var(--ink2);' +
        'border:1px solid var(--rule-2);border-radius:2px;padding:0 4px;cursor:pointer;user-select:text}' +
      // ── 视图区段头（D 期）：V1/V2/V5/V6/V8 的顶层区段标题，与 V7 组头同语法 ──
      // 宋体 + 左竖线 + 右对齐副标题。这样八个视图读起来是同一份案卷的不同卷页。
      '.abp-viewHead{display:flex;align-items:baseline;gap:var(--s2);padding:0 0 6px;' +
        'margin:0 0 var(--s3);border-bottom:1px solid var(--rule)}' +
      '.abp-viewHead .t{font-size:var(--fs3);font-weight:600;font-family:var(--ff-serif);' +
        'padding-left:7px;border-left:3px solid currentColor;color:var(--ink1)}' +
      '.abp-viewHead .s{font-size:var(--fs2);color:var(--ink3);margin-left:auto}' +
      '.abp-group{margin:0 0 var(--s4)}' +
      '.abp-group:last-child{margin-bottom:0}' +
      '.abp-groupHead{display:flex;align-items:baseline;gap:var(--s2);padding:0 0 6px;' +
        'margin:0 0 var(--s2);border-bottom:1px solid var(--rule)}' +
      '.abp-groupHead .t{font-size:var(--fs3);font-weight:600;font-family:var(--ff-serif);' +
        'padding-left:7px;border-left:3px solid currentColor;color:var(--ink1)}' +
      // 丙9：组头上的「全局」小徽（ink3 描边、无底色块——比 badge 轻得多）
      '.abp-globalTag{display:inline-block;padding:0 4px;border:1px solid var(--rule-2);border-radius:2px;' +
        'font-size:var(--fs1);color:var(--ink3);line-height:1.3}' +
      '.abp-groupHead .s{font-size:var(--fs2);color:var(--ink3);margin-left:auto;display:flex;align-items:center;gap:4px}' +
      // 乙5（区段标题语法统一）：块级标题一律宋体——原中栏组头是宋、右栏块标题是黑体，
      // 同层级信息两套字体语法。现统一「区段标题=宋」，字号保持 fs2 不抢组头 fs3 的戏。
      '.abp-secHead{font-size:var(--fs2);font-weight:600;color:var(--ink2);margin:0 0 5px;' +
        'display:flex;gap:6px;align-items:center;font-family:var(--ff-serif)}' +
      // U14（12-11 UI 批）：块级标题结构归一——与 viewHead/groupHead 同构的「.t 标题 + .s 补充」。
      // 原先 secHead 直接塞裸字符串或裸节点，21 处三种写法；这里把两个槽位定成规则，
      // 由 sec() helper 统一产出。**不加竖线、不加下划线**——那是卷页级/组级的视觉标记，
      // 块级再画就与组头抢戏（三层该靠字号分档：fs3 → fs3 → fs2）。
      '.abp-secHead .t{flex:0 0 auto}' +
      // t-0514 P1-②：`.s` 内间距用 6px 而非 4px——父提交里这些子项是 secHead 的**直接** flex 子项，
      // 全吃 secHead 的 gap:6px；归结构后它们进了 `.s`，若 `.s` 用 4px 就会把每处副标题内部间距
      // 收紧 2px（左相实弹量出 pill 间距 6→4）。取 6px 与原视觉零差。
      '.abp-secHead .s{display:flex;align-items:center;gap:6px;flex:0 1 auto;min-width:0}' +
      '.abp-divider{height:1px;background:var(--rule);margin:9px 0}' +
      '.abp-intent{font-size:var(--fs2);line-height:1.5;white-space:pre-wrap;word-break:break-word;' +
        'color:var(--ink2)}' +
      '.abp-tl{list-style:none;margin:0;padding:0}' +
      '.abp-tl li{display:flex;gap:7px;padding:2px 0;font-size:var(--fs1);align-items:baseline}' +
      '.abp-tl .t{color:var(--ink3);flex:0 0 62px;font-family:var(--ff-mono)}' +
      // V7 朝堂表
      '.abp-court{width:100%;border-collapse:collapse;font-size:var(--fs2)}' +
      '.abp-court th{text-align:left;font-weight:500;color:var(--ink3);font-size:var(--fs1);' +
        'padding:var(--s1) 6px;border-bottom:1px solid var(--rule-2);position:sticky;top:0;' +
        'background:var(--paper);font-family:var(--ff-serif)}' +
      '.abp-court td{padding:5px 6px;border-bottom:1px solid var(--rule);vertical-align:top}' +
      '.abp-court tr:hover td{background:var(--card)}' +
      '.abp-role{display:inline-block;padding:0 6px;border-radius:4px;font-size:var(--fs1);' +
        'font-weight:600;white-space:nowrap}' +
      // 角色徽回墨阶（方案 §2.2 规矩①）：它们区分「谁的位子」，不是信号。
      // 保留类名与层级差异（通过字重/底色深浅），但不占色相。
      '.abp-role.minister{background:var(--card);color:var(--ink1)}' +
      '.abp-role.zhangjing{background:var(--card);color:var(--ink2)}' +
      '.abp-role.guest{background:var(--card);color:var(--ink2)}' +
      '.abp-role.retired{background:transparent;color:var(--ink4);text-decoration:line-through}' +
      '.abp-role.none{background:transparent;color:var(--ink3)}' +
      // 池席徽：与全局席同用墨阶（方案 §2.2 规矩①：一屏只有一个强调色，没有例外）。
      // 靠位置与层级区分「这是池席」，不靠色相。
      '.abp-role.pool{background:var(--card);color:var(--ink2)}' +
      // ── 委托级徽：朱＋三档墨（C 期落地）──────────────────────────────────
      // 〔御批 2026-11-18，commit a9b0346〕常政裁定「朱＋三档墨」：
      //   SSS 用朱（**唯一破例**——SSS 级本身就是「需人处置」，与朱笔纪律同源）；
      //   F/A/S 用三档墨阶。阶梯天生表达强弱（F < A < S 确实是序），四色只表达「不同」。
      //
      // 为什么不是四色相：旧四色（灰/蓝/紫/金）违反方案第一条规矩「一屏一个强调色」——
      // 级徽与角色徽同屏（值房表里「中书 + A」并排），蓝既表示「大臣」又表示「A 级」。
      // 墨阶天然满足旧约束的**目的**（不与语义色/角色徽撞色），因为它根本不用色相。
      //
      // 硬约束保留（参议 t-0031 实测四色三撞后定的）：F/A/S **不得**占朱、不得占语义色
      // （ok/warn/bad），防倒退回四色相；级徽规则零裸色值（守门用例钉死）。
      '.abp-lv{display:inline-block;padding:0 5px;border-radius:3px;font-size:var(--fs1);' +
        'font-weight:700;line-height:15px;white-space:nowrap;background:transparent;' +
        'border:1px solid currentColor}' +
      '.abp-lv.F{color:var(--ink4)}' +
      '.abp-lv.A{color:var(--ink3)}' +
      '.abp-lv.S{color:var(--ink2)}' +
      '.abp-lv.SSS{color:var(--zhu)}' +
      // 推断级（无 [务级:] 标记，按 A 默认显示）：虚线边——一眼看出「这是默认不是声明」。
      // 原用 opacity:.62 降透明，改为虚线单独承载（透明度会拉低对比度）。
      '.abp-lv.inferred{border-style:dashed}' +
      '.abp-dutyws{font-size:var(--fs1);margin:3px 0 1px;line-height:1.4;color:var(--ink3)}' +
      // ── 项目池矩阵（P-b，t-0063）──
      '.abp-poolGroup{margin:2px 0 6px;padding-left:6px;border-left:2px solid var(--rule-2)}' +
      '.abp-poolHead{display:flex;align-items:baseline;gap:6px;cursor:pointer;' +
        'padding:2px 0;font-size:var(--fs2)}' +
      '.abp-poolHead:hover{color:var(--ink1)}' +
      '.abp-poolName{font-family:var(--ff-mono);font-size:var(--fs1);font-weight:600}' +
      '.abp-poolBody{margin-top:2px}' +
      // 池席行比朝堂表更密（5–6 行一屏），给徽标与文字之间留出可辨间距——
      // 2x 细节图实测「省审」徽与「空席」几乎粘连（A 期 A-01 目验发现）
      '.abp-poolBody .abp-row{gap:var(--s2);padding:4px var(--s1)}' +
      // 池席行里的级徽/提示徽：独立成块不与后续文字挤在一起
      '.abp-poolBody .abp-lv{margin-right:2px}' +
      // 甲4（绿色降噪）：状态色改由**圆点**承载，文字回墨阶。
      // 理由：彩色文字面积越大，朱的独占性越弱；「编制健康」早已是圆点+墨字，此处对齐同一语法。
      '.abp-okdot{display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--ok);' +
        'margin-right:5px;vertical-align:middle}' +
      '.abp-dot{display:inline-block;width:7px;height:7px;border-radius:50%;margin-right:var(--s1);' +
        'vertical-align:middle}' +
      '.abp-dot.active{background:var(--ink2)}.abp-dot.recent{background:var(--ink3)}' +
      '.abp-dot.idle{background:var(--ink4)}.abp-dot.never{background:var(--rule-2)}' +
      '.abp-words{font-size:var(--fs2);color:var(--ink2);line-height:1.45;max-width:340px;' +
        'overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;' +
        '-webkit-box-orient:vertical}' +
      '.abp-fold{display:flex;align-items:center;gap:6px;padding:6px var(--s1);font-size:var(--fs1);' +
        'color:var(--ink3);cursor:pointer;border-top:1px solid var(--rule);margin-top:var(--s1)}' +
      '.abp-fold:hover{color:var(--ink2)}' +
      '.abp-empty-cell{color:var(--ink4)}' +
      // 口径说明：B 期起原句全部进 title，正文只剩「口径」钩子——
      // 故它不该再占一整行（2x 目验发现两个字独霸一行、上下留大片空）。
      // 改为紧凑右对齐行内徽，视觉上依附于组头而非独立成分区。
      '.abp-note{font-size:var(--fs1);color:var(--ink3);margin:-6px 0 var(--s1);line-height:1.3;' +
        'display:flex;gap:6px;align-items:baseline;justify-content:flex-end}' +
        'display:flex;gap:6px;align-items:baseline}' +
      // 口径钩子：B 期起它是**唯一的常驻文字**（原句已进 title），故做成行内小徽，
      // 不再独占一行留下大片空白（2x 目验发现「口径」二字孤零零挂着）。
      '.abp-noteMore{text-decoration:underline;text-decoration-style:dotted;cursor:help;' +
        'flex:0 0 auto;color:var(--ink3);font-size:var(--fs1)}' +
      // V8 总线桥：心跳灯回墨阶（方案 §2.2 规矩①：红绿灯不是信号）
      '.abp-hb{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:6px;' +
        'vertical-align:middle}' +
      '.abp-hb.green{background:var(--ok)}' +
      '.abp-hb.amber{background:var(--warn)}' +
      '.abp-hb.red{background:var(--zhu)}' +
      '.abp-hb.unknown{background:var(--ink4)}' +
      '.abp-big{font-size:var(--fs3);font-weight:600;display:flex;align-items:center;gap:2px}' +
      '.abp-inj{display:flex;gap:var(--s2);align-items:baseline;padding:3px var(--s1);' +
        'border-radius:4px;font-size:var(--fs1)}' +
      '.abp-inj:hover{background:var(--card)}' +
      // ── 段标（E 期补 D 期欠账）──────────────────────────────────────────
      // D 期把 V8 五块「并」成三段，但只落了注释标记、没落段头——视觉上仍是五块平铺，
      // 读者还是得自己把六项拼成三问。承诺与画面不一致，属 D 期的欠账，收官期补齐。
      //
      // 层级安排：viewHead（视图名 · fs3 宋）> stage（段 · fs2 宋 + 等宽序号 + 上细线）
      //           > secHead（块 · fs2 黑 + 墨2）。三档全靠字号/字重/一条细线，不用颜色。
      // 序号用阿拉伯数字：等宽族是数据字族，且「一二三」在 fs1 上属中文承载小字（乙6 禁区）。
      '.abp-stage{display:flex;align-items:baseline;gap:var(--s2);margin:0 0 var(--s2);' +
        'padding-top:var(--s3);border-top:1px solid var(--rule)}' +
      '.abp-stage.first{padding-top:0;border-top:0}' +
      '.abp-stage .n{font-family:var(--ff-mono);font-size:var(--fs1);color:var(--ink3);flex:0 0 auto}' +
      '.abp-stage .t{font-family:var(--ff-serif);font-size:var(--fs2);font-weight:600;color:var(--ink2)}' +
      '.abp-warnLine{color:var(--zhu);font-size:var(--fs1);padding:2px 0}' +
      '.abp-copy{cursor:pointer}' +
      '.abp-copy:hover{text-decoration:underline;text-decoration-style:dotted}' +
      '.abp-filter{width:100%;box-sizing:border-box;margin:0 0 6px;padding:var(--s1) 7px;' +
        'border-radius:4px;border:1px solid var(--rule-2);background:var(--card);color:inherit;' +
        'font-size:var(--fs2);font-family:inherit;outline:none}' +
      '.abp-filter:focus{border-color:var(--ink3)}' +
      '.abp-filter::placeholder{color:var(--ink3)}' +
      '.abp-row:focus{outline:1px solid var(--ink3);outline-offset:-1px}' +
      // ── 响应式断点（E 期：680/420 → 760/520，且**改成中栏优先**）──────────
      //
      // 旧实现的问题不是"窄了难看"，是**优先级错了**：`flex-direction:column` 之后
      // DOM 顺序 左→中→右 原样落到竖直方向，中栏（案卷，唯一有活信息的）被夹在
      // 两个折收条之间——窄屏第一屏看到的是卷宗列表，正文要往下滚才见。
      //
      // 新口径：**卷宗与全局都折收，中栏拿到剩余全部高度**。
      // DOM 顺序不动（B 期守门用例要求 左→中→右，那是防结构错位的真红），
      // 只在窄屏用 order 把中栏提到最前——顺序断言测的是 DOM，视觉顺序由 media query 管。
      //
      // 760：三栏竖排，中栏 order 提前、拿满高度；左右压成两条可横向滚的紧凑带。
      '@media (max-width: 760px){' +
        '.abp-body{flex-direction:column}' +
        '.abp-left{flex:0 0 auto;order:2;max-height:84px;border-right:0;border-top:1px solid var(--rule);overflow:auto}' +
        '.abp-right{flex:0 0 auto;order:3;max-height:112px;border-left:0;border-top:1px solid var(--rule);overflow:auto}' +
        // 中栏优先：order:1 + 拿满剩余高度（min-height:0 是关键，否则内容撑破不滚）
        '.abp-mid{order:1;flex:1 1 auto;min-height:0}' +
        // 身份带在窄屏压一档：19px 卷名 + 右对齐统计在 400px 内会互相顶，
        // 统计簇允许换行到第二行，卷名保持单行省略
        '.abp-wsbar{flex-wrap:wrap;row-gap:2px;min-height:0;padding-top:var(--s1);padding-bottom:var(--s1)}' +
        '.abp-wsbar .n{font-size:var(--fs3)}' +
        // tab 条横滚：8 个视图在窄屏一行放不下，换行会让 tab 条吃掉半屏
        '.abp-tabs{flex-wrap:nowrap;overflow-x:auto;overflow-y:hidden;padding-top:var(--s1)}' +
        '.abp-tab{flex:0 0 auto}' +
      '}' +
      // 520：左右再压一档，把高度几乎全给中栏；顶栏 chip 允许换行（顶栏是全局态，可让位）
      '@media (max-width: 520px){' +
        '.abp-left{max-height:64px}' +
        '.abp-right{max-height:88px}' +
        '.abp-head{padding:var(--s1) var(--s2);gap:var(--s1)}' +
        '.abp-title{font-size:var(--fs2)}' +
        '.abp-pane{padding:var(--s1) var(--s2)}' +
        // 表格**不压扁，改成横滚**：席位表有 7 列，520px 里硬挤会把「状态」「最后动作」
        // 挤成逐字竖排（一列一个字），那比滚一下难读得多。
        // 案卷语法的取舍是"宁可滚，不许变形"——压扁会破坏列对齐，横滚至少保住表头与列一一对应。
        // .abp-pane 已是 overflow:auto，故给表格一个**大于容器**的 min-width 才能真的滚起来。
        '.abp-court{min-width:640px}' +
        // 单元格不折行：横滚已经处理了宽度，再让单元格折字就是双重受罪
        // （「最后动作」被拆成「最后动/作」两行，读起来像两列）。
        '.abp-court th,.abp-court td{white-space:nowrap}' +
      '}'

    // ── 小工具（纯函数，无 Hook）────────────────────────────────────────────
    function cls() {
      var out = []
      for (var i = 0; i < arguments.length; i++) if (arguments[i]) out.push(arguments[i])
      return out.join(' ')
    }

    /** 取路径末段作显示名（`d:/example-project` → `example-project`），完整路径放 title。 */
    function baseName(key) {
      var s = String(key || '').replace(/\\/g, '/').replace(/\/+$/, '')
      var parts = s.split('/').filter(Boolean)
      return parts.length ? parts[parts.length - 1] : s
    }

    /** 父级路径（`d:/a/b/c` → `d:/a/b`），用于副标题。 */
    function parentPath(key) {
      var s = String(key || '').replace(/\\/g, '/').replace(/\/+$/, '')
      var i = s.lastIndexOf('/')
      return i > 0 ? s.slice(0, i) : ''
    }

    function fmtTime(iso) {
      if (typeof iso !== 'string') return '-'
      var m = /T(\d{2}:\d{2}:\d{2})/.exec(iso)
      return m ? m[1] : iso
    }

    function fmtSecs(ms) {
      if (typeof ms !== 'number' || !isFinite(ms)) return '-'
      var s = Math.round(ms / 1000)
      if (Math.abs(s) < 90) return s + 's'
      return Math.round(s / 60) + 'min'
    }

    /** 本地时刻 HH:MM:SS（U7 刷新旁注用；入参是 ms 时间戳，非 ISO 串）。 */
    function fmtClock(ms) {
      if (typeof ms !== 'number' || !isFinite(ms)) return '-'
      var d = new Date(ms)
      function p2(n) { return (n < 10 ? '0' : '') + n }
      return p2(d.getHours()) + ':' + p2(d.getMinutes()) + ':' + p2(d.getSeconds())
    }

    /**
     * 块头（U14，12-11 UI 批）：块级区段的标题，与 group() 同构但低一档。
     *
     * 为什么要这个 helper：原先 21 处 secHead 有三种写法（裸字符串／裸节点／块头即数据），
     * 同一层级三种结构，改样式要改 21 处。这里统一成「.t 标题 + .s 补充」两槽：
     *   · title：字符串或节点（节点形如「✓ 健康」，需要语义色时传节点）
     *   · sub：补充信息（badge／计数／说明），可省
     *   · extra：除 title/sub 外的附加节点（少数块头把数据本身当标题，如 parent=xxx）
     *
     * **只归结构不改视觉**：字号/字体/间距全由 .abp-secHead 的 CSS 管，
     * 三层仍靠 fs3（卷页/组）→ fs2（块）分档；块级不画竖线不画下划线（不与组头抢戏）。
     * 放模块级（非某视图内）＝八个视图都能用，不必各自复制一份。
     */
    function secBlock(title, sub, extra) {
      return h('div', { className: 'abp-secHead' },
        h('span', { className: 't' }, title),
        sub ? h('span', { className: 's' }, sub) : null,
        extra || null)
    }

    /**
     * U7（t-0509 P2）：本轮是否该更新「最后刷新」时刻。
     *
     * 抽成纯函数是为了能**真测两臂**——否则这条判据只能靠源码字面钉住实现行，
     * 任何正确修法（改局部标志/ref/闭包捕获）都会把用例打红，反而阻碍修复。
     * 语义：本轮只要有一路取数失败（roundFailed），就不写时刻——
     * 界面此时仍显示上一轮的好数据，写时刻会让用户误判新鲜度。
     */
    function shouldStampSync(roundFailed) {
      return roundFailed !== true
    }

    /**
     * 距今多久（人读）。入参是**绝对时刻** ISO 串（服务端只下发 last_seen_at）。
     * 相对时间在前端现算——它本来就该随钟走，不该由服务端每轮重算下发
     * （那样内容每秒都不同，会击穿 useStable/memo 的内容比较）。
     */
    function fmtAgo(iso) {
      if (typeof iso !== 'string' || iso === '') return '从未'
      var ms = Date.parse(iso)
      if (!isFinite(ms)) return '从未'
      var s = Math.round((Date.now() - ms) / 1000)
      if (s < 0) s = 0
      if (s < 60) return s + ' 秒前'
      if (s < 3600) return Math.round(s / 60) + ' 分钟前'
      if (s < 86400) return Math.round(s / 3600) + ' 小时前'
      return Math.round(s / 86400) + ' 天前'
    }

    /**
     * 会话 id 短形式：`session-` 前缀保留 + 前 8 位。
     * 与 bridge.js shortSession 同款口径（两包各自实现，防跨包依赖）；
     * 池矩阵用它把 36 字符 uuid 压成可扫读的形状徽，全值挂 title。
     */
    function shortSession(sid) {
      if (typeof sid !== 'string' || sid === '') return '-'
      var m = /^session-([0-9a-fA-F-]+)$/.exec(sid)
      if (m) return 'session-' + m[1].slice(0, 8)
      // 非 session- 形状（如 zcode 的 sess_*）原样截短显示，不改判据——
      // 可路由与否由 snapshot.poolsView 的 routable 决定，这里只管排版
      return sid.length > 16 ? sid.slice(0, 14) + '…' : sid
    }

    // ── 渲染开销控制（v0.2.2）────────────────────────────────────────────────
    //
    // 为什么需要：面板每 2s 轮询，每次拿到 4 份全新 JSON 对象。React 的 setState
    // 只要引用变了就重渲染整棵子树——哪怕数据一字未改。实测后端每轮只花 25ms，
    // 卡顿全在浏览器侧：V7 朝堂 29 行 × 7 列 = 203 个单元格、V6 起居注最多 400 行，
    // 每 2s 全量重建一次。空闲时总线一秒都不动，界面却在空转。
    //
    // 两道闸：
    //   ① 内容没变 → 不 setState（保留旧引用，React 直接跳过）
    //   ② 视图组件用 React.memo + 浅比较，父组件重渲染时子视图不跟着重建

    /**
     * 深比较两个 JSON 值（仅用于轮询结果判重：数据是纯 JSON，无函数/循环引用）。
     * 对数组按序比、对对象按键集比。规模在几十 KB 级，每 2s 一次可接受。
     */
    function sameJson(a, b) {
      if (a === b) return true
      if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
      var aIsArr = Array.isArray(a)
      if (aIsArr !== Array.isArray(b)) return false
      if (aIsArr) {
        if (a.length !== b.length) return false
        for (var i = 0; i < a.length; i += 1) if (!sameJson(a[i], b[i])) return false
        return true
      }
      var ka = Object.keys(a)
      var kb = Object.keys(b)
      if (ka.length !== kb.length) return false
      for (var j = 0; j < ka.length; j += 1) {
        var k = ka[j]
        if (!Object.prototype.hasOwnProperty.call(b, k)) return false
        if (!sameJson(a[k], b[k])) return false
      }
      return true
    }

    /**
     * 内容相同则保留旧值（返回旧引用），不同才用新值。
     * 这是「不必要的重渲染」的唯一解——引用不变，React 的 bailout 才会生效。
     */
    function useStable(initial) {
      var st = React.useState(initial)
      var value = st[0]
      var setValue = st[1]
      var setStable = React.useCallback(function (next) {
        setValue(function (prev) {
          if (sameJson(prev, next)) return prev // 引用不变 → 不重渲染
          return next
        })
      }, [])
      return [value, setStable]
    }

    /**
     * 视图组件浅比较：只有真正影响渲染的 props 变了才重渲染。
     * 用于 V1–V7 各视图，避免父组件因任何 state 变化就重建整张表。
     */
    function memoView(render) {
      var memo = React.memo
      if (typeof memo !== 'function') return render // 老宿主无 memo：降级为普通组件
      return memo(render, function (prev, next) {
        return prev.snap === next.snap
          && prev.selected === next.selected
          && prev.court === next.court
          && prev.showForeign === next.showForeign
          && prev.showDormant === next.showDormant
          && prev.hiddenPools === next.hiddenPools
          && prev.courtIndex === next.courtIndex
          // U2 受控过滤词经父层下发（t-0506 P1）：漏比 query 时，安静时段 snap 引用不变
          //（useStable 判重）→ 比较器判「相等」→ React 跳过重渲染 → V6 过滤框输入被冻结，
          // 须等下次 snap 变化才一次性补上。onQueryChange 一并比：将来若改内联闭包，只比
          // query 会在「同词重复提交」时漏判。
          && prev.query === next.query
          && prev.onQueryChange === next.onQueryChange
          // U5 案 A（12-11 UI 批）：V1 的返回面包屑由这两个 prop 驱动——
          // 漏比则「从 V7 跳进来」后面包屑不出现（父层 state 变了但子树 bailout），
          // 与 U2 的 memo 漏 query 是同一类缺陷，故一并纳入。
          && prev.returnTab === next.returnTab
          && prev.onReturn === next.onReturn
          // U4（12-11 UI 批）：V7 的「N 区」角标依赖当前工作区——切区时必须重渲染，
          // 否则角标仍按旧区判断「含不含本区」。同属「受控 prop 漏比」家族（U2/U5 同源）。
          && prev.ws === next.ws
          // V8 只收 bridge 一个 prop（其余键对它是 undefined）：漏比 bridge ＝ 挂载后
          // 数据永不刷新，切走再切回才能看到新桥况。
          && prev.bridge === next.bridge
      })
    }

    /** 席位徽标（政事堂五席制）：大臣蓝、章京绿、访客橙、去职划线灰、未封灰。 */
    var ROLE_CLASS = {
      zhongshu: 'minister', canyi: 'minister',
      zhangjing: 'zhangjing',
      fangke: 'guest',
      quzhi: 'retired',
      unassigned: 'none'
    }
    function RoleTag(props) {
      var c = props.row
      var cls = ROLE_CLASS[c.role_id] || 'none'
      // 退役章京：加了 retired class（划线灰），并在 title 里说清「干完即散、可查不可用」
      if (c.role_id === 'zhangjing' && c.zj_retired) cls = 'retired'
      var tip = c.role_id === 'zhangjing' && c.zj_retired
        ? '章京已退役（名下任务全部终态）；仍在折叠区可查，不删'
        : (c.role_duty || '')
      return h('span', { className: 'abp-role ' + cls, title: tip },
        c.role_id === 'unassigned' ? '未封' : c.role_title)
    }

    /**
     * 委托级徽（v1.4 §6.5）：`[务级:F|A|S|SSS]`。
     *
     * 缺标记时后端已按 A 回填（`task_level='A'` 且 `task_level_explicit=false`），
     * 这里用虚线边＋降透明区分「声明」与「推断」——只显示 A 会让「忘写标记」
     * 与「有意按 A 办」看起来一模一样（参议 t-0031 意见 2 的原话：
     * 缺标记必须单独计入缺失数，不能静默洗成默认）。
     */
    function LevelBadge(props) {
      var lv = props.level || 'A'
      var inferred = props.explicit === false
      var tip = inferred
        ? '委托级：' + lv + '（无 [务级:] 标记，按默认 A 显示——已计入「级标记缺失数」）'
        : '委托级：' + lv + '（intent 带 [务级:' + lv + ']）'
      return h('span', { className: 'abp-lv ' + lv + (inferred ? ' inferred' : ''), title: tip }, lv)
    }

    /** 在册身份 + 官职的紧凑标签（任务树里用）。 */
    function whoLabel(agentId, courtIndex) {
      if (!agentId) return '-'
      if (agentId === 'system') return '系统'
      var c = courtIndex && courtIndex[agentId]
      if (!c) return agentId
      if (c.role_id === 'unassigned') return c.name || agentId
      return c.role_short + '·' + (c.name || agentId)
    }

    // ── 数据获取 ─────────────────────────────────────────────────────────────
    /**
     * ETag 缓存（B3/P1 补齐）：url → 上次响应的 ETag。
     *
     * ⚠️ 这是执行期发现的真缺陷（2026-11-16）：初版只在**响应侧**处理 304
     * （`if (r.status === 304) return {__notModified:true}`），但**从未在请求侧发
     * `If-None-Match`** —— 浏览器不会自动带它，所以服务端永远不会回 304，
     * ETag 优化在真机上等于零（只有我手工带 header 测时才绿）。
     * 现在补上请求侧：命中缓存则带 If-None-Match，304 时返回 __notModified 让调用方沿用旧数据。
     *
     * ⚠⚠ 第二个缺陷（2026-11-16 用户截图实证，与上一条同型）：
     * **ETag 缓存跨「面板实例」存活，而数据不跨。**
     *
     * 场景：面板打开（4 个端点拿到 ETag 并存入本表）→ 回到对话（面板卸载，
     * React state 全部销毁，但本表在闭包里**不受影响**）→ 再打开面板。
     * 此时新实例的 state 全是 null，却因为本表还留着旧 ETag 而发出 If-None-Match，
     * 服务端如答「内容未变」回 **304 → body 空 → getJsonIfChanged 判定「未变」→
     * 不 setState**。于是界面停在「请选择工作区 / 空树」，而 `/health` 因为
     * **故意不给 ETag**（探活要实时）反而是唯一能拿到 200 的端点——
     * 于是顶栏显示「总线 ok」，正文全空。这正是截图里的症状。
     *
     * 判据不是「有没有 ETag」，而是「**我本地到底有没有对应数据**」：
     * 缓存命中只代表「服务端说没变」，不代表「我手里有旧值可以沿用」。
     * 故每个条目连同一份 `has` 标记：调用方明确告知本地是否已有数据，
     * 只有 `has === true` 才允许发条件请求；否则必须发**无条件** GET 拿全量。
     *
     * @type {Object<string, {etag:string, has:boolean}>}
     */
    var ETAG_CACHE = {}

    /**
     * 是否允许发条件请求（`If-None-Match`）。
     *
     * **这是本轮修复的核心判据，抽成纯函数以便单测**——否则这条 bug 只能靠肉眼复查，
     * 而它恰恰是「肉眼看起来完全正确」的那一类（代码逻辑自洽，只是前提假设错了：
     * 假设「有 ETag 缓存」⇒「本地有数据」，面板重开后该假设不成立）。
     *
     * 两个条件必须同时满足：
     *   ① 调用方声明本地**确有**该 url 的数据（`hasLocalData`）；
     *   ② 缓存表里有该 url 的 ETag 条目。
     * 只看 ② 就会重开面板后空屏（304 但无数据可沿用）。
     *
     * @param {{etag:string, has:boolean}|undefined} cacheEntry
     * @param {boolean} hasLocalData
     * @returns {boolean}
     */
    function shouldSendConditional(cacheEntry, hasLocalData) {
      if (hasLocalData !== true) return false // 本地没数据 → 必须拿全量，无条件请求
      if (cacheEntry === undefined || cacheEntry === null) return false
      if (typeof cacheEntry.etag !== "string" || cacheEntry.etag === "") return false
      return cacheEntry.has === true
    }

    /**
     * 条件请求 + 「未变则不动 state」的封装（B3/P1 补齐）。
     *
     * 为什么需要这层：服务端回 304 时 body 为空，若调用方直接 setState(body) 就会把
     * 界面数据覆盖成 `{__notModified:true}`。故统一在**调用方**收口：
     * 未变 → 保持原 state 不动（React 不重渲染）；变了 → 才 set。
     *
     * `hasLocalData` 是本轮修复的关键参数：**只有本地真的持有上一份数据时**才允许
     * 走条件请求。面板重开后 state 为 null，必须强制走全量 GET，
     * 否则 304 会让界面永远空着（见 ETAG_CACHE 注释里的第二缺陷）。
     *
     * @param {string} url
     * @param {(body:object)=>void} onBody 仅在拿到真实新数据时调用
     * @param {(err:any)=>void} [onError]
     * @param {boolean} [hasLocalData] 本地是否已有该 url 的数据；缺省 false（保守：宁可多拉一次）
     */
    function getJsonIfChanged(url, onBody, onError, hasLocalData) {
      return getJson(url, hasLocalData === true)
        .then(function (body) {
          if (body && body.__notModified) return // 304：内容未变，不动 state（这正是省渲染的收益点）
          onBody(body)
        })
        .catch(function (e) {
          if (typeof onError === 'function') onError(e)
        })
    }

    /**
     * @param {string} url
     * @param {boolean} [useCache] 是否允许发条件请求（仅当本地已有数据）
     */
    function getJson(url, useCache) {
      var headers = { accept: 'application/json' }
      var cached = ETAG_CACHE[url]
      // 双闸门：既要有缓存条目，又要有**本地数据**。缺一即走全量。
      var conditional = shouldSendConditional(cached, useCache === true)
      if (conditional) headers['if-none-match'] = cached.etag
      return fetch(url, { headers: headers }).then(function (r) {
        // 304：内容未变，沿用上一次的数据（调用方据此跳过 setState）
        if (r.status === 304) {
          // 兜底：若服务端在**没收到** If-None-Match 的情况下回 304（代理/中间件常见），
          // 这里等于「没有数据也没有全量」。绝不把这种情况当成「未变」——
          // 那会让界面永久空白且无任何错误提示。改为抛错，走 onError 暴露出来。
          if (!conditional) {
            throw new Error('服务端在无 If-None-Match 时回 304（异常），无法取得数据')
          }
          return { __notModified: true }
        }
        var et = r.headers && r.headers.get ? r.headers.get('etag') : null
        if (et) ETAG_CACHE[url] = { etag: et, has: true }
        else delete ETAG_CACHE[url] // 该端点不给 ETag（如 /health）→ 不留残影
        return r.json().then(function (body) {
          if (!r.ok) throw new Error((body && body.error) || 'HTTP ' + r.status)
          return body
        })
      })
    }

    /**
     * B3/P1：任务详情按需拉取（`/task?ws=&id=`）。
     *
     * 为什么改成按需：intent 全文 + progress 自述 + owner_history 只在点开某任务时才需要，
     * 原先塞进 /snapshot 每 2 秒全量下发（tree 26KB / 一轮 69KB）。现在列表只带精简字段，
     * 详情在此单独取一次。
     */
    function useTaskDetail(apiBase, ws, taskId) {
      var st = React.useState(null) // { id, data, error }
      var state = st[0]
      var setState = st[1]
      React.useEffect(function () {
        if (!taskId || !ws) {
          setState(null)
          return
        }
        var alive = true
        setState(function (prev) {
          // 同一个任务已有数据就保留，避免闪烁
          return prev && prev.id === taskId ? prev : { id: taskId, data: null, error: null }
        })
        getJson(apiBase + '/task?ws=' + encodeURIComponent(ws) + '&id=' + encodeURIComponent(taskId))
          .then(function (body) {
            if (!alive) return
            if (body && body.__notModified) return
            setState({ id: taskId, data: body, error: null })
          })
          .catch(function (e) {
            if (!alive) return
            setState({ id: taskId, data: null, error: String(e && e.message ? e.message : e) })
          })
        return function () { alive = false }
      }, [apiBase, ws, taskId])
      return state && state.id === taskId ? state : null
    }

    // ── 组件 ────────────────────────────────────────────────────────────────

    function Chip(props) {
      return h('span', { className: 'abp-chip ' + (props.tone || ''), title: props.title || '' }, props.text)
    }

    /** 断言行：verdict 与 mode 分开着色——静音中的 RED 不染红（§5.3）。 */
    function AssertionRow(props) {
      var a = props.a
      var silent = a.mode === 'S1'
      var tone = a.verdict === 'GREEN' ? 'abp-green' : a.verdict === 'RED' ? (silent ? 'abp-dim' : 'abp-red') : 'abp-null'
      var icon = a.verdict === 'GREEN' ? '✓' : a.verdict === 'RED' ? '✗' : '–'
      return h(
        'div',
        { className: 'abp-sec' },
        secBlock(
          h('span', { className: tone }, icon + ' ' + a.id),
          // t-0519：第二参必须传数组，不能包一层无名 span——.s 的 flex gap 只作用于
          // **直接子项**，包一层 inline span 后 gap 打不进去（pill 会与名字贴住）。
          [
            h('span', null, a.name),
            silent ? h('span', { className: 'abp-pill-silent' }, '静音') : null,
            a.verdict === 'RED' && silent ? h('span', { className: 'abp-pill-red' }, '观察中') : null,
          ].filter(Boolean),
        ),
        h('div', { className: 'abp-dim', style: { fontSize: 'var(--fs2)', lineHeight: 1.45 } }, a.detail),
        a.offenders && a.offenders.length
          ? h('div', { className: 'abp-mono abp-dim', style: { fontSize: 'var(--fs1)', marginTop: '3px' } }, '违规：' + a.offenders.join(', '))
          : null,
      )
    }

    /** V7 值房牌位：政事堂五席都是谁 + 谁在干什么（未解析身份默认折叠）。 */
    function ViewCourtRaw(props) {
      // U1（12-11 UI 批）：需处置/注记条目点击展开解释——title 属性只有 hover，触屏读不到。
      // 展开态按 key 记一个；同刻只开一条（解释都是长文，全开会把区撑爆）。
      // Hook 必须在早退之前（court 未到时也要按同序调用）。
      var ex = React.useState(null)
      var expandedTodoKey = ex[0]
      var setExpandedTodoKey = ex[1]
      var court = props.court
      if (!court) return h('div', { className: 'abp-empty' }, '值房数据加载中…')
      var showForeign = props.showForeign
      var allRows = showForeign ? court.court : court.active
      var foreign = court.foreign || []
      // 值班／离场分离（本轮）：原实现把「未封且从未出现」的身份与真在册席位混在同一张表，
      // 实测 9 行里 5 行是 presence=never 的永久死行（56%）——它们不会变、也没信息量，
      // 却占着一半行高，这是"信息太乱"最直接的一条。
      //
      // ⚠ 判据不能用 in_roster：未封身份（bus-codex/bus-mcode/…）**也在** principals 名册里，
      //   in_roster 对它们照样是 true（实测踩过，第一版判据 5 行一行没折）。
      //   真正该收的是「**未封** 且 从未出现」——未封＝没官职（role_id==='unassigned'），
      //   有官职的席位即使久无动作也必须留在前排（那是编制事实，不是噪音）。
      // 不删：收进可展开的一行，点开仍可查（台账要能事后追）。
      var rows = []
      var dormant = []
      var archivedRows = []
      for (var ri = 0; ri < allRows.length; ri++) {
        var rr = allRows[ri]
        if (rr.archived === true) archivedRows.push(rr) // 左相 t-0126 R4：显式归档独立折叠——不混离场、绝不混外来代
        // U3（12-11 UI 批，左相检单：44 外来身份里 15 个「从未出现」仅有一条 agent.joined，
        // 与真章京同屏抢注意力）：判据从「未封(unassigned)＋never」扩到「外来组(foreign)＋never」——
        // 外来身份即使带推断官职，只要全史只有 joined、无任何动作，就收进离场二级折叠（不删，可展开可追）。
        // 有官职的在册席位维持原规则：即使久无动作也留前排（编制事实，不是噪音）。
        else if (rr.presence === 'never' && (rr.role_id === 'unassigned' || rr.group === 'foreign')) dormant.push(rr)
        else rows.push(rr)
      }
      // t-0506 P2（左相）：折叠条报数与展开实际可见数同口径——U3 把 never 外来身份挪进离场
      // 折叠后，foreign 全集不再等于「展开本组后看得见的数」；拆出可见数与归离场数分别报。
      // 已归档的走独立折叠条（有独立计数），不混报。
      var foreignVisible = 0
      var foreignInDormant = 0
      for (var fi = 0; fi < foreign.length; fi++) {
        var fr = foreign[fi]
        if (fr.archived === true) continue
        if (fr.presence === 'never' && (fr.role_id === 'unassigned' || fr.group === 'foreign')) { foreignInDormant += 1; continue }
        foreignVisible += 1
      }

      function presenceCell(c) {
        var cls = c.presence === 'system' ? 'never' : c.presence
        return h('span', null,
          h('span', { className: 'abp-dot ' + cls }),
          h('span', { style: { fontSize: 'var(--fs1)' } }, PRESENCE_TEXT[c.presence] || c.presence),
          c.match_by === 'agent_id' ? h('span', { className: 'abp-dim', style: { fontSize: 'var(--fs1)' } }, ' (id推断)') : null)
      }

      function holdCell(c) {
        if (!c.holding || !c.holding.length) return h('span', { className: 'abp-empty-cell' }, '—')
        return h('span', null, c.holding.map(function (x, i) {
          return h('span', { key: i, style: { marginRight: '4px' } },
            h('span', { className: 'abp-mono', style: { fontSize: 'var(--fs1)', cursor: 'pointer' }, onClick: function () { props.onSelect(x.task_id, 'V1') } }, x.task_id),
            h('span', { className: 'abp-badge' }, x.status))
        }))
      }

      /** 组头：一组内容的开端，靠左侧竖线建立层级（见 .abp-group CSS 注释）。 */
      function group(title, sub) {
        // sub 接受字符串或节点（丙9 要在组头塞「全局」小徽）
        return h('div', { className: 'abp-groupHead' },
          h('span', { className: 't' }, title),
          sub ? h('span', { className: 's' }, sub) : null)
      }
      /**
       * 「需处置」聚合（C 期核心，方案 §4.2④）。
       *
       * 改前：告警散在六处（纪律 pill、§3.4 chip、身份带朱色数字、外来代 warnLine、
       * 可路由红 pill、引文红字），读者要靠"扫全屏找红色"找问题。
       * 改后：**只在这一处**出现「要人动手的事」，其余地方一律不红。
       *
       * 设计纪律（三条）：
       *   ① **去重**：同一件事只出一条。纪律 D1/D2 各自一条；「不可路由」按条目数**汇总成一条**，
       *      不逐条铺（3 个席缺 session_id 是**一个问题**，不是三个）。
       *   ② **可执行**：每条说「发生了什么」，tip 里给「怎么办」。
       *   ③ **空则不渲染**：无告警时整区不出现（KEYuser 空态无假占位）。
       *
       * 为什么在这里算而不是后端算：它是**跨三处数据源**（discipline／duty／pool／diff／pollution）
       * 的展示层聚合，属"读同一个东西的另一种排列"，不是新事实。面板保持只读、零写盘。
       *
       * @returns {{key:string, title:string, tip:string}[]}
       */
      function buildTodo(courtObj, snapObj) {
        var out = []
        var ROUTABLE = /^session-[A-Za-z0-9._-]+$/

        // ① 纪律标记缺口（D1/D2… RED 项）——各项独立成条（不同规则要分别补）
        var disc = (snapObj && snapObj.discipline) || []
        for (var i = 0; i < disc.length; i += 1) {
          var d = disc[i]
          if (d.verdict !== 'RED') continue
          // 2026-11-20 收窄：只收**在途**缺口（open_offenders，derive 同批新增）——终态历史行的
          // intent/复核面台账 append-only 不可改写，欠账永远红＝报警疲劳；历史读数留纪律区。
          if (!d.open_offenders || !d.open_offenders.length) continue
          out.push({
            key: 'disc-' + d.id,
            title: d.id + ' ' + d.name + ' 在途 ' + d.open_offenders.length + ' 条缺标（' + d.detail + '）',
            tip: '章程「必写」条款检查：在途任务未过。处理：在对应 intent 或 plans/<slug>-decision.md 首行补标记；'
              + '终态历史行不可改写，欠账不追（读数仍留纪律区）。'
              + '\n涉及在途（全部 ' + d.open_offenders.length + ' 条，点任一单号跳任务树）：',
            // U8（12-11 UI 批）：原先 tip 只列「前 6」——超 6 条时读者拿不到全量，只能去台账 grep。
            // 数据源 open_offenders 本就是全量（snapshot-core.js:281），只是渲染截断；改为全量随行，
            // 由 todoItem 渲染成可点单号 chips（落点 V1 任务树）。
            tasks: d.open_offenders.slice(),
          })
        }

        // ② 当值条目不可路由（桥叫不醒）——**按条目数汇总成一条**，不逐条铺
        var duty = courtObj && courtObj.duty
        if (duty) {
          var entries = duty.source === 'p1' ? (duty.p1 && duty.p1.entries) || []
            : duty.source === 'p2' ? (duty.p2 && duty.p2.entries) || [] : []
          var badNames = []
          for (var j = 0; j < entries.length; j += 1) {
            var sid = typeof entries[j].session_id === 'string' ? entries[j].session_id.trim() : ''
            // 三宿主形状注册表判据（2026-11-20 假警报勘定）：sess_/session_ 形状走各自宿主通道，
            // 不是「不可路由」。真报警面＝无 session_id（死条目，谁也叫不醒）或形状不属于
            // 任何宿主（routable_any === false）。routable_any 缺席（旧载荷）时回落 dsh 形状正则。
            var okAny = typeof entries[j].routable_any === 'boolean' ? entries[j].routable_any : null
            if (sid === '' || okAny === false || (okAny === null && !ROUTABLE.test(sid))) badNames.push(entries[j].seat || entries[j].tag || '?')
          }
          if (badNames.length) {
            out.push({
              key: 'duty-route',
              title: '当值 ' + badNames.length + ' 条不可投递（无宿主通道）',
              tip: '判据＝三宿主形状注册表：dsh session- 走本桥；zcode sess_ 走 zcode 面板/hook；'
                + 'kimi session_ 走 kimi hook。这些条目 session_id 缺失或形状不属任何宿主——'
                + '派给它们没有任何通道能叫醒。处理：该会话重新 bus_checkin 点卯（显式传 session_id）。'
                + '\n涉及席位：' + badNames.join('、'),
            })
          }
        }

        // ③ 池席不可路由（同口径）
        var pools = (courtObj && courtObj.pools) || []
        var poolBad = []
        for (var k = 0; k < pools.length; k += 1) {
          var occ = pools[k].occupancy || []
          for (var q = 0; q < occ.length; q += 1) {
            var psid = typeof occ[q].session_id === 'string' ? occ[q].session_id.trim() : ''
            var pokAny = typeof occ[q].routable_any === 'boolean' ? occ[q].routable_any : null
            if (psid === '' || pokAny === false || (pokAny === null && !ROUTABLE.test(psid))) {
              poolBad.push((pools[k].short || pools[k].workspace_key) + '·' + occ[q].seat)
            }
          }
        }
        if (poolBad.length) {
          out.push({
            key: 'pool-route',
            title: '池席 ' + poolBad.length + ' 条不可投递（无宿主通道）',
            tip: '判据＝三宿主形状注册表（同「当值」卡）：session_id 缺失或形状不属任何宿主，'
              + '没有任何通道能叫醒。处理：重新点池席并自报 session_id。'
              + '\n涉及：' + poolBad.join('、'),
          })
        }

        // ④ 外名册身份行写入（R-A7）——近窗新鲜入侵才是处置项（检单勘正：主流成因＝自测脚本
        // 「隔离 home＋真仓 workspace」注入，非外部实例；dup 与 ghost 成因不同勿混讲）
        var pr = snapObj && snapObj.pollution
        if (pr && pr.ghost_count) {
          // 近窗分级（12-09 晚 DSH 插件批）：只有**24h 内**的 ghost 才是「新鲜入侵」进红区；
          // 历史测试身份残留（append-only 永远在账）降为注记——每次开面板红同一批数字＝报警疲劳。
          // P2-2（左相检单）：直接用装配层 ghost_stale，前端不重算（缺字段旧载荷回落兼容一行）。
          var ghostRecent = pr.ghost_recent != null ? pr.ghost_recent : pr.ghost_count
          var ghostStale = pr.ghost_stale != null ? pr.ghost_stale : pr.ghost_count - ghostRecent
          if (ghostRecent > 0) {
            out.push({
              key: 'pollution',
              title: '外来代写入 ' + pr.ghost_count + ' 行（24h 内 ' + ghostRecent + '）',
              tip: '这些事件的 agent_id 不在本机名册（principals.issued[]）。常见来源＝用「隔离 home＋真仓'
                + 'workspace」跑的自测脚本（冒烟/验收，tools/smoke-fresh-install.mjs 已修为双隔离）与本机'
                + '手工试卯；「另一个 AGENT_BUS_HOME 常驻实例并发写」只是可能性之一（本仓已实证主流成因'
                + '全部为自测注入，非外部实例——行数读数随台账漂移，判据不依赖具体数值）。'
                + '\n与 event_id 重复（dup_event_ids）成因不同勿混谈：dup 才涉及重放折叠，本批 ghost 行不折叠。'
                + '\n近窗（24h）' + ghostRecent + ' 行＝新鲜入侵需处置；其余 ' + ghostStale + ' 行为历史残留（见下方注记）。'
                + '本面板只读，不清理、不阻断（append-only 是铁律）。'
                + (pr.ghost_agents && pr.ghost_agents.length
                    ? '\n涉及身份 ' + pr.ghost_agents.length + ' 个：' + pr.ghost_agents.slice(0, 8).join('、') + ' 等'
                    : ''),
              // U2（12-11 UI 批）：身份全量随行——展开区渲染为可点 chips（→ 起居注过滤），
              // 不再受「截 8 个字面量」限制（U2 原痛点）。
              ghosts: (pr.ghost_agents || []).slice(),
            })
          } else {
            out.push({
              key: 'pollution-stale',
              sev: 'note',
              title: '历史外名册身份残留 ' + pr.ghost_count + ' 行（近窗零新增）',
              tip: 'agent_id 不在本机名册的历史行（自测脚本注入与手工试卯遗留，append-only 不可清理）。'
                + '近窗 24h 零新增＝无新鲜入侵，仅为账面事实陈述，无需处置。'
                + (pr.ghost_agents && pr.ghost_agents.length
                    ? '\n涉及身份 ' + pr.ghost_agents.length + ' 个：' + pr.ghost_agents.slice(0, 8).join('、') + ' 等'
                    : ''),
              // U2（12-11 UI 批）：身份全量随行（同 pollution 卡），展开区可点 chips。
              ghosts: (pr.ghost_agents || []).slice(),
            })
          }
        }

        // ⑤ 磁盘 vs 内存丢行（§3.4）——与 pollution **分开**（成因不同，处置不同）。
        // 12-09 晚降级为注记：tip 自证「已知缺陷、非面板丢、非 IDE 未连接」＝无需处置的
        // 已知限制，放红区每次都红同一行＝报警疲劳（与 pollution-stale 同批）。
        var df = snapObj && snapObj.diff
        if (df && df.dropped) {
          out.push({
            key: 'dropped',
            sev: 'note',
            title: '磁盘 vs 内存差 ' + df.dropped + ' 行（§3.4 已知，磁盘为准）',
            tip: '磁盘为准；总线重放去重丢行（§3.4 缺陷），不是面板丢的，也不是该 IDE 未连接。已知限制，无需处置。'
              + '\n行数：磁盘 ' + df.disk_rows + ' / 内存 ' + df.mem_rows,
          })
        }

        // ⑥ 坏行 / 残留
        if (snapObj && snapObj.skipped_lines) {
          out.push({
            key: 'skip',
            title: '台账坏行 ' + snapObj.skipped_lines + ' 条',
            tip: 'events.jsonl 有无法解析的行（末尾截断或写坏）。总线重放已容忍，未丢失其它行。',
          })
        }
        if (snapObj && snapObj.residue && snapObj.residue.length) {
          out.push({
            key: 'residue',
            title: '残留 ' + snapObj.residue.length + ' 项',
            tip: '台账残留异常项：\n' + snapObj.residue.join('\n'),
          })
        }

        // ⑦ 编制清单异常（读不到/校验失败）
        var sh = courtObj && courtObj.seats
        if (sh && sh.state !== 'ok') {
          out.push({
            key: 'seats',
            title: '编制清单不可用（' + (sh.label || sh.state) + '）',
            tip: 'seats.json 缺失或校验失败 → 界面显示「编制未知」而不回落硬编码旧表。'
              + '处理：检查 ~/.agent-bus/seats.json。'
              + (sh.failed && sh.failed.length ? '\n校验失败规则：' + sh.failed.join('、') : ''),
          })
        }

        return out
      }

      /**
       * U1/U2（12-11 UI 批）：「需处置」/「注记」单条渲染。
       *   · 点击整行展开/收起解释（title 属性保留作桌面 hover 兜底，不再作唯一通道）；
       *   · 展开区内 ghosts[]（污染身份）逐个渲染为 chips，点击跳 V6 起居注并按该身份过滤；
       *   · toggle 标记用墨阶符号（▸/▾），不占朱——朱的稀缺性留给区级锚。
       */
      function todoItem(t, isNote) {
        var open = expandedTodoKey === t.key
        var toggle = function (ev) {
          if (ev && ev.stopPropagation) ev.stopPropagation()
          setExpandedTodoKey(open ? null : t.key)
        }
        var headStyle = isNote
          ? { cursor: 'pointer', fontSize: 'var(--fs1)', lineHeight: 1.6 }
          : { cursor: 'pointer' }
        var head = h('div', {
          key: t.key,
          className: isNote ? 'abp-dim' : 'abp-todoRow',
          title: t.tip,
          style: headStyle,
          onClick: toggle,
        },
          isNote ? null : h('span', { className: 'abp-todoBar' }),
          h('span', { className: 'abp-todoText' }, (isNote ? '· ' : '') + t.title),
          h('span', { className: 'abp-todoToggle' }, open ? '▾' : '▸'))
        var body = []
        if (open) {
          body.push(h('div', { key: 'tip', className: 'abp-todoTip' }, t.tip))
          if (t.ghosts && t.ghosts.length) {
            body.push(h('div', { key: 'ghosts', className: 'abp-ghostIds' }, t.ghosts.map(function (g) {
              return h('span', {
                key: g,
                className: 'abp-ghostId',
                title: '点击：跳到起居注并按该身份过滤',
                onClick: function (ev) {
                  if (ev && ev.stopPropagation) ev.stopPropagation()
                  if (typeof props.onFilterChronicle === 'function') props.onFilterChronicle(g)
                },
              }, g)
            })))
          }
          // U8（12-11 UI 批）：缺口卡的在途单号全量渲染为可点 chips，点击跳 V1 任务树并选中该单。
          // 与 ghosts 同一套视觉语法（abp-ghostId），但落点不同：ghosts→V6 起居注过滤，tasks→V1。
          if (t.tasks && t.tasks.length) {
            body.push(h('div', { key: 'tasks', className: 'abp-ghostIds' }, t.tasks.map(function (tid) {
              return h('span', {
                key: tid,
                className: 'abp-ghostId',
                title: '点击：跳到任务树并选中 ' + tid,
                onClick: function (ev) {
                  if (ev && ev.stopPropagation) ev.stopPropagation()
                  if (typeof props.onSelect === 'function') props.onSelect(tid, 'V1')
                },
              }, tid)
            })))
          }
        }
        return h('div', { key: t.key }, head, body)
      }

      return h('div', null,
        // ══ 组一：需处置（C 期核心，方案 §4.2④）══════════════════════════════
        // 全屏**唯一**有朱色的地方。其余地方一律不红——六处告警散点收拢到这里。
        // 空则整区不渲染（KEYuser 空态无假占位，方案 §4.3「空区不占位」）。
        // sev 分档（12-09 晚 DSH 插件批）：sev:'note'＝账面事实陈述（历史残留/已知限制），
        // 不进朱区——挪到本组尾部灰字「注记」；朱区只留真正需要动手的项。
        (function () {
          var todo = buildTodo(court, props.snap)
          var red = todo.filter(function (t) { return t.sev !== 'note' })
          var notes = todo.filter(function (t) { return t.sev === 'note' })
          if (!todo.length) return null
          return h('div', { className: 'abp-group abp-todo' },
            // U11（12-11 UI 批）：红区为空时**不渲染需处置组头**（不摆空壳，旧语义保留——
            // 「全注记时不出需处置组头」是既有验收锚），改在注记组头上点明「无待办」，
            // 这样读者知道「没有需处置项」是结论而非漏渲染。
            red.length ? group('需处置', red.length + ' 项') : null,
            red.map(function (t) {
              return todoItem(t, false)
            }),
            notes.length ? h('div', { className: 'abp-secHead', style: { marginTop: red.length ? '8px' : '0' } },
              h('span', { className: 't' }, '注记'),
              // t-0514 P1-②：`.s` 内保留原 marginLeft:6px——父提交这里是「flex gap 6 + marginLeft 6 = 12px」，
              // 归结构时若丢掉 marginLeft 会收紧到 6px（左相实弹量出）。结构归一不该带视觉变化。
              h('span', { className: 's' }, h('span', { className: 'abp-dim', style: { fontWeight: 400, marginLeft: '6px' } },
                notes.length + ' 项·账面事实' + (red.length ? '，无需处置' : '（当前无待办）')))) : null,
            notes.map(function (t) {
              return todoItem(t, true)
            }))
        })(),

        // ══ 组二：当值（C 期：编制/当值/席位/项目池合为一组）══════════════
        // 这一组回答「政事堂谁在编、谁当值」——都是**制度事实**，不随任务变化。
        h('div', { className: 'abp-group' },
          // 丙9 后半：加「全局」小徽——席位/编制是**本机全局事实**但住在中栏，
          // 不标注的话，KEYuser 空态看席位表会以为"切了没变"。
          // 采用比建议单更轻的方案：徽与副标题同一行内联（不新起一行、不加底色块），
          // 靠 ink3 描边小字标记，视觉重量远低于一个 badge 块。
          group('当值', h('span', null,
            h('span', { className: 'abp-globalTag', title: '席位与编制是本机全局事实，不随工作区切换而变' }, '全局'),
            ' · 本卷 seats.json V0–V10')),
          // ── 编制健康灯（M-A / t-0025）──
          // 清单缺失/损坏/校验失败 → 「编制未知」，**绝不回落硬编码旧表**（提案 §6 第 7 条）。
          // 这一块永远显示，哪怕编制正常——「校验跑过了」本身就是需要被看见的事实。
          (function () {
            var sh = court.seats
            if (!sh) return null
            var toneCls = sh.tone === 'green' ? 'abp-hb green' : sh.tone === 'amber' ? 'abp-hb amber' : 'abp-hb red'
            var textCls = sh.tone === 'green' ? 'abp-green' : sh.tone === 'amber' ? '' : 'abp-red'
            return h('div', { className: 'abp-sec', style: { marginBottom: '6px' } },
              h('div', { className: 'abp-big' },
                h('span', { className: toneCls }),
                h('span', { className: textCls }, sh.label),
                h('span', { className: 'abp-dim', style: { fontSize: 'var(--fs2)', fontWeight: 400, marginLeft: '4px' } },
                  sh.state === 'ok'
                    ? '（' + sh.counts.seats + ' 席在册' + (sh.counts.vacated ? '，去职 ' + sh.counts.vacated : '') + '）'
                    : '（清单不可用，席位不作数）')),
              // C 期（方案 §4.2④）：这两条原本是朱色 warnLine，现降为墨阶说明——
              // 「需处置」区已把它们聚合为一条（编制清单不可用）。此处只留事实陈述，不再抢朱色。
              sh.skipped && sh.skipped.length
                ? h('div', { className: 'abp-dim', style: { fontSize: 'var(--fs1)', lineHeight: 1.5 } },
                    sh.skipped.join('、') + ' 未验：名册文件读不到。「无法验证」不等于「验证失败」，故未判非法。')
                : null,
              sh.failed && sh.failed.length
                ? h('div', { className: 'abp-dim', style: { fontSize: 'var(--fs2)', lineHeight: 1.5 } }, '校验失败规则：' + sh.failed.join('、') + '（详见 seats.json 的 _check_rules）')
                : null,
              sh.state === 'ok'
                ? null
                : h('div', { className: 'abp-dim', style: { fontSize: 'var(--fs1)', marginTop: '3px', lineHeight: 1.5 } },
                    '编制未知时**不显示席位**——回落硬编码旧表会静默使用过期数据，比空白更危险。请检查 ~/.agent-bus/seats.json。'),
            )
          })(),
          // ── M3/B5：当值占用（双轨标注，防显示过期当值 R12）──
          (function () {
            var duty = court.duty
            if (!duty) return null
            var entries = duty.source === 'p1' ? duty.p1.entries : duty.source === 'p2' ? duty.p2.entries : []
            var srcLabel = duty.source === 'p1' ? 'P1 文件态 on-duty.json' : duty.source === 'p2' ? 'P2 server duty.json' : '无'
            return h('div', { className: 'abp-sec', style: { marginBottom: '0' } },
              secBlock('当值明细', h('span', { className: 'abp-badge' }, '数据源：' + srcLabel),
                entries.length ? null : h('span', { className: 'abp-dim', style: { fontWeight: 400 } }, '（空）')),
              h('div', { className: 'abp-dim', style: { fontSize: 'var(--fs1)', marginBottom: '3px', lineHeight: 1.5 } }, duty.note),
              entries.length
                ? (function () {
                    // workspace 分组（当值×工作区维度提案 §4 渲染层；数据层零改动——normEntries 引用透传，
                    // workspace/acting 字段自动可见，t-0036 意见 3）：条目按归一化 workspace key 分组显示，
                    // 多工作区同席并存全部可见；无 workspace 的旧条目归「未标工作区」组，不静默漏显示。
                    var groups = []
                    var byKey = {}
                    for (var gi = 0; gi < entries.length; gi++) {
                      var ent = entries[gi]
                      var raw = typeof ent.workspace === 'string' && ent.workspace.trim() !== '' ? ent.workspace.trim() : ''
                      // 分组 key 与 reader.normalizeKey / server normalizeWorkspaceRoot 同口径：正斜杠＋小写＋去尾斜杠，
                      // 禁止原始字符串相等（大小写/分隔符/尾斜杠漂移会把同一工作区分成两组）
                      var gkey = raw.replace(/\\/g, '/').toLowerCase()
                      while (gkey.length > 3 && gkey.charAt(gkey.length - 1) === '/') gkey = gkey.slice(0, -1)
                      if (!(gkey in byKey)) { byKey[gkey] = []; groups.push({ raw: raw, rows: byKey[gkey] }) }
                      byKey[gkey].push(ent)
                    }
                    return h('div', null, groups.map(function (g, gi2) {
                      return h('div', { key: gi2 },
                        // 组标签：末两级目录短显示，全路径挂 title（.abp-dutyws 无色值，只做排版钩子）
                        h('div', { className: 'abp-dutyws abp-dim', title: g.raw || '' },
                          g.raw !== ''
                            ? g.raw.split('/').filter(Boolean).slice(-2).join('/')
                            : '（未标工作区·旧条目）'),
                        g.rows.map(function (d, i) {
                          // 可路由判据（提案 §3.1 硬约束 1＋2026-11-20 三宿主勘定）：routable_any
                          // 来自 reader 三形状注册表——zcode/kimi 形状是「各自宿主通道」非「不可路由」
                          var sid = typeof d.session_id === 'string' ? d.session_id.trim() : ''
                          var okAny = typeof d.routable_any === 'boolean' ? d.routable_any : (sid !== '' ? true : false)
                          var hasSid = sid !== ''
                          // 代当判据（提案 §2.2 案 a，t-0036 意见 3/待审点①）：严格 === true，
                          // 防写字符串 "true" 被 truthy 当真——面板与 server 双侧同口径
                          var acting = d.acting === true
                          return h('div', { key: i, className: 'abp-row', style: { cursor: 'default', alignItems: 'baseline' } },
                            h('span', { className: 'abp-role minister' }, d.seat),
                            acting
                              ? h('span', {
                                  className: 'abp-lv inferred',
                                  title: '代当：席位封号非当值人本座，经显式 acting:true 声明（条目记 agent_id=调用方＋acting=true，审计可查）。代当是例外口径非默认',
                                }, '代')
                              : null,
                            h(CopyText, { text: d.tag, title: '当值 tag' }),
                            h('span', { className: 'abp-dim', style: { fontSize: 'var(--fs1)' } }, d.agent_id || '-'),
                            hasSid && okAny
                              ? h('span', { className: 'abp-dim', style: { fontSize: 'var(--fs1)' } },
                                h('span', { className: 'abp-okdot' }), '可路由')
                              : hasSid
                                ? h('span', { className: 'abp-dim', title: '形状不属任何宿主通道（dsh/zcode/kimi）——没有任何通道能叫醒', style: { fontSize: 'var(--fs2)' } }, '形状异常 · 无通道')
                                : h('span', { className: 'abp-dim', title: '无 session_id＝死条目，谁也叫不醒（已列入「需处置」）', style: { fontSize: 'var(--fs2)' } }, '无 session_id · 桥跳过'))
                        }))
                    }))
                  })()
                : null,
            )
          })(),

        // ── 当值·席位（C 期并入「当值」组：方案 §4.3 只有五档，席位属「谁在当值」）──
        // 这一组回答「谁在干什么」——**唯一随工作区变化的组**（last_words 来自本区台账）。
          h('div', { className: 'abp-sec' },
            secBlock('席位', h('span', { className: 'abp-badge' }, rows.length + ' 在岗' + (dormant.length ? ' · ' + dormant.length + ' 离场' : '') + (archivedRows.length ? ' · ' + archivedRows.length + ' 已归档' : ''))),
          // 口径说明收成一行可展开提示：原实现是一整段 3 行小字常驻在表上方，
          // 口径说明降为 title（方案 §五 硬纪律：说明不是正文，正文只留结论）。
          // 原文「席位来自 seats.json（V0–V10）· 章京由 [章京:] 标记派生 · 在线为推断」整句移进 title——
          // 信息一个字节都没丢，只是不再抢占视觉优先级（它原本是常驻小字，每次都要先扫过）。
          h('div', { className: 'abp-note' },
            h('span', {
              className: 'abp-noteMore',
              title: '席位与封号来自全局清单 seats.json（校验 V0–V10）；章京由台账 [章京:<slug>] 标记派生、不入清单。在线状态由「最后一条事件距今」推断，总线本身不提供 per-agent 在线状态。',
            }, '口径')),
          h('table', { className: 'abp-court' },
            h('thead', null, h('tr', null,
              h('th', { style: { width: '74px' } }, '席位'),
              h('th', { style: { width: '120px' } }, '封号 / 身份'),
              h('th', { style: { width: '64px' } }, 'IDE'),
              h('th', { style: { width: '92px' } }, '状态'),
              h('th', { style: { width: '78px' } }, '最后动作'),
              h('th', { style: { width: '130px' } }, '持有任务'),
              h('th', null, '最近一句（progress 自述）'),
            )),
            h('tbody', null, rows.map(function (c) {
              return h('tr', { key: c.agent_id || c.name },
                h('td', null, h(RoleTag, { row: c })),
                h('td', null,
                  h('div', { className: 'abp-mono', style: { fontSize: 'var(--fs2)' } }, c.name || c.agent_id),
                  c.name ? h('div', { className: 'abp-dim abp-mono', style: { fontSize: 'var(--fs1)' } }, c.agent_id) : null),
                h('td', { className: 'abp-dim', style: { fontSize: 'var(--fs1)' } }, c.ide || '-',
                  // U4（12-11 UI 批）：行级工作区角标——该身份有业务事件的工作区数。
                  // 只在 >1 区或「不含当前工作区」时出角标（1 区且就是本区＝无需标注，省视觉噪音）。
                  // 用墨阶淡色，不占朱（它不是需处置信号）。
                  (function () {
                    var keys = c.ws_keys || []
                    if (!keys.length) return null
                    var cur = props.ws
                    var inCur = cur ? keys.indexOf(cur) >= 0 : false
                    if (keys.length === 1 && inCur) return null
                    var names = keys.map(function (k) { return k.replace(/^.*\//, '') })
                    return h('span', {
                      className: cls('abp-wsMark', !inCur && 'away'),
                      title: '该身份有动作的工作区（' + keys.length + ' 个）：\n' + names.join('\n')
                        + (inCur ? '\n（含当前工作区）' : '\n（均非当前工作区——这行的动作发生在别处）'),
                    }, keys.length + '区')
                  })()),
                h('td', null, presenceCell(c)),
                h('td', { className: 'abp-dim', style: { fontSize: 'var(--fs1)' } }, fmtAgo(c.last_seen_at)),
                h('td', null, holdCell(c)),
                h('td', null, c.last_words
                  ? h('div', { className: 'abp-words', title: c.last_words.summary },
                      c.last_words.summary,
                      h('span', { className: 'abp-dim', style: { fontSize: 'var(--fs1)' } }, ' · ' + (c.last_words.task_id || '-')))
                  : h('span', { className: 'abp-empty-cell' }, '—')),
              )
            }))),
          // 从未出现过的未封身份：收成一行（原实现混在表里占掉一半行高）
          dormant.length
            ? h('div', { className: 'abp-fold', onClick: function () { props.onToggleDormant && props.onToggleDormant(!props.showDormant) } },
                h('span', null, props.showDormant ? '▾' : '▸'),
                h('span', null, dormant.length + ' 个从未出现（未封/外来身份，不影响编制）'),
                h('span', { className: 'abp-dim' }, props.showDormant ? '点击收起' : '点击展开'))
            : null,
          props.showDormant && dormant.length
            ? h('div', null, dormant.map(function (c) {
                return h('div', { key: c.agent_id || c.name, className: 'abp-row', style: { cursor: 'default', alignItems: 'baseline' } },
                  h(RoleTag, { row: c }),
                  h('span', { className: 'abp-mono', style: { fontSize: 'var(--fs1)' } }, c.name || c.agent_id),
                  h('span', { className: 'abp-dim', style: { fontSize: 'var(--fs1)' } }, c.ide || '-'),
                  h('span', { className: 'abp-dim', style: { fontSize: 'var(--fs2)', marginLeft: 'auto' } }, '从未出现'))
              }))
            : null,
          // 显式归档（左相 t-0126 R4）：独立折叠条——语义与「离场」不同（离场=未封且从未出现的
          // 启发式收拢；已归档=名册上的显式声明，出身与历史都保留）。展开复用 showDormant 开关：
          // 一个开关管「默认收起」的两组折叠面，不新增 prop（勿舍本逐末）。
          archivedRows.length
            ? h('div', { className: 'abp-fold', onClick: function () { props.onToggleDormant && props.onToggleDormant(!props.showDormant) } },
                h('span', null, props.showDormant ? '▾' : '▸'),
                h('span', null, archivedRows.length + ' 个已归档（显式标记）'),
                h('span', { className: 'abp-dim' }, props.showDormant ? '点击收起' : '点击展开'))
            : null,
          props.showDormant && archivedRows.length
            ? h('div', null, archivedRows.map(function (c) {
                return h('div', { key: c.agent_id || c.name, className: 'abp-row', style: { cursor: 'default', alignItems: 'baseline' } },
                  h(RoleTag, { row: c }),
                  h('span', { className: 'abp-mono', style: { fontSize: 'var(--fs1)' } }, c.name || c.agent_id),
                  h('span', { className: 'abp-dim', style: { fontSize: 'var(--fs1)' } }, c.ide || '-'),
                  h('span', { className: 'abp-dim', style: { fontSize: 'var(--fs2)', marginLeft: 'auto' } }, '已归档'))
              }))
            : null,
          foreignVisible
            ? h('div', { className: 'abp-fold', onClick: function () { props.onToggleForeign(!showForeign) } },
                h('span', null, showForeign ? '▾' : '▸'),
                h('span', null, '折叠 ' + foreignVisible + ' 个（退役章京 + 未解析身份／外来代；R-A7）'
                  + (foreignInDormant ? '；另有 ' + foreignInDormant + ' 个从未出现已归离场' : '')),
                h('span', { className: 'abp-dim' }, showForeign ? '点击收起' : '点击展开'))
            : null,
        ),

        // ══ 组二·半：项目池矩阵（P-b，t-0063）════════════════════════════════
        // 这一组回答「各项目分堂的身份编制是谁、哪席空着」——与「全局朝堂谁在编」不同层：
        // 全局席解身份与复核资格，池席是**项目编制**（每项目一套，默认 5 席，t-0043 (c) 案）。
        //
        // 数据源：server bus_seats.pools（面板侧读 identity-pools/*.json，同一物理来源——
        // 面板零 token 不发 MCP 调用，§6.2/§6.3）。没有池＝整组不渲染，不摆空壳。
        //
        // 为什么未占席也出行：点开折叠组就该看到全编制；只列占用者会让人误读「5 席池只有 1 席」。
        (function () {
          var pools = court.pools || []
          if (!pools.length) return null
          return h('div', { className: 'abp-sec abp-pool' },
            secBlock('项目池', h('span', { className: 'abp-badge' }, pools.length + ' 个分堂 · 池席按项目绑定')),
            // 口径说明降为 title（方案 §五 硬纪律），信息全保留
            h('div', { className: 'abp-note' },
              h('span', {
                className: 'abp-noteMore',
                title: '池席 as_tag 即席名，只在所属项目内可认领（t-0060 §四 乙案）。项目身份池：每项目一套身份编制（默认 5 席）。点卯三参齐传 bus_checkin(seat:\"池〈席名〉\", workspace, session_id)；池席不进 duty.json，占用落 identity-pools 池文件。池参议只做项目内自查/组织复核，不构成跨源 L1 独立复核（省审）。',
              }, '口径')),
            pools.map(function (p, pi) {
              // 折叠状态：本组件无 state（memo 化，见 ViewCourt 包装注释）——用 props 透传的
              // showPool 集合控制；未提供时默认全展开（池数量通常个位数，展开比藏起来更有用）。
              var open = !props.hiddenPools || props.hiddenPools.indexOf(p.workspace_key) === -1
              return h('div', { key: pi, className: 'abp-poolGroup' },
                h('div', {
                  className: 'abp-poolHead',
                  onClick: function () { props.onTogglePool && props.onTogglePool(p.workspace_key) },
                },
                  h('span', null, open ? '▾' : '▸'),
                  h('span', { className: 'abp-poolName', title: p.workspace_key }, p.short || p.workspace_key),
                  h('span', { className: 'abp-dim', style: { fontSize: 'var(--fs1)' } },
                    p.occupied + '/' + p.seats + ' 席占用'),
                  p.occupied === 0 ? h('span', { className: 'abp-dim', style: { fontSize: 'var(--fs1)' } }, '· 全空') : null),
                open
                  ? h('div', { className: 'abp-poolBody' }, p.rows.map(function (r, ri) {
                      return h('div', { key: ri, className: 'abp-row', style: { cursor: 'default', alignItems: 'baseline' } },
                        h('span', { className: 'abp-role pool' }, r.seat),
                        // 省审注记：池参议不构成跨源 L1（SKILL v2.10）——防读者误以为「已有复核」
                        r.provincial
                          ? h('span', {
                              className: 'abp-lv inferred',
                              title: '池参议＝省审边界：只做项目内自查/组织复核，不构成跨源 L1 独立复核；跨源复核仍由全局参议承担（t-0060 §四、SKILL v2.10）',
                            }, '省审')
                          : null,
                        r.off_template
                          ? h('span', { className: 'abp-lv inferred', title: '该席不在本池席位模板内（可能是历史遗留或席名改动）——不隐藏，供事后追' }, '模板外')
                          : null,
                        r.occupied
                          ? h('span', null,
                              h('span', { className: 'abp-mono', style: { fontSize: 'var(--fs1)' } }, r.agent_id || '-'),
                              r.acting === true
                                ? h('span', { className: 'abp-lv inferred', title: '代当：经显式 acting:true 留痕' }, '代')
                                : null,
                              // session_id 形状徽：三宿主注册表判据——routable_any＝任一宿主通道可投递；
                              // sess_/session_ 形状（zcode/kimi）不是「不可路由」，各走各自宿主通道
                              r.session_id
                                ? h('span', { className: 'abp-mono abp-dim', style: { fontSize: 'var(--fs1)', marginLeft: '4px' }, title: r.session_id },
                                    shortSession(r.session_id))
                                : null,
                              r.routable_any === true || (r.routable_any === undefined && r.routable)
                                ? h('span', { className: 'abp-dim', style: { fontSize: 'var(--fs1)' } },
                                h('span', { className: 'abp-okdot' }), '可路由')
                                : r.session_id
                                  ? h('span', { className: 'abp-dim', title: '形状不属任何宿主通道——没有任何通道能叫醒', style: { fontSize: 'var(--fs2)' } }, '形状异常 · 无通道')
                                  : h('span', { className: 'abp-dim', title: '无 session_id＝死条目，谁也叫不醒', style: { fontSize: 'var(--fs2)' } }, '无 session_id · 桥跳过'),
                              r.bridge_seen_at
                                ? h('span', { className: 'abp-dim', style: { fontSize: 'var(--fs1)', marginLeft: '4px' } },
                                    '心跳 ' + fmtAgo(r.bridge_seen_at))
                                : null)
                          : h('span', { className: 'abp-empty-cell' }, '空席'))
                    }))
                  : null)
            }))
        })(),
        ),

        // ══ 组三：台账读数 ══════════════════════════════════════════════
        // 这一组回答「本区台账健康吗」——纪律标记与委托级分布都是**对台账的统计**，
        // 与「谁在编」不同层，故单独成组（原来与编制块平铺，是本轮"混杂"的根源）。
        h('div', { className: 'abp-group' },
          group('台账读数', props.snap ? '本卷台账' : '加载中'),
        // ── B2/M1：纪律标记红绿灯 ──
        // 依据（t-0030 实测）：[分拣:] 落地 12/25 且 t-0018 起 13 连缺——证明「必写条款」
        // 没有机器校验就必然衰减。这里只陈述事实（红灯不阻断任何操作），让人看得见缺口。
        (function () {
          var disc = props.snap && props.snap.discipline
          if (!disc || !disc.length) return null
          var reds = disc.filter(function (d) { return d.verdict === 'RED' })
          return h('div', { className: 'abp-sec', style: { marginBottom: '8px' } },
            secBlock('纪律标记',
              reds.length
                ? h('span', { className: 'abp-badge' }, reds.length + ' 项有缺口（见「需处置」）')
                : h('span', { className: 'abp-dim', style: { fontWeight: 400 } }, '✓ 全过')),
            h('div', { className: 'abp-dim', style: { fontSize: 'var(--fs1)', marginBottom: '3px' } },
              '章程「必写」条款的存在性检查——不判做得对不对，只判写没写。'),
            disc.map(function (d) {
              var tone = d.verdict === 'RED' ? 'abp-red' : d.verdict === 'GREEN' ? 'abp-green' : 'abp-dim'
              var mark = d.verdict === 'RED' ? '✗' : d.verdict === 'GREEN' ? '✓' : '—'
              return h('div', { key: d.id, className: 'abp-row', style: { cursor: 'default', alignItems: 'baseline' } },
                h('span', { className: 'abp-mono abp-dim', style: { fontSize: 'var(--fs1)', flex: '0 0 22px' } }, d.id),
                h('span', { className: tone, style: { flex: '0 0 auto' } }, mark),
                h('span', { style: { fontSize: 'var(--fs2)' } }, d.name),
                h('span', { className: 'abp-dim', style: { fontSize: 'var(--fs1)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: d.offenders.join(', ') }, d.detail))
            }))
        })(),
        ),

        // ══ 组四：务级分布（C 期拆出，方案 §4.3）══════════════════════════
        // 为什么从「台账读数」拆出来：纪律标记是「有没有按章程写」，务级分布是「单据分了几级」。
        // 两者都是统计，但读者的问题不同——拆开才有落点（方案 §4.3 强弱势次序表末行）。
        h('div', { className: 'abp-group' },
          group('务级分布', '共 ' + ((props.snap && props.snap.levels && props.snap.levels.total) || 0) + ' 单'),
        // ── 委托级分布（v1.4 §2 / 提案 §6.6）──
        // 为什么要显示「F 占比」而不只是各档计数：F 级免复核且触发宽松，
        // 一个 80% 走 F 的台账不用谁去查，一看就知道闸门失守（提案 §7 R-g）。
        // 「级标记缺失数」单列，是因为缺标记已被后端算进 A —— 只给占比看不见「忘写」。
        (function () {
          var lv = props.snap && props.snap.levels
          if (!lv) return null
          var c = lv.counts
          return h('div', { className: 'abp-sec', style: { marginBottom: '8px' } },
            secBlock('委托级分布',
              h('span', { className: 'abp-badge' }, 'F 占比 ' + lv.f_ratio + '%'),
              lv.missing
                ? h('span', { className: 'abp-pill-silent', title: '缺 [务级:] 标记的单按 A 级计（免复核但触发宽松）；单列出来是为了看见「忘写」，不是重复计数' }, '缺标记 ' + lv.missing + ' 条（按 A 计，单列）')
                : h('span', { className: 'abp-dim', style: { fontWeight: 400 } }, '标记齐全')),
            h('div', { className: 'abp-dim', style: { fontSize: 'var(--fs1)', marginBottom: '3px' } },
              '缺标记按默认 A 显示（虚线徽），但单独计数——「忘写」与「有意按 A 办」不可混同。'),
            h('div', { className: 'abp-row', style: { cursor: 'default', alignItems: 'baseline', gap: '10px' } },
              h(LevelBadge, { level: 'F', explicit: true }), h('span', { style: { fontSize: 'var(--fs2)' } }, String(c.F)),
              h(LevelBadge, { level: 'A', explicit: true }), h('span', { style: { fontSize: 'var(--fs2)' } }, String(c.A)),
              h(LevelBadge, { level: 'S', explicit: true }), h('span', { style: { fontSize: 'var(--fs2)' } }, String(c.S)),
              h(LevelBadge, { level: 'SSS', explicit: true }), h('span', { style: { fontSize: 'var(--fs2)' } }, String(c.SSS)),
              h('span', { className: 'abp-dim', style: { fontSize: 'var(--fs1)', marginLeft: 'auto' } }, '共 ' + lv.total + ' 单')),
          )
        })(),
        // ── M4/B5：外来代写入（R-A7）──
        // 依据（12-09 晚左相检单勘正）：主流成因＝自测脚本「隔离 home＋真仓 workspace」注入
        // （冒烟已修双隔离＋清场断言），非「别的 AGENT_BUS_HOME 并发写」——归因勘正在 title，
        // 正文串为 C 期登记形态（info-preserved 改轨锚）不动。
        (function () {
          var pr = props.snap && props.snap.pollution
          if (!pr || !pr.ghost_count) return null
          var tip = '这些事件带的 agent_id 不在本机名册。常见来源＝「隔离 home＋真仓 workspace」的自测脚本'
            + '（冒烟/验收）与本机手工试卯；「另一个 AGENT_BUS_HOME 并发写」只是可能性之一（本仓已实证'
            + '主流成因全部为自测注入，非外部实例）。与 event_id 重复（dup）成因不同：dup 才涉及重放折叠，'
            + 'ghost 行不折叠。本面板只读，不清理、不阻断（append-only 是铁律；别的实例写过来本实例拦不住）。'
            + (pr.ghost_recent != null && pr.ghost_recent > 0 ? '\n近窗（24h）' + pr.ghost_recent + ' 行新鲜入侵，详见「需处置」。' : '')
            + (pr.ghost_agents && pr.ghost_agents.length
                ? '\n涉及身份：' + pr.ghost_agents.slice(0, 8).join('、') + (pr.ghost_agents.length > 8 ? ' 等 ' + pr.ghost_agents.length + ' 个' : '')
                : '')
          return h('div', { className: 'abp-dim', title: tip, style: { cursor: 'help', fontSize: 'var(--fs1)', lineHeight: 1.5 } },
            '外来代写入 ' + pr.ghost_count + ' 行（R-A7，非本 home）· 详见「需处置」')
        })(),
        ),
      )
    }

    /** V1 任务树（用 Host 已 flatten 的 tree，level 决定缩进）。 */
    function ViewTreeRaw(props) {
      var snap = props.snap
      // B4/P4：过滤 + 键盘导航
      var qs = React.useState('')
      var query = qs[0]
      var setQuery = qs[1]
      var ks = React.useState(null)
      var focusIdx = ks[0]
      var setFocusIdx = ks[1]
      if (!snap.tree.length) return h('div', { className: 'abp-empty' }, '本卷尚无任务')
      var rows = snap.tree.filter(function (t) {
        return hitQuery(query, [t.task_id, t.status, t.delegator, t.delegatee])
      })
      // ↑↓ 在可见行里移动，Enter 选中，Esc 清选择
      function onKeyDown(e) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault()
          if (!rows.length) return
          var cur = focusIdx === null ? -1 : focusIdx
          var next = e.key === 'ArrowDown' ? Math.min(cur + 1, rows.length - 1) : Math.max(cur - 1, 0)
          setFocusIdx(next)
          props.onSelect(rows[next].task_id)
        } else if (e.key === 'Escape') {
          setFocusIdx(null)
        }
      }
      return h(
        'div',
        null,
        // D 期：区段语法统一——每个视图开头一个宋体区段头，与 V7 的「需处置/当值/台账读数」同语法。
        h('div', { className: 'abp-viewHead' },
          // U5 案 A（12-11 UI 批）：从别的 tab 跳进来时给一条返回面包屑——单层、轻量、可点。
          // 放在区段头左侧（读者第一眼看到「我还能回去」），不新起一行。
          props.returnTab
            ? h('button', {
                type: 'button',
                className: 'abp-back abp-backInline',
                title: '返回「' + tabLabel(props.returnTab) + '」（从那里点任务单号跳来的）',
                onClick: function (ev) {
                  if (ev && ev.stopPropagation) ev.stopPropagation()
                  if (typeof props.onReturn === 'function') props.onReturn()
                },
              }, '← ' + tabLabel(props.returnTab))
            : null,
          h('span', { className: 't' }, '任务树'),
          h('span', { className: 's' }, rows.length + ' / ' + snap.tree.length + ' 单' + (query ? '（已过滤）' : ''))),
        h(FilterBox, {
          value: query,
          placeholder: '过滤任务（id/状态/委派方）…',
          onChange: function (v) { setQuery(v); setFocusIdx(null) },
        }),
        h('div', { tabIndex: 0, onKeyDown: onKeyDown, style: { outline: 'none' } },
          rows.length
            ? rows.map(function (t, i) {
                return h(
                  'div',
                  {
                    key: t.task_id,
                    className: cls('abp-row', props.selected === t.task_id && 'on', focusIdx === i && 'on'),
                    style: { paddingLeft: 4 + (t.level || 0) * 16 + 'px' },
                    onClick: function () { setFocusIdx(i); props.onSelect(t.task_id) },
                  },
                  h('span', { className: 'abp-mono' }, STATUS_MARK[t.status] || '?'),
                  h(LevelBadge, { level: t.task_level, explicit: t.task_level_explicit }),
                  h(CopyText, { text: t.task_id }),
                  h('span', { className: 'abp-badge' }, t.status),
                  h('span', { className: 'abp-dim abp-mono', style: { fontSize: 'var(--fs1)' } },
                    whoLabel(t.delegator, props.courtIndex) + ' → ' + whoLabel(t.delegatee, props.courtIndex)),
                  t.depth === undefined || t.depth === null ? null : h('span', { className: 'abp-dim', style: { fontSize: 'var(--fs1)' } }, 'd' + t.depth),
                )
              })
            : h('div', { className: 'abp-empty' }, '无匹配任务')),
        snap.orphans && snap.orphans.length
          ? h('div', { className: 'abp-dim', style: { marginTop: '8px', fontSize: 'var(--fs2)' } }, '⚠ 孤儿任务（parent 不在本区）：' + snap.orphans.join(', '))
          : null,
      )
    }

    /** V2 回放链：看 E 级 intent 是否带 [御批:已准] / [准奏:<task_id>] 标记。 */
    function ViewReplayRaw(props) {
      var snap = props.snap
      // B2/P2 修 F3：行集必须是 **E 级承接单**（`^[廷议|合议|堂议] 执行`），不是「所有带 intent 的任务」。
      // 旧实现用 `t.intent` 存在性当行集 —— 实测当前 25 个任务里 E 级 0 个，却把 25 条非 E
      // 全判「御批✗ 准奏✗」，等于把「不适用」显示成「不合格」。判据用派生层算好的 e_level/markers，
      // 正则不进客户端（客户端判会因任何字段裁剪再次踩，这正是原 bug 的成因）。
      var rows = snap.tree.filter(function (t) { return t.e_level === true })
      if (!rows.length) {
        return h('div', null,
          h('div', { className: 'abp-empty' }, '无 E 级承接单'),
          h('div', { className: 'abp-dim', style: { fontSize: 'var(--fs2)', marginTop: '6px', lineHeight: 1.6, textAlign: 'left' } },
            '本页只检查 E 级承接单（intent 形如「[堂议|合议|廷议] 执行……」）是否带御批/准奏标记。',
            '当前台账没有承接单，故无适用对象——**这是「不适用」，不是「不合格」**。',
            '（堂议六步走到第 4 步「御批」并派执行单后，这里才有行。）'))
      }
      return h(
        'div',
        null,
        h('div', { className: 'abp-viewHead' },
          h('span', { className: 't' }, '回放链'),
          h('span', { className: 's' }, rows.length + ' 份 E 级承接单')),
        // 口径说明降到一行小字（不是区段头，不抢层级）
        h('div', { className: 'abp-dim', style: { fontSize: 'var(--fs2)', marginBottom: 'var(--s2)', lineHeight: 1.5 } },
          '检查 E 级 intent 是否含 [御批:已准 <日期>] 与 [准奏:<task_id>]（提案 R1/R4）。'),
        rows.map(function (t) {
          var ok = t.markers.seal && t.markers.permit
          return h(
            'div',
            { key: t.task_id, className: 'abp-row', onClick: function () { props.onSelect(t.task_id) } },
            h('span', { className: ok ? 'abp-green' : 'abp-red' }, ok ? '✓' : '✗'),
            h('span', { className: 'abp-mono' }, t.task_id),
            h('span', { className: 'abp-dim', style: { fontSize: 'var(--fs1)' } }, t.markers.seal ? '御批✓' : '御批✗'),
            h('span', { className: 'abp-dim', style: { fontSize: 'var(--fs1)' } }, t.markers.permit ? '准奏✓' : '准奏✗'),
          )
        }),
      )
    }

    /** V3 封驳链：按 体例/实质/敏感/未分类 分类计数。 */
    function ViewSealRaw(props) {
      var s = props.snap.seal_rejections
      if (!s.total) return h('div', { className: 'abp-empty' }, '无封驳记录（政事堂日常走 L1 一检单两栏，不产生封驳任务）')
      var c = s.counts
      return h(
        'div',
        null,
        h('div', { style: { marginBottom: '7px', fontSize: 'var(--fs2)' } },
          '共 ' + s.total + ' 次　体例 ' + c['体例'] + '　实质 ' + c['实质'] + '　敏感 ' + c['敏感'] + '　未分类 ' + c['未分类']),
        s.items.map(function (x, i) {
          return h(
            'div',
            { key: i, className: 'abp-row', onClick: function () { props.onSelect(x.task_id) } },
            h('span', { className: 'abp-badge' }, x.style),
            h('span', { className: 'abp-mono' }, x.task_id),
            h('span', { className: 'abp-dim', style: { fontSize: 'var(--fs2)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, x.reason),
          )
        }),
      )
    }

    /** V4 覆奏双检·战时：F₁/F₂ 是否在六部全终态后派（政事堂 L1 不产生双检任务）。 */
    function ViewDualCheckRaw(props) {
      var groups = props.snap.dual_check
      if (!groups.length) return h('div', { className: 'abp-empty' }, '无覆奏双检记录（L1/L2 复核档位尚未落台账，本视图仅战时模式有数据）')
      return h(
        'div',
        null,
        groups.map(function (g) {
          return h(
            'div',
            { key: g.parent_id, className: 'abp-sec' },
            secBlock(h('span', { className: 'abp-mono' }, 'parent=' + g.parent_id),
              h('span', { className: g.all_works_terminal ? 'abp-green' : 'abp-dim' },
                'W ' + g.works_terminal + '/' + g.works_total + (g.all_works_terminal ? '' : ' 未全终态'))),
            (g.checks || []).map(function (c) {
              return h('div', { key: c.task_id, className: 'abp-row', onClick: function () { props.onSelect(c.task_id) } },
                h('span', { className: c.late_enough ? 'abp-green' : 'abp-red' }, c.late_enough ? '✓' : '✗'),
                h('span', { className: 'abp-mono' }, c.task_id),
                h('span', { className: 'abp-badge' }, c.kind),
                h('span', { className: 'abp-dim', style: { fontSize: 'var(--fs1)' } }, c.status),
                c.late_enough ? null : h('span', { className: 'abp-pill-red' }, '早于 W 终态'))
            }),
          )
        }),
      )
    }

    /** V5 心跳体检：租约倒计时 + 疑似空转。 */
    function ViewHeartbeatRaw(props) {
      var rows = props.snap.heartbeat
      if (!rows.length) return h('div', { className: 'abp-empty' }, '无非终态任务')
      var expiredCount = rows.filter(function (x) { return x.expired }).length
      return h(
        'div',
        null,
        h('div', { className: 'abp-viewHead' },
          h('span', { className: 't' }, '心跳'),
          h('span', { className: 's' }, rows.length + ' 个非终态' + (expiredCount ? ' · ' + expiredCount + ' 已过期' : ''))),
        rows.map(function (x) {
          var tone = x.expired ? 'abp-red' : x.expires_soon ? 'abp-pill-silent' : 'abp-dim'
          return h(
            'div',
            { key: x.task_id, className: 'abp-row', onClick: function () { props.onSelect(x.task_id) } },
            h('span', { className: 'abp-mono' }, x.task_id),
            h('span', { className: 'abp-badge' }, x.status),
            h('span', { className: tone, style: { fontSize: 'var(--fs2)' } }, '租约 ' + fmtSecs(x.lease_remaining_ms)),
            x.expired ? h('span', { className: 'abp-pill-red' }, '已过期') : null,
            x.expires_soon && !x.expired ? h('span', { className: 'abp-pill-silent' }, '临近') : null,
            h('span', { className: 'abp-dim', style: { fontSize: 'var(--fs1)' } }, 'progress=' + x.progress_count),
            x.suspect_idle ? h('span', { className: 'abp-pill-silent' }, '疑似空转×' + x.idle_tail) : null,
          )
        }),
      )
    }

    /** V6 起居注：原始事件流（不折叠、不改写）。 */
    function ViewChronicleRaw(props) {
      var rows = props.snap.chronicle
      // B4/P4：过滤（kind/agent/task_id）
      // U2（12-11 UI 批）：受控优先——污染卡身份点击跳转时由 MiddleColumn 下发 query；
      // 独立挂载（测试/独立渲染）无 props.query 时回落本地 state（行为与旧版一致）。
      var qs = React.useState('')
      var query = props.query !== undefined ? props.query : qs[0]
      var setQuery = typeof props.onQueryChange === 'function' ? props.onQueryChange : qs[1]
      if (!rows.length) return h('div', { className: 'abp-empty' }, '无事件')
      var filtered = rows.filter(function (e) {
        return hitQuery(query, [e.kind, e.agent_id, e.task_id])
      })
      return h(
        'div',
        null,
        h('div', { className: 'abp-viewHead' },
          h('span', { className: 't' }, '起居注'),
          h('span', { className: 's' }, filtered.length + ' / ' + rows.length + ' 条' + (query ? '（已过滤）' : ''))),
        h(FilterBox, {
          value: query,
          placeholder: '过滤事件（kind/agent/task_id）…',
          onChange: setQuery,
        }),
        props.snap.chronicle_truncated
          ? h('div', { className: 'abp-warnLine' },
              '⚠ 仅显示最近 ' + rows.length + ' 条（更早 ' + props.snap.chronicle_truncated + ' 条已省略）。要全量请调 /events?limit=')
          : null,
        h(
          'ul',
          { className: 'abp-tl' },
          filtered.slice(-400).reverse().map(function (e) {
            return h(
              'li',
              { key: e.key },
              h('span', { className: 't' }, fmtTime(e.ts)),
              h('span', { className: 'abp-badge' }, e.kind),
              h('span', { className: 'abp-mono abp-dim' }, e.task_id || '-'),
              h('span', { className: 'abp-dim', style: { fontSize: 'var(--fs1)' } }, e.agent_id || '-'),
              e.payload_state === 'unavailable' ? h('span', { className: 'abp-pill-red' }, '载荷缺失') : null,
            )
          }),
        ),
      )
    }

    /**
     * V8 总线桥（M4 / t-0022）：让「桥活着」肉眼可验，不用再翻 bridge.log。
     *
     * 五块（需求单 §2）：心跳灯 / 水位 / 最近投递 / 待补投 / 配置摘要。
     * 桥未装或停用 → 整块显示「桥未运行」，**这不是错误**（需求单 §3.4）。
     */
    function ViewBridgeRaw(props) {
      var br = props.bridge
      if (!br) return h('div', { className: 'abp-empty' }, '桥状态加载中…')

      // 未运行：给一句人话 + 一句怎么装，不留白屏也不报红
      if (!br.present) {
        return h('div', null,
          h('div', { className: 'abp-sec' },
            h('div', { className: 'abp-big' },
              h('span', { className: 'abp-hb unknown' }),
              h('span', { className: 'abp-dim' }, '桥未运行')),
            h('div', { className: 'abp-dim', style: { fontSize: 'var(--fs2)', marginTop: '6px', lineHeight: 1.6 } },
              '未找到桥的状态文件。桥没装、被停用、或刚装还没跑第一轮——都不是错误。'),
            br.state_path
              ? h('div', { className: 'abp-mono abp-dim', style: { fontSize: 'var(--fs1)', marginTop: '4px', wordBreak: 'break-all' } }, br.state_path)
              : null,
          ),
          h('div', { className: 'abp-divider' }),
          h('div', { className: 'abp-sec' },
            secBlock('台账侧'),
            h('div', { className: 'abp-kv' }, h('b', null, '最新 seq'),
              h('span', { className: 'abp-mono' }, br.watermark.ledger_seq === null ? '—' : String(br.watermark.ledger_seq))),
            h('div', { className: 'abp-dim', style: { fontSize: 'var(--fs1)', marginTop: '4px', lineHeight: 1.45 } },
              '台账仍在正常记录；只是没有桥来叫醒会话。'),
          ),
        )
      }

      var hb = br.heartbeat
      var wm = br.watermark
      var pend = br.pending
      var cfg = br.config

      function injRow(x, i) {
        return h('div', { key: x.task_id + ':' + i, className: 'abp-inj' },
          h('span', { className: 'abp-mono', style: { color: 'var(--ink1)' } }, x.task_id),
          h('span', { className: 'abp-badge' }, 'seq ' + (x.seq === null ? '—' : x.seq)),
          // U12（12-11 UI 批）：已投/待补两态要能一眼分开——原先「最近投递」与「待补投」
          // 是两段纯文本，同一单在两段之间流转时看不出区别。这里把「已投」显式标灰，
          // 待补投侧标朱（见下方 pending 段），读者不必比对两段文本。
          h('span', { className: 'abp-dim', style: { fontSize: 'var(--fs2)' }, title: '已投达会话（注入成功）' }, '已投'),
          h('span', { className: 'abp-dim', style: { fontSize: 'var(--fs1)' } }, fmtAgo(x.at)))
      }

      /** 段标：序号 + 段名（D 期只落了注释，E 期补上真段头）。 */
      function stage(no, title, first) {
        return h('div', { className: cls('abp-stage', first && 'first') },
          h('span', { className: 'n' }, no),
          h('span', { className: 't' }, title))
      }

      return h('div', null,
        // D 期：五块并为三段（§七 D「V8 总线桥五块并为三段」）。
        // 归并依据「读者要回答什么」：① 桥还活着吗 ② 它读到哪了 ③ 投递与配置对不对。
        // 原来五块平铺，读者得自己把六项拼成这三问。
        h('div', { className: 'abp-viewHead' },
          h('span', { className: 't' }, '总线桥'),
          h('span', { className: 's' }, br.status_text)),

        // ── 段一 · 桥还活着吗（心跳灯 + 判据）──
        stage('01', '桥还活着吗', true),
        h('div', { className: 'abp-sec' },
          h('div', { className: 'abp-big' },
            h('span', { className: 'abp-hb ' + hb.tone }),
            h('span', { className: hb.tone === 'green' ? 'abp-green' : hb.tone === 'amber' ? '' : hb.tone === 'red' ? 'abp-red' : 'abp-dim' },
              br.status_text),
            h('span', { className: 'abp-dim', style: { fontSize: 'var(--fs2)', fontWeight: 400, marginLeft: '4px' } },
              hb.age_ms === null ? '' : '（' + fmtSecs(hb.age_ms) + '前落盘）')),
          h('div', { className: 'abp-dim', style: { fontSize: 'var(--fs1)', marginTop: '4px', lineHeight: 1.5 } },
            '判据：<90 秒＝绿（桥在跳）／<10 分钟＝黄／更久＝红。桥每 tick 刷新状态文件。'),
        ),

        // ── 段二 · 它读到哪了（水位 + 在盯的账）──
        stage('02', '它读到哪了'),
        h('div', { className: 'abp-sec' },
          secBlock('水位'),
          h('div', { className: 'abp-kv' }, h('b', null, '桥 lastSeq'),
            h('span', { className: 'abp-mono' }, wm.bridge_seq === null ? '—' : String(wm.bridge_seq))),
          h('div', { className: 'abp-kv' }, h('b', null, '台账最新'),
            h('span', { className: 'abp-mono' }, wm.ledger_seq === null ? '—' : String(wm.ledger_seq))),
          h('div', { className: 'abp-kv' }, h('b', null, '差值'),
            wm.lag === null
              ? h('span', { className: 'abp-dim' }, '—')
              : h('span', { className: wm.lagging ? 'abp-pill-silent' : 'abp-dim' },
                  wm.lag > 0 ? '桥落后 ' + wm.lag + ' 条' : wm.lag < 0 ? '桥领先 ' + (-wm.lag) + ' 条' : '齐平')),
          wm.lagging
            ? h('div', { className: 'abp-warnLine' }, '⚠ 桥落后超过 5 条：桥可能卡住，或台账刚被外部推进。')
            : null,
        ),

        // ── 在盯的账（v0.4 多工作区）──
        // 旧桥（state v1）没有 offsets → ledgers 为空，整块不渲染，界面与升级前一致。
        br.ledgers && br.ledgers.length
          ? h('div', { className: 'abp-sec' },
              secBlock('在盯的账（' + br.ledgers.length + '）'),
              br.ledgers.map(function (l, i) {
                return h('div', { key: l.key + ':' + i, className: 'abp-inj' },
                  h('span', { className: 'abp-mono', style: { color: 'var(--ink1)', wordBreak: 'break-all' } }, l.key),
                  h('span', { className: 'abp-badge' }, 'seq ' + (l.lastSeq === null ? '—' : l.lastSeq)))
              }),
              h('div', { className: 'abp-dim', style: { fontSize: 'var(--fs1)', marginTop: '4px', lineHeight: 1.45 } },
                '多台账→单会话：所有账的触发词都投给上面那一个会话，靠触发词里的 workspace_root 区分查哪本账。'),
            )
          : null,

        // ── 段三 · 投递与配置（最近投递 + 待补投 + 配置）──
        stage('03', '投递与配置'),

        // ── 最近投递 ──
        h('div', { className: 'abp-sec' },
          secBlock('最近投递' + (br.recent.length ? '（' + br.recent.length + '）' : '')),
          br.recent.length
            ? h('div', null, br.recent.map(injRow))
            : h('div', { className: 'abp-empty', style: { padding: '10px 4px' } }, '尚无投递记录'),
        ),

        // ── 待补投 ──
        h('div', { className: 'abp-sec' },
          secBlock('待补投'),
          h('div', { className: 'abp-kv' }, h('b', null, '队列'),
            pend.count > 0
              // 待补投是**设计内**状态（会话忙时压着，每 tick 重试），不是需处置——故用静音 pill
              // 不用朱（朱只留给真需动手的项，§3.1 朱的纪律）。
              ? h('span', { className: 'abp-pill-silent', title: '尚未投达：会话忙时压着，桥每 tick 重试' }, '待补 ' + pend.count + ' 条')
              : h('span', { className: 'abp-dim' }, '空')),
          pend.task_ids.length
            ? h('div', { className: 'abp-mono abp-dim', style: { fontSize: 'var(--fs1)', marginTop: '3px', wordBreak: 'break-all' } },
                pend.task_ids.join('、'))
            : null,
        ),

        // ── 配置摘要 ──
        h('div', { className: 'abp-sec' },
          secBlock('配置'),
          h('div', { className: 'abp-kv' }, h('b', null, '间隔'),
            h('span', null, cfg.interval_ms === null ? '—' : cfg.interval_ms + ' ms')),
          h('div', { className: 'abp-kv' }, h('b', null, '绑定会话'),
            h('span', { className: 'abp-mono', title: '完整 id 见 profile 的 cordis.patch.yml' }, cfg.session_id)),
          cfg.ledger_count !== null && cfg.ledger_count !== undefined
            ? h('div', { className: 'abp-kv' }, h('b', null, '账数'),
                h('span', null, cfg.ledger_count + ' 本（多台账→单会话）'))
            : null,
          br.schema_version !== null
            ? h('div', { className: 'abp-kv' }, h('b', null, '状态版本'), h('span', null, 'v' + br.schema_version))
            : null,
        ),

        // ── 降级警告（旧版桥缺字段等）──
        br.warnings && br.warnings.length
          ? h('div', null,
              h('div', { className: 'abp-divider' }),
              br.warnings.map(function (w, i) {
                return h('div', { key: i, className: 'abp-warnLine' }, '⚠ ' + w)
              }))
          : null,

        h('div', { className: 'abp-dim', style: { fontSize: 'var(--fs1)', marginTop: 'var(--s2)', lineHeight: 1.5 } },
          '数据源：桥的 state.json（只读，永不写）。桥侧纪律：手改它要先停桥。'),
      )
    }

    // memo 包装：数据引用没变就不重建视图（V7 朝堂 203 个单元格、V6 最多 400 行，
    // 每 2s 无条件重建是卡顿主因）。浅比较只看真正影响渲染的 props。
    var ViewCourt = memoView(ViewCourtRaw)
    var ViewTree = memoView(ViewTreeRaw)
    var ViewReplay = memoView(ViewReplayRaw)
    var ViewSeal = memoView(ViewSealRaw)
    var ViewDualCheck = memoView(ViewDualCheckRaw)
    var ViewHeartbeat = memoView(ViewHeartbeatRaw)
    var ViewChronicle = memoView(ViewChronicleRaw)
    var ViewBridge = memoView(ViewBridgeRaw)

    /** 中栏：选中任务详情 or 当前视图。 */
    /**
     * B4/P4：可复制文本（点击复制）。
     * 为什么要它：task_id 到处是等宽字体，原先选不中也点不动——想把 t-0029 拿到别处用只能手抄。
     * 复制失败（非 https / 权限拒绝）时静默降级：CSS 已给 user-select:text，手选仍可用。
     */
    function CopyText(props) {
      var st = React.useState(false)
      var copied = st[0]
      var setCopied = st[1]
      return h('span', {
        className: cls('abp-mono', 'abp-copy', props.className),
        title: (props.title ? props.title + '（点击复制）' : '点击复制'),
        onClick: function (e) {
          e.stopPropagation()
          try {
            var nav = typeof navigator !== 'undefined' ? navigator : null
            if (nav && nav.clipboard && nav.clipboard.writeText) {
              nav.clipboard.writeText(props.text).then(function () {
                setCopied(true)
                setTimeout(function () { setCopied(false) }, 1200)
              }).catch(function () { /* 降级：手动选 */ })
            }
          } catch (e2) { /* 降级：手动选 */ }
        },
      }, props.text, copied ? h('span', { className: 'abp-dim', style: { fontSize: 'var(--fs2)' } }, ' ✓已复制') : null)
    }

    /** B4/P4：通用过滤框（受控）。返回 { input节点, query } 的 input 由调用方渲染。 */
    function FilterBox(props) {
      return h('input', {
        className: 'abp-filter',
        type: 'text',
        value: props.value,
        placeholder: props.placeholder || '过滤…',
        'aria-label': props.placeholder || '过滤',
        onChange: function (e) { props.onChange(e.target.value) },
      })
    }

    /** B4/P4：大小写不敏感的多字段匹配（空查询恒真） */
    function hitQuery(q, fields) {
      if (!q) return true
      var needle = q.toLowerCase()
      for (var i = 0; i < fields.length; i++) {
        var f = fields[i]
        if (f !== undefined && f !== null && String(f).toLowerCase().indexOf(needle) >= 0) return true
      }
      return false
    }

    /**
     * 长 intent 折叠显示（B2/P2）。第一条 600 字默认展开，其余需点击。
     * 为什么要它：真意图平均 384 字、最长 684 字；原实现截 200 字且无提示，
     * 用户看到的旨意缺小一半还浑然不觉。这里给全文，但避免一次铺满详情页。
     */
    function IntentFold(props) {
      var expanded = React.useState(false)
      var isOpen = expanded[0]
      var setOpen = expanded[1]
      var head = props.text.slice(0, 600)
      return h('div', null,
        h('div', { className: 'abp-intent' }, isOpen ? props.text : head + '…'),
        h('button', {
          className: 'abp-foldBtn',
          style: { marginTop: '4px', paddingLeft: 0 },
          onClick: function () { setOpen(!isOpen) },
        }, isOpen ? '▴ 收起' : '▾ 展开全文（共 ' + props.text.length + ' 字）'))
    }

    function MiddleColumn(props) {
      var snap = props.snap
      var tab = props.tab
      var selected = props.selected
      // U2（12-11 UI 批）：起居注过滤词提升到中栏——污染卡身份点击 → 预置词并跳 V6。
      // 挂 MiddleColumn 而非 root：中栏跨 tab 常驻，来回切视图不丢词；且不动 root 的 Hook 序。
      var cq = React.useState('')
      var chronoQuery = cq[0]
      var setChronoQuery = cq[1]
      // B3/P1：列表行只有精简字段；详情字段（intent 全文 / progress_log / owner_history…）
      // 由 /task 端点按需拉取。列表行仍保有 status/delegator/created_at 等，可先骨架显示。
      var listRow = null
      if (selected && snap) {
        for (var i = 0; i < snap.tree.length; i++) if (snap.tree[i].task_id === selected) listRow = snap.tree[i]
      }
      var detailState = useTaskDetail(props.apiBase, props.ws, selected)
      var detail = detailState && detailState.data ? detailState.data : null
      // 合并：详情到达后用详情覆盖（全文 intent / progress_log 等），未到达时用列表行兜底
      var task = detail ? Object.assign({}, listRow, detail) : listRow
      var body
      if (task) {
        var tl = snap.chronicle.filter(function (e) { return e.task_id === task.task_id })
        body = h(
          'div',
          null,
          detailState && detailState.error
            ? h('div', { className: 'abp-err' }, '详情加载失败：' + detailState.error)
            : null,
          detail === null
            ? h('div', { className: 'abp-dim', style: { fontSize: 'var(--fs2)', marginBottom: '4px' } }, '详情加载中…')
            : null,
          h('div', { className: 'abp-sec' },
            secBlock(h('span', { className: 'abp-mono' }, task.task_id),
              h('span', { className: 'abp-badge' }, task.status),
              task.depth === undefined || task.depth === null ? null : h('span', { className: 'abp-dim' }, 'depth ' + task.depth)),
            h('div', { className: 'abp-kv' }, h('b', null, '上级'), h('span', { className: 'abp-mono' }, task.parent_id || '（根）')),
            h('div', { className: 'abp-kv' }, h('b', null, '委派'), h('span', { className: 'abp-mono' },
              whoLabel(task.delegator, props.courtIndex) + ' → ' + whoLabel(task.delegatee, props.courtIndex))),
            // 委托级（v1.4）：详情里给徽 + 一句解释，说明「推断」与「声明」的差别
            h('div', { className: 'abp-kv' }, h('b', null, '委托级'),
              h('span', null,
                h(LevelBadge, { level: task.task_level, explicit: task.task_level_explicit }),
                task.task_level_explicit === false
                  ? h('span', { className: 'abp-dim', style: { fontSize: 'var(--fs2)', marginLeft: '5px' } }, '（无标记，按默认 A）')
                  : null)),
            h('div', { className: 'abp-kv' }, h('b', null, '创建'), h('span', { className: 'abp-mono' }, fmtTime(task.created_at))),
            task.terminal_at ? h('div', { className: 'abp-kv' }, h('b', null, '终态'), h('span', { className: 'abp-mono' }, fmtTime(task.terminal_at))) : null,
            task.result_ref ? h('div', { className: 'abp-kv' }, h('b', null, 'result_ref'), h('span', { className: 'abp-mono' }, task.result_ref)) : null,
            task.progress_count ? h('div', { className: 'abp-kv' }, h('b', null, 'progress'), h('span', null, String(task.progress_count))) : null,
            task.summary ? h('div', { className: 'abp-kv' }, h('b', null, 'summary'), h('span', null, task.summary)) : null,
            task.reason ? h('div', { className: 'abp-kv' }, h('b', null, 'reason'), h('span', { className: 'abp-red' }, task.reason)) : null,
          ),
          task.intent ? h('div', { className: 'abp-sec' },
            secBlock('旨意 intent',
              task.intent_truncated
                ? h('span', { className: 'abp-dim', style: { fontSize: 'var(--fs1)', fontWeight: 400 } },
                    '（' + task.intent_len + ' 字）')
                : null),
            // B2/P2 修 F4：全文渲染，不再静默截断到 200 字。
            // 长意图用可折叠容器，默认展开前 600 字，避免一条超长旨意把详情页撑爆。
            h('div', { className: 'abp-intent' },
              task.intent_truncated && task.intent.length > 600
                ? h(IntentFold, { text: task.intent })
                : task.intent)) : null,
          // 「谁在干什么」：progress 自述（server 每条 progress 带 summary）倒序
          task.progress_log && task.progress_log.length
            ? h('div', { className: 'abp-sec' },
                secBlock('正在做什么（progress 自述 · ' + task.progress_log.length + ' 条）'),
                h('ul', { className: 'abp-tl' }, task.progress_log.slice().reverse().map(function (p, i) {
                  return h('li', { key: i, style: { display: 'block', padding: '3px 0' } },
                    h('span', { className: 't' }, fmtTime(p.at)),
                    h('span', { className: 'abp-badge', style: { marginLeft: '4px' } }, whoLabel(p.by, props.courtIndex)),
                    h('div', { className: 'abp-words', style: { maxWidth: 'none', marginTop: '2px' }, title: p.summary }, p.summary))
                })))
            : null,
          h('div', { className: 'abp-divider' }),
          h('div', { className: 'abp-sec' },
            secBlock('时间线（' + tl.length + ' 条）'),
            tl.length
              ? h('ul', { className: 'abp-tl' }, tl.map(function (e) {
                  return h('li', { key: e.key },
                    h('span', { className: 't' }, fmtTime(e.ts)),
                    h('span', { className: 'abp-badge' }, e.kind),
                    h('span', { className: 'abp-dim', style: { fontSize: 'var(--fs1)' } }, e.agent_id || '-'))
                }))
              : h('div', { className: 'abp-empty' }, '无事件'),
          ),
        )
      } else {
        var ViewFn = { V7: ViewCourt, V1: ViewTree, V2: ViewReplay, V3: ViewSeal, V4: ViewDualCheck, V5: ViewHeartbeat, V6: ViewChronicle, V8: ViewBridge }[tab]
        if (tab === 'V7') {
          body = ViewFn ? h(ViewFn, {
            court: props.court,
            // B2/M1：纪律红绿灯的数据源（derive.js 的 snap.discipline）
            snap: snap,
            showForeign: props.showForeign,
            onToggleForeign: props.onToggleForeign,
            showDormant: props.showDormant,
            onToggleDormant: props.onToggleDormant,
            // P-b 池矩阵折叠（t-0063）：hiddenPools＝已收起的 workspace_key 数组
            hiddenPools: props.hiddenPools,
            onTogglePool: props.onTogglePool,
            onSelect: props.onSelect,
            // U2（12-11 UI 批）：污染卡身份 → 起居注过滤（预置词＋跳 V6）
            onFilterChronicle: function (agentId) {
              setChronoQuery(agentId || '')
              props.onTab('V6')
            },
            // U4（12-11 UI 批）：行级「N 区」角标需要知道当前工作区（判断该身份动作是否在本区）
            ws: props.ws,
          }) : null
        } else if (tab === 'V8') {
          // V8 总线桥是**跨工作区**的（桥只绑一个会话，与哪个工作区在看无关）
          body = ViewFn ? h(ViewFn, { bridge: props.bridge }) : null
        } else {
          body = ViewFn ? h(ViewFn, {
            snap: snap, selected: selected, onSelect: props.onSelect,
            courtIndex: props.courtIndex,
            // U2（12-11 UI 批）：V6 起居注受控过滤词（其余视图忽略这两个 prop）。
            query: chronoQuery, onQueryChange: setChronoQuery,
            // U5 案 A（12-11 UI 批）：V1 的返回面包屑（其余视图忽略）。
            returnTab: props.returnTab, onReturn: props.onReturn,
          }) : null
        }
      }
      return h('div', { className: 'abp-col abp-mid' },
        h('div', { className: 'abp-tabs' }, TABS.map(function (t) {
          // U6（12-11 UI 批）：战时视图不再「凭空消失」——原先 shouldShowTab 把它们整条滤掉，
          // 读者只看到 6 个 tab，不知道「V3/V4 去哪了」。改为常驻渲染但禁用（灰）＋title 说明
          // 休眠原因，既保留「当前无数据别点」的引导，又让编制事实可见（章程 §37 自动休眠）。
          var on = t.wartime !== true || (props.wartimeEnabled === true || wartimeEnabledOf(props.court))
          return h('button', {
            key: t.id,
            type: 'button',
            className: cls('abp-tab', tab === t.id && 'on', !on && 'off'),
            disabled: !on,
            title: on ? undefined : '战时视图：章程 §37 自动休眠（触发＝≥3 跨源会话实际在场，现役常驻跨源仅 2）——编制扩编后自动启用，代码与视图都在，不删',
            onClick: function () { if (on) props.onTab(t.id) },
          }, t.id + ' ' + t.label + (on ? '' : ' · 休眠'))
        })),
        h('div', { className: 'abp-pane' }, body),
      )
    }

    /** 右栏：纪律断言 + 统计 + §3.4 徽标。 */
    function RightColumn(props) {
      var snap = props.snap
      var d = snap.diff
      var hh = snap.health
      return h(
        'div',
        { className: 'abp-col abp-right' },
        // B 期（方案 §五 第 1 行）：右栏标题从「纪律断言（§5.2）」改为「全 局」+ 常驻说明句。
        // 章节号是给作者看的不是给读者看的；那句说明是治「以为切了没反应」的药——
        // 告诉读者这里本来就不该变，该变的是中间。
        h('div', { className: 'abp-paneTitle' }, '全 局'),
        // 说明句后留白，与下方「编制」块分开（2x 目验：原紧贴在一起没有呼吸）
        h('div', { className: 'abp-dim', style: { fontSize: 'var(--fs2)', padding: '0 var(--s3) var(--s3)', lineHeight: 1.5 } }, '席位与编制是本机事实，与你在看哪一卷无关'),
        h('div', { className: 'abp-pane' },
          h('div', { className: 'abp-sec' },
            secBlock(h('span', { className: hh.ok ? 'abp-green' : 'abp-red' }, hh.ok ? '✓ 健康' : '✗ 有告警'),
              hh.silent_red ? h('span', { className: 'abp-pill-silent' }, '静音中 ' + hh.silent_red + ' 项异常') : null),
            h('div', { className: 'abp-dim', style: { fontSize: 'var(--fs2)' } },
              'S2 红 ' + hh.red + '　绿 ' + hh.green + '　N/A ' + hh.na),
          ),
          h('div', { className: 'abp-divider' }),
          snap.assertions.map(function (a) { return h(AssertionRow, { key: a.id, a: a }) }),
          h('div', { className: 'abp-divider' }),
          // B 期（方案 §五 第 2 行）：章节号 §3.4 退到 title，正文只留读者的话
          h('div', { className: 'abp-secHead', title: '§3.4 磁盘 vs 总线内存' }, h('span', { className: 't' }, '磁盘 vs 内存')),
          h('div', { className: 'abp-kv' }, h('b', null, '行数'), h('span', null, d.disk_rows + ' / ' + d.mem_rows + '（丢 ' + d.dropped + '）')),
          h('div', { className: 'abp-kv' }, h('b', null, '身份'), h('span', null, d.agents_disk.length + ' / ' + d.agents_mem.length + (d.agents_lost.length ? '（丢 ' + d.agents_lost.length + '）' : ''))),
          d.foreign_not_in_roster.length
            ? h('div', { className: 'abp-kv' }, h('b', null, '外来代'), h('span', { className: 'abp-pill-silent' }, d.foreign_not_in_roster.length + ' 个 ∉ 名册'))
            : null,
          h('div', { className: 'abp-dim', style: { fontSize: 'var(--fs1)', marginTop: '4px', lineHeight: 1.45 } },
            '丢失＝总线重放去重（§3.4 缺陷），非该 IDE 未连接；本面板一律以磁盘为准。'),
          h('div', { className: 'abp-divider' }),
          secBlock('数据健康'),
          h('div', { className: 'abp-kv' }, h('b', null, '分段'), h('span', null, snap.segments.length + ' 段 / ' + snap.task_count + ' 任务')),
          h('div', { className: 'abp-kv' }, h('b', null, '外置载荷'), h('span', null, snap.payload.resolved + ' 解析 / ' + snap.payload.missing + ' 缺失')),
          snap.skipped_lines ? h('div', { className: 'abp-kv' }, h('b', null, '坏行'), h('span', { className: 'abp-red' }, String(snap.skipped_lines))) : null,
          snap.residue.length ? h('div', { className: 'abp-kv' }, h('b', null, '残留'), h('span', { className: 'abp-red' }, snap.residue.join('; '))) : null,
        ),
      )
    }

    /** 中央面板本体。Hook 顺序固定（client.test.mjs 守门）。 */
    function AgentBusPanel() {
      // ⚠ Hook 顺序必须稳定（client.test.mjs 有守门用例）。轮询数据统一走 useStable。
      // 不在此处枚举各 Hook 个数——数字型注释必腐（本轮加手动刷新时已发现它早就不准了）。
      var s0 = React.useState(null)   // wsList
      var s1 = React.useState(null)   // activeKey
      var s3 = React.useState(null)   // err
      var s4 = React.useState('V7')   // tab（默认朝堂：先回答「都是谁」）
      var s5 = React.useState(null)   // selected task
      var s7 = React.useState(true)   // loading
      var s9 = React.useState(false)  // showForeign（外来代折叠开关）
      var s10 = React.useState(false) // showCollapsed（§3.5 折叠工作区展开）
      // 从未出现的未封身份是否展开（默认收起——它们是永久死行，见 ViewCourt 注释）
      var s11 = React.useState(false)
      var s12 = React.useState(false) // showIdleWs（G-idle 休眠支部展开，上朝制 P-b）
      // P-b 池矩阵（t-0063）：已收起的池 workspace_key 列表。默认全展（池数量个位数，
      // 展开比藏起来更有用；收起是用户主动行为，故用「收起清单」而非「展开清单」）。
      var s13 = React.useState([])
      // 手动刷新（t-0119 常政谕令）：refreshTick 递增 → 轮询 effect 依赖它重跑一轮。
      // 为什么用「计数器 + 依赖」而不是「直接调一次 step()」：step 是 effect 闭包内的局部函数，
      // 组件作用域拿不到它；把计数器挂进 effect 依赖，是 React 里唯一不破坏闭包语义的做法
      // （effect 重跑 = 旧 timer 被 clearTimeout 清掉 + 新一轮立即 step()，不会出现两个轮询器）。
      // refreshing 只用于按钮态（一次请求往返期间禁用，防连点堆请求）。
      var s14 = React.useState(0)     // refreshTick
      var s15 = React.useState(false) // refreshing
      // U7（12-11 UI 批）：最后一次**成功**拉取落地的时刻——刷新按钮旁注「最后刷新 HH:MM:SS」。
      // 为什么不在按钮上直接写时间：按钮是动作位，时间是可核对的事实位；分开渲染才不会被
      // 误读成「上次点击」而非「上次真正拿到数据」。失败轮不更新（成功才代表数据新鲜）。
      var s16 = React.useState(null)  // lastSyncAt (ms)
      // U5 案 A（12-11 UI 批）：从别的 tab 跳进 V1 时记住来源，V1 顶部出「← 回值房」面包屑。
      // 只记来源不记历史栈——单层返回足够（读者是「点进去看一眼再回来」，不是浏览历史）。
      var s17 = React.useState(null)  // returnTab
      var wsList = s0[0], setWsList = s0[1]
      var activeKey = s1[0], setActiveKey = s1[1]
      var err = s3[0], setErr = s3[1]
      var tab = s4[0], setTab = s4[1]
      var selected = s5[0], setSelected = s5[1]
      var loading = s7[0], setLoading = s7[1]
      var showForeign = s9[0], setShowForeign = s9[1]
      var showCollapsed = s10[0], setShowCollapsed = s10[1]
      var showDormant = s11[0], setShowDormant = s11[1]
      var showIdleWs = s12[0], setShowIdleWs = s12[1]
      var hiddenPools = s13[0], setHiddenPools = s13[1]
      var refreshTick = s14[0], setRefreshTick = s14[1]
      var refreshing = s15[0], setRefreshing = s15[1]
      var lastSyncAt = s16[0], setLastSyncAt = s16[1]
      var returnTab = s17[0], setReturnTab = s17[1]
      /** 池折叠切换：在收起清单里增删该 workspace_key（不可变更新，保 memo 引用比较有效） */
      var onTogglePool = React.useCallback(function (wsKey) {
        setHiddenPools(function (prev) {
          return prev.indexOf(wsKey) === -1 ? prev.concat([wsKey]) : prev.filter(function (k) { return k !== wsKey })
        })
      }, [])

      /**
       * 手动刷新（t-0119）：立即拉一轮，不改自动节奏。
       *
       * 语义边界（写清楚免得被当成「暂停轮询」）：
       *   · 只**追加**一次即时拉取，自适应自动档照旧（effect 重跑后重新计时）；
       *   · `refreshing` 仅做按钮禁用，防连点堆请求；它不阻断自动轮询；
       *   · 与 ETag 无关：effect 重跑时 got 全归零 → 强制全量 GET（这正是「刷新」该有的行为）。
       */
      var onManualRefresh = React.useCallback(function () {
        setRefreshing(true)
        setRefreshTick(function (n) { return n + 1 })
      }, [])

      // 轮询数据走 useStable：内容没变就保留旧引用 → React 跳过整棵子树重渲染。
      // 空闲时总线不动，界面也就不动（此前每 2s 无条件 setState，白白重建 203 个单元格）。
      var snapSt = useStable(null); var snap = snapSt[0], setSnap = snapSt[1]
      var healthSt = useStable(null); var health = healthSt[0], setHealth = healthSt[1]
      var courtSt = useStable(null); var court = courtSt[0], setCourt = courtSt[1]
      // V8 总线桥（M4）：桥状态同样是跨工作区全局的，单独一条轮询
      var bridgeSt = useStable(null); var bridge = bridgeSt[0], setBridge = bridgeSt[1]

      var aliveRef = React.useRef(true)

      React.useEffect(function () {
        aliveRef.current = true
        return function () { aliveRef.current = false }
      }, [])

      /**
       * 廉价「变了没」指纹：只需少量标量，不做深比较（那条路每 2s 跑太贵）。
       * 任一 state 因 useStable 判等而保留旧引用时，指纹自然不变。
       */
      function dataFingerprint() {
        var parts = []
        if (snap) parts.push(snap.task_count, snap.event_stats ? snap.event_stats.total : 0, snap.chronicle ? snap.chronicle.length : 0)
        if (court) parts.push(court.active ? court.active.length : 0, court.foreign_count || 0, court.event_stats ? court.event_stats.total : 0)
        if (wsList) parts.push(wsList.workspaces ? wsList.workspaces.length : 0)
        if (health && health.bus) parts.push(health.bus.pid || 0)
        // 桥状态：心跳档位 + 最近投递数 + 待补投数 + 水位 + 账数（任一变化都该重渲染）
        if (bridge) {
          parts.push(
            bridge.present ? 1 : 0,
            bridge.heartbeat ? bridge.heartbeat.tone : '',
            bridge.recent ? bridge.recent.length : 0,
            bridge.pending ? bridge.pending.count : 0,
            bridge.watermark ? bridge.watermark.bridge_seq : 0,
            bridge.ledgers ? bridge.ledgers.length : 0,
          )
        }
        return parts.join('|')
      }

      // 轮询：workspaces + health + court 每轮都取；snapshot 只取当前工作区
      React.useEffect(function () {
        var timer = null
        var cancelled = false
        var idleStreak = 0 // 连续「无变化」轮数 → 自适应退避

        /**
         * 「本实例手里有没有这份数据」——决定能否走条件请求。
         *
         * 为什么放在 effect 内而不是读 state：本 effect 只依赖 [activeKey]，
         * 闭包里读 wsList/snap 会拿到**旧渲染的**值（stale closure）。
         * 而这里要的语义恰好是「本实例自挂载以来收过没有」——
         * effect 重跑（activeKey 变化）或组件重挂载时归零，正是所需。
         *
         * 面板关掉再打开 = 新实例 = 这里全 false = 强制全量 GET，
         * 于是不会出现「304 但本地无数据」导致的空白面板。
         */
        var got = { workspaces: false, health: false, court: false, bridge: false, snap: "" }
        // U7（t-0509 P1 修）：本轮失败标志——**必须用局部变量，不能读 err state**。
        // err 是 state，而本 effect 依赖只有 [activeKey, refreshTick]，闭包里读到的是
        // effect 创建时的旧 err：失败轮会照写「最后刷新」（承诺失效），切 ws 后若闭包里
        // 恰好是旧的非空 err 则可能**永久不写**（时间戳停在切换前，误导更甚）。
        // ⚠ 已知时序窗口（t-0510 P2-②，挂账中）：判定点固定在 snapshot 落定那一刻，
        //   晚于它落地的失败不计入本轮；且无 fetch 超时，某路 >2s 可跨轮污染。
        //   正解＝Promise.allSettled 后统一判定＋先定「部分失败」语义。
        //   详见 docs/挂账盘点-20261208.md §十一之二——动本区前先读那节。
        var roundFailed = false

        function step() {
          if (cancelled) return
          var hidden = typeof document !== 'undefined' && document.hidden
          // 基础间隔：可见 2s / 隐藏 6s；连续无变化再逐级退避，上限 IDLE_MAX_MS。
          // 理由：总线多半时间是静的，2s 一次全量拉取纯属空转（4 个请求 × 30 次/分）。
          // 一有变化立即回到基础间隔，不会牺牲「发生时立刻看到」的手感。
          // 注意：间隔在**本轮请求全部落地后**才决定（需先知道有没有变化），此处不算。

          // 本轮是否发生真实变化（用廉价指纹比对）
          var fpBefore = dataFingerprint()
          roundFailed = false

          getJsonIfChanged(API + '/workspaces',
            function (b) {
              if (cancelled) return
              got.workspaces = true
              setWsList(b)
              setErr(null)
              // 首次或当前工作区消失时，自动落到第一个可见工作区
              if (!activeKey || !b.workspaces.some(function (w) { return w.key === activeKey })) {
                if (b.workspaces.length) setActiveKey(b.workspaces[0].key)
              }
            },
            function (e) { if (!cancelled) { roundFailed = true; setErr(String(e && e.message ? e.message : e)) } },
            got.workspaces)

          getJsonIfChanged(API + '/health',
            function (b) { if (!cancelled) { got.health = true; setHealth(b) } },
            function () { if (!cancelled) setHealth(null) },
            got.health)

          // V7 朝堂是**跨工作区全局**的（身份与 seq 空间本就全局），不随 activeKey 变
          getJsonIfChanged(API + '/court',
            function (b) { if (!cancelled) { got.court = true; setCourt(b) } },
            function () { if (!cancelled) setCourt(null) },
            got.court)

          // V8 总线桥同理：桥只绑一个会话，与「当前在看哪个工作区」无关
          getJsonIfChanged(API + '/bridge',
            function (b) { if (!cancelled) { got.bridge = true; setBridge(b) } },
            function () { if (!cancelled) setBridge(null) },
            got.bridge)

          var snapP
          if (activeKey) {
            snapP = getJsonIfChanged(API + '/snapshot?ws=' + encodeURIComponent(activeKey),
              function (b) { if (!cancelled) { got.snap = activeKey; setSnap(b); setLoading(false) } },
              function (e) { if (!cancelled) { roundFailed = true; setErr(String(e && e.message ? e.message : e)); setLoading(false) } },
              // 切工作区时 got.snap 是别的 ws → 视为无数据 → 全量拉新的那份
              got.snap === activeKey)
          } else {
            setLoading(false)
            snapP = Promise.resolve()
          }

          // 等本轮全部落地后判断有无变化，决定下一轮间隔
          Promise.resolve(snapP).then(function () {
            if (cancelled) return
            // 手动刷新按钮复位（t-0119）：本轮拉取已落地（含失败路径——onError 也走到这里），
            // 故无论成败都解锁，避免一次失败把按钮永久按死。
            setRefreshing(false)
            // U7：只有本轮真的拿到过数据才更新「最后刷新」（roundFailed 是**本轮局部**标志，
            // 不受陈旧闭包影响）。失败轮界面仍显示上一轮的好数据，写时刻会让用户误判新鲜度。
            if (shouldStampSync(roundFailed)) setLastSyncAt(Date.now())
            var fpAfter = dataFingerprint()
            if (fpAfter === fpBefore) {
              idleStreak += 1
            } else {
              idleStreak = 0
            }
            timer = setTimeout(step, hidden
              ? POLL_HIDDEN_MS
              : (idleStreak === 0
                  ? POLL_MS
                  : Math.min(POLL_MS * Math.pow(2, Math.min(idleStreak, 4)), IDLE_MAX_MS)))
          })
        }

        step()
        return function () {
          cancelled = true
          if (timer !== null) clearTimeout(timer)
        }
        // refreshTick 进依赖：点「刷新」→ 本 effect 重跑 = 清掉旧 timer + 立即 step() 一轮全量拉取。
        // 注意 `got` 在新一轮里全部归零 → 强制走全量 GET（不发 If-None-Match），
        // 这正是手动刷新要的语义：不依赖 ETag 判断，无条件重取一次。
      }, [activeKey, refreshTick])

      var ws = wsList && wsList.workspaces ? wsList.workspaces : []
      var collapsed = wsList && wsList.collapsed ? wsList.collapsed : []
      var idleWs = wsList && wsList.idle ? wsList.idle : []
      var bus = (health && health.bus) || (wsList && wsList.bus) || {}
      var hz = bus.healthz
      var busTone = hz && hz.body && hz.body.status === 'ready' ? 'ok' : bus.lock_present ? 'warn' : 'bad'
      var busText = hz && hz.body && hz.body.status === 'ready'
        ? '总线 ok · :' + bus.port
        : bus.lock_present
          ? '总线异常 · :' + bus.port
          : '总线未运行'

      var hh = snap ? snap.health : null
      var silentRed = hh ? hh.silent_red : 0

      // agent_id → 朝堂行 的索引（任务树/详情用官职徽标）
      // court 引用不变时复用同一个索引对象——否则每次渲染都新建，
      // 传给 memo 视图的 courtIndex 恒为新引用，memo 会被这一项全部击穿。
      var courtIndex = React.useMemo(function () {
        var idx = {}
        if (court && court.court) {
          for (var ci = 0; ci < court.court.length; ci++) {
            var cc = court.court[ci]
            if (cc.agent_id) idx[cc.agent_id] = cc
          }
        }
        return idx
      }, [court])

      var es = snap ? snap.event_stats : null

      /** 选中任务；从 V7 点进来时同时跳到 V1 任务树，否则用户会停在朝堂看不到详情 */
      function onSelectTask(taskId, toTab) {
        setSelected(taskId || null)
        // U5 案 A（12-11 UI 批）：跳走时记住来源 tab，V1 顶部出一条「← 回值房」面包屑。
        // 原先点持有任务单号直接切走 V7，读者丢失「刚才在看谁」的上下文；给一条返回路径，
        // 比把详情塞进 V7 抽屉（需抽 useTaskDetail＋破 memo）成本低得多。
        if (toTab) {
          if (tab !== toTab) setReturnTab(tab)
          setTab(toTab)
        }
      }

      /**
       * 切 tab（U5 案 A，t-0512 P2-②）：**任何显式切 tab 都要清返回来源**。
       * 原实现只在面包屑点击时清，于是 V7→V1（面包屑出现）→ 点 tab 条切 V6 → 再回 V1，
       * 面包屑仍挂着「← 回值房(V7)」——那是陈旧的来源，读者点它会被送回一个自己已经离开的上下文。
       * 语义：面包屑只表示「我是从哪被推进 V1 的」，一旦用户自己换了 tab，这条线索就失效。
       */
      function onTabSwitch(nextTab) {
        setReturnTab(null)
        setTab(nextTab)
      }
      // 稳定引用：onTabSwitch 经 MiddleColumn → V7 的 onTab 使用；若每次渲染新建，
      // 任何含它的 memo 比较都会恒判不等（与 onReturn 同源问题）。
      var onTabSwitchStable = React.useCallback(onTabSwitch, [])

      /**
       * 面包屑回退动作（U5 案 A，t-0512 P2-①）：必须 useCallback 稳定引用。
       * 原先写成内联闭包 → 每次渲染都是新函数 → memo 比较器 `prev.onReturn === next.onReturn`
       * 恒为 false → V1–V6 全部恒判不等，本批加的 returnTab/ws 两臂等于白加（memo 完全失效）。
       */
      var onReturnToSource = React.useCallback(function () {
        setTab(returnTab || 'V7')
        setReturnTab(null)
      }, [returnTab])

      /**
       * 返回对话。机制同常用语插件（dsh-quick-send client.js:975-1000）：
       * layout.selectPanel(null) —— 契约里 null 即「显示 Conversation」。
       * 面板本身是只读的，没有未保存内容，故无需二次确认。
       */
      function backToChat() {
        var layout = typeof ctxGet === 'function' ? ctxGet('layout') : undefined
        if (layout && typeof layout.selectPanel === 'function') {
          try {
            layout.selectPanel(null)
          } catch (e) {
            setErr('返回对话失败：' + String(e && e.message ? e.message : e))
          }
        } else {
          setErr('返回对话失败：layout 服务不可用（宿主版本不支持 selectPanel）')
        }
      }

      // 当前工作区的身份锚点（切换时这里会变，给「我换了个区」一个明确落点）
      var activeWs = null
      for (var ai = 0; ai < ws.length; ai++) if (ws[ai].key === activeKey) activeWs = ws[ai]

      return h(
        'div',
        { className: 'abp-root' },
        h('div', { className: 'abp-head' },
          h('button', {
            type: 'button',
            className: 'abp-back',
            title: '返回对话界面',
            onClick: backToChat,
          }, '← 对话'),
          h('span', { className: 'abp-title' }, '政事堂 · agent-bus'),
          // 手动刷新（t-0119）：页头常驻，一键即时拉一轮（不改变自动节奏）
          h('button', {
            type: 'button',
            className: 'abp-refresh',
            title: refreshing
              ? '正在拉取…'
              : '立即刷新一次（不影响自动刷新节奏；自动刷新仍按空闲程度自适应）',
            disabled: refreshing,
            onClick: onManualRefresh,
          }, refreshing ? '刷新中…' : '刷新'),
          // U7（12-11 UI 批）：最后成功刷新时刻——「刷新了没生效」和「刷新了但数据没变」
          // 是两件事，有这行时间戳才分得清。失败轮不写（见 lastSyncAt 注释）。
          h('span', {
            className: 'abp-dim abp-lastSync',
            title: '上一次成功拿到数据的时刻（失败轮不更新——失败时界面仍是上一轮的好数据）',
            // U7：含中文，按丁10/乙6 中文最小字号门用 fs2（fs1 11px 不得载 CJK）。
            style: { fontSize: 'var(--fs2)', marginLeft: '2px', whiteSpace: 'nowrap' },
          }, lastSyncAt === null ? '最后刷新 --:--:--' : '最后刷新 ' + fmtClock(lastSyncAt)),
          h(Chip, { tone: busTone, text: busText, title: hz ? '探活：总线 /healthz' : '端口取自锁文件；总线未运行' }),
          // 桥心跳 chip（M4）：桥未装就不显示，避免给不装桥的用户添噪音
          bridge && bridge.present
            ? h(Chip, {
                tone: bridge.heartbeat.tone === 'green' ? 'ok' : bridge.heartbeat.tone === 'amber' ? 'warn' : bridge.heartbeat.tone === 'red' ? 'bad' : 'mute',
                text: '桥 ' + bridge.status_text,
                title: '总线桥心跳：' + (bridge.heartbeat.age_ms === null ? '无记录' : fmtSecs(bridge.heartbeat.age_ms) + '前落盘') + '（详见 V8 总线桥）',
              })
            : null,
          hh ? h(Chip, { tone: hh.ok ? 'ok' : 'bad', text: hh.ok ? '纪律 ok' : '纪律 ' + hh.red + ' 项告警' }) : null,
          silentRed ? h(Chip, { tone: 'warn mute', text: '静音中 ' + silentRed + ' 项', title: '§5.3 观察模式：不计入健康度' }) : null,
          snap && snap.diff && snap.diff.dropped
            ? h(Chip, { tone: 'mute', text: '§3.4 丢 ' + snap.diff.dropped + ' 行', title: '磁盘为准；总线重放去重丢行，不是面板丢的（已列入「需处置」）' })
            : null,
          h('span', { style: { flex: '1 1 auto' } }),
          // 事件计数搬进「工作区条」（它属于某个工作区，不属于全局顶栏）——
          // 顶栏只留全局态（总线/桥/纪律），工作区态一律下移到 wsbar，切换时才有落点。
          h('span', { style: { flex: '1 1 auto' } }),
        ),

        // ── 身份带（idband）：切换工作区时唯一"必然变化"的一块 ──
        // 见 CSS .abp-wsbar 注释：V7 首屏其余内容全是 /court 全局数据，不变；
        // 这块把「当前在看哪一卷」钉在固定位置，切了立刻可见。
        // B 期升级（方案 §4.2 ②）：一行小字 → 46px 高、卷名 19px 宋体、左侧竖线、右对齐统计簇。
        activeKey
          ? h('div', { className: 'abp-wsbar', title: activeWs ? activeWs.key : activeKey },
              h('div', { className: 'idMain' },
                h('span', { className: 'n' }, baseName(activeKey)),
                h('span', { className: 'p' }, activeWs ? activeWs.key : activeKey)),
              h('div', { className: 'idStats' },
                snap
                  ? h('span', { className: 'c' }, snap.task_count + ' 任务')
                  : null,
                es
                  ? h('span', { className: 'c', title: '业务＝task.* 与 agent.joined；信号＝总线启动等系统噪音' },
                      es.business + ' 业务' + (es.signal ? ' · ' + es.signal + ' 信号' : ''))
                  : null,
                snap && snap.diff && snap.diff.dropped
                  ? h('span', { className: 'c', title: '磁盘为准；总线重放去重丢行，不是面板丢的（已列入「需处置」）' }, '§3.4 丢 ' + snap.diff.dropped)
                  : null))
          : null,

        err ? h('div', { className: 'abp-err' }, '⚠ ' + err) : null,

        h('div', { className: 'abp-body' },
          // 左：工作区
          h('div', { className: 'abp-col abp-left' },
            // B 期（方案 §4.2 ①）：左栏是「有哪些卷可以翻」，不是功能列表
            h('div', { className: 'abp-paneTitle' }, '卷宗' + (ws.length ? '（' + ws.length + '）' : '')),
            h('div', { className: 'abp-pane' },
              loading && !wsList ? h('div', { className: 'abp-empty' }, '加载中…') : null,
              wsList && !ws.length && !collapsed.length && !idleWs.length ? h('div', { className: 'abp-empty' }, '尚无已注册工作区') : null,
              ws.map(function (w) {
                return h('button', {
                  key: w.key,
                  type: 'button',
                  title: w.root,
                  className: cls('abp-ws', activeKey === w.key && 'on'),
                  onClick: function () { setActiveKey(w.key); setSelected(null) },
                },
                  // 目录名当主行（可读），任务数当副行——不点进去也知道有没有活
                  h('span', { className: 'abp-wsName' }, baseName(w.key)),
                  h('span', { className: 'abp-wsMeta' },
                    w.tasks ? h('span', { className: 'abp-wsTasks' }, w.tasks + ' 任务') : null,
                    h('span', { className: 'abp-dim' }, w.events + ' 事件')))
              }),
              idleWs.length
                ? h('div', { className: 'abp-folded' },
                    h('button', {
                      type: 'button',
                      className: 'abp-foldBtn',
                      title: idleWs.map(function (w) { return (w.reasons || []).join('；') }).join('\n'),
                      onClick: function () { setShowIdleWs(!showIdleWs) },
                    }, (showIdleWs ? '▾ ' : '▸ ') + '休眠支部 ' + idleWs.length + ' 个（G-idle）'),
                    showIdleWs
                      ? h('div', null, idleWs.map(function (c) {
                          return h('button', {
                            key: c.key,
                            type: 'button',
                            title: (c.reasons || []).join('\n'),
                            className: cls('abp-ws', 'collapsed', activeKey === c.key && 'on'),
                            onClick: function () { setActiveKey(c.key); setSelected(null) },
                          },
                            h('span', { className: 'abp-wsName' }, '☾ ' + baseName(c.key)),
                            h('span', { className: 'abp-wsMeta abp-dim' }, '休眠 · 说「上朝」唤醒'))
                        }),
                        h('div', { className: 'abp-foldNote' },
                          '不活跃自动休眠（展示收起，注册表零改写）；点卯／上朝或新事件即自然出组'))
                      : null)
                : null,
              collapsed.length
                ? h('div', { className: 'abp-folded' },
                    h('button', {
                      type: 'button',
                      className: 'abp-foldBtn',
                      title: (collapsed[0].reasons || []).join('\n'),
                      onClick: function () { setShowCollapsed(!showCollapsed) },
                    }, (showCollapsed ? '▾ ' : '▸ ') + '已折叠 ' + collapsed.length + ' 个（§3.5）'),
                    showCollapsed
                      ? h('div', null, collapsed.map(function (c) {
                          return h('button', {
                            key: c.key,
                            type: 'button',
                            title: (c.reasons || []).join('\n'),
                            className: cls('abp-ws', 'collapsed', activeKey === c.key && 'on'),
                            onClick: function () { setActiveKey(c.key); setSelected(null) },
                          },
                            h('span', { className: 'abp-wsName' }, '⊘ ' + baseName(c.key)),
                            h('span', { className: 'abp-wsMeta abp-dim' }, 'doctor 副作用'))
                        }),
                        h('div', { className: 'abp-foldNote' },
                          '注册表零改写，仅影响展示'))
                      : null)
                : null,
            ),
          ),

          // 中：视图（V7 朝堂与 V8 总线桥都是全局的，不依赖 snap；其余视图需要 snap）
          snap || (tab === 'V7' && court) || (tab === 'V8' && bridge)
            ? h(MiddleColumn, {
                snap: snap, tab: tab, selected: selected, onTab: onTabSwitchStable, onSelect: onSelectTask,
                court: court, showForeign: showForeign, onToggleForeign: setShowForeign,
                showDormant: showDormant, onToggleDormant: setShowDormant,
                hiddenPools: hiddenPools, onTogglePool: onTogglePool,
                courtIndex: courtIndex, bridge: bridge,
                // B3/P1：详情按需拉取所需（列表只带精简字段）
                apiBase: API, ws: activeKey,
                // U5 案 A（12-11 UI 批）：V1 返回面包屑的来源与回退动作
                returnTab: returnTab,
                onReturn: onReturnToSource,
              })
            : h('div', { className: 'abp-col abp-mid' }, h('div', { className: 'abp-pane' },
                h('div', { className: 'abp-empty' }, activeKey ? (loading ? '加载中…' : '无数据') : '请选择工作区'))),

          // 右：断言
          snap ? h(RightColumn, { snap: snap }) : h('div', { className: 'abp-col abp-right' }),
        ),
      )
    }

    /** 侧栏图标：宿主已包 onClick → layout.selectPanel(id)，这里补兜底。 */
    function SidebarIcon(props) {
      var onClick = function (e) {
        if (props && typeof props.onOpen === 'function') return props.onOpen(e)
        if (props && typeof props.onClick === 'function') return props.onClick(e)
        try {
          var layout = typeof ctxGet === 'function' ? ctxGet('layout') : undefined
          if (layout && typeof layout.selectPanel === 'function') layout.selectPanel(PANEL_ID)
        } catch (_) { /* 服务缺席时静默 */ }
      }
      return h('span', {
        title: '政事堂 · agent-bus 总线观测',
        onClick: onClick,
        style: {
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          cursor: 'pointer', lineHeight: 1, fontSize: 'var(--fs3)',
        },
      }, '📜')
    }

    // ── 明暗方案（E 期）：跟随宿主 theme 服务，退化则保持暗色 ─────────────────
    //
    // 为什么是「跟随宿主」而不是「面板自己的开关」（任务书④的两条路）：
    // 宿主的 client `theme` 服务**可探测**——`getTheme()` 回 ThemeSnapshot，其中
    // `active.colorScheme` 就是 'light' | 'dark'，且有 `theme/change` 事件持续上报。
    // 既然是可探测的，就没必要让用户在本面板里再多维护一个开关（多一个开关 =
    // 多一处可以与宿主不一致的状态）。面板是观测面，不该有独立于宿主的主题偏好。
    //
    // 为什么不用 `@media (prefers-color-scheme: light)`：
    // 宿主有「系统／亮／暗」三档偏好。用户 OS 是亮、却手选暗时，media query 会把
    // 面板点亮 —— 那是"跟随操作系统"，不是"跟随宿主"。两者在宿主的 `system` 偏好下
    // 恰好一致，正是这种巧合让 media query 看起来能用；一旦用户手选，它就错了。
    //
    // 退化路径（theme 服务缺席 / 拿不到 document.documentElement）：
    // 不设属性 → 只走 `.abp-root` 的暗色 token → 与 E 期之前**逐像素相同**。
    // 即"探测不到就什么也不变"，绝不猜。

    /** ThemeSnapshot → 'light' | 'dark'。任何取不到的情形一律 'dark'（保守=现状）。 */
    function schemeOf(snapshot) {
      try {
        if (snapshot && snapshot.active && snapshot.active.colorScheme === 'light') return 'light'
      } catch (e) { /* 快照形状变了就按暗色办 */ }
      return 'dark'
    }

    /** 把方案写到 <html data-abp-scheme>；CSS 侧只认这个属性，不认别处。 */
    function applyScheme(scheme) {
      try {
        if (typeof document === 'undefined' || !document.documentElement) return false
        document.documentElement.setAttribute('data-abp-scheme', scheme === 'light' ? 'light' : 'dark')
        return true
      } catch (e) {
        return false
      }
    }

    // ── apply ───────────────────────────────────────────────────────────────
    function apply(ctx, config) {
      var slots = ctx && ctx.slots
      if (slots === undefined) return

      ctxGet = typeof ctx.get === 'function' ? function (k) { return ctx.get(k) } : null

      var styleEl = document.createElement('style')
      styleEl.textContent = CSS
      document.head.appendChild(styleEl)
      ctx.effect(function () {
        return function () { if (styleEl.parentNode) styleEl.parentNode.removeChild(styleEl) }
      })

      // ── 明暗跟随（E 期）──
      // `theme` 是**可选**依赖：不进 exports.inject（那是硬依赖，会让没装 theme 的组合
      // 整块面板不加载）。本宿主 ctx.get 对未声明名会抛错，故包 try/catch —— 这正是
      // 把硬依赖真正变成"可选"的办法（ocdup client.js v1.5.3 踩过这个坑并留了注释）。
      var themeSvc = null
      try { themeSvc = typeof ctx.get === 'function' ? ctx.get('theme') : undefined } catch (e) { themeSvc = null }
      if (themeSvc && typeof themeSvc.getTheme === 'function') {
        applyScheme(schemeOf(themeSvc.getTheme()))
        // 持续同步：宿主切偏好 / OS 翻转（偏好在 system 时）都会走这条事件
        if (typeof ctx.on === 'function') {
          var offTheme = ctx.on('theme/change', function (snapshot) { applyScheme(schemeOf(snapshot)) })
          ctx.effect(function () {
            return function () {
              try { if (typeof offTheme === 'function') offTheme() } catch (e) { /* 已解绑 */ }
              // 卸载时把属性撤掉：面板没了还留着 data-abp-scheme 是别人的 DOM 污染
              try { if (document.documentElement) document.documentElement.removeAttribute('data-abp-scheme') } catch (e) { /* 无 DOM */ }
            }
          })
        }
      }

      // 【必须严格同值】侧栏图标 id 与 main key 都用 PANEL_ID
      slots.inject('sidebar.panellist', function () {
        return slots.register(
          { name: 'sidebar.panellist', id: PANEL_ID, order: 71, label: function () { return '政事堂' } },
          SidebarIcon,
        )
      })
      slots.inject('main', function () {
        return slots.register({ name: 'main', key: PANEL_ID }, AgentBusPanel)
      })

      console.log('[agent-bus-panel] client ready (panel id: ' + PANEL_ID + ')')
    }

    module.exports = {
      name: 'wenliang9527-agent-bus-panel',
      // 只依赖 slots：没有 slots 就没有地方挂面板，硬依赖是对的（与 Host 半区的
      // webServer 不同——那里降级仍能装 agent 工具，这里降级毫无意义）。
      inject: ['slots'],
      PANEL_ID: PANEL_ID,
      API: API,
      TABS: TABS,
      apply: apply,
      AgentBusPanel: AgentBusPanel,
      SidebarIcon: SidebarIcon,
      // 供测试直接验证「是否允许发条件请求」这条判据（见 client.test.mjs）。
      // 不导出 ETAG_CACHE 本体：外部不应能改缓存，只能问「该不该带 header」。
      __shouldSendConditional: shouldSendConditional,
      // 供测试跑真实取数路径（含 fetch → 304 判定 → 是否调 onBody）。
      // 导出它是为了能写「模拟面板重开两次」的端到端用例——
      // 只测 shouldSendConditional 会漏掉「getJson 到底有没有接上这条判据」。
      __getJsonIfChanged: getJsonIfChanged,
      // 供测试验证**渲染结构**（分组层级）。语法对≠结构对：
      // 本轮改分组时我一度把「组三」插进了「组二」内部，`node --check` 照样通过。
      // 只有把组件真渲染一遍、数 groupHead 的层级顺序，才能发现这种错位。
      __ViewCourt: ViewCourt,
      // t-0519（断言行 .s 直挂修正）：右栏也导出供结构断言——间距类缺陷必须看
      // **真渲染树的 flex 直接子项数**，不能对着 CSS 推演（t-0514/t-0519 两轮同栽）。
      __RightColumn: RightColumn,
      // D 期：导出其余视图，供出「八视图同一案卷语法」的渲染图与守门用例复用。
      // 与 __ViewCourt 同理——这些是**组件真输出**，不是手搭的示意。
      __ViewTree: ViewTree,
      __ViewReplay: ViewReplay,
      __ViewSeal: ViewSeal,
      __ViewHeartbeat: ViewHeartbeat,
      __ViewChronicle: ViewChronicle,
      __ViewBridge: ViewBridge,
      // E 期：明暗方案的纯函数判定，供守门用例覆盖「取不到快照时一律暗色」的退化路径。
      // 只导出判定不导出 applyScheme —— 后者会改 DOM，测试不该有副作用。
      __schemeOf: schemeOf,
      // U7（t-0509 P2）：抽出的判据供行为断言直调两臂（不再用源码字面钉实现行）。
      __shouldStampSync: shouldStampSync,
      __fmtClock: fmtClock,
    }
    return module.exports
  },
})
