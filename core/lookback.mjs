// Lookback: actual hours on finished work orders against their price and the estimates made for them.
// Pure functions: Innergy work orders + timesheet actuals in, comparison rows and summaries out.
import { amount } from './innergy.mjs';
import { laborCost, laborRules } from './labor.mjs';
import { settledStatus, woActuals } from './estimating.mjs';

const sum = (xs) => xs.reduce((s, x) => s + x, 0);
const d10 = (x) => (x && (x.date || x.dateTime) ? String(x.date || x.dateTime).slice(0, 10) : null);
const disp = (x) => (x && typeof x === 'object' ? x.DisplayName : x) || '';

/** p-th quantile (0..1) of a list of numbers, linear between points. NaN for an empty list. */
export function quantile(xs, p) {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b), i = (s.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i);
  return s[lo] + (s[hi] - s[lo]) * (i - lo);
}

/** PO line totals per work order (grid line items, PreferredWorkOrderNumber). Canceled lines left out. */
export function poTotals(poLines) {
  const out = {};
  for (const p of poLines || []) {
    if (/cancel/i.test(p.Status || '')) continue;
    const wo = disp(p.PreferredWorkOrderNumber);
    if (wo) out[wo] = (out[wo] || 0) + amount(p.ExpectedTotal);
  }
  return out;
}

/**
 * Labor dollars the cost model leaves for a work order: the cost share of its price, less the greater of the
 * material reserve or its POs (the Production Tracker's budget rule). Never below zero.
 */
export function laborAllowance(value, po, cost) {
  return Math.max(value * cost.cogs_share - Math.max(value * cost.reserve_share, po || 0), 0);
}

/**
 * One row per production work order (install / delivery / shipping by name left out).
 * @param workOrders  Innergy grid work orders (/api/v2-unstable/project-management/work-orders)
 * @param actuals     woActuals() output ({ cnc, fab, fin, draft, last, ... } per WO)
 * @param po          poTotals() output
 * @param opts        { asOf, settledDays, cost: { cogs_share, reserve_share }, rates: { drafting, other },
 *                      nonshop: RegExp, exclude: { [projectNumber]: reason } }
 */
export function lookbackRows(workOrders, actuals, po, opts) {
  const rows = [];
  for (const w of workOrders) {
    if (w.Type !== 'Production') continue;
    const name = disp(w.Name);
    if (opts.nonshop && opts.nonshop.test(name.toUpperCase())) continue;
    const wo = disp(w.SequenceIdentifier), project = w.ProjectSequenceIdentifier || '', a = actuals[wo];
    const st = settledStatus(a, w.WorkflowStatus, opts.asOf, opts.settledDays);
    const value = amount(w.GrandTotalPrice), p = po[wo] || 0;
    const cnc = a ? a.cnc : 0, fab = a ? a.fab : 0, fin = a ? a.fin : 0, draft = a ? a.draft || 0 : 0, shop = cnc + fab + fin;
    const labor = laborCost(draft, shop, opts.rates);
    const allowance = laborAllowance(value, p, opts.cost);
    const date = d10(w.ActualShipmentDate) || d10(w.ActualStartDate) || d10(w.CreatedDate);
    rows.push({ wo, project, projectName: disp(w.Project), pm: w.ProjectManager || '', name, status: w.WorkflowStatus, settled: st.settled, why: st.why,
      excluded: (opts.exclude || {})[project] || null, value, po: p, cnc, fab, fin, shop, draft, hours: shop + draft, labor, allowance,
      planned: w.PlannedLaborDuration && w.PlannedLaborDuration.ticks ? w.PlannedLaborDuration.ticks / 36e9 : null,
      year: date ? date.slice(0, 4) : null });
  }
  return rows;
}

/** Rows the lookback learns from: settled, not excluded, priced at least minValue, with shop hours. */
export function lookbackSample(rows, minValue) {
  return rows.filter((r) => r.settled && !r.excluded && r.value >= minValue && r.shop > 0);
}

/**
 * hours = fixed + perK × (value ÷ 1000), fitted to the median (least absolute deviation, by iteratively
 * reweighted least squares) so a few odd work orders don't drag it. Null with fewer than 5 points.
 * @param points [{ value, hours }]
 */
