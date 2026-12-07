#!/usr/bin/env node
// Lookback: actual hours on finished work orders against their price and the estimates made for them,
// and the fixed + per-dollar curve that predicts a work order's hours from its price alone.
//
//   npm run lookback                       live Innergy data, as of today
//   npm run lookback -- --snapshot <name>  a frozen fixture snapshot
//
// Settings: $SP_CONFIG_DIR/estimating/lookback.yaml (price bands, minimum price, projects left out).
// Writes $SP_CONFIG_DIR/estimating/lookback/<date>.md, and <date>.xlsx: the work-order list to share
// with estimating. Like calibrate, it changes nothing: a new forecast curve goes through
// assumptions.yaml and its CHANGELOG, by the owner.
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import YAML from 'yaml';
import ExcelJS from 'exceljs';
import { configDir, loadEnv } from '../lib/env.mjs';
import { loadAssumptions } from '../lib/assumptions.mjs';
import { loadEstimatingData } from '../lib/estimating-data.mjs';
import { laborRules, woActuals, poTotals, lookbackRows, lookbackSample, fitFixedPlusRate, leaveOneProjectOut,
  bandSummary, scoreEstimates } from '../core/index.mjs';

const { values: o } = parseArgs({ options: { snapshot: { type: 'string' } } });
loadEnv();
const A = loadAssumptions(), V = A.values;
const settingsFile = path.join(configDir(), 'estimating', 'lookback.yaml');
if (!existsSync(settingsFile)) throw new Error(`Lookback settings not found: ${settingsFile}`);
const L0 = YAML.parse(readFileSync(settingsFile, 'utf8')) || {};
const minValue = Number(L0.min_value ?? 0), fitMax = Number(L0.fit_max_value ?? Infinity), edges = (L0.bands || []).map(Number), exclude = L0.exclude_projects || {};
if (!edges.length || edges.some((x, i) => !(x > 0) || (i && x <= edges[i - 1]))) throw new Error(`${settingsFile}: bands must be ascending positive numbers`);

const recDir = path.join(configDir(), 'estimating', 'records');
const records = existsSync(recDir) ? Object.fromEntries(readdirSync(recDir).filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(readFileSync(path.join(recDir, f), 'utf8'))).map((r) => [r.work_order, r])) : {};

const D = await loadEstimatingData(A, { snapshot: o.snapshot, poLines: true });
const cost = { cogs_share: V.cost.cogs_share, reserve_share: V.shop.material_reserve_share };
const rates = { drafting: V.labor.rate_drafting, other: V.labor.rate_other };
const rows = lookbackRows(D.workOrders, woActuals(D.timesheets, laborRules(D.labors, V.labor)), poTotals(D.poLines), {
  asOf: D.asOf, settledDays: V.estimating.settled_after_days, cost, rates, nonshop: new RegExp(V.shop.nonshop_pattern), exclude });
const S = lookbackSample(rows, minValue);
if (S.length < 5) throw new Error(`Only ${S.length} finished work orders to learn from; nothing to report.`);
const F = S.filter((r) => r.value < fitMax);
const fit = fitFixedPlusRate(F), fitAll = fitFixedPlusRate(S);
if (!fit) throw new Error(`Only ${F.length} work orders below fit_max_value; can't fit.`);
const lopo = leaveOneProjectOut(F);
// The cost model's allowance in hours per $1,000, when POs stay within the material reserve.
const allowPerK = ((cost.cogs_share - cost.reserve_share) * 1000) / rates.other;
const crossover = allowPerK > fit.perK ? (fit.fixed / (allowPerK - fit.perK)) * 1000 : null;

// ---- formatting
const money = (x) => '$' + Math.round(x).toLocaleString('en-US');
const k = (x) => (x >= 1000 ? '$' + (Math.round(x / 100) / 10).toLocaleString('en-US') + 'k' : money(x));
const f0 = (x) => (x == null || !Number.isFinite(x) ? '–' : Math.round(x).toLocaleString('en-US'));
const f1 = (x) => (x == null || !Number.isFinite(x) ? '–' : (Math.round(x * 10) / 10).toLocaleString('en-US'));
const f2 = (x) => (x == null || !Number.isFinite(x) ? '–' : x.toFixed(2));
const pc = (x) => (x == null || !Number.isFinite(x) ? '–' : Math.round(x * 100) + '%');
const band = (b) => (b.lo === -Infinity ? `under ${k(b.hi)}` : b.hi === Infinity ? `${k(b.lo)} and up` : `${k(b.lo)}–${k(b.hi)}`);
const projects = (rs) => new Set(rs.map((r) => r.project)).size;

