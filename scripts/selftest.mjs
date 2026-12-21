#!/usr/bin/env node
// Proves the two safety behaviours on live data:
//   1. If a feed is wrong (here: one feed skewed 3%), the card holds its last verified value.
//   2. If every source is down, the published files are left untouched.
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

fs.writeFileSync(latest, keepLatest); fs.writeFileSync(history, keepHistory);
const off = run({ RKR_TEST_OFFLINE: "1" });
check("all sources down -> exits with an error", off.status !== 0, `exit ${off.status}`);
check("all sources down -> published file untouched", fs.readFileSync(latest).equals(keepLatest));

fs.writeFileSync(latest, keepLatest); fs.writeFileSync(history, keepHistory);
console.log(failed ? `\n${failed} check(s) FAILED` : "\nAll safety checks passed.");
process.exit(failed ? 1 : 0);
