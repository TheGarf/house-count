import { get, mapLimit, NOT_A_SHOW } from '../http.mjs';

/* Spektrix's public web API needs no key. Listing comes from /events plus each event's
   /instances (the venue-wide /instances list can take over 30 seconds for large clients),
   then one /status call per performance gives capacity and seats available, and each
   performance's price list gives a typical full price for the revenue estimate.
   includeChildPlans=true is needed for venues whose seating plan is split into areas. */

const MIN_CAPACITY = 30; // drops workshops, rehearsal-room classes and similar
const FILM = /\((U|PG|12A?|15|18)\)\s*$/; // film screenings at venues that also run a cinema

const base = (v) => `https://${v.host || 'system.spektrix.com'}/${v.client}/api/v3`;

function genreOf(ev) {
  if (ev.attribute_Genre) return ev.attribute_Genre;
  const hit = Object.keys(ev).find((k) => k.startsWith('attribute_Genre') && ev[k] === true);
  return hit ? hit.replace('attribute_Genre', '').replace(/([a-z])([A-Z])/g, '$1 $2') : null;
}

const clean = (s) => String(s || '').replace(/^"|"$/g, '').replace(/\s+/g, ' ').trim();

/* The fast read, for venues tracked nationally. Listing returns one item per show; reading an
   item calls /events/{id}/availability, which gives every performance with its capacity and seats
   available, plus one price list for the typical price: two requests a show instead of one per
   performance, and resumable between slices like any other read. */
function listFast(v, events) {
  return events.map((e) => ({
    key: 'ev:' + e.id, expand: true, needsStatus: true, eventId: e.id, title: clean(e.name), genre: genreOf(e),
    url: e.webUrl || v.site, onSale: !!e.isOnSale, image: e.imageUrl || e.thumbnailUrl || undefined,
  }));
}

async function readShow(v, item) {
  const now = new Date().toISOString();
  const a = await get(`${base(v)}/events/${item.eventId}/availability`);
  const rows = (a.data || []).filter((i) => i.startUtc && i.startUtc >= now && i.capacity >= MIN_CAPACITY);
  let room;
  if (rows.length && (v.roomInclude || v.roomExclude)) {
    /* A show plays one room: check it once, from its first performance. */
    room = clean((await get(`${base(v)}/instances/${rows[0].eventInstanceId}/status?includeChildPlans=true`)).name);
    if ((v.roomInclude && !v.roomInclude.test(room)) || (v.roomExclude && v.roomExclude.test(room))) return { perfs: [] };
  }
  let price;
  if (rows.length) { try { price = typicalPrice(await get(`${base(v)}/instances/${rows[0].eventInstanceId}/price-list`)) ?? undefined; } catch {} }
  return {
    perfs: rows.map((i) => {
      const available = (i.availability || []).filter((x) => /^available$/i.test(x.status)).reduce((s, x) => s + (x.count || 0), 0);
      return {
        key: i.eventInstanceId, title: item.title, start: String(i.start).slice(0, 16), genre: item.genre, room,
        url: item.url, onSale: item.onSale, image: item.image, price,
        capacity: i.capacity, available, sold: i.capacity - available, band: available === 0 ? 'Sold Out' : null,
      };
    }),
  };
}

export async function list(v, deadline) {
  const now = new Date().toISOString();
  const events = (await get(`${base(v)}/events`, { timeout: 20000 }))
    .filter((e) => (e.lastInstanceDateTimeUtc || '') > now && !NOT_A_SHOW.test(e.name || '') && !FILM.test(clean(e.name)));

  if (v.fast) return listFast(v, events);
  const results = await mapLimit(events, 6, (e) => get(`${base(v)}/events/${e.id}/instances`), deadline);
  if (Array.from(results).some((r) => r === undefined)) throw new Error('Ran out of time listing performances; will retry');

  const perfs = [];
  const priceLists = new Map(); // price list id -> an instance that uses it
  events.forEach((e, n) => {
    const r = results[n];
    if (!r.ok) return;
    /* The run's other performances: seats held at every one of them aren't sales. */
    const siblings = r.value.filter((i) => !i.cancelled && i.startUtc && i.startUtc >= now).map((i) => i.id);
    for (const i of r.value) {
      if (i.cancelled || !i.startUtc || i.startUtc < now) continue;
      const pl = i.priceList?.id || null;
      if (pl && !priceLists.has(pl)) priceLists.set(pl, i.id);
      perfs.push({
        key: i.id, title: clean(e.name), start: i.start.slice(0, 16),
        genre: genreOf(e), url: e.webUrl || v.site, onSale: !!i.isOnSale, needsStatus: true,
        image: e.imageUrl || e.thumbnailUrl || undefined, priceList: pl,
        ...(v.holdBack ? { planId: i.planId || null, siblings } : {}),
      });
    }
  });

  /* Price lists are shared between performances, so fetch each one once. */
  const ids = [...priceLists.keys()];
  const lists = await mapLimit(ids, 6, (pl) => get(`${base(v)}/instances/${priceLists.get(pl)}/price-list`), deadline);
  if (Array.from(lists).some((r) => r === undefined)) throw new Error('Ran out of time listing performances; will retry');
  const typical = new Map(ids.map((pl, n) => [pl, lists[n].ok ? typicalPrice(lists[n].value) : null]));
  for (const p of perfs) { p.price = typical.get(p.priceList) ?? undefined; delete p.priceList; }
  return perfs;
}