const L = [];
L.push(`# Lookback: hours vs price on finished work orders, ${D.asOf}`, '');
L.push(`Data: ${D.source}. Assumptions ${A.hash}. A work order counts once it's **Completed or Closed in Innergy with no hours for ${V.estimating.settled_after_days} days**, is priced at least ${money(minValue)}, and has shop hours. Hours are timesheet hours (approved and pending) by the shared labor rules: shop = CNC + fabrication + finishing; drafting separate; overhead left out. Labor dollars use $${rates.other}/h shop and $${rates.drafting}/h drafting. Prices are the WO price in Innergy. Settings: estimating/lookback.yaml. Nothing here changes an assumption.`, '');
L.push(`**${S.length} work orders from ${projects(S)} projects.**`, '');

L.push('## Hours from price', '');
L.push(`Fitted to the median of the ${F.length} work orders priced under ${money(fitMax)}: **labor hours ≈ ${f1(fit.fixed)} h per work order + ${f2(fit.perK)} h per $1,000 of price** (shop + drafting hours).`, '');
if (S.length > F.length) L.push(`Fitted to all ${S.length}, including the ${S.length - F.length} priced at ${money(fitMax)} or more, the line is ${f1(fitAll.fixed)} h + ${f2(fitAll.perK)} h per $1,000: hours grow more slowly than price on the largest work orders, so use the curve below ${money(fitMax)} only.`, '');
L.push(`The cost model allows ${f2(allowPerK)} h per $1,000 (${pc(cost.cogs_share)} of price, less a ${pc(cost.reserve_share)} material reserve, at $${rates.other}/h) and nothing fixed. ${crossover ? `The two cross at about ${money(Math.round(crossover / 500) * 500)}: below that, work orders typically take more hours than their price allows; above it, fewer.` : 'The fitted hours per $1,000 are at or above the allowance, so the price never covers the hours.'}`, '');
L.push('| Price | Curve | Cost model allows |', '|---|---|---|');
for (const v of [2000, ...edges.filter((x) => x > 2000 && x < fitMax), fitMax].filter(Number.isFinite)) L.push(`| ${money(v)} | ${f0(fit.predict(v))} h | ${f0((v / 1000) * allowPerK)} h |`);
L.push('');

const bandTable = (title, rs, note) => {
  L.push(`## ${title}`, '');
  if (note) L.push(note, '');
  L.push('| Price | WOs | Projects | Labor ÷ price, typical WO | Labor ÷ price, all together | Over the allowance | Labor ÷ allowance, typical WO | Typical hours |', '|---|---|---|---|---|---|---|---|');
  for (const b of bandSummary(rs, edges)) L.push(`| ${band(b)} | ${b.n} | ${b.projects} | ${pc(b.medianLaborShare)} | ${pc(b.pooledLaborShare)} | ${pc(b.overAllowance)} | ${f2(b.medianVsAllowance)} | ${f0(b.medianHours)} h |`);
  L.push('');
};
bandTable('Labor against price, by price band', S, `"Typical" is the median work order. The allowance is the labor dollars the cost model leaves: ${pc(cost.cogs_share)} of price less the greater of the material reserve or the WO's POs.`);
const years = [...new Set(S.map((r) => r.year).filter(Boolean))].sort();
const last = years[years.length - 1];
if (last) bandTable(`The same, ${last} only`, S.filter((r) => r.year === last), `Work orders shipped (or started) in ${last}.`);

// ---- estimates against actuals
L.push('## Estimates against actual hours', '');
L.push('Actual ÷ estimate, so above 1 means the work took longer than estimated. "All together" divides total actual by total estimated; "typical" is the median work order. Each estimate is compared only on the areas it covers.', '');
L.push('| Estimate | WOs | All together | Typical | Middle half | Within ±33% | Within 2× |', '|---|---|---|---|---|---|---|');
const row = (label, s) => L.push(s.n ? `| ${label} | ${s.n} | ${f2(s.pooled)} | ${f2(s.median)} | ${f2(s.q1)}–${f2(s.q3)} | ${pc(s.within33)} | ${pc(s.within2x)} |` : `| ${label} | 0 | – | – | – | – | – |`);
row(`Curve from price, under ${money(fitMax)} (each project scored with a curve fitted without it)`, scoreEstimates(F.map((r) => ({ est: lopo[r.wo], actual: r.hours }))));
row('Cost-model allowance (labor dollars)', scoreEstimates(S.map((r) => ({ est: r.allowance, actual: r.labor }))));
row('Innergy planned hours (for comparison; the boards never use them)', scoreEstimates(S.map((r) => ({ est: r.planned, actual: r.hours }))));
const areaPairs = (pick) => S.map((r) => {
  const rec = records[r.wo], h = rec && pick(rec);
  if (!h) return null;
  const ks = ['cnc', 'fab', 'fin'].filter((x) => h[x] != null && !(rec.exclude || {})[x]);
  return ks.length ? { est: ks.reduce((s, x) => s + Number(h[x]), 0), actual: ks.reduce((s, x) => s + r[x], 0), who: rec.estimated_by || 'unknown' } : null;
}).filter(Boolean);
const sheet = areaPairs((rec) => rec.issued_hours), take = areaPairs((rec) => rec.estimate && rec.estimate.hours);
row('Production checklist hours (PM)', scoreEstimates(sheet));
for (const who of [...new Set(sheet.map((p) => p.who))].sort()) row(`&nbsp;&nbsp;${who}`, scoreEstimates(sheet.filter((p) => p.who === who)));
row('Take-off at today\'s rates', scoreEstimates(take));
L.push('', 'The curve is fitted to the typical work order, so it is about right on a typical one but reads low on totals: a minority of work orders run far over. Checklist and take-off rows cover only priced work orders with an estimate record; `npm run calibrate` has the full set. Take-off rates were set from some of these same work orders, so their agreement here is not an independent test.', '');

