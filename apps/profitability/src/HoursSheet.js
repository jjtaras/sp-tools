/**
 * The hours-vs-price Google Sheet shared with estimating: finished work orders, their actual hours and
 * labor against their price. Its ID is ASSUMPTIONS.estimating.hours_lookback.sheet_id.
 *
 * Rewritten once a day from the hourly refresh's own Innergy pull, with the same core functions as
 * `npm run lookback` (SPCore.hoursLookback / hoursLookbackTables), so the sheet and the report agree.
 * A failure here never stops the board refresh: it is saved in the HOURS_SHEET_ERROR script property
 * and logged. Run updateHoursSheetNow() from the editor to rewrite it on demand.
 */

function updateHoursSheet_(raw, asOf) {
  var s = SPCore.hoursLookbackSettings(ASSUMPTIONS);
  if (!s.sheetId) return;
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('HOURS_SHEET_DATE') === asOf) return;  // once a day
  try {
    var tables = SPCore.hoursLookbackTables(SPCore.hoursLookback(raw, ASSUMPTIONS, asOf));
    writeHoursSheet_(SpreadsheetApp.openById(s.sheetId), tables);
    props.setProperty('HOURS_SHEET_DATE', asOf);
    props.deleteProperty('HOURS_SHEET_ERROR');
  } catch (e) {
    props.setProperty('HOURS_SHEET_ERROR', JSON.stringify({at: new Date().toISOString(), message: String(e && e.message || e)}));
    console.error('Hours sheet update failed: ' + (e && e.stack || e));
  }
}

/** Run from the editor: rewrite the hours sheet now, whenever it last ran. */
function updateHoursSheetNow() {
  var props = PropertiesService.getScriptProperties();
  props.deleteProperty('HOURS_SHEET_DATE');
  updateHoursSheet_(fetchInnergy_(), Utilities.formatDate(new Date(), 'America/New_York', 'yyyy-MM-dd'));
  var err = props.getProperty('HOURS_SHEET_ERROR');
  if (err) throw new Error('Hours sheet update failed: ' + JSON.parse(err).message);
  Logger.log('Hours sheet updated.');
}

/** Lays SPCore.hoursLookbackTables() down in the spreadsheet: one tab each, in order, fully rewritten. */
function writeHoursSheet_(ss, tables) {
  var cell = function (v) { return v == null || (typeof v === 'number' && !isFinite(v)) ? '' : v; };
  tables.forEach(function (t, i) {
    var sh = ss.getSheetByName(t.name) || ss.insertSheet(t.name, i);
    ss.setActiveSheet(sh);
    ss.moveActiveSheet(i + 1);
    var filter = sh.getFilter();
    if (filter) filter.remove();
    sh.clear();
    if (t.text) {
      var lines = t.text.map(function (x) { return [x[0]]; });
      sh.getRange(1, 1, lines.length, 1).setValues(lines).setWrap(true).setVerticalAlignment('top');
      t.text.forEach(function (x, r) { if (x[1]) sh.getRange(r + 1, 1).setFontWeight('bold').setFontSize(14); });
      sh.setColumnWidth(1, 800);
      return;
    }
    var w = t.columns.length, n = t.rows.length;
    sh.getRange(1, 1, 1, w).setValues([t.columns.map(function (c) { return c.header; })])
      .setFontWeight('bold').setWrap(true).setVerticalAlignment('top');
    if (n) {
      sh.getRange(2, 1, n, w).setValues(t.rows.map(function (r) { return r.map(cell); }));
      t.columns.forEach(function (c, j) { if (c.format) sh.getRange(2, j + 1, n, 1).setNumberFormat(c.format); });
    }
    t.columns.forEach(function (c, j) { sh.setColumnWidth(j + 1, Math.round(c.width * 7)); });
    sh.setFrozenRows(1);
    sh.getRange(1, 1, n + 1, w).createFilter();
  });
  // A new spreadsheet starts with an empty "Sheet1"; drop it once the real tabs exist.
  var first = ss.getSheetByName('Sheet1');
  if (first && ss.getSheets().length > 1) ss.deleteSheet(first);
  ss.setActiveSheet(ss.getSheets()[0]);
}
