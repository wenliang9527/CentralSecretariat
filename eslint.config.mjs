// eslint.config.mjs — QX-02 lint 门（线B③ t-0478）
// 规则面真源：tools/lib/typescript-eslint-min.mjs。TS 解析走 @typescript-eslint/parser
// （typescript-eslint 8.x，实锚 8.75.0）；规则面零类型依赖（不传 project，不拉类型机）。
// 用法：npm run lint（默认增量）；npm run lint -- --all 全量。
// 存量白名单过渡：LINT_ALLOWED 历史文件违规降 warn；新文件 error。白名单只减不增。
import { config, LINT_ALLOWED } from "./tools/lib/typescript-eslint-min.mjs";

export default config;
export { LINT_ALLOWED };