/* Spektrix doesn't say how many seats are in each price band, so take the middle of the
   bands' standard prices (the price each band offers by default, ignoring concessions). */
export function typicalPrice(pl) {
  const prices = pl?.prices || [];
  let amounts = prices.filter((x) => x.isBandDefault && x.amount > 0).map((x) => x.amount);
  if (!amounts.length) amounts = prices.filter((x) => x.amount > 0).map((x) => x.amount);
  if (!amounts.length) return null;
  amounts.sort((a, b) => a - b);
  const m = Math.floor(amounts.length / 2);
  return amounts.length % 2 ? amounts[m] : (amounts[m - 1] + amounts[m]) / 2;
}

export async function status(v, p) {
  if (p.expand) return readShow(v, p);
  const s = await get(`${base(v)}/instances/${p.key}/status?includeChildPlans=true`);
  const room = clean(s.name);
  if (v.roomInclude && !v.roomInclude.test(room)) return { skip: true };
  if (v.roomExclude && v.roomExclude.test(room)) return { skip: true };
  if (!Number.isFinite(s.capacity) || s.capacity < MIN_CAPACITY) return { skip: true };
  const available = Math.max(0, s.available ?? 0);
  const out = {
    room, capacity: s.capacity, available,
    sold: s.capacity - available, // includes seats the box office is holding
    band: available === 0 ? 'Sold Out' : null,
  };
  if (v.holdBack) {
    try {
      const h = await heldBack(v, p);
      if (h && h.capacity >= MIN_CAPACITY) {
        Object.assign(out, { capacity: h.capacity, available: h.available, sold: h.capacity - h.available, withheld: h.withheld,
          band: h.available === 0 ? 'Sold Out' : null });
      } else out.withheld = 0; // checked: no seat map (unreserved) or a smaller room
    } catch (e) {
      out.houseError = String(e.message || e).slice(0, 120); // reported in the Venues table; plain totals kept meanwhile
    }
  }
  return out;
}

/* Seat-by-seat availability from the public API's /status/detail: one line per status,
   "status:priceBand:seatId,seatId,…". Web callers see A (available), B (in basket),
   W/X (wheelchair/locked but available) and U (unavailable: sold, held or not released,
   which Spektrix doesn't distinguish publicly). The plan (cached per plan) gives each seat's row. */
const plans = new Map();
async function planOf(v, p) {
  const pk = p.planId || p.key;
  if (!plans.has(pk)) {
    const seatsOf = (pl) => (pl?.seats || []).concat(...(pl?.areas || []).map(seatsOf)); // group plans nest areas
    plans.set(pk, get(`${base(v)}/instances/${p.key}/plan`).then((pl) => {
      const seats = seatsOf(pl);
      const rowOf = Object.fromEntries(seats.map((s) => [String(s.id), s.row]));
      /* Rows front to back: the stage is at the bottom of the plan, so the largest y is the front. */
      const ys = {};
      for (const s of seats) (ys[s.row] ||= []).push(s.y ?? 0);
      const order = Object.keys(ys).sort((a, b) => avg(ys[b]) - avg(ys[a]));
      return { rowOf, order };
    }).catch((e) => { plans.delete(pk); throw e; }));
  }
  return plans.get(pk);
}
const avg = (a) => a.reduce((x, y) => x + y, 0) / (a.length || 1);