// ---- what was left out
const finished = rows.filter((r) => r.settled);
const leftOut = { 'excluded project': finished.filter((r) => r.excluded), [`priced under ${money(minValue)}`]: finished.filter((r) => !r.excluded && r.value < minValue),
  'no shop hours (outsourced or bought in, usually)': finished.filter((r) => !r.excluded && r.value >= minValue && !(r.shop > 0)) };
L.push('## Left out', '');
L.push(`${rows.length} production work orders in Innergy; ${finished.length} finished and settled; ${rows.length - finished.length} still running or recently booked.`, '');
for (const [why, rs] of Object.entries(leftOut)) L.push(`- ${why}: ${rs.length}`);
const ex = Object.entries(exclude).map(([p, why]) => `${p} (${why}; ${finished.filter((r) => r.project === p).length} WOs)`);
if (ex.length) L.push('', `Excluded projects: ${ex.join('; ')}.`);
L.push('');

// ---- every work order
L.push('## Work orders', '', '| WO | Project | Name | Price | Shop h | Drafting h | Labor ÷ price | Curve h | Actual ÷ curve |', '|---|---|---|---|---|---|---|---|---|');
for (const r of [...S].sort((a, b) => a.wo.localeCompare(b.wo))) {
  L.push(`| ${r.wo} | ${r.projectName.replace(/\|/g, '/')} | ${r.name.replace(/\|/g, '/')} | ${money(r.value)} | ${f1(r.shop)} | ${f1(r.draft)} | ${pc(r.labor / r.value)} | ${f0(lopo[r.wo])} | ${f2(lopo[r.wo] ? r.hours / lopo[r.wo] : null)} |`);
}
L.push('', '"Curve h" is the curve fitted without this work order\'s project.', '');

// ---- spreadsheet: the work-order list, to share with estimating
const wb = new ExcelJS.Workbook();
wb.creator = 'sp-tools lookback';
const bandOf = (v) => {
  const i = edges.findIndex((e) => v < e);
  return band({ lo: i === -1 ? edges[edges.length - 1] : i === 0 ? -Infinity : edges[i - 1], hi: i === -1 ? Infinity : edges[i] });
};
const addSheet = (name, cols) => {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = cols.map(([header, key, width, numFmt]) => ({ header, key, width, style: numFmt ? { numFmt } : {} }));
  ws.getRow(1).font = { bold: true };
  ws.getRow(1).alignment = { wrapText: true, vertical: 'top' };
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
  return ws;
};
const USD = '"$"#,##0', H = '#,##0.0', PCT = '0%', X = '0.00';

const read = wb.addWorksheet('Read me');
read.getColumn(1).width = 110;
[
  [`Finished work orders: hours vs price (${D.asOf})`, { bold: true, size: 14 }],
  [`${S.length} finished residential work orders from ${projects(S)} jobs, from Innergy timesheets and WO prices as of ${D.asOf}.`],
  [''],
  [`What counts: production work orders that are Completed or Closed in Innergy, with no hours booked for ${V.estimating.settled_after_days} days, priced at least ${money(minValue)}, with shop hours. Commercial and retail jobs are left out (see the "Left out" tab).`],
  ['Hours: timesheet hours by labor item. Shop hours = CNC + fabrication + finishing. Drafting hours are separate. Overhead (PM, admin, foreman) is not counted.'],
  [`Labor $: shop hours at $${rates.other}/h plus drafting hours at $${rates.drafting}/h.`],
  [`Cost-model labor allowance: the labor dollars the cost model leaves for a WO, ${pc(cost.cogs_share)} of the price less the greater of a ${pc(cost.reserve_share)} material reserve or the POs on the WO.`],
  [''],
  [`Hours from price: labor hours ≈ ${f1(fit.fixed)} h per work order + ${f2(fit.perK)} h per $1,000 of price, fitted to the typical (median) work order priced under ${money(fitMax)}. The cost model allows ${f2(allowPerK)} h per $1,000 and nothing fixed${crossover ? `, so the two cross at about ${money(Math.round(crossover / 500) * 500)}` : ''}.`],
  [`"Curve hours" on each work order comes from a curve fitted without that WO's job, so no job is used to predict itself. It is blank for work orders priced at ${money(fitMax)} or more.`],
  ['The curve gives a typical value, not a promise: actual hours fall within ±33% of it on about a third of work orders.'],
].forEach(([t, font]) => {
  const r = read.addRow([t]);
  r.alignment = { wrapText: true, vertical: 'top' };
  if (font) r.font = font;
});

