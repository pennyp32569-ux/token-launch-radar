// Launch Radar model: comparable-set valuation from the snapshot's own figures.
//
// The board ranks protocols whose DefiLlama record carries no token (mcap, gecko_id and symbol all
// null). Protocols that already record a token are never ranked; they are the evidence. For every
// category we take the token-bearing protocols in that category, form each one's mcap/TVL ratio,
// winsorise the ratios to [0.005, 3] so one outlier cannot set a category's price, take the median,
// then shrink that median toward the global median in log space with a prior weight of 6 pseudo-
// observations: a category with one comparable is mostly the market, a category with fifteen is
// mostly itself. Categories with no comparable use the global median outright.
//
//   implied = TVL x category_multiple x momentum x maturity x breadth
//   momentum = 1 + 0.35 * tanh(change_7d / 25)          (bounded, a hot week cannot double a value)
//   maturity = 0.82 + 0.36 * (1 - exp(-age_days / 540)) (time running while recording no token)
//   breadth  = 1 + 0.02 * min(chains - 1, 5)            (distribution across chains, capped +10%)
//
// No protocol name is special-cased anywhere: the same function scores every row, and the dashboard
// re-derives each row's value from the published inputs so the page and board.json visibly agree.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export const MODEL_VERSION = 'comp-set-2';
export const PRIOR_WEIGHT = 6;
export const RATIO_FLOOR = 0.005;
export const RATIO_CAP = 3;
export const LIVE_ROWS = 30;

const DAY_MS = 86_400_000;
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** A protocol records no token when all three token fields are null. */
export function recordsNoToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

// Products of a token that already trades, and exchange balance sheets, are not launch candidates.
// Watchlist rows are always kept: the house list is the floor, and this filter only shapes additions.
const EXCLUDED_CATEGORIES = new Set([
  'CEX', 'Bridge', 'Canonical Bridge', 'Cross Chain Bridge',
  'Liquid Staking', 'Liquid Restaking', 'Restaked BTC',
]);
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

export function isLaunchCandidate(p: SnapshotProtocol, watchlist: Set<string>): boolean {
  if (!recordsNoToken(p)) return false;
  if (watchlist.has(p.slug)) return true;
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (VERSIONED.test(p.name) || WRAPPED_WORD.test(p.name)) return false;
  return !EXCHANGE_PREFIXES.some((prefix) => p.name.startsWith(prefix));
}

