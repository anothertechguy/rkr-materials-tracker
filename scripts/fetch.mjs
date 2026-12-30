#!/usr/bin/env node
// RKR materials tracker: fetch, cross-check, publish.
//
// Rule this file enforces: a number is published as "verified" only when two
// independent feeds agree on it. If feeds disagree, the last verified value is
// kept and flagged. Nothing is estimated, interpolated or filled in.
//
// No dependencies. Node 20+.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA_DIR = path.join(ROOT, "docs", "data");
const LATEST = path.join(DATA_DIR, "latest.json");
const HISTORY = path.join(DATA_DIR, "history.json");
const MANUAL = path.join(DATA_DIR, "manual.json");

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const HEADERS = {
  "User-Agent": UA,
  Accept: "application/json, text/html, */*",
  "Accept-Language": "en-US,en;q=0.9",
};

const LIVE_TOLERANCE = 0.01; // two delayed feeds may differ by this much mid-session
const EXACT = 1e-6; // settlements must match to the tick
const TIN_BAND = 0.05; // LME cash settlement vs. LME screen price
const HRC_BAND = 0.02; // thin market: last trade vs. settlement
const MAX_SINGLE_SOURCE_JUMP = 0.15;
const BLS_REFRESH_HOURS = 6;
// Front-month changes that happened just before the script began recording them.
const RECENT_ROLLS = { hrc: { on: "2026-12-29", from: "Dec 2026", to: "Jan 2027" } };
const MONTH_CODES = "FGHJKMNQUVXZ";
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const errors = [];
const note = (source, message) => {
  errors.push({ source, message: String(message).slice(0, 300) });
  console.error(`[${source}] ${message}`);
};

// ---------------------------------------------------------------- helpers

// Test switches, used only by scripts/selftest.mjs. Never set in production.
const TEST_OFFLINE = process.env.RKR_TEST_OFFLINE === "1";
const TEST_SKEW = process.env.RKR_TEST_SKEW || "";
const TEST_DOWN = (process.env.RKR_TEST_DOWN || "").split(",").filter(Boolean); // feeds to fail: tradingview, cnbc, finviz
const TEST_NO_NAMED = process.env.RKR_TEST_NO_NAMED === "1"; // CNBC without its month-named symbols
const testDown = (name) => { if (TEST_DOWN.includes(name)) throw new Error("down (test)"); };

