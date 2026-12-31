import { promises as fs } from 'node:fs';
import path from 'node:path';
import { runsOf, summariseRun, grossOf, figures, startMs, normTitle } from '../public/shows.js';

/* Blobs:
   venues/<id>.json  { venue, updatedAt, lastCompleteAt,
                       weekly: { 'YYYY-MM-DD': ticketsSold }, weeklyGross: { 'YYYY-MM-DD': £ },
                       weeklyShows: { [normTitle]: { title, genre, w: { week: tickets }, g: { week: £ } } },
                       performances: { [key]: { meta..., points: [[iso, sold, available, capacity, band]] } },
                       history: { [runKey]: finished run summary } }
   state/<id>.json   collector progress (see runner.mjs)
   A point is appended only when a figure changes. Each change in seats sold is also added to
   that week's tallies (tickets and estimated £), and finished runs are written to history;
   both are kept for good after the performances themselves are pruned. */

const KEEP_PAST_DAYS = 45;
const MAX_POINTS = 500;

/* Everything is kept as JSON files under DATA_DIR (the repo's `data` branch, checked out by the
   workflow), with the same small get/set/delete/list surface Netlify Blobs had. */
export const DATA_DIR = path.resolve(process.env.DATA_DIR || 'data');
const fileOf = (key) => path.join(DATA_DIR, key);
const fileStore = {
  async get(key, { type } = {}) {
    try {
      const t = await fs.readFile(fileOf(key), 'utf8');
      return type === 'json' ? JSON.parse(t) : t;
    } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  },
  async set(key, text) {
    await fs.mkdir(path.dirname(fileOf(key)), { recursive: true });
    const tmp = fileOf(key) + '.tmp';
    await fs.writeFile(tmp, text);
    await fs.rename(tmp, fileOf(key));
  },
  setJSON(key, obj) { return this.set(key, JSON.stringify(obj)); },
  async delete(key) { await fs.rm(fileOf(key), { force: true }); },
  async list({ prefix = '' } = {}) {
    const dir = fileOf(prefix.endsWith('/') ? prefix : path.dirname(prefix));
    let names = [];
    try { names = await fs.readdir(dir); } catch {}
    const base = prefix.endsWith('/') ? prefix : path.dirname(prefix) + '/';
    return { blobs: names.filter((n) => !n.endsWith('.tmp')).map((n) => ({ key: base + n })).filter((b) => b.key.startsWith(prefix)) };
  },
};
export function store() { return fileStore; }

/* The site build reads each venue many times (once per menu scope); READ_CACHE keeps one copy. */
const readCache = process.env.READ_CACHE ? new Map() : null;
export async function loadVenue(id) {
  if (readCache?.has(id)) return readCache.get(id);
  const data = await store().get(`venues/${id}.json`, { type: 'json' });
  if (readCache) readCache.set(id, data || { venue: id, updatedAt: null, lastCompleteAt: null, weekly: {}, performances: {} });
  return data || { venue: id, updatedAt: null, lastCompleteAt: null, weekly: {}, performances: {} };
}

export async function saveVenue(id, data) {
  await store().setJSON(`venues/${id}.json`, data);
}

/* Monday of the week containing `iso`, in UK local time, as YYYY-MM-DD. */
export function weekOf(iso) {
  const local = new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Europe/London' }); // YYYY-MM-DD
  const d = new Date(local + 'T12:00:00Z');
  const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}

const META = ['title', 'start', 'url', 'room', 'genre', 'seating', 'sections', 'onSale', 'image', 'price', 'areas', 'eventRef', 'lowest'];

/* The same weekly tallies per show, so the dashboard can split them (local groups or not)
   by whatever the classification is when it's read, not when the sale happened. */
function tallyShow(data, p, wk, delta, unit) {
  const k = normTitle(p.title);
  if (!k) return;
  const x = (data.weeklyShows[k] ||= { title: p.title, w: {}, g: {} });
  if (p.genre) x.genre = p.genre;
  x.w[wk] = (x.w[wk] || 0) + delta;
  if (unit) x.g[wk] = Math.round((x.g[wk] || 0) + delta * unit);
}