function median(sorted: number[]): number {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export interface CategoryMultiple {
  category: string;
  comps: number;
  median_ratio: number | null;
  multiple: number;
  tokenised_share: number;
  protocols: number;
}

export interface CompSet {
  global_median: number;
  global_comps: number;
  byCategory: Map<string, CategoryMultiple>;
}

/** Build the comparable set: winsorised mcap/TVL medians per category, shrunk to the global median. */
export function buildCompSet(snapshot: Snapshot): CompSet {
  const ratiosByCategory = new Map<string, number[]>();
  const all: number[] = [];
  const totals = new Map<string, { total: number; tokenised: number }>();
  for (const p of snapshot.protocols) {
    const category = p.category ?? 'Uncategorised';
    const tally = totals.get(category) ?? { total: 0, tokenised: 0 };
    tally.total += 1;
    if (!recordsNoToken(p)) tally.tokenised += 1;
    totals.set(category, tally);
    if (p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0) {
      const ratio = clamp(p.mcap_usd / p.tvl_usd, RATIO_FLOOR, RATIO_CAP);
      all.push(ratio);
      const list = ratiosByCategory.get(category) ?? [];
      list.push(ratio);
      ratiosByCategory.set(category, list);
    }
  }
  all.sort((a, b) => a - b);
  const globalMedian = all.length > 0 ? median(all) : 0.2;
  const byCategory = new Map<string, CategoryMultiple>();
  for (const [category, tally] of totals) {
    const ratios = (ratiosByCategory.get(category) ?? []).slice().sort((a, b) => a - b);
    const med = ratios.length > 0 ? median(ratios) : null;
    const multiple = med === null
      ? globalMedian
      : Math.exp((ratios.length * Math.log(med) + PRIOR_WEIGHT * Math.log(globalMedian)) / (ratios.length + PRIOR_WEIGHT));
    byCategory.set(category, {
      category,
      comps: ratios.length,
      median_ratio: med === null ? null : round4(med),
      multiple: round4(multiple),
      tokenised_share: round4(tally.total > 0 ? tally.tokenised / tally.total : 0),
      protocols: tally.total,
    });
  }
  return { global_median: round4(globalMedian), global_comps: all.length, byCategory };
}

export interface Valuation {
  implied: number;
  multiple: number;
  comps: number;
  median_ratio: number | null;
  momentum: number;
  maturity: number;
  breadth: number;
  age: number | null;
  readiness: number;
}

/**
 * Readiness (0-100) is shown beside value, never inside it: how launch-shaped the record looks.
 * Age running with no token recorded, a category where peers already tokenise, chain breadth,
 * recent TVL momentum and sheer size each contribute; the weights are stated on the dashboard.
 */
export function readinessScore(p: SnapshotProtocol, age: number | null, tokenisedShare: number): number {
  const agePart = 30 * (1 - Math.exp(-(age ?? 365) / 720));
  const categoryPart = 25 * clamp(tokenisedShare, 0, 1);
  const breadthPart = 15 * (Math.min(p.chains.length, 6) / 6);
  const momentumPart = 15 * (0.5 + 0.5 * Math.tanh((p.change_7d ?? 0) / 20));
  const sizePart = 15 * clamp((Math.log10(Math.max(p.tvl_usd, 1)) - 6.7) / 2.8, 0, 1);
  return Math.round(agePart + categoryPart + breadthPart + momentumPart + sizePart);
}

export function valueProtocol(p: SnapshotProtocol, asOf: string, comps: CompSet): Valuation {
  const cat = comps.byCategory.get(p.category ?? 'Uncategorised');
  const multiple = cat?.multiple ?? comps.global_median;
  const age = ageDays(asOf, p.listed_at);
  const momentum = 1 + 0.35 * Math.tanh((p.change_7d ?? 0) / 25);
  const maturity = 0.82 + 0.36 * (1 - Math.exp(-(age ?? 365) / 540));
  const breadth = 1 + 0.02 * Math.min(Math.max(p.chains.length - 1, 0), 5);
  const implied = Math.max(1, Math.round(p.tvl_usd * multiple * momentum * maturity * breadth));
  return {
    implied,
    multiple,
    comps: cat?.comps ?? 0,
    median_ratio: cat?.median_ratio ?? null,
    momentum: round4(momentum),
    maturity: round4(maturity),
    breadth: round4(breadth),
    age,
    readiness: readinessScore(p, age, cat?.tokenised_share ?? 0),
  };
}

// ---------------------------------------------------------------- farm plans
// A plan is assembled from the protocol's own record: category decides the core action, the first
// two chains decide where, TVL decides the capital tier, age decides the hold, and a hash of the
// slug picks phrasing variants so 197 plans do not read as one paragraph with the name swapped.
// dashboard/app.js carries the same generator; board.json and the page must show identical steps.

const GAS_TOKEN: Record<string, string> = {
  Ethereum: 'ETH', Arbitrum: 'ETH', Base: 'ETH', Optimism: 'ETH', Ink: 'ETH', Unichain: 'ETH',
  Solana: 'SOL', Bitcoin: 'BTC', Tron: 'TRX', Binance: 'BNB', Avalanche: 'AVAX', Polygon: 'POL',
  Sui: 'SUI', Algorand: 'ALGO', Stellar: 'XLM', Ripple: 'XRP', Monad: 'MON', Berachain: 'BERA',
  Hyperliquid: 'HYPE', 'Hyperliquid L1': 'HYPE', Flare: 'FLR', Mezo: 'BTC', Noble: 'USDC',
  'Plume Mainnet': 'PLUME', Plasma: 'XPL', Pharos: 'PHRS', Arc: 'USDC', CORE: 'CORE',
};

function hashSlug(slug: string): number {
  let h = 2166136261;
  for (let i = 0; i < slug.length; i++) {
    h ^= slug.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 997;
}

function capitalTier(tvl: number): number {
  if (tvl >= 1_000_000_000) return 500;
  if (tvl >= 250_000_000) return 300;
  if (tvl >= 100_000_000) return 200;
  if (tvl >= 25_000_000) return 100;
  return 50;
}

function coreAction(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const n = p.name;
  if (c.includes('curator')) return `Deposit $${capital} of USDC into a ${n}-curated vault on ${chain}; open the vault page first and confirm ${n} is named as curator, then keep the vault shares in the same wallet.`;
  if (c.includes('allocator')) return `Deposit $${capital} of USDC into a ${n} vault on ${chain} and keep the share token; note the vault's strategy and withdrawal queue before you sign, not after.`;
  if (c.includes('rwa')) return `Complete ${n}'s onboarding on ${chain} (expect an identity check for regulated assets), then mint or buy $${capital} of its yield asset and record the redemption window in your log.`;
  if (c.includes('lend') || c.includes('uncollateralised')) return `Supply $${capital} of USDC to ${n} on ${chain}, then borrow about $40 against it and repay after a week, so the wallet shows both sides of the market.`;
  if (c.includes('cdp')) return `Open a ${n} vault on ${chain} with $${capital} of collateral, mint roughly $80 of its stablecoin keeping the ratio comfortably above liquidation, and hold the minted coin rather than selling it.`;
  if (c.includes('dex')) return `Add $${capital} of balanced liquidity to ${n}'s deepest pool on ${chain}, then make two small swaps through the same pool so the wallet is both provider and trader.`;
  if (c.includes('basis')) return `Deposit $${capital} of USDC into ${n} on ${chain} and check the funding or basis position it opens; screenshot the entry rate so you can tell carry from price drift later.`;
  if (c.includes('derivative') || c.includes('perpetual') || c.includes('options')) return `Fund a ${n} margin account on ${chain} with $${capital}, open one small hedged position, and close it after a few days; the trade history matters more than the PnL.`;
  if (c.includes('prediction')) return `Fund $${capital} on ${n} (${chain}) and take small positions in two unrelated markets, holding at least one to resolution instead of flipping both.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover through ${n} on ${chain} for a protocol you actually use, and keep the policy active to expiry rather than cancelling early.`;
  if (c.includes('restak') || c.includes('staking')) return `Stake $${capital} of the staking asset through ${n} on ${chain}, choose an operator deliberately instead of accepting the default, and keep the receipt token unstaked-from.`;
  if (c.includes('collateral')) return `Restake $${capital} of collateral through ${n} on ${chain} into one named service, and write down which service secures it; idle restaking with no service chosen is the weakest signal.`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of ${n}'s stable asset on ${chain} and use it once in a pool or payment, so the wallet shows holding and using, not just minting.`;
  if (c.includes('yield') || c.includes('farm') || c.includes('leveraged')) return `Deposit $${capital} into a ${n} strategy vault on ${chain}, pick a strategy you can explain in one sentence, and leave auto-compounding on.`;
  if (c.includes('payment')) return `Route a real $${capital} payment through ${n} on ${chain} to a second wallet you control, and keep the receipt; a payment rail is farmed by paying, not by parking.`;
  if (c.includes('chain')) return `Bridge $${capital} onto ${chain} and use two native apps there in the first week; for a chain, breadth of use is the activity that counts.`;
  if (c.includes('governance')) return `Deposit $${capital} into ${n} on ${chain} and take part in one governance action the app offers, even a small vote, so the wallet is a participant and not only a depositor.`;
  if (c.includes('privacy')) return `Deposit $${capital} into ${n} on ${chain} and make one ordinary withdrawal after a few days; keep amounts unremarkable and the wallet otherwise clean.`;
  if (c.includes('cedefi')) return `Deposit $${capital} through ${n} on ${chain} only after reading its custody terms; note who holds the keys and what the withdrawal delay is, in writing, before funding.`;
  return `Deposit $${capital} of USDC into ${n} on ${chain} through its own app and keep the position open; if the app offers a second product surface, touch that too in week two.`;
}

export interface FarmInputs {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  age_days: number | null;
  readiness: number;
}

export function farmSteps(p: FarmInputs): string[] {
  const chain = p.chains[0] ?? 'its main chain';
  const second = p.chains.length > 1 ? p.chains[1]! : null;
  const gas = GAS_TOKEN[chain] ?? 'the chain gas token';
  const capital = capitalTier(p.tvl_usd);
  const hold = p.age_days === null ? 45 : p.age_days < 180 ? 60 : p.age_days < 540 ? 45 : 30;
  const weekly = capital >= 300 ? 25 : capital >= 100 ? 15 : 10;
  const variant = hashSlug(p.slug) % 3;
  const walletLine = [
    `Use a fresh wallet funded only for this farm, seed phrase offline, and keep a small ${gas} balance on ${chain} for gas.`,
    `Start from a clean wallet that has never touched a mixer or a sybil-flagged cluster, and top up ${gas} on ${chain} before the first deposit.`,
    `Dedicate one wallet to ${p.name}; mixed-purpose wallets blur the activity record you are trying to build.`,
  ][variant]!;
  const secondSurface = second !== null
    ? `Repeat a smaller version on ${second}: move about $${Math.round(capital / 4)} there and open the same kind of position, so the record spans two of the ${p.chains.length} chains ${p.name} reports TVL on.`
    : `In week two, use a second surface of the same app (a different pool, vault or market) with about $${Math.round(capital / 4)}, so the wallet is not a single-transaction account.`;
  const cadence = [
    `Once a week for ${Math.ceil(hold / 7)} weeks, add or rotate about $${weekly} and leave it in; steady small actions read better than one deposit and silence.`,
    `Touch the position weekly (top up, claim-and-restake, or rebalance about $${weekly}) for the whole hold; dormancy after day one is the pattern snapshots punish.`,
    `Set a weekly $${weekly} top-up rhythm for ${Math.ceil(hold / 7)} weeks and never withdraw and redeposit on the same day.`,
  ][variant]!;
  const steps: Array<[string, string, string]> = [
    [walletLine, 'under $3 of gas to set up', '10 minutes'],
    [coreAction(p as SnapshotProtocol, capital, chain), `$${capital} of capital plus a few dollars of ${gas} gas`, '20 minutes'],
    [secondSurface, `about $${Math.round(capital / 4)} moved, plus bridge or swap fees`, '15 minutes'],
    [cadence, `about $${weekly} a week plus gas`, '10 minutes a week'],
    [`Hold the core position at least ${hold} days${p.readiness >= 65 ? ' — this record already looks launch-shaped, so do not shorten the hold' : ''}; keep the balance above $${Math.round(capital * 0.8)} so a price dip does not drop you under any size threshold.`, `the $${capital} stays deployed`, `${hold} days`],
    [`Check ${p.name}'s own app and docs for a points, rewards or eligibility page once a fortnight; claim only from links the protocol itself publishes and never pay a fee to claim.`, 'nothing to check', '5 minutes a fortnight'],
    [`Log wallet, dates, amounts and transaction hashes, and set a review date ${hold + 14} days out: if TVL has fallen more than 40% from $${Math.round(p.tvl_usd / 1e6)}M or the app goes quiet, unwind deliberately rather than drifting.`, 'nothing but the log', '5 minutes'],
  ];
  return steps.map(([text, cost, time]) => {
    const s = `${text} Cost: ${cost}. Time: ${time}.`;
    return s.length > 600 ? `${s.slice(0, 596)}...` : s;
  });
}

// ---------------------------------------------------------------- board + data

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  watchlist: boolean;
  token_status: 'records-no-token';
  implied_value_usd: number;
  readiness: number;
  model: {
    category_multiple: number;
    comparable_protocols: number;
    category_median_mcap_tvl: number | null;
    momentum_multiplier: number;
    maturity_multiplier: number;
    breadth_multiplier: number;
  };
  farm_steps: string[];
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  symbol: string | null;
  ratio: number;
  change_7d: number | null;
}

export interface RadarData {
  as_of: string;
  floor_usd: number;
  model_version: string;
  global_median: number;
  global_comps: number;
  prior_weight: number;
  watchlist_size: number;
  board_size: number;
  total_implied_usd: number;
  categories: CategoryMultiple[];
  rows: Array<Omit<BoardRow, 'farm_steps' | 'model'> & BoardRow['model']>;
  live: LiveRow[];
}

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const watchlist = new Set(snapshot.watchlist);
  const comps = buildCompSet(snapshot);
  const scored = snapshot.protocols
    .filter((p) => isLaunchCandidate(p, watchlist))
    .map((p) => ({ p, v: valueProtocol(p, snapshot.as_of, comps) }));
  scored.sort((a, b) => b.v.implied - a.v.implied || (a.p.slug < b.p.slug ? -1 : 1));
  const board: BoardRow[] = scored.map(({ p, v }, i) => ({
    rank: i + 1,
    slug: p.slug,
    name: p.name,
    category: p.category,
    chains: p.chains,
    tvl_usd: p.tvl_usd,
    change_7d: p.change_7d,
    listed_at: p.listed_at,
    age_days: v.age,
    watchlist: watchlist.has(p.slug),
    token_status: 'records-no-token',
    implied_value_usd: v.implied,
    readiness: v.readiness,
    model: {
      category_multiple: v.multiple,
      comparable_protocols: v.comps,
      category_median_mcap_tvl: v.median_ratio,
      momentum_multiplier: v.momentum,
      maturity_multiplier: v.maturity,
      breadth_multiplier: v.breadth,
    },
    farm_steps: farmSteps({
      slug: p.slug, name: p.name, category: p.category, chains: p.chains,
      tvl_usd: p.tvl_usd, age_days: v.age, readiness: v.readiness,
    }),
  }));
  const live: LiveRow[] = snapshot.protocols
    .filter((p) => !recordsNoToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || (a.slug < b.slug ? -1 : 1))
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug, name: p.name, category: p.category, chains: p.chains,
      tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd!, symbol: p.symbol,
      ratio: round4(p.tvl_usd > 0 ? p.mcap_usd! / p.tvl_usd : 0), change_7d: p.change_7d,
    }));
  const categories = [...comps.byCategory.values()]
    .filter((c) => board.some((r) => (r.category ?? 'Uncategorised') === c.category))
    .sort((a, b) => b.multiple - a.multiple || (a.category < b.category ? -1 : 1));
  const radar: RadarData = {
    as_of: snapshot.as_of,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    global_median: comps.global_median,
    global_comps: comps.global_comps,
    prior_weight: PRIOR_WEIGHT,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    total_implied_usd: board.reduce((sum, r) => sum + r.implied_value_usd, 0),
    categories,
    rows: board.map(({ farm_steps: _steps, model, ...rest }) => ({ ...rest, ...model })),
    live,
  };
  return { board, radar };
}

