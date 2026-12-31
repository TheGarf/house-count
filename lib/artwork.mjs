import { get, mapLimit } from './http.mjs';
import { store, loadVenue } from './store.mjs';
import { normTitle } from '../public/shows.js';

/* Artwork for shows whose ticketing system doesn't supply an image, taken from the venue's
   own what's-on page: every image is paired with its alt text and the words around it, and a
   show is matched when its title appears there. A WordPress events feed, where a venue has one,
   finds shows that aren't on the first listing page; their event page's main image is used.
   Results are cached per title in artwork/<venue>.json and re-checked twice a day. */

const RECHECK_HOURS = 12;
const CACHE_VERSION = 2; // bump to look everything up again
const BAD = /logo|favicon|icon|sprite|placeholder|header|footer|banner-default|\.svg(\?|$)/i;

const text = (s) => s.replace(/<[^>]+>/g, ' ')
  .replace(/&#8211;|&ndash;|&#8212;|&mdash;/g, '-').replace(/&#8217;|&rsquo;|&#039;|&#39;/g, "'")
  .replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/&#\d+;/g, ' ');

function imageSegments(html, base) {
  const out = [];
  const re = /<img\b[^>]*>/gi;
  let m;
  while ((m = re.exec(html))) {
    const tag = m[0];
    const src = (tag.match(/\b(?:data-lazy-src|data-src|src)=["']([^"']+)["']/i) || [])[1]
      || ((tag.match(/\bsrcset=["']([^"'\s,]+)/i) || [])[1]);
    if (!src || /^data:/.test(src)) continue;
    let url; try { url = new URL(src.replace(/&amp;/g, '&'), base).href; } catch { continue; }
    if (BAD.test(url)) continue;
    const alt = (tag.match(/\balt=["']([^"']*)["']/i) || [])[1] || '';
    out.push({
      url, alt: normTitle(text(alt)),
      after: normTitle(text(html.slice(m.index + tag.length, m.index + tag.length + 1200))),
      before: normTitle(text(html.slice(Math.max(0, m.index - 500), m.index))),
    });
  }
  return out;
}

/* The image described by the title wins; otherwise the image with the title closest after it
   (cards usually put the picture above the name), then closest before it. */
function match(title, segs) {
  const t = normTitle(title);
  if (t.length < 3) return null;
  let best = null, bestScore = Infinity;
  for (const s of segs) {
    let score = Infinity;
    if (s.alt.includes(t)) score = 0;
    else if (s.after.includes(t)) score = 1 + s.after.indexOf(t);
    else if (s.before.includes(t)) score = 5000 + (s.before.length - s.before.lastIndexOf(t));
    if (score < bestScore) { bestScore = score; best = s; }
  }
  return best?.url || null;
}

/* Numbered pages of the same listing: ?page=2 or /page/2/. */
function pagerLinks(html, base) {
  const root = new URL(base);
  const out = new Set();
  for (const m of html.matchAll(/href=["']([^"']*(?:[?&]page=\d+|\/page\/\d+\/?)[^"']*)["']/gi)) {
    try {
      const u = new URL(m[1].replace(/&amp;/g, '&'), base);
      if (u.host === root.host && u.pathname.replace(/\/page\/\d+\/?$/, '/').replace(/\/$/, '') === root.pathname.replace(/\/$/, '')) out.add(u.href);
    } catch {}
  }
  return [...out];
}

/* Looser than normTitle, for matching ticketing names to website names: "&" and "and" are
   dropped, and the part before " - " or ":" is tried on its own ("Mark Steel - What The…"). */
const loose = (t) => normTitle(t).replace(/&|\band\b/g, ' ').replace(/\s+/g, ' ').trim();
const words = (t) => new Set(loose(t).split(' ').filter((w) => w.length > 2));
export function feedHit(title, feed) {
  const key = loose(title);
  const head = loose(String(title).split(/\s+[-–—:]\s+|:\s+/)[0]);
  const exact = feed.find((f) => loose(f.title) === key);
  if (exact) return exact;
  const part = feed.find((f) => { const k = loose(f.title); return k.length > 3 && (k.includes(key) || key.includes(k)); });
  if (part) return part;
  if (head.split(' ').length >= 2) {
    const h = feed.find((f) => { const k = loose(f.title); return k.startsWith(head) || (head.startsWith(k) && k.split(' ').length >= 2); });
    if (h) return h;
  }
  const w = words(title);
  let best = null, score = 0;
  for (const f of feed) {
    const fw = words(f.title);
    const common = [...w].filter((x) => fw.has(x)).length;
    const s = common / Math.min(w.size, fw.size || 1);
    if (common >= 2 && s > score) { score = s; best = f; }
  }
  return score >= 0.75 ? best : null;
}

function mainImage(html, base) {
  const og = (html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) || [])[1];
  if (og && !BAD.test(og)) return new URL(og, base).href;
  const segs = imageSegments(html, base).filter((s) => /uploads|files|images|media/i.test(s.url));
  return segs[0]?.url || null;
}

export async function artworkDue(v) {
  if (!v.artwork) return false;
  const c = await store().get(`artwork/${v.id}.json`, { type: 'json' });
  return !c || c.v !== CACHE_VERSION || Date.now() - Date.parse(c.checkedAt || 0) > RECHECK_HOURS * 36e5;
}

export async function resolveArtwork(v, deadline) {
  let cache = await store().get(`artwork/${v.id}.json`, { type: 'json' });
  if (!cache || cache.v !== CACHE_VERSION) cache = { v: CACHE_VERSION, titles: Object.fromEntries(Object.entries(cache?.titles || {}).filter(([, x]) => x.url)) };
  let unfinished = false;
  const data = await loadVenue(v.id);
  const wanted = [...new Set(Object.values(data.performances).filter((p) => !p.image).map((p) => p.title))]
    .filter((t) => !cache.titles[normTitle(t)]?.url);

  if (wanted.length) {
    const segs = [];
    const queue = [].concat(v.artwork.listing || []);
    const seen = new Set(queue);
    while (queue.length && seen.size <= 15 && Date.now() < deadline - 2000) {
      const url = queue.shift();
      try {
        const html = await get(url, { type: 'html' });
        segs.push(...imageSegments(html, url));
        for (const next of pagerLinks(html, url)) if (!seen.has(next) && seen.size < 15) { seen.add(next); queue.push(next); }
      } catch {}
    }
    let feed = [];
    if (v.artwork.wpEvents && Date.now() < deadline - 3000) {
      try { feed = (await get(v.artwork.wpEvents)).map((x) => ({ title: text(x.title?.rendered || ''), link: x.link })); } catch {}
    }
    const pending = [];
    for (const t of wanted) {
      const url = match(t, segs);
      if (url || !feed.length) { cache.titles[normTitle(t)] = { url, at: new Date().toISOString() }; continue; }
      const hit = feedHit(t, feed);
      if (hit) pending.push({ t, link: hit.link });
      else cache.titles[normTitle(t)] = { url: null, at: new Date().toISOString() };
    }
    /* Event pages put the show's own picture first. */
    const pages = await mapLimit(pending, 6, (x) => get(x.link, { type: 'html' }), deadline - 1500);
    pending.forEach((x, n) => {
      const r = pages[n];
      if (r === undefined) { unfinished = true; return; }
      cache.titles[normTitle(x.t)] = { url: r.ok ? mainImage(r.value, x.link) : null, at: new Date().toISOString() };
    });
  }
  if (!unfinished) cache.checkedAt = new Date().toISOString(); // otherwise carry on next run
  await store().setJSON(`artwork/${v.id}.json`, cache);
  return Object.values(cache.titles).filter((x) => x.url).length;
}

export async function artworkMap(id) {
  const c = await store().get(`artwork/${id}.json`, { type: 'json' });
  return Object.fromEntries(Object.entries(c?.titles || {}).filter(([, x]) => x.url).map(([k, x]) => [k, x.url]));
}