export function fitFixedPlusRate(points) {
  if (points.length < 5) return null;
  let a = quantile(points.map((p) => p.hours), 0.5), b = 0;
  for (let it = 0; it < 200; it++) {
    let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (const p of points) {
      const x = p.value / 1000, y = p.hours, w = 1 / Math.max(Math.abs(y - a - b * x), 1);
      sw += w; sx += w * x; sy += w * y; sxx += w * x * x; sxy += w * x * y;
    }
    const den = sw * sxx - sx * sx;
    if (!den) return null;
    const nb = (sw * sxy - sx * sy) / den, na = (sy - nb * sx) / sw;
    const done = Math.abs(na - a) < 1e-6 && Math.abs(nb - b) < 1e-9;
    a = na; b = nb;
    if (done) break;
  }
  return { fixed: a, perK: b, n: points.length, predict: (value) => a + b * (value / 1000) };
}

/**
 * Predictions for every row from a fit that never saw that row's project (leave one project out),
 * so the curve's accuracy isn't flattered by fitting the jobs it's scored on. { [wo]: hours }
 */
export function leaveOneProjectOut(rows) {
  const out = {};
  for (const proj of new Set(rows.map((r) => r.project))) {
    const f = fitFixedPlusRate(rows.filter((r) => r.project !== proj));
    if (!f) continue;
    for (const r of rows) if (r.project === proj) out[r.wo] = f.predict(r.value);
  }
  return out;
}

/** How labor compared with price, per price band. edges = upper bounds, ascending; the last band is open. */
export function bandSummary(rows, edges) {
  const bounds = [-Infinity, ...edges, Infinity], out = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    const b = rows.filter((r) => r.value >= bounds[i] && r.value < bounds[i + 1]);
    if (!b.length) continue;
    const withAllow = b.filter((r) => r.allowance > 0);
    out.push({ lo: bounds[i], hi: bounds[i + 1], n: b.length, projects: new Set(b.map((r) => r.project)).size,
      medianLaborShare: quantile(b.map((r) => r.labor / r.value), 0.5),
      pooledLaborShare: sum(b.map((r) => r.labor)) / sum(b.map((r) => r.value)),
      overAllowance: withAllow.length ? withAllow.filter((r) => r.labor > r.allowance).length / withAllow.length : null,
      medianVsAllowance: withAllow.length ? quantile(withAllow.map((r) => r.labor / r.allowance), 0.5) : null,
      medianHours: quantile(b.map((r) => r.hours), 0.5), medianValue: quantile(b.map((r) => r.value), 0.5) });
  }
  return out;
}

/**
 * Totals per job, so work orders priced under their hours can be weighed against ones priced over them.
 * rows: lookbackRows() for the jobs to show (excluded jobs already removed), finished and not. Only finished
 * (settled) WOs are totalled, all of them: a price moved onto a WO with no shop hours, or under the sample's
 * minimum, still counts here. Jobs with no finished WO are left out. smallUnder: a price; WOs below it are
 * also reported on their own (null for none).
 */
export function jobSummary(rows, smallUnder) {
  const out = [];
  for (const proj of new Set(rows.map((r) => r.project))) {
    const all = rows.filter((r) => r.project === proj), f = all.filter((r) => r.settled);
    if (!f.length) continue;
    const tot = (k, xs = f) => sum(xs.map((r) => r[k] || 0));
    const pms = {};
    for (const r of f) if (r.pm) pms[r.pm] = (pms[r.pm] || 0) + 1;
    const value = tot('value'), labor = tot('labor'), allowance = tot('allowance'), allValue = tot('value', all);
    const small = smallUnder == null ? null : f.filter((r) => r.value < smallUnder);
    const rest = small && { labor: labor - tot('labor', small), allowance: allowance - tot('allowance', small) };
    out.push({ project: proj, projectName: f[0].projectName, pm: Object.keys(pms).sort((a, b) => pms[b] - pms[a] || a.localeCompare(b))[0] || '',
      finished: f.length, open: all.length - f.length, doneShare: allValue > 0 ? value / allValue : null,
      value, shop: tot('shop'), draft: tot('draft'), labor, allowance,
      laborShare: value > 0 ? labor / value : null, vsAllowance: allowance > 0 ? labor / allowance : null, overAllowance: labor - allowance,
      small: small ? small.length : null, smallShare: small && value > 0 ? tot('value', small) / value : null,
      vsAllowanceWithoutSmall: rest && rest.allowance > 0 ? rest.labor / rest.allowance : null });
  }
  return out.sort((a, b) => b.value - a.value || a.projectName.localeCompare(b.projectName));
}

