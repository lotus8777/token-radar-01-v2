// Radar v2 pricing engine.
//
// The implied value of a pre-token protocol is priced the way the market prices the
// protocols whose tokens already trade: a log-log fit of market cap on TVL, fitted at
// runtime on the snapshot's own traded tokens, with a shrunk offset per category
// group. Three extra signals (seven-day growth, age, chain count) are admitted only
// when they cut held-out error in both a 5-fold cross-validation and a walk-forward
// split; the tests and their numbers travel with the output so the dashboard can
// show its work. Launch odds come from the snapshot's own record: the share of
// same-age peers that already trade. Farm verdicts subtract gas and the opportunity
// cost of locked capital from the odds-weighted share of implied value.

export interface Proto {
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

export interface Snap {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Proto[];
  watchlist: string[];
}

export const ENGINE = 'radar-v2-fitted';

/* ---------------- snapshot parsing ---------------- */

export function loadSnapshot(text: string): Snap {
  const raw = JSON.parse(text) as Record<string, unknown>;
  if (typeof raw.as_of !== 'string' || !Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot shape not recognised');
  }
  const protocols = (raw.protocols as Record<string, unknown>[]).map((p) => ({
    slug: String(p.slug),
    name: String(p.name),
    category: typeof p.category === 'string' ? p.category : null,
    chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
    tvl_usd: typeof p.tvl_usd === 'number' ? p.tvl_usd : 0,
    change_7d: typeof p.change_7d === 'number' ? p.change_7d : null,
    mcap_usd: typeof p.mcap_usd === 'number' ? p.mcap_usd : null,
    listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
    gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
    symbol: typeof p.symbol === 'string' ? p.symbol : null,
  }));
  return {
    as_of: raw.as_of,
    source: typeof raw.source === 'string' ? raw.source : '',
    floor_usd: typeof raw.floor_usd === 'number' ? raw.floor_usd : 0,
    protocols,
    watchlist: raw.watchlist as string[],
  };
}

/* ---------------- lanes ---------------- */

const SET_ASIDE_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const VERSION_TAIL = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_HEAD = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

export const recordsNoToken = (p: Proto): boolean => p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
export const alreadyTrades = (p: Proto): boolean => !recordsNoToken(p);

/** Why a no-token protocol is kept off the ranked board, or null when it may be ranked. */
export function setAsideReason(p: Proto): string | null {
  if (!recordsNoToken(p)) return null;
  if (SET_ASIDE_CATEGORIES.has(p.category ?? '')) return `category ${p.category}: a wrapped, staked or bridged product of a token that trades`;
  if (VERSION_TAIL.test(p.name)) return 'name ends in a version marker: a pool of another protocol';
  if (WRAPPED_WORD.test(p.name)) return 'name carries wrapped/staked/staking: a receipt for a token that trades';
  if (EXCHANGE_HEAD.test(p.name)) return 'name begins with an exchange: the exchange product, not a launch candidate';
  return null;
}

export const rankable = (p: Proto): boolean => recordsNoToken(p) && setAsideReason(p) === null;

/* ---------------- age ---------------- */

const DAY = 86_400_000;
export function ageInDays(asOf: string, listedAt: string | null): number | null {
  if (!listedAt) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY));
}

export type AgeBucket = 'under 6 months' | '6 to 18 months' | '18 to 36 months' | 'over 36 months' | 'age unknown';
export function ageBucket(age: number | null): AgeBucket {
  if (age === null) return 'age unknown';
  if (age < 180) return 'under 6 months';
  if (age < 540) return '6 to 18 months';
  if (age < 1095) return '18 to 36 months';
  return 'over 36 months';
}

/* ---------------- category groups ---------------- */

