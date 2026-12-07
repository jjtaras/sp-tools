#!/usr/bin/env node
// Lookback: actual hours on finished work orders against their price and the estimates made for them,
// and the fixed + per-dollar curve that predicts a work order's hours from its price alone.
//
//   npm run lookback                         live Innergy data, as of today
//   npm run lookback -- --snapshot <name>    a frozen fixture snapshot
//   npm run lookback -- --xlsx <file>        also write the shared sheet's tabs to a local .xlsx
//
// Settings: estimating.hours_lookback and job_fixes.hours_lookback_exclude in SP's assumptions.yaml.
// Writes $SP_CONFIG_DIR/estimating/lookback/<date>.md (one per run, the history). The sheet shared with
// estimating is a native Google Sheet the Margin Board rewrites daily from the same core functions
// (hoursLookback / hoursLookbackTables); this script never touches it. Like calibrate, it changes
// nothing: a new forecast curve goes through assumptions.yaml and its CHANGELOG, by the owner.
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import ExcelJS from 'exceljs';
import { configDir, loadEnv } from '../lib/env.mjs';
import { loadAssumptions } from '../lib/assumptions.mjs';
import { loadEstimatingData } from '../lib/estimating-data.mjs';
import { hoursLookback, hoursLookbackTables, bandLabel, scoreEstimates, quantile } from '../core/index.mjs';

const { values: o } = parseArgs({ options: { snapshot: { type: 'string' }, xlsx: { type: 'string' } } });
loadEnv();
const A = loadAssumptions();
const recDir = path.join(configDir(), 'estimating', 'records');
const records = existsSync(recDir) ? Object.fromEntries(readdirSync(recDir).filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(readFileSync(path.join(recDir, f), 'utf8'))).map((r) => [r.work_order, r])) : {};

const D = await loadEstimatingData(A, { snapshot: o.snapshot, poLines: true });
const R = hoursLookback(D, { ...A.values, job_fixes: A.jobFixes }, D.asOf);
const { settings: s, cost, rates, sample: S, fitSet: F, fit, fitAll, curve, allowPerK, crossover } = R;
if (S.length < 5) throw new Error(`Only ${S.length} finished work orders to learn from; nothing to report.`);
if (!fit) throw new Error(`Only ${F.length} work orders below fit_max_value; can't fit.`);

// ---- formatting
const money = (x) => '$' + Math.round(x).toLocaleString('en-US');
const f0 = (x) => (x == null || !Number.isFinite(x) ? '–' : Math.round(x).toLocaleString('en-US'));
const f1 = (x) => (x == null || !Number.isFinite(x) ? '–' : (Math.round(x * 10) / 10).toLocaleString('en-US'));
const f2 = (x) => (x == null || !Number.isFinite(x) ? '–' : x.toFixed(2));
const pc = (x) => (x == null || !Number.isFinite(x) ? '–' : Math.round(x * 100) + '%');

const L = [];
L.push(`# Lookback: hours vs price on finished work orders, ${R.asOf}`, '');
L.push(`Data: ${D.source}. Assumptions ${A.hash}. A work order counts once it's **Completed or Closed in Innergy with no hours for ${R.settledDays} days**, is priced at least ${money(s.minValue)}, and has shop hours. Hours are timesheet hours (approved and pending) by the shared labor rules: shop = CNC + fabrication + finishing; drafting separate; overhead left out. Labor dollars use $${rates.other}/h shop and $${rates.drafting}/h drafting. Prices are the WO price in Innergy. Settings: estimating.hours_lookback and job_fixes.hours_lookback_exclude in assumptions.yaml. Nothing here changes an assumption.`, '');
L.push(`**${S.length} work orders from ${R.projects} projects.**`, '');

L.push('## Hours from price', '');
L.push(`Fitted to the median of the ${F.length} work orders priced under ${money(s.fitMax)}: **labor hours ≈ ${f1(fit.fixed)} h per work order + ${f2(fit.perK)} h per $1,000 of price** (shop + drafting hours).`, '');
if (S.length > F.length && fitAll) L.push(`Fitted to all ${S.length}, including the ${S.length - F.length} priced at ${money(s.fitMax)} or more, the line is ${f1(fitAll.fixed)} h + ${f2(fitAll.perK)} h per $1,000: hours grow more slowly than price on the largest work orders, so use the curve below ${money(s.fitMax)} only.`, '');
L.push(`The cost model allows ${f2(allowPerK)} h per $1,000 (${pc(cost.cogs_share)} of price, less a ${pc(cost.reserve_share)} material reserve, at $${rates.other}/h) and nothing fixed. ${crossover ? `The two cross at about ${money(Math.round(crossover / 500) * 500)}: below that, work orders typically take more hours than their price allows; above it, fewer.` : 'The fitted hours per $1,000 are at or above the allowance, so the price never covers the hours.'}`, '');
L.push('| Price | Curve | Cost model allows |', '|---|---|---|');
for (const v of [2000, ...s.edges.filter((x) => x > 2000 && x < s.fitMax), s.fitMax].filter(Number.isFinite)) L.push(`| ${money(v)} | ${f0(fit.predict(v))} h | ${f0((v / 1000) * allowPerK)} h |`);
L.push('');

