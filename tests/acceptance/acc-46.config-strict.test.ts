// acc-46.config-strict.test.ts — 配置严格校验批（外审判读-T3Code 六①修法四句＋堂议补钉，2026-11-25）：
// 「写了但非法」必须报警且按安全向生效，缺键维持零噪音；坏配置下 doctor 不拿默认端口去探；
// 现役开关显露在骨架档（config_flags——t-0205 同款：经 opStatus 断言可见性，不许写进没人读的数组）。
//
// 覆盖（变异见 tools/mut-acc46.muts.json）：
//   ① 缺键零噪音（合法锚）：无 auto_chain 键＝默认开、无任何 config 警告；
//   ② auto_chain 写成字符串 "false" → 闸按「关」＋点名警告；
//   ③ auto_chain 写成 0 → 同②；
//   ④ strict_session 写成字符串 → 按「关」＋点名警告（K 案同病，布尔族统一校验）；
//   ⑤ 键名拼错（autochain）→ 未知键点名警告，总闸仍默认开（缺 auto_chain＝合法缺省）；
//   ⑥ 解析失败（尾多逗号）→ 总闸按关＋端口回落警告（带盘上意图值）＋config_flags 显 chain=off；
//   ⑦ 端口写成字符串 → 回落默认端口＋类型警告；
//   ⑧ doctor：坏配置不探默认端口（portUntrusted 早退，防「探到别人家总线报绿」）；
//   ⑨ config_flags 端到端：opStatus 的 DT ＋ delegate 返回的 SK 双载体恒附（修法 3 与修法 1 同批——防「静默开」变「静默关」）；
//   ⑩ 合法布尔 false 能关闸且零警告（E 案）；⑪ 空文件＝解析失败分支（J 案）；⑫ 非默认端口＋类型错端口保住（H 案要害）。
//
// 基建纪律同 acc-44：seed 直改内存态；隔离 home；配置面走「写盘＋rt.load()」（load 是重载真入口）。
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupAccEnv, cleanupAccEnv, type AccEnv } from "./helpers.js";
import { checkRuntime } from "../../server/src/doctor.js";
import { saveConfig } from "../../server/src/store.js";

let env: AccEnv;
let A: ReturnType<AccEnv["principal"]>;

beforeEach(() => {
  env = setupAccEnv([
    { id: "A", ide: "zcode", token: "tok-A" },
    { id: "B", ide: "dsh", token: "tok-B" },
  ]);
  env.rt.principals.issued = [
    { ide: "zcode", name: "bus-zcode", token: "tok-A", agent_id: "A", at: new Date().toISOString() },
    { ide: "dsh", name: "bus-dsh", token: "tok-B", agent_id: "B", at: new Date().toISOString() },
  ];
  env.rt.savePrincipals();
  A = env.principal("A");
  env.rt.join(A, env.ws("ws1"));
  env.rt.join(env.principal("B"), env.ws("ws1"));
});

afterEach(() => cleanupAccEnv(env));

const configWarningsOf = (): string[] => env.rt.configWarnings;
const flagsOf = (): string => {
  const st = env.rt.opStatus(A, { workspace_root: env.ws("ws1") });
  return st.state_digest.config_flags ?? "";
};

function writeConfig(text: string): void {
  fs.writeFileSync(path.join(env.home, "config.json"), text, "utf8");
  env.rt.load();
}

test("acc-46①：缺键零噪音——无 auto_chain 键＝默认开，且无任何 config 警告（合法锚，防告警洪水）", () => {
  writeConfig('{"schema_version":1,"port":17341}');
  assert.equal(env.rt.autoChain, true, "缺 auto_chain 键＝缺省开（v4 §3.9）");
  assert.equal(configWarningsOf().length, 0, `合法配置零警告（实测：${JSON.stringify(configWarningsOf())}）`);
  assert.match(flagsOf(), /auto_chain=on/);
});

