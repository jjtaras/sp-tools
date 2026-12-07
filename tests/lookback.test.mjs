// Unit tests for core/lookback.mjs. Made-up work orders only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { quantile, poTotals, laborAllowance, lookbackRows, lookbackSample, fitFixedPlusRate, leaveOneProjectOut,
  bandSummary, scoreEstimates, bandOf, bandLabel, hoursLookbackSettings, hoursLookbackTables, jobSummary } from '../core/index.mjs';

const money = (v) => ({ Value: v });
const wo = (n, proj, value, extra = {}) => ({ Type: 'Production', Name: { DisplayName: extra.name || `[${n}]` }, SequenceIdentifier: { DisplayName: n },
  ProjectSequenceIdentifier: proj, Project: { DisplayName: proj + '_JOB' }, ProjectManager: 'PM', WorkflowStatus: extra.status || 'Completed',
  GrandTotalPrice: money(value), PlannedLaborDuration: { ticks: (extra.planned || 0) * 36e9 }, ActualShipmentDate: { date: extra.ship || '2026-03-01' } });
const opts = { asOf: '2026-06-01', settledDays: 14, cost: { cogs_share: 0.6, reserve_share: 0.1 }, rates: { drafting: 75, other: 50 },
  nonshop: /INSTALL|DELIVERY/, exclude: { 'P-9': 'retail' } };

test('quantile', () => {
  assert.equal(quantile([3, 1, 2], 0.5), 2);
  assert.equal(quantile([1, 2, 3, 4], 0.5), 2.5);
  assert.ok(Number.isNaN(quantile([], 0.5)));
});

test('PO totals per WO, canceled lines left out', () => {
  const p = poTotals([{ PreferredWorkOrderNumber: { DisplayName: 'W1' }, ExpectedTotal: money(100), Status: 'Fully Received' },
    { PreferredWorkOrderNumber: { DisplayName: 'W1' }, ExpectedTotal: money(50), Status: 'Canceled' },
    { PreferredWorkOrderNumber: { DisplayName: 'W2' }, ExpectedTotal: money(20), Status: 'Open' }, { ExpectedTotal: money(9) }]);
  assert.deepEqual(p, { W1: 100, W2: 20 });
});

test('labor allowance: cost share less the greater of reserve or POs, never negative', () => {
  const c = { cogs_share: 0.6, reserve_share: 0.1 };
  assert.equal(laborAllowance(10000, 0, c), 5000);
  assert.equal(laborAllowance(10000, 3000, c), 3000);
  assert.equal(laborAllowance(10000, 9000, c), 0);
});

test('lookback rows: production only, nonshop names out, settled, excluded projects flagged, labor dollars', () => {
  const W = [wo('W1', 'P-1', 10000, { planned: 40 }), wo('W2', 'P-9', 5000), wo('W3', 'P-1', 4000, { name: 'DELIVERY' }),
    { ...wo('W4', 'P-1', 1000), Type: 'Installation' }, wo('W5', 'P-1', 2000, { status: 'On Schedule' })];
  const act = { W1: { cnc: 2, fab: 60, fin: 18, draft: 10, last: '2026-04-01' }, W2: { cnc: 0, fab: 5, fin: 0, draft: 0, last: '2026-04-01' },
    W5: { cnc: 0, fab: 5, fin: 0, draft: 0, last: '2026-04-01' } };
  const rows = lookbackRows(W, act, { W1: 200 }, opts);
  assert.deepEqual(rows.map((r) => r.wo), ['W1', 'W2', 'W5']);
  const r1 = rows[0];
  assert.equal(r1.shop, 80); assert.equal(r1.hours, 90); assert.equal(r1.labor, 80 * 50 + 10 * 75);
  assert.equal(r1.allowance, 5000); assert.equal(r1.planned, 40); assert.equal(r1.year, '2026'); assert.equal(r1.settled, true);
  assert.equal(rows[1].excluded, 'retail');
  assert.equal(rows[2].settled, false);
  assert.deepEqual(lookbackSample(rows, 500).map((r) => r.wo), ['W1']);
});

