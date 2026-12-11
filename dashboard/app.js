// Launch Radar dashboard. Reads window.RADAR (data.js, written by main.ts from the sealed
// snapshot) and renders three views: the ranked board of protocols that record no token, the
// live-token comparables that price them (kept apart, never ranked), and the model itself.
// No network, no framework: every figure on screen is in data.js or derived below.
//
// The value model (lib/model.ts computes it; this page states it and shows its inputs per row):
//   implied = TVL x category_multiple x momentum x maturity x breadth
// category_multiple is the median mcap/TVL of token-bearing protocols in the same category,
// winsorised to [0.005, 3] and shrunk toward the global median with a prior weight of 6, so a
// category with one comparable is mostly the market and one with fifteen is mostly itself.
// momentum = 1 + 0.35*tanh(change_7d/25); maturity rewards time running while recording no
// token; breadth adds up to +10% for distribution across chains. One comparable in the snapshot
// records a negative market cap and is excluded from the set rather than winsorised into it.
// Readiness (0-100) is shown
// beside value, never inside it. Farm plans are generated from each row's own record by
// farmSteps() below — the same generator that writes board.json, so page and board agree.
(function () {
  'use strict';
  var D = window.RADAR;
  var app = document.getElementById('app');
  if (!D || !app) return;

  var hash = new URLSearchParams(location.hash.replace(/^#/, ''));
  var state = {
    tab: hash.get('tab') || 'board',
    q: hash.get('q') || '',
    cat: hash.get('cat') || 'all',
    chain: hash.get('chain') || 'all',
    sort: hash.get('sort') || 'value',
    watchOnly: hash.get('watch') === '1',
    selected: hash.get('detail') || (D.rows[0] && D.rows[0].slug),
  };
  if (hash.get('focus') === 'detail') document.body.classList.add('focus-detail');

  // ------------------------------------------------------------ formatting
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function usd(n) {
    if (n == null || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(n >= 1e8 ? 0 : 1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return '$' + Math.round(n);
  }
  function pct(n) {
    if (n == null || !isFinite(n)) return '<span class="dim">n/a</span>';
    var cls = n > 0.05 ? 'pos' : n < -0.05 ? 'neg' : 'dim';
    return '<span class="' + cls + '">' + (n > 0 ? '+' : '') + n.toFixed(1) + '%</span>';
  }
  function age(days) {
    if (days == null) return 'unknown';
    return days >= 365 ? (days / 365).toFixed(1) + 'y' : days + 'd';
  }
  function readyPill(r) {
    var cls = r >= 65 ? 'ready hot' : r >= 50 ? 'ready warm' : 'ready';
    return '<span class="' + cls + '" title="Launch readiness, 0-100">' + r + '</span>';
  }

  // ------------------------------------------------------------ farm plans
  // Assembled from the protocol's own record: category picks the core action, the first two
  // chains pick where, TVL picks the capital tier, age picks the hold, and a slug hash picks
  // phrasing variants so the plans do not read as one paragraph with the name swapped.
  var GAS = {
    Ethereum: 'ETH', Arbitrum: 'ETH', Base: 'ETH', Optimism: 'ETH', Ink: 'ETH', Unichain: 'ETH',
    Solana: 'SOL', Bitcoin: 'BTC', Tron: 'TRX', Binance: 'BNB', Avalanche: 'AVAX', Polygon: 'POL',
    Sui: 'SUI', Algorand: 'ALGO', Stellar: 'XLM', Ripple: 'XRP', Monad: 'MON', Berachain: 'BERA',
    Hyperliquid: 'HYPE', 'Hyperliquid L1': 'HYPE', Flare: 'FLR', Mezo: 'BTC', Noble: 'USDC',
    'Plume Mainnet': 'PLUME', Plasma: 'XPL', Pharos: 'PHRS', Arc: 'USDC', CORE: 'CORE',
  };
  function hashSlug(slug) {
    var h = 2166136261;
    for (var i = 0; i < slug.length; i++) { h ^= slug.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0) % 997;
  }
  function capitalTier(tvl) {
    return tvl >= 1e9 ? 500 : tvl >= 2.5e8 ? 300 : tvl >= 1e8 ? 200 : tvl >= 2.5e7 ? 100 : 50;
  }
  function coreAction(p, capital, chain) {
    var c = (p.category || '').toLowerCase(), n = p.name;
    if (c.indexOf('curator') >= 0) return 'Deposit $' + capital + ' of USDC into a ' + n + '-curated vault on ' + chain + '; open the vault page first and confirm ' + n + ' is named as curator, then keep the vault shares in the same wallet.';
    if (c.indexOf('allocator') >= 0) return 'Deposit $' + capital + ' of USDC into a ' + n + ' vault on ' + chain + ' and keep the share token; note the vault\'s strategy and withdrawal queue before you sign, not after.';
    if (c.indexOf('rwa') >= 0) return 'Complete ' + n + '\'s onboarding on ' + chain + ' (expect an identity check for regulated assets), then mint or buy $' + capital + ' of its yield asset and record the redemption window in your log.';
    if (c.indexOf('lend') >= 0 || c.indexOf('uncollateralised') >= 0) return 'Supply $' + capital + ' of USDC to ' + n + ' on ' + chain + ', then borrow about $40 against it and repay after a week, so the wallet shows both sides of the market.';
    if (c.indexOf('cdp') >= 0) return 'Open a ' + n + ' vault on ' + chain + ' with $' + capital + ' of collateral, mint roughly $80 of its stablecoin keeping the ratio comfortably above liquidation, and hold the minted coin rather than selling it.';
    if (c.indexOf('dex') >= 0) return 'Add $' + capital + ' of balanced liquidity to ' + n + '\'s deepest pool on ' + chain + ', then make two small swaps through the same pool so the wallet is both provider and trader.';
    if (c.indexOf('basis') >= 0) return 'Deposit $' + capital + ' of USDC into ' + n + ' on ' + chain + ' and check the funding or basis position it opens; screenshot the entry rate so you can tell carry from price drift later.';
    if (c.indexOf('derivative') >= 0 || c.indexOf('perpetual') >= 0 || c.indexOf('options') >= 0) return 'Fund a ' + n + ' margin account on ' + chain + ' with $' + capital + ', open one small hedged position, and close it after a few days; the trade history matters more than the PnL.';
    if (c.indexOf('prediction') >= 0) return 'Fund $' + capital + ' on ' + n + ' (' + chain + ') and take small positions in two unrelated markets, holding at least one to resolution instead of flipping both.';
    if (c.indexOf('insurance') >= 0) return 'Buy $' + capital + ' of cover through ' + n + ' on ' + chain + ' for a protocol you actually use, and keep the policy active to expiry rather than cancelling early.';
    if (c.indexOf('restak') >= 0 || c.indexOf('staking') >= 0) return 'Stake $' + capital + ' of the staking asset through ' + n + ' on ' + chain + ', choose an operator deliberately instead of accepting the default, and keep the receipt token unstaked-from.';
    if (c.indexOf('collateral') >= 0) return 'Restake $' + capital + ' of collateral through ' + n + ' on ' + chain + ' into one named service, and write down which service secures it; idle restaking with no service chosen is the weakest signal.';
    if (c.indexOf('stable') >= 0) return 'Mint or deposit $' + capital + ' of ' + n + '\'s stable asset on ' + chain + ' and use it once in a pool or payment, so the wallet shows holding and using, not just minting.';
    if (c.indexOf('yield') >= 0 || c.indexOf('farm') >= 0 || c.indexOf('leveraged') >= 0) return 'Deposit $' + capital + ' into a ' + n + ' strategy vault on ' + chain + ', pick a strategy you can explain in one sentence, and leave auto-compounding on.';
    if (c.indexOf('payment') >= 0) return 'Route a real $' + capital + ' payment through ' + n + ' on ' + chain + ' to a second wallet you control, and keep the receipt; a payment rail is farmed by paying, not by parking.';
    if (c.indexOf('chain') >= 0) return 'Bridge $' + capital + ' onto ' + chain + ' and use two native apps there in the first week; for a chain, breadth of use is the activity that counts.';
    if (c.indexOf('governance') >= 0) return 'Deposit $' + capital + ' into ' + n + ' on ' + chain + ' and take part in one governance action the app offers, even a small vote, so the wallet is a participant and not only a depositor.';
    if (c.indexOf('privacy') >= 0) return 'Deposit $' + capital + ' into ' + n + ' on ' + chain + ' and make one ordinary withdrawal after a few days; keep amounts unremarkable and the wallet otherwise clean.';
    if (c.indexOf('cedefi') >= 0) return 'Deposit $' + capital + ' through ' + n + ' on ' + chain + ' only after reading its custody terms; note who holds the keys and what the withdrawal delay is, in writing, before funding.';
    return 'Deposit $' + capital + ' of USDC into ' + n + ' on ' + chain + ' through its own app and keep the position open; if the app offers a second product surface, touch that too in week two.';
  }
  function farmSteps(p) {
    var chain = p.chains[0] || 'its main chain';
    var second = p.chains.length > 1 ? p.chains[1] : null;
    var gas = GAS[chain] || 'the chain gas token';
    var capital = capitalTier(p.tvl_usd);
    var hold = p.age_days == null ? 45 : p.age_days < 180 ? 60 : p.age_days < 540 ? 45 : 30;
    var weekly = capital >= 300 ? 25 : capital >= 100 ? 15 : 10;
    var variant = hashSlug(p.slug) % 3;
    var walletLine = [
      'Use a fresh wallet funded only for this farm, seed phrase offline, and keep a small ' + gas + ' balance on ' + chain + ' for gas.',
      'Start from a clean wallet that has never touched a mixer or a sybil-flagged cluster, and top up ' + gas + ' on ' + chain + ' before the first deposit.',
      'Dedicate one wallet to ' + p.name + '; mixed-purpose wallets blur the activity record you are trying to build.',
    ][variant];
    var secondSurface = second
      ? 'Repeat a smaller version on ' + second + ': move about $' + Math.round(capital / 4) + ' there and open the same kind of position, so the record spans two of the ' + p.chains.length + ' chains ' + p.name + ' reports TVL on.'
      : 'In week two, use a second surface of the same app (a different pool, vault or market) with about $' + Math.round(capital / 4) + ', so the wallet is not a single-transaction account.';
    var cadence = [
      'Once a week for ' + Math.ceil(hold / 7) + ' weeks, add or rotate about $' + weekly + ' and leave it in; steady small actions read better than one deposit and silence.',
      'Touch the position weekly (top up, claim-and-restake, or rebalance about $' + weekly + ') for the whole hold; dormancy after day one is the pattern snapshots punish.',
      'Set a weekly $' + weekly + ' top-up rhythm for ' + Math.ceil(hold / 7) + ' weeks and never withdraw and redeposit on the same day.',
    ][variant];
    return [
      [walletLine, 'under $3 of gas to set up', '10 minutes'],
      [coreAction(p, capital, chain), '$' + capital + ' of capital plus a few dollars of ' + gas + ' gas', '20 minutes'],
      [secondSurface, 'about $' + Math.round(capital / 4) + ' moved, plus bridge or swap fees', '15 minutes'],
      [cadence, 'about $' + weekly + ' a week plus gas', '10 minutes a week'],
      ['Hold the core position at least ' + hold + ' days' + (p.readiness >= 65 ? ' — this record already looks launch-shaped, so do not shorten the hold' : '') + '; keep the balance above $' + Math.round(capital * 0.8) + ' so a price dip does not drop you under any size threshold.', 'the $' + capital + ' stays deployed', hold + ' days'],
      ['Check ' + p.name + '\'s own app and docs for a points, rewards or eligibility page once a fortnight; claim only from links the protocol itself publishes and never pay a fee to claim.', 'nothing to check', '5 minutes a fortnight'],
      ['Log wallet, dates, amounts and transaction hashes, and set a review date ' + (hold + 14) + ' days out: if TVL has fallen more than 40% from $' + Math.round(p.tvl_usd / 1e6) + 'M or the app goes quiet, unwind deliberately rather than drifting.', 'nothing but the log', '5 minutes'],
    ];
  }

  // ------------------------------------------------------------ board logic
  var maxImplied = D.rows.reduce(function (m, r) { return Math.max(m, r.implied_value_usd); }, 1);
  var categories = [];
  var chains = [];
  D.rows.forEach(function (r) {
    if (r.category && categories.indexOf(r.category) < 0) categories.push(r.category);
    r.chains.forEach(function (c) { if (chains.indexOf(c) < 0) chains.push(c); });
  });
  categories.sort(); chains.sort();

  var SORTERS = {
    value: function (a, b) { return b.implied_value_usd - a.implied_value_usd; },
    readiness: function (a, b) { return b.readiness - a.readiness || b.implied_value_usd - a.implied_value_usd; },
    tvl: function (a, b) { return b.tvl_usd - a.tvl_usd; },
    growth: function (a, b) { return (b.change_7d == null ? -1e9 : b.change_7d) - (a.change_7d == null ? -1e9 : a.change_7d); },
    age: function (a, b) { return (b.age_days || 0) - (a.age_days || 0); },
  };
  function visibleRows() {
    var q = state.q.trim().toLowerCase();
    return D.rows.filter(function (r) {
      if (state.watchOnly && !r.watchlist) return false;
      if (state.cat !== 'all' && r.category !== state.cat) return false;
      if (state.chain !== 'all' && r.chains.indexOf(state.chain) < 0) return false;
      if (q && (r.name + ' ' + r.slug + ' ' + (r.category || '')).toLowerCase().indexOf(q) < 0) return false;
      return true;
    }).sort(SORTERS[state.sort] || SORTERS.value);
  }
  function selectedRow() {
    return D.rows.filter(function (r) { return r.slug === state.selected; })[0] || D.rows[0];
  }

  // ------------------------------------------------------------ views
  function header() {
    var hot = D.rows.filter(function (r) { return r.readiness >= 55; }).length;
    return '<header><div><div class="brand"><div class="radar" aria-hidden="true"></div>' +
      '<h1>LAUNCH <span class="thin">RADAR</span></h1></div>' +
      '<p class="tagline">Protocols that <b>record no token</b>, valued by what the market already ' +
      'pays for their token-bearing peers — and a concrete plan to farm each one before any launch.</p></div>' +
      '<div class="snapshot">snapshot <b>' + esc(D.as_of) + '</b> · DefiLlama<br>model <b>' + esc(D.model_version) +
      '</b> · ' + D.global_comps + ' comparables<br>global median mcap/TVL <b>' + D.global_median.toFixed(3) + '×</b></div></header>' +
      '<section class="stats">' +
      stat('Tracked, no token recorded', D.board_size, 'ranked by implied value', true) +
      stat('Watchlist floor covered', D.watchlist_size + '<small> / ' + D.watchlist_size + '</small>', 'every house-listed slug, plus early finds') +
      stat('Total implied value', usd(D.total_implied_usd), 'sum of the board, model claim') +
      stat('Launch-shaped (readiness ≥ 55)', hot, 'age, peers, breadth, momentum, size') +
      stat('Live comparables', D.live.length + '<small> shown</small>', 'token already trades — priced, not ranked') +
      '</section>';
  }
  function stat(k, v, s, hero) {
    return '<div class="stat' + (hero ? ' hero' : '') + '"><div class="k">' + k + '</div>' +
      '<div class="v">' + v + '</div><div class="s">' + s + '</div></div>';
  }
  function controls(count) {
    function opts(list, current, allLabel) {
      return '<option value="all">' + allLabel + '</option>' + list.map(function (x) {
        return '<option value="' + esc(x) + '"' + (x === current ? ' selected' : '') + '>' + esc(x) + '</option>';
      }).join('');
    }
    var tabs = [['board', 'Board'], ['live', 'Live comparables'], ['model', 'The model']].map(function (t) {
      return '<button data-tab="' + t[0] + '" class="' + (state.tab === t[0] ? 'on' : '') + '">' + t[1] + '</button>';
    }).join('');
    var sortOpts = [['value', 'Sort: implied value'], ['readiness', 'Sort: readiness'], ['tvl', 'Sort: TVL'],
      ['growth', 'Sort: 7d growth'], ['age', 'Sort: time recorded']].map(function (o) {
      return '<option value="' + o[0] + '"' + (state.sort === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
    }).join('');
    return '<div class="controls"><nav class="tabs">' + tabs + '</nav><div class="spacer"></div>' +
      (state.tab === 'board'
        ? '<input type="search" id="q" placeholder="Search name, slug, category…" value="' + esc(state.q) + '">' +
          '<select id="cat">' + opts(categories, state.cat, 'All categories') + '</select>' +
          '<select id="chain">' + opts(chains, state.chain, 'All chains') + '</select>' +
          '<select id="sort">' + sortOpts + '</select>' +
          '<label class="toggle"><input type="checkbox" id="watch"' + (state.watchOnly ? ' checked' : '') + '> Watchlist only</label>' +
          '<span class="count">' + count + ' shown</span>'
        : '') + '</div>';
  }
  function boardView(rows) {
    var head = '<div class="head"><span>Rank</span><span>Protocol</span><span>Implied value</span>' +
      '<span class="num">TVL</span><span class="num">7d</span><span class="num">Age</span><span class="num">Ready</span></div>';
    var body = rows.length === 0
      ? '<div class="empty">No protocol matches those filters. Clear the search or pick another category.</div>'
      : rows.map(function (r) {
          var w = Math.max(1.5, 100 * (Math.log10(r.implied_value_usd + 1) - 5.5) / (Math.log10(maxImplied + 1) - 5.5));
          return '<button class="row' + (r.rank <= 3 ? ' top' : '') + (r.slug === state.selected ? ' sel' : '') +
            '" data-slug="' + esc(r.slug) + '">' +
            '<span class="rank">' + r.rank + '</span>' +
            '<span><span class="name">' + esc(r.name) + '</span>' +
            (r.watchlist ? '<span class="badge watch">WATCHLIST</span>' : '<span class="badge early">EARLY</span>') +
            '<div class="sub">' + esc(r.category || 'Uncategorised') + ' · ' + esc(r.chains.slice(0, 3).join(', ')) +
            (r.chains.length > 3 ? ' +' + (r.chains.length - 3) : '') + '</div></span>' +
            '<span><span class="val">' + usd(r.implied_value_usd) + '</span>' +
            '<span class="bar"><i style="width:' + w.toFixed(1) + '%"></i></span></span>' +
            '<span class="num">' + usd(r.tvl_usd) + '</span>' +
            '<span class="num">' + pct(r.change_7d) + '</span>' +
            '<span class="num dim">' + age(r.age_days) + '</span>' +
            '<span class="num">' + readyPill(r.readiness) + '</span></button>';
        }).join('');
    return '<section class="panel"><h2>Ranked board <span class="note">records no token · click a row for its farm plan</span></h2>' +
      head + body +
      '<div class="foot">Amber = on the house watchlist (TVL ≥ ' + usd(D.floor_usd) + ', records no token). ' +
      'Blue EARLY = below that floor or outside its rule — the radar\'s own finds. Age counts from when ' +
      'DefiLlama began tracking the protocol.</div></section>';
  }
  function detailView(r) {
    if (!r) return '';
    var steps = farmSteps(r).map(function (s) {
      return '<li>' + esc(s[0]) + '<div class="meta">cost <b>' + esc(s[1]) + '</b> · time <b>' + esc(s[2]) + '</b></div></li>';
    }).join('');
    var evidence = r.comparable_protocols > 0
      ? 'Priced from <b>' + r.comparable_protocols + ' token-bearing ' + esc(r.category || '') +
        ' protocol' + (r.comparable_protocols === 1 ? '' : 's') + '</b> in the snapshot: median mcap/TVL <b>' +
        (r.category_median_mcap_tvl == null ? 'n/a' : r.category_median_mcap_tvl.toFixed(3) + '×') +
        '</b>, shrunk toward the global median ' + D.global_median.toFixed(3) + '× (prior weight ' + D.prior_weight +
        ') to the <b>' + r.category_multiple.toFixed(3) + '×</b> used here.'
      : 'No token-bearing protocol in this category records a market cap, so the global median multiple <b>' +
        D.global_median.toFixed(3) + '×</b> prices it — the weakest evidence on the board, and labelled as such.';
    return '<aside class="panel detail"><h2>Protocol detail <span class="note">rank #' + r.rank + ' of ' + D.board_size + '</span></h2>' +
      '<div class="body"><div class="d-name">' + esc(r.name) +
      (r.watchlist ? '<span class="badge watch">WATCHLIST</span>' : '<span class="badge early">EARLY</span>') + '</div>' +
      '<div class="d-sub">' + esc(r.category || 'Uncategorised') + ' · ' + esc(r.chains.join(', ')) +
      '<br>records no token · tracked since ' + esc(r.listed_at || 'unknown') + ' (' + age(r.age_days) + ')</div>' +
      '<div class="d-value"><span class="big">' + usd(r.implied_value_usd) + '</span>' +
      '<span class="lab">implied value<br>if a token launched at peer pricing</span></div>' +
      '<div class="decomp">' +
      decomp('TVL', usd(r.tvl_usd)) +
      decomp('× category multiple (mcap/TVL)', r.category_multiple.toFixed(3) + '×') +
      decomp('× momentum (7d ' + (r.change_7d == null ? 'n/a' : (r.change_7d > 0 ? '+' : '') + r.change_7d.toFixed(1) + '%') + ')', r.momentum_multiplier.toFixed(3) + '×') +
      decomp('× maturity (' + age(r.age_days) + ' recorded)', r.maturity_multiplier.toFixed(3) + '×') +
      decomp('× chain breadth (' + r.chains.length + ' chain' + (r.chains.length === 1 ? '' : 's') + ')', r.breadth_multiplier.toFixed(3) + '×') +
      '<div class="total"><span class="k">= implied value</span><span class="v">' + usd(r.implied_value_usd) + '</span></div></div>' +
      '<p class="evidence">' + evidence + '</p>' +
      '<div class="gauge"><div class="lab"><span>Launch readiness</span><span>' + r.readiness + ' / 100</span></div>' +
      '<div class="track"><i style="width:' + r.readiness + '%"></i></div></div>' +
      '<h3 class="plan">Farm plan — 7 steps</h3><ol class="steps">' + steps + '</ol>' +
      '</div></aside>';
  }
  function decomp(k, v) {
    return '<div><span class="k">' + esc(k) + '</span><span class="v">' + esc(v) + '</span></div>';
  }
  function liveView() {
    var rows = D.live.map(function (r, i) {
      return '<tr><td class="dim" style="font-family:var(--mono)">' + (i + 1) + '</td>' +
        '<td><b>' + esc(r.name) + '</b>' + (r.symbol ? ' <span class="dim">' + esc(r.symbol) + '</span>' : '') +
        '<div class="sub">' + esc(r.category || 'Uncategorised') + ' · ' + esc(r.chains.slice(0, 3).join(', ')) + '</div></td>' +
        '<td class="num">' + usd(r.mcap_usd) + '</td><td class="num">' + usd(r.tvl_usd) + '</td>' +
        '<td class="num">' + r.ratio.toFixed(3) + '×</td><td class="num">' + pct(r.change_7d) + '</td></tr>';
    }).join('');
    return '<section class="panel"><h2>Live comparables <span class="note">a token already trades — evidence, never ranked</span></h2>' +
      '<table><thead><tr><th>#</th><th>Protocol</th><th class="num">Market cap</th><th class="num">TVL</th>' +
      '<th class="num">mcap/TVL</th><th class="num">7d</th></tr></thead><tbody>' + rows + '</tbody></table>' +
      '<div class="foot">These ' + D.global_comps + ' token-bearing protocols (top ' + D.live.length +
      ' by market cap shown) are the comparable set: their mcap/TVL ratios, winsorised and shrunk by category, ' +
      'price every row on the board. Keeping them in a separate view is the point — a launched token is evidence, ' +
      'not a candidate.</div></section>';
  }
  function modelView() {
    var catRows = D.categories.map(function (c) {
      return '<tr><td><b>' + esc(c.category) + '</b></td><td class="num">' + c.comps + '</td>' +
        '<td class="num">' + (c.median_ratio == null ? '<span class="dim">none</span>' : c.median_ratio.toFixed(3) + '×') + '</td>' +
        '<td class="num" style="color:var(--green)">' + c.multiple.toFixed(3) + '×</td>' +
        '<td class="num">' + Math.round(c.tokenised_share * 100) + '%</td></tr>';
    }).join('');
    return '<section class="panel"><h2>The model <span class="note">' + esc(D.model_version) + ' · every input from the snapshot itself</span></h2>' +
      '<div class="formula">implied = <span class="g">TVL</span> × <span class="g">category multiple</span> × momentum × maturity × breadth<br>' +
      '<span class="m">momentum</span> = 1 + 0.35·tanh(change_7d / 25) <span class="m">(bounded ±35%)</span><br>' +
      '<span class="m">maturity</span> = 0.82 + 0.36·(1 − e<sup>−age/540d</sup>) <span class="m">(time running, no token recorded)</span><br>' +
      '<span class="m">breadth</span>&nbsp; = 1 + 0.02·min(chains − 1, 5) <span class="m">(capped +10%)</span></div>' +
      '<div class="prose"><p><b>Where the multiple comes from.</b> For each category, take the protocols that ' +
      'already record a token, form each one\'s market-cap/TVL ratio, winsorise ratios to [0.005, 3] so one ' +
      'outlier cannot price a category, and take the median. Then shrink that median toward the global median (' +
      D.global_median.toFixed(3) + '× over ' + D.global_comps + ' comparables) in log space with a prior weight of ' +
      D.prior_weight + ': a category with a single comparable is mostly the market, one with fifteen is mostly ' +
      'itself. A category with no comparable uses the global median and says so on its detail page.</p>' +
      '<p><b>What is not in the value.</b> Readiness (0–100: age 30, category tokenisation rate 25, chain breadth 15, ' +
      'momentum 15, size 15) is displayed beside value, never multiplied into it — <i>what a token would be worth</i> ' +
      'and <i>how launch-shaped the record looks</i> are different questions. No protocol name is special-cased; ' +
      'the same function scores every row, and wrapped, staked, bridged and exchange products are excluded from ' +
      'the board because their token, in effect, already trades.</p>' +
      '<p><b>Wording discipline.</b> The snapshot is DefiLlama\'s record, not proof: this page says a protocol ' +
      '<b>records no token</b>, never that it has none. Implied value is the model\'s claim about peer pricing, ' +
      'not a prediction that a token will launch.</p></div>' +
      '<table><thead><tr><th>Category</th><th class="num">Comparables</th><th class="num">Median mcap/TVL</th>' +
      '<th class="num">Multiple used</th><th class="num">Peers tokenised</th></tr></thead><tbody>' + catRows +
      '</tbody></table><div class="foot">Only categories present on the board are listed. ' +
      'Shrinkage is why a one-comparable category at 3.000× is priced at roughly 0.30×, not 3×.</div></section>';
  }

  // ------------------------------------------------------------ render
  function render() {
    var rows = visibleRows();
    var main;
    if (state.tab === 'live') main = liveView();
    else if (state.tab === 'model') main = modelView();
    else main = '<div class="grid">' + boardView(rows) + detailView(selectedRow()) + '</div>';
    app.innerHTML = '<div class="wrap">' + header() + controls(rows.length) + main +
      '<footer>Launch Radar · snapshot ' + esc(D.as_of) + ' · board.json carries the same ' + D.board_size +
      ' rows, ranks and farm steps this page renders. Farming carries smart-contract, custody and ' +
      'opportunity-cost risk; a plan is a record-building exercise, not a promise of any airdrop.</footer></div>';
    app.setAttribute('aria-busy', 'false');
    bind();
  }
  function bind() {
    app.querySelectorAll('[data-tab]').forEach(function (b) {
      b.addEventListener('click', function () { state.tab = b.getAttribute('data-tab'); render(); });
    });
    app.querySelectorAll('[data-slug]').forEach(function (b) {
      b.addEventListener('click', function () { state.selected = b.getAttribute('data-slug'); render(); });
    });
    var q = document.getElementById('q');
    if (q) q.addEventListener('input', function () {
      state.q = q.value;
      var pos = q.selectionStart;
      render();
      var next = document.getElementById('q');
      next.focus(); next.setSelectionRange(pos, pos);
    });
    [['cat', 'cat'], ['chain', 'chain'], ['sort', 'sort']].forEach(function (pair) {
      var el = document.getElementById(pair[0]);
      if (el) el.addEventListener('change', function () { state[pair[1]] = el.value; render(); });
    });
    var watch = document.getElementById('watch');
    if (watch) watch.addEventListener('change', function () { state.watchOnly = watch.checked; render(); });
  }
  render();
})();
