/* Once a week, a complete compressed copy of the data into data/backups/, so a bug that damages
   the live data can be undone. The last 8 are kept (older copies stay in the repo's history
   only until the data branch is next squashed, so download any you want to keep). */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { gather } from '../lib/archive.mjs';
import { DATA_DIR } from '../lib/store.mjs';

const dir = path.join(DATA_DIR, 'backups');
await fs.mkdir(dir, { recursive: true });
const have = (await fs.readdir(dir)).filter((f) => /^\d{4}-\d\d-\d\d\.json\.gz$/.test(f)).sort();
const newest = have.length ? Date.parse(have[have.length - 1].slice(0, 10)) : 0;
if (Date.now() - newest < 6.5 * 864e5 && !process.env.FORCE_BACKUP) {
  console.log(`Last backup ${have[have.length - 1]}; next one due in a few days.`);
} else {
  const a = await gather({ full: true });
  const name = a.exportedAt.slice(0, 10) + '.json.gz';
  await fs.writeFile(path.join(dir, name), gzipSync(JSON.stringify(a)));
  for (const old of [...have, name].sort().reverse().slice(8)) await fs.rm(path.join(dir, old), { force: true });
  console.log(`Backed up ${a.venues.length} venues to backups/${name}`);
}
