// digest.ts — D7-⑤ 紧凑单行（content.text 载体）与双发装配
// 结构化侧 ＝ digest 本体（structuredContent）；text 侧 ＝ 紧凑单行，两侧可独立还原（F-D7-2）。
import type { SkeletonDigest, DetailDigest } from "./bus.js";

/**
 * 紧凑单行：`seq=… new=… pending=… status=… holding=… done=… failed=… … [ws=… recent=…] hint=bus_status`
 * 实测 71–97 B（§3.3）。空组不出现；holding 多值逗号分隔。
 */
export function digestToCompactLine(d: SkeletonDigest | DetailDigest): string {
  const parts: string[] = [
    `seq=${d.seq}`,
    `new=${d.new}`,
    `pending=${d.pending}`,
    `status=${d.task_status}`,
  ];
  if (d.holding && d.holding.length > 0) parts.push(`holding=${d.holding.join(",")}`);
  const du = d.delegated_updates;
  if (du) {
    const groupOf = (key: "done" | "failed" | "expired" | "cancelled") => {
      const v = du[key];
      if (Array.isArray(v) && v.length > 0) {
        const ids = v.map((x: unknown) => (typeof x === "string" ? x : (x as { task_id: string }).task_id));
        parts.push(`${key}=${ids.join(",")}`);
      }
    };
    groupOf("done");
    groupOf("failed");
    groupOf("expired");
    groupOf("cancelled");
  }
  if ("workspaces" in d && d.workspaces !== undefined) {
    const ws = d.workspaces as DetailDigest["workspaces"];
    if (ws && Object.keys(ws).length > 0) parts.push(`ws=${Object.keys(ws).length}`);
  }
  if ("recent_events" in d && Array.isArray((d as DetailDigest).recent_events) && (d as DetailDigest).recent_events!.length > 0) {
    parts.push(`recent=${(d as DetailDigest).recent_events!.length}`);
  }
  if (d.ambiguous) parts.push(`ambiguous=1`);
  parts.push(`hint=bus_status`);
  return parts.join(" ");
}

/**
 * 从紧凑单行还原 digest 的可校验投影（F-D7-2：text 侧可独立还原、与 structured 侧不矛盾）。
 * 只提取单行中存在的键。
 */
export function compactLineToDigest(line: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const tok of line.split(" ")) {
    const eq = tok.indexOf("=");
    if (eq <= 0) continue;
    const k = tok.slice(0, eq);
    const v = tok.slice(eq + 1);
    switch (k) {
      case "seq":
      case "new":
      case "pending":
        out[k] = Number(v);
        break;
      case "status":
        out["task_status"] = v;
        break;
      case "holding":
        out["holding"] = v.split(",");
        break;
      case "done":
      case "failed":
      case "expired":
      case "cancelled":
        out["delegated_updates"] = {
          ...(out["delegated_updates"] as Record<string, unknown> | undefined),
          [k]: v.split(","),
        };
        break;
      case "ambiguous":
        out["ambiguous"] = true;
        break;
      default:
        out[k] = Number.isNaN(Number(v)) ? v : Number(v);
    }
  }
  return out;
}

export interface DualCarrier {
  /** structuredContent：digest 本体 */
  structured: SkeletonDigest | DetailDigest;
  /** content[0].text：紧凑单行 */
  compact: string;
}

export function dualCarrier(d: SkeletonDigest | DetailDigest): DualCarrier {
  return { structured: d, compact: digestToCompactLine(d) };
}