/**
 * How well one estimate predicted actual hours. pairs = [{ est, actual }]; pairs with either side ≤ 0 are
 * left out. ratio = actual ÷ estimate (above 1: took longer than estimated).
 */
export function scoreEstimates(pairs) {
  const p = pairs.filter((x) => x.est > 0 && x.actual > 0);
  if (!p.length) return { n: 0 };
  const r = p.map((x) => x.actual / x.est), within = (k) => r.filter((x) => x <= k && x >= 1 / k).length / r.length;
  return { n: p.length, pooled: sum(p.map((x) => x.actual)) / sum(p.map((x) => x.est)), median: quantile(r, 0.5),
    q1: quantile(r, 0.25), q3: quantile(r, 0.75), within33: within(1.33), within2x: within(2) };
}

// ---------------------------------------------------------------- the whole lookback, for reports and sheets

const money = (x) => '$' + Math.round(x).toLocaleString('en-US');
const kMoney = (x) => (x >= 1000 ? '$' + (Math.round(x / 100) / 10).toLocaleString('en-US') + 'k' : money(x));
const pct = (x) => Math.round(x * 100) + '%';

/** "under $2.5k", "$2.5k–$5k", "$40k and up" for a bandSummary() band ({ lo, hi }). */
export function bandLabel(b) {
  return b.lo === -Infinity ? `under ${kMoney(b.hi)}` : b.hi === Infinity ? `${kMoney(b.lo)} and up` : `${kMoney(b.lo)}–${kMoney(b.hi)}`;
}

/** The band a price falls in, labelled as bandLabel() does. */
export function bandOf(value, edges) {
  const i = edges.findIndex((e) => value < e);
  return bandLabel({ lo: i === -1 ? edges[edges.length - 1] : i === 0 ? -Infinity : edges[i - 1], hi: i === -1 ? Infinity : edges[i] });
}

/**
 * The lookback settings from assumptions shaped like the boards' ASSUMPTIONS ({ ...values, job_fixes }):
 * estimating.hours_lookback { min_value, fit_max_value, bands, sheet_id, small_wo_under } and
 * job_fixes.hours_lookback_exclude { projectNumber: reason }.
 */
export function hoursLookbackSettings(A) {
  const h = A.estimating.hours_lookback;
  return { minValue: h.min_value, fitMax: h.fit_max_value == null ? Infinity : h.fit_max_value, edges: h.bands, sheetId: h.sheet_id || null,
    smallUnder: h.small_wo_under == null ? null : h.small_wo_under, exclude: (A.job_fixes && A.job_fixes.hours_lookback_exclude) || {} };
}

/**
 * Everything the hours-vs-price lookback reports, from one Innergy pull.
 * @param raw   { workOrders (v2 grid), timesheets, labors, poLines (v2 grid line items) }
 * @param A     assumptions shaped like the boards' ASSUMPTIONS
 * @param asOf  'YYYY-MM-DD'
 */