const GROUP_OF: Record<string, string> = {
  Dexs: 'Trading', Derivatives: 'Trading', Options: 'Trading', 'Options Vault': 'Trading',
  'Interest Rate Derivatives': 'Trading', Synthetics: 'Trading', 'Prediction Market': 'Trading',
  'NFT Marketplace': 'Trading', 'OTC Marketplace': 'Trading', Launchpad: 'Trading',
  Lending: 'Lending & credit', CDP: 'Lending & credit', 'CDP Manager': 'Lending & credit',
  'Collateral Management': 'Lending & credit', 'Collateral Markets': 'Lending & credit',
  'Uncollateralized Lending': 'Lending & credit',
  Yield: 'Yield & curators', 'Yield Aggregator': 'Yield & curators', 'Risk Curators': 'Yield & curators',
  'Onchain Capital Allocator': 'Yield & curators', 'Liquidity Manager': 'Yield & curators',
  'Leveraged Farming': 'Yield & curators', 'Basis Trading': 'Yield & curators', Farm: 'Yield & curators',
  'Liquid Staking': 'Staking & bridges', 'Liquid Restaking': 'Staking & bridges', Restaking: 'Staking & bridges',
  'Staking Pool': 'Staking & bridges', Bridge: 'Staking & bridges', 'Canonical Bridge': 'Staking & bridges',
  'Cross Chain Bridge': 'Staking & bridges', 'Anchor BTC': 'Staking & bridges',
  'Decentralized BTC': 'Staking & bridges', 'Restaked BTC': 'Staking & bridges',
};
export const groupOf = (category: string | null): string => (category !== null && GROUP_OF[category]) || 'Other';
export const GROUPS = ['Trading', 'Lending & credit', 'Yield & curators', 'Staking & bridges', 'Other'];

/* ---------------- the fitted price ---------------- */

interface TrainRow {
  slug: string;
  group: string;
  logTvl: number;
  logMcap: number;
  growth: number; // clamped 7d change, fraction
  logAge: number; // log1p(age days), median-filled when unknown
  chains: number;
  listed: string | null;
}

export interface Fit {
  intercept: number;
  slope: number;
  offsets: Record<string, number>;
  terms: { growth: number; logAge: number; chains: number }; // coefficient, 0 when dropped
  kept: string[];
  n: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length === 0 ? 0 : s[Math.floor(s.length / 2)]!;
};
const quantile = (xs: number[], q: number): number => {
  const s = [...xs].sort((a, b) => a - b);
  if (s.length === 0) return 0;
  const i = clamp(Math.floor(q * s.length), 0, s.length - 1);
  return s[i]!;
};

/** Ordinary least squares for y ~ a + b*x (+ optional extra columns), solved by normal equations. */
function ols(rows: { y: number; x: number[] }[]): number[] {
  const k = rows[0]!.x.length;
  const A: number[][] = Array.from({ length: k }, () => new Array(k).fill(0));
  const v: number[] = new Array(k).fill(0);
  for (const r of rows) {
    for (let i = 0; i < k; i++) {
      v[i]! += r.x[i]! * r.y;
      for (let j = 0; j < k; j++) A[i]![j]! += r.x[i]! * r.x[j]!;
    }
  }
  // Gaussian elimination with partial pivoting.
  for (let c = 0; c < k; c++) {
    let piv = c;
    for (let r = c + 1; r < k; r++) if (Math.abs(A[r]![c]!) > Math.abs(A[piv]![c]!)) piv = r;
    [A[c], A[piv]] = [A[piv]!, A[c]!];
    [v[c], v[piv]] = [v[piv]!, v[c]!];
    const d = A[c]![c]!;
    for (let r = 0; r < k; r++) {
      if (r === c || d === 0) continue;
      const f = A[r]![c]! / d;
      for (let j = c; j < k; j++) A[r]![j]! -= f * A[c]![j]!;
      v[r]! -= f * v[c]!;
    }
  }
  return v.map((_, i) => (A[i]![i] === 0 ? 0 : v[i]! / A[i]![i]!));
}

