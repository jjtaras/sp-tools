// Lookback: actual hours on finished work orders against their price and the estimates made for them.
// Pure functions: Innergy work orders + timesheet actuals in, comparison rows and summaries out.
import { amount } from './innergy.mjs';
import { laborCost } from './labor.mjs';
import { settledStatus } from './estimating.mjs';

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
