// home.ts — agent-bus 家目录解析单真源。
import os from "node:os";
import path from "node:path";

/** AGENT_BUS_HOME 指向真实家目录本身；未设置时回落 ~/.agent-bus。 */
export function resolveBusHome(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.AGENT_BUS_HOME?.trim();
  if (override) return path.resolve(override);
  return path.join(env.USERPROFILE ?? env.HOME ?? os.homedir(), ".agent-bus");
}