async function request(url, opts = {}, attempts = 3) {
  if (TEST_OFFLINE) throw new Error("offline (test)");
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, {
        ...opts,
        headers: { ...HEADERS, ...(opts.headers || {}) },
        signal: AbortSignal.timeout(25000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
  }
  throw lastErr;
}

const num = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/,/g, "").replace(/%/g, ""));
  return Number.isFinite(n) ? n : null;
};
const rel = (a, b) => Math.abs(a - b) / Math.abs(b);
const same = (a, b) => a !== null && b !== null && rel(a, b) < EXACT;
const round = (v, d) => (v === null ? null : Number(v.toFixed(d)));
const etDate = (date) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
};
// When the last trade happened, from CNBC's stamp. CNBC stamps some evening-session
// trades with the next day's date, which reads as a time in the future, and sends a
// date with no clock time just after midnight. Neither is shown as a trade time.
const lastSeen = (lastTime, now, fallbackDay) => {
  const day = (lastTime || "").slice(0, 10);
  if (!lastTime || !lastTime.includes("T")) return { day: day || fallbackDay, time: null };
  const ms = Date.parse(lastTime.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  if (!Number.isFinite(ms) || ms > now.getTime() + 5 * 60000) return { day: fallbackDay, time: null };
  return { day, time: new Date(ms).toISOString() };
};
const ym = (year, month) => `${year}-${String(month).padStart(2, "0")}`;
const contractLabel = (key) => {
  const [y, m] = key.split("-").map(Number);
  return `${MONTH_NAMES[m - 1]} ${y}`;
};

// ---------------------------------------------------------------- sources

// Futures roots. `tv` is the TradingView exchange:root, `cnbc` the CNBC chain,
// `fv` the Finviz ticker. All three show exchange data, 10 minutes delayed.
// `months` asks CNBC for that many contract months by name as well (@HRC27F is
// January 2027), because its numbered chain can start a month after the nearest
// contract. Aluminum has no month-named symbols on CNBC.
const FUTURES = [
  {
    id: "copper", name: "Copper", sub: "COMEX copper futures", group: "Metals",
    tv: "COMEX:HG", cnbc: "@HG", fv: "HG", unit: "USD / lb", decimals: 4, chain: 4, months: 6,
    ref: "https://www.cmegroup.com/markets/metals/base/copper.html",
  },
  {
    // Finviz follows a different aluminum contract month than the other two feeds,
    // so it is left out here (fv: null). The contract trades thinly, so the browser's
    // live re-read is off too (noLive); the 15-minute update still checks both feeds.
    id: "aluminum", name: "Aluminum", sub: "COMEX aluminum futures", group: "Metals",
    tv: "COMEX:ALI", cnbc: "@AL", fv: null, unit: "USD / metric ton", decimals: 2, chain: 4, noLive: true,
    ref: "https://www.cmegroup.com/markets/metals/base/aluminum.html",
  },
  {
    // CNBC's numbered chain starts a month after the nearest steel contract, so the
    // nearest month is read by name (months). Thinly traded, so no live re-read (noLive).
    id: "hrc", name: "HRC Steel", sub: "U.S. Midwest hot-rolled coil futures (CRU)", group: "Metals",
    tv: "COMEX:HRC", cnbc: "@HRC", fv: "HRC", unit: "USD / short ton", decimals: 0, chain: 4, months: 6, noLive: true,
    ref: "https://www.cmegroup.com/markets/metals/ferrous/hrc-steel.html",
  },
  {
    id: "wti", name: "Crude Oil (WTI)", sub: "NYMEX light sweet crude futures", group: "Energy",
    tv: "NYMEX:CL", cnbc: "@CL", fv: "CL", unit: "USD / barrel", decimals: 2, chain: 3, months: 6,
    ref: "https://www.cmegroup.com/markets/energy/crude-oil/light-sweet-crude.html",
  },
  {
    id: "brent", name: "Crude Oil (Brent)", sub: "ICE Brent crude futures", group: "Energy",
    tv: "ICEEUR:BRN", cnbc: "@LCO", fv: "QA", unit: "USD / barrel", decimals: 2, chain: 3, months: 6,
    ref: "https://www.ice.com/products/219/Brent-Crude-Futures",
  },
];

async function fetchTradingView(now) {
  testDown("tradingview");
  const tickers = ["LME:SN1!"];
  const index = {};
  for (const f of FUTURES) {
    tickers.push(`${f.tv}1!`);
    for (let i = 0; i < 9; i++) {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i, 1));
      const t = `${f.tv}${MONTH_CODES[d.getUTCMonth()]}${d.getUTCFullYear()}`;
      tickers.push(t);
      index[t] = { root: f.id, key: ym(d.getUTCFullYear(), d.getUTCMonth() + 1) };
    }
  }
  const columns = ["close", "change_abs", "high", "low", "volume", "expiration", "time"];
  const text = await request("https://scanner.tradingview.com/global/scan", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ symbols: { tickers }, columns }),
  });
  const out = { front: {}, contracts: {}, tin: null };
  for (const f of FUTURES) out.contracts[f.id] = {};
  for (const row of JSON.parse(text).data || []) {
    const [close, changeAbs, high, low, volume, expiration, time] = row.d;
    const q = {
      ticker: row.s, close: num(close), changeAbs: num(changeAbs), high: num(high), low: num(low),
      volume: num(volume), expiration: expiration ? String(expiration) : null,
      tradeDate: time ? etDate(new Date((time + 6 * 3600) * 1000)) : null,
    };
    if (q.close === null || q.close <= 0) continue;
    if (TEST_SKEW && row.s.startsWith(TEST_SKEW)) q.close = q.close * 1.03;
    q.prevSettle = q.changeAbs === null ? null : q.close - q.changeAbs;
    if (row.s === "LME:SN1!") out.tin = q;
    else if (row.s.endsWith("1!")) out.front[FUTURES.find((f) => `${f.tv}1!` === row.s).id] = q;
    else if (index[row.s]) out.contracts[index[row.s].root][index[row.s].key] = q;
  }
  return out;
}

