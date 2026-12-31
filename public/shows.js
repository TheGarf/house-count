/* Shared by the dashboard and the server (which uses it to write the permanent history).
   A run is one show's consecutive performances at one venue: same title, with no more than
   RUN_GAP_DAYS between performances. A show that returns months later is a new run.

   Revenue is an estimate at face value: seats gone in each area × that area's full-price
   ticket, or × a typical full price where the ticketing system doesn't split by area.
   Seats gone include comps, holds and concessions, so it errs high. */

export const RUN_GAP_DAYS = 21;

export function normTitle(t) {
  return String(t || '').toLowerCase()
    .replace(/&amp;/g, '&').replace(/[’'"“”]/g, '')
    .replace(/\(.*?\)/g, ' ')
    .replace(/\b(19|20)\d\d\b/g, ' ')
    .replace(/[^a-z0-9&]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export const startMs = (p) => Date.parse(p.start.length <= 16 ? p.start + ':00' : p.start);

/* The latest figures for a performance, or the last ones read before curtain-up. */
export function figures(p, { atCurtain = false } = {}) {
  const pts = p.points || [];
  let pt = pts[pts.length - 1];
  if (atCurtain) {
    const before = pts.filter((x) => Date.parse(x[0]) <= startMs(p));
    if (before.length) pt = before[before.length - 1];
  }
  if (!pt) return { sold: null, available: null, capacity: null, band: null, at: null };
  return { at: pt[0], sold: pt[1], available: pt[2], capacity: pt[3], band: pt[4] };
}

/* Estimated gross at face value for a performance, using its latest area split if it has one. */
export function grossOf(p, f = figures(p)) {
  if (f.sold == null) return null;
  const areas = (p.areas || []).filter((a) => a.price > 0 && a.capacity > 0);
  if (areas.length && f.capacity) {
    // Scale the stored area split to this snapshot's total, so older snapshots still price sensibly.
    const areaSold = areas.reduce((s, a) => s + Math.max(0, a.sold ?? 0), 0);
    const avg = areaSold > 0
      ? areas.reduce((s, a) => s + Math.max(0, a.sold ?? 0) * a.price, 0) / areaSold
      : areas.reduce((s, a) => s + a.capacity * a.price, 0) / areas.reduce((s, a) => s + a.capacity, 0);
    return Math.round(Math.max(0, f.sold) * avg);
  }
  return p.price > 0 ? Math.round(Math.max(0, f.sold) * p.price) : null;
}

/* Group a venue's performances into runs. */
export function runsOf(perfs) {
  const byTitle = new Map();
  for (const p of perfs) {
    if (!p.points?.length) continue;
    const k = p.venue + '|' + normTitle(p.title);
    (byTitle.get(k) || byTitle.set(k, []).get(k)).push(p);
  }
  const runs = [];
  for (const [k, ps] of byTitle) {
    ps.sort((a, b) => startMs(a) - startMs(b));
    let cur = null;
    for (const p of ps) {
      if (!cur || startMs(p) - startMs(cur.perfs[cur.perfs.length - 1]) > RUN_GAP_DAYS * 864e5) {
        cur = { key: `${k}|${p.start.slice(0, 10)}`, venue: p.venue, title: p.title, perfs: [] };
        runs.push(cur);
      }
      cur.perfs.push(p);
    }
  }
  return runs.map(summariseRun);
}

export function summariseRun(run, { atCurtain = false } = {}) {
  let capacity = 0, sold = 0, gross = 0, grossKnown = 0, counted = 0, soldOut = 0;
  for (const p of run.perfs) {
    const f = figures(p, { atCurtain });
    if (/sold out/i.test(f.band || '') || (f.capacity && f.available === 0)) soldOut++;
    if (f.capacity == null || f.sold == null) continue;
    counted++;
    capacity += f.capacity;
    sold += Math.max(0, f.sold);
    const g = grossOf(p, f);
    if (g != null) { gross += g; grossKnown++; }
  }
  const first = run.perfs[0], last = run.perfs[run.perfs.length - 1];
  return {
    ...run,
    first: first.start, last: last.start,
    image: run.perfs.map((p) => p.image).find(Boolean) || null,
    genre: run.perfs.map((p) => p.genre).find(Boolean) || null,
    performances: run.perfs.length, counted, soldOut,
    capacity, sold,
    pct: capacity ? sold / capacity : null,
    gross: grossKnown ? gross : null,
    grossPartial: grossKnown > 0 && grossKnown < counted,
  };
}
