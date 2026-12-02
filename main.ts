// Token Radar v2: fitted pricing, held-out tests, launch odds, costed verdicts.
//
// Reads the sealed snapshot, prices every rankable pre-token protocol with the
// log-log fit in lib/pricing.ts, accounts for all protocols in three lanes
// (ranked / already trading / set aside with a reason), writes board.json and the
// dashboard's data.js, copies dashboard/ and screenshots/, and writes the dossier
// with the vendored make.fun library. Node 22, standard library only.
//
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ENGINE, FARM, ageBucket, ageInDays, alreadyTrades, farmMath, farmPlan, fitAndValidate,
  groupOf, launchOdds, loadSnapshot, oddsTable, rankable, round4, setAsideReason,
  type Proto, type Snap,
} from './lib/pricing.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const TEXT_MAX = 65_536;

function flag(name: string, fallback: string): string {
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 && at + 1 < process.argv.length ? process.argv[at + 1]! : fallback;
}

const inputArg = flag('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`radar v2: snapshot not found at ${inputFile}\n`);
  process.exit(2);
}
const outDir = flag('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');
const snap: Snap = loadSnapshot(readFileSync(inputFile, 'utf8'));

/* ---------- fit, validate, price ---------- */

const { fit, validation } = fitAndValidate(snap);
const odds = oddsTable(snap);
const medAgeDays = (() => {
  const xs = snap.protocols.map((p) => ageInDays(snap.as_of, p.listed_at)).filter((a): a is number => a !== null).sort((a, b) => a - b);
  return xs[Math.floor(xs.length / 2)] ?? 365;
})();

function priceOf(p: Proto): { implied: number; logPred: number; age: number | null; growth: number; logAge: number } {
  const age = ageInDays(snap.as_of, p.listed_at);
  const growth = Math.min(120, Math.max(-60, p.change_7d ?? 0)) / 100;
  const logAge = Math.log1p(age ?? medAgeDays);
  const logPred = fit.intercept + fit.slope * Math.log(Math.max(1, p.tvl_usd)) + (fit.offsets[groupOf(p.category)] ?? 0)
    + fit.terms.growth * growth + fit.terms.logAge * logAge + fit.terms.chains * p.chains.length;
  return { implied: Math.max(1, Math.round(Math.exp(logPred))), logPred, age, growth, logAge };
}

/* ---------- lanes ---------- */

const rankedProtos = snap.protocols.filter(rankable);
const tradingProtos = snap.protocols.filter(alreadyTrades);
const asideProtos = snap.protocols.filter((p) => !alreadyTrades(p) && !rankable(p));

const priced = rankedProtos.map((p) => ({ p, ...priceOf(p) }));
priced.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : 1));

const watch = new Set(snap.watchlist);
let ceiling = Number.POSITIVE_INFINITY;
const rows = priced.map((s, i) => {
  const implied = Math.min(s.implied, ceiling - 1);
  ceiling = implied;
  const pToken = launchOdds(s.p, snap.as_of, odds);
  const fm = farmMath(s.p, s.age, implied, pToken);
  return {
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token' as const,
    watchlist: watch.has(s.p.slug),
    age_days: s.age,
    implied_value_usd: implied,
    p10_usd: Math.max(1, Math.round(implied * validation.band.p10_factor)),
    p90_usd: Math.round(implied * validation.band.p90_factor),
    p_token: pToken,
    verdict: fm.verdict,
    net_ev_usd: fm.net_ev_usd,
    net_per_hour_usd: fm.net_per_hour_usd,
    farm: fm,
    model: {
      engine: ENGINE,
      group: groupOf(s.p.category),
      intercept: round4(fit.intercept),
      slope_log_tvl: round4(fit.slope),
      group_offset: round4(fit.offsets[groupOf(s.p.category)] ?? 0),
      growth_term: round4(fit.terms.growth * s.growth),
      age_term: round4(fit.terms.logAge * s.logAge),
      chains_term: round4(fit.terms.chains * s.p.chains.length),
      log_prediction: round4(s.logPred),
      age_days: s.age,
      age_bucket: ageBucket(s.age),
    },
    farm_steps: farmPlan(s.p, s.age, fm),
  };
});

/* ---------- gate self-check ---------- */