/* First run with per-show tallies: rebuild them from the readings still held. */
export function backfillWeeklyShows(data) {
  data.weeklyShows = {};
  for (const p of Object.values(data.performances || {})) {
    let last = null;
    for (const pt of p.points || []) {
      if (pt[1] == null) continue;
      if (last != null && pt[0] && pt[1] !== last) {
        const unit = (pt[1] > 0 ? grossOf(p, { sold: pt[1], capacity: pt[3], available: pt[2] }) / pt[1] : null) || p.price || null;
        tallyShow(data, p, weekOf(pt[0]), pt[1] - last, unit);
      }
      last = pt[1];
    }
  }
}

/* perfs: [{ key, title, start, ..., sold, available, capacity, band }]
   complete: true when this is the venue's full current listing, so anything missing is marked unlisted. */
export async function mergeSnapshot(id, at, perfs, { complete = false, listedKeys = [] } = {}) {
  const data = await loadVenue(id);
  data.weekly ||= {};
  data.weeklyGross ||= {};
  data.history ||= {};
  if (!data.weeklyShows) backfillWeeklyShows(data);
  let changed = 0;
  const seen = new Set(listedKeys);

  for (const p of perfs) {
    if (!p.key || !p.start) continue;
    seen.add(p.key);
    const point = [at, p.sold ?? null, p.available ?? null, p.capacity ?? null, p.band ?? null];
    const meta = { key: p.key, venue: id };
    for (const k of META) if (p[k] !== undefined) meta[k] = p[k];

    const prev = data.performances[p.key];
    /* Sold-out shows often stop listing prices: keep the last known price for each area. */
    if (prev?.areas && meta.areas) {
      const was = Object.fromEntries(prev.areas.map((a) => [a.name, a.price]));
      meta.areas = meta.areas.map((a) => (a.price > 0 || !(was[a.name] > 0) ? a : { ...a, price: was[a.name] }));
    }
    if (!prev) {
      data.performances[p.key] = { ...meta, ...(p.withheld !== undefined ? { withheld: p.withheld } : {}), firstSeen: at, lastSeen: at, listed: true, points: [point] };
      changed++;
      continue;
    }
    /* Seats moving in or out of an unreleased block change the house, not sales. The first time
       a block is found, earlier readings (which counted it as sold) are put on the same basis. */
    const wasWithheld = prev.withheld ?? 0, nowWithheld = p.withheld ?? wasWithheld;
    const firstBlock = prev.withheld === undefined;
    if (firstBlock && nowWithheld > 0) {
      for (const x of prev.points) {
        if (x[1] != null) x[1] = Math.max(0, x[1] - nowWithheld);
        if (x[3] != null) x[3] = Math.max(0, x[3] - nowWithheld);
      }
    }
    Object.assign(prev, meta, { lastSeen: at, listed: true });
    if (p.withheld !== undefined) prev.withheld = p.withheld;
    const last = prev.points[prev.points.length - 1];
    if (last.slice(1).join('|') === point.slice(1).join('|')) continue;

    const lastSold = [...prev.points].reverse().find((x) => x[1] != null)?.[1];
    /* Released seats go on sale without changing sales. Seats leaving the house (a back row
       that sold out and now reads as unreleased) were sales, so add them back. */
    const reclassified = firstBlock ? 0 : Math.max(0, nowWithheld - wasWithheld);
    if (p.sold != null && lastSold != null && p.sold + reclassified !== lastSold) {
      const wk = weekOf(at);
      const delta = p.sold + reclassified - lastSold;
      data.weekly[wk] = (data.weekly[wk] || 0) + delta;
      const unit = unitPrice(prev, p);
      if (unit) data.weeklyGross[wk] = Math.round((data.weeklyGross[wk] || 0) + delta * unit);
      tallyShow(data, prev, wk, delta, unit);
    }
    prev.points.push(point);
    if (prev.points.length > MAX_POINTS) prev.points.splice(1, prev.points.length - MAX_POINTS);
    changed++;
  }

  for (const [key, p] of Object.entries(data.performances)) {
    if (complete && !seen.has(key)) p.listed = false;
  }
  const runEnd = archiveFinishedRuns(data);
  const cutoff = Date.now() - KEEP_PAST_DAYS * 864e5;
  for (const [key, p] of Object.entries(data.performances)) {
    /* A run's performances are dropped together, once its last one is 45 days gone and it is
       safely in the history. Dropping them one by one made a long run reappear in the history
       as a second, shorter run. */
    if ((runEnd.get(key) ?? startMs(p)) < cutoff) delete data.performances[key];
  }

  data.updatedAt = at;
  if (complete) data.lastCompleteAt = at;
  await saveVenue(id, data);
  return { changed, total: Object.keys(data.performances).length };
}

