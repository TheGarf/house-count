/* Every venue House Count reads, and how.
   platform:
     spektrix     - public Spektrix API, read by the GitHub workflow (no key needed)
     ticketsource - blocks servers (Cloudflare); read in your browser by the auto-collector
     ticketsolve  - needs a Queue-it session; read in your browser while on that venue's booking site
     tnew         - Tessitura booking sites behind Queue-it; read in your browser
     telecharge   - Broadway calendars (sold-out flags and cheapest seat, no counts); read in your browser
   home: true marks the three venues the dashboard opens on.
   fast: true reads a Spektrix venue with one request per show instead of per performance. */
import { UK_SPEKTRIX } from './uk-venues.mjs';

const LEICS = { county: 'Leicestershire', region: 'East Midlands' };
const NOTTS = { county: 'Nottinghamshire', region: 'East Midlands' };
const LONDON = { county: 'London', region: 'London' };

export const VENUES = [
  /* The three home venues */
  { id: 'lth', name: 'Loughborough Town Hall', town: 'Loughborough', ...LEICS, home: true,
    platform: 'spektrix', client: 'loughboroughtownhall', host: 'tickets.loughboroughtownhall.co.uk',
    /* Rows M–S (and T–U behind them) are only released once the front sells; until then the
       box office greys them out. A greyed block at the back isn't part of the house. */
    priority: true,
    roomExclude: /sock gallery/i, // the gallery's craft workshops aren't shows
    holdBack: { rows: ['M', 'N', 'P', 'Q', 'R', 'S'], tail: ['T', 'U'], minSeats: 400 }, // main hall only
    localGroups: { titles: ['And The Winner Is', 'Let There Be Love', 'Diwali in Charnwood'] },
    site: 'https://www.loughboroughtownhall.co.uk/whats-on/',
    artwork: { listing: 'https://www.loughboroughtownhall.co.uk/whats-on/',
      wpEvents: 'https://www.loughboroughtownhall.co.uk/wp-json/wp/v2/events?per_page=100&_fields=title,link' } },
  { id: 'mmc', name: 'MMC Venue', town: 'Mountsorrel', ...LEICS, home: true,
    platform: 'ticketsource', promoterId: 'HIDFH', slug: 'mmc-venue',
    page: 'https://www.ticketsource.com/mmc-venue', site: 'https://www.ticketsource.com/mmc-venue',
    localGroups: { titles: ['Crusade', 'A Night At The Movies'] } },
  { id: 'curve', name: 'Curve', town: 'Leicester', ...LEICS, home: true,
    platform: 'spektrix', client: 'leicestercurve', host: 'bookings.curveonline.co.uk', fast: true,
    site: 'https://www.curveonline.co.uk/whats-on/',
    artwork: { listing: 'https://www.curveonline.co.uk/whats-on/' } },

  /* Leicestershire, read in your browser (one TicketSource page reads MMC and Century together) */
  { id: 'century', name: 'Century Theatre', town: 'Coalville', ...LEICS,
    platform: 'ticketsource', promoterId: 'EHGFMG', slug: 'century-theatre',
    page: 'https://www.ticketsource.com/mmc-venue', site: 'https://centurytheatre.co.uk/whats-on/' },
  { id: 'dmh', name: 'De Montfort Hall', town: 'Leicester', ...LEICS,
    platform: 'ticketsolve', sub: 'demontforthall', venueName: '^de montfort hall$',
    page: 'https://demontforthall.ticketsolve.com/ticketbooth/basket', site: 'https://www.demontforthall.co.uk/' },
  { id: 'attenborough', name: 'Attenborough Arts Centre', town: 'Leicester', ...LEICS,
    platform: 'ticketsolve', sub: 'attenborougharts',
    page: 'https://attenborougharts.ticketsolve.com/ticketbooth/shows', site: 'https://www.attenborougharts.com/' },
  { id: 'melton', name: 'Melton Theatre', town: 'Melton Mowbray', ...LEICS,
    platform: 'ticketsolve', sub: 'meltontheatre-tickets',
    page: 'https://meltontheatre-tickets.ticketsolve.com/ticketbooth/shows', site: 'https://www.meltontheatre.co.uk/' },
  /* Leicestershire, read by the workflow */
  { id: 'littletheatre', name: 'The Little Theatre', town: 'Leicester', ...LEICS,
    platform: 'spektrix', client: 'leicesterlittletheatre', fast: true, site: 'https://www.thelittletheatre.co.uk/' },

  /* Nottinghamshire */
  { id: 'playhouse', name: 'Nottingham Playhouse', town: 'Nottingham', ...NOTTS,
    platform: 'spektrix', client: 'nottinghamplayhouse', host: 'tickets.nottinghamplayhouse.co.uk', fast: true,
    site: 'https://nottinghamplayhouse.co.uk/whats-on/' },
  { id: 'lakeside', name: 'Lakeside Arts', town: 'Nottingham', ...NOTTS,
    platform: 'spektrix', client: 'lakesidearts', fast: true, site: 'https://www.lakesidearts.org.uk/' },
  { id: 'bonington', name: 'Bonington Theatre', town: 'Arnold', ...NOTTS,
    platform: 'spektrix', client: 'boningtontheatre', fast: true, site: 'https://www.boningtontheatre.co.uk/' },
  { id: 'mansfield', name: 'Palace Theatre', town: 'Mansfield', ...NOTTS,
    platform: 'spektrix', client: 'mansfieldpalacetheatre', fast: true, site: 'https://www.mansfield.gov.uk/palacetheatre' },
  { id: 'newark', name: 'Palace Theatre', town: 'Newark', ...NOTTS,
    platform: 'spektrix', client: 'newarkheritageandculture', fast: true, roomInclude: /palace/i,
    site: 'https://www.palacenewark.com/whats-on' },
  { id: 'trch-tr', name: 'Theatre Royal', town: 'Nottingham', ...NOTTS,
    platform: 'tnew', room: '^theatre royal', page: 'https://tickets.trch.co.uk/events', site: 'https://trch.co.uk/whats-on/' },
  { id: 'trch-rch', name: 'Royal Concert Hall', town: 'Nottingham', ...NOTTS,
    platform: 'tnew', room: 'concert hall', page: 'https://tickets.trch.co.uk/events', site: 'https://trch.co.uk/whats-on/' },

  /* London, read in your browser (each sits behind Queue-it) */
  { id: 'nt', name: 'National Theatre', town: 'South Bank', ...LONDON, platform: 'tnew', countDays: 60,
    page: 'https://tickets.nationaltheatre.org.uk/events', site: 'https://www.nationaltheatre.org.uk/whats-on/' },
  { id: 'oldvic', name: 'The Old Vic', town: 'Waterloo', ...LONDON, platform: 'tnew',
    page: 'https://my.oldvictheatre.com/events', site: 'https://www.oldvictheatre.com/' },
  { id: 'sadlers', name: "Sadler's Wells", town: 'Islington', ...LONDON, platform: 'tnew', countDays: 60,
    page: 'https://my.sadlerswells.com/events', site: 'https://www.sadlerswells.com/whats-on/' },

  /* The rest of the UK, London included (uk-venues.mjs) */
  ...UK_SPEKTRIX.map(([client, name, town, region]) => ({
    id: 'uk-' + client, name, town, county: region, region, platform: 'spektrix', fast: true, client,
    site: `https://system.spektrix.com/${client}/website/`,
  })),

  /* Broadway */
  { id: 'broadway', name: 'Broadway', town: 'New York', county: 'Broadway', region: 'Broadway',
    platform: 'telecharge', page: 'https://www.telecharge.com/', currency: 'USD', site: 'https://www.telecharge.com/' },
];
for (const v of VENUES) {
  v.country = v.region === 'Scotland' ? 'Scotland' : v.region === 'Wales' ? 'Wales' : v.region === 'Northern Ireland' ? 'Northern Ireland' : v.region === 'Broadway' ? 'USA' : 'England';
  v.city = v.town;
}

export const NOT_TRACKED = [
  { name: 'Concordia Theatre', town: 'Hinckley', reason: 'Its booking system was dropped from this version' },
  { name: 'West End theatres (ATG, LW, Nimax, Delfont Mackintosh)', town: 'London', reason: 'No public seat figures' },
];

export const venueById = Object.fromEntries(VENUES.map((v) => [v.id, v]));
const BROWSER = new Set(['ticketsource', 'ticketsolve', 'tnew', 'telecharge']);
export const collectedBy = (v) => (BROWSER.has(v.platform) ? 'bookmark' : 'server');
export const serverVenues = () => VENUES.filter((v) => collectedBy(v) === 'server');
export const browserVenues = () => VENUES.filter((v) => collectedBy(v) === 'bookmark');

export const label = (v) => v.name;
