# House Count

Ticket sales and seats left at Loughborough Town Hall, MMC and Curve, plus about 150 other UK
theatres and Broadway. It runs free on GitHub: Actions reads the theatres, the `data` branch holds
the figures and their history, and Pages publishes the dashboard. No Netlify, no credits.

## How it runs

- **Every morning at 05:17 UTC** the workflow (`.github/workflows/house-count.yml`) reads every
  Spektrix theatre (`lib/venues.mjs`, `lib/uk-venues.mjs`), merges anything your browser uploaded,
  saves to the `data` branch and republishes the site.
- **Whenever you like:** Actions tab → House Count → Run workflow, or the dashboard's
  *Re-read now* link.
- **Theatres that refuse servers** (MMC and Century on TicketSource, De Montfort Hall, Attenborough
  and Melton on Ticketsolve, the Nottingham Theatre Royal and Concert Hall, the National, the Old
  Vic and Sadler's Wells behind queues, and Broadway) are read by your own browser with the
  Tampermonkey auto-collector. Set it up on the site's `setup.html`, then press **Collect now** on
  the dashboard. It uploads to `data/inbox/` and starts the workflow.

## One-time setup

1. Settings → Pages → Source: **GitHub Actions**.
2. Actions tab → House Count → **Run workflow**. The first run takes 30–60 minutes; the site is at
   `https://<you>.github.io/house-count/` when it finishes.
3. On the site, open `setup.html` and follow it to install and connect the auto-collector.

## Notes

- Loughborough Town Hall is read seat by seat, so the greyed-out back rows (M–U) and rows held
  for a whole run count as unreleased, not sold.
- The `data` branch is kept as a single commit, so the repository doesn't grow with each run. The
  figures carry their own history (weekly tallies, finished runs with sales curves) and
  `data/backups/` holds the last eight weekly copies. The site's Download links give CSV and JSON.
- To add a Spektrix theatre, add a row to `lib/uk-venues.mjs` with its client name (the word after
  `system.spektrix.com/` in its booking links).
- Old Netlify history: `node scripts/import-netlify.mjs house-count-full.json` with `DATA_DIR`
  pointing at a checkout of the `data` branch.
- Public repository: the code and the figures are visible to anyone. They are public box-office
  availability, but bear that in mind. The auto-collector's GitHub token is never stored here.
