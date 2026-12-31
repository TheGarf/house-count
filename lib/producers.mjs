import { normTitle } from '../public/shows.js';

/* Local groups and amateur productions, told apart from professional and touring shows.
   No ticketing system flags this, so three signals are used, strongest first:
   1. the venue's own list in venues.mjs (localGroups.titles / notTitles), for shows the
      other two can't see (a charity concert of local performers, a dance school's show);
   2. the venue's own category, where it has one (Loughborough Town Hall's "Local Groups" genre);
   3. the billing: "The Festival Players present…", "Swing Theatre presents…", operatic and
      dramatic societies, youth theatres, brass bands, choirs, stage and dance schools. */

const GENRE = /local group|community|amateur|youth theatre/i;
const TITLE = new RegExp([
  String.raw`\b(players|operatic|dramatic society|musical society|musical theatre society|amateur|youth theatre|stage school|dance school|theatre school|choral society|male voice choir|community choir|brass band|silver band|concert band|wind band|orchestral society)\b`,
  String.raw`\b(theatre|players|society|band|group|school|academy|company|choir|singers|youth|juniors?)\s+presents?\b`,
].join('|'), 'i');

const ACRONYM = /\b(L?AOS|NODA)\b/; // operatic-society initials, case-sensitive

const has = (list, t) => (list || []).some((x) => { const k = normTitle(x); return k && (t === k || t.includes(k)); });

export function isLocal(v, p) {
  const t = normTitle(p.title);
  const own = v?.localGroups || {};
  if (has(own.notTitles, t)) return false;
  if (own.all || has(own.titles, t)) return true; // all: an amateur company's own theatre
  if (p.genre && GENRE.test(p.genre)) return true;
  const title = String(p.title || '').replace(/&amp;/g, '&');
  return TITLE.test(title) || ACRONYM.test(title);
}
