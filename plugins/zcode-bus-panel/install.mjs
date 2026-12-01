// install.mjs — bus-panel 安装指引（正规 CLI 流）。
//
// 本插件经 zcode 官方 CLI 安装（勿手改注册表——首装手搓 marketplace 目录 lessons：插件装载
// 只认 cache/＋installed_plugins.json，手搓目录不生效）：
//
//   ①仓库市场清单已就位：plugins/marketplace.json（source 指向 ./zcode-bus-panel）
//   ②注册市场：   node <Zcode 安装目录>/resources/glm/zcode.cjs plugins marketplace add ^
//                 "<repo 根>/plugins"
//   ③安装＋启用： node <Zcode 安装目录>/resources/glm/zcode.cjs plugins install bus-panel@centralsecretariat-local
//                 （install 即 enabled；核对 plugins list 应见 mcp: plugin:bus-panel:bus-panel）
//   ④生效粒度＝新开会话（老对话不加载）；会话里调 panel 工具打开面板。
//
// 构建前置：panel/ 下 npm install && npm run build（dist 必须先于安装；漂移哨兵 test/bundle-fresh.test.mjs）。
console.log("bus-panel 安装走 zcode CLI（见本文件头部注释四步）。本脚本仅作指引，不再手拷目录。");