export function parseStatusDetail(text) {
  const seats = [];
  for (const line of String(text).split(/\r?\n/)) {
    const [st, , ids] = line.trim().split(':');
    if (!ids || st === 'I') continue; // I lists info labels on seats already listed, not more seats
    const free = st !== 'U';
    for (const id of ids.split(',')) if (id) seats.push({ id: id.trim(), free });
  }
  return seats;
}

/* The booking page's seat map, used only if /status/detail ever fails. */
export function parseSeatData(html) {
  const m = html.match(/"seatData":"([^"]*)"/);
  if (!m) return null;
  return m[1].split(';').filter(Boolean).map((x) => {
    const f = x.split('|');
    return { id: f[0], free: f[4] !== 'ccc' && !/^Unavailable$/i.test(f[11] || '') };
  });
}

export function rowStats(seats, rowOf) {
  const per = {};
  for (const s of seats) {
    const r = rowOf[s.id] ?? '?';
    const x = (per[r] ||= { cap: 0, free: 0 });
    x.cap++; if (s.free) x.free++;
  }
  return per;
}

/* Two kinds of seat that Spektrix reports as unavailable but nobody has bought:
   1. The unreleased block at the back: walking forward from row S, rows with nothing on sale,
      until a row with seats on sale. Tail rows behind it (T, U) don't stop the walk, and their
      unavailable seats go with the block.
   2. Rows held for the whole run: nothing on sale at any performance of a run of two or more,
      while the row in front of it has seats on sale at every one (a sound desk, cameras, a band).
      Rows sell front to back, so a sold-out row behind unsold ones, night after night, is a hold.
   Their unavailable seats are left out of the house; seats on sale in them still count. */
export function trueHouse(per, { rows, tail = [] }, { order = [], runRows = [] } = {}) {
  const capacity = Object.values(per).reduce((s, x) => s + x.cap, 0);
  const available = Object.values(per).reduce((s, x) => s + x.free, 0);
  const out = new Set();
  const block = [];
  for (let i = rows.length - 1; i >= 0; i--) {
    const x = per[rows[i]];
    if (!x) continue;
    if (x.free > 0) break;
    block.push(rows[i]);
  }
  if (block.length) for (const r of block.concat(tail)) out.add(r);
  if (runRows.length >= 2) {
    for (let i = 1; i < order.length; i++) {
      const r = order[i], front = order[i - 1];
      if (out.has(r) || tail.includes(r) || rows.includes(r)) continue;
      if (runRows.every((pr) => pr[r] && pr[r].free === 0 && pr[front] && pr[front].free > 0)) out.add(r);
    }
  }
  let withheld = 0;
  for (const r of out) { const x = per[r]; if (x) withheld += x.cap - x.free; }
  return { capacity: capacity - withheld, available, withheld, heldRows: [...out] };
}

/* Seat-by-seat status for one performance, shared between the performances of a run while a
   pass is going (each performance needs its siblings' rows). */
const details = new Map();
function detailOf(v, key) {
  const hit = details.get(key);
  if (hit && Date.now() - hit.at < 10 * 60e3) return hit.p;
  const p = get(`${base(v)}/instances/${key}/status/detail?includeChildPlans=true`, { type: 'text' }).then(parseStatusDetail);
  p.catch(() => details.delete(key));
  details.set(key, { at: Date.now(), p });
  return p;
}

async function heldBack(v, p) {
  const plan = await planOf(v, p);
  let seats;
  try {
    seats = await detailOf(v, p.key);
  } catch (e) {
    const num = String(p.key).match(/^\d+/)?.[0];
    const html = await get(`https://${v.host}/${v.client}/website/ChooseSeats.aspx?EventInstanceId=${num}`, { type: 'html' }).catch(() => { throw e; });
    seats = parseSeatData(html) || [];
  }
  if (!seats.length) {
    if (Object.keys(plan.rowOf).length >= (v.holdBack.minSeats || 1)) throw new Error('seat detail came back empty');
    return null; // unreserved seating: no map
  }
  if (seats.length < (v.holdBack.minSeats || 0)) return null; // a smaller room with its own layout
  const per = rowStats(seats, plan.rowOf);
  let runRows = [];
  const sibs = (p.siblings || []).filter((k) => k !== p.key);
  if (sibs.length) {
    const others = await Promise.all(sibs.map((k) => detailOf(v, k).then((s) => rowStats(s, plan.rowOf)).catch(() => null)));
    if (others.every(Boolean)) runRows = [per, ...others];
  }
  return trueHouse(per, v.holdBack, { order: plan.order, runRows });
}
