export const UA = 'LocalTheatreSales/1.0 (personal ticket-sales monitor)';

export async function get(url, { timeout = 12000, type = 'json', headers = {} } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  try {
    const res = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': UA, Accept: type === 'json' ? 'application/json' : type === 'text' ? '*/*' : 'text/html', ...headers } });
    if (!res.ok) throw new Error(`${res.status} from ${new URL(url).host}`);
    return type === 'json' ? await res.json() : await res.text();
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(`Timed out reaching ${new URL(url).host}`);
    throw e;
  } finally {
    clearTimeout(t);
  }
}

/* Run fn over items with a concurrency limit, stopping new work once the deadline passes.
   Returns results in item order; unstarted items are left undefined. */
export async function mapLimit(items, limit, fn, deadline = Infinity) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length && Date.now() < deadline) {
      const i = next++;
      try { out[i] = { ok: true, value: await fn(items[i], i) }; } catch (e) { out[i] = { ok: false, error: String(e.message || e) }; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out; // may contain empty slots for items not started; check with Array.from(out)
}

export const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra },
  });
}

export function authorised(req) {
  const token = process.env.INGEST_TOKEN;
  if (!token) return false;
  return (req.headers.get('authorization') || '') === `Bearer ${token}`;
}

/* Add-ons that ticketing systems list as if they were shows. */
export const NOT_A_SHOW = /ticket (refund )?protection|refund protection|gift voucher|voucher|donation|membership|car ?park|parking|programme|merchandise|booking fee|interval drink|seat dedication|refreshment|cloakroom|^test\b|\btest (show|event)\b/i;