const SHRINK_K = 8; // group offsets shrink toward zero as n/(n+K)

/** Fit log(mcap) on log(tvl) plus shrunk group offsets, optionally with extra terms. */
function fitPrice(rows: TrainRow[], extras: string[]): Fit {
  const cols = (r: TrainRow): number[] => {
    const x = [1, r.logTvl];
    if (extras.includes('growth')) x.push(r.growth);
    if (extras.includes('logAge')) x.push(r.logAge);
    if (extras.includes('chains')) x.push(r.chains);
    return x;
  };
  let beta = ols(rows.map((r) => ({ y: r.logMcap, x: cols(r) })));
  let offsets: Record<string, number> = {};
  for (let pass = 0; pass < 2; pass++) {
    const resid = new Map<string, number[]>();
    for (const r of rows) {
      const pred = cols(r).reduce((s, xv, i) => s + xv * beta[i]!, 0);
      const list = resid.get(r.group) ?? [];
      list.push(r.logMcap - pred);
      resid.set(r.group, list);
    }
    offsets = {};
    for (const g of GROUPS) {
      const list = resid.get(g) ?? [];
      const mean = list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0;
      offsets[g] = (list.length / (list.length + SHRINK_K)) * mean;
    }
    beta = ols(rows.map((r) => ({ y: r.logMcap - (offsets[r.group] ?? 0), x: cols(r) })));
  }
  const termAt = (name: string): number => {
    const idx = 2 + ['growth', 'logAge', 'chains'].filter((e) => extras.includes(e)).indexOf(name);
    return extras.includes(name) ? beta[idx]! : 0;
  };
  return {
    intercept: beta[0]!,
    slope: beta[1]!,
    offsets,
    terms: { growth: termAt('growth'), logAge: termAt('logAge'), chains: termAt('chains') },
    kept: [...extras],
    n: rows.length,
  };
}

function predictLog(fit: Fit, r: { group: string; logTvl: number; growth: number; logAge: number; chains: number }): number {
  return fit.intercept + fit.slope * r.logTvl + (fit.offsets[r.group] ?? 0)
    + fit.terms.growth * r.growth + fit.terms.logAge * r.logAge + fit.terms.chains * r.chains;
}

interface Metrics { n: number; medianAbsLog: number; meanAbsLog: number; medianFactor: number; r2: number }
function metrics(pairs: { actual: number; pred: number }[]): Metrics {
  const errs = pairs.map((p) => Math.abs(p.actual - p.pred));
  const meanY = pairs.reduce((s, p) => s + p.actual, 0) / Math.max(1, pairs.length);
  const ssTot = pairs.reduce((s, p) => s + (p.actual - meanY) ** 2, 0);
  const ssRes = pairs.reduce((s, p) => s + (p.actual - p.pred) ** 2, 0);
  const med = median(errs);
  return {
    n: pairs.length,
    medianAbsLog: round4(med),
    meanAbsLog: round4(errs.reduce((a, b) => a + b, 0) / Math.max(1, errs.length)),
    medianFactor: round4(Math.exp(med)),
    r2: round4(ssTot === 0 ? 0 : 1 - ssRes / ssTot),
  };
}
export const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

const fnv = (s: string): number => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
};

export interface Validation {
  training_n: number;
  cv5: Metrics;
  walk_forward: Metrics & { train_n: number; split_date: string | null };
  loo: Metrics;
  term_tests: { term: string; cv_factor: number; wf_factor: number; kept: boolean }[];
  band: { p10_factor: number; p90_factor: number; median_factor: number };
}