async function fetchCnbc(now) {
  testDown("cnbc");
  const numbered = FUTURES.flatMap((f) => Array.from({ length: f.chain }, (_, i) => `${f.cnbc}.${i + 1}`));
  const named = FUTURES.flatMap((f) =>
    Array.from({ length: TEST_NO_NAMED ? 0 : f.months || 0 }, (_, i) => {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + i, 1));
      return `${f.cnbc}${String(d.getUTCFullYear()).slice(2)}${MONTH_CODES[d.getUTCMonth()]}`;
    })
  );
  const url =
    "https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?symbols=" +
    encodeURIComponent([...numbered, ...named].join("|")) +
    "&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json";
  let quotes = JSON.parse(await request(url)).FormattedQuoteResult.FormattedQuote;
  if (!Array.isArray(quotes)) quotes = quotes ? [quotes] : [];
  const out = {};
  for (const f of FUTURES) out[f.id] = {};
  const entry = (q, isNumbered) => ({
    symbol: q.symbol, name: q.name, last: num(q.last), lastTime: q.last_time || null,
    settle: num(q.settlePrice), settleDate: q.settleDate || null, prev: num(q.previous_day_closing),
    expires: q.expiration_date || null, numbered: isNumbered,
  });
  const live = (q) => q && q.code === 0 && typeof q.symbol === "string" && num(q.last) !== null;
  // Numbered chain first: the month is read from the name, e.g. "Copper (Mar'27)".
  for (const q of quotes) {
    if (!live(q) || !q.name) continue;
    const f = FUTURES.find((x) => q.symbol.startsWith(x.cnbc + "."));
    const m = q.name.match(/\((\w{3})'(\d{2})\)/);
    if (!f || !m) continue;
    const month = MONTH_NAMES.indexOf(m[1]) + 1;
    if (!month) continue;
    out[f.id][ym(2000 + Number(m[2]), month)] = entry(q, true);
  }
  // Month-named symbols fill in only the months the numbered chain does not carry.
  for (const q of quotes) {
    if (!live(q)) continue;
    const m = q.symbol.match(/^(@[A-Z]+)(\d{2})([FGHJKMNQUVXZ])$/);
    const f = m && FUTURES.find((x) => x.cnbc === m[1]);
    if (!f) continue;
    const key = ym(2000 + Number(m[2]), MONTH_CODES.indexOf(m[3]) + 1);
    if (!out[f.id][key]) out[f.id][key] = entry(q, false);
  }
  return out;
}

async function fetchFinviz() {
  const out = {};
  await Promise.all(
    FUTURES.filter((f) => f.fv).map(async (f) => {
      try {
        testDown("finviz");
        const d = JSON.parse(
          await request(
            `https://finviz.com/api/quote.ashx?aftermarket=0&instrument=futures&patterns=0&premarket=0&ticker=${f.fv}&timeframe=d&type=new`
          )
        );
        const bars = d.date.map((t, i) => [etDate(new Date((t + 6 * 3600) * 1000)), num(d.close[i])]).filter((b) => b[1] !== null && b[1] > 0);
        out[f.id] = { last: num(d.lastClose), prevClose: num(d.prevClose), bars };
      } catch (e) {
        note("finviz", `${f.fv}: ${e.message}`);
      }
    })
  );
  return out;
}

async function fetchTin() {
  const html = await request("https://www.westmetall.com/en/markdaten.php?action=table&field=LME_Sn_cash");
  const rows = [];
  const re = /<tr>\s*<td[^>]*>\s*(\d{1,2})\.\s*([A-Za-z]+)\s+(\d{4})\s*<\/td>\s*<td[^>]*>\s*([\d.,]+)\s*<\/td>\s*<td[^>]*>\s*([\d.,]+)\s*<\/td>/g;
  let m;
  while ((m = re.exec(html))) {
    const month = MONTH_NAMES.findIndex((n) => m[2].startsWith(n)) + 1;
    const cash = num(m[4]);
    const threeMonth = num(m[5]);
    if (!month || cash === null || cash <= 0) continue;
    rows.push({ date: `${m[3]}-${String(month).padStart(2, "0")}-${m[1].padStart(2, "0")}`, cash, threeMonth });
  }
  if (rows.length < 2) throw new Error(`parsed ${rows.length} rows; page layout may have changed`);
  rows.sort((a, b) => (a.date < b.date ? 1 : -1));
  return rows;
}

// Official monthly producer price indexes, U.S. Bureau of Labor Statistics.
const BLS = [
  {
    id: "scrap_ferrous", series: "WPU1012", name: "Scrap Metal: Iron & Steel", group: "Scrap",
    sub: "U.S. producer price index, iron and steel scrap",
  },
  {
    id: "scrap_copper", series: "WPU102301", name: "Scrap Metal: Copper", group: "Scrap",
    sub: "U.S. producer price index, copper base scrap",
  },
  {
    id: "resin", series: "WPU0662", name: "Plastic Resins (All Thermoplastics)", group: "Resins",
    sub: "U.S. producer price index, thermoplastic resins and plastics materials",
  },
];

async function fetchBls(now) {
  const text = await request(
    "https://api.bls.gov/publicAPI/v1/timeseries/data/",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        seriesid: BLS.map((b) => b.series),
        startyear: String(now.getUTCFullYear() - 3), // keeps two full years on the chart in January too
        endyear: String(now.getUTCFullYear()),
      }),
    },
    2
  );
  const body = JSON.parse(text);
  if (body.status !== "REQUEST_SUCCEEDED") throw new Error(`${body.status}: ${(body.message || []).join("; ")}`);
  const out = {};
  for (const s of body.Results.series) {
    const points = s.data
      .filter((d) => /^M(0[1-9]|1[0-2])$/.test(d.period) && num(d.value) !== null)
      .map((d) => ({
        date: `${d.year}-${d.period.slice(1)}`,
        value: num(d.value),
        preliminary: (d.footnotes || []).some((f) => f && f.code === "P"),
      }))
      .sort((a, b) => (a.date < b.date ? 1 : -1));
    if (points.length) out[s.seriesID] = points;
  }
  return out;
}

