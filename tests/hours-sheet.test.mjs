// The Margin Board's hours-vs-price sheet (apps/profitability/src/HoursSheet.js), run in the Apps Script
// sandbox against each frozen snapshot with stand-ins for SpreadsheetApp and PropertiesService.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assembleApp, scriptFiles } from '../lib/assemble.mjs';
import { frozenSnapshots, loadSnapshot } from './lib/fixture.mjs';
import { loadGasFiles } from './lib/gas.mjs';
import './lib/apps.mjs';

/** A spreadsheet that records what gets written to it. */
function fakeSpreadsheet(names = ['Sheet1']) {
  const sheets = [];
  const ss = {
    sheets,
    getSheetByName: (n) => sheets.find((s) => s.name === n) || null,
    getSheets: () => sheets.slice(),
    insertSheet(name, i) { const s = fakeSheet(name); sheets.splice(i, 0, s); return s; },
    setActiveSheet(s) { ss.active = s; return s; },
    moveActiveSheet(pos) { sheets.splice(sheets.indexOf(ss.active), 1); sheets.splice(pos - 1, 0, ss.active); },
    deleteSheet(s) { sheets.splice(sheets.indexOf(s), 1); },
  };
  names.forEach((n) => sheets.push(fakeSheet(n)));
  return ss;
}
function fakeSheet(name) {
  const sh = { name, values: {}, formats: {}, widths: {}, frozen: 0, filter: null, clears: 0 };
  const range = (r, c, nr = 1, nc = 1) => {
    const rg = {
      setValues(v) {
        assert.equal(v.length, nr, 'row count'); v.forEach((row) => assert.equal(row.length, nc, 'column count'));
        v.forEach((row, i) => row.forEach((x, j) => { sh.values[`${r + i},${c + j}`] = x; })); return rg; },
      setNumberFormat(f) { for (let i = 0; i < nr; i++) sh.formats[`${r + i},${c}`] = f; return rg; },
      setFontWeight: () => rg, setFontSize: () => rg, setWrap: () => rg, setVerticalAlignment: () => rg,
      createFilter() { sh.filter = { rows: nr, cols: nc, remove() { sh.filter = null; } }; return sh.filter; },
    };
    return rg;
  };
  Object.assign(sh, {
    getFilter: () => sh.filter,
    clear() { sh.values = {}; sh.formats = {}; sh.clears++; },
    getRange: range,
    setColumnWidth(c, w) { sh.widths[c] = w; },
    setFrozenRows(n) { sh.frozen = n; },
  });
  return sh;
}
function fakeProps(init = {}) {
  const p = { ...init };
  return { p, getScriptProperties: () => ({ getProperty: (k) => (k in p ? p[k] : null), setProperty: (k, v) => { p[k] = v; }, deleteProperty: (k) => { delete p[k]; } }) };
}

const snapshots = frozenSnapshots();
for (const dir of snapshots) {
  const fx = loadSnapshot(dir);
  const board = () => loadGasFiles(scriptFiles(assembleApp('profitability')));

  test(`${fx.name} · margin board writes the hours sheet once a day`, () => {
    const ctx = board();
    const ss = fakeSpreadsheet();
    const props = fakeProps();
    let opened = 0;
    ctx.PropertiesService = props;
    ctx.SpreadsheetApp = { openById: (id) => { opened++; assert.equal(id, ctx.ASSUMPTIONS.estimating.hours_lookback.sheet_id); return ss; } };
    const raw = JSON.parse(JSON.stringify(fx.margin));
    ctx.updateHoursSheet_(raw, fx.meta.today);
    assert.equal(props.p.HOURS_SHEET_ERROR, undefined, props.p.HOURS_SHEET_ERROR);
    assert.equal(props.p.HOURS_SHEET_DATE, fx.meta.today);
    assert.deepEqual(ss.sheets.map((s) => s.name), ['Read me', 'Work orders', 'By price band', 'By job', 'Left out']);

    const tables = ctx.SPCore.hoursLookbackTables(ctx.SPCore.hoursLookback(raw, ctx.ASSUMPTIONS, fx.meta.today));
    const wo = ss.getSheetByName('Work orders'), t = tables[1];
    assert.equal(wo.values['1,1'], 'Job');
    assert.equal(wo.frozen, 1);
    assert.equal(wo.filter.rows, t.rows.length + 1);
    assert.equal(wo.filter.cols, t.columns.length);
    for (const [i, row] of t.rows.entries()) row.forEach((v, j) => {
      const got = wo.values[`${i + 2},${j + 1}`];
      assert.equal(got, v == null || (typeof v === 'number' && !isFinite(v)) ? '' : v);
    });
    if (t.rows.length) assert.equal(wo.formats['2,6'], '"$"#,##0');
    assert.match(ss.getSheetByName('Read me').values['1,1'], /hours vs price/);

    // Same day again: nothing reopened. Next day: rewritten in place, filters replaced, no new tabs.
    ctx.updateHoursSheet_(raw, fx.meta.today);
    assert.equal(opened, 1);
    ctx.updateHoursSheet_(raw, '2099-01-01');
    assert.equal(opened, 2);
    assert.equal(ss.sheets.length, 5);
    assert.equal(wo.clears, 2);
  });

  test(`${fx.name} · a failed hours-sheet write is recorded, not thrown`, () => {
    const ctx = board();
    const props = fakeProps();
    ctx.PropertiesService = props;
    ctx.SpreadsheetApp = { openById: () => { throw new Error('no access'); } };
    ctx.console = { error() {}, log() {} };
    ctx.updateHoursSheet_(JSON.parse(JSON.stringify(fx.margin)), fx.meta.today);
    assert.equal(props.p.HOURS_SHEET_DATE, undefined);
    assert.match(JSON.parse(props.p.HOURS_SHEET_ERROR).message, /no access/);
  });
}
