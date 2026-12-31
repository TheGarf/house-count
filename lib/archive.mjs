import { loadVenue } from './store.mjs';
import { VENUES, label } from './venues.mjs';

/* The permanent record, gathered from every venue: weekly tallies, per-show weekly tallies and
   every finished run. With full=true, the current performances (and their readings) too, which
   is everything needed to rebuild the site's data from scratch. */
export async function gather({ full = false } = {}) {
  const loaded = await Promise.all(VENUES.map((v) => loadVenue(v.id)));
  return {
    exportedAt: new Date().toISOString(),
    venues: VENUES.map((v, i) => {
      const d = loaded[i];
      const out = {
        id: v.id, name: label(v), town: v.town, city: v.city, country: v.country,
        weekly: d.weekly || {}, weeklyGross: d.weeklyGross || {}, weeklyShows: d.weeklyShows || {}, history: d.history || {},
      };
      if (full) out.data = d;
      return d.updatedAt || Object.keys(out.weekly).length || Object.keys(out.history).length ? out : null;
    }).filter(Boolean),
  };
}


const q = (x) => (x == null ? '' : /[",\n]/.test(String(x)) ? `"${String(x).replace(/"/g, '""')}"` : String(x));
export const csv = (rows) => rows.map((r) => r.map(q).join(',')).join('\n') + '\n';

export function historyCsv(a) {
  const rows = [['Venue', 'Town', 'Show', 'First', 'Last', 'Performances', 'Counted', 'Capacity', 'Sold', '% sold', 'Est. gross', 'Sold out perfs', 'Tracked from opening']];
  for (const v of a.venues) for (const h of Object.values(v.history).sort((x, y) => x.first.localeCompare(y.first))) {
    rows.push([v.name, v.town, h.title, h.first, h.last, h.performances, h.counted, h.capacity, h.sold, h.pct == null ? '' : Math.round(h.pct * 1000) / 10, h.gross, h.soldOut, h.partial ? 'no' : 'yes']);
  }
  return csv(rows);
}

export function weeklyCsv(a) {
  const rows = [['Venue', 'Town', 'Week beginning', 'Show', 'Tickets', 'Est. gross']];
  for (const v of a.venues) for (const s of Object.values(v.weeklyShows)) for (const [wk, n] of Object.entries(s.w || {}).sort()) {
    rows.push([v.name, v.town, wk, s.title, n, s.g?.[wk] ?? '']);
  }
  return csv(rows);
}