const bandTable = (title, bands, note) => {
  L.push(`## ${title}`, '');
  if (note) L.push(note, '');
  L.push('| Price | WOs | Projects | Labor ÷ price, typical WO | Labor ÷ price, all together | Over the allowance | Labor ÷ allowance, typical WO | Typical hours |', '|---|---|---|---|---|---|---|---|');
  for (const b of bands) L.push(`| ${bandLabel(b)} | ${b.n} | ${b.projects} | ${pc(b.medianLaborShare)} | ${pc(b.pooledLaborShare)} | ${pc(b.overAllowance)} | ${f2(b.medianVsAllowance)} | ${f0(b.medianHours)} h |`);
  L.push('');
};
bandTable('Labor against price, by price band', R.bands, `"Typical" is the median work order. The allowance is the labor dollars the cost model leaves: ${pc(cost.cogs_share)} of price less the greater of the material reserve or the WO's POs.`);
if (R.lastYear) bandTable(`The same, ${R.lastYear} only`, R.bandsLastYear, `Work orders shipped (or started) in ${R.lastYear}.`);

// ---- by job
L.push('## By job', '');
L.push(`Each job's finished work orders added up, all of them (including ones under ${money(s.minValue)} or with no shop hours), so WOs priced under their hours can be weighed against ones priced over them. Production WO prices only: install, delivery and contract money outside production WOs are not here; the Margin Board has whole-job margin.`, '');
const J = R.jobs, big = J.filter((j) => j.value >= 100000), pool = (xs, k) => xs.reduce((t, j) => t + j[k], 0);
if (big.length) {
  const bl = pool(big, 'labor'), ba = pool(big, 'allowance');
  let line = `Jobs with at least $100,000 of finished WOs: ${big.length}; ${big.filter((j) => j.labor > j.allowance).length} used more labor than the allowance; together labor ÷ allowance ${f2(bl / ba)}.`;
  if (s.smallUnder != null) {
    const sv = big.reduce((t, j) => t + j.smallShare * j.value, 0), rest = big.map((j) => j.vsAllowanceWithoutSmall).filter(Number.isFinite);
    line += ` WOs under ${money(s.smallUnder)} are ${pc(sv / pool(big, 'value'))} of their price; the typical job without them is at ${f2(quantile(rest, 0.5))}.`;
  }
  L.push(line, '');
}
L.push(`| Job | Finished | Open | Done | Price | Labor ÷ price | Labor ÷ allowance |${s.smallUnder != null ? ` Without WOs under ${money(s.smallUnder)} |` : ''}`, `|---|---|---|---|---|---|---|${s.smallUnder != null ? '---|' : ''}`);
for (const j of J) L.push(`| ${j.projectName.replace(/\|/g, '/')} | ${j.finished} | ${j.open} | ${pc(j.doneShare)} | ${money(j.value)} | ${pc(j.laborShare)} | ${f2(j.vsAllowance)} |${s.smallUnder != null ? ` ${f2(j.vsAllowanceWithoutSmall)} |` : ''}`);
L.push('');