export function hoursLookback(raw, A, asOf) {
  const s = hoursLookbackSettings(A);
  const cost = { cogs_share: A.cost.cogs_share, reserve_share: A.shop.material_reserve_share };
  const rates = { drafting: A.labor.rate_drafting, other: A.labor.rate_other };
  const settledDays = A.estimating.settled_after_days;
  const rows = lookbackRows(raw.workOrders, woActuals(raw.timesheets, laborRules(raw.labors, A.labor)), poTotals(raw.poLines), {
    asOf, settledDays, cost, rates, nonshop: new RegExp(A.shop.nonshop_pattern), exclude: s.exclude });
  const sample = lookbackSample(rows, s.minValue);
  const fitSet = sample.filter((r) => r.value < s.fitMax);
  const fit = fitFixedPlusRate(fitSet), fitAll = fitFixedPlusRate(sample);
  const curve = leaveOneProjectOut(fitSet);
  // The cost model's allowance in hours per $1,000, when POs stay within the material reserve.
  const allowPerK = ((cost.cogs_share - cost.reserve_share) * 1000) / rates.other;
  const crossover = fit && allowPerK > fit.perK ? (fit.fixed / (allowPerK - fit.perK)) * 1000 : null;
  const years = [...new Set(sample.map((r) => r.year).filter(Boolean))].sort();
  const lastYear = years.length ? years[years.length - 1] : null;
  const finished = rows.filter((r) => r.settled);
  const leftOut = finished.filter((r) => !sample.includes(r)).map((r) => ({ ...r,
    why: r.excluded ? `job left out: ${r.excluded}` : r.value < s.minValue ? `priced under ${money(s.minValue)}` : 'no shop hours (outsourced or bought in, usually)' }));
  return { asOf, settings: s, cost, rates, settledDays, rows, sample, fitSet, fit, fitAll, curve, allowPerK, crossover,
    projects: new Set(sample.map((r) => r.project)).size, bands: bandSummary(sample, s.edges), lastYear,
    bandsLastYear: lastYear ? bandSummary(sample.filter((r) => r.year === lastYear), s.edges) : [], finished, leftOut,
    jobs: jobSummary(rows.filter((r) => !r.excluded), s.smallUnder) };
}

const USD = '"$"#,##0', HRS = '#,##0.0', PCT = '0%', X2 = '0.00', INT = '#,##0';

/**
 * The shared hours-vs-price spreadsheet, as tabs that any writer can lay down (exceljs in Node,
 * SpreadsheetApp on the Margin Board). Read me: { name, text: [[line, bold]] }. Others:
 * { name, columns: [{ header, width, format }], rows: [[values]] } with null for blank cells.
 */