// ---------------------------------------------------------------- assembly

function periodChanges(series, value, asOf) {
  // series: [[date, value]] ascending, strictly before asOf.
  const at = (cutoff) => {
    let hit = null;
    for (const p of series) {
      if (p[0] <= cutoff) hit = p;
      else break;
    }
    return hit;
  };
  const shift = (days, months = 0) => {
    const d = new Date(asOf + "T12:00:00Z");
    if (months) d.setUTCMonth(d.getUTCMonth() - months);
    d.setUTCDate(d.getUTCDate() - days);
    return d.toISOString().slice(0, 10);
  };
  const make = (cutoff) => {
    const p = at(cutoff);
    return p ? { from: p[0], base: p[1], pct: round(((value - p[1]) / p[1]) * 100, 2) } : null;
  };
  return {
    w1: make(shift(7)),
    m1: make(shift(0, 1)),
    m3: make(shift(0, 3)),
    ytd: make(`${Number(asOf.slice(0, 4)) - 1}-12-31`),
    y1: make(shift(0, 12)),
  };
}

function buildFuture(f, tv, cnbc, fv, previous, now) {
  const base = {
    id: f.id, name: f.name, sub: f.sub, group: f.group, unit: f.unit, decimals: f.decimals,
    cadence: "Exchange futures. Updates every 15 minutes, quotes 10 minutes delayed.",
    reference: f.ref, checks: [],
  };
  const hold = (reason) => {
    note(f.id, reason);
    if (previous && previous.value !== null && previous.value !== undefined) {
      // The value being kept may itself have been read from one feed only. The page says which.
      const heldUnverified = previous.status === "single" || (previous.status === "held" && previous.heldUnverified === true);
      return { ...previous, status: "held", statusNote: reason, checks: base.checks, heldUnverified };
    }
    return { ...base, value: null, status: "unavailable", statusNote: reason };
  };

  const contracts = (tv && tv.contracts[f.id]) || {};
  const front = tv && tv.front[f.id];
  const chain = (cnbc && cnbc[f.id]) || {};
  if (!front && !Object.keys(chain).length) return hold("No price feed responded.");

  // Which contract month is the benchmark? The front-month continuous contract,
  // identified by an exact match on price, range and volume.
  let key = null;
  if (front) {
    key = Object.keys(contracts)
      .sort()
      .find((k) => {
        const c = contracts[k];
        return same(c.close, front.close) && c.volume === front.volume && same(c.high, front.high) && same(c.low, front.low);
      });
  }
  // The first feed did not name a front month. Stay on the month already shown while the
  // second feed still carries it; otherwise take the first month of its numbered chain.
  // A contract past its last trading day still answers with its final price, so it is
  // never chosen this way.
  const today = etDate(now);
  const trading = (k) => Boolean(chain[k]) && !(chain[k].expires && chain[k].expires < today);
  if (!key && previous && previous.contract && trading(previous.contract.key)) key = previous.contract.key;
  if (!key) key = Object.keys(chain).sort().find((k) => chain[k].numbered && trading(k)) || null;
  if (!key) return hold("Could not identify the front-month contract.");

  const t = contracts[key] || null;
  const c = chain[key] || null;
  const v = fv || null;
  const label = contractLabel(key);
  const fallbackDay = (t && t.tradeDate) || today;
  // The third feed follows one contract month of its own choosing, which can differ from this
  // one around a roll. Its prior settlement matching ours exactly proves it is on the same month.
  const thirdOnThisMonth = (prior) => Boolean(v && v.prevClose !== null && prior !== null && same(v.prevClose, prior));

  // If the second feed does not carry this month, a month both feeds do carry proves the
  // first feed, and the third feed checks the price itself.
  const sharedKeys = Object.keys(chain).filter((k) => contracts[k]).sort();
  const refKey = c ? key : sharedKeys.sort((a, b) => (contracts[b].volume || 0) - (contracts[a].volume || 0))[0];
  const refT = refKey ? contracts[refKey] : null;
  const refC = refKey ? chain[refKey] : null;

  let settled = false;
  let settleDate = null;
  if (refT && refC && refC.settle !== null) {
    const matches = same(refT.close, refC.settle);
    settled = matches && refC.settleDate === refT.tradeDate;
    if (settled) settleDate = refC.settleDate;
  }

  let value, kind, asOf, asOfTime = null, prev = null, status = "single", statusNote = "";
  const checks = base.checks;

  if (c && t) {
    if (settled) {
      value = c.settle; kind = "settlement"; asOf = settleDate; prev = t.prevSettle;
      checks.push({ label: `Settlement, ${label} contract`, a: ["CNBC", c.settle], b: ["TradingView", t.close], pass: true });
      status = "verified";
    } else {
      const seen = lastSeen(c.lastTime, now, fallbackDay);
      value = c.last; kind = "last"; asOf = seen.day; asOfTime = seen.time; prev = c.prev;
      const pass = value !== null && rel(value, t.close) <= LIVE_TOLERANCE;
      checks.push({ label: `Last trade, ${label} contract`, a: ["CNBC", c.last], b: ["TradingView", t.close], pass });
      if (value === null) return hold(`One feed returned no price for the ${label} contract.`);
      if (!pass) return hold(`Feeds disagree on the ${label} contract: ${c.last} vs ${t.close}.`);
      status = "verified";
    }
    if (c.prev !== null && t.prevSettle !== null && !settled) {
      checks.push({ label: "Prior settlement", a: ["CNBC", c.prev], b: ["TradingView", round(t.prevSettle, 6)], pass: rel(c.prev, t.prevSettle) < 1e-4 });
    }
  } else if (t) {
    // Only the first feed carries this month, so its settlement cannot be confirmed here:
    // the price is always labelled as a last trade.
    value = t.close; kind = "last"; asOf = t.tradeDate; prev = t.prevSettle;
    if (refT && refC) {
      const a = settled ? refC.settle : refC.last;
      const pass = settled ? true : a !== null && rel(a, refT.close) <= LIVE_TOLERANCE;
      checks.push({ label: `Feed check, ${contractLabel(refKey)} contract`, a: ["CNBC", a], b: ["TradingView", refT.close], pass });
      if (!pass) return hold(`Feeds disagree on the ${contractLabel(refKey)} contract: ${a} vs ${refT.close}.`);
    }
    const sameMonth = thirdOnThisMonth(prev);
    if (v && v.prevClose !== null && prev !== null)
      checks.push({ label: `Prior settlement, ${label} contract`, a: ["Finviz", v.prevClose], b: ["TradingView", round(prev, 6)], pass: sameMonth });
    // The third feed's price is compared only once it is shown to be on this same month.
    if (sameMonth && v.last !== null) {
      const pass = rel(v.last, value) <= HRC_BAND;
      checks.push({ label: "Last trade within 2% of this price", a: ["Finviz", v.last], b: ["TradingView", value], pass });
      if (!pass) return hold(`Third feed is ${v.last}, more than 2% from ${value}.`);
      if (refT && refC) {
        status = "verified";
        statusNote = `The ${label} contract is carried by one feed. That feed is proven against a second feed on the ${contractLabel(refKey)} contract, and the prior settlement matches a third feed exactly.`;
      }
    }
  } else {
    const seen = lastSeen(c.lastTime, now, fallbackDay);
    value = c.last; kind = "last"; asOf = seen.day; asOfTime = seen.time; prev = c.prev;
    if (thirdOnThisMonth(prev) && v.last !== null && rel(v.last, value) <= LIVE_TOLERANCE) {
      checks.push({ label: `Last trade, ${label} contract`, a: ["CNBC", value], b: ["Finviz", v.last], pass: true });
      status = "verified";
    }
  }

  if (value === null || !(value > 0)) return hold("Feed returned no usable price.");
  if (c && t && v && v.last !== null) {
    const band = kind === "settlement" ? HRC_BAND : LIVE_TOLERANCE;
    const pass = rel(v.last, value) <= band;
    // Listed when it agrees, or when it disagrees while provably on this same month.
    if (pass || thirdOnThisMonth(prev))
      checks.push({ label: "Third feed, last trade", a: ["Finviz", v.last], b: [kind === "settlement" ? "Settlement" : "CNBC", value], pass });
  }
  if (status !== "verified") {
    statusNote = t && !c && Object.keys(chain).length
      ? `Only one feed carries the ${label} contract right now. Shown unverified.`
      : "Only one feed responded. Shown unverified.";
    if (previous && previous.value && rel(value, previous.value) > MAX_SINGLE_SOURCE_JUMP)
      return hold(`Single feed shows ${value}, more than 15% from the last verified ${previous.value}.`);
  }

  const curve = Object.keys(contracts)
    .sort()
    .filter((k) => k >= key)
    .slice(0, 4)
    .map((k) => ({ label: contractLabel(k), value: contracts[k].close }));

  return {
    ...base, value, kind, asOf, asOfTime,
    contract: { key, label, expiration: t ? t.expiration : null },
    prev: prev === null ? null : round(prev, 6),
    change: prev ? { abs: round(value - prev, 6), pct: round(((value - prev) / prev) * 100, 2) } : null,
    status, statusNote, curve,
    sources: [`${f.id === "brent" ? "ICE" : "CME Group"} exchange data via ${f.fv ? "CNBC, TradingView and Finviz" : "CNBC and TradingView"} (10-minute delayed)`],
    live: t && c && !f.noLive ? { tv: t.ticker, cnbc: f.cnbc, chain: f.chain } : null,
    links: [
      c ? { label: "CNBC", url: `https://www.cnbc.com/quotes/${c.symbol}` } : null,
      t ? { label: "TradingView", url: `https://www.tradingview.com/symbols/${t.ticker.replace(":", "-")}/` } : null,
      c || !f.fv ? null : { label: "Finviz", url: `https://finviz.com/futures_charts.ashx?t=${f.fv}` },
      { label: f.id === "brent" ? "ICE" : "CME Group", url: f.ref },
    ].filter(Boolean),
  };
}

