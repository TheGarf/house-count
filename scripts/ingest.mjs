/* Merges what the auto-collector in your browser uploaded (data/inbox/*.json) into the venue
   files, then deletes the uploads. Same checks the old /api/ingest made. */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { mergeSnapshot, DATA_DIR } from '../lib/store.mjs';
import { browserVenues } from '../lib/venues.mjs';

const ALLOWED = new Set(browserVenues().map((v) => v.id));
const num = (x) => (Number.isFinite(x) ? x : null);
const PAGE_HOST = Object.fromEntries(browserVenues().map((v) => [v.id, new URL(v.page).host]));
function okUrl(u, id) {
  if (typeof u !== 'string') return false;
  try {
    const h = new URL(u);
    return h.protocol === 'https:' && (h.host === PAGE_HOST[id] || /^(www\.ticketsource\.com|[a-z0-9-]+\.ticketsolve\.com|www\.telecharge\.com)$/.test(h.host));
  } catch { return false; }
}
const str = (x, n) => (x == null ? null : String(x).slice(0, n));
const clean = (perfs) => perfs.map((p) => ({
  key: str(p.key, 100), title: str(p.title, 300), start: str(p.start, 16),
  url: okUrl(p.url, p.__venue) ? p.url : null,
  sections: Array.isArray(p.sections) ? p.sections.slice(0, 12).map((x) => ({ name: str(x.name, 60), capacity: num(x.capacity), sold: num(x.sold) })) : undefined,
  genre: str(p.genre, 60), onSale: !!p.onSale, room: p.room ? str(p.room, 80) : undefined,
  lowest: Number.isFinite(p.lowest) && p.lowest > 0 && p.lowest < 10000 ? p.lowest : undefined,
  image: typeof p.image === 'string' && /^https:\/\//.test(p.image) ? p.image.slice(0, 500) : undefined,
  price: Number.isFinite(p.price) && p.price > 0 && p.price < 1000 ? p.price : undefined,
  eventRef: p.eventRef ? str(p.eventRef, 40) : undefined,
  areas: Array.isArray(p.areas) ? p.areas.slice(0, 12).map((x) => ({ name: str(x.name, 60), capacity: num(x.capacity), sold: num(x.sold), price: num(x.price) })) : undefined,
  capacity: num(p.capacity), available: num(p.available), sold: num(p.sold), band: str(p.band, 40),
  withheld: Number.isFinite(p.withheld) && p.withheld >= 0 ? p.withheld : undefined,
})).filter((p) => p.key && p.start && p.title);

const dir = path.join(DATA_DIR, 'inbox');
let files = [];
try { files = (await fs.readdir(dir)).filter((f) => f.endsWith('.json')).sort(); } catch {}
if (!files.length) console.log('Nothing uploaded from the browser since the last run.');
for (const f of files) {
  const full = path.join(dir, f);
  try {
    const body = JSON.parse(await fs.readFile(full, 'utf8'));
    const at = typeof body.at === 'string' && !Number.isNaN(Date.parse(body.at)) && Date.parse(body.at) <= Date.now() + 6e5
      ? new Date(body.at).toISOString() : new Date().toISOString();
    for (const [id, perfs] of Object.entries(body.venues || {})) {
      if (!ALLOWED.has(id) || !Array.isArray(perfs) || perfs.length > 10000) { console.log(`${f}: skipped ${id}`); continue; }
      const r = await mergeSnapshot(id, at, clean(perfs.map((p) => ({ ...p, __venue: id }))), { complete: true });
      console.log(`${f}: ${id}, ${perfs.length} performances (${r.changed} changed)`);
    }
  } catch (e) {
    console.log(`${f}: couldn't read (${e.message}); removed`);
  }
  await fs.rm(full, { force: true });
}