test("acc-46②：auto_chain 写成字符串 → 闸按「关」＋点名警告＋config_flags 显 chain=off", () => {
  writeConfig('{"schema_version":1,"port":17341,"strict_session":true,"auto_chain":"false"}');
  assert.equal(env.rt.autoChain, false, "字符串 false 必须按「关」（静默开是六①主病）");
  assert.ok(configWarningsOf().some((w) => w.includes("auto_chain")), `警告须点名键名（实测：${JSON.stringify(configWarningsOf())}）`);
  assert.match(flagsOf(), /auto_chain=off/);
});

test("acc-46③：auto_chain 写成 0 → 闸按「关」＋点名警告", () => {
  writeConfig('{"schema_version":1,"port":17341,"auto_chain":0}');
  assert.equal(env.rt.autoChain, false, "数字 0 同病同治");
  assert.ok(configWarningsOf().some((w) => w.includes("auto_chain")));
});

test("acc-46④：strict_session 写成字符串 → 按「关」＋点名警告（布尔族统一校验，不只 auto_chain）", () => {
  writeConfig('{"schema_version":1,"port":17341,"strict_session":"true"}');
  assert.equal(env.rt.strictSession, false, "字符串 true 不算开（K 案）");
  assert.ok(configWarningsOf().some((w) => w.includes("strict_session")));
});

test("acc-46⑤：键名拼错 autochain → 未知键点名警告；总闸仍默认开（缺 auto_chain＝合法缺省）", () => {
  writeConfig('{"schema_version":1,"port":17341,"autochain":false}');
  assert.equal(env.rt.autoChain, true, "拼错键≠auto_chain，缺键缺省开");
  assert.ok(configWarningsOf().some((w) => w.includes("autochain") && w.includes("不认识")), `未知键须点名（实测：${JSON.stringify(configWarningsOf())}）`);
});

test("acc-46⑥：解析失败（尾多逗号）→ 总闸按关＋端口回落警告（带盘上意图值）＋config_flags 显 chain=off", () => {
  writeConfig('{"schema_version":1,"port":18300,"strict_session":true,"auto_chain":false,}');
  assert.equal(env.rt.autoChain, false, "解析失败＝配置不可信赖，总闸安全向按「关」（修法 1）");
  assert.ok(configWarningsOf().some((w) => w.includes("解析失败")), `须有解析失败警告（实测：${JSON.stringify(configWarningsOf())}）`);
  assert.ok(configWarningsOf().some((w) => w.includes("18300")), "警告须带盘上端口意图值（可行动性）");
  assert.match(flagsOf(), /auto_chain=off/);
});

test("acc-46⑦：端口写成字符串 → 按默认端口起＋类型警告（带意图值）", () => {
  writeConfig('{"schema_version":1,"port":"18300","strict_session":true}');
  assert.ok(configWarningsOf().some((w) => w.includes("port") && w.includes("18300")), `端口类型警告带意图值（实测：${JSON.stringify(configWarningsOf())}）`);
  assert.match(flagsOf(), /port=17341/, "非法端口按默认值生效");
});

test("acc-46⑧：doctor 坏配置早退——不拿默认端口去探（防探到别人家总线报绿）", async () => {
  writeConfig('{"schema_version":1,"port":18300,"strict_session":true,"auto_chain":false,}');
  const r = await checkRuntime(env.home);
  assert.equal(r.healthy, false);
  assert.match(r.message ?? "", /config\.json/, `报错须指向配置文件而非「端口无响应」（实测：${r.message}）`);
  assert.match(r.message ?? "", /18300/, "报错须带盘上端口意图值（可行动性）");
});

