// Innergy data for the estimating reports (calibrate, lookback): work orders, labor items, timesheets
// and, when asked, PO line items. Live from Innergy, or from a frozen fixture snapshot.
import path from 'node:path';
import { configDir, requireEnv } from './env.mjs';
import { innergyClient } from '../adapters/innergy/client.mjs';
import { readJson } from '../tests/lib/fixture.mjs';
import { monthsThrough } from '../core/index.mjs';

const NOFOLLOW = { followRedirects: false };

/**
 * @param A          loadAssumptions() result (for innergy.timesheets_start)
 * @param snapshot   fixture snapshot name, or falsy for live data
 * @param poLines    also pull PO line items
 * @returns { workOrders, labors, timesheets, poLines?, asOf: 'YYYY-MM-DD', source }
 */
export async function loadEstimatingData(A, { snapshot, poLines = false } = {}) {
  if (snapshot) {
    const dir = path.join(configDir(), 'fixtures', snapshot);
    const m = readJson(path.join(dir, 'innergy-margin.json'));
    return { workOrders: m.workOrders, labors: m.labors, timesheets: m.timesheets, poLines: poLines ? m.poLines : undefined,
      asOf: readJson(path.join(dir, 'meta.json')).today, source: `fixture snapshot ${snapshot}` };
  }
  const api = innergyClient({ apiKey: requireEnv('INNERGY_API_KEY'), baseUrl: process.env.INNERGY_BASE_URL || undefined });
  const json = (r, p) => { if (r.status !== 200) throw new Error(`Innergy ${p} returned ${r.status}`); return JSON.parse(r.text); };
  async function grid(p) {
    let rows = [];
    for (let skip = 0; ; skip += 500) {
      const q = `${p}?take=500&skip=${skip}&requireTotalCount=true`;
      const page = json(await api.get(q, NOFOLLOW), q);
      rows = rows.concat(page.data || []);
      if (!page.data || page.data.length < 500) break;
    }
    return rows;
  }
  const workOrders = await grid('/api/v2-unstable/project-management/work-orders');
  const l = json(await api.get('/api/labors', NOFOLLOW), '/api/labors');
  const paths = monthsThrough(A.values.innergy.timesheets_start, new Date()).map((m) => `/api/timeTracking/${m[0]}/${m[1]}`);
  const timesheets = (await api.getAll(paths, NOFOLLOW)).flatMap((r, i) => [].concat(json(r, paths[i])));
  return { workOrders, labors: l.Items || l, timesheets, poLines: poLines ? await grid('/api/v2-unstable/purchasing/purchase-orders/line-items') : undefined,
    asOf: new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date()), source: `live Innergy, ${new Date().toISOString()}` };
}
