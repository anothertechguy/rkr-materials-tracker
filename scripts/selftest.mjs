#!/usr/bin/env node
// Proves the safety behaviours on live data:
//   1. If a feed is wrong (here: one feed skewed 3%), the card holds its last verified value.
//   2. If every source is down, the published files are left untouched.
//   3. If one feed is down, or carries a different contract month (as happens around a
//      monthly contract roll), a card stays on its own month and is never compared across months.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const latest = path.join(root, "docs/data/latest.json");
const history = path.join(root, "docs/data/history.json");
const run = (env) => spawnSync("node", [path.join(root, "scripts/fetch.mjs")], { env: { ...process.env, ...env }, encoding: "utf8" });
const read = () => JSON.parse(fs.readFileSync(latest, "utf8"));
const get = (d, id) => d.instruments.find((i) => i.id === id);
let failed = 0;
const check = (name, ok, detail) => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  (" + detail + ")" : ""}`); if (!ok) failed++; };

execFileSync("node", [path.join(root, "scripts/fetch.mjs")], { stdio: "ignore" });
const good = read();
const keepLatest = fs.readFileSync(latest), keepHistory = fs.readFileSync(history);
check("baseline: copper verified", get(good, "copper").status === "verified", `${get(good, "copper").value}`);
check("baseline: aluminum verified", get(good, "aluminum").status === "verified", `${get(good, "aluminum").value}`);
const steel = get(good, "hrc"), steelCheck = (steel.checks || [])[0] || { label: "", a: [], b: [] };
check("baseline: steel verified by two feeds on the same contract month",
  steel.status === "verified" && steelCheck.a[0] === "CNBC" && steelCheck.b[0] === "TradingView" && steelCheck.label.includes(steel.contract.label),
  `${steel.value}, ${steelCheck.label}`);
const future = good.instruments.filter((i) => i.asOfTime && new Date(i.asOfTime).getTime() > new Date(good.generatedAt).getTime() + 5 * 60000);
check("baseline: no card shows a trade time in the future", future.length === 0, future.map((i) => `${i.id} ${i.asOfTime}`).join(", "));

run({ RKR_TEST_SKEW: "COMEX:HG" });
const skewed = read();
check("skewed copper feed -> card is held", get(skewed, "copper").status === "held", get(skewed, "copper").statusNote);
check("held card keeps the last verified value", get(skewed, "copper").value === get(good, "copper").value, `${get(skewed, "copper").value}`);
check("other cards unaffected", get(skewed, "wti").status === "verified" && get(skewed, "wti").value === get(good, "wti").value);

fs.writeFileSync(latest, keepLatest); fs.writeFileSync(history, keepHistory);
run({ RKR_TEST_SKEW: "COMEX:ALI" });
check("skewed aluminum feed -> card is held", get(read(), "aluminum").status === "held", get(read(), "aluminum").statusNote);
check("held aluminum keeps the last verified value", get(read(), "aluminum").value === get(good, "aluminum").value, `${get(read(), "aluminum").value}`);

run({ RKR_TEST_SKEW: "COMEX:HRC" });
check("skewed steel feed -> card is held", get(read(), "hrc").status === "held", get(read(), "hrc").statusNote);

const restore = () => { fs.writeFileSync(latest, keepLatest); fs.writeFileSync(history, keepHistory); };
const month = (d, id) => (get(d, id).contract || {}).key;
const futures = ["copper", "hrc", "wti", "brent"];

restore(); run({ RKR_TEST_DOWN: "finviz" });
const noThird = read();
check("third feed down -> two-feed cards still verified", futures.every((id) => get(noThird, id).status === "verified"), futures.map((id) => `${id} ${get(noThird, id).status}`).join(", "));

restore(); run({ RKR_TEST_DOWN: "tradingview" });
const noFirst = read();
check("first feed down -> every card stays on its contract month", futures.every((id) => month(noFirst, id) === month(good, id)), futures.map((id) => `${id} ${month(noFirst, id)}`).join(", "));
check("first feed down -> no card is held or blank", futures.every((id) => ["verified", "single"].includes(get(noFirst, id).status)), futures.map((id) => `${id} ${get(noFirst, id).status}`).join(", "));

restore(); run({ RKR_TEST_DOWN: "cnbc" });
const noSecond = read();
check("second feed down -> every card stays on its contract month", futures.every((id) => month(noSecond, id) === month(good, id)), futures.map((id) => `${id} ${month(noSecond, id)}`).join(", "));
check("second feed down -> cards are marked one feed only, not verified", futures.every((id) => get(noSecond, id).status === "single"), futures.map((id) => `${id} ${get(noSecond, id).status}`).join(", "));

restore(); run({ RKR_TEST_NO_NAMED: "1" });
const oneFeedMonth = get(read(), "hrc");
check("steel month carried by one feed -> same month, never held on a cross-month comparison",
  month(read(), "hrc") === month(good, "hrc") && ["verified", "single"].includes(oneFeedMonth.status), `${oneFeedMonth.status}: ${oneFeedMonth.statusNote}`);

restore();
const off = run({ RKR_TEST_OFFLINE: "1" });
check("all sources down -> exits with an error", off.status !== 0, `exit ${off.status}`);
check("all sources down -> published file untouched", fs.readFileSync(latest).equals(keepLatest));

fs.writeFileSync(latest, keepLatest); fs.writeFileSync(history, keepHistory);
console.log(failed ? `\n${failed} check(s) FAILED` : "\nAll safety checks passed.");
process.exit(failed ? 1 : 0);
