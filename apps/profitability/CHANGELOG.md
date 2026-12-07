# SP Job Margin Board changelog

Changes to this board's code. Assumption values are logged in the SP config CHANGELOG.

## 1.5.1 (2026-12-07)

No code change; redeployed for an assumption change (hours-vs-price sheet: one placeholder-priced job left out).

## 1.5.0 (2026-12-07)

- The hours-vs-price sheet gets a By job tab (between By price band and Left out). Board output unchanged.

## 1.4.0 (2026-12-07)

- New `src/HoursSheet.js`: once a day, after the refresh saves the board, rewrites the hours-vs-price Google Sheet (`estimating.hours_lookback.sheet_id`) from the same Innergy pull. Finished residential WOs, hours vs price, by price band, and what was left out and why. A failure is saved in the `HOURS_SHEET_ERROR` script property and logged; it never stops the board refresh. `updateHoursSheetNow()` rewrites it on demand from the editor.
- Board output unchanged.

## 1.3.1 (2026-11-10)

No change to this board; redeployed with the release.

## 1.3.0 (2026-11-10)

No change to this board; redeployed with the release.

## 1.2.0 (2026-11-10)

No change to this board; redeployed with the release.

## 1.1.0 (2026-11-10)

No change to this board; redeployed so both boards run the same assumptions.

## 1.0.1 (2026-11-10)

No change to this board; redeployed so both boards run the same assumptions (config fingerprint).

## 1.0.0 (2026-11-10)

First deploy from the sp-tools repo (replaces the hand-edited Apps Script version).

- New look: uses the shared design (the Production Tracker's fonts, colors and components). Header now reads "Studio Practice · Margins / Job Margin Board"; all data and wording otherwise unchanged.
- Innergy planned hours are never used (owner decision 2026-11-10). Planned-hours flag, job figure and WO column removed.
- Reads every number from the shared `ASSUMPTIONS` (SP's assumptions.yaml); the page gets them from `pageData_` and has none written in. The page now lives in the repo (`src/Index.html`).
- Output adds `lookback_excluded` (job and name of each excluded lookback job).
- Durations read to the whole minute (seconds dropped).
- Brought into the repo from the live Apps Script project (clasp clone, 2026-11-10). SP's settings and the page now live in `sp-tools-config/apps/profitability/` and are bundled in at build time.
- Uses the shared engine (`SPCore`) for Innergy amounts, durations and labor dollars.
- Output is unchanged: the fixture snapshot 2026-11-10 reproduces exactly.
