// Unit tests for core/lookback.mjs. Made-up work orders only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { quantile, poTotals, laborAllowance, lookbackRows, lookbackSample, fitFixedPlusRate, leaveOneProjectOut,
  bandSummary, scoreEstimates } from '../core/index.mjs';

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
