// sensitive-gate.ts 微测（coverage 门回血件：funcs 60/branches 69.56 未达首期档 65/70 的短板面）。
// 四函数纯词面逻辑直测；同时注册 tools/test-coverage.mjs COVERAGE_SUITES＋tools/test-all.mjs 矩阵。
// 词表双向对账守恒（acc-50⑤）不在此卷（已有），本卷只测判定语义面。
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  sensitiveHitOf,
  imperialApprovalOf,
  sensitiveGateHitOf,
  SENSITIVE_PATTERNS_EN,
  SENSITIVE_PATTERNS_ZH,
} from "../../src/bus/sensitive-gate.js";

describe("sensitiveHitOf 英文词边界", () => {
  test("破坏性/环境/密钥类命中", () => {
    assert.equal(sensitiveHitOf("rm -rf /tmp/x"), "rm -rf");
    assert.equal(sensitiveHitOf("先 git reset --hard 再说"), "git reset --hard");
    assert.equal(sensitiveHitOf("please deploy now"), "deploy");
    assert.equal(sensitiveHitOf("api_key=xxx"), "api_key");
    assert.equal(sensitiveHitOf("bearer token"), "bearer");
    assert.equal(sensitiveHitOf("set .env file"), ".env");
  });
  test("原文切片大小写保真（t-0305 P2-6）", () => {
    assert.equal(sensitiveHitOf("RM -RF now"), "RM -RF");
    assert.equal(sensitiveHitOf("DEPLOY it"), "DEPLOY");
  });
  test("下划线组合词仍命中（边界类含下划线）", () => {
    assert.equal(sensitiveHitOf("run drop_table"), "drop");
  });
  test("词内子串不误伤（dropdown/backdrop/secretary）", () => {
    assert.equal(sensitiveHitOf("use dropdown menu"), undefined);
    assert.equal(sensitiveHitOf("backdrop color"), undefined);
    assert.equal(sensitiveHitOf("secretary said"), undefined);
  });
  test("中文词命中＋多命中只报第一项（先英后中）", () => {
    assert.equal(sensitiveHitOf("格式化磁盘"), "格式化");
    assert.equal(sensitiveHitOf("同步到生产环境"), "生产");
    assert.equal(sensitiveHitOf("rm -rf 之后格式化"), "rm -rf", "英文词表先于中文");
    assert.equal(sensitiveHitOf("hello world"), undefined);
  });
});

describe("imperialApprovalOf 御批文法判据（v4 完整形态才认）", () => {
  test("完整文法 [御批:已准 yyyy-MM-dd] → true", () => {
    assert.equal(imperialApprovalOf("已获 [御批:已准 2026-12-09] 授权"), true);
  });
  test("裸标记/无日期/占位符/半角冒号 → false（三逃逸面）", () => {
    assert.equal(imperialApprovalOf("有 [御批:已准] 就行"), false, "无日期＝裸标记不开闸");
    assert.equal(
      imperialApprovalOf("文法 [御批:已准 <yyyy-MM-dd>] 原文"),
      false,
      "占位符不匹配＝检单引用不误开闸",
    );
    assert.equal(imperialApprovalOf("[御批：已准 2026-12-09]"), false, "全角冒号不匹配");
    assert.equal(imperialApprovalOf("无任何标记"), false);
  });
});

describe("sensitiveGateHitOf 豁免面", () => {
  const HIT_INTENT = "部署到生产";
  test("无豁免 → 正常命中", () => {
    assert.equal(sensitiveGateHitOf(HIT_INTENT), "生产", "ZH 词表顺序「生产」先于「部署到」");
  });
  test("exemptIntent 带完整御批 → undefined（唯一官方出口）", () => {
    assert.equal(sensitiveGateHitOf(HIT_INTENT, "已获 [御批:已准 2026-12-09] 授权"), undefined);
  });
  test("exemptIntent 带裸标记 → 仍命中（不开闸）", () => {
    assert.equal(sensitiveGateHitOf(HIT_INTENT, "有 [御批:已准] 依据"), "生产");
  });
  test("词表导出面冻结锚（双向对账守恒的最小锚）", () => {
    assert.ok(SENSITIVE_PATTERNS_EN.includes("rm -rf"));
    assert.ok(SENSITIVE_PATTERNS_ZH.includes("格式化"));
  });
});