const ws = addSheet('Work orders', [['Job', 'job', 34], ['WO', 'wo', 16], ['Name', 'name', 40], ['PM', 'pm', 16], ['Year', 'year', 7],
  ['Price', 'value', 11, USD], ['Price band', 'band', 13], ['POs on the WO', 'po', 11, USD], ['Shop hours', 'shop', 9, H], ['Drafting hours', 'draft', 9, H],
  ['Labor $', 'labor', 11, USD], ['Labor ÷ price', 'share', 9, PCT], ['Cost-model labor allowance', 'allowance', 12, USD], ['Labor ÷ allowance', 'vsAllow', 10, X],
  ['Curve hours', 'curve', 9, '#,##0'], ['Actual hours ÷ curve', 'vsCurve', 10, X]]);
for (const r of [...S].sort((a, b) => a.value - b.value || a.wo.localeCompare(b.wo))) {
  ws.addRow({ job: r.projectName, wo: r.wo, name: r.name, pm: r.pm, year: r.year ? Number(r.year) : null, value: r.value, band: bandOf(r.value), po: r.po,
    shop: r.shop, draft: r.draft, labor: r.labor, share: r.labor / r.value, allowance: r.allowance, vsAllow: r.allowance > 0 ? r.labor / r.allowance : null,
    curve: lopo[r.wo] ?? null, vsCurve: lopo[r.wo] ? r.hours / lopo[r.wo] : null });
}

const bs = addSheet('By price band', [['Years', 'yrs', 10], ['Price band', 'band', 14], ['WOs', 'n', 7], ['Jobs', 'projects', 7], ['Labor ÷ price, typical WO', 'med', 12, PCT],
  ['Labor ÷ price, all together', 'pooled', 12, PCT], ['Share of WOs over the allowance', 'over', 12, PCT], ['Labor ÷ allowance, typical WO', 'vs', 12, X],
  ['Typical hours', 'hrs', 10, '#,##0']]);
for (const [yrs, rs] of [['All', S], ...(last ? [[last, S.filter((r) => r.year === last)]] : [])]) {
  for (const b of bandSummary(rs, edges)) {
    bs.addRow({ yrs, band: band(b), n: b.n, projects: b.projects, med: b.medianLaborShare, pooled: b.pooledLaborShare, over: b.overAllowance, vs: b.medianVsAllowance, hrs: b.medianHours });
  }
}

const lo = addSheet('Left out', [['Job', 'job', 34], ['WO', 'wo', 16], ['Name', 'name', 40], ['Price', 'value', 11, USD], ['Shop hours', 'shop', 9, H], ['Why', 'why', 50]]);
for (const r of finished.filter((x) => !S.includes(x)).sort((a, b) => a.wo.localeCompare(b.wo))) {
  lo.addRow({ job: r.projectName, wo: r.wo, name: r.name, value: r.value, shop: r.shop,
    why: r.excluded ? `job left out: ${r.excluded}` : r.value < minValue ? `priced under ${money(minValue)}` : 'no shop hours (outsourced or bought in, usually)' });
}

const outDir = path.join(configDir(), 'estimating', 'lookback');
mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, `${D.asOf}${o.snapshot ? '-snapshot-' + o.snapshot : ''}.md`);
writeFileSync(out, L.join('\n') + '\n');
const xlsx = out.replace(/\.md$/, '.xlsx');
await wb.xlsx.writeFile(xlsx);
console.log(`${S.length} finished work orders from ${projects(S)} projects. Report: ${out}`);
console.log(`  work-order list: ${xlsx}`);
console.log(`  curve (under ${money(fitMax)}, ${F.length} WOs): ${f1(fit.fixed)} h per WO + ${f2(fit.perK)} h per $1,000; cost model allows ${f2(allowPerK)} h per $1,000${crossover ? `; crossover ${money(crossover)}` : ''}`);
