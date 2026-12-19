# Paul's AI Dashboard (RKR)

Static site, no server, no database, no paid services. Three pages under `docs/`:

| Page | Address | What it is |
|---|---|---|
| Home | `/` | Paul's AI Dashboard: links to everything below |
| Material Prices | `/prices/` | The materials RKR's manufacturers price against |
| Email Signature | `/signature/` | Fill-in builder for the RKR Outlook signature; shareable with all staff |

The home page also links to the website design concepts, which live on claude.ai and open only for people that artifact is shared with.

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

`scripts/fetch.mjs` runs every 15 minutes (`.github/workflows/update.yml`) and writes `docs/data/latest.json` and `docs/data/history.json`. The workflow is a loop that restarts itself about every five hours; an hourly cron is only a safety net, because GitHub's cron scheduler proved unreliable (one run in three hours on 2026-12-18).

- A futures price is marked **Verified** only when two independent feeds agree: to the tick for settlements, within 1% for delayed last trades.
- If feeds disagree, the card is **Held** at its last verified value and says why.
- If no market price can be read at all, nothing is published. The page's "Last automatic check" time stops advancing and a banner appears after 90 minutes. After an hour without data the run fails, which emails the repository owner.
- Every publish is a git commit, so there is a timestamped record of every value the page has ever shown.
- A failed run emails the repository owner (GitHub's default for failed workflows).

- **Refresh now** on the prices page re-reads copper, WTI and Brent from CNBC and TradingView in the visitor's browser and shows a price only when both agree. It never writes to the published files. HRC steel, tin, scrap and resin are not part of the live read.
- Each card's "Source and checks" drawer shows both numbers and links to the public pages where they can be checked by eye.

Run `node scripts/selftest.mjs` to prove the hold and outage behaviour against live data.

## Email signature

`docs/signature/index.html` builds a table-based, inline-styled signature and copies it as rich text for Outlook, plus a text-only version for Outlook's phone apps. Brand details (logo, colors, social links, default office numbers) are in the `BRAND` object and the form defaults at the top of that file. The logo in every signature loads from `docs/assets/rkr-logo-signature.png` on this site, so that file must stay published at the same address.

## Run locally

    node scripts/fetch.mjs
    python3 -m http.server 4173 --directory docs

## Known limits

- The feeds are public delayed quotes, not a licensed exchange data contract. For contractual use, a licensed feed (for example Barchart or a CME data vendor) replaces the three fetch functions; nothing else changes.
- The update loop runs on GitHub's free hosted runners. If GitHub Actions itself is down, updates pause and the page says so. A Cloudflare Worker cron trigger is the sturdier trigger if this ever becomes business-critical.
- Period changes (1W, 1M, 3M, YTD) use the front-month continuous series, so a contract roll is included in the change.
