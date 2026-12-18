# RKR Materials Price Tracker

One page showing the materials RKR's manufacturers price against. Static site, no server, no database, no paid services.

## What it shows

| Card | What the number is | Updates | Checked against |
|---|---|---|---|
| Copper | COMEX copper futures, front month, USD/lb | every 15 min, 10-min delayed | CNBC = TradingView, exact at settlement; Finviz as third |
| HRC Steel | CME U.S. Midwest HRC (CRU) futures, nearest month, USD/short ton | every 15 min, 10-min delayed | TradingView; feed proven on a month CNBC also carries; Finviz prior settlement exact |
| Tin | LME official cash settlement, USD/tonne | once per London business day | Westmetall table vs. LME screen price (5% band) |
| Crude Oil (WTI, Brent) | NYMEX / ICE futures, front month, USD/barrel | every 15 min, 10-min delayed | CNBC = TradingView, exact at settlement; Finviz as third |
| Scrap Metal (iron & steel, copper) | BLS producer price indexes WPU1012, WPU102301 | monthly | official source |
| Plastic Resins | BLS producer price index WPU0662 (thermoplastic resins) | monthly | official source |

PVC and ABS by grade have no public price. Add licensed or supplier prices to `docs/data/manual.json` and they appear as cards.

## How it stays correct

`scripts/fetch.mjs` runs on a schedule (`.github/workflows/update.yml`) and writes `docs/data/latest.json` and `docs/data/history.json`.

- A futures price is marked **Verified** only when two independent feeds agree: to the tick for settlements, within 1% for delayed last trades.
- If feeds disagree, the card is **Held** at its last verified value and says why.
- If no market price can be read at all, nothing is published. The page's "Feed checked" time stops advancing and a banner appears after 3 hours.
- Every publish is a git commit, so there is a timestamped record of every value the page has ever shown.
- A failed run emails the repository owner (GitHub's default for failed workflows).

Run `node scripts/selftest.mjs` to prove the hold and outage behaviour against live data.

## Run locally

    node scripts/fetch.mjs
    python3 -m http.server 4173 --directory docs

## Known limits

- The feeds are public delayed quotes, not a licensed exchange data contract. For contractual use, a licensed feed (for example Barchart or a CME data vendor) replaces the three fetch functions; nothing else changes.
- GitHub's scheduler can run late at busy times. Each card carries its own as-of time, so a late run is visible, never silent.
- Period changes (1W, 1M, 3M, YTD) use the front-month continuous series, so a contract roll is included in the change.
