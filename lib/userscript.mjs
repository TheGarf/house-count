import { browserVenues, label } from './venues.mjs';

/* The auto-collector: a Tampermonkey userscript that reads the booking sites that refuse servers,
   in your own browser, so they see an ordinary visitor and you can tick a bot check yourself.

   - Sweep: press "Collect now" on the dashboard and this tab goes through each of those booking
     pages in turn, reads it, uploads the figures to the repo's data branch (data/inbox/), then
     starts the workflow, which merges them, re-reads every Spektrix theatre and republishes the site.
   - Hourly (optional, set on the setup page): pinned tabs on those pages read once an hour.
   - It runs only on the exact booking pages listed on the setup page, and on your dashboard, where
     it takes the GitHub token and the Collect command by message.
   - The token lives in Tampermonkey's storage in this browser only. Use a fine-grained token that
     can only reach this one repository (Contents and Actions: read and write).
   Bump VERSION when collector.js or the venue list changes, so Tampermonkey picks up the update. */

export const VERSION = '2.0.0';

export function userscript({ site, repo, branch = 'data', workflow = 'house-count.yml', collector }) {
  const origin = new URL(site).origin;
  const base = new URL(site).pathname.replace(/\/$/, ''); // e.g. /house-count
  const vs = browserVenues();
  const pages = [...new Set(vs.map((v) => v.page))];
  const names = Object.fromEntries(pages.map((p) => [p, vs.filter((v) => v.page === p).map((v) => label(v)).join(' and ')]));
  const matches = [...new Set(pages.map((p) => { const u = new URL(p); return `${u.origin}${u.pathname}*`; }))];
  const header = [
    '// ==UserScript==',
    '// @name         House Count auto-collector',
    `// @namespace    ${site}`,
    `// @version      ${VERSION}`,
    '// @description  Reads seats sold at the theatres whose booking sites refuse servers and sends them to your House Count repository on GitHub.',
    ...matches.map((m) => `// @match        ${m}`),
    `// @match        ${origin}${base}/*`,
    '// @grant        GM_xmlhttpRequest',
    '// @grant        GM_getValue',
    '// @grant        GM_setValue',
    `// @connect      ${new URL(origin).hostname}`,
    '// @connect      api.github.com',
    '// @run-at       document-idle',
    '// @noframes',
    `// @downloadURL  ${site.replace(/\/$/, '')}/lts.user.js`,
    `// @updateURL    ${site.replace(/\/$/, '')}/lts.user.js`,
    '// ==/UserScript==',
  ].join('\n');

  const body = `
(function () {
  'use strict';
  const SITE = ${JSON.stringify(site.replace(/\/$/, ''))};
  const ORIGIN = ${JSON.stringify(origin)};
  const BASE = ${JSON.stringify(base)};
  const REPO = ${JSON.stringify(repo)};
  const BRANCH = ${JSON.stringify(branch)};
  const WORKFLOW = ${JSON.stringify(workflow)};
  const PAGES = ${JSON.stringify(pages)};
  const NAMES = ${JSON.stringify(names)};
  const EVERY_MIN = 60;          // hourly mode: one read an hour per booking page
  const RETRY_MIN = 10;          // hourly mode: after a failed read
  const SWEEP_MAX_MIN = 45;      // a sweep left unfinished longer than this is abandoned
  const jitter = () => Math.round(Math.random() * 4 * 60e3);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* GM_xmlhttpRequest as a promise: it can reach GitHub and your site from a booking site. */
  const gm = (method, url, { token, body } = {}) => new Promise((resolve, reject) => GM_xmlhttpRequest({
    method, url, timeout: 60000,
    headers: { 'Content-Type': 'application/json', Accept: 'application/vnd.github+json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    data: body ? JSON.stringify(body) : undefined,
    onload: (r) => { let j = {}; try { j = JSON.parse(r.responseText); } catch {} resolve({ status: r.status, json: j }); },
    onerror: () => reject(new Error('Could not reach ' + new URL(url).host)),
    ontimeout: () => reject(new Error('Timed out reaching ' + new URL(url).host)),
  }));
  const api = (method, path, opts) => gm(method, 'https://api.github.com/repos/' + REPO + path, opts);
  const b64 = (s) => btoa(unescape(encodeURIComponent(s)));
  const ghError = (r) => r.status === 401 ? 'GitHub rejected the token. Open ' + SITE + '/setup.html and connect again.'
    : r.status === 403 || r.status === 404 ? 'The token can\\'t write to ' + REPO + '. It needs Contents and Actions: read and write, on this repository.'
    : (r.json && r.json.message) || ('GitHub answered ' + r.status);

  /* One upload: a new file in the data branch's inbox, which the next workflow run merges. */
  async function upload(token, payload) {
    const name = 'inbox/' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + Math.random().toString(36).slice(2, 8) + '.json';
    const r = await api('PUT', '/contents/' + name, { token, body: { message: 'Browser collection', branch: BRANCH, content: b64(JSON.stringify({ at: new Date().toISOString(), ...payload })) } });
    if (r.status !== 201 && r.status !== 200) throw new Error(ghError(r));
    return { received: Object.values(payload.venues || {}).reduce((s, x) => s + x.length, 0) };
  }
  async function startWorkflow(token, mode) {
    const r = await api('POST', '/actions/workflows/' + WORKFLOW + '/dispatches', { token, body: { ref: 'main', inputs: { mode } } });
    if (r.status !== 204) throw new Error(ghError(r));
  }

  /* ---- On your own site: the setup page and the dashboard talk to the script by message. ---- */
  if (location.origin === ORIGIN && (location.pathname === BASE || location.pathname.startsWith(BASE + '/'))) {
    const root = document.documentElement;
    root.dataset.ltsAuto = ${JSON.stringify(VERSION)};
    root.dataset.ltsMode = GM_getValue('mode', 'sweep');
    root.dataset.ltsConnected = GM_getValue('token', '') ? 'yes' : 'no';
    const reply = (msg) => window.postMessage(msg, ORIGIN);
    window.addEventListener('message', async (e) => {
      if (e.origin !== ORIGIN || !e.data) return;
      if (e.data.type === 'lts-auto-connect') {
        const token = String(e.data.token || '').trim();
        try {
          const r = await api('GET', '', { token });
          if (r.status !== 200) throw new Error(ghError(r));
          if (r.json.permissions && !r.json.permissions.push) throw new Error('That token can read ' + REPO + ' but not write to it.');
          GM_setValue('token', token);
          root.dataset.ltsConnected = 'yes';
          reply({ type: 'lts-auto-connected', ok: true });
        } catch (err) {
          reply({ type: 'lts-auto-connected', ok: false, error: err.message });
        }
      }
      if (e.data.type === 'lts-auto-mode') {
        GM_setValue('mode', e.data.hourly ? 'hourly' : 'sweep');
        root.dataset.ltsMode = GM_getValue('mode');
        reply({ type: 'lts-auto-mode-set', mode: root.dataset.ltsMode });
      }
      if (e.data.type === 'lts-collect-all') {
        const token = GM_getValue('token', '');
        if (!token) { reply({ type: 'lts-collect-started', ok: false, error: 'Connect the auto-collector on the setup page first.' }); return; }
        if (e.data.serverOnly) {
          try { await startWorkflow(token, 'all'); reply({ type: 'lts-collect-started', ok: true, serverOnly: true }); }
          catch (err) { reply({ type: 'lts-collect-started', ok: false, error: err.message }); }
          return;
        }
        GM_setValue('sweep', { pages: PAGES.slice(), results: [], retries: {}, at: Date.now() });
        reply({ type: 'lts-collect-started', ok: true });
        location.href = PAGES[0];
      }
    });
    return;
  }

  /* ---- On a booking page. ---- */
  const trim = (x) => x.replace(/\\/+$/, '');
  const page = PAGES.find((p) => { const u = new URL(p); return u.origin === location.origin && trim(u.pathname) === trim(location.pathname); });
  if (!page) return; // any other page on the same site (an event, your basket…): leave it alone

  const key = 'last:' + page;
  const lockKey = 'lock:' + page;
  const reloadIn = (ms) => setTimeout(() => location.reload(), ms);

  function note(text, bad, keep) {
    const n = document.createElement('div');
    n.style.cssText = 'position:fixed;z-index:2147483647;right:16px;bottom:16px;max-width:380px;padding:12px 14px;' +
      'background:' + (bad ? '#7a1f3d' : '#1b2430') + ';color:#f5f6f8;font:13px/1.45 system-ui,sans-serif;border-radius:8px;box-shadow:0 6px 24px rgba(0,0,0,.35)';
    n.textContent = text;
    document.body.appendChild(n);
    if (!keep) setTimeout(() => n.remove(), bad ? 60000 : 8000);
    return n;
  }

  /* A bot check (Cloudflare's "Just a moment…") is served at the booking page's own address. */
  const challenged = () => /just a moment|attention required|verify you are human|checking your browser|security check/i
    .test(document.title + ' ' + (document.body ? document.body.innerText.slice(0, 600) : ''));

  /* Read this page's venues and upload them, with the bookmark's own code. */
  async function collect(token) {
    try {
      const v = await gm('GET', SITE + '/api/venues.json?t=' + Date.now());
      if (v.status !== 200) throw new Error('Your site answered ' + v.status + ' for its venue list');
      window.__LTS_RUNNING = false;
      window.__LTS = {
        origin: SITE, token, auto: true,
        venues: (v.json.venues || []).map(({ updatedAt, ...x }) => x),
        notAShow: v.json.notAShow, priced: v.json.priced || [],
        deliver: (payload) => upload(token, payload),
      };
      /* The bookmark's own code, unchanged. */
      ${collector.replace(/\n/g, '\n      ')}
      return (await window.__LTS_DONE) || { ok: false, error: 'No result' };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  /* ---- A sweep started from the dashboard: read this page, then go to the next, then home. ---- */
  async function sweepStep(sweep, token) {
    const stepNo = PAGES.length - sweep.pages.length + 1;
    let wait = null;
    for (let i = 0; challenged() && i < 200; i++) {   // up to 10 minutes for you to tick the box
      wait = wait || note('House Count (' + stepNo + ' of ' + PAGES.length + '): complete the check on this page; the sweep carries on by itself.', false, true);
      await sleep(3000);
    }
    if (wait) wait.remove();
    const r = await collect(token);
    if (!r.ok && /queue/i.test(r.error || '') && (sweep.retries[page] || 0) < 2) {
      sweep.retries[page] = (sweep.retries[page] || 0) + 1;   // Ticketsolve's queue pass sometimes needs one more load
      GM_setValue('sweep', sweep);
      note('House Count: waiting for the booking queue; reloading…');
      setTimeout(() => location.reload(), 4000);
      return;
    }
    if (r.ok) GM_setValue(key, Date.now());
    sweep.results.push({ name: NAMES[page], ok: !!r.ok, n: r.received || 0, error: r.ok ? undefined : String(r.error || '').slice(0, 140) });
    sweep.pages.shift();
    const next = sweep.pages[0];
    if (next) {
      GM_setValue('sweep', sweep);
      note('House Count (' + stepNo + ' of ' + PAGES.length + '): ' + (r.ok ? r.received + (r.received === 1 ? ' performance' : ' performances') + ' saved.' : r.error) + ' Next: ' + NAMES[next] + '…', !r.ok, true);
      setTimeout(() => { location.href = next; }, 2500);
    } else {
      GM_setValue('sweep', null);
      /* Merge the uploads and re-read every Spektrix theatre in the same run. */
      try { await startWorkflow(token, 'all'); sweep.results.push({ name: 'Server read and republish', ok: true, n: 0, started: true }); }
      catch (err) { sweep.results.push({ name: 'Starting the workflow', ok: false, error: err.message }); }
      setTimeout(() => { location.href = SITE + '/?collected=' + encodeURIComponent(JSON.stringify(sweep.results)); }, 2000);
    }
  }

  /* ---- Hourly mode: a pinned tab reads once an hour and reloads itself. ---- */
  async function hourly(token) {
    const lock = GM_getValue(lockKey, 0);
    if (Date.now() - lock < 10 * 60e3) { reloadIn(EVERY_MIN * 60e3 + jitter()); return; }
    const due = GM_getValue(key, 0) + EVERY_MIN * 60e3 - Date.now();
    if (due > 60e3) { reloadIn(due + jitter()); return; }
    if (challenged()) { reloadIn(RETRY_MIN * 60e3); return; }
    GM_setValue(lockKey, Date.now());
    const r = await collect(token);
    GM_setValue(lockKey, 0);
    if (r.ok) { try { await startWorkflow(token, 'ingest'); } catch {} GM_setValue(key, Date.now()); reloadIn(EVERY_MIN * 60e3 + jitter()); }
    else { note('House Count: ' + r.error, true); reloadIn(RETRY_MIN * 60e3 + jitter()); }
  }

  setTimeout(() => {
    const token = GM_getValue('token', '');
    const sweep = GM_getValue('sweep', null);
    const sweeping = sweep && Date.now() - sweep.at < SWEEP_MAX_MIN * 60e3;
    if (sweeping && sweep.pages[0] === page) {
      if (!token) { note('House Count: not connected. Open ' + SITE + '/setup.html and press Connect.', true); return; }
      sweepStep(sweep, token);
      return;
    }
    if (sweeping) return; // another page's turn in a sweep
    if (GM_getValue('mode', 'sweep') === 'hourly' && token) hourly(token);
  }, 4000); // let the booking site settle (Ticketsolve sets its queue pass on load)
})();
`;
  return header + '\n' + body;
}