test('fixed + per-$1k fit recovers a clean line and shrugs off an outlier', () => {
  const pts = [2, 5, 10, 20, 40, 60].map((v) => ({ value: v * 1000, hours: 24 + 9 * v }));
  const f = fitFixedPlusRate([...pts, { value: 10000, hours: 900 }]);
  assert.ok(Math.abs(f.fixed - 24) < 0.5, `fixed ${f.fixed}`);
  assert.ok(Math.abs(f.perK - 9) < 0.05, `perK ${f.perK}`);
  assert.ok(Math.abs(f.predict(30000) - 294) < 2);
  assert.equal(fitFixedPlusRate(pts.slice(0, 4)), null);
});

test('leave one project out: each project predicted by a fit without it', () => {
  const rows = [];
  for (const p of ['A', 'B', 'C']) for (const v of [2, 5, 10, 20, 40]) rows.push({ wo: p + v, project: p, value: v * 1000, hours: 24 + 9 * v });
  const pred = leaveOneProjectOut(rows);
  assert.equal(Object.keys(pred).length, 15);
  assert.ok(Math.abs(pred.A10 - 114) < 1);
});

test('band summary', () => {
  const r = (value, labor, allowance, hours = 10, project = 'P') => ({ value, labor, allowance, hours, project });
  const b = bandSummary([r(1000, 2000, 500), r(2000, 1000, 1000), r(8000, 3000, 4000, 50, 'Q')], [5000]);
  assert.equal(b.length, 2);
  assert.equal(b[0].n, 2); assert.equal(b[0].projects, 1);
  assert.equal(b[0].medianLaborShare, (2 + 0.5) / 2);
  assert.equal(b[0].pooledLaborShare, 1);
  assert.equal(b[0].overAllowance, 0.5);
  assert.equal(b[1].hi, Infinity); assert.equal(b[1].overAllowance, 0);
});

test('score estimates', () => {
  const s = scoreEstimates([{ est: 10, actual: 10 }, { est: 10, actual: 30 }, { est: 10, actual: 12 }, { est: 0, actual: 5 }, { est: null, actual: 5 }]);
  assert.equal(s.n, 3);
  assert.ok(Math.abs(s.pooled - 52 / 30) < 1e-9);
  assert.equal(s.median, 1.2);
  assert.ok(Math.abs(s.within33 - 2 / 3) < 1e-9);
  assert.equal(scoreEstimates([]).n, 0);
});

test('price bands', () => {
  const edges = [2500, 5000, 40000];
  assert.equal(bandOf(1000, edges), 'under $2.5k');
  assert.equal(bandOf(2500, edges), '$2.5k–$5k');
  assert.equal(bandOf(39999, edges), '$5k–$40k');
  assert.equal(bandOf(40000, edges), '$40k and up');
  assert.equal(bandLabel({ lo: -Infinity, hi: 800 }), 'under $800');
});

test('lookback settings from assumptions', () => {
  const s = hoursLookbackSettings({ estimating: { hours_lookback: { min_value: 500, bands: [5000] } }, job_fixes: { hours_lookback_exclude: { 'P-9': 'retail' } } });
  assert.deepEqual(s, { minValue: 500, fitMax: Infinity, edges: [5000], sheetId: null, smallUnder: null, exclude: { 'P-9': 'retail' } });
  assert.deepEqual(hoursLookbackSettings({ estimating: { hours_lookback: { min_value: 1, fit_max_value: 9, bands: [], sheet_id: 'X' } } }).exclude, {});
});