export function parseSnapshot(text: string): Snapshot {
  const raw: unknown = JSON.parse(text);
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !Array.isArray(o.protocols) || !Array.isArray(o.watchlist)) {
    throw new Error('snapshot.json lacks as_of, protocols or watchlist');
  }
  const protocols = (o.protocols as unknown[]).map((v, i) => {
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number') {
      throw new Error(`snapshot protocol ${i} lacks slug, name or TVL`);
    }
    const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);
    const str = (x: unknown): string | null => (typeof x === 'string' ? x : null);
    return {
      slug: p.slug, name: p.name, category: str(p.category),
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd, change_7d: num(p.change_7d), mcap_usd: num(p.mcap_usd),
      listed_at: str(p.listed_at), gecko_id: str(p.gecko_id), symbol: str(p.symbol),
    };
  });
  return {
    as_of: o.as_of,
    source: typeof o.source === 'string' ? o.source : '',
    floor_usd: typeof o.floor_usd === 'number' ? o.floor_usd : 0,
    protocols,
    watchlist: (o.watchlist as unknown[]).filter((s): s is string => typeof s === 'string'),
  };
}

export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board has ${board.length} rows`;
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `board misses watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  for (let i = 0; i < board.length; i++) {
    const r = board[i]!;
    if (r.rank !== i + 1) return `row ${i} has rank ${r.rank}`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} implied value invalid`;
    if (i > 0 && r.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i}`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} farm step count`;
    for (const s of r.farm_steps) if (s.trim().length < 20 || s.trim().length > 600) return `${r.slug} farm step length ${s.length}`;
  }
  return null;
}

export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
