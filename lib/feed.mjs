import { loadVenue, backfillWeeklyShows } from './store.mjs';
import { isLocal } from './producers.mjs';
import { VENUES, NOT_TRACKED, label, collectedBy } from './venues.mjs';
import { summary } from './runner.mjs';
import { artworkMap } from './artwork.mjs';
import { normTitle } from '../public/shows.js';
import { NOT_A_SHOW } from './http.mjs';

/* The dashboard feed, for one scope at a time (the venue menu's value: a venue id, "county:X",
   "region:X", or empty for every venue). Every venue is listed, but weekly tallies, performances
   and history come only for the venues in scope, so the page stays small with 160-odd venues.
   "Every venue" sends the weekly tallies for all of them and no show lists. */

export function inScope(v, scope) {
  if (!scope) return true;
  if (scope === 'home') return !!v.home;
  if (scope.startsWith('county:')) return v.county === scope.slice(7);
  if (scope.startsWith('region:')) return v.region === scope.slice(7);
  if (scope.startsWith('country:')) return v.country === scope.slice(8);
  if (scope.startsWith('city:')) return v.city === scope.slice(5);
  return v.id === scope;
}

/* Weekly tallies split into local groups and everything else, using today's classification.
   Weeks from before per-show tallies began have no split; their sales count as professional. */
function splitWeekly(v, d) {
  if (!d.weeklyShows) backfillWeeklyShows(d);
  const w = {}, g = {};
  for (const x of Object.values(d.weeklyShows || {})) {
    if (!isLocal(v, x)) continue;
    for (const [k, n] of Object.entries(x.w)) w[k] = (w[k] || 0) + n;
    for (const [k, n] of Object.entries(x.g)) g[k] = (g[k] || 0) + n;
  }
  const minus = (all, part) => Object.fromEntries(Object.entries(all || {}).map(([k, n]) => [k, n - (part[k] || 0)]));
  return { weeklyLocal: w, weeklyLocalGross: g, weeklyPro: minus(d.weekly, w), weeklyProGross: minus(d.weeklyGross, g) };
}

/* The same feed the dashboard used to fetch from /api/data, written out once per scope by build.mjs. */
export async function feed(scope = '') {
  /* Show lists only for a city, a venue, or a group of up to 40 venues; a whole country
     gets the chart and tables, and asks for a city. */
  const lists = VENUES.filter((v) => inScope(v, scope)).length <= 40;
  const heavy = VENUES.filter((v) => inScope(v, scope) || collectedBy(v) === 'bookmark');
  const [loaded, art, status] = await Promise.all([
    Promise.all(heavy.map((v) => loadVenue(v.id))),
    Promise.all(heavy.map((v) => (lists && inScope(v, scope) ? artworkMap(v.id) : {}))),
    summary(),
  ]);
  const byId = Object.fromEntries(heavy.map((v, i) => [v.id, { d: loaded[i], art: art[i] }]));
  const statusById = Object.fromEntries(status.venues.map((s) => [s.id, s]));

  const venues = VENUES.map((v) => {
    const h = byId[v.id];
    const st = statusById[v.id] || {};
    const base = {
      id: v.id, name: label(v), town: v.town, county: v.county, region: v.region, country: v.country, city: v.city, site: v.site,
      collectedBy: collectedBy(v), page: v.page || null, checksHouse: !!v.holdBack, currency: v.currency || 'GBP',
      updatedAt: h ? (h.d.lastCompleteAt || h.d.updatedAt) : (st.lastCompleteAt || null), home: !!v.home,
      error: st.error || null, warning: st.warning || null, progress: st.progress || null,
      inScope: inScope(v, scope),
    };
    if (!h || !inScope(v, scope)) return base;
    return { ...base, weekly: h.d.weekly || {}, weeklyGross: h.d.weeklyGross || {}, ...splitWeekly(v, h.d) };
  });

  /* Only what the page uses: the last 40 readings of each performance are plenty for its
     sparkline and this week's figures, and keep the feed small. */
  const withArt = (v, a) => (p) => {
    const q = { ...p, local: isLocal(v, p) };
    if (q.points && q.points.length > 40) q.points = [q.points[0], ...q.points.slice(-39)];
    delete q.firstSeen; delete q.lastSeen; delete q.eventRef;
    if (!q.image && a[normTitle(p.title)]) q.image = a[normTitle(p.title)];
    return q;
  };
  const shown = lists ? heavy.filter((v) => inScope(v, scope)) : [];
  /* Add-ons that slipped in before they were filtered, and future performances the venue no
     longer lists (cancelled, or a room no longer tracked), are left out. */
  const keep = (p) => !NOT_A_SHOW.test(p.title || '') && !(p.listed === false && Date.parse(p.start) > Date.now());
  const performances = shown.flatMap((v) => Object.values(byId[v.id].d.performances || {}).filter(keep).map(withArt(v, byId[v.id].art)));
  const history = shown.flatMap((v) => Object.values(byId[v.id].d.history || {}).map(withArt(v, byId[v.id].art)));
  return { scope, lists, venues, performances, history, notTracked: NOT_TRACKED, builtAt: new Date().toISOString() };
}

/* Every scope the dashboard's menu offers. */
export function scopes() {
  const regions = [...new Set(VENUES.map((v) => v.region))];
  const counties = [...new Set(VENUES.filter((v) => v.county !== v.region).map((v) => v.county))];
  return ['', 'home', ...regions.map((r) => 'region:' + r), ...counties.map((c) => 'county:' + c), ...VENUES.map((v) => v.id)];
}
/* The file a scope is written to (the dashboard works out the same name). */
export const scopeFile = (scope) => (scope || 'all').toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.json';
