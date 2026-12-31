/* Builds the static site into site/: the dashboard, one data file per menu scope, the venue list
   the auto-collector needs, the downloads, and the auto-collector itself.
   SITE_URL is where GitHub Pages serves it (the workflow passes it in); GITHUB_REPOSITORY is owner/repo. */
import { promises as fs } from 'node:fs';
import path from 'node:path';
process.env.READ_CACHE = '1';
const { feed, scopes, scopeFile } = await import('../lib/feed.mjs');
const { gather, historyCsv, weeklyCsv } = await import('../lib/archive.mjs');
const { loadVenue } = await import('../lib/store.mjs');
const { browserVenues, label, VENUES } = await import('../lib/venues.mjs');
const { NOT_A_SHOW } = await import('../lib/http.mjs');
const { userscript } = await import('../lib/userscript.mjs');

const OUT = path.resolve('site');
const SITE = (process.env.SITE_URL || 'https://example.github.io/house-count/').replace(/\/?$/, '/');
const REPO = process.env.GITHUB_REPOSITORY || 'owner/house-count';
const t0 = Date.now();

await fs.rm(OUT, { recursive: true, force: true });
await fs.mkdir(path.join(OUT, 'api/data'), { recursive: true });
await fs.mkdir(path.join(OUT, 'api/export'), { recursive: true });
for (const f of await fs.readdir('public')) await fs.copyFile(path.join('public', f), path.join(OUT, f));
await fs.writeFile(path.join(OUT, '.nojekyll'), '');
await fs.writeFile(path.join(OUT, 'config.js'), `window.HC = ${JSON.stringify({
  repo: REPO, site: SITE, workflowUrl: `https://github.com/${REPO}/actions/workflows/house-count.yml`,
})};\n`);

/* One feed file per menu choice. */
let bytes = 0;
for (const s of scopes()) {
  const body = JSON.stringify(await feed(s));
  bytes += body.length;
  await fs.writeFile(path.join(OUT, 'api/data', scopeFile(s)), body);
}

/* What the auto-collector reads before each collection. */
const bv = browserVenues();
const loaded = await Promise.all(bv.map((v) => loadVenue(v.id)));
await fs.writeFile(path.join(OUT, 'api/venues.json'), JSON.stringify({
  notAShow: NOT_A_SHOW.source,
  venues: bv.map((v, i) => ({
    id: v.id, name: label(v), platform: v.platform, page: v.page,
    promoterId: v.promoterId || null, sub: v.sub || null, venueName: v.venueName || null,
    room: v.room || null, countDays: v.countDays || null,
    updatedAt: loaded[i].lastCompleteAt || loaded[i].updatedAt || null,
  })),
  priced: [...new Set(loaded.flatMap((d) => Object.values(d.performances || {})).filter((p) => p.eventRef && p.price > 0).map((p) => p.eventRef))],
}));

/* Downloads. */
const a = await gather({ full: false });
await fs.writeFile(path.join(OUT, 'api/export/archive.json'), JSON.stringify(a));
await fs.writeFile(path.join(OUT, 'api/export/history.csv'), historyCsv(a));
await fs.writeFile(path.join(OUT, 'api/export/weekly.csv'), weeklyCsv(a));
await fs.writeFile(path.join(OUT, 'api/export/full.json'), JSON.stringify(await gather({ full: true })));

/* The auto-collector, with the collector code embedded. */
const collector = await fs.readFile('public/collector.js', 'utf8');
await fs.writeFile(path.join(OUT, 'lts.user.js'), userscript({ site: SITE, repo: REPO, collector }));

console.log(`Built ${scopes().length} feeds (${Math.round(bytes / 1024)} KB) for ${VENUES.length} venues in ${Math.round((Date.now() - t0) / 1000)}s`);
