/* Reads every server-readable venue (the Spektrix theatres) and saves the figures under data/.
   Run by the workflow on its schedule and when you press Run workflow or Collect now. */
import { run } from '../lib/runner.mjs';

const minutes = Number(process.env.SCRAPE_MINUTES || 50);
const t0 = Date.now();
const r = await run({ budgetMs: minutes * 60e3, log: (m) => console.log(m) });
const failed = r.venues.filter((v) => v.error);
console.log(`\nDone in ${Math.round((Date.now() - t0) / 60e3)} min. ${r.venues.length - r.remaining} of ${r.venues.length} venues up to date; ${r.remaining} still due.`);
if (failed.length) console.log(`Couldn't read: ${failed.map((v) => `${v.name} (${v.error})`).join('; ')}`);