function futureHistory(inst, fv, stored) {
  // Past days: Finviz daily closes (these are settlements). A day whose settlement this
  // script verified itself is marked [date, value, 1] and is never replaced by the third
  // feed, so the chart agrees with what the card showed that day, also across a contract
  // roll. The latest point is our own verified value, never a third-party "last".
  const own = new Set((stored || []).filter((p) => p[2] === 1).map((p) => p[0]));
  const merged = new Map((stored || []).map((p) => [p[0], p[1]]));
  if (fv) for (const [d, v] of fv.bars.slice(-400)) if (d < inst.asOf && !own.has(d)) merged.set(d, v);
  if (inst.kind === "settlement" && inst.status === "verified") {
    merged.set(inst.asOf, inst.value);
    own.add(inst.asOf);
  }
  return [...merged.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .slice(-400)
    .map(([d, v]) => (own.has(d) ? [d, v, 1] : [d, v]));
}

function buildTin(rows, tvTin, previous, stored) {
  const base = {
    id: "tin", name: "Tin", sub: "LME official cash settlement", group: "Metals", unit: "USD / tonne", decimals: 0,
    cadence: "London Metal Exchange official price. Set once each London business day.",
    reference: "https://www.lme.com/en/metals/non-ferrous/lme-tin", checks: [],
  };
  if (!rows) {
    if (previous && previous.value) return { inst: { ...previous, status: "held", statusNote: "Tin source did not respond. Showing last verified value." }, series: stored || [] };
    return { inst: { ...base, value: null, status: "unavailable", statusNote: "Tin source did not respond." }, series: stored || [] };
  }
  const [latest, prior] = rows;
  let status = "single";
  let statusNote = "LME screen price unavailable for comparison.";
  if (tvTin && latest.threeMonth) {
    const pass = rel(tvTin.close, latest.threeMonth) <= TIN_BAND;
    base.checks.push({ label: "LME 3-month vs. LME screen price, within 5%", a: ["Westmetall", latest.threeMonth], b: ["TradingView", tvTin.close], pass });
    if (!pass) {
      note("tin", `Settlement ${latest.threeMonth} vs screen ${tvTin.close} differ by more than 5%.`);
      if (previous && previous.value) return { inst: { ...previous, status: "held", statusNote: "Tin sources differ by more than 5%. Showing last verified value.", checks: base.checks }, series: stored || [] };
    } else {
      status = "verified";
      statusNote = "";
    }
  }
  const merged = new Map(stored || []);
  for (const r of rows) merged.set(r.date, r.cash);
  const series = [...merged.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(-400);
  const inst = {
    ...base, value: latest.cash, kind: "settlement", asOf: latest.date, asOfTime: null, contract: null,
    prev: prior.cash,
    change: { abs: round(latest.cash - prior.cash, 2), pct: round(((latest.cash - prior.cash) / prior.cash) * 100, 2) },
    extra: [
      { label: "3-month", value: latest.threeMonth, decimals: 0 },
      { label: "Per pound (computed, ÷ 2,204.62)", value: round(latest.cash / 2204.62, 2), decimals: 2 },
    ],
    status, statusNote,
    links: [
      { label: "Westmetall", url: "https://www.westmetall.com/en/markdaten.php?action=table&field=LME_Sn_cash" },
      { label: "LME", url: "https://www.lme.com/en/metals/non-ferrous/lme-tin" },
    ],
    sources: ["London Metal Exchange official settlement, as published daily by Westmetall"],
  };
  return { inst, series };
}

function buildIndex(def, points, previous) {
  const base = {
    id: def.id, name: def.name, sub: def.sub, group: def.group, unit: "Index, 1982 = 100", decimals: 1,
    cadence: "Official U.S. government index. Published once a month.",
    reference: `https://data.bls.gov/timeseries/${def.series}`, checks: [],
  };
  if (!points || points.length < 2) {
    if (previous && previous.value)
      return { inst: { ...previous, name: def.name, sub: def.sub, links: [{ label: "BLS", url: `https://data.bls.gov/timeseries/${def.series}` }] }, series: null };
    return { inst: { ...base, value: null, status: "unavailable", statusNote: "BLS did not return this series." }, series: null };
  }
  const [latest, prior] = points;
  const yearAgo = points.find((p) => p.date === `${Number(latest.date.slice(0, 4)) - 1}${latest.date.slice(4)}`);
  const pct = (a, b) => round(((a - b) / b) * 100, 2);
  const inst = {
    ...base, value: latest.value, kind: "index", asOf: latest.date, asOfTime: null, contract: null,
    prev: prior.value,
    change: { abs: round(latest.value - prior.value, 3), pct: pct(latest.value, prior.value), label: "vs. prior month" },
    periods: { y1: yearAgo ? { from: yearAgo.date, base: yearAgo.value, pct: pct(latest.value, yearAgo.value) } : null },
    preliminary: latest.preliminary,
    status: "official",
    statusNote: latest.preliminary ? "Preliminary. BLS may revise for up to four months." : "",
    links: [{ label: "BLS", url: `https://data.bls.gov/timeseries/${def.series}` }],
    sources: [`U.S. Bureau of Labor Statistics, series ${def.series}`],
  };
  return { inst, series: points.map((p) => [p.date, p.value]).reverse() };
}

// ---------------------------------------------------------------- main

async function main() {
  const now = new Date();
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const prior = readJson(LATEST, { instruments: [], meta: {} });
  const history = readJson(HISTORY, {});
  const manual = readJson(MANUAL, { entries: [] });
  const prev = (id) => (prior.instruments || []).find((i) => i.id === id) || null;

  const settle = (name, p) => p.catch((e) => (note(name, e.message), null));
  const [tv, cnbc, fv, tinRows] = await Promise.all([
    settle("tradingview", fetchTradingView(now)),
    settle("cnbc", fetchCnbc(now)),
    fetchFinviz(),
    settle("westmetall", fetchTin()),
  ]);

  const instruments = [];
  for (const f of FUTURES) {
    const before = prev(f.id);
    const inst = buildFuture(f, tv, cnbc, fv[f.id], before, now);
    if (inst.value !== null && inst.status !== "held") {
      history[f.id] = futureHistory(inst, fv[f.id], history[f.id]);
      inst.periods = periodChanges(history[f.id].filter((p) => p[0] < inst.asOf), inst.value, inst.asOf);
      // Remember the latest change of front month, so the page can say when the 1-week
      // change compares two different contract months.
      if (inst.contract) {
        const known = (before && before.rolled) || RECENT_ROLLS[f.id] || null;
        if (before && before.contract && before.contract.key !== inst.contract.key)
          inst.rolled = { on: inst.asOf, from: before.contract.label, to: inst.contract.label };
        else if (known && known.to === inst.contract.label) inst.rolled = known;
      }
    }
    instruments.push(inst);
  }

  const tin = buildTin(tinRows, tv && tv.tin, prev("tin"), history.tin);
  history.tin = tin.series;
  if (tin.inst.value !== null && tin.inst.status !== "held")
    tin.inst.periods = periodChanges(tin.series.filter((p) => p[0] < tin.inst.asOf), tin.inst.value, tin.inst.asOf);
  instruments.push(tin.inst);

  // BLS data changes once a month, so ask a few times a day at most.
  const meta = prior.meta || {};
  const blsAgeHours = meta.blsFetchedAt ? (now - new Date(meta.blsFetchedAt)) / 36e5 : Infinity;
  const haveAll = BLS.every((b) => prev(b.id) && prev(b.id).value);
  let bls = null;
  if (!haveAll || blsAgeHours >= BLS_REFRESH_HOURS) {
    bls = await settle("bls", fetchBls(now));
    if (bls) meta.blsFetchedAt = now.toISOString();
  }
  for (const def of BLS) {
    const built = buildIndex(def, bls && bls[def.series], prev(def.id));
    if (built.series) history[def.id] = built.series;
    instruments.push(built.inst);
  }

  // If no market price could be freshly read this run, publish nothing. The page keeps
  // the last good file, and its "feed checked" time stops advancing, which is the truth.
  const fresh = instruments.filter((i) => ["verified", "single"].includes(i.status)).length;
  if (fresh === 0) {
    console.error("No market price could be read this run. Leaving the published files untouched.");
    process.exit(1);
  }

  const order = ["copper", "aluminum", "hrc", "tin", "wti", "brent", "scrap_ferrous", "scrap_copper", "resin"];
  instruments.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));

  const latest = {
    schema: 1,
    generatedAt: now.toISOString(),
    meta,
    instruments,
    manual: (manual.entries || []).filter((e) => e && e.name && num(e.value) !== null && e.asOf && e.source),
    errors,
  };
  const write = (file, obj) => {
    const tmp = file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(obj));
    JSON.parse(fs.readFileSync(tmp, "utf8")); // never publish a file that does not parse
    fs.renameSync(tmp, file);
  };
  write(HISTORY, history);
  write(LATEST, latest);

  for (const i of instruments)
    console.log(`${i.id.padEnd(14)} ${String(i.value).padStart(10)}  ${String(i.kind || "").padEnd(10)} ${String(i.asOf || "").padEnd(10)} ${i.status}${i.contract ? "  [" + i.contract.label + "]" : ""}`);
  if (errors.length) console.log(`${errors.length} source issue(s) recorded.`);
}

main().catch((e) => {
  console.error("Fatal:", e);
  process.exit(1);
});
