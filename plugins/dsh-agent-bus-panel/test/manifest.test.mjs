// manifest.test.mjs — 清单文件「无 BOM」护栏（2026-11-20 实证事故的回归锁）
//
// 事故：t-0119 改 package.json 时被 PowerShell 5.1 的 `-Encoding UTF8` 写入 UTF-8 BOM
// （首字节 EF BB BF）。DSH 侧 `JSON.parse` 读到 BOM 直接抛
//   SyntaxError: Unexpected token '\uFEFF', "﻿{\n  \"name\"..." is not valid JSON
// 后果不是报错而是**静默降级**：插件在「插件」列表里 availability=missing、rows=[]、
// enabled 被压成 false，侧栏图标与中央面板一起消失——只有 pnpm.log 里一行 warning，
// 界面上看不出任何原因。
//
// node 自己 load 模块时会剥 BOM，所以面板 358 条用例全绿也照样没能发现，
// 因此这条检查必须独立存在：直接读字节，不经 JSON.parse。

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
const PKG_DIR = join(HERE, '..')

/** 待检清单：DSH 会用 JSON.parse 直读的几个文件。 */
const MANIFESTS = ['package.json', 'dsh-plugin.naming.json']

const BOM = [0xef, 0xbb, 0xbf]

test('清单文件不得带 UTF-8 BOM（DSH 的 JSON.parse 不剥 BOM，会静默 deny 整个插件）', () => {
  for (const name of MANIFESTS) {
    const bytes = readFileSync(join(PKG_DIR, name))
    const head = [bytes[0], bytes[1], bytes[2]]
    assert.notDeepEqual(
      head,
      BOM,
      `${name} 首字节是 UTF-8 BOM（EF BB BF）。` +
        `PowerShell 5.1 的 \`Set-Content -Encoding UTF8\` / \`Out-File\` 默认写 BOM，` +
        `改这个文件请用 [System.IO.File]::WriteAllText 或 WriteAllBytes 显式写无 BOM 的 UTF-8。`,
    )
  }
})

test('清单仍是可解析的 JSON（BOM 之外的第二道：内容本身没被写坏）', () => {
  for (const name of MANIFESTS) {
    const raw = readFileSync(join(PKG_DIR, name), 'utf8')
    assert.doesNotThrow(() => JSON.parse(raw), `${name} 不是合法 JSON`)
  }
})

test('package.json 的 dsh 声明齐全（host + client 两个半区，缺一则面板只挂一半）', () => {
  const pkg = JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8'))
  assert.equal(pkg.name, '@wenliang9527/dsh-agent-bus-panel')
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(pkg.dsh.client.platform, 'web')
  // 面板靠 sidebar.panellist 与 main(keyed) 两个 slot 同时注册才成「图标 + 面板」，
  // 由 client.js 自带，这里只钉住 client 半区没被摘掉。
  assert.ok(typeof pkg.main === 'string' && pkg.main.length > 0)
})
