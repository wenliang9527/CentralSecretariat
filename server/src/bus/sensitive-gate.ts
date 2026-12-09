// 敏感门＋敏感词表（B 级拆分 B1 顶层纯件，2026-11-28，拟案 v2 §1.4；QX-03① 再拆：错误码＋BusError
// 出册 bus/errors.ts，t-0484——本件 re-export 保 API，chain/duty/verdict 的 import 面零变化）。

// 错误码＋BusError 出册 bus/errors.ts（QX-03① 拆分，t-0484）——此处 re-export 保 API。
export { ERROR_CODES, type ErrorCode, BusError } from "./errors.js";

// 敏感门词表（v3·御史 t-0302 §五产出；t-0304 检 P2-5 词边界；t-0305 复审导出＝acc-50 双向对账）。
// 与 server/templates/skill-body.md「敏感门」节同源——acc-50⑤ 双向机器对账守恒，两边口径改动
// 须同批（同 watch-guard ZOMBIE_ROUNDFAILS 先例），勿单边改。
export const SENSITIVE_PATTERNS_EN = [
  "rm -rf", "git reset --hard", "force push", "drop", // 破坏性
  "production", "deploy", // 环境
  "api_key", "access_token", "secret", "bearer", "credentials", ".env", // 密钥（小写化存储，匹配两侧同 lower）
] as const;
export const SENSITIVE_PATTERNS_ZH = ["格式化", "生产", "线上", "部署到", "密钥", "批量删除", "目录级重写"] as const;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
// 第一命中项（先英文后中文＝报错优先序；章程「多命中只写第一项」）。英文边界类 [^a-z0-9]
// 含下划线：下划线组合词仍命中，dropdown/backdrop/secretary 不误伤。返回**原文切片**（大小写
// 保真——t-0305 复审 P2-6：lower 匹配但回显原文，Bearer/PRODUCTION 报错可原文搜到）。
export function sensitiveHitOf(text: string): string | undefined {
  const lower = text.toLowerCase();
  for (const pat of SENSITIVE_PATTERNS_EN) {
    const m = new RegExp(`(^|[^a-z0-9])(${escapeRegExp(pat)})([^a-z0-9]|$)`, "i").exec(lower);
    const lead = m?.[1];
    const word = m?.[2];
    if (m !== null && lead !== undefined && word !== undefined) {
      return text.slice(m.index + lead.length, m.index + lead.length + word.length); // 原文切片
    }
  }
  return SENSITIVE_PATTERNS_ZH.find((pat) => text.includes(pat));
}
// 敏感门建单闸共享体（v3·t-0305 复审 P1-3 吸收：**御批是唯一官方出口**——v2 的「改措辞避词」
// 处置删除，字面闸可绕天性下官方教导绕行＝闸自愿（左相实测台账 286 单真阳性 0/误伤 2，闸定位
// ＝纪律层失守时的机器兜底非拦截器，强制性须归位）。opDelegate 与 spawnChainLink 两机器建单
// 源头同走本函数（t-0305 复审 P1-1：链单的 acceptance/next.intent 自由文本同面）；催办单 intent
// 纯系统模板无自由文本＝天然不命中，不装闸（复审 §二之催办单判读）。中文项裸子串的误伤面
// （P2-5 遗留）显式接受：闸是防线不是精确过滤器，误伤走御批豁免。
// 御批文法判据（v4·t-0306 P2-3／t-0322 裁点3-2 收口）：裸子串 includes「提到就豁免」有三逃逸——
// 裸标记无日期／描述性提及（检单引用文法原文）／acceptance 塞标记。章程文法 [御批:已准 <yyyy-MM-dd>]
// **完整形态才认**：全角冒号与占位符 <yyyy-MM-dd> 都不匹配＝检单引用文法原文不误开闸（闸是防线不是
// 精确过滤器——刻意伪造完整文法属章程违规，机器闸不追）。豁免面收回 intent（t-0322 裁点3-1：两闸
// 口径归一）在调用方落地——exemptIntent 只传人手书写的 intent，不传拼接串/机器拼装面。
const IMPERIAL_APPROVAL_RE = /\[御批:已准\s+\d{4}-\d{2}-\d{2}\]/;
// 原 bus.ts 内 module-private；B1 迁出后改 export 供 bus.ts 内部 import（不经 bus.ts re-export，对外面不变）
export function imperialApprovalOf(text: string): boolean {
  return IMPERIAL_APPROVAL_RE.test(text);
}
export function sensitiveGateHitOf(scanText: string, exemptIntent?: string): string | undefined {
  if (exemptIntent !== undefined && imperialApprovalOf(exemptIntent)) return undefined;
  return sensitiveHitOf(scanText);
}
