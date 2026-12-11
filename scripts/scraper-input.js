// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: purple; icon-glyph: magic;
// Bear Event Scraper Configuration
// This file contains the runtime configuration for the bear event scraper system.
//
// USAGE RESTRICTIONS:
// - This is a pure JavaScript configuration file
// - Must export a default configuration object
// - Can be imported in both Scriptable and web environments
// - Keep this file environment-agnostic (no Scriptable or DOM APIs)

const scraperConfig = {
  // ───────────────────────────────────────────────────────────────────────
  // PARSERS FIRST — the list you actually browse on the phone. Run settings
  // (config) moved below the parser list; nothing else changed.
  // ───────────────────────────────────────────────────────────────────────
  parsers: [
    // NOTE: Promoter identity (shortName/socials/matchKey) and bear trust
    // (bearAffinity) live in data/promoters.json now — the enforce-mode
    // promoter registry stamps them on matched events. Parser entries here
    // are pure SOURCES (name/urls/crawl knobs); only VENUE parsers still
    // carry a metadata block (venue facts, not promoter identity).
    {
      name: "Megawoof America",
      urls: ["https://www.eventbrite.com/o/megawoof-america-18118978189"],
    },
    {
      name: "Coach After Dark",
      urls: ["https://www.eventbrite.com/o/bear-happy-hour-87043830313"],
    },
    {
      name: "Bearracuda Events",
      urls: [
        "https://bearracuda.com/",
        "https://www.eventbrite.com/o/bearracuda-21867032189",
      ],
    },
    {
      name: "CHUNK",
      urls: ["https://www.chunk-party.com"],
      // Deliberate exclusions only — /shop, /contact, /_api/ are blocked built-in
      discoveryBlockedPatterns: [
        "chunk-party.com/chunkbearandcubsocial",
        "chunk-party.com/chunk",
      ],
    },
    {
      name: "Furball",
      urls: ["https://www.furball.nyc"],
      urlDiscoveryDepth: 0,
    },
    {
      name: "Cubhouse",
      urls: ["https://linktr.ee/cubhouse"],
      discoveryBlockedPatterns: ["www.eventbrite.com/o/", "linktr.ee"],
    },
    {
      name: "Goldiloxx",
      // Homeless promoter — events scatter across ticketing platforms (links
      // rotate in their Instagram bio). Stable doors: the RedEye JSON API
      // search (self-refreshing; JSON-API pathway extracts it structurally)
      // and Sickening's own server-side search, scoped to the promoter.
      urls: [
        "https://api.redeyetickets.com/api/v1/events/search?q=goldiloxx&per_page=25",
        // `?q=` is Sickening's real search input (`<input name="q">` on the
        // events page, GET to the same path) and it filters SERVER-side —
        // verified 2026-08-04: unfiltered = 1,227,723 bytes / 453 distinct
        // /e/ links, `?q=goldiloxx` = 61,756 bytes / 2 links (both
        // goldiloxx), `?q=<nonsense>` = 0 links. Same 2 events either way,
        // 20x less page, and segmentation drops from 485 segments to ~2.
        // JSON-LD and the visible date strings both survive the filter.
        "https://sickening.events/events?q=goldiloxx",
      ],
      // Kept as a safety net for the RedEye door and any followed link. NOTE:
      // now that the sickening URL itself contains the pattern, the allowlist
      // treats that page as the promoter's own and stops filtering it — which
      // is correct (the page IS scoped to goldiloxx) but means the net is only
      // as tight as Sickening's search. Verified non-fuzzy: q=goldiloxx
      // returns goldiloxx links only. Note also that sickening JSON-LD
      // "organizer" is the VENUE, and the site soft-404s (every URL returns
      // 200 with an empty shell), so "no events" and "site broken" look alike.
      discoveryAllowedPatterns: ["goldiloxx"],
    },
    {
      name: "3 Dollar Bill",
      // Brooklyn queer venue (260 Meserole St; second space The Yard @ 270
      // Meserole Ave — per-event JSON-LD location is authoritative).
      // Squarespace, server-rendered listing, JSON-LD Event on event pages.
      // Heavy queer programming, bear events (Bear Tea) are a subset —
      // bear check filters, not alwaysBear.
      // Root since 2026-10-08 (proven that day, dry run on the scratch copy,
      // branch crawl-from-roots): from the home page the crawl reaches its /rsvp
      // collection and reads it through the Squarespace ?format=json twin of
      // that page, read one hop down as first-party (🟦 SQUARESPACE, 68 dated
      // items) — 70 events (1 bear) in 2 s; the /rsvp config read 69/1 the same
      // day. The listing is found by the site's own nav and the door by the
      // page, nothing per site.
      urls: ["https://www.3dollarbillbk.com/"],
      alwaysBear: false,
      metadata: {
        website: { value: "https://www.3dollarbillbk.com" },
        instagram: { value: "https://www.instagram.com/3dollarbillbk" },
      },
    },
    {
      name: "Rockbar",
      // West Village leather/rock bar (185 Christopher St) with heavy bear
      // programming (Gorditos, Underbear, Bears Night Out, Rockstrap). The
      // venue's own site is the identity source: Squarespace, one page per
      // party (/events/<slug>, each with a ?format=ical link).
      //
      // /calendar, NOT /events. The Squarespace /events collection has been
      // frozen since Aug 2024 (its own feed reports 0 upcoming, 7 past) and the
      // bar moved its programming to the Elfsight calendar widget the site's
      // nav actually links — 146 events with exact times, an IANA timezone and
      // real recurrence, read via collectElfsightCalendarEvents. Live dates no
      // longer depend on the Thotyssey aggregator entry below merging in.
      // Kink/pup nights are on the same calendar — bear check filters, not
      // alwaysBear.
      // Root since 2026-10-08 (proven that day, dry run on the scratch copy,
      // branch crawl-from-roots): from the home page the crawl reaches its
      // calendar and reads it through the Elfsight embed that rides on every
      // page — read once on the home page (148 published, 33 current), /calendar
      // skipped as already read — 90 events (14 bear) in 3 s; the /calendar
      // config read 90/14 the same day. The listing is found by the site's own
      // nav and the door by the page, nothing per site.
      urls: ["https://www.rockbarnyc.com/"],
      alwaysBear: false,
      siteRole: "venue",
      metadata: {
        website: { value: "https://www.rockbarnyc.com" },
        instagram: { value: "https://www.instagram.com/rockbarnyc" },
      },
    },
    // ── NYC venue sources added 2026-12-10 (coverage audit: three bear nights
    // reached the calendar only as aggregator copies; each venue's own page
    // read that day — data/source-expectations holds what was found). All
    // three are general queer rooms with a bear night among many others:
    // the bear check decides per event, never alwaysBear. ──
    {
      name: "Animal",
      // East Williamsburg queer bar (307 Meeker Av). Home of "Bears Are
      // Animals", the weekly Thursday bear night. One-page Next.js site whose
      // "What's Going On" schedule is server-rendered and stated again as a
      // JSON-LD ItemList: one MusicEvent per night that has a DJ, with ISO
      // start/end, the bar as a BarOrPub with GeoCoordinates — the JSON-LD
      // door, nothing per site. Traps: a night without a party name is
      // titled "<DJ> at ANIMAL" by the site itself (a DJ slot, not a party);
      // every night carries the same og-image.png (the logo, not a flyer) and
      // the same #schedule address, so a night has no page of its own; nights
      // with no DJ yet are schedule rows with opening hours only and are not
      // in the list. Nothing to follow: the other links are forms and the
      // privacy page.
      urls: ["https://animal.nyc/"],
      alwaysBear: false,
      siteRole: "venue",
      urlDiscoveryDepth: 0,
      metadata: {
        website: { value: "https://animal.nyc" },
        instagram: { value: "https://www.instagram.com/animal.nyc" },
      },
    },
    {
      name: "The Stonewall Inn",
      // 53 Christopher St. Squarespace, but NOT an events collection: the
      // home page shows two gallery summaries ("Featured" weekly nights and
      // "Upcoming Special Events!") whose captions are hand-typed — "FRI DEC
      // 11 / 10PM / Danny J Presents / THICC / 2nd flr/$5". No structured
      // dates and no ?format=json twin to read (the page carries no
      // collection-type-events marker, so the Squarespace door stays shut;
      // the site's robots.txt disallows that twin anyway). The cards are read
      // as text. Thicc (the bear party upstairs) is one caption among drag
      // shows and dance nights. Traps: captions state weekday + month + day
      // and never a year; the weekly cards ("MONDAY NIGHTS", "FRIDAYS 10PM")
      // are undated cadence blurbs; each card's "Read more" opens a gallery
      // item page that repeats the caption, so nothing is followed.
      // robots.txt (read 2026-12-10): `User-agent: *` Allow: / with the
      // content signal "search=yes,ai-train=no,use=reference" — this reads
      // event listings for a calendar that links back and trains nothing.
      // The host answers on the bare domain (www redirects to it).
      urls: ["https://thestonewallinnnyc.com/"],
      alwaysBear: false,
      siteRole: "venue",
      urlDiscoveryDepth: 0,
      metadata: {
        website: { value: "https://thestonewallinnnyc.com" },
      },
    },
    {
      name: "Red Eye NY",
      // 355 W 41st St, Hell's Kitchen. The room Goldiloxx and the Bear It
      // zine parties book; before this the venue was read only through the
      // Goldiloxx promoter search (q=goldiloxx on its ticket API), so a new
      // bear promoter here was invisible until an aggregator copied it.
      // WordPress + Themify Event Post: /events/ is server-rendered and each
      // dated row carries its own JSON-LD Event (name, ISO start/end, flyer,
      // description) beside its redeyetickets.com link — the JSON-LD door.
      // The Goldiloxx stanza reads the same nights from the ticket API; the
      // two records share the redeyetickets.com ticket page and fold on it.
      // Traps: the "UPCOMING EVENTS" strip repeats the first rows of the
      // "FULL EVENTS CALENDAR" list; the weekday blocks (MONDAYS … SUNDAYS)
      // are undated cadence blurbs for the house weeklies; the JSON-LD Place
      // puts the street in `name` ("Red Eye NY- 355 W 41st, NY, NY") and
      // leaves streetAddress empty.
      urls: ["https://redeyeny.com/events/"],
      alwaysBear: false,
      siteRole: "venue",
      urlDiscoveryDepth: 0,
      metadata: {
        website: { value: "https://redeyeny.com" },
      },
    },
    {
      name: "Twisted Bear",
      // discoveryOnly: true,
      urls: [
        "https://www.eventbrite.com/o/nab-events-llc-51471535173",
        "https://www.eventbrite.com/o/121474797695",
      ],
    },
    {
      name: "Dallas Eagle",
      // Venue-site repoint (2026-08-02, same shape as the Eagle LA fix in
      // #1609): the Eventbrite org page /o/77139864473 is structurally dry —
      // it lists nothing while the real events (dated "Start from:/End at:"
      // listings plus "Every Wednesday" weeklies) live on the venue's own
      // /events/ page, whose links the org-page crawl rejected as cross-host.
      // The "End at:" start-time trap is covered by #1540's end-marker gate;
      // dateless weeklies flow into the #1616 ICS-only recurrence path.
      urls: ["https://www.thedallaseagle.com/events/"],
      metadata: {
        website: { value: "https://www.thedallaseagle.com" },
        facebook: { value: "https://www.facebook.com/lonestareagle" },
        instagram: { value: "https://www.instagram.com/thedallaseagle/" },
        mastodon: { value: "https://mastodon.social/@dallaseagle" },
      },
    },
    { name: "massive.club", urls: ["https://www.massive.club"], alwaysBear: false },
    // ── Festival-week schedules 2026-07-28 (recon-verified) ─────────────
    {
      name: "Bears Sitges Week",
      // Official Bears Sitges Club programme — one long WordPress page,
      // ~45 timed activities Sept 3-13 with venues inline. Spanish text;
      // day headers carry day-of-month only (month/year stated once).
      urls: ["https://bearssitges.org/bears-sitges-week/"],
      urlDiscoveryDepth: 0, // everything on one page; discovery wanders into store/news
      ai: { classifyPages: false }, // heuristic multi-event-page is CORRECT here; the AI
      // second opinion sees "one overarching event" (festival-programme trap) and
      // reroutes to single-event extraction, whose payload window misses the schedule
    },
    {
      name: "Sitges Bear Cave",
      // The Bear Cave, Carrer de Bonaire 12 — Sitges's bear bar, the room the
      // Bears Sitges Week programme links for the BEEFMINCE and MEGAWOOF
      // nights. WordPress + The Events Calendar: the listing links its Tribe
      // REST route and ?ical=1, which the crawler adopts itself (🚪 MACHINE
      // DOOR). Its calendar holds only the festival week — six nights in
      // September 2026 on 2026-10-18, nothing upcoming — so an empty feed is
      // this source's normal state most of the year; the listing then shows
      // a "Latest Past Events" block, not upcoming rows. The feed dates each
      // after-midnight party on the morning it runs ("Thursday 10th September
      // – BEEFMINCE DISCO" starts 2026-09-11 01:00) while the title names the
      // night before. A bear bar on its own site: alwaysBear, and the curated
      // record in data/bars/sitges.json ("The Bear Cave", the feed's own
      // venue name) fills bar, address and coordinates.
      urls: ["https://sitgesbearcave.com/events/"],
      alwaysBear: true,
      siteRole: "venue",
      metadata: { website: { value: "https://sitgesbearcave.com" } },
    },
    {
      name: "Bears Events (Sitges)",
      // Bears Sitges Club's own ticket shop (the Bear Cave's footer reads
      // "Copyright - Bears Events" too): WordPress + WooCommerce + The Events
      // Calendar, so the Tribe REST route the listing links is the door. It
      // carries the ticketed festival-week extras the programme page only
      // names — the Bears Sunset Tea Dance at Hotel Mim, the Drag Brunch Bear
      // Edition at Le Patio, the VIP Zone — with venue, address, price and
      // flyer per row, where bearssitges.org gives a line of text. Six rows in
      // its whole archive on 2026-10-18 and nothing upcoming: empty is normal
      // between editions. The feed stamps every row timezone "UTC+0" although
      // the venues are in Sitges — the wall-clock times are local. The
      // promoter registry maps bearsevents.com to Bears Sitges Club.
      urls: ["https://www.bearsevents.com/events/"],
      alwaysBear: true,
    },
    {
      name: "Spooky Bear",
      // Northeast Ursamen's Provincetown Halloween weekend. 2026 schedule
      // publishes on THIS url ~Sept/Oct (2025 precedent: full text schedule,
      // venues inline, weekday-only headers — dates anchor to the announced
      // range). Idles harmlessly until then.
      urls: ["https://www.ursamen.org/spookybear"],
      urlDiscoveryDepth: 1, // follow Zeffy/ThunderTix ticket links
      discoveryBlockedPatterns: ["ursamen.org/about", "ursamen.org/contact", "ursamen.org/the-board", "ursamen.org/our-sponsors", "ursamen.org/general-events", "coming-soon", "zeffy.com/donation-form"],
    },
    {
      name: "Folsom Europe",
      // Berlin's September fetish week. folsomeurope.berlin/program/ is a
      // WordPress page whose body is ONE iframe of the festival's programme
      // on Switched's "Event Control" (ems.switchedapp.com) — server-rendered,
      // one day per page, the other days behind ?day= tabs; the parser's
      // programme door reads every day (110 cards across five days for the
      // 2026 edition). The WordPress site's own Tribe calendar holds only
      // volunteer shifts, so the programme is configured directly: it is a
      // root, so its day tabs are first-party reads although the host's
      // robots.txt disallows crawlers (owner ruling 2026-10-18, as for the
      // Google Calendar and TicketSauce feeds). Cards name their venue in
      // the title or the blurb only (the Map link is a JS shell), so the
      // bars data places them; the heading "Folsom Europe 2026" names the
      // curated festival, which lends the city. The festival is a registry
      // identity (data/promoters.json), so no metadata or alwaysBear here.
      // Between editions the programme shows the past one, which the
      // horizon drops.
      urls: ["https://ems.switchedapp.com/programme/folsomeurope"],
      // Every outbound link is the platform's tracking redirect (/url/<guid>)
      // or a map shell; nothing on the host is worth following.
      urlDiscoveryDepth: 0,
    },
    {
      name: "Bear Fuzz Fest",
      // Central PA Bears' winter bear weekend at the Eisenhower Hotel &
      // Conference Center, Gettysburg (December 10-13, 2026). A plain
      // WordPress site, no calendar plugin: the home page states the dates
      // and the hotel in prose, which is the one event it publishes. The
      // /event-schedule/ page is a tabbed programme (THURSDAY..SUNDAY) whose
      // rows carry clock times and rooms but no date anywhere on the page —
      // read alone they can only be dated by guessing, so the crawl stays on
      // the home page (see data/source-expectations/bear-fuzz-fest.json).
      // A pure source like Spooky Bear's: the festival is a registry identity
      // (data/promoters.json carries its website, facebook and bearAffinity
      // "always"), so no metadata or alwaysBear here.
      urls: ["https://bearfuzzfest.com/"],
      urlDiscoveryDepth: 0,
    },
    // ── Onboarding batch 2026-07-27 (recon-verified) — run each one alone
    // via the parser picker and review before including it in bigger runs. ──
    {
      name: "The Lumberyard",
      // Root since 2026-10-08 (proven that day, dry run on the scratch copy,
      // branch crawl-from-roots): from the home page the crawl reaches its
      // /events, /upcoming-events and /mothly-events pages (the
      // listing-vocabulary ranking puts them first) and reads it through the
      // pages themselves (static Wix HTML, no feed or widget: the AI reads the
      // cards) — 13 events (0 bear) in 1 s; the /events config read 13/0 the
      // same day. The listing is found by the site's own nav and the door by the
      // page, nothing per site.
      urls: ["https://www.thelumberyardbar.com/"],
      // Seattle bear-friendly bar (9630 16th Ave SW) with general weekly
      // programming — bear check filters, not alwaysBear.
      alwaysBear: false,
      metadata: {
        website: { value: "https://www.thelumberyardbar.com" },
      },
    },
    {
      name: "Eagle LA",
      // Venue parser, not a promoter one: eaglela.com is Eagle LA's own site
      // (The Events Calendar, JSON-LD) and it hosts many bear parties, not
      // just CubScout. This used to point at the single event page
      // /events/cub-scout-3/, which meant (a) every other Eagle LA night was
      // invisible — the archive lists BEAR HAPPY HOUR, SUNDAY BEER BUST, MEAT
      // RACK, ONYX, CUBSCOUT and more in August 2026 alone — and (b) the slug
      // was a hardcoded guess: a renamed series (cub-scout-4) would 404 and
      // the parser would go quiet without failing. The listing archive is the
      // stable entry point; the crawler reaches each occurrence from there.
      //
      // "Eagle LA" is a curated bar (data/bars/la.json), so the venue-site
      // identity path resolves the site to the venue and events keep their own
      // party names (CUBSCOUT, ONYX, …) with bar="Eagle LA" — the brand
      // prefixer is a no-op on venue-role sites. The CubScout LA PROMOTER
      // entry in scraper-promoters.js is unchanged and still claims the
      // CUBSCOUT title alias.
      //
      // /calendar/ is the MEC month grid — it lists MORE of the month than
      // the /events/ archive (25 vs 12 in Aug 2026) and is where the
      // month-feed lookahead fetches next month's grid from.
      //
      // NOT alwaysBear (owner call, 2026-08-11): the venue hosts many
      // non-bear nights, so trusted-source keep-everything would flood the
      // review pile. The bear check does over-drop flagship parties here
      // (run 20260811-132948 dropped MEAT RACK, ONYX, SUNDAY BEER BUST as
      // "no bear-specific vocabulary") — the intended remedy is persistent
      // manual bear verdicts, not alwaysBear.
      // Root since 2026-10-08 (proven that day, dry run on the scratch copy,
      // branch crawl-from-roots): from the home page the crawl reaches its
      // /calendar/ month grid (and /home/, which carries the same MEC frame) and
      // reads it through the MEC month grids and the plugin's own month feed
      // replayed to the horizon (📆 MEC GRID, 132 occurrences from 4 grids) —
      // 339 events (75 bear) in 5 s; the /events/ + /calendar/ config read
      // 339/75 the same day. The listing is found by the site's own nav and the
      // door by the page, nothing per site.
      urls: ["https://eaglela.com/"],
    },
    {
      name: "BEEFMINCE",
      // Multi-city UK (London/Brighton/Manchester/Birmingham + Sitges);
      // per-event city comes from event text; tickets link out to dice.fm.
      // Root since 2026-10-08 (proven that day, dry run on the scratch copy,
      // branch crawl-from-roots): from the home page the crawl reaches its
      // /events page and reads it through the DICE event-list widget, which
      // rides on the home page as well and is read there (🎟️ DICE, 9 rows incl.
      // a linkout) — 36 events (13 bear) in 14 s; the /events config read 36/13
      // the same day. The listing is found by the site's own nav and the door by
      // the page, nothing per site.
      urls: ["https://beefmince.com/"],
    },
    {
      name: "BeefDip",
      // Puerto Vallarta bear week; single schedule page, venues appear as
      // Google Maps links (maps-link address harvesting applies).
      // Root since 2026-10-08 (proven that day, dry run on the scratch copy,
      // branch crawl-from-roots): from the home page the crawl reaches its
      // /planned-events/ schedule page and reads it through the page itself (one
      // WordPress page with the whole programme, Google Maps links as venues; no
      // feed answered) — 29 events (27 bear) in 139 s; the /planned-events/
      // config read 29/27 the same day. The listing is found by the site's own
      // nav and the door by the page, nothing per site.
      urls: ["https://beefdip.com/"],
    },
    {
      name: "Bear it MTL",
      // Montreal (Sugar Bear Weekend organizer); The Events Calendar with
      // JSON-LD + Offers; also lists Toronto/Paris events — city per event.
      urls: ["https://www.bearitmtl.com/events/"],
    },
    {
      name: "Club Chub",
      // Touring chub/chaser series; Eventbrite links sit in the site's own
      // static HTML. Do NOT use the Eventbrite org page — it's CCBC Resort's
      // venue account and would pull non-Club-Chub events.
      // Root since 2026-10-08 (proven that day, dry run on the scratch copy,
      // branch crawl-from-roots): from the home page the crawl reaches its
      // /event-list page and reads it through the Wix Events widget, which rides
      // on the home page as well and is read there (🟪 WIX EVENTS, 5 rows);
      // /event-list is reached and read as a page — 20 events (5 bear) in 67 s;
      // the /event-list config read 15/5 the same day. The listing is found by
      // the site's own nav and the door by the page, nothing per site.
      urls: ["https://www.clubchubusa.com/"],
    },
    {
      name: "The Bear Calendar",
      // Automation switched on 2026-09-19: the hand runs of that day showed
      // the first-run verification below holding (12 aggregator dupes
      // merged by ticket-url identity, websites the original hosts).
      // Aggregator (Astro, server-rendered). The listing links /feed.ics and
      // serves /feed.json — the crawler finds that door itself (🚪 MACHINE
      // DOOR) and reads the whole upcoming set in one request: title, venue,
      // city/country, ticket_url (the original ticketing/promoter link),
      // website_url, image, rrule. The feed labels local wall-clock times
      // "UTC"; the JSON-API reader verifies that against the site's own
      // event page and reads them as local time (🕒 FEED CLOCK).
      // First-run verification: Megawoof/Twisted Bear dupes must dedup via
      // ticket-url identity; websites must be original URLs, never this host.
      // siteRole "aggregator": used for DISCOVERY only. Its records never
      // link back here, lose every contested field to the event's own
      // source, and never change a field a saved event already has.
      siteRole: "aggregator",
      urls: ["https://thebearcalendar.com/events/"],
      alwaysBear: true,
      urlDiscoveryDepth: 1,
      maxAdditionalUrls: 60,
    },
    {
      name: "Thotyssey",
      // Aggregator (NYC nightlife calendar, hosted on Tockify). The
      // bear-tagged JSON feed replays browser-free: title, epoch-millis
      // times with tzid, venue name (`place`) and full address per row, so
      // venues (Rockbar, Eagle NYC, 3 Dollar Bill …) are attributed without
      // any venue role here. Rows are pre-expanded occurrences; the feed
      // serves 100 per request (server-capped; metaData.hasNext signals
      // more), ≈3–4 weeks for this tag, refreshed every run — startms=
      // paging exists if a longer horizon is ever wanted. Editorial tag, so
      // the bear check still decides, not alwaysBear. Run selection belongs
      // to the picker (no static automationEnabled flag here).
      // siteRole "aggregator": used for DISCOVERY only. Its records never
      // link back here, lose every contested field to the event's own
      // source, and never change a field a saved event already has.
      siteRole: "aggregator",
      aggregatorHosts: ["thotyssey.com", "tockify.com"],
      urls: ["https://tockify.com/api/ngevent?max=100&calname=thotyssey&tags=bears"],
      alwaysBear: false,
    },
    {
      name: "Bear World Magazine",
      // Bear press (WordPress). Its "events" category is one request: the
      // site's own REST posts endpoint answers the ten latest articles with
      // their bodies. Most are recaps and announcements; the monthly
      // roundups ("Bear nights and events in the USA & Canada this July!")
      // list a hundred nights as one sentence each under a heading per city,
      // and run/festival announcements carry their schedules the same way.
      // The article-feed door turns the payload into pages and the
      // listing-prose reader reads the sentences — nothing here names a
      // month, a city or a post. Editorial, so the bear check decides.
      // siteRole "aggregator": discovery only — records never link back
      // here and lose every contested field to the event's own source.
      siteRole: "aggregator",
      aggregatorHosts: ["bearworldmag.com"],
      urls: ["https://bearworldmag.com/wp-json/wp/v2/posts?categories=10&per_page=10&_fields=id,date,modified,link,title,content"],
      urlDiscoveryDepth: 0,
      alwaysBear: false,
    },
    // ── Added 2026-09-12 from promoter discovery (organizers behind events
    // the aggregators already carried). Each is read through a door the
    // crawler finds itself — no per-site code.
    {
      name: "Mass Bears and Cubs",
      // Boston bear club (Squarespace). /events?format=json is the whole
      // collection: Bear Tea 3rd Sun, Alley Bears 4th Sat, Trivia 3rd Thu,
      // Belly Party. A bear club: everything it lists is a bear event.
      // Root since 2026-10-08 (proven that day, dry run on the scratch copy,
      // branch crawl-from-roots): from the home page the crawl reaches its
      // /events collection and reads it through the Squarespace ?format=json
      // twin of that page, read one hop down (🟦 SQUARESPACE, 48 dated items;
      // the home page's own twin answers no items and releases the claim) — 113
      // events (53 bear) in 38 s; the /events config read 64/48 the same day.
      // The listing is found by the site's own nav and the door by the page,
      // nothing per site.
      urls: ["https://www.massbearsandcubs.org/"],
      alwaysBear: true,
      metadata: { website: { value: "https://www.massbearsandcubs.org" } },
    },
    {
      name: "Powerhouse Bar",
      // SF leather/cruise bar (WordPress + The Events Calendar). The Tribe
      // REST door answers the whole calendar (57 rows / 2 pages); Chub Rub
      // 3rd Sat is the bear night, the rest goes through the bear check.
      // Root since 2026-10-08 (proven that day, dry run on the scratch copy,
      // branch crawl-from-roots): from the home page the crawl reaches its
      // /events/ listing and reads it through the Tribe REST door
      // (/wp-json/tribe/events/v1/events, a well-known route the home page's
      // WordPress markers point at — 34 rows) — 34 events (1 bear) in 12 s; the
      // /events/ config read 34/1 the same day. The listing is found by the
      // site's own nav and the door by the page, nothing per site.
      urls: ["https://powerhousebar.com/"],
      alwaysBear: false,
      siteRole: "venue",
      metadata: { website: { value: "https://powerhousebar.com" } },
    },
    {
      name: "Eagle Wilton Manors",
      // Fort Lauderdale leather bar (WordPress + Tribe; weekday series
      // pre-expanded: 550 rows / 11 pages, read to the 90-day horizon).
      // HONEY POT 3rd Wed is the bear night; kink/pup nights dominate.
      urls: ["https://eaglebarwm.com/calendar2/"],
      alwaysBear: false,
      siteRole: "venue",
      metadata: { website: { value: "https://eaglebarwm.com" } },
    },
    {
      name: "C'mon Everybody",
      // Brooklyn venue (Squarespace shell + DICE widget; the partner key is
      // origin-scoped, so the feed is fetched with the site's own Origin).
      // Bear Belly and GRUNT are the bear nights among ~30 shows a month.
      // Root since 2026-10-08 (proven that day, dry run on the scratch copy,
      // branch crawl-from-roots): from the home page the crawl reaches /events
      // and reads it through the DICE event-list widget read on that page (🎟️
      // DICE, 31 rows) — 43 events (0 bear) in 7 s; the /events config read 43/0
      // the same day. The listing is found by the site's own nav and the door by
      // the page, nothing per site.
      urls: ["https://www.cmoneverybody.com/"],
      alwaysBear: false,
      siteRole: "venue",
      metadata: { website: { value: "https://www.cmoneverybody.com" } },
    },
    {
      name: "Eagle London",
      // Wix Events: the homepage warmup blob lists every upcoming night
      // (Bear Bash 2nd Fri, Horse Meat Disco, 3310).
      urls: ["https://www.eaglelondon.com/"],
      alwaysBear: false,
      siteRole: "venue",
      metadata: { website: { value: "https://www.eaglelondon.com" } },
    },
    {
      name: "Eagle Manchester",
      // Wix Events (/eventlist warmup blob, first page of the widget —
      // Manbears Social 2nd Sat, Beareoke weekly).
      // Root since 2026-10-08 (proven that day, dry run on the scratch copy,
      // branch crawl-from-roots): from the home page the crawl reaches
      // /eventlist and reads it through the Wix Events widget read on that page
      // with its own pager (🟪 WIX EVENTS, 27 rows) — 57 events (4 bear) in 23
      // s; the /eventlist config read 58/4 the same day. The listing is found by
      // the site's own nav and the door by the page, nothing per site.
      urls: ["https://www.eaglemanchester.com/"],
      alwaysBear: false,
      siteRole: "venue",
      metadata: { website: { value: "https://www.eaglemanchester.com" } },
    },
    // ── Sources added 2026-09-19 (one cached probe per site, see the
    // data/source-expectations stubs for the doors found) ──
    {
      name: "Eagle Portland",
      // 835 N Lombard, Portland. Next.js + Sanity CMS, rendered server-side:
      // the /events listing is static HTML carrying every dated occurrence
      // (14 recurring nights, ~90 dated links a quarter, each linking its own
      // /events/<slug>?date= page). No widget, no feed.
      // Root since 2026-10-08 (proven that day, dry run on the scratch copy,
      // branch crawl-from-roots): from the home page the crawl reaches its
      // /events listing and reads it through the page itself (Next.js
      // server-rendered: every dated occurrence with its own
      // /events/<slug>?date= page; no feed) — 118 events (6 bear) in 2 s; the
      // /events config read 104/6 the same day. The listing is found by the
      // site's own nav and the door by the page, nothing per site.
      urls: ["https://www.eagleportland.com/"],
      alwaysBear: false,
      siteRole: "venue",
      metadata: { website: { value: "https://www.eagleportland.com" } },
    },
    {
      name: "Jackhammer",
      // Rogers Park leather/bear bar (2Bears Tavern Group). The Squarespace
      // /events page only mounts the TicketSauce widget
      // (sickening.events/js/events/widget.js — TsEventWidget.fetchEvents with
      // the site's pid/oid); the widget's own JSON door, replayed with its
      // default arguments, lists every upcoming event with local times, IANA
      // timezone, address, coordinates, artwork and the sickening.events page.
      // Rows are an id-keyed map of { Event, Logo, Organization } envelopes —
      // the JSON-API reader unwraps both shapes generically. The feed is the
      // complete statement, so the event pages are not crawled.
      urls: ["https://events.ticketsauce.com/events/events_by_organization/60a71c30-a1e8-48e8-a5b0-1f640ad1e030/69c6fe8a-a974-4c8f-b95a-61830a1e61fc/0/0/0/false/false/true/true/0"],
      alwaysBear: false,
      siteRole: "venue",
      urlDiscoveryDepth: 0,
      metadata: { website: { value: "https://jackhammerchicago.com" } },
    },
    {
      name: "The SoFo Tap",
      // Andersonville's bear bar (2Bears Tavern Group): Bearaoke, Nerd Bear
      // Trivia, GRRR, Doggy Days. Same TicketSauce widget door as Jackhammer,
      // this organization's oid.
      urls: ["https://events.ticketsauce.com/events/events_by_organization/60a71c30-a1e8-48e8-a5b0-1f640ad1e030/69c6fe24-2598-420b-a938-7cae0a1e635e/0/0/0/false/false/true/true/0"],
      alwaysBear: false,
      siteRole: "venue",
      urlDiscoveryDepth: 0,
      metadata: { website: { value: "https://thesofotap.com" } },
    },
    {
      name: "Meeting House Tavern",
      // Andersonville LGBTQIA+ tavern (2Bears Tavern Group): free weekly
      // socials, karaoke, bingo. Same TicketSauce widget door, this
      // organization's oid — the bear check decides what is ours.
      urls: ["https://events.ticketsauce.com/events/events_by_organization/60a71c30-a1e8-48e8-a5b0-1f640ad1e030/69c6fe50-50d4-48fb-9a04-12a60a1e618f/0/0/0/false/false/true/true/0"],
      alwaysBear: false,
      siteRole: "venue",
      urlDiscoveryDepth: 0,
      metadata: { website: { value: "https://meetinghousetavern.com" } },
    },
    {
      name: "GRUNT",
      // "BIG Beats. BIG GUYS. BIG Sleaze." — SF (The Stud) and Brooklyn
      // parties. Squarespace, static: the home page states the next Folsom
      // date, venue and ticket link; /brooklyn the New York edition.
      urls: ["https://gruntparty.monster/", "https://gruntparty.monster/brooklyn"],
    },
    {
      name: "CCBC Resort Hotel",
      // Cathedral City men's resort (68300 Gay Resort Dr): pool parties and
      // the Palm Springs editions of touring parties, all ticketed through
      // its Eventbrite organizer page (the same __NEXT_DATA__ door the other
      // Eventbrite organizers use). Club Chub's own site stays the Club
      // Chub source; a night listed on both dedups by ticket identity.
      urls: ["https://www.eventbrite.com/o/ccbc-resort-hotel-30560403776"],
      alwaysBear: false,
      siteRole: "venue",
    },
    {
      name: "Lodge NY",
      // NYC sex parties for bears, cubs, daddies and friends (The Bear
      // Party, Dads 'n' Lads, Workman's Lunch, Blow Buddies …). lodgeny.com
      // is a JavaScript shell whose only calendar is an embedded public
      // Google Calendar (src=info@lodgeny.com); its iCalendar export is the
      // door — read as a feed (weekly RRULEs expand into dated nights, the
      // archive of ended series is dropped). Titles carry the venue's
      // street address; the address-tail rule strips it at final build.
      // Not every party on the calendar is a bear party — bear check decides.
      // A curated promoter (data/promoters.json carries its website): its
      // feed's event names take the brand — "Lodge NY: The Bear Party".
      urls: ["https://calendar.google.com/calendar/ical/info%40lodgeny.com/public/basic.ics"],
    },
    {
      name: "Eagle NYC",
      // 554 W 28th St. WordPress + The Events Calendar: the listing page links
      // its Tribe REST route (wp-json/tribe/events/v1/events), which the crawler
      // adopts itself (🚪 MACHINE DOOR) — 453 upcoming rows on 2026-09-19, the
      // bar posts every DJ night. Read to the feed horizon.
      // Root since 2026-10-08 (proven that day, dry run on the scratch copy,
      // branch crawl-from-roots): from the home page the crawl reaches its
      // /calendarofevents/ listing and reads it through the Tribe REST door
      // (/wp-json/tribe/events/v1/events, 50 of 454 rows per page, paged to the
      // horizon) — 98 events (10 bear) in 15 s; the /calendarofevents/ config
      // read 98/10 the same day. The listing is found by the site's own nav and
      // the door by the page, nothing per site.
      urls: ["https://eagle-ny.com/"],
      alwaysBear: false,
      siteRole: "venue",
      metadata: { website: { value: "https://eagle-ny.com" } },
    },
    {
      name: "SF Eagle",
      // 398 12th St. WordPress, static: /events/ lists every dated night with
      // times and a /events/<slug>/ page each (60 on 2026-09-19), plus a Google
      // Calendar / .ics link the crawler can adopt.
      // Root since 2026-10-08 (proven that day, dry run on the scratch copy,
      // branch crawl-from-roots): from the home page the crawl reaches its
      // /events/ listing and reads it through the page itself (server-rendered
      // rows, 60 on the day; no feed on this host — the webcal export lives on
      // wp.sf-eagle.com, another host, and is not probed) — 91 events (19 bear)
      // in 170 s; the /events/ config read 75/18 the same day. The listing is
      // found by the site's own nav and the door by the page, nothing per site.
      urls: ["https://www.sf-eagle.com/"],
      alwaysBear: false,
      siteRole: "venue",
      metadata: { website: { value: "https://www.sf-eagle.com" } },
    },
    {
      name: "Lone Star Saloon",
      // 1354 Harrison St — the SF bear bar. Squarespace events collection
      // (/new-events-1/<yyyy>/<m>/<d>/<slug>, 44 dated pages on 2026-09-19,
      // each with Google Calendar / ICS links); the collection's ?format=json
      // twin is the structured door.
      urls: ["https://www.lonestarsf.com/new-events-1"],
      alwaysBear: false,
      siteRole: "venue",
      metadata: { website: { value: "https://www.lonestarsf.com" } },
    },
    {
      name: "The Stud",
      // 1123 Folsom St, SoMa. A general queer venue that hosts bear parties
      // (Bear Happy Hour SF, GRUNT, Bark Before Dark were on its calendar in
      // September 2026). Squarespace events collection (/calendar/<slug>, 38
      // cards on 2026-09-30, 8 upcoming) — same door shape as Lone Star.
      // Root since 2026-10-08 (proven that day, dry run on the scratch copy,
      // branch crawl-from-roots): from the home page the crawl reaches its
      // /calendar collection and reads it through the Squarespace ?format=json
      // twin of that page, read one hop down as first-party (🟦 SQUARESPACE, 45
      // dated items) — 82 events (3 bear) in 39 s; the /calendar config read
      // 63/2 the same day. The listing is found by the site's own nav and the
      // door by the page, nothing per site.
      urls: ["https://www.studsf.com/"],
      alwaysBear: false,
      siteRole: "venue",
      metadata: { website: { value: "https://www.studsf.com" } },
    },
    {
      name: "The Cuff Complex",
      // 1533 13th Ave, Seattle. Squarespace events collection (/events/<slug>,
      // 42 dated pages on 2026-09-19) — same door shape as Lone Star.
      // Root since 2026-10-08 (proven that day, dry run on the scratch copy,
      // branch crawl-from-roots): from the home page the crawl reaches its
      // /events collection and reads it through the Squarespace ?format=json
      // twin of that page, read one hop down as first-party (🟦 SQUARESPACE, 46
      // dated items) — 81 events (0 bear) in 9 s; the /events config read 62/0
      // the same day. The listing is found by the site's own nav and the door by
      // the page, nothing per site.
      urls: ["https://cuffcomplex.com/"],
      alwaysBear: false,
      siteRole: "venue",
      metadata: { website: { value: "https://cuffcomplex.com" } },
    },
    {
      name: "Akbar",
      // 4356 Sunset Blvd, Silver Lake. WordPress: /upcoming-events/ lists the
      // month's parties with an /event/<slug>/ page each (18 on 2026-09-19,
      // Bears in Space's lot parties among them).
      // Root since 2026-10-08 (proven that day, dry run on the scratch copy,
      // branch crawl-from-roots): from the home page the crawl reaches its
      // /upcoming-events/ listing and reads it through the page itself (18
      // server-rendered cards and their /event/<slug>/ pages; no feed on this
      // host) — 38 events (0 bear) in 16 s; the /upcoming-events/ config read
      // 31/0 the same day. The listing is found by the site's own nav and the
      // door by the page, nothing per site.
      urls: ["https://akbarsilverlake.com/"],
      alwaysBear: false,
      siteRole: "venue",
      metadata: { website: { value: "https://akbarsilverlake.com" } },
    },
    {
      name: "Atlanta Eagle",
      // 1492 Piedmont Ave NE. WordPress: /events/ lists dated nights with full
      // start/end times and an /event/<slug>/ page each (16 on 2026-09-19).
      urls: ["https://atlantaeagle.com/events/"],
      alwaysBear: false,
      siteRole: "venue",
      metadata: { website: { value: "https://atlantaeagle.com" } },
    },
    {
      name: "The Heretic",
      // 2069 Cheshire Bridge Rd NE, Atlanta. WordPress, static: /events/ is a
      // weekly schedule (Pup Night, Thursday Country …) plus the month's dated
      // specials with ticket links.
      urls: ["https://hereticatlanta.com/events/"],
      alwaysBear: false,
      siteRole: "venue",
      metadata: { website: { value: "https://hereticatlanta.com" } },
    },
    {
      name: "Black Eagle Toronto",
      // 457 Church St. Squarespace one-pager whose EVENTS section is an
      // Elfsight calendar widget (elfsight-app-e5a158fb-…), read by
      // collectElfsightCalendarEvents like Rockbar's.
      urls: ["https://www.blackeagletoronto.com/"],
      alwaysBear: false,
      siteRole: "venue",
      metadata: { website: { value: "https://www.blackeagletoronto.com" } },
    },
    {
      name: "Camp Out Poconos",
      // LGBTQ+ campground, East Stroudsburg PA: theme weekends on an Elfsight
      // calendar widget at /calendar/.
      // Root since 2026-10-08 (proven that day, dry run on the scratch copy,
      // branch crawl-from-roots): from the home page the crawl reaches
      // /calendar/ and reads it through the Elfsight calendar widget read on
      // that page one hop down (🗓️ ELFSIGHT, 11 published) — 35 events (4 bear)
      // in 12 s; the /calendar/ config read 35/4 the same day. The listing is
      // found by the site's own nav and the door by the page, nothing per site.
      urls: ["https://campoutpoconos.com/"],
      alwaysBear: false,
      siteRole: "venue",
      metadata: { website: { value: "https://campoutpoconos.com" } },
    },
    {
      name: "South Seattle Bear Social",
      // Seattle bear social (GLOW, Bear Pride, drag trivia brunch) — all
      // ticketed on TicketLeap. The organization page is a JavaScript shell;
      // its bundle reads this JSON door (…/api/organization-listing/<org>/
      // upcoming → { listings: [...], hasMore }). Rows name the event
      // `listing_title`, state local start/end, venue_name/venue_city and a
      // protocol-relative image — all read generically by the JSON-API
      // reader. Empty between parties (0 upcoming on 2026-09-20; five past
      // listings through 2026-07-31 on the /past twin).
      // The social's own site (owner, 2026-09-30) lists every upcoming
      // Sunday on its homepage — one <article class="event-item"
      // data-event-date> per date with "27 SEP 2026 @ 2p-7p" and a blurb,
      // themed Sundays named apart ("TOTALLY TERRIFYING 80S HALLOWEEN",
      // "NAUGHTY SANTA SOCIAL @ 2p-9p") and skipped weeks simply absent.
      // The /events/* pages are prose about the series, not listings.
      // Static Astro build: no feed, no JSON-LD, no per-event pages. The
      // apex southseattlebearsocial.com (the sitemap's host) is a different
      // build — a Squarespace shell whose robots disallow everything — so
      // the source is the www.southseattlebears.com host, which answers.
      urls: [
        "https://events.ticketleap.com/api/organization-listing/southseattlebearsocial/upcoming",
        "https://www.southseattlebears.com/",
      ],
      urlDiscoveryDepth: 0,
    },
    {
      name: "XL Bears",
      // Seattle social group for bears and admirers ("usually doing something
      // every week": game night, spa day, XL Bear Bust, hikes). xlbears.org's
      // calendar page embeds — and publishes the address of — its public
      // Google Calendar; the iCalendar export is the door, read as a feed
      // (RRULEs become dated nights, the archive is dropped), exactly like
      // Lodge NY. Socials, not ticketed parties: no ticket links, no flyers.
      urls: ["https://calendar.google.com/calendar/ical/xl.bears.seattle%40gmail.com/public/basic.ics"],
      alwaysBear: true,
      metadata: { website: { value: "https://xlbears.org" } },
    },
    {
      name: "Precinct DTLA",
      // Venue parser (curated bar "Precinct LA"). The calendar page is an
      // EventON frame: the month's events arrive from the plugin's own AJAX
      // call, which the crawler replays (📅 EVENTON) — the page opens on two
      // months and later months are walked to the usual horizon. Each card
      // carries its own page, flyer and wall-clock times. Hosts Club Chub,
      // Bearded Pig Disco and plenty that is not bear: the bear check decides.
      // Root since 2026-10-08 (proven that day, dry run on the scratch copy,
      // branch crawl-from-roots): from the home page the crawl reaches its
      // /calendar/ page and reads it through the EventON calendar (📅 EVENTON,
      // 92 cards — the home page carries the same frame) — 190 events (7 bear)
      // in 15 s; the /calendar/ config read 190/7 the same day. The listing is
      // found by the site's own nav and the door by the page, nothing per site.
      urls: ["https://precinctdtla.com/"],
      metadata: { website: { value: "https://precinctdtla.com" } },
    },
    {
      name: "Woofs Atlanta",
      // Venue parser (curated bar "Woofs Atlanta", Atlanta's gay sports bar).
      // Same EventON calendar as Precinct DTLA, older plugin (its AJAX call
      // goes through admin-ajax). A quiet calendar — about a card a month —
      // so the crawl stays on the calendar and the cards' own pages instead
      // of wandering the menu and ordering pages. The bear check decides.
      urls: ["https://woofsatlanta.com/calendar/"],
      urlDiscoveryDepth: 0,
      metadata: { website: { value: "https://woofsatlanta.com" } },
    },
    // ── Sources added 2026-10-18 (owner-approved from the discovery audit;
    // one cached read per door, see data/source-expectations) ──
    {
      name: "The Boatslip",
      // Provincetown's tea-dance resort (161 Commercial St), a Shopify site.
      // /pages/events carries an Elfsight calendar widget — Rockbar's door,
      // read by collectElfsightCalendarEvents: the boot payload holds the
      // widget's whole history (232 entries on 2026-10-18: 11 nights left in
      // 2026, the entire 2027 season already dated, the rest archive). Bear
      // Week and Spooky Bear teas sit among general ones: the bear check
      // decides. Everything is in the widget, and the rest of the site is
      // rooms, dining and a store, so the crawl stays on the configured page.
      urls: ["https://theboatslip.com/pages/events"],
      urlDiscoveryDepth: 0,
      alwaysBear: false,
      siteRole: "venue",
      metadata: { website: { value: "https://theboatslip.com" } },
    },
    {
      name: "Red Room Ptown",
      // Provincetown cabaret and nightclub (258 Commercial St) on Seat
      // Engine. /events is the "Upcoming Events" list: every show with its
      // weekday date, time and copy, and the page's JSON-LD (a Place whose
      // `Events` list holds one Event per show, with the show's own
      // /shows/<id> page and headshot) is read by the structured-data path
      // without AI. /calendar carries the same block over a month grid that
      // never states its month in text, so the list page is the door. Each
      // card's /events/<id> link answers with this same list (a redirect),
      // so the crawl stays on the page; the shows' own /shows/<id> pages are
      // still read as ticket-link enrichment (one request a show, each with
      // the same JSON-LD). Hosts Furball, Belly and Spooky Bear nights among
      // comedy and cabaret: the bear check decides.
      urls: ["https://redroom.club/events"],
      urlDiscoveryDepth: 0,
      alwaysBear: false,
      siteRole: "venue",
      metadata: { website: { value: "https://redroom.club" } },
    },
    {
      name: "Crown & Anchor",
      // Provincetown's biggest gay venue (247 Commercial St: cabaret, the
      // Wave bar, the Vault leather bar, Paramount dance floor) on
      // WordPress + The Events Calendar. The /events/ listing links the
      // Tribe REST door (/wp-json/tribe/events/v1/events), which answers
      // every published date on one page (19 rows on 2026-10-30, all of
      // them the Spooky Bear weekend: the Vault's three nights, the Crown
      // Ghouls and Tryster Act brunch seatings, Motherdisco, Death Becomes
      // Them, Witch Perfect, piano nights). Rows carry the show's own
      // /event/<slug>/ page and poster; the feed's venue list is empty, so
      // the curated bar (data/bars/ptown.json, this website) gives the
      // place. Spooky Bear parties share the house with drag, piano and
      // cabaret: the bear check decides. Until 2026-10-30 its parties
      // reached the calendar only as Gathr and tryst.events copies.
      urls: ["https://onlyatthecrown.com/events/"],
      alwaysBear: false,
      siteRole: "venue",
      metadata: { website: { value: "https://onlyatthecrown.com" } },
    },
    {
      name: "Two Tons of Fun",
      // London and Manchester body-positive pop night for chubs, chasers and
      // admirers (since 2021). A static one-page site: its JSON-LD carries
      // an EventSeries and the next night as an Event (date-only start, the
      // venue's name and city, the OutSavvy ticket link as the offer), and
      // the page text repeats the date and venue. Tickets sell on OutSavvy,
      // whose event page carries the clock (21:00-03:00) and the full
      // address but dates its JSON-LD to the night's FIRST edition (2023),
      // a recurring-listing trap (data/source-expectations/two-tons-of-fun.json).
      // Identity (website, Instagram, always-bear) comes from the promoter
      // registry entry (data/promoters.json), as for every registered brand.
      urls: ["https://twotonsoffun.co.uk/"],
    },
    {
      name: "Spa Excess",
      // Toronto bathhouse (105 Carlton St). WordPress home page with an
      // EventON calendar frame — Precinct DTLA's door (📅 EVENTON): the
      // month's cards come from the plugin's own AJAX call, replayed with
      // the page's nonce, later months walked to the usual horizon. The
      // plugin pre-expands its weekly nights into dated cards (Bears in
      // Excess, Naked Night, CLIMAX! Fridays, Latin Night, Happy Hour). The
      // cards' times print with a fixed +0:00 that the reader drops in
      // favour of the venue's own clock. General programming: the bear
      // check decides. The rest of the site is rooms, rates and policies, so
      // the crawl stays on the home page and the cards' own pages, like
      // Woofs Atlanta's — a dozen distinct event pages a run on top of the
      // four month replays.
      urls: ["https://spaexcess.com/"],
      urlDiscoveryDepth: 0,
      alwaysBear: false,
      siteRole: "venue",
      metadata: { website: { value: "https://spaexcess.com" } },
    },
    {
      name: "Gathr",
      // Aggregator for bear-week crowds (Provincetown Bear Week, Fire Island
      // Bear Weekend, Dore Alley, Folsom, plus NYC regulars). A React app with
      // no feed and no API: the whole event list is written into its script
      // bundle as object literals. The crawler reads the shell, finds no
      // endpoint, and reads the bundle's own data instead (🚪 SPA DOOR …
      // "ships its events inside its own bundle") — two requests per run.
      // Dates print without a year ("Sep 19"); the reader anchors them to the
      // season the rest of the list states. Links are the original
      // ticket/promoter pages — this host must never become a website.
      // Its New York list is bear parties; its Folsom and Dore Alley lists are
      // the whole leather week (Magnitude, Real Bad …), so the bear check
      // decides and the rest waits in the deck's Not bear pile.
      // siteRole "aggregator": used for DISCOVERY only. Its records never
      // link back here, lose every contested field to the event's own
      // source, and never change a field a saved event already has.
      siteRole: "aggregator",
      urls: ["https://gathrparty.com/"],
      alwaysBear: false,
      urlDiscoveryDepth: 0,
    },
    {
      name: "whereto.party",
      // Aggregator for nightlife worldwide (42 cities across Asia-Pacific,
      // Europe and the Americas), submitted by organizers. Server-rendered
      // Next.js. /cities is the directory: it links every city page, and
      // each city page carries ~20 cards (title, city · venue, date · time,
      // price, flyer, a link to its own event page) out to about a month,
      // no paging. The crawl follows the directory's city links itself — a
      // city they add appears here on its own, nothing to maintain. The
      // generic card splitter reads the cards. General nightlife — the bear
      // check decides. siteRole "aggregator": discovery only.
      siteRole: "aggregator",
      urls: ["https://whereto.party/cities"],
      urlDiscoveryDepth: 1,
      discoveryAllowedPatterns: ["whereto.party/in/"],
      maxAdditionalUrls: 60,
      alwaysBear: false,
    },
    {
      name: "Bear Brum",
      // Birmingham's bear festival (late September). bearbrum.com is a Wix
      // Events site: the page's own warmup blob carries the weekend pass as
      // one dated event with its Wix event page and flyer (the Wix reader).
      // The festival's nights (Dandy, BEEFMINCE at The Hub) are sold by other
      // promoters and arrive through them.
      urls: ["https://www.bearbrum.com/"],
      alwaysBear: true,
      metadata: {
        website: { value: "https://www.bearbrum.com" },
        instagram: { value: "https://www.instagram.com/bear_brum_festival" },
      },
    },
    {
      name: "Xposure Events",
      // Eventbrite organizer behind Western Xposure (Fall, XXL, the X-mas
      // Holiday Bear Retreat) at CCBC Resort Hotel. The organizer page lists
      // every upcoming event with its ticket page — the same door as
      // Megawoof America and Bearracuda. Their events reached us only as The
      // Bear Calendar's copies; this is the organizer's own statement.
      urls: ["https://www.eventbrite.com/o/25444337255"],
      alwaysBear: true,
    },
    {
      name: "Bearhood Berlin",
      // Berlin bear party brand (Monster Bash, PLAY, Naughty!). Its own site
      // bearhood.de is a JavaScript app: the events listing arrives empty
      // and is filled in the browser from the site's database, so a plain
      // read of /events finds nothing (proven 2026-10-10: 0 rows from /de/events
      // and /en/events, and a crawl from the root wandered into its venues'
      // sites). The door that can be read is its Eventbrite organizer page —
      // the same door as Megawoof America and Bears of London — which carries
      // every ticketed night with its ticket page (that day: Bearhood Monster
      // Bash, Oct 31, Mikropol). Nights sold only on bearhood.de itself are
      // not reached by this door.
      urls: ["https://www.eventbrite.de/o/bearhood-berlin-46125221123"],
    },
    {
      name: "Bears of London",
      // Bears of London Network — a London social group (meet-ups, meals,
      // trips) that announces on Instagram and in a Facebook group, both
      // behind a login. Its Eventbrite organizer page is the one door that
      // can be read: every ticketed meet-up lands there with its ticket page
      // — the same door as Megawoof America and Xposure Events. A few events
      // a year; zero upcoming is this source's normal state between them.
      urls: ["https://www.eventbrite.com/o/64998384913"],
    },
    // ── Sources added 2026-10-18 (owner-approved from the discovery audit;
    // each door read once from the live site that day — the
    // data/source-expectations files hold what was found) ──
    {
      name: "Bears of San Francisco",
      // SF bear club (Squarespace, founded 1994). /events is the club's
      // events collection — the same door as Mass Bears and Cubs: the page's
      // ?format=json twin carries every upcoming item with its epoch times,
      // flyer and page, and each item page serves ?format=ical. The Bear
      // Calendar carried its Bearrison Street Fair and deadlift competition
      // as copies; this is the club's own statement. On 2026-10-18 the
      // collection held nothing upcoming (the 2026 fair had been the day
      // before) and 142 past items, 30 a page — zero upcoming is this club's
      // normal state between postings. A bear club, so everything it lists
      // is a bear event: bearAffinity "always" in data/promoters.json, which
      // also holds the club's site and socials (a registry identity carries
      // no metadata or alwaysBear here).
      urls: ["https://www.bosf.org/events"],
    },
    {
      name: "Urban Bear",
      // NYC promoter: Urban Bear NYC (four September days ending in the
      // Street Fair) and Fire Island Bear Weekend (June). Squarespace with
      // no events collection — the home page's own ?format=json twin is a
      // plain page with no items — so each weekend's schedule is
      // hand-written text on its page: the home page carries the NYC
      // schedule (night, venue, street address, hour and price), /fibw the
      // Fire Island one, both in the site's own nav; tickets are Eventbrite
      // links. On 2026-10-18 both pages still showed the 2026 editions,
      // already past; the next dates arrive on the same pages. Already a
      // curated promoter (data/promoters.json, bearAffinity "always"); Bear
      // World Magazine and Gathr carried 16 copies — this is the promoter's
      // own statement.
      // The home page also carries sponsor logos linking to venue sites
      // (rockbarnyc.com among them); followed, the Elfsight reader turned
      // Rockbar's whole calendar into 107 "Urban Bear" events in a solo
      // validation run (2026-10-18). Discovery stays on the promoter's own
      // pages; Rockbar is its own source.
      urls: ["https://www.theurbanbear.com/"],
      discoveryAllowedPatterns: ["theurbanbear.com"],
    },
    {
      name: "Bear Jamboree",
      // Orlando's bear weekend (early June: Crowne Plaza pool parties,
      // Riptide at Typhoon Lagoon, Bearlicious at Hyatt Place). Wix. The
      // audit proposed /tickets, but on 2026-10-18 that page served nothing
      // beyond the nav: Wix Events & Tickets is installed, yet no page of
      // the site carries an event-list section in its warmup blob, so the
      // Wix reader has nothing to read until the next edition goes on sale.
      // The weekend's content hangs off the home page instead: EVENTS →
      // /events (the party names, each with its page: /tbt, /riptide, /red,
      // /comedy-show), plus a /schedule page that only the sitemap names.
      // Configured at the root so the crawl follows the site's own links to
      // all of it; when the widget fills, its blob rides on every page and
      // is read from the root as well. Everything dated here is an image:
      // the 2027 dates are a home-page banner ("June 3-7,2027"), the
      // October Sunday Tea Dance at Anthem is a gallery of flyers on
      // /bear-tea-dance, and the party pages print month and day with no
      // year — the OCR path is what reads this source (first run
      // 2026-10-18: both found). A bear festival: bearAffinity "always" in
      // data/promoters.json.
      urls: ["https://www.bearjamboree.com/"],
    },
    {
      // ── New Site Template ─────────────────────────────────────────────
      // Copy this entry, fill in the live fields, and you're done — depth,
      // URL blocking, AI/OCR settings, and field merging are all automatic.
      // Tip: run once with discoveryOnly: true and the scraper prints a
      // 📋 SUGGESTED CONFIG block (with harvested instagram/facebook/website)
      // you can paste right back here.
      name: "New Site Template",
      // template: documentation-only entry. The parser picker, parser-name
      // matching, and scheduled automation runs all skip entries carrying
      // template: true — remove the marker (or copy the entry) to go live.
      template: true,
      urls: ["https://example.com/events"],
      alwaysBear: false, // set true for trusted bear promoters (AI trust context)
      metadata: {
        shortName: { value: "NEW-SITE" }, // use a soft hyphen (\u00ad) where it may line-break; it stays invisible until needed
        instagram: { value: "https://www.instagram.com/example" },
      },
      // ── Optional fields — exhaustive reference (defaults noted) ────────
      //
      // Crawl & discovery:
      // discoveryOnly: true, // First-run mapping: crawl + print/save the 📋 SUGGESTED CONFIG block, extract no events (default: false)
      // urlDiscoveryDepth: 2, // Omit → adaptive crawling (each page's type decides what gets followed); set a number to pin exact depth, 0 = never crawl (default: adaptive)
      // maxAdditionalUrls: 15, // Budget of discovered URLs followed per page (default: 15)
      // discoveryBlockedPatterns: ["example.com/members-only"], // Deliberate exclusions only — generic junk is blocked built-in and dead ends are learned + auto-retried (default: none)
      // discoveryAllowedPatterns: ["promoter-name"], // When set, ONLY follow discovered links matching an entry (string substring or RegExp) — for promoter searches on big platform listings; start URLs unaffected; blocks win over allows (default: none)
      // discoveryBlockedHosts: ["example.com"], // Suppress ALL discovered links to these hostnames (default: none)
      //
      // Extraction steering:
      // siteRole: "venue", // "venue" | "organizer" — who this SITE is (top precedence over page-derived detection). "venue": events on the page happen AT this venue — its own name may be returned as bar, and the KNOWN VENUE extraction context is injected. "organizer": promoter/brand site — the site name is never the bar. Omit → derived from page facts (JSON-LD types, observed addresses); undetermined changes nothing.
      //
      // Run behavior:
      // dryRun: true, // Preview this parser's events without writing to the calendar (default: false — global config.dryRun also applies)
      // automationEnabled: false, // Skip this parser in scheduled automation runs (default: true)
      // daysToLookAhead: 90, // Only keep events starting within N days (default: global config.daysToLookAhead, null = no limit)
      // allowPastEvents: true, // Keep events whose start date already passed (default: false)
      // calendarSearchRangeDays: 40, // ± days searched for wildcard matchKey calendar matches (default: unset)
      //
      // AI extraction override — merged key-wise over the global `ai` block.
      // Normally omit entirely: the built-in default is the local rybook text
      // server. Shown exhaustively for reference:
      // ai: {
      //   enabled: true,
      //   provider: "openai", // "openai" (OpenAI-compatible, e.g. rapid-mlx/LM Studio/hosted) or "ollama"
      //   endpoint: "http://rybook.pumpkinseed-rainbow.ts.net:8000/v1/chat/completions",
      //   model: "lmstudio-community/Qwen3-Coder-Next-MLX-6bit",
      //   // Hosted OpenAI variant:
      //   // provider: "openai", endpoint: "https://api.openai.com/v1/chat/completions", model: "gpt-4o", openai: { responseFormat: "json_object" },
      //   // Ollama variant:
      //   // provider: "ollama", endpoint: "http://desktop.pumpkinseed-rainbow.ts.net:11434/api/generate", model: "qwen3.5:4b",
      //   payloadMode: "best", // "best" | "html" | "text" — what gets sent to the model
      //   maxHtmlChars: 6000,
      //   numCtx: 2048,
      //   numPredict: 2000,
      //   temperature: 0,
      //   think: false,
      //   timeoutSeconds: 120,
      //   keepAlive: "5m",
      //   cache: true, // AI response cache — key is model+prompt+options; set false to disable
      //   classifyPages: true, // AI second opinion when URL rules/JSON-LD can't classify a page (default: true)
      //   // OCR override lives INSIDE `ai` (canonical spot: ai.ocr). Default is
      //   // the rybook VISION server on :8001 — text models reject images.
      //   ocr: {
      //     enabled: true,
      //     provider: "openai",
      //     endpoint: "http://rybook.pumpkinseed-rainbow.ts.net:8001/v1/chat/completions",
      //     model: "mlx-community/Qwen3-VL-4B-Instruct-4bit", // OCR requires a VISION model
      //     // Ollama vision variant:
      //     // provider: "ollama", endpoint: "http://desktop.pumpkinseed-rainbow.ts.net:11434/api/generate", model: "qwen3-vl:4b-instruct",
      //     timeoutSeconds: 120,
      //     numCtx: 8192,
      //     numPredict: 2000,
      //     temperature: 0,
      //     think: false,
      //     keepAlive: "5m",
      //     maxImages: 2, // Per-page OCR budget on single-event pages (multi-event pages use 10 + segment top-up)
      //     concurrency: 1, // Concurrent OCR requests; keep 1 for a single local GPU
      //     maxTextChars: 4000,
      //     cache: true, // OCR result cache (key is `cache`, not `cacheEnabled`)
      //     cacheRetentionDays: 90,
      //     requireMissingFields: true, // Only OCR when fields are still missing
      //   },
      // },
      //
      // Merging & identity:
      // fieldPriorities: { title: { priority: ["ai-web", "static"], merge: "clobber" }, shortName: { priority: ["static"], merge: "upsert" } }, // Per-field override (default: every field ai-web + AI arbitration; metadata keys auto-static)
      //
      // Metadata extras (all static-upserted into events automatically):
      // metadata: {
      //   shortName: { value: "MAIN", conditionalValues: [{ keywords: ["subbrand"], value: "SUB-BRAND" }] }, // sub-brands sharing one parser
      //   shorterName: { value: "MN" }, // ultra-compact display name
      //   website: { value: "https://example.com" }, // `url` is an alias — website and url are ONE field
      //   facebook: { value: "https://www.facebook.com/example" },
      //   favicon: { value: "https://linktr.ee/example" }, // icon-source override, resolved dynamically by the website
      //   matchKey: { value: "example*|${year}-${month}-*|*" }, // wildcard calendar-dedup key (pair with calendarSearchRangeDays)
      // },
    },
  ],
  config: {
    daysToLookAhead: null,
    // Keep events whose start date already passed instead of dropping them at
    // scrape time — the website reads fuller with history on it. Applies to
    // every parser; flip to false (or remove) to go back to future-only.
    allowPastEvents: true,
    // Companion knob (owner 2026-08-20): keep WRITING updates to past events
    // up to a year back, so recent-past cards with script-format diffs write
    // once instead of re-showing the same diff forever. Only spans that ended
    // MORE than this many days ago are withheld from calendar writes
    // (span-fully-past). Remove to fall back to the 30-day default.
    sanity: { pastSpanWithholdDays: 365 },
    // dryRun: true, // Preview mode: analyze + display without writing to the calendar (default: false)
    // Parser picker at run start OWNS run selection (default: false).
    // Manual Scriptable runs only; the selection is session-scoped and never
    // edits this file. It pre-selects the previous run's confirmed picks
    // (persisted in picker-state.json); dismissing the picker CANCELS the run.
    // ⚠️ Parser entries carry NO static enabled flags anymore: with this set
    // to false — or on manual runs outside Scriptable (web/server) — a manual
    // run executes ALL parsers. Scheduled automation is unaffected (no picker;
    // per-parser automationEnabled governs what automation runs).
    pickParsers: true,
    pageCache: {
      enabled: true,
      ttlDays: 3,
    },
    // How the scraper behaves on other people's sites. Only LIVE requests
    // pass through this — a page served from the cache above costs the site
    // nothing and is never paced or counted. The run log ends with one
    // "🚦 POLITE:" line (requests per host, pacing spent, parked hosts).
    politeness: {
      // Minimum gap between two live requests to the same host, one at a
      // time. A site's own robots.txt Crawl-delay raises this (capped at 15s).
      minHostGapMs: 2000,
      // A host that answers 429 — or 403 before serving anything — is parked
      // for the rest of the run and never retried. This is the ceiling on
      // live requests to one host per run; past it the host is skipped and
      // named in the run log.
      maxRequestsPerHost: 120,
      // robots.txt (read once per host, through the page cache):
      //   "report"  — log every path it disallows, request it anyway
      //   "enforce" — never request a disallowed path
      //   "off"     — do not read robots.txt at all
      // Enforced for DISCOVERED pages. A configured root and the doors it is
      // opened through (feed, month grid, widget AJAX) are first-party and
      // are requested regardless — report mode showed robots would have cut
      // Thotyssey's tockify feed, TicketSauce, Redeye, Google Calendar ICS
      // and Squarespace JSON twins, every one a door we chose on purpose.
      robots: "enforce",
      // exemptHosts: ["example.org"], // never paced/parked (chunky.dad, localhost and the tailnet always are)
    },
    // deadEndRetryDays: 30, // Learned dead-end URLs (fetched fine but yielded nothing) are skipped for this many days, then retried once; 0 disables the store (default: 30)
    seriesWrites: { mode: "report" }, // Deck-approved SERIES cards (a page-stated rule the calendar holds nothing of): "report" (default) — the phone logs what it would write and writes nothing; "enforce" — the phone creates the recurring event (one event, rule in the notes); "off" — no series writes. Never edits an existing series, never detaches a night (owner, 2026-10-01).
    geocodeVerification: { mode: "enforce" }, // verify geocoded pins: grade-gate + Apple reverse cross-check. "report" (default) flags suspects in logs, "enforce" refuses suspect pins, "off" skips extra checks. Generic city-level pins are always refused.
    promoterRegistry: { mode: "enforce" }, // Curated promoter identity matching — see data/promoters.json; enforce stamps matched metadata + bearAffinity (flipped 2026-07-28: verification battery — 37 matches, 0 false positives, 100% precision)
    // NOTE: Eventbrite /e/ confidence defaults (JSON-LD cover/image/ticketUrl,
    // meta location) are built into shared-core now — an aiConfidenceDefaults
    // block here is only needed to extend or override them.
    // Global AI extraction defaults — inherited by EVERY parser (extraction +
    // merge arbitration). The effective per-parser block is a deep merge of this
    // block with the parser's own `ai`, so per-parser keys override key-wise.
    // Keys mirror what SharedCore.resolveAiConfig reads.
    ai: {
      enabled: true,
      endpoint: "http://rybook.pumpkinseed-rainbow.ts.net:8000/v1/chat/completions",
      provider: "openai",
      openai: {
        responseFormat: "json_object",
      },
      model: "lmstudio-community/Qwen3-Coder-Next-MLX-6bit",
      payloadMode: "best",
      maxHtmlChars: 6000,
      numCtx: 2048,
      numPredict: 2000,
      temperature: 0,
      think: false,
      timeoutSeconds: 120,
      keepAlive: "5m",
      cache: true, // AI response cache — key is model+prompt+options; set false to disable
      // AI merge arbitration (default: true). When two records of the same event
      // genuinely conflict on a field (both non-empty, different), the AI picks the
      // better value — accepted only when its answer is a VERBATIM copy of one of
      // the candidates; anything else falls back to the deterministic strategy
      // (scraped clobbers). This global block also serves events from non-AI
      // parsers; per-parser ai.arbitrateMerges overrides. Set false to disable.
      arbitrateMerges: true,
      // Calendar stickiness (default: false = REPORT-ONLY). The merge arbiter is
      // position-biased — in run 20260801-172321 the enrich path picked `incoming`
      // 72% of the time while the calendar path picked `calendar` 66% of the time,
      // and the identical value pair was arbitrated twice 11 seconds apart with
      // opposite verdicts. The result is the same events being rewritten every run
      // ("BEEFMINCE x RVT" clobbered 21×). With this false, every field where an
      // AI-ONLY decision would overwrite a non-empty saved calendar value is logged
      // (`🧊 STICKY:`) and the change is still applied. Set true to actually keep
      // the saved value. Date/time fields and empty/TBA calendar values are always
      // exempt — a rescheduled event must still move.
      calendarStickinessEnforced: false,
      // Calendar-merge arbitration (owner decision 2026-09-12). "deterministic":
      // source authority decides every field — equivalent values are no change,
      // the event's own page/feed/ticket page updates the calendar, a promoter's
      // Instagram beats a venue's, websites rank by what they are, text that
      // extends the stored value replaces it, anything else keeps the calendar
      // and is recorded as contested; only `description` between two
      // third-party copies still reaches the AI. "ai": the old position-biased
      // arbiter for every field — the one-line revert.
      merge: { arbitration: "deterministic" },
      bearCheck: { mode: "enforce" }, // Bear-check cascade: keywords → AI verdict with promoter context. "report" logs decisions without changing behavior; "enforce" flags/rescues/drops; "off" = legacy alwaysBear/keyword behavior. (Also accepted as a top-level config.bearCheck, like geocodeVerification; canonical location is here under ai.)
      // Overlong-field trim pipeline: one AI call per event batches every
      // overlong scraped field (title/description/shortName); answers are
      // accepted only as VERBATIM contiguous substrings of the original.
      // "report" logs would-trim decisions without changing values;
      // "enforce" replaces; "off" disables. Calendar-sourced values are never
      // AI-trimmed — they are only flagged in the event evidence panel.
      // Enforce since battery run 20260728: every proposal was clean and the
      // verbatim gate correctly rejected non-substring description trims.
      trim: {
        mode: "enforce", // "report" | "enforce" | "off"
        titleMaxChars: 60, // data: title p95=48, p99=72, max=74
        descriptionMaxChars: 600, // data: description p95=491, max=846
        shortNameMaxChars: 30, // data: shortName max=20
      },
      // extraContext (override-only): free-form text appended VERBATIM to the
      // context of every AI extraction prompt. Organizer/brand context is
      // normally derived automatically from each page's own metadata (JSON-LD
      // Organization/WebSite nodes and og:site_name) — set this only when a
      // page's markup declares nothing useful and the model needs a hint.
      // Per-parser ai.extraContext overrides this global value ("" opts out).
      // Default: "" (no extra context).
      // extraContext: "",
      // Full AI prompt/response payloads normally go to the debug channel only:
      // captured into the run log file (logs/<runId>.log) but hidden from the
      // visible console. Set true to also mirror them to the live console while
      // actively debugging. Default: false.
      verboseConsoleLogs: false,
    },
    // Global OCR defaults — inherited by EVERY parser the same way as `ai`
    // (a parser's own `ai.ocr` — or top-level `ocr` — block overrides key-wise).
    // rapid-mlx (OpenAI-compatible, Apple Silicon) serving a VISION model on its
    // own port, alongside the text/extraction server on :8000.
    ocr: {
      enabled: true,
      provider: "openai",
      endpoint: "http://rybook.pumpkinseed-rainbow.ts.net:8001/v1/chat/completions",
      model: "mlx-community/Qwen3-VL-4B-Instruct-4bit", // OCR requires a VISION model
      timeoutSeconds: 120,
      numCtx: 8192,
      numPredict: 2000,
      temperature: 0,
      think: false,
      keepAlive: "5m",
      maxImages: 2, // Per-page OCR budget on single-event pages (multi-event pages use 10 + segment top-up)
      concurrency: 1, // Concurrent OCR requests; keep 1 for a single local GPU
      maxTextChars: 4000,
      cache: true, // OCR result cache (key is `cache`, not `cacheEnabled`)
      // End-of-run auto-prune: cached OCR results unused for this many days
      // are deleted (cache hits refresh an entry's last-use marker, so
      // recurring flyers are kept indefinitely). Default: 90.
      cacheRetentionDays: 90,
      requireMissingFields: true,
    },
    // NOTE: Generic junk URLs (/shop, /cart, /contact, /_api/, ?p=<digits>
    // shortlinks, /privacy, /terms, ...) are blocked built-in now, and pages
    // that fetch fine but yield nothing are learned as dead ends and skipped
    // automatically. A discoveryBlockedPatterns list (global here, or
    // per-parser) is only for deliberate exclusions — "never fetch, not even
    // once". String entries are case-insensitive URL substrings; RegExp
    // entries test against the lowercased URL, which allows anchoring.
    // URL pattern rules for page classification. Checked in order — first match wins.
    // More specific patterns (e.g. /events/:slug) must come before broader ones (e.g. domain root).
    // Built-in platform rules apply automatically BENEATH these (config wins):
    // eventbrite.com/e/ → event-page, eventbrite.com/o/ → multi-event-page,
    // linktr.ee → link-aggregator. Only site-specific rules belong here.
    pageClassificationRules: [
      { pattern: /furball\.nyc/i, classification: "multi-event-page" },
      {
        pattern: /bearracuda\.com\/events\/[^/?&#\s]+/i,
        classification: "event-page",
      },
      { pattern: /bearracuda\.com/i, classification: "link-aggregator" },
      {
        pattern: /thebearcalendar\.com\/events\/[^/?&#\s]+/i,
        classification: "event-page",
      },
      // The listing host is a link hub, never a venue site.
      { pattern: /thebearcalendar\.com/i, classification: "link-aggregator" },
    ],
  },
};

// Export for different environments
// Scriptable environment
if (typeof module !== "undefined" && module.exports) {
  module.exports = scraperConfig;
}

// ES6 module environment
if (typeof window === "undefined" && typeof importModule !== "undefined") {
  // Scriptable environment - make available for importModule
  scraperConfig;
} else if (typeof window !== "undefined") {
  // Browser environment - attach to window
  window.scraperConfig = scraperConfig;
}

// Default export for ES6 modules
scraperConfig;