/** Run every held-out test and return the fit that survives them. */
export function fitAndValidate(snap: Snap): { fit: Fit; validation: Validation; train: TrainRow[] } {
  const ages = snap.protocols.map((p) => ageInDays(snap.as_of, p.listed_at)).filter((a): a is number => a !== null);
  const medAge = median(ages);
  const toRow = (p: Proto): TrainRow => {
    const age = ageInDays(snap.as_of, p.listed_at);
    return {
      slug: p.slug,
      group: groupOf(p.category),
      logTvl: Math.log(p.tvl_usd),
      logMcap: Math.log(p.mcap_usd!),
      growth: clamp(p.change_7d ?? 0, -60, 120) / 100,
      logAge: Math.log1p(age ?? medAge),
      chains: p.chains.length,
      listed: p.listed_at,
    };
  };
  const train = snap.protocols.filter((p) => (p.mcap_usd ?? 0) > 0 && p.tvl_usd > 0 && p.category !== 'CEX').map(toRow);

  const cvPairs = (extras: string[]): { actual: number; pred: number }[] => {
    const out: { actual: number; pred: number }[] = [];
    for (let f = 0; f < 5; f++) {
      const fit = fitPrice(train.filter((r) => fnv(r.slug) % 5 !== f), extras);
      for (const r of train.filter((r) => fnv(r.slug) % 5 === f)) out.push({ actual: r.logMcap, pred: predictLog(fit, r) });
    }
    return out;
  };
  const dated = train.filter((r) => r.listed !== null).sort((a, b) => (a.listed! < b.listed! ? -1 : 1));
  const splitAt = dated[Math.floor(dated.length / 2)]?.listed ?? null;
  const wfPairs = (extras: string[]): { actual: number; pred: number }[] => {
    if (splitAt === null) return [];
    const fit = fitPrice(dated.filter((r) => r.listed! < splitAt), extras);
    return dated.filter((r) => r.listed! >= splitAt).map((r) => ({ actual: r.logMcap, pred: predictLog(fit, r) }));
  };

  const baseCv = metrics(cvPairs([]));
  const baseWf = metrics(wfPairs([]));
  const termTests: Validation['term_tests'] = [];
  const kept: string[] = [];
  for (const term of ['growth', 'logAge', 'chains']) {
    const cvF = round4(metrics(cvPairs([term])).medianAbsLog / baseCv.medianAbsLog);
    const wfF = round4(metrics(wfPairs([term])).medianAbsLog / baseWf.medianAbsLog);
    const pass = cvF < 0.98 && wfF < 1.0;
    if (pass) kept.push(term);
    termTests.push({ term, cv_factor: cvF, wf_factor: wfF, kept: pass });
  }

  const fit = fitPrice(train, kept);
  const oof = cvPairs(kept);
  const resid = oof.map((p) => p.actual - p.pred);
  const looPairs = train.map((r, i) => {
    const f = fitPrice(train.filter((_, j) => j !== i), kept);
    return { actual: r.logMcap, pred: predictLog(f, r) };
  });
  const wf = wfPairs(kept);
  return {
    fit,
    train,
    validation: {
      training_n: train.length,
      cv5: metrics(oof),
      walk_forward: { ...metrics(wf), train_n: dated.filter((r) => splitAt !== null && r.listed! < splitAt).length, split_date: splitAt },
      loo: metrics(looPairs),
      term_tests: termTests,
      band: {
        p10_factor: round4(Math.exp(quantile(resid, 0.1))),
        p90_factor: round4(Math.exp(quantile(resid, 0.9))),
        median_factor: round4(Math.exp(median(resid))),
      },
    },
  };
}

/* ---------------- launch odds ---------------- */

export interface OddsTable {
  by_bucket: Record<string, { n: number; trading: number; rate: number }>;
  by_group: Record<string, { n: number; trading: number; rate: number }>;
}

