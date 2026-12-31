import { store, mergeSnapshot } from './store.mjs';
import { serverVenues, browserVenues, label } from './venues.mjs';
import { mapLimit } from './http.mjs';
import { artworkDue, resolveArtwork } from './artwork.mjs';
import * as spektrix from './platforms/spektrix.mjs';

/* Works through every server-readable venue in time-boxed slices. A venue's pass is:
   build its performance list (kept for LIST_TTL), then fetch each performance's figures,
   saving progress after every slice so the next run carries on where this one stopped.
   Called by the scheduled function and by the dashboard whenever someone opens it. */

const PLATFORMS = { spektrix };
const CONCURRENCY = { spektrix: 6 };
export const REFRESH_EVERY_MIN = 30;  // due once its last full pass is this old: every scheduled or manual run finds it due
const VENUES_AT_ONCE = 4;
const LIST_TTL_MIN = 6 * 60;           // how long a performance list is reused
const ERROR_BACKOFF_MIN = 20;
const LIST_VERSION = 6;               // bump when list() starts returning new fields

const PASS_VERSION = 3;               // bump to re-read every venue straight after a deploy
const minutesSince = (iso) => (iso ? (Date.now() - Date.parse(iso)) / 6e4 : Infinity);

async function loadState(id) {
  return (await store().get(`state/${id}.json`, { type: 'json' })) || { cursor: 0, list: null };
}
const saveState = (id, st) => store().setJSON(`state/${id}.json`, st);

/* One small blob with every venue's schedule and status, so choosing what's due and answering
   the dashboard doesn't mean opening 160-odd state blobs. Rebuilt from them if it's missing. */
const INDEX_FIELDS = ['lastCompleteAt', 'lastErrorAt', 'lastError', 'warning', 'passVersion', 'cursor', 'total'];
const entryOf = (st) => Object.fromEntries(INDEX_FIELDS.map((k) => [k, st[k] ?? null]));
async function loadIndex() {
  let idx = await store().get('state/index.json', { type: 'json' });
  if (!idx) {
    idx = {};
    const all = await Promise.all(serverVenues().map(async (v) => [v.id, await store().get(`state/${v.id}.json`, { type: 'json' })]));
    for (const [id, st] of all) if (st) idx[id] = entryOf(st);
    await store().setJSON('state/index.json', idx);
  }
  return idx;
}

/* Home venues: the hourly ones (Leicestershire and Nottinghamshire). The dashboard's slices only
   read these; the scheduled run works through everything else. */
const isHome = (v) => !v.refreshMin;
const everyMin = (v) => v.refreshMin || REFRESH_EVERY_MIN; // venues outside Leicestershire and Nottinghamshire: daily
function isDue(v, st) {
  if (minutesSince(st.lastErrorAt) < ERROR_BACKOFF_MIN && !(st.cursor > 0)) return false;
  return st.cursor > 0 || st.passVersion !== PASS_VERSION || minutesSince(st.lastCompleteAt) >= everyMin(v);
}
/* How far past due a venue is, as a multiple of its own interval: the most overdue goes first. */
const overdue = (v, st) => minutesSince(st.lastCompleteAt) / everyMin(v);

async function runVenue(v, st, deadline, budgetMs) {
  const mod = PLATFORMS[v.platform];
  const now = () => new Date().toISOString();

  if (!st.list || (st.cursor === 0 && (minutesSince(st.listAt) > LIST_TTL_MIN || st.listVersion !== LIST_VERSION))) {
    /* Big venues take longer to list than a dashboard slice allows; leave those to the scheduled run.
       And don't start a listing this slice can't finish. */
    const shortSlice = budgetMs < 10000; // a dashboard slice
    if (shortSlice && st.listMs && st.listMs > budgetMs * 0.75) return false;
    /* Never let one slow listing lock a venue out for good: a scheduled run tries it whenever
       it has most of its budget left, however long the last attempt took. */
    if (deadline - Date.now() < Math.min(st.listMs || 4000, budgetMs - 3000) + 1000) return false;
    const t0 = Date.now();
    try {
      st.list = await mod.list(v, deadline - 500);
    } catch (e) {
      if (/ran out of time/i.test(e.message)) { st.listMs = Math.max(st.listMs || 0, Date.now() - t0 + 1000); await saveState(v.id, st); }
      throw e;
    }
    Object.assign(st, { listAt: now(), listMs: Date.now() - t0, listVersion: LIST_VERSION, cursor: 0, total: st.list.length });
    await saveState(v.id, st);
  }

  while (st.cursor < st.list.length && Date.now() < deadline - 800) {
    const batch = st.list.slice(st.cursor, st.cursor + 60);
    const results = await mapLimit(batch, CONCURRENCY[v.platform] || 4,
      (p) => (p.needsStatus ? mod.status(v, p) : {}), deadline - 600);
    let done = 0;
    while (done < results.length && results[done] !== undefined) done++;
    if (!done) break;

    const snapshot = [];
    for (let i = 0; i < done; i++) {
      const r = results[i];
      if (!r.ok || r.value.skip) continue;
      const { needsStatus, ref, expand, eventId, siblings, planId, ...meta } = batch[i];
      if (expand) { for (const p of r.value.perfs || []) snapshot.push(p); continue; } // one show, all its performances
      const { houseError, ...value } = r.value;
      if (houseError) { st.passHouseErrors = (st.passHouseErrors || 0) + 1; st.passHouseError = houseError; }
      snapshot.push({ ...meta, ...value });
    }
    st.cursor += done;
    const complete = st.cursor >= st.list.length;
    /* Performances seen this pass, for marking the rest as no longer listed. */
    const expanding = st.list.some((p) => p.expand);
    if (expanding) st.seen = (st.cursor === done ? [] : st.seen || []).concat(snapshot.map((p) => p.key));
    const listed = expanding ? st.seen : st.list.map((p) => p.key);
    await mergeSnapshot(v.id, now(), snapshot, complete ? { complete: true, listedKeys: listed } : {});
    if (complete) delete st.seen;
    if (complete) {
      /* Seats not on sale can only be told apart seat by seat; say so if that failed this pass. */
      st.warning = st.passHouseErrors ? `Unreleased seats not checked for ${st.passHouseErrors} performances (${st.passHouseError}); % sold counts them as sold` : null;
      Object.assign(st, { cursor: 0, lastCompleteAt: now(), passVersion: PASS_VERSION, lastError: null, passHouseErrors: 0, passHouseError: null });
    }
    await saveState(v.id, st);
    if (complete) break;
  }
  return true;
}