// ---- estimates against actuals
L.push('## Estimates against actual hours', '');
L.push('Actual ÷ estimate, so above 1 means the work took longer than estimated. "All together" divides total actual by total estimated; "typical" is the median work order. Each estimate is compared only on the areas it covers.', '');
L.push('| Estimate | WOs | All together | Typical | Middle half | Within ±33% | Within 2× |', '|---|---|---|---|---|---|---|');
const row = (label, sc) => L.push(sc.n ? `| ${label} | ${sc.n} | ${f2(sc.pooled)} | ${f2(sc.median)} | ${f2(sc.q1)}–${f2(sc.q3)} | ${pc(sc.within33)} | ${pc(sc.within2x)} |` : `| ${label} | 0 | – | – | – | – | – |`);
row(`Curve from price, under ${money(s.fitMax)} (each project scored with a curve fitted without it)`, scoreEstimates(F.map((r) => ({ est: curve[r.wo], actual: r.hours }))));
row('Cost-model allowance (labor dollars)', scoreEstimates(S.map((r) => ({ est: r.allowance, actual: r.labor }))));
row('Innergy planned hours (for comparison; the boards never use them)', scoreEstimates(S.map((r) => ({ est: r.planned, actual: r.hours }))));
const areaPairs = (pick) => S.map((r) => {
  const rec = records[r.wo], h = rec && pick(rec);
  if (!h) return null;
  const ks = ['cnc', 'fab', 'fin'].filter((x) => h[x] != null && !(rec.exclude || {})[x]);
  return ks.length ? { est: ks.reduce((t, x) => t + Number(h[x]), 0), actual: ks.reduce((t, x) => t + r[x], 0), who: rec.estimated_by || 'unknown' } : null;
}).filter(Boolean);
const sheet = areaPairs((rec) => rec.issued_hours), take = areaPairs((rec) => rec.estimate && rec.estimate.hours);
row('Production checklist hours (PM)', scoreEstimates(sheet));
for (const who of [...new Set(sheet.map((p) => p.who))].sort()) row(`&nbsp;&nbsp;${who}`, scoreEstimates(sheet.filter((p) => p.who === who)));
row('Take-off at today\'s rates', scoreEstimates(take));
L.push('', 'The curve is fitted to the typical work order, so it is about right on a typical one but reads low on totals: a minority of work orders run far over. Checklist and take-off rows cover only priced work orders with an estimate record; `npm run calibrate` has the full set. Take-off rates were set from some of these same work orders, so their agreement here is not an independent test.', '');

// ---- what was left out
L.push('## Left out', '');
L.push(`${R.rows.length} production work orders in Innergy; ${R.finished.length} finished and settled; ${R.rows.length - R.finished.length} still running or recently booked.`, '');
const whyCounts = {};
for (const r of R.leftOut) { const k = r.excluded ? 'excluded project' : r.why; whyCounts[k] = (whyCounts[k] || 0) + 1; }
for (const [why, n] of Object.entries(whyCounts)) L.push(`- ${why}: ${n}`);
const ex = Object.entries(s.exclude).map(([p, why]) => `${p} (${why}; ${R.finished.filter((r) => r.project === p).length} WOs)`);
if (ex.length) L.push('', `Excluded projects: ${ex.join('; ')}.`);
L.push('');

// ---- every work order
L.push('## Work orders', '', '| WO | Project | Name | Price | Shop h | Drafting h | Labor ÷ price | Curve h | Actual ÷ curve |', '|---|---|---|---|---|---|---|---|---|');
for (const r of [...S].sort((a, b) => a.wo.localeCompare(b.wo))) {
  L.push(`| ${r.wo} | ${r.projectName.replace(/\|/g, '/')} | ${r.name.replace(/\|/g, '/')} | ${money(r.value)} | ${f1(r.shop)} | ${f1(r.draft)} | ${pc(r.labor / r.value)} | ${f0(curve[r.wo])} | ${f2(curve[r.wo] ? r.hours / curve[r.wo] : null)} |`);
}
L.push('', '"Curve h" is the curve fitted without this work order\'s project.', '');

const outDir = path.join(configDir(), 'estimating', 'lookback');
mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, `${R.asOf}${o.snapshot ? '-snapshot-' + o.snapshot : ''}.md`);
writeFileSync(out, L.join('\n') + '\n');
console.log(`${S.length} finished work orders from ${R.projects} projects. Report: ${out}`);
console.log(`  curve (under ${money(s.fitMax)}, ${F.length} WOs): ${f1(fit.fixed)} h per WO + ${f2(fit.perK)} h per $1,000; cost model allows ${f2(allowPerK)} h per $1,000${crossover ? `; crossover ${money(crossover)}` : ''}`);

// ---- optional local copy of the shared sheet's tabs
if (o.xlsx) {
  const wb = new ExcelJS.Workbook();
  for (const t of hoursLookbackTables(R)) {
    if (t.text) {
      const ws = wb.addWorksheet(t.name);
      ws.getColumn(1).width = 110;
      for (const [line, bold] of t.text) { const r = ws.addRow([line]); r.alignment = { wrapText: true, vertical: 'top' }; if (bold) r.font = { bold: true, size: 14 }; }
      continue;
    }
    const ws = wb.addWorksheet(t.name, { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = t.columns.map((c) => ({ header: c.header, width: c.width, style: c.format ? { numFmt: c.format } : {} }));
    ws.getRow(1).font = { bold: true };
    ws.getRow(1).alignment = { wrapText: true, vertical: 'top' };
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: t.columns.length } };
    for (const r of t.rows) ws.addRow(r);
  }
  await wb.xlsx.writeFile(o.xlsx);
  console.log(`  sheet tabs written to ${o.xlsx}`);
}
