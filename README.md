# Launch Radar

A token launch radar for make.fun's **token-radar-01** bounty. It ranks protocols whose
DefiLlama record carries no token by an implied value derived from the snapshot's own
figures, and gives every ranked protocol a concrete, costed farm plan.

## The value model (`comp-set-2`)

Protocols that already record a token are never ranked — they are the evidence. For each
category, the model takes the token-bearing protocols in that category, forms each one's
market-cap/TVL ratio, winsorises the ratios to `[0.005, 3]` so one outlier cannot price a
category, takes the median, and shrinks that median toward the global median in log space
with a prior weight of 6 pseudo-observations. A category with one comparable is mostly the
market; one with fifteen is mostly itself. Categories with no comparable use the global
median and are labelled as the weakest evidence.

```
implied  = TVL × category_multiple × momentum × maturity × breadth
momentum = 1 + 0.35 · tanh(change_7d / 25)            (bounded ±35%)
maturity = 0.82 + 0.36 · (1 − exp(−age_days / 540))   (time running, no token recorded)
breadth  = 1 + 0.02 · min(chains − 1, 5)              (capped +10%)
```

A separate **readiness** score (0–100: age, category tokenisation rate, chain breadth,
momentum, size) is shown beside value and never multiplied into it: what a token would be
worth and how launch-shaped the record looks are different questions. No protocol name is
special-cased. Wrapped, staked, bridged and exchange products are excluded from the board
(their token, in effect, already trades); every watchlist slug is always included.

Wording discipline: the snapshot is a record, not proof, so the entry says a protocol
**records no token** — never that it has none. Implied value is a claim about peer pricing,
not a prediction that a token will launch.

## Farm plans

Each plan is generated from the protocol's own record: category picks the core action
(curated-vault deposit, RWA onboarding, supply-and-borrow, balanced LP, …), the first two
chains pick where, TVL picks the capital tier ($50–$500), age picks the hold (30–60 days),
and a slug hash picks phrasing variants. Every step states its cost and time. The dashboard
carries the same generator as `lib/model.ts`, so the page and `board.json` agree.

## Run

Node 22+, standard library only, no network.

```sh
mkdir -p out
MAKEFUN_OUTPUT_DIR=out node main.ts --input /path/to/snapshot.json
```

In the grader, `main.ts` reads `/input/snapshot.json` and writes `/output/board.json`,
`/output/data.js`, `/output/dashboard/`, `/output/screenshots/` and `/output/dossier.json`
(via the vendored `vendor/makefun-board.ts`, copied unchanged from the kit starter).
Running it twice writes byte-identical output.

Screenshots are stored in this repository as base64 text (`screenshots/*.png.b64`) because
the files were pushed through a UTF-8-only channel that cannot carry binary PNGs; `main.ts`
decodes them byte-for-byte into `/output/screenshots/*.png` at runtime.

## Layout

- `main.ts` — entrypoint: snapshot in, board + dashboard + screenshots + dossier out
- `lib/model.ts` — comparable-set valuation, readiness, farm-plan generator, board checks
- `dashboard/` — static page (`index.html`, `app.css`, `app.js`); reads `../data.js`
- `screenshots/` — the three dossier screenshots, base64-encoded (see above)
- `vendor/makefun-board.ts` — make.fun's dossier library, unchanged