test("acc-46⑨：config_flags 端到端——opStatus 的 DT 与操作随附 SK 双载体恒附（修法 3：一眼看见总线实际执行什么）", () => {
  writeConfig('{"schema_version":1,"port":17341,"strict_session":true}');
  const st = env.rt.opStatus(A, { workspace_root: env.ws("ws1") });
  const flags = st.state_digest.config_flags;
  assert.ok(typeof flags === "string" && flags !== "", "DT 必带 config_flags");
  assert.match(flags ?? "", /auto_chain=on/);
  assert.match(flags ?? "", /strict=on/);
  assert.match(flags ?? "", /port=17341/);
  // SK 载体（骨架档恒附——工具响应随附）：非 bus_status 的普通操作也要看得见。
  // 注意 to 不能是自己（to=self 闸，bus.ts:1836）——本用例曾写 to:"A" 从未真绿过（L1 检单 t-0230 必改 1）
  const d = env.rt.opDelegate(A, { to: "B", intent: "flags 探针", workspace_root: env.ws("ws1") });
  assert.equal(d.state_digest.config_flags, flags, "SK config_flags 必须与 DT 同值恒附（delegate 返回的骨架档）");
});

test("acc-46⑩：合法布尔 auto_chain:false 能关闸且零警告（E 案——「关闸能不能关」的基本语义）", () => {
  writeConfig('{"schema_version":1,"port":17341,"strict_session":true,"auto_chain":false}');
  assert.equal(env.rt.autoChain, false, "显式布尔 false 必须关闸（静默吞 false＝回滚路径失效）");
  assert.equal(configWarningsOf().length, 0, "合法值零警告");
  assert.match(flagsOf(), /auto_chain=off/);
});

test("acc-46⑪：空文件＝解析失败分支——总闸按关＋解析失败警告（J 案）", () => {
  writeConfig("");
  assert.equal(env.rt.autoChain, false, "空文件不可信赖，总闸安全向按「关」");
  assert.ok(configWarningsOf().some((w) => w.includes("解析失败")), `须有解析失败警告（实测：${JSON.stringify(configWarningsOf())}）`);
  assert.match(flagsOf(), /auto_chain=off/);
});

test("acc-46⑫：非默认端口＋类型错——端口保住、其余配置照常生效（H 案要害：类型错不整份复位）", () => {
  writeConfig('{"schema_version":1,"port":18300,"strict_session":true,"auto_chain":"false"}');
  assert.equal(env.rt.autoChain, false, "auto_chain 类型错按关");
  assert.ok(configWarningsOf().some((w) => w.includes("auto_chain")), "点名警告");
  assert.ok(!configWarningsOf().some((w) => w.includes("port")), "端口合法则零端口警告");
  assert.match(flagsOf(), /port=18300/, "类型错不整份复位——端口照常生效");
});

test("acc-46⑬：saveConfig 遇语法错拒绝整写且盘上原文未动（L1 必改 2 护面钉，MUT-46-7 防回退）", () => {
  const broken = '{"schema_version":1,"port":18300,"strict_session":true,"resolve_ws_auto":true,}';
  writeConfig(broken);
  const file = path.join(env.home, "config.json");
  assert.throws(() => saveConfig(env.home, 18301), /解析失败.*拒绝整写/, "语法错必须 throw（宁可端口协商失败不冲配置）");
  assert.equal(fs.readFileSync(file, "utf8"), broken, "盘上原文一字不动");
});

test("acc-46⑭：saveConfig 类型错不被固化——非法值原样保留进盘（R1：合并基＝盘上原文非 sanitize 值）", () => {
  writeConfig('{"schema_version":1,"port":18300,"auto_chain":"false","resolve_ws_auto":true,"_flag_notes":"x"}');
  saveConfig(env.home, 19999);
  const onDisk = JSON.parse(fs.readFileSync(path.join(env.home, "config.json"), "utf8")) as Record<string, unknown>;
  assert.equal(onDisk["port"], 19999, "端口更新");
  assert.equal(onDisk["auto_chain"], "false", "非法值原样保留（固化成合法值＝错误写法从此无从察觉）");
  assert.equal(onDisk["resolve_ws_auto"], true, "已知键保留");
  assert.equal(onDisk["_flag_notes"], "x", "未知键保留（R1）");
});