export function oddsTable(snap: Snap): OddsTable {
  const by_bucket: OddsTable['by_bucket'] = {};
  const by_group: OddsTable['by_group'] = {};
  for (const p of snap.protocols) {
    const b = ageBucket(ageInDays(snap.as_of, p.listed_at));
    const g = groupOf(p.category);
    by_bucket[b] ??= { n: 0, trading: 0, rate: 0 };
    by_group[g] ??= { n: 0, trading: 0, rate: 0 };
    by_bucket[b]!.n++;
    by_group[g]!.n++;
    if (alreadyTrades(p)) { by_bucket[b]!.trading++; by_group[g]!.trading++; }
  }
  for (const t of [by_bucket, by_group]) for (const k of Object.keys(t)) t[k]!.rate = round4(t[k]!.trading / t[k]!.n);
  return { by_bucket, by_group };
}

/** P(token) = 65% same-age-bucket trading share + 35% category-group share, clamped. */
export function launchOdds(p: Proto, asOf: string, odds: OddsTable): number {
  const b = odds.by_bucket[ageBucket(ageInDays(asOf, p.listed_at))]?.rate ?? 0.5;
  const g = odds.by_group[groupOf(p.category)]?.rate ?? 0.5;
  return round4(clamp(0.65 * b + 0.35 * g, 0.02, 0.95));
}

/* ---------------- farm economics ---------------- */

export const FARM = {
  tbill_rate: 0.04,          // opportunity cost of locked capital, per year
  farmer_share: 0.01,        // 1% of implied value to early farmers in aggregate
  farm_per_hour: 15,         // FARM needs at least this net $/hour
};

const GAS_USD: Record<string, number> = {
  Ethereum: 6, Bitcoin: 4, Solana: 0.05, Base: 0.5, Arbitrum: 0.5, Optimism: 0.5, Polygon: 0.5,
  Unichain: 0.5, Blast: 0.5, Mode: 0.5, Scroll: 0.5, Binance: 0.3, Avalanche: 0.3, Tron: 0.3,
};
export const gasUsd = (chain: string): number => GAS_USD[chain] ?? 2;

export const capitalFor = (tvl: number): number => (tvl >= 1e9 ? 300 : tvl >= 1e8 ? 200 : tvl >= 5e7 ? 120 : 60);
export const holdFor = (age: number | null): number => (age === null ? 45 : age < 180 ? 60 : age < 365 ? 45 : 30);
/** Participant proxy: sqrt(TVL)/10 farmers, floored at 100, capped at 10000. */
export const participantsFor = (tvl: number): number => Math.round(clamp(Math.sqrt(tvl) / 10, 100, 10000));

export interface FarmMath {
  capital_usd: number;
  hold_days: number;
  gas_usd: number;
  opportunity_usd: number;
  total_cost_usd: number;
  effort_hours: number;
  participants: number;
  gross_ev_usd: number;
  net_ev_usd: number;
  net_per_hour_usd: number;
  verdict: 'FARM' | 'THIN' | 'SKIP';
}

export function farmMath(p: Proto, age: number | null, implied: number, pToken: number): FarmMath {
  const chain = p.chains[0] ?? 'Ethereum';
  const capital = capitalFor(p.tvl_usd);
  const hold = holdFor(age);
  const weeks = Math.ceil(hold / 7);
  const gas = round4(gasUsd(chain) * (3 + weeks + 1)); // setup 3 tx, weekly 1, claim 1
  const opportunity = round4(capital * FARM.tbill_rate * (hold / 365));
  const totalCost = round4(gas + opportunity);
  const effort = round4(0.4 + 0.15 * weeks + 0.2 + 0.1);
  const participants = participantsFor(p.tvl_usd);
  const gross = round4((pToken * implied * FARM.farmer_share) / participants);
  const net = round4(gross - totalCost);
  const perHour = round4(net / effort);
  const verdict: FarmMath['verdict'] = net > 0 && perHour >= FARM.farm_per_hour ? 'FARM' : net > 0 ? 'THIN' : 'SKIP';
  return {
    capital_usd: capital, hold_days: hold, gas_usd: gas, opportunity_usd: opportunity,
    total_cost_usd: totalCost, effort_hours: effort, participants,
    gross_ev_usd: gross, net_ev_usd: net, net_per_hour_usd: perHour, verdict,
  };
}