/* £ per seat for a performance: from its area split if it has one, else its typical price. */
function unitPrice(prev, p) {
  const merged = { ...prev, ...p, points: [[null, p.sold, p.available, p.capacity, p.band]] };
  const g = grossOf(merged, { sold: p.sold, capacity: p.capacity, available: p.available });
  return g && p.sold > 0 ? g / p.sold : (merged.price || null);
}

/* Write every run whose last performance has happened to the permanent history, using the
   figures read before each curtain-up. Re-run on every merge so late-arriving snapshots update it,
   but never with fewer performances than the entry already holds. Returns each performance's
   run end, for pruning. */
const GRACE_MS = 2 * 36e5;
function archiveFinishedRuns(data) {
  const now = Date.now();
  const runEnd = new Map();
  for (const run of runsOf(Object.values(data.performances))) {
    const end = startMs(run.perfs[run.perfs.length - 1]);
    run.perfs.forEach((p) => runEnd.set(p.key, end));
    if (end > now - GRACE_MS) continue;
    const s = summariseRun(run, { atCurtain: true });
    if (!s.counted) continue;
    const had = data.history[run.key];
    if (had && had.performances > s.performances) continue;
    const observedFrom = run.perfs.map((p) => p.firstSeen).filter(Boolean).sort()[0] || null;
    data.history[run.key] = {
      key: run.key, venue: run.venue, title: s.title, genre: s.genre, image: s.image,
      first: s.first, last: s.last, performances: s.performances, counted: s.counted, soldOut: s.soldOut,
      capacity: s.capacity, sold: s.sold, pct: s.pct, gross: s.gross,
      // A run first seen after it opened only has figures for the performances tracked.
      partial: !!observedFrom && Date.parse(observedFrom) > startMs(run.perfs[0]),
      perfs: run.perfs.map((p) => { const f = figures(p, { atCurtain: true }); return [p.start, f.capacity, f.sold, grossOf(p, f)]; }),
      curve: salesCurve(run.perfs),
      archivedAt: had?.archivedAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  }
  return runEnd;
}

/* How the run sold: tickets gone across all its performances at the end of each day it was
   tracked (weekly when tracked for more than 26 weeks), so the selling pattern outlives the
   performances themselves. [[YYYY-MM-DD, sold, capacity], ...] */
export function salesCurve(perfs) {
  const days = new Set();
  for (const p of perfs) for (const x of p.points || []) if (x[0] && Date.parse(x[0]) <= startMs(p)) days.add(x[0].slice(0, 10));
  let list = [...days].sort();
  if (list.length > 182) {
    const wk = new Map();
    for (const d of list) wk.set(weekOf(d + 'T12:00:00Z'), d);
    list = [...new Set([...wk.values(), list[list.length - 1]])].sort();
  }
  return list.map((d) => {
    const end = Date.parse(d + 'T23:59:59Z');
    let sold = 0, cap = 0;
    for (const p of perfs) {
      const until = Math.min(end, startMs(p));
      let pt = null;
      for (const x of p.points || []) if (Date.parse(x[0]) <= until && x[1] != null) pt = x;
      if (pt) { sold += Math.max(0, pt[1]); cap += pt[3] || 0; }
    }
    return [d, sold, cap];
  });
}
