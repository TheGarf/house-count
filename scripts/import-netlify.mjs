/* One-off: load the complete copy downloaded from the old Netlify site
   (Download → "complete copy", house-count-full-YYYY-MM-DD.json) into data/.
   node scripts/import-netlify.mjs path/to/house-count-full.json */
import { promises as fs } from 'node:fs';
import { saveVenue, loadVenue } from '../lib/store.mjs';
import { venueById } from '../lib/venues.mjs';

const file = process.argv[2];
if (!file) { console.error('Usage: node scripts/import-netlify.mjs house-count-full.json'); process.exit(1); }
const a = JSON.parse(await fs.readFile(file, 'utf8'));
for (const v of a.venues || []) {
  if (!venueById[v.id]) { console.log(`skipped ${v.id}: not tracked any more`); continue; }
  const d = v.data || { venue: v.id, performances: {}, weekly: v.weekly, weeklyGross: v.weeklyGross, weeklyShows: v.weeklyShows, history: v.history };
  const now = await loadVenue(v.id);
  /* Keep anything already gathered here that the old site didn't have. */
  for (const k of ['weekly', 'weeklyGross']) for (const [wk, n] of Object.entries(now[k] || {})) if (!(wk in (d[k] ||= {}))) d[k][wk] = n;
  d.history = { ...(now.history || {}), ...(d.history || {}) };
  d.performances = { ...(now.performances || {}), ...(d.performances || {}) };
  await saveVenue(v.id, d);
  console.log(`${v.id}: ${Object.keys(d.performances).length} performances, ${Object.keys(d.weekly || {}).length} weeks, ${Object.keys(d.history || {}).length} finished runs`);
}