function gateIssue(): string | null {
  const have = new Set(rows.map((r) => r.slug));
  const missing = snap.watchlist.filter((s) => !have.has(s));
  if (missing.length) return `watchlist missing: ${missing.slice(0, 5).join(', ')}`;
  if (rows.length < 100 || rows.length > 4000) return `row count ${rows.length}`;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    if (r.rank !== i + 1) return `rank break at ${i}`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `bad implied ${r.slug}`;
    if (i > 0 && r.implied_value_usd >= rows[i - 1]!.implied_value_usd) return `not decreasing at ${r.slug}`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `steps ${r.slug}`;
    for (const s of r.farm_steps) if (s.trim().length < 20 || s.trim().length > 600) return `step length ${r.slug}`;
  }
  if (rows.length + tradingProtos.length + asideProtos.length !== snap.protocols.length) return 'lanes do not sum to snapshot';
  return null;
}
const issue = gateIssue();
if (issue) {
  process.stderr.write(`radar v2: gate self-check failed: ${issue}\n`);
  process.exit(1);
}

/* ---------- dashboard data ---------- */

const reasonCounts: Record<string, number> = {};
for (const p of asideProtos) {
  const r = setAsideReason(p) ?? 'other';
  const key = r.split(':')[0]!;
  reasonCounts[key] = (reasonCounts[key] ?? 0) + 1;
}
const verdictCounts = { FARM: 0, THIN: 0, SKIP: 0 };
for (const r of rows) verdictCounts[r.verdict]++;

const data = {
  engine: ENGINE,
  as_of: snap.as_of,
  source: snap.source,
  floor_usd: snap.floor_usd,
  totals: {
    protocols: snap.protocols.length,
    watchlist: snap.watchlist.length,
    ranked: rows.length,
    trading: tradingProtos.length,
    set_aside: asideProtos.length,
  },
  fit: {
    intercept: round4(fit.intercept),
    slope: round4(fit.slope),
    offsets: Object.fromEntries(Object.entries(fit.offsets).map(([k, v]) => [k, round4(v)])),
    terms: { growth: round4(fit.terms.growth), logAge: round4(fit.terms.logAge), chains: round4(fit.terms.chains) },
    kept_terms: fit.kept,
    training_n: validation.training_n,
  },
  validation,
  odds,
  farm_assumptions: FARM,
  verdict_counts: verdictCounts,
  set_aside_reasons: reasonCounts,
  rows,
  trading: [...tradingProtos]
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0))
    .slice(0, 40)
    .map((p) => ({ slug: p.slug, name: p.name, category: p.category, chains: p.chains, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, change_7d: p.change_7d })),
  set_aside: asideProtos.slice(0, 60).map((p) => ({ slug: p.slug, name: p.name, category: p.category, tvl_usd: p.tvl_usd, reason: setAsideReason(p) })),
};

/* ---------- write out ---------- */

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'board.json'), `${JSON.stringify({ rows })}\n`);
writeFileSync(join(outDir, 'data.js'), `window.RADAR=${JSON.stringify(data)};\n`);

function copyDir(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const names: string[] = [];
  for (const name of readdirSync(from).sort()) {
    if (name.startsWith('.')) continue;
    const src = join(from, name);
    if (!statSync(src).isFile()) continue;
    copyFileSync(src, join(to, name));
    names.push(name);
  }
  return names;
}
const dashFiles = copyDir(join(here, 'dashboard'), join(outDir, 'dashboard'));
const shotFiles = copyDir(join(here, 'screenshots'), join(outDir, 'screenshots'));
if (!dashFiles.includes('index.html') || !dashFiles.some((f) => f.endsWith('.css')) || !dashFiles.some((f) => f.endsWith('.js'))) {
  process.stderr.write('radar v2: dashboard needs index.html, a .css and a .js\n');
  process.exit(1);
}
if (shotFiles.length !== 3) {
  process.stderr.write(`radar v2: screenshots holds ${shotFiles.length} files, needs exactly 3\n`);
  process.exit(1);
}

const dossierPath = join(outDir, 'dossier.json');
writeFileSync(dossierPath, buildDossier(outDir, {
  text_max_bytes: TEXT_MAX,
  screenshots: { max: 4, max_bytes: 524_288 },
  dashboard: { max_files: 400, max_bytes: 4_194_304 },
}));
const dossierBytes = statSync(dossierPath).size;
if (dossierBytes > 1_572_864) {
  process.stderr.write(`radar v2: dossier ${dossierBytes} bytes over the 1.5 MiB cap\n`);
  process.exit(1);
}

process.stdout.write(
  `radar v2: ${snap.protocols.length} protocols = ${rows.length} ranked + ${tradingProtos.length} trading + ${asideProtos.length} set aside\n`
  + `radar v2: fit on ${validation.training_n} traded tokens, kept terms [${fit.kept.join(', ') || 'none'}], CV median factor ${validation.cv5.medianFactor}, walk-forward ${validation.walk_forward.medianFactor}, LOO ${validation.loo.medianFactor}\n`
  + `radar v2: verdicts FARM ${verdictCounts.FARM} THIN ${verdictCounts.THIN} SKIP ${verdictCounts.SKIP}; dossier ${dossierBytes} bytes\n`,
);