test('lookback tables: one row per sampled WO, columns line up, blanks are null', () => {
  const A = { cost: { cogs_share: 0.6 }, shop: { material_reserve_share: 0.1, nonshop_pattern: 'INSTALL|DELIVERY' }, labor: { rate_drafting: 75, rate_other: 50 },
    estimating: { settled_after_days: 14, hours_lookback: { min_value: 500, fit_max_value: 60000, bands: [5000, 20000] } }, job_fixes: { hours_lookback_exclude: { 'P-9': 'retail' } } };
  const rep = { asOf: '2026-06-01', settings: hoursLookbackSettings(A), cost: { cogs_share: 0.6, reserve_share: 0.1 }, rates: { drafting: 75, other: 50 }, settledDays: 14,
    sample: [{ wo: 'W2', project: 'P-1', projectName: 'P-1_JOB', name: 'B', pm: 'PM', year: '2026', value: 8000, po: 0, shop: 100, draft: 0, hours: 100, labor: 5000, allowance: 4000 },
      { wo: 'W1', project: 'P-2', projectName: 'P-2_JOB', name: 'A', pm: 'PM', year: null, value: 3000, po: 0, shop: 40, draft: 4, hours: 44, labor: 2300, allowance: 0 }],
    curve: { W2: 90 }, fit: null, jobs: [], projects: 2, bands: [], bandsLastYear: [], lastYear: null,
    leftOut: [{ wo: 'W9', projectName: 'P-9_JOB', name: 'C', value: 900, shop: 3, why: 'job left out: retail' }] };
  const [readme, wo, bands, jobs, left] = hoursLookbackTables(rep);
  assert.equal(jobs.name, 'By job'); assert.equal(jobs.columns.length, 13);
  assert.equal(readme.name, 'Read me'); assert.ok(readme.text[0][1]);
  assert.deepEqual(wo.rows.map((r) => r[1]), ['W1', 'W2']);
  for (const t of [wo, bands, jobs, left]) t.rows.forEach((r) => assert.equal(r.length, t.columns.length, t.name));
  const [w1, w2] = wo.rows;
  assert.equal(w1[4], null); assert.equal(w1[6], 'under $5k'); assert.equal(w1[13], null); assert.equal(w1[14], null);
  assert.equal(w2[6], '$5k–$20k'); assert.equal(w2[13], 1.25); assert.equal(w2[14], 90); assert.equal(w2[15], 100 / 90);
  assert.deepEqual(left.rows, [['P-9_JOB', 'W9', 'C', 900, 3, 'job left out: retail']]);
});

test('job summary: every finished WO counted, open ones only for share done, small WOs split out', () => {
  const r = (wo, project, value, labor, allowance, settled = true, extra = {}) => ({ wo, project, projectName: project + '_JOB', pm: extra.pm || 'A', value, labor, allowance,
    shop: labor / 50, draft: 0, settled });
  const rows = [r('1', 'P', 2000, 3000, 1000), r('2', 'P', 20000, 8000, 10000, true, { pm: 'B' }), r('3', 'P', 300, 0, 150, true, { pm: 'B' }), r('4', 'P', 10000, 500, 5000, false),
    r('5', 'Q', 5000, 100, 2500, false)];
  const [j, ...rest] = jobSummary(rows, 5000);
  assert.equal(rest.length, 0, 'job with nothing finished left out');
  assert.equal(j.finished, 3); assert.equal(j.open, 1); assert.equal(j.pm, 'B');
  assert.equal(j.value, 22300); assert.equal(j.doneShare, 22300 / 32300);
  assert.equal(j.labor, 11000); assert.equal(j.allowance, 11150); assert.equal(j.overAllowance, -150);
  assert.equal(j.small, 2); assert.equal(j.smallShare, 2300 / 22300); assert.equal(j.vsAllowanceWithoutSmall, 0.8);
  assert.equal(jobSummary(rows, null)[0].vsAllowanceWithoutSmall, null);
  const [t] = [hoursLookbackTables({ asOf: 'x', settings: { ...hoursLookbackSettings({ estimating: { hours_lookback: { min_value: 500, bands: [5000], small_wo_under: 5000 } } }) },
    cost: { cogs_share: 0.6, reserve_share: 0.1 }, rates: { drafting: 75, other: 50 }, settledDays: 14, sample: [], curve: {}, fit: null, projects: 0, bands: [], bandsLastYear: [],
    lastYear: null, leftOut: [], jobs: [j] })[3]];
  assert.equal(t.columns.length, 16); assert.equal(t.rows[0].length, 16); assert.equal(t.columns[13].header, 'WOs under $5k');
});
