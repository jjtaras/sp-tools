---
name: "sp-production-checklist"
description: "Generate a Studio Practice production checklist PDF for an Innergy work order: pulls WO data, stamps the four labor QR codes, fills the form, estimates shop hours at the signed-off rates, checks them against what finished WOs at that price took, and verifies the sheet before it goes to the floor."
---

# Production checklist: Studio Practice

Every work order headed to the shop floor ships with a four-page production checklist. This
builds it from the Innergy work order plus the RECSET shop drawing, and verifies it before anyone
hands it over.

This file is kept in the sp-tools repo at `tools/checklist/SKILL.md`, beside the code it drives.
When the two disagree, the code and `tools/checklist/README.md` win. Tell Jeffrey so this file
gets fixed.

## Find the tools first

Everything runs from the **sp-tools repo**, `tools/checklist/`. Don't use the old toolkit in the
personal Dropbox (`Claude/Production Checklist Workflow`). It's retired, its rates are out of
date, and it writes no estimate records.

### Connect the folders: first thing, every run

A checklist needs three folders. Folder grants last only for the session, so **request them at
the start of every run, before anything else**. Jeffrey has said to just ask: don't explain or ask
whether to, go straight to the request.

1. **Check what's already connected.** Request only what's missing.
2. **Request each missing folder** with the session's folder-access tool (the one that asks
   Jeffrey to grant a folder). Pass the expected path below so he only has to approve it. Do them
   in this order, because the first one tells you where the second is:
   1. **The sp-tools repo.** A plain local folder named `sp-tools`: in the home folder or
      `~/code` on the Mac, `C:\code\sp-tools` on the PC. Never inside Dropbox. Its `.env` holds the
      Innergy key and `SP_CONFIG_DIR`.
   2. **`sp-tools-config`**, SP's shared drive in Google Drive. Take the exact path from
      `SP_CONFIG_DIR` in the repo's `.env`. It holds the signed-off rates (`assumptions.yaml`), the
      checklist template and people list (`checklist/`), example intakes (`checklist/examples/`),
      and the estimate records (`estimating/records/`).
   3. **`SP PROJECTS/ACTIVE JOBS`** in the work (STUDIO PRACTICE) Dropbox: `SP_JOBS_DIR` in `.env`
      if it's set; otherwise `~/Library/CloudStorage/Dropbox-STUDIOPRACTICE/SP PROJECTS/ACTIVE JOBS`
      on the Mac, `%USERPROFILE%\STUDIO PRACTICE Dropbox\SP PROJECTS\ACTIVE JOBS` on the PC. That's
      where the RECSETs are, and where the sheet goes (`04_PRODUCTION`).
3. **If a request is declined, or the path isn't there,** ask Jeffrey to pick the folder himself
   with **Add folder**. Don't fall back to the old personal-Dropbox toolkit, copied files or
   typed-in rates. Without ACTIVE JOBS you can still build the sheet and send it with
   `SendUserFile` (see "Deliver").

If a connected folder shows up at a different path in this session than the one `.env` names,
point the tools at it before running anything: `SP_CONFIG_DIR=<path to sp-tools-config>` and
`SP_JOBS_DIR=<path to ACTIVE JOBS>`. An environment variable wins over `.env`. The tools fail
loudly if anything is missing.

Install once per session if needed: `pip install -r tools/checklist/requirements.txt`. The QR
check uses `pyzbar`, or OpenCV where zbar won't load (the Mac, this session). Both are listed.

    cd tools/checklist
    python find_recset.py P-26-1007-004p        # which RECSET and output folder it would use
    python make_checklist.py P-26-1007-004p --recset RECSET.pdf --model "<working model>.3dm" \
        --intake intake.json --out "<job>/04_PRODUCTION"

The generator never overwrites. If the job already has a checklist for that WO, the new one is
`... (2).pdf`, with a warning. It prints a JSON result. Read `warnings`, `qr_verified`,
`price_check`, `overflowing_fields` and `estimate_record` from it every time.

Save each job's intake file to `sp-tools-config/checklist/examples/` as `intake_<fixture>.json`.