export function hoursLookbackTables(rep) {
  const { settings: s, fit, cost, rates } = rep, f1 = (x) => (Math.round(x * 10) / 10).toLocaleString('en-US');
  const text = [
    [`Finished work orders: hours vs price (data as of ${rep.asOf})`, true],
    [`${rep.sample.length} finished residential work orders from ${rep.projects} jobs, from Innergy timesheets and WO prices. The Margin Board rewrites this sheet once a day; don't edit it, your changes will be overwritten. Make a copy to work in.`],
    [''],
    [`What counts: production work orders that are Completed or Closed in Innergy, with no hours booked for ${rep.settledDays} days, priced at least ${money(s.minValue)}, with shop hours. Commercial and retail jobs are left out (see the "Left out" tab).`],
    ['Hours: timesheet hours by labor item. Shop hours = CNC + fabrication + finishing. Drafting hours are separate. Overhead (PM, admin, foreman) is not counted.'],
    [`Labor $: shop hours at $${rates.other}/h plus drafting hours at $${rates.drafting}/h.`],
    [`Cost-model labor allowance: the labor dollars the cost model leaves for a WO, ${pct(cost.cogs_share)} of the price less the greater of a ${pct(cost.reserve_share)} material reserve or the POs on the WO.`],
    [''],
  ];
  if (fit) {
    text.push([`Hours from price: labor hours ≈ ${f1(fit.fixed)} h per work order + ${fit.perK.toFixed(2)} h per $1,000 of price, fitted to the typical (median) work order priced under ${money(s.fitMax)}. The cost model allows ${rep.allowPerK.toFixed(2)} h per $1,000 and nothing fixed${rep.crossover ? `, so the two cross at about ${money(Math.round(rep.crossover / 500) * 500)}` : ''}.`]);
    text.push([`"Curve hours" on each work order comes from a curve fitted without that WO's job, so no job is used to predict itself. It is blank for work orders priced at ${money(s.fitMax)} or more.`]);
    text.push(['The curve gives a typical value, not a promise: any single work order can land far from it.']);
  }
  text.push(['']);
  text.push([`By job: each job's finished work orders added up, all of them (including ones under ${money(s.minValue)} or with no shop hours), so a work order priced under its hours can be weighed against one priced over them. Commercial and retail jobs are left out. "Share done" is the finished work orders' share of the job's production WO prices.`]);
  text.push(['By job counts production work order prices only: install, delivery, and contract money not on a production work order are not included. The Margin Board shows whole-job margin against the billing contract value.']);
  const col = (header, width, format) => ({ header, width, format: format || null });
  const wo = { name: 'Work orders', columns: [col('Job', 34), col('WO', 16), col('Name', 40), col('PM', 16), col('Year', 7), col('Price', 11, USD),
    col('Price band', 13), col('POs on the WO', 11, USD), col('Shop hours', 9, HRS), col('Drafting hours', 9, HRS), col('Labor $', 11, USD),
    col('Labor ÷ price', 9, PCT), col('Cost-model labor allowance', 12, USD), col('Labor ÷ allowance', 10, X2), col('Curve hours', 9, INT), col('Actual hours ÷ curve', 10, X2)],
  rows: [...rep.sample].sort((a, b) => a.value - b.value || a.wo.localeCompare(b.wo)).map((r) => {
    const c = rep.curve[r.wo];
    return [r.projectName, r.wo, r.name, r.pm, r.year ? Number(r.year) : null, r.value, bandOf(r.value, s.edges), r.po, r.shop, r.draft, r.labor,
      r.labor / r.value, r.allowance, r.allowance > 0 ? r.labor / r.allowance : null, c == null ? null : c, c ? r.hours / c : null];
  }) };
  const bandRow = (yrs) => (b) => [yrs, bandLabel(b), b.n, b.projects, b.medianLaborShare, b.pooledLaborShare, b.overAllowance, b.medianVsAllowance, b.medianHours];
  const bands = { name: 'By price band', columns: [col('Years', 10), col('Price band', 14), col('WOs', 7), col('Jobs', 7), col('Labor ÷ price, typical WO', 12, PCT),
    col('Labor ÷ price, all together', 12, PCT), col('Share of WOs over the allowance', 12, PCT), col('Labor ÷ allowance, typical WO', 12, X2), col('Typical hours', 10, INT)],
  rows: [...rep.bands.map(bandRow('All')), ...rep.bandsLastYear.map(bandRow(rep.lastYear))] };
  const sm = s.smallUnder != null, under = sm ? `WOs under ${kMoney(s.smallUnder)}` : '';
  const jobs = { name: 'By job', columns: [col('Job', 34), col('PM', 16), col('Finished WOs', 9, INT), col('Open WOs', 8, INT), col('Share done', 8, PCT),
    col('Price, finished WOs', 12, USD), col('Shop hours', 9, INT), col('Drafting hours', 9, INT), col('Labor $', 11, USD), col('Labor ÷ price', 9, PCT),
    col('Cost-model labor allowance', 12, USD), col('Labor ÷ allowance', 10, X2), col('Labor over (+) or under (−) the allowance', 13, USD),
    ...(sm ? [col(under, 9, INT), col(`Share of price in ${under}`, 11, PCT), col(`Labor ÷ allowance without ${under}`, 12, X2)] : [])],
  rows: rep.jobs.map((j) => [j.projectName, j.pm, j.finished, j.open, j.doneShare, j.value, j.shop, j.draft, j.labor, j.laborShare, j.allowance,
    j.vsAllowance, j.overAllowance, ...(sm ? [j.small, j.smallShare, j.vsAllowanceWithoutSmall] : [])]) };
  const left = { name: 'Left out', columns: [col('Job', 34), col('WO', 16), col('Name', 40), col('Price', 11, USD), col('Shop hours', 9, HRS), col('Why', 50)],
    rows: [...rep.leftOut].sort((a, b) => a.wo.localeCompare(b.wo)).map((r) => [r.projectName, r.wo, r.name, r.value, r.shop, r.why]) };
  return [{ name: 'Read me', text }, wo, bands, jobs, left];
}
