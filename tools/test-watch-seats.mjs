// test-watch-seats.mjs — 值守圈席位清单加载器回归（t-0364 外置主体戊案；挂矩阵）。
// 御史堂议卷四发锚（汇同卷 §五.5）＋安全向逐条：
//   ①清单合法→席位生效（含 timeoutMs 缺省表）②坏 JSON→ok:false 保留现役由调用方执行
//   ③零有效席位→同上 ④删席/重加→diff 语义（删席游标保留由接线段执行，此处钉 diff 正确性）
//   ＋双判据过滤／ide 白名单拒池席／超上限／BOM／裸数组宽容／坏行跳行点名。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readWatchSeatsManifest, validateSeatList, filterByWsPresence, diffSeats, WATCH_SEATS_FILENAME, MAX_SEATS } from "./lib/watch-seats.mjs";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."); // 结构锚读真源码用（2026-11-30 右相补）

const seat = (over) => ({ ws: "D:/a/b", agent: "kimi-demo", ide: "kimi", ...over });

function tmpHome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "watch-seats-"));
  fs.mkdirSync(path.join(dir, "hook-state"), { recursive: true });
  return dir;
}

test("①清单合法→席位生效（timeoutMs 缺省按 ide 表；裸数组宽容）", () => {
  const home = tmpHome();
  fs.writeFileSync(path.join(home, "hook-state", WATCH_SEATS_FILENAME), JSON.stringify([
    { ws: "D:/a/b", agent: "kimi-demo", ide: "kimi" },
    { ws: "D:/c/d", agent: "codex-demo", ide: "codex", timeoutMs: 90_000 },
  ]));
  const r = readWatchSeatsManifest(home);
  assert.equal(r.ok, true);
  assert.equal(r.seats.length, 2);
  assert.equal(r.seats[0].timeoutMs, 8_000, "kimi 缺省 8s");
  assert.equal(r.seats[1].timeoutMs, 90_000, "显式 timeoutMs 收");
  const home2 = tmpHome();
  fs.writeFileSync(path.join(home2, "hook-state", WATCH_SEATS_FILENAME), JSON.stringify([seat({})]));
  assert.equal(readWatchSeatsManifest(home2).seats.length, 1, "裸数组同收");
});

test("②坏 JSON→ok:false（安全向：调用方保留上一份＋报警），BOM 剥除", () => {
  const home = tmpHome();
  const file = path.join(home, "hook-state", WATCH_SEATS_FILENAME);
  fs.writeFileSync(file, "{ seats: [broken");
  let r = readWatchSeatsManifest(home);
  assert.equal(r.ok, false);
  assert.match(r.reasons[0], /corrupt-json/);
  fs.writeFileSync(file, "\uFEFF" + JSON.stringify([seat({})]), "utf8");
  r = readWatchSeatsManifest(home);
  assert.equal(r.ok, true, "带 BOM 的合法清单剥后可用");
});

test("③零有效席位→ok:false；条目级坏行跳行点名不拖累整单", () => {
  const r = validateSeatList([seat({ ide: "mimo-demo" }), seat({ agent: "" }), "junk", seat({})]);
  assert.equal(r.ok, true, "夹具有 1 好行 → 非零有效，行级坏不拖累整单");
  assert.equal(r.skipped.length, 3, "池席 ide 非白名单＋agent 空＋非对象三条点名");
  assert.equal(r.seats.length, 1, "好行照收");
  const allBad = validateSeatList([seat({ ide: "mimo-demo" }), seat({ agent: "" }), "junk"]);
  assert.equal(allBad.ok, false, "全坏行 → 零有效席位 → ok:false（调用方保留上一份）");
  assert.match(allBad.reasons[0], /zero-valid/);
  const over = Array.from({ length: MAX_SEATS + 1 }, (_, i) => seat({ ws: `D:/w${i}` }));
  const tooMany = validateSeatList(over);
  assert.equal(tooMany.ok, false);
  assert.match(tooMany.reasons[0], /超硬上限/);
});

test("③b ws 双判据过滤：注册表＋台账都在才保留，缺席挂起不删", () => {
  const seats = [seat({}), seat({ ws: "D:/x/y", agent: "codex-demo", ide: "codex" })];
  const { kept, held } = filterByWsPresence(seats, new Set(["d:/a/b"]), new Set(["d:/a/b"]));
  assert.equal(kept.length, 1);
  assert.equal(held[0].missing, "not-in-registry", "注册表缺席＝挂起（目录临时迁走不是退出意志）");
  const { held: held2 } = filterByWsPresence(seats, new Set(), new Set(["d:/a/b", "d:/x/y"]));
  assert.equal(held2.length, 2, "台账全缺席 → 两席都挂起");
  assert.ok(held2.every((h) => h.missing === "no-ledger"), "注册表都在、台账缺席＝no-ledger 挂起");
});

test("④删席/重加 diff：删席进 removed（游标保留由接线段执行），重加不重放由首装语义兜", () => {
  const a = seat({});
  const b = seat({ ws: "D:/c/d", agent: "codex-demo", ide: "codex" });
  const d1 = diffSeats([a], [a, b]);
  assert.equal(d1.added.length, 1);
  assert.equal(d1.added[0].agent, "codex-demo");
  const d2 = diffSeats([a, b], [a]);
  assert.equal(d2.removed.length, 1);
  assert.equal(d2.removed[0].agent, "codex-demo");
  assert.equal(diffSeats([a], [a]).unchanged.length, 1);
});

test("结构性锚：清单文件名/白名单/上限导出在位（防漂移）", () => {
  assert.equal(WATCH_SEATS_FILENAME, "watch-seats.json");
  assert.equal(MAX_SEATS, 16);
});

test("结构性锚·删清单回退分支（2026-11-30 右相实弹抓：mt=-1 不触发则撤销覆盖只有重启能治）", () => {
  const src = fs.readFileSync(path.join(ROOT, "tools", "bus-watch.mjs"), "utf8");
  assert.match(src, /清单已移除——回内置默认席位集/, "删清单分支文案在位");
  assert.match(src, /mt === -1 && !first\) \{[\s\S]{0,400}seatRows = seats;/, "mt=-1 且非首见 → 回内置默认 seatRows（曾生效清单席不滞留）");
});