## What to ask for

Innergy has the work order, project, PM, due date and price. Everything else comes from the
drawing or from the PM:

- **RECSET shop drawing PDF.** `find_recset.py` usually finds it from the WO number. It gives the
  materials, hardware, finishes and drafter.
- **VIF:** who verified in field. Defaults to the PM.
- **Engineering sign off:** varies by fixture. Always ask.
- **CNC blank sizes:** can't be read off a drawing. Defaults to NONE.
- **Hours:** from a take-off (below), or typed by the PM as `est_cnc` / `est_fab` / `est_fin`.

Don't block on a question the drawing answers.

### One drawing set, several WOs

Sometimes one assembly is drawn as one set but split across WOs in Innergy (1517 109: the office
shelving is 021p and the condenser cover below the window is 009p). Ask Jeffrey how the shop will
track it. When it's tracked as one unit (his call on 109, 2026-12-11):

- **One sheet, on the WO the shop tracks it under.** All four QR codes come from that WO. The
  other WO carries drafting only.
- **The sheet covers the whole set:** materials, hardware and take-off for every assembly on it.
- **Name both on the header** with `wo_label` in the intake, e.g.
  `"[109 OFFICE SHELVING] + CONDENSER COVER (009p)"`. The filename and codes still come from the
  Innergy WO.
- **The price check reads only that WO's price.** Also run `estimate.py --price` on the combined
  price and give Jeffrey both.

A RECSET with no text layer (a flattened image, like the 109 REC SET) gives the tool nothing: no
drafter, hardware or finishes, and a "No FINISHES legend" warning. Render it, read it yourself and
fill the intake by hand.

## Hours

**Never print Innergy planned hours on a sheet.** They're made up (owner decision 2026-11-10).
With no take-off and no typed hours, the sheet is left blank and the tool warns.

### From a take-off, at the signed-off rates

The rates live in SP's `assumptions.yaml` (`estimating.fab_rates` by build type,
`showpiece_multiplier`, `cnc_formula`, `finish_primer_rate`). `estimate.py` reads them there, so
every PM uses the same numbers. **Don't quote rates from memory or from this file.** They change,
and only `assumptions.yaml` is current. The basis is in
`sp-tools-config/estimating/shop-hours-basis.md`.

Put the take-off in the intake as a `takeoff` block (format at the top of `estimate.py`):

- **Elevations:** sq ft of the drawn face per run, each with a build type (`cased_cnc`,
  `cased_hand`, `dressing_shelving`, `dressing_drawers`, `shelf_tower`, `rod_and_liner`,
  `door_panel`). Mark glass, muntins, wine racks and milled trim as `showpiece`. Classify each
  run by what's behind it, not by the fixture name. Wall runs count one face; freestanding islands
  count all four, and an island is usually its own WO.
- **Part count** for CNC: `--model` counts it off the Rhino working model, with the duplicate copy
  removed.
- **Primed area** for finishing, by finish scope.

**Never take a dimension off a drawing's scale.** Each view on a sheet can have its own scale.
Measure runs from the model (`elevations.py`), or use printed dimension strings only. L/U runs and
islands still need a hand measurement.

**Check the model's copies before trusting `--model`.** `measure.py` drops one duplicate copy. Some
working models carry three (109: the assembly in place, a copy beside it, and an exploded copy),
and the count comes out high (119 against 87 real). Cluster the parts by position, count the copy
sitting in the room, and put it in the take-off as `part_count`. The intake value wins, with a
warning. `elevations.py` flags any run deeper than a wall run as an L/U run or island. A shallow
wall run with a deep box at the bottom (a radiator or condenser cover) trips it too. Use the
printed dimensions for those.

`python estimate.py --takeoff intake.json --name "<WO name>" --price <WO price>` prices a take-off
without making a sheet, and runs the price check.

### The price check

