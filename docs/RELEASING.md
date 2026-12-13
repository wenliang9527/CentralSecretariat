# 发布流程（RELEASING）

> 本卷给维护者：从主仓到公开快照、GitHub Release、npm 的完整发布链。
> 公开仓的 CI 只做验证，**发布在本地完成**——`release.yml` 不随快照，`gh release` 与 `npm publish` 都由维护者执行。

## 0. 前置

- Node ≥ 22.5；工作树干净；`npm ci` 已装。
- npm 已登录官方源：`npm whoami --registry=https://registry.npmjs.org/` 应回账号名。
  （本机默认 registry 可能是镜像；发布必须显式 `--registry=https://registry.npmjs.org/`。）
- 最近一次 `main` 的 CI 七 job 全绿；有在飞检单先收口。

## 1. 升段

版本号**单真源**＝`server/package.json`（代码运行时读包，不另写字面量）：

- `server/package.json` 与 `server/package-lock.json`（`version` 两处）同步 bump；
- `CHANGELOG.md`：保留空的 `## [Unreleased]` 段（这是锚，只出现一次），新增 `## [X.Y.Z] - YYYY-MM-DD`；
- 本轮检单/方案卷入库；提交信息写清版本与主内容。

## 2. 本地门禁

```bash
npm test                 # 全量矩阵（30 套件；Windows 全套，非 Windows 走 POSIX profile）
npm run format:check     # prettier
npm run docs:check       # 死链扫描
```

三项全绿再进下一步。失败时先修，不要先生成快照。

## 3. 重导快照

```bash
rm -rf export/oss-snapshot      # 导出器拒绝覆写，先删
node tools/export-oss.mjs
```

判据：末行出现「扫描门 PASS（零命中）」。导出器会做净化替换与导出期死链剥除；
公开索引 `docs/README.md` 自动裁掉「内部引用」行与空节。

## 4. 镜像到公开快照仓

```bash
MSYS2_ARG_CONV_EXCL="*" robocopy export/oss-snapshot export/oss-ci /MIR /XD .git
cd export/oss-ci
git add -A
git commit -m "vX.Y.Z：<一句话>（主仓 <主仓短 SHA>）"
git push origin main
```

`/XD .git` 不可省——裸 `/MIR` 会把公开仓的 `.git` 换掉（origin/history/tags 全失）。

## 5. 等 CI 绿

```bash
gh run list -L 3                         # 找到本次 SHA 的 run
gh run watch <run-id> --exit-status      # 七 job 全绿才算过
```

七 job：`snapshot` / `test (22)` / `test (24)` / `macos (22)` / `macos (24)` / `lint-format-coverage` / `crossplatform`。

## 6. 生成发布候选三资产（在公开快照仓目录内）

以下命令在 §4 已 `cd export/oss-ci` 的目录里执行。**发布包必须从公开快照树出**：

```bash
npm ci --prefix server                  # 快照仓的依赖（每次重导镜像会清掉，发布前装）
npm --prefix server run build           # 确保 dist 与源码同步
node tools/release-candidate.mjs        # 默认输出 artifacts/release-candidate（已被 .gitignore 盖住）
```

得到：`<pkg>-X.Y.Z.tgz`、`sbom.spdx.json`、`SHA256SUMS`、`candidate.json`。
核对 `candidate.json` 的 `version` 与 `sha256`；tgz 的 `package.json` 应已去掉 `private`。

- 在主仓运行会被拒绝（`拒绝生成发布候选：本树不是公开快照树`）。公开快照经导出器的净化替换与
  泄露扫描门，主仓没有——从主仓出包会把本机真实 agent id、session tag、机器路径随包发到 npm。
  2026-12-13 实锚：0.3.4 及更早版本的候选都出自主仓，带着这些内容发布了。
- 发布包因此与 Release 的 tag 同源：包内文件都来自该 tag 检出树的构建。

## 7. GitHub Release

```bash
gh release create vX.Y.Z \
  --target <CI 绿的全哈希> \
  -t "vX.Y.Z —— <标题>" \
  -F <release-notes.md> \
  artifacts/release-candidate/<pkg>-X.Y.Z.tgz \
  artifacts/release-candidate/sbom.spdx.json \
  artifacts/release-candidate/SHA256SUMS
```

- `--target` 只吃**全哈希**，短 SHA 会 422；
- tag 与 CHANGELOG 的 `[X.Y.Z]` 对齐；
- Release notes 建议直接摘 CHANGELOG 该节；**首段先写「对使用者意味着什么」**（升级后能感知的变化），
  内部任务号/批次代号可以留，但不要当主语——读者是外部用户。

## 8. npm 发布（推荐，与 Release 同版本）

```bash
npm publish artifacts/release-candidate/<pkg>-X.Y.Z.tgz \
  --registry=https://registry.npmjs.org/ --access public
```

- **不要**从源码树 `npm publish`（`server/package.json` 是 `private:true`，会撞 EPRIVATE）；
- 必须发 candidate tarball（sha256/SBOM 已审计）。

### 判据（唯一可信）

```bash
curl -s -o /dev/null -w "%{http_code}\n" \
  "https://registry.npmjs.org/@<scope>%2F<pkg>/X.Y.Z"   # 期望 200
```

- `npm view` 可能命中客户端缓存，**不作为判据**；
- 首次 publish 后 registry 有传播窗（大包 5~15 分钟）；
- 重发报 `409 Cannot publish over previously staged version` ＝**已受理，不是失败**——
  等传播即可，**不要升版重发**；
- 403/OTP 类错误＝token 未开 Bypass 2FA 或需 `npm login`，先修凭据。

## 9. 发布后

- `gh release view vX.Y.Z` 核对三资产与 target；
- **核对镜像源同步**：`npm view @wenliang9527/agent-bus version --registry=https://registry.npmmirror.com/`
  应等于新版本；滞后不影响官方源用户，但国内默认源用户会拿到旧版——滞后超过一天时可在
  npmmirror 包页点「SYNC NOW」（这是第三方站点动作，维护者自行决定）；
- 挂账卷/记忆补记本轮发布线；
- 公开仓 About 的 description/topics 变更**不在**快照里，用 `gh repo edit` 直接设置。

## 附：常见失败

| 现象 | 含义 | 处置 |
|---|---|---|
| CI 七 job 任一红 | 快照树有问题 | 主仓修 → 重导 → 重推（勿直接改 oss-ci） |
| `release-candidate.mjs` 报「本树不是公开快照树」 | 在主仓出了包 | 回到 §4 的快照仓目录，按 §6 执行 |
| `gh release create` 422 | `--target` 用了短 SHA | 换全哈希 |
| npm `EPRIVATE` | 从源码树发布了 | 改发 candidate tgz |
| npm 409 staged | 已受理、传播中 | 等 5~15 分钟，勿升版 |
| npm 版本端点仍 404 超过 30 分钟 | 极少数「幽灵暂存」（npm/cli#9889） | 升 patch 重发，并记录被烧掉的版本号 |