export async function run({ budgetMs, homeOnly = false, log = null }) {
  const deadline = Date.now() + budgetMs;
  const lock = await store().get('state/lock.json', { type: 'json' });
  if (lock && lock.until > Date.now()) return { busy: true, ...(await summary({ homeOnly })) };
  await store().setJSON('state/lock.json', { until: deadline + 3000 });

  let progressed = 0;
  try {
    const idx = await loadIndex();
    const states = serverVenues().filter((v) => !homeOnly || isHome(v)).map((v) => ({ v, st: idx[v.id] || { cursor: 0 } }));
    const due = states.filter(({ v, st }) => isDue(v, st))
      /* Loughborough first, then the hourly home venues, then whatever's furthest overdue. */
      .sort((a, b) => (b.v.priority ? 1 : 0) - (a.v.priority ? 1 : 0) || isHome(b.v) - isHome(a.v) || (b.st.cursor > 0) - (a.st.cursor > 0) || (overdue(b.v, b.st) - overdue(a.v, a.st) || 0));

    /* Several venues at once: each has its own files, so they can't trip over each other. */
    try {
      await mapLimit(due, VENUES_AT_ONCE, async ({ v }) => {
        if (Date.now() > deadline - 1500) return;
        const st = await loadState(v.id);
        const t0 = Date.now();
        try {
          if (await runVenue(v, st, deadline, budgetMs) !== false) progressed++;
        } catch (e) {
          const msg = String(e.message || e).slice(0, 200);
          if (/ran out of time/i.test(msg)) progressed++; // partial listing; the next run finishes it
          else Object.assign(st, { lastError: msg, lastErrorAt: new Date().toISOString() });
          await saveState(v.id, st);
        }
        idx[v.id] = entryOf(st);
        if (log) log(`${v.name} (${v.town}): ${st.lastError ? 'failed, ' + st.lastError : (st.total ?? 0) + ' items'} in ${Math.round((Date.now() - t0) / 1000)}s`);
      }, deadline);
    } finally {
      await store().setJSON('state/index.json', idx);
    }

    /* With time to spare, fill in missing artwork from one venue's own website. */
    for (const v of serverVenues().concat(browserVenues())) {
      if (Date.now() > deadline - 4000) break;
      try { if (await artworkDue(v)) { await resolveArtwork(v, deadline); break; } } catch {}
    }
  } finally {
    await store().delete('state/lock.json');
  }
  /* waiting: venues still due that only a longer, scheduled run can handle */
  return { busy: false, stalled: progressed === 0, ...(await summary({ homeOnly })) };
}

export async function summary({ homeOnly = false } = {}) {
  const idx = await loadIndex();
  const venues = serverVenues().map((v) => {
    const st = idx[v.id] || { cursor: 0 };
    return {
      id: v.id, name: label(v), home: isHome(v),
      lastCompleteAt: st.lastCompleteAt || null,
      progress: st.cursor > 0 && st.total ? { done: st.cursor, of: st.total } : null,
      due: isDue(v, st),
      error: st.lastError || null,
      warning: st.warning || null,
    };
  });
  return { venues, remaining: venues.filter((x) => x.due && (!homeOnly || x.home)).length };
}