The tool compares the sheet's shop hours (CNC + FAB + FIN) with what finished residential WOs at
the same price took: `estimating.hours_from_price` in `assumptions.yaml`, refitted from
`npm run lookback`. It prints a line like:

    Price check: $46,925 WO. Finished WOs at this price typically took about 390 shop hours
    (half between 203 and 686). This checklist: 116 h.

When the sheet is below that range, lower than 3 in 4 finished WOs at that price, it warns at the
top of `warnings`. What to do:

- **It's a check, not an estimate.** Never put the curve's hours on the sheet. Any one WO can land
  far from it.
- **Tell Jeffrey in chat** with the three numbers (sheet, typical, range), and look at the take-off
  for what it missed: a run not measured, the wrong build type, finishing or CNC left out.
- **Leave it alone** when the WO is priced oddly: placeholders, a price carried on another WO, or
  a change order not yet on the WO. The tool skips WOs under the minimum price. Above the fitted
  range (the largest WOs) the curve runs high and it doesn't warn.

The record of the check goes into the estimate record (`price_check`).

### Estimate records

Every sheet with hours writes a record: `... - Estimate.json` beside the checklist, and
`sp-tools-config/estimating/records/<WO>.json`. `npm run calibrate` and `npm run lookback` compare
these with timesheet actuals once the WO is finished. That's how the rates get better, so make
sure the record was written (`estimate_record` in the result). A sheet with typed hours writes one
too, but it never replaces a record already in SP's folder.

## The QR codes

One verified code per page is the whole point. Hand-built sheets carried duplicated codes, so
hours landed on the wrong labor line for years.

    page 1  `#projectWorkOrder;{wo_id}`
    page 2  `#laborItem;{labor_id};projectWorkOrder;{wo_id}`   002 - CNC
    page 3  same form                                          003 - FABRICATION: Wood Shop
    page 4  same form                                          004 - Finishing

The backticks are part of the payload. The generator scans every page back after writing.
`qr_verified: false` means **don't issue the sheet**. If the WO is missing one of the 002 / 003 /
004 labor lines in Innergy, tell Jeffrey so he can add it. The code still works, but those hours
have no budget line.

## House conventions

- People are `First L.` everywhere. Initials go through `people` in SP's `checklist/settings.json`.
- `NONE`, never NA or N/A.
- Filename: `{ProjectName} - {WOName} - {WONumber} - Production Checklist.pdf`, in the job's
  `04_PRODUCTION`. **Never rename an existing issued sheet.**
- The shop page notes block is for the labor teams. The tool may add one `BASIS:` line for the
  take-off. PM flags don't belong there.

## Flag, don't paper over

The drawing, the model and the scope routinely disagree. **Flag these to Jeffrey in chat; don't
put them on the sheet.** If something would help the floor, ask Jeffrey before adding it to the
notes.

- The price check warning
- Hardware in the scope that's missing from the schedule (hinges, pulls, flip-ups, trash liners,
  catches)
- Parts longer than the stock the schedule calls for
- Sheet goods in the schedule that aren't in the model, and the reverse
- Lumber quantities with no unit
- Finish callouts that contradict each other, or a finish still TBD or RFI
- A model saved after its RECSET (the `.3dm.rhl` lock file names who saved it last), or a WO still
  at `01 - Drafting` with its RECSET in internal review
- A missing labor line on the WO

## Verify before handing it over

1. Four pages.
2. `qr_verified` is true.
3. `overflowing_fields` is empty.
4. Read the field values back and look at page 3.
5. The estimate record was written, and any price check warning was raised with Jeffrey.

## Deliver

Write the PDF into the job's `04_PRODUCTION` folder. That needs `ACTIVE JOBS` connected; one grant
covers every job. The Dropbox connector can't create a PDF. Without a connected folder, send the
file with `SendUserFile` and give the exact destination path, rather than implying it was saved.

**Remaking a sheet.** The generator never overwrites, so a remake lands as `... (2).pdf` with its
own `... (2) - Estimate.json`. Ask Jeffrey before deleting the superseded sheet. Deleting needs the
session's delete permission on ACTIVE JOBS. Don't rename the new one to drop the `(2)`: it's an
issued sheet and its estimate record carries the same name.