/* ---------------- farm steps (fresh wording) ---------------- */

function openingAction(p: Proto, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const n = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Put $${capital} of USDC to work as supply on ${n} (${chain}) and leave the position open rather than closing it after one visit.`;
  if (c.includes('dex')) return `Add $${capital} of liquidity to the busiest pool on ${n} (${chain}) and keep the LP position in place.`;
  if (c.includes('yield') || c.includes('curator') || c.includes('allocator') || c.includes('liquidity manager')) return `Deposit $${capital} into the largest vault ${n} runs on ${chain} and hold the vault shares.`;
  if (c.includes('derivative') || c.includes('perpetual') || c.includes('option')) return `Fund a $${capital} margin account on ${n} (${chain}) and keep one small hedged trade open.`;
  if (c.includes('rwa')) return `Buy $${capital} of the yield asset ${n} issues on ${chain} and hold it in the same wallet.`;
  if (c.includes('restak') || c.includes('staking')) return `Stake $${capital} of the native asset through ${n} on ${chain} and keep the receipt token.`;
  if (c.includes('basis')) return `Place $${capital} in the basis-trade vault on ${n} (${chain}) and leave it there.`;
  if (c.includes('leveraged')) return `Open a $${capital} farming position on ${n} (${chain}) at modest leverage, no more than 2x.`;
  if (c.includes('prediction')) return `Deposit $${capital} on ${n} (${chain}) and take one position in a live market.`;
  if (c.includes('insurance')) return `Purchase $${capital} of cover on ${n} (${chain}) and keep the policy active.`;
  if (c.includes('payment')) return `Route $${capital} through ${n} on ${chain} and keep the account balance in place.`;
  if (c.includes('privacy')) return `Move $${capital} into the shielded pool on ${n} (${chain}) and leave it shielded.`;
  if (c.includes('index')) return `Buy $${capital} of the index product on ${n} (${chain}) and hold it.`;
  if (c.includes('stable') || c.includes('dual-token')) return `Mint $${capital} of the stable asset on ${n} (${chain}) and hold the minted balance.`;
  if (c === 'chain') return `Bridge $${capital} of USDC onto ${n} and use its main application at least once a week.`;
  return `Deposit $${capital} of USDC into ${n} on ${chain} and keep the position open.`;
}

export function farmPlan(p: Proto, age: number | null, fm: FarmMath): string[] {
  const chain = p.chains[0] ?? 'its main chain';
  const gas = gasUsd(chain);
  const weeks = Math.ceil(fm.hold_days / 7);
  const steps = [
    `Start from a dedicated wallet funded only with the farming capital, and keep the recovery phrase written down offline. Cost: under $3 of gas. Time: 5 minutes.`,
    `${openingAction(p, fm.capital_usd, chain)} Cost: $${fm.capital_usd} of capital plus about $${gas} of gas. Time: 15 minutes to set up.`,
    `Return once a week for ${weeks} weeks and make one real transaction each time - a top-up, a swap, a borrow or a vote - so the history spans many days. Cost: about $${gas} of gas a week. Time: 10 minutes a week.`,
    `Leave the position untouched for at least ${fm.hold_days} days; a balance that survives several snapshots is what points systems usually reward. Cost: the $${fm.capital_usd} stays locked, about $${fm.opportunity_usd.toFixed(2)} of foregone interest at 4% a year. Time: ${fm.hold_days} days.`,
    `Watch ${p.name}'s own announcements for a points or claim page, and only ever claim from a link the protocol itself publishes. Cost: nothing to check; never pay a fee to claim. Time: 10 minutes.`,
    `Keep a simple log of the wallet address, dates and transaction hashes so the position can be repeated or unwound without guesswork. Cost: nothing. Time: 5 minutes.`,
  ];
  return steps.map((s) => (s.length > 600 ? `${s.slice(0, 596)}...` : s));
}
