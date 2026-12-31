/* Bookmark collector for venues whose ticketing blocks servers. The setup page embeds this file
   in the bookmark along with the venue list, so nothing is loaded from your site while you're
   on the ticketing site. It reads whichever venues belong to the site you're on:
     - on ticketsource.com: every TicketSource venue, via the listing loader TicketSource's own
       pages use (it reports seats available and total for every performance)
     - on a venue's Ticketsolve booking site: that venue, via the booking site's own API
   then hands the figures to /receive.html on your site in a tab it opens, which uploads them.
   The auto-collector (/lts.user.js) runs this same code on a timer, passing cfg.auto and its own
   cfg.deliver, so nothing opens a tab. window.__LTS_DONE resolves to { ok, received | error }. */
window.__LTS_DONE = (async () => {
  const cfg = window.__LTS || {};
  const ORIGIN = cfg.origin;
  const TOKEN = cfg.token;
  const VENUES = cfg.venues || [];
  const DRY = !!cfg.dry;
  const PAUSE_MS = 400; /* between listing pages, to read at a browsing pace */
  const NOT_A_SHOW = new RegExp(cfg.notAShow || '^$', 'i');

  const host = location.hostname;
  const HERE = VENUES.filter((v) => (v.platform === 'ticketsource' && /(^|\.)ticketsource\.com$/.test(host)) ||
    (v.platform === 'ticketsolve' && host === `${v.sub}.ticketsolve.com`) ||
    (v.platform === 'telecharge' && host === 'www.telecharge.com') ||
    (v.platform === 'tnew' && host === new URL(v.page).host));
  if (!HERE.length) {
    if (cfg.auto) return { ok: false, error: 'No venues for this page' };
    alert('This bookmark works on these booking sites:\n\n' + VENUES.map((v) => `${v.name}: ${v.page}`).join('\n') +
      '\n\nOpen one of them, then click the bookmark again.');
    return;
  }
  if (window.__LTS_RUNNING) return { ok: false, error: 'Already running' };
  window.__LTS_RUNNING = true;

  /* Open the receiving tab now, while the click still counts as a user action. It answers
     with the TicketSource shows whose price is already known, so those aren't looked up again. */
  const receiver = DRY || cfg.deliver ? null : window.open(ORIGIN + '/receive.html', 'lts-receive');
  const known = new Promise((resolve) => {
    if (!receiver) return resolve(new Set(cfg.priced || []));
    const done = (set) => { window.removeEventListener('message', onHello); resolve(set); };
    const onHello = (e) => { if (e.origin === ORIGIN && e.data?.type === 'lts-hello') done(new Set(e.data.priced || [])); };
    window.addEventListener('message', onHello);
    setTimeout(() => done(new Set()), 6000);
  });

  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;z-index:2147483647;right:16px;bottom:16px;max-width:360px;padding:14px 16px;' +
    'background:#1b2430;color:#f5f6f8;font:14px/1.45 system-ui,sans-serif;border-radius:8px;box-shadow:0 6px 24px rgba(0,0,0,.35);white-space:pre-line';
  document.body.appendChild(box);
  const say = (t) => { box.textContent = t; };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const txt = document.createElement('textarea');
  const decode = (s) => { txt.innerHTML = String(s || ''); return txt.value.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim(); };

  function bandOf(e) {
    const info = decode(e.buttonInfo);
    if (e.buttonStatus === 'waiting-list' || /sold out/i.test(info)) return 'Sold Out';
    if (/limited|few|selling fast/i.test(info)) return 'Limited Availability';
    if (e.buttonStatus === 'coming-soon') return 'On sale soon';
    if (e.buttonStatus === 'not-available') return 'Not on sale online';
    return /good availability/i.test(info) ? 'Good Availability' : null;
  }

  async function page(promoterId, startat) {
    const res = await fetch('/ticketshop/web/promoter-card-detailed_ajax.php', {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
      body: new URLSearchParams({ promoterid: promoterId, localtimeoffset: '0', eventrefno: '', venue: '', startat: String(startat) }),
    });
    if (!res.ok) throw new Error(`TicketSource answered ${res.status}. Reload the page and try again.`);
    return res.json();
  }

  function deliver(payload) {
    if (cfg.deliver) return cfg.deliver(payload);
    return new Promise((resolve, reject) => {
      if (!receiver || receiver.closed) {
        reject(new Error(`Your browser blocked the House Count tab. Allow pop-ups for ${host} and click the bookmark again.`));
        return;
      }
      let tries = 0;
      const stop = () => { clearInterval(timer); window.removeEventListener('message', onMsg); };
      const send = () => {
        if (receiver.closed) { stop(); reject(new Error('The House Count tab was closed before the upload. Click the bookmark again and leave both tabs open.')); return; }
        receiver.postMessage({ type: 'lts-snapshot', token: TOKEN, payload }, ORIGIN);
        if (++tries > 40) { stop(); reject(new Error('Your site did not answer. Check it is deployed, then try again.')); }
      };
      const onMsg = (e) => {
        if (e.origin !== ORIGIN || !e.data || e.data.type !== 'lts-result') return;
        stop();
        e.data.ok ? resolve(e.data) : reject(new Error(e.data.error || 'Upload failed'));
      };
      window.addEventListener('message', onMsg);
      const timer = setInterval(send, 1500);
      send();
    });
  }

  /* Face value for a TicketSource show, from its event page: the first price after "Tickets",
     else the advertised price including booking fee. */
  async function eventPrice(path) {
    const res = await fetch(path, { credentials: 'include' });
    if (!res.ok) return null;
    const t = decode(await res.text());
    const m = t.match(/tickets?\s*(?:are|:|-)?[^£]{0,40}£\s?(\d+(?:\.\d\d)?)/i) || t.match(/price incl\. booking fee\s*£\s?(\d+(?:\.\d\d)?)/i);
    return m ? Number(m[1]) : null;
  }

  async function readTicketSource(v, out) {
    const perfs = [];
    const priced = await known;
    const prices = new Map();
    let startat = 1;
    for (let n = 0; n < 60; n++) {
      const j = await page(v.promoterId, startat);
      const events = Object.values(j.events || {});
      for (const e of events) {
        const capacity = parseInt(e.seatTotalCount, 10);
        const available = parseInt(e.seatAvailabilityCount, 10);
        const ok = Number.isFinite(capacity) && capacity > 0 && Number.isFinite(available);
        const ref = e.eventHash || null;
        if (ref && !priced.has(ref) && !prices.has(ref) && e.infoLinkEvent) {
          say(`Reading ${v.name}… price for ${decode(e.eventTitle)}`);
          prices.set(ref, await eventPrice(e.infoLinkEvent).catch(() => null));
          await sleep(PAUSE_MS);
        }
        perfs.push({
          key: String(e.performanceId), title: decode(e.eventTitle), start: e.performanceDateTimeMeta,
          url: 'https://www.ticketsource.com' + (e.infoLinkTime || e.infoLinkEvent || ''),
          genre: e.eventCategory || null, onSale: e.buttonStatus === 'available',
          capacity: ok ? capacity : null, available: ok ? available : null,
          sold: ok ? capacity - available : null, band: bandOf(e),
          image: /^https:\/\//.test(e.eventBanner || '') && !/default-/.test(e.eventBanner) ? e.eventBanner : undefined,
          eventRef: ref || undefined, price: prices.get(ref) || undefined,
        });
      }
      say(`Reading ${v.name}… ${perfs.length} performances`);
      if (j.eof || !events.length) break;
      startat += events.length;
      await sleep(PAUSE_MS);
    }
    out[v.id] = perfs;
  }

  /* Ticketsolve's booking API, which only answers browsers that have come through the
     venue's booking site (it checks for a Queue-it session). Same reading as the old server version. */
  async function readTicketsolve(v, out) {
    const venueRe = v.venueName ? new RegExp(v.venueName, 'i') : null;
    const now = Date.now() - 3 * 36e5;
    const perfs = [];
    for (let offset = 0, total = Infinity; offset < total && offset < 3000; offset += 100) {
      const res = await fetch(`/api/ticketbooth/v1/events?page[limit]=100&page[offset]=${offset}` +
        '&include=show,show.default-attachment,venue,master-allocations,master-allocations.ticket-allocations,master-allocations.ticket-allocations.event-ticket-prices' +
        '&fields[shows]=name,default-attachment&fields[venues]=name',
        { credentials: 'include', headers: { Accept: 'application/json' } });
      if (res.status === 422) throw new Error(`${v.name}'s booking site hasn't let this tab through its queue yet. Reload the page, wait for it to finish loading, then click the bookmark again.`);
      if (!res.ok) throw new Error(`${v.name}'s booking site answered ${res.status}. Reload the page and try again.`);
      const j = await res.json();
      total = j.meta?.['records-count'] ?? 0;
      const inc = {}, rel = {};
      for (const x of j.included || []) { (inc[x.type] ||= {})[x.id] = x.attributes; (rel[x.type] ||= {})[x.id] = x.relationships || {}; }
      /* Full-price ticket for a seating area: the "Full Price"/"Adult"/"Standard" price in each of
         its price levels, averaged; else the dearest price offered. */
      const fullPrice = (r) => {
        const all = [];
        for (const ta of r?.['ticket-allocations']?.data || []) {
          const ps = (rel['ticket-allocations']?.[ta.id]?.['event-ticket-prices']?.data || []).map((d) => inc['event-ticket-prices']?.[d.id]).filter(Boolean);
          const full = ps.filter((p) => /full|adult|standard/i.test(p.name) && p.price > 0).map((p) => p.price);
          const pick = full.length ? Math.max(...full) : Math.max(0, ...ps.map((p) => p.price || 0));
          if (pick > 0) all.push(pick);
        }
        return all.length ? Math.round((all.reduce((a, b) => a + b, 0) / all.length) * 100) / 100 : null;
      };
      const artOf = (inc, rel, showId) => {
        const att = rel.shows?.[showId]?.['default-attachment']?.data?.id;
        const a = att && inc['asset-attachments']?.[att];
        return a ? (a['listing-page-grid-url'] || a['medium-url'] || a['original-url']) : undefined;
      };
      for (const e of j.data || []) {
        const a = e.attributes;
        const showId = e.relationships?.show?.data?.id;
        const title = (inc.shows?.[showId]?.name || '').trim();
        const venueName = (inc.venues?.[e.relationships?.venue?.data?.id]?.name || '').trim();
        if (!title || NOT_A_SHOW.test(title)) continue;
        if (venueRe && !venueRe.test(venueName)) continue;
        const start = `${a.day}T${(a['time-of-day'] || '').slice(11, 16) || '00:00'}`;
        if (Date.parse(start) < now) continue;
        const allocRefs = e.relationships?.['master-allocations']?.data || [];
        const allocs = allocRefs.map((d) => inc['master-allocations']?.[d.id]).filter(Boolean);
        const capacity = allocs.reduce((s, x) => s + (x.size || 0), 0);
        const available = allocs.reduce((s, x) => s + (x.available || 0), 0);
        if (capacity < 30) continue;
        perfs.push({
          key: e.id, title, start, url: `${location.origin}/shows/${showId}/events/${e.id}`,
          onSale: !a['sales-disabled'], capacity, available, sold: capacity - available,
          band: a.soldout ? 'Sold Out' : a['low-availability'] ? 'Limited Availability' : a['sales-disabled'] ? 'Not on sale online' : null,
          sections: allocs.map((x) => ({ name: x.name, capacity: x.size, sold: x.size - x.available })),
          areas: allocRefs.map((d) => {
            const x = inc['master-allocations']?.[d.id];
            return x && { name: x.name, capacity: x.size, sold: x.size - x.available, price: fullPrice(rel['master-allocations']?.[d.id]) };
          }).filter(Boolean),
          image: artOf(inc, rel, showId),
        });
        const last = perfs[perfs.length - 1];
        const priced = last.areas.filter((x) => x.price > 0);
        if (priced.length) last.price = Math.round(priced.reduce((s, x) => s + x.price * x.capacity, 0) / priced.reduce((s, x) => s + x.capacity, 0) * 100) / 100;
      }
      say(`Reading ${v.name}… ${perfs.length} performances`);
      if (!(j.data || []).length) break;
      await sleep(PAUSE_MS);
    }
    out[v.id] = perfs;
  }

  /* Broadway via Telecharge: every show linked from the page you're on (its home page lists
     them all); for each Broadway show, its calendar feed gives each performance's sold-out flag and
     the cheapest seat left. No seat counts are public, so the band is worked out from that price:
     the cheapest seat left at twice the show's bottom price or more means it's selling fast. */
  async function readTelecharge(v, out) {
    let links = [];
    for (let i = 0; i < 20 && !links.length; i++) {
      links = [...new Set([...document.querySelectorAll('a[href]')].map((a) => a.href.split('#')[0].replace(/\/$/, ''))
        .filter((h) => /^https:\/\/www\.telecharge\.com\/[A-Za-z0-9-]+-tickets$/i.test(h)))];
      if (!links.length) await sleep(500);
    }
    if (!links.length) throw new Error('No shows found on this Telecharge page. Open www.telecharge.com, let it load, and try again.');
    const now = Date.now() - 3 * 36e5;
    const perfs = [];
    let n = 0;
    for (const link of links) {
      n++;
      say(`Reading ${v.name}… show ${n} of ${links.length}`);
      try {
        const html = await fetch(link, { credentials: 'include' }).then((r) => (r.ok ? r.text() : ''));
        const prodId = (html.match(/var productId = (\d+)/) || [])[1];
        const genre = decode((html.match(/"genreLocalDesc":"([^"]*)"/) || [])[1] || '');
        if (!prodId || !/^broadway/i.test(genre)) continue;            // off-Broadway, concerts and so on
        const title = decode((html.match(/"showInfoModel":\{"header":\{"title":"([^"]*)"/) || [])[1] || '') ||
          decode((html.match(/<title>([^<]*)<\/title>/) || [])[1] || '').replace(/\s*tickets\s*$/i, '');
        const kw = ((html.match(/<meta name="keywords" content="([^"]*)"/) || [])[1] || '').split(',').map((x) => x.trim());
        const theatre = kw.find((x) => /theat(re|er)|hall|house|stage|playhouse/i.test(x)) || null;
        const image = (html.match(/https:\/\/images\.telecharge\.com\/[^"'\s)]+\.(?:jpe?g|png|webp)/i) || [])[0];
        const j = await fetch(`/api/en/FindTicketsFilterControl?prodId=${prodId}&seatStatus=null`, { credentials: 'include' }).then((r) => r.json());
        const bottom = Math.min(...(j.prodPrices || []).map((x) => x.currTotPrice).filter((x) => x > 0));
        const low = Object.fromEntries((j.perfLowestPrices || []).map((x) => [x.perfKey, x.lowestPrice]));
        for (const p of j.perfDateTimes || []) {
          const [m, d, y] = String(p.perfDate).split(' ')[0].split('/').map(Number);
          const t = String(p.perfTime).match(/(\d+):(\d+)\s*([AP]M)/i);
          if (!y || !t) continue;
          const hh = (Number(t[1]) % 12) + (/pm/i.test(t[3]) ? 12 : 0);
          const start = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}T${String(hh).padStart(2, '0')}:${t[2]}`;
          if (Date.parse(start) < now) continue;
          const sold = !!p.soldOutFlg, lowest = low[p.perfKey] || undefined;
          perfs.push({
            key: 'tc-' + p.perfKey, title, start, url: link, genre: genre.replace(/^broadway\s*/i, '') || null, room: theatre,
            onSale: !sold, capacity: null, available: null, sold: null, image, lowest,
            band: sold ? 'Sold Out' : lowest && isFinite(bottom) && lowest >= 2 * bottom ? 'Limited Availability' : 'Good Availability',
          });
        }
      } catch (e) { /* one show failing shouldn't stop the rest */ }
      await sleep(PAUSE_MS);
    }
    out[v.id] = perfs;
  }

  /* Tessitura's TNEW booking sites (Nottingham's Theatre Royal & Royal Concert Hall, the National,
     the Old Vic, Sadler's Wells). The listing gives every performance; for those on sale in the
     next COUNT_DAYS the seat map gives seat-by-seat status: 0 on sale, 13 held back (house seats,
     unreleased tiers), anything else gone. Later performances get the listing's band only. */
  const tnewCache = {};
  async function readTnew(v, out) {
    const tok = document.querySelector('input[name=__RequestVerificationToken]')?.value || '';
    if (!tok) throw new Error(`${v.name}'s booking site hasn't finished loading or is still queueing. Reload it and try again.`);
    const H = { 'Content-Type': 'application/json; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest', RequestVerificationToken: tok, Accept: 'application/json' };
    const day = (d) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10) + 'T00:00:00';
    tnewCache[host] ||= fetch('/api/products/productionseasons', { method: 'POST', credentials: 'include', headers: H, body: JSON.stringify({ startDate: day(0), endDate: day(540) }) })
      .then((r) => { if (!r.ok) throw new Error(`${v.name}'s booking site answered ${r.status}. Reload it and try again.`); return r.json(); });
    const j = await tnewCache[host];
    const now = Date.now() - 3 * 36e5, countUntil = Date.now() + (v.countDays || 60) * 864e5;
    const roomRe = v.room ? new RegExp(v.room, 'i') : null;
    const perfs = [];
    const list = [];
    for (const prod of j.productions || []) {
      const title = decode(prod.productionTitle);
      if (!title || NOT_A_SHOW.test(title) || /guided tour|backstage tour|gift|membership/i.test(title)) continue;
      const room = decode((String(prod.description || '').match(/<i>([^<]+)<\/i>/) || [])[1] || '') || null;
      if (roomRe && !roomRe.test(room || '')) continue;
      for (const perf of prod.performances || []) {
        if (perf.isPerformanceVisible === false) continue;
        const start = String(perf.performanceDate || '').slice(0, 16);
        if (!start || Date.parse(start) < now) continue;
        const msg = perf.performanceStatusMessage || '';
        list.push({ perf, rec: {
          key: 'tn-' + perf.id, title, start, url: perf.actionUrl || location.origin, room, onSale: !!perf.isOnSale,
          capacity: null, available: null, sold: null,
          band: /sold out/i.test(msg) ? 'Sold Out' : /not yet on sale/i.test(msg) ? 'On sale soon' : perf.hasLimitedSeatingAvailable ? 'Limited Availability' : null,
        } });
      }
    }
    /* Seat maps three performances at a time, each map's sections in parallel; a request that
       hangs is given up after 10 seconds and that performance keeps its band. */
    const get = async (path) => {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 10000);
      try { const r = await fetch(path, { credentials: 'include', headers: H, signal: ctl.signal }); if (!r.ok) throw new Error(r.status); return await r.json(); } finally { clearTimeout(t); }
    };
    const counting = list.filter((x) => x.rec.onSale && Date.parse(x.rec.start) < countUntil);
    let n = 0, next = 0;
    const worker = async () => {
      while (next < counting.length) {
        const { perf, rec } = counting[next++];
        try {
          const init = await get(`/api/syos/GetInitData?performanceId=${perf.id}&packageId=0&priceTypeIds=&composite=false`);
          const maps = await Promise.all((init.Screens || []).map((sc) => get(`/api/syos/GetSeatList?performanceId=${perf.id}&facilityId=${init.FacilityId}&screenId=${sc.ScreenId}`)));
          let free = 0, held = 0, gone = 0;
          for (const sl of maps) for (const seat of sl.seats || []) { if (seat.seat_status === 0) free++; else if (seat.seat_status === 13) held++; else gone++; }
          if (free + gone >= 30) {
            const prices = (init.Pricing || []).filter((x) => x.is_default && x.price > 0).map((x) => x.price).sort((a, b) => a - b);
            Object.assign(rec, { capacity: free + gone, available: free, sold: gone, withheld: held,
              band: free === 0 ? 'Sold Out' : rec.band, price: prices.length ? prices[Math.floor(prices.length / 2)] : undefined });
          }
        } catch (e) { /* keep the band for this one */ }
        say(`Reading ${v.name}… seat maps ${++n} of ${counting.length}`);
        await sleep(100);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    for (const { rec } of list) perfs.push(rec);
    out[v.id] = perfs;
  }

  try {
    if (!VENUES.length) throw new Error('This bookmark has no venues in it. Make it again on the setup page.');
    const out = {};
    for (const v of HERE) {
      say(`Reading ${v.name}…`);
      if (v.platform === 'ticketsource') await readTicketSource(v, out);
      else if (v.platform === 'telecharge') await readTelecharge(v, out);
      else if (v.platform === 'tnew') await readTnew(v, out);
      else await readTicketsolve(v, out);
    }

    if (DRY) { window.__LTS_RESULT = out; say('Dry run finished.'); return { ok: true, received: 0 }; }
    say('Sending figures to your site…');
    const result = await deliver({ venues: out });
    say(cfg.auto
      ? `House Count: ${result.received} performances saved from ${HERE.map((v) => v.name).join(' and ')}. Next read in about an hour; leave this tab open.`
      : `Done. ${result.received} performances saved from ${HERE.map((v) => v.name).join(' and ')}.\nThe House Count tab shows which site to do next.`);
    setTimeout(() => box.remove(), cfg.auto ? 8000 : 12000);
    return { ok: true, received: result.received };
  } catch (e) {
    say((cfg.auto ? 'House Count: ' : 'Error: ') + (e.message || e));
    box.style.background = '#7a1f3d';
    if (cfg.auto) setTimeout(() => box.remove(), 30000);
    return { ok: false, error: String(e.message || e) };
  } finally {
    window.__LTS_RUNNING = false;
  }
})();
