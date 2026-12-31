const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { WebAdapter } = require('./web-adapter');
const { SharedCore } = require('../shared-core');
const { EventSchema } = require('../event-schema');

// ---------------------------------------------------------------------------
// Mac-server v2: WebAdapter.getExistingEvents against the published per-city
// calendar ICS (https://chunky.dad/data/calendars/<cityKey>.ics). Every test
// stubs global fetch — nothing here touches the network.
// ---------------------------------------------------------------------------

const CITIES = {
  la: { calendar: 'chunky-dad-la', timezone: 'America/Los_Angeles', patterns: ['los angeles'] }
};

// Compact stand-in for the real la.ics: one plain timed event (the canonical
// D>U>R>O merge target), one MONTHLY;BYDAY=3SU series (Club Chub), and one
// unsupported YEARLY rule.
const LA_ICS_FIXTURE = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'BEGIN:VEVENT',
  'UID:duro-la@test',
  'DTSTART:20260802T050000Z',
  'DTEND:20260802T100000Z',
  'SUMMARY:D>U>R>O is back NEW OUTDOOR LOCATION',
  'DESCRIPTION:bar: Precinct DTLA\\nwebsite: https://example.com/duro',
  'LOCATION:34.04\\, -118.25',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:chub-la@test',
  'DTSTART;TZID=America/Los_Angeles:20250720T150000',
  'DTEND;TZID=America/Los_Angeles:20250720T210000',
  'RRULE:FREQ=MONTHLY;BYDAY=3SU',
  'SUMMARY:Club Chub',
  'DESCRIPTION:bar: The Bullet Bar',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:gala-la@test',
  'DTSTART:20260809T010000Z',
  'DTEND:20260809T040000Z',
  'RRULE:FREQ=YEARLY;BYMONTH=8;BYDAY=1SA',
  'SUMMARY:Annual Gala',
  'END:VEVENT',
  'END:VCALENDAR'
].join('\r\n');

// fetch stub returning `icsText`; returns a call counter accessor. Restore is
// the caller's job (each test uses withFetchStub).
function withFetchStub(icsText, run) {
  const originalFetch = global.fetch;
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    if (icsText instanceof Error) throw icsText;
    return {
      ok: true,
      status: 200,
      headers: new Map(),
      text: async () => icsText
    };
  };
  const done = () => { global.fetch = originalFetch; };
  return run(() => calls).finally(done);
}

function makeAdapter(overrides = {}) {
  return new WebAdapter({ cities: CITIES, ...overrides });
}

function scrapedDuroEvent() {
  return {
    title: 'D>U>R>O',
    city: 'la',
    timezone: 'America/Los_Angeles',
    startDate: new Date('2026-08-02T05:00:00.000Z'),
    endDate: new Date('2026-08-02T10:00:00.000Z'),
    isBearEvent: true
  };
}

test('getExistingEvents returns window-filtered events from the published calendar (per-run memo: one fetch)', async () => {
  await withFetchStub(LA_ICS_FIXTURE, async (fetchCalls) => {
    const adapter = makeAdapter();

    const matched = await adapter.getExistingEvents(scrapedDuroEvent());
    assert.equal(matched.length, 1, 'only the event inside the search window');
    assert.equal(matched[0].identifier, 'duro-la@test', 'identifier is the raw ICS UID');
    assert.equal(matched[0].title, 'D>U>R>O is back NEW OUTDOOR LOCATION');
    assert.equal(matched[0].startDate.toISOString(), '2026-08-02T05:00:00.000Z');
    assert.equal(matched[0].location, '34.04, -118.25', 'LOCATION string unescaped');
    assert.match(matched[0].notes, /bar: Precinct DTLA\nwebsite:/, 'DESCRIPTION rides in notes');

    // Different date, same city: series occurrence via RRULE expansion
    // (3rd Sunday of August 2026 = Aug 16, 15:00 Los Angeles = 22:00Z).
    const seriesWindow = await adapter.getExistingEvents({
      title: 'Club Chub',
      city: 'la',
      startDate: new Date('2026-08-16T22:00:00.000Z'),
      endDate: new Date('2026-08-17T02:00:00.000Z')
    });
    assert.equal(seriesWindow.length, 1);
    assert.equal(seriesWindow[0].identifier, 'chub-la@test');
    assert.equal(seriesWindow[0].recurrence, 'FREQ=MONTHLY;BYDAY=3SU', 'occurrence carries the series RRULE');
    assert.equal(seriesWindow[0].startDate.toISOString(), '2026-08-16T22:00:00.000Z');

    // A week with no calendar activity → empty.
    const emptyWindow = await adapter.getExistingEvents({
      title: 'Nothing here',
      city: 'la',
      startDate: new Date('2026-09-05T02:00:00.000Z'),
      endDate: new Date('2026-09-05T05:00:00.000Z')
    });
    assert.deepEqual(emptyWindow, []);

    assert.equal(fetchCalls(), 1, 'one ICS fetch per city per run (memoized)');
    assert.equal(adapter._publishedCalendarSnapshots.la.status, 'ok', 'snapshot recorded for the header');
  });
});

// Node-side mirrors of the Scriptable saved-series lookup hooks: the wide
// window is the published calendar expanded over the probe window, and the
// record fallback is the parsed VEVENT list itself.
test('getWideWindowCalendarEvents mirrors the probe window off the published calendar', async () => {
  await withFetchStub(LA_ICS_FIXTURE, async (fetchCalls) => {
    const adapter = makeAdapter();
    const lookup = await adapter.getWideWindowCalendarEvents({ city: 'la', title: 'Club Chub' });

    assert.ok(lookup, 'lookup available on Node');
    assert.equal(lookup.calendarName, 'la');
    const chubOccurrences = lookup.events.filter((e) => e.identifier === 'chub-la@test');
    assert.ok(chubOccurrences.length >= 1, 'the monthly series expands into the now-anchored window');
    assert.equal(chubOccurrences[0].recurrence, 'FREQ=MONTHLY;BYDAY=3SU',
      'expanded occurrences carry the series evidence the lookup reads');
    assert.equal(fetchCalls(), 1, 'shares the per-run published-calendar memo');
  });
});

test('probeRecurringSeries: a stored record is a saved series when the published ICS says so by uid, or the phone snapshot holds several occurrences of it', async () => {
  await withFetchStub(LA_ICS_FIXTURE, async () => {
    const adapter = makeAdapter();
    const series = { identifier: 'ABC-123:chub-la@test', title: 'Club Chub' };
    assert.equal(await adapter.probeRecurringSeries(series, { city: 'la', title: 'Club Chub' }), true, 'RRULE on that uid');
    const single = { identifier: 'ABC-123:duro-la@test', title: 'Duro' };
    assert.equal(await adapter.probeRecurringSeries(single, { city: 'la', title: 'Duro' }), false, 'a uid the published calendar knows as a single');
    assert.equal(await adapter.probeRecurringSeries({ identifier: '' }, { city: 'la' }), false, 'no identifier, no series');
  });
  // Layer 2: the phone snapshot, when the published calendar knows nothing of the uid.
  const shared = withSharedRoot();
  try {
    const now = Date.now();
    const occurrence = (daysOut) => ({ identifier: 'DEF-456:weekly@phone', title: 'Weekly Thing', startDate: new Date(now + daysOut * 86400000).toISOString(), endDate: new Date(now + daysOut * 86400000 + 3600000).toISOString(), location: '', notes: '', url: '', isAllDay: false });
    fs.writeFileSync(path.join(shared.dir, 'calendar-snapshot', 'la.json'), JSON.stringify({
      version: 1, cityKey: 'la', calendarName: 'chunky-dad-la', capturedAt: new Date(now - 60000).toISOString(),
      windowStart: new Date(now - 35 * 86400000).toISOString(), windowEnd: new Date(now + 120 * 86400000).toISOString(),
      events: [occurrence(1), occurrence(8), occurrence(15), { ...occurrence(3), identifier: 'GHI-789:once@phone', title: 'Once' }]
    }));
    await withFetchStub(LA_ICS_FIXTURE, async () => {
      const adapter = new WebAdapter({ cities: CITIES });
      assert.equal(await adapter.probeRecurringSeries({ identifier: 'DEF-456:weekly@phone', title: 'Weekly Thing' }, { city: 'la' }), true, 'three snapshot occurrences share the identifier');
      assert.equal(await adapter.probeRecurringSeries({ identifier: 'GHI-789:once@phone', title: 'Once' }, { city: 'la' }), false, 'one occurrence is not a series');
    });
  } finally {
    shared.restore();
  }
});

test('inbox: the Mac records the pages it cannot fetch for the phone, once per URL, never for a robots refusal; a fresh cached page is seen without reading it', async () => {
  const shared = withSharedRoot();
  try {
    const adapter = new WebAdapter({ cities: CITIES, pageCache: { enabled: true, ttlDays: 3 } });
    const file = path.join(shared.dir, 'inbox', 'requests.json');
    assert.equal(adapter.noteInboxRequest('https://dilf.example/events', 'HTTP 429'), true);
    assert.equal(adapter.noteInboxRequest('https://dilf.example/events', 'the host answers the Mac 429'), true, 'the same URL again refreshes the entry');
    assert.equal(adapter.noteInboxRequest('https://dilf.example/robots.txt', 'robots.txt of dilf.example disallows /'), false, 'a robots refusal is the site\'s answer');
    assert.equal(adapter.noteInboxRequest('not a url', 'HTTP 429'), false);
    const store = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(store.requests.length, 1, 'one request per URL');
    assert.equal(store.requests[0].host, 'dilf.example');
    assert.equal(store.requests[0].times, 2);
    // Nothing cached yet; then the phone's shape of a cached page is seen.
    assert.equal(adapter.hasFreshCachedPage('https://dilf.example/events'), false);
    const parts = adapter.getPageCachePathParts('https://dilf.example/events');
    const cacheDir = path.join(adapter.getPageCacheConfig().storageDir || adapter.pageStorageDir, parts.hostDir);
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(path.join(cacheDir, parts.fileName), JSON.stringify({ url: 'https://dilf.example/events', fetchedAt: new Date().toISOString(), statusCode: 200, headers: { 'x-fetched-by': 'phone-webview' }, fetchState: 'downloaded', html: '<html>events</html>' }));
    assert.equal(adapter.hasFreshCachedPage('https://dilf.example/events'), true, 'the phone\'s page is a cache hit');
    const stale = new Date(Date.now() - 10 * 86400000);
    fs.utimesSync(path.join(cacheDir, parts.fileName), stale, stale);
    assert.equal(adapter.hasFreshCachedPage('https://dilf.example/events'), false, 'past the cache TTL it is not');
  } finally {
    shared.restore();
  }
  const noRoot = new WebAdapter({ cities: CITIES });
  noRoot.sharedStorageRoot = null;
  assert.equal(noRoot.noteInboxRequest('https://dilf.example/events', 'HTTP 429'), false, 'no shared root, no inbox');
});

test('shared inbox addresses: a /page/ address is the picture page built from disk, a /file/ address is the file; nothing goes on the wire; OCR reads the picture bytes; a consumed file is still read from done/', async () => {
  const shared = withSharedRoot();
  const originalFetch = global.fetch;
  let wireCalls = 0;
  global.fetch = async () => { wireCalls += 1; throw new Error('the wire must not be touched'); };
  try {
    const adapter = new WebAdapter({ cities: CITIES, pageCache: { enabled: true, ttlDays: 3 }, politeness: {} });
    const inbox = path.join(shared.dir, 'inbox');
    fs.mkdirSync(path.join(inbox, 'done'), { recursive: true });
    // A 2×2 PNG (valid), consumed by a run already.
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAADklEQVQI12P4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
    fs.writeFileSync(path.join(inbox, 'done', 'flyer night.png'), png);
    fs.writeFileSync(path.join(inbox, 'links.txt'), 'https://example.com/a');

    const page = await adapter.fetchData('https://inbox.chunky.dad/page/flyer%20night.png');
    assert.equal(page.statusCode, 200);
    assert.ok(page.html.includes('<img src="https://inbox.chunky.dad/file/flyer%20night.png"'), page.html);
    assert.equal(page.headers['x-fetched-by'], 'shared-inbox');
    assert.equal(adapter.hasFreshCachedPage('https://inbox.chunky.dad/page/flyer%20night.png'), true, 'cached like any page');
    const text = await adapter.fetchData('https://inbox.chunky.dad/file/links.txt');
    assert.equal(text.html, 'https://example.com/a');
    await assert.rejects(() => adapter.fetchData('https://inbox.chunky.dad/page/gone.png'), /Shared inbox file is gone/);
    await assert.rejects(() => adapter.fetchData('https://inbox.chunky.dad/page/..%2Fsecret'), /gone|not an inbox/i, 'a path is not a name');

    const base64 = await adapter.fetchImageAsBase64('https://inbox.chunky.dad/file/flyer%20night.png', 5, 1024);
    assert.equal(Buffer.from(base64, 'base64').subarray(0, 4).toString('hex'), '89504e47', 'the PNG bytes, from done/');
    await assert.rejects(() => adapter.fetchImageAsBase64('https://inbox.chunky.dad/file/gone.png', 5, 1024), /gone/);
    assert.equal(wireCalls, 0, 'nothing fetched');
    assert.equal(await adapter.loadPublishedPictures(), null, 'no store yet');
    fs.writeFileSync(path.join(inbox, 'published.json'), JSON.stringify({ version: 1, pictures: { 'https://inbox.chunky.dad/file/flyer night.png': { url: 'https://chunky.dad/img/inbox/a.jpg' } } }));
    assert.equal((await adapter.loadPublishedPictures())['https://inbox.chunky.dad/file/flyer night.png'].url, 'https://chunky.dad/img/inbox/a.jpg');
    assert.equal(WebAdapter.buildSharedPicturePage('a"b<c>.png').includes('href'), false);
    assert.ok(WebAdapter.buildSharedPicturePage('a"b<c>.png').includes('<img src="https://inbox.chunky.dad/file/a%22b%3Cc%3E.png"'));
  } finally {
    global.fetch = originalFetch;
    shared.restore();
  }
});

test('browser fetch: a GET answered 429 is tried once more in a real browser; what it renders is the page, cached and memoized; browser failure falls back to the inbox', async () => {
  const shared = withSharedRoot();
  const originalFetch = global.fetch;
  try {
    const adapter = new WebAdapter({ cities: CITIES, pageCache: { enabled: true, ttlDays: 3 }, politeness: {}, browserFetch: { executablePath: process.execPath } });
    global.fetch = async () => ({ ok: false, status: 429, statusText: 'Too Many Requests', headers: new Headers(), body: null });
    const launches = [];
    adapter.loadPuppeteer = async () => ({
      launch: async (settings) => {
        launches.push(settings.executablePath);
        return {
          newPage: async () => ({
            setUserAgent: async () => {},
            goto: async (url) => ({ status: () => (/forbidden/.test(url) ? 403 : 200) }),
            content: async () => `<html><body>${'rendered '.repeat(40)}</body></html>`
          }),
          close: async () => {}
        };
      }
    });
    const originalLog = console.log; const lines = []; console.log = (line) => lines.push(String(line));
    let page;
    try {
      page = await adapter.fetchData('https://dilf.example/events');
    } finally { console.log = originalLog; }
    assert.ok(page && page.html.includes('rendered'), 'the browser\'s page is the page');
    assert.equal(page.headers['x-fetched-by'], 'mac-browser');
    assert.equal(launches.length, 1);
    assert.ok(lines.some((line) => /BROWSER: .*served a real browser/.test(line)), lines.join('\n'));
    assert.equal(adapter.hasFreshCachedPage('https://dilf.example/events'), true, 'cached like any page');
    assert.ok(!fs.existsSync(path.join(shared.dir, 'inbox', 'requests.json')), 'no inbox request when the browser served it');
    // The host is parked for the run after its 429; the next URL on it is
    // refused by the gate and goes straight to the browser.
    console.log = () => {};
    let second;
    try { second = await adapter.fetchData('https://dilf.example/events/brighton'); } finally { console.log = originalLog; }
    assert.ok(second && second.html.includes('rendered'));
    assert.equal(launches.length, 2);
    // A page the browser cannot get either: the inbox hears about it.
    console.log = () => {};
    await assert.rejects(() => adapter.fetchData('https://dilf.example/forbidden'));
    console.log = originalLog;
    const store = JSON.parse(fs.readFileSync(path.join(shared.dir, 'inbox', 'requests.json'), 'utf8'));
    assert.deepEqual(store.requests.map((r) => r.url), ['https://dilf.example/forbidden']);
    // Off switch and the per-run cap.
    const off = new WebAdapter({ cities: CITIES, politeness: {}, browserFetch: { mode: 'off' } });
    assert.equal(off.canFetchWithBrowser(), false);
    // The allowance is per site: one walled site spending its own never
    // closes the browser to the next one (2026-11-08: Folsom Europe's pages
    // took a run-wide twenty and two Eagles read as empty).
    adapter._browserFetch.hosts['dilf.example'] = WebAdapter.BROWSER_FETCH_HOST_CAP;
    assert.equal(adapter.canFetchWithBrowser('https://www.dilf.example/events/leeds'), false, 'this site has spent its own');
    assert.equal(adapter.canFetchWithBrowser('https://eagle.example/calendar'), true, 'another site still has its own');
    console.log = (line) => lines.push(String(line));
    try { assert.equal(await adapter.fetchWithBrowser('https://dilf.example/events/leeds'), null); } finally { console.log = originalLog; }
    assert.ok(lines.some((line) => /not tried — \d+ browser fetches of dilf\.example already this run/.test(line)), lines.join('\n'));
    adapter._browserFetch.count = WebAdapter.BROWSER_FETCH_CAP;
    assert.equal(adapter.canFetchWithBrowser('https://eagle.example/calendar'), false, 'run ceiling reached');
    assert.equal(adapter.canFetchWithBrowser(), false, 'run ceiling reached');
  } finally {
    global.fetch = originalFetch;
    shared.restore();
  }
});

test('browser fetch: a 403 bot wall is the same refusal as a 429 — Chrome without the word Headless gets the page, a feed comes back raw, a cached 403 note is a miss, and the inbox hears what the browser cannot get', async () => {
  const shared = withSharedRoot();
  const originalFetch = global.fetch;
  const originalLog = console.log;
  try {
    const adapter = new WebAdapter({ cities: CITIES, pageCache: { enabled: true, ttlDays: 3 }, politeness: {}, browserFetch: { executablePath: process.execPath } });
    // The note the Mac wrote on 2026-10-05 for eaglebarwm.com/calendar2/:
    // served from the cache for two days while browsers saw the calendar.
    const noteUrl = 'https://wall.example/calendar2/';
    const parts = adapter.getPageCachePathParts(noteUrl);
    const dir = path.join(shared.dir, 'storage', 'pages', parts.hostDir);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, parts.fileName), JSON.stringify({
      url: noteUrl, fetchedAt: '2026-10-06T02:23:27.422Z', statusCode: 403, headers: {}, fetchState: 'failed',
      failure: { nonRetryable: true, context: 'root-page', error: 'HTTP request failed for https://wall.example/calendar2/: HTTP 403: ' }
    }));
    console.log = () => {};
    assert.equal(await adapter.readCachedPage(noteUrl, adapter.getPageCacheConfig()), null, 'a refusal note is a miss');
    console.log = originalLog;

    global.fetch = async () => ({ ok: false, status: 403, statusText: 'Forbidden', headers: new Headers(), body: null });
    const agents = [];
    adapter.loadPuppeteer = async () => ({
      launch: async () => ({
        userAgent: async () => 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/155.0.0.0 Safari/537.36',
        newPage: async () => ({
          setUserAgent: async (agent) => { agents.push(agent); },
          goto: async (url) => ({
            status: () => 200,
            headers: () => ({ 'content-type': /wp-json/.test(url) ? 'application/json; charset=UTF-8' : 'text/html; charset=UTF-8' }),
            text: async () => JSON.stringify({ events: [{ id: 1, title: 'HONEY POT' }], total: 1 })
          }),
          content: async () => `<html><body><pre>${'calendar '.repeat(40)}</pre></body></html>`
        }),
        close: async () => {}
      })
    });
    console.log = () => {};
    let page; let door;
    try {
      page = await adapter.fetchData(noteUrl);
      // The host is parked for the run after its 403; the feed probe is
      // refused by the gate and goes straight to the browser.
      door = await adapter.fetchData('https://wall.example/wp-json/tribe/events/v1/events?per_page=50', { headers: { Accept: 'application/json, */*' } });
    } finally { console.log = originalLog; }
    assert.ok(page && page.html.includes('calendar'), 'the page the browser rendered');
    assert.equal(page.headers['x-fetched-by'], 'mac-browser');
    assert.ok(door && JSON.parse(door.html).events[0].title === 'HONEY POT', 'a feed comes back as the server sent it, not as Chrome displays it');
    assert.equal(door.headers['content-type'], 'application/json; charset=UTF-8');
    assert.equal(agents.length, 2);
    assert.ok(agents.every((agent) => !/Headless/.test(agent) && /Chrome\/155/.test(agent) && /chunky-dad-scraper/.test(agent)), agents.join('\n'));
    assert.equal(adapter.hasFreshCachedPage(noteUrl), true, 'the browser\'s page replaced the note');
    assert.ok(!fs.existsSync(path.join(shared.dir, 'inbox', 'requests.json')), 'nothing for the phone while the browser serves');

    // A page the browser cannot get either: the inbox hears about the 403
    // exactly as it hears about a 429.
    adapter.loadPuppeteer = async () => ({
      launch: async () => ({ userAgent: async () => 'x', newPage: async () => ({ setUserAgent: async () => {}, goto: async () => ({ status: () => 403 }), content: async () => '' }), close: async () => {} })
    });
    console.log = () => {};
    await assert.rejects(() => adapter.fetchData('https://wall.example/pride/'));
    console.log = originalLog;
    const store = JSON.parse(fs.readFileSync(path.join(shared.dir, 'inbox', 'requests.json'), 'utf8'));
    assert.deepEqual(store.requests.map((r) => [r.url, r.reason]), [['https://wall.example/pride/', 'the host answers the Mac 403']]);

    // A 404 to a real browser is a 404: the page's own answer, reported
    // with that status, and nothing for the phone (the live replay of
    // 2026-10-07 had asked the phone for a feed path that does not exist).
    adapter.loadPuppeteer = async () => ({
      launch: async () => ({ userAgent: async () => 'x', newPage: async () => ({ setUserAgent: async () => {}, goto: async () => ({ status: () => 404 }), content: async () => '' }), close: async () => {} })
    });
    console.log = () => {};
    await assert.rejects(() => adapter.fetchData('https://wall.example/wp-json/wp/v2/events?per_page=100'), (error) => error.statusCode === 404 && error.retryable === false && /HTTP 404/.test(error.message));
    console.log = originalLog;
    const after = JSON.parse(fs.readFileSync(path.join(shared.dir, 'inbox', 'requests.json'), 'utf8'));
    assert.deepEqual(after.requests.map((r) => r.url), ['https://wall.example/pride/'], 'the 404 was not asked of the phone');
  } finally {
    console.log = originalLog;
    global.fetch = originalFetch;
    shared.restore();
  }
});

test('browser fetch: a host that refuses the real browser too is left alone for the rest of the run — 429 at once, 403 before any page or three times running', async () => {
  // 2026-12-10: ems.switchedapp.com answered the third browser read 429 and
  // seventeen more browser reads followed until the per-site allowance ran out.
  const shared = withSharedRoot();
  const originalLog = console.log;
  const originalGap = WebAdapter.BROWSER_FETCH_GAP_MS;
  const lines = [];
  try {
    WebAdapter.BROWSER_FETCH_GAP_MS = 0;
    const adapter = new WebAdapter({ cities: CITIES, politeness: {}, browserFetch: { executablePath: process.execPath } });
    const answers = [];
    let launches = 0;
    adapter.loadPuppeteer = async () => ({
      launch: async () => {
        launches++;
        return {
          userAgent: async () => 'Mozilla/5.0 Chrome/155',
          newPage: async () => ({ setUserAgent: async () => {}, goto: async () => ({ status: () => answers.shift() }), content: async () => `<html><body>${'rendered '.repeat(40)}</body></html>` }),
          close: async () => {}
        };
      }
    });
    console.log = (line) => lines.push(String(line));
    // Served twice, then 429: every later page of that host is not tried.
    answers.push(200, 200, 429);
    assert.ok((await adapter.fetchWithBrowser('https://ems.example/url/1')).html);
    assert.ok((await adapter.fetchWithBrowser('https://ems.example/url/2')).html);
    assert.equal(await adapter.fetchWithBrowser('https://ems.example/url/3'), null);
    assert.equal(adapter.canFetchWithBrowser('https://www.ems.example/url/4'), false);
    assert.equal(await adapter.fetchWithBrowser('https://ems.example/url/4'), null);
    assert.equal(launches, 3, 'no browser launch after the 429');
    assert.equal(adapter.canFetchWithBrowser('https://eagle.example/calendar'), true, 'another site is untouched');
    // 403 on a host that served the browser before: one private route, not a wall — until three in a row.
    answers.push(200, 403, 200, 403, 403);
    assert.ok((await adapter.fetchWithBrowser('https://eagle.example/calendar')).html);
    assert.equal(await adapter.fetchWithBrowser('https://eagle.example/members'), null);
    assert.equal(adapter.canFetchWithBrowser('https://eagle.example/event/1'), true);
    assert.ok((await adapter.fetchWithBrowser('https://eagle.example/event/1')).html);
    assert.equal(await adapter.fetchWithBrowser('https://eagle.example/a'), null);
    assert.equal(await adapter.fetchWithBrowser('https://eagle.example/b'), null);
    assert.equal(adapter.canFetchWithBrowser('https://eagle.example/event/2'), true, 'two in a row is not three');
    answers.push(403);
    assert.equal(await adapter.fetchWithBrowser('https://eagle.example/c'), null);
    assert.equal(adapter.canFetchWithBrowser('https://eagle.example/event/2'), false);
    // 403 before the browser was served anything: a wall.
    answers.push(403);
    assert.equal(await adapter.fetchWithBrowser('https://wall.example/'), null);
    assert.equal(adapter.canFetchWithBrowser('https://wall.example/events'), false);
    // A 404 is the page's answer and says nothing about the host.
    answers.push(404);
    assert.deepEqual(await adapter.fetchWithBrowser('https://gone.example/old'), { answered: 404 });
    assert.equal(adapter.canFetchWithBrowser('https://gone.example/new'), true);
  } finally {
    console.log = originalLog;
    WebAdapter.BROWSER_FETCH_GAP_MS = originalGap;
    shared.restore();
  }
  assert.deepEqual(lines.filter((line) => /leaves it alone/.test(line)), [
    '🧭 BROWSER: ems.example answered a real browser 429 this run — the browser leaves it alone for the rest of this run, no retry',
    '🧭 BROWSER: eagle.example answered a real browser 403 three times running — the browser leaves it alone for the rest of this run, no retry',
    '🧭 BROWSER: wall.example answered a real browser 403 before serving it any page this run — the browser leaves it alone for the rest of this run, no retry'
  ]);
  assert.ok(lines.includes('🧭 BROWSER: https://ems.example/url/4 not tried — ems.example answered a real browser 429 this run'), lines.join('\n'));
});

test('browser fetch: a browser that never answers cannot hold the run — the attempt is abandoned at the hard deadline, the browser is closed or killed, and the refusal is reported as before', async () => {
  const shared = withSharedRoot();
  const originalFetch = global.fetch;
  const originalLog = console.log;
  const originalHard = WebAdapter.BROWSER_FETCH_HARD_TIMEOUT_MS;
  const originalClose = WebAdapter.BROWSER_CLOSE_TIMEOUT_MS;
  try {
    WebAdapter.BROWSER_FETCH_HARD_TIMEOUT_MS = 80;
    WebAdapter.BROWSER_CLOSE_TIMEOUT_MS = 20;
    const adapter = new WebAdapter({ cities: CITIES, pageCache: { enabled: true, ttlDays: 3 }, politeness: {}, browserFetch: { executablePath: process.execPath } });
    global.fetch = async () => ({ ok: false, status: 403, statusText: 'Forbidden', headers: new Headers(), body: null });
    const killed = [];
    adapter.loadPuppeteer = async () => ({
      launch: async () => ({
        userAgent: async () => 'Mozilla/5.0 Chrome/155.0.0.0',
        newPage: async () => ({
          setUserAgent: async () => {},
          goto: () => new Promise(() => {}), // never answers (eaglebarwm.com, 2026-10-08)
          content: async () => ''
        }),
        close: () => new Promise(() => {}), // will not close either
        process: () => ({ killed: false, kill: (signal) => { killed.push(signal); } })
      })
    });
    const lines = [];
    console.log = (line) => lines.push(String(line));
    const startedAt = Date.now();
    await assert.rejects(() => adapter.fetchData('https://wall.example/calendar2/'), (error) => error.statusCode === 403);
    console.log = originalLog;
    assert.ok(Date.now() - startedAt < 2000, 'gave up at the deadline, not at the browser\'s pace');
    assert.deepEqual(killed, ['SIGKILL'], 'a browser that will not close is killed');
    assert.ok(lines.some((line) => /BROWSER: .*gave up after/.test(line)), lines.join('\n'));
    assert.equal(adapter._browserFetch.count, 1, 'the attempt still counts against the cap');
  } finally {
    WebAdapter.BROWSER_FETCH_HARD_TIMEOUT_MS = originalHard;
    WebAdapter.BROWSER_CLOSE_TIMEOUT_MS = originalClose;
    console.log = originalLog;
    global.fetch = originalFetch;
    shared.restore();
  }
});

test('browser fetch: the browser and the inbox are for the sites we read — a refused outbound link (a sponsor page an aggregator carries) is neither tried in Chrome nor asked of the phone', async () => {
  const shared = withSharedRoot();
  const originalFetch = global.fetch;
  const originalLog = console.log;
  try {
    const adapter = new WebAdapter({ cities: CITIES, pageCache: { enabled: true, ttlDays: 3 }, politeness: {}, browserFetch: { executablePath: process.execPath } });
    adapter.getFetchPoliteness().setConfiguredSiteTest((url) => /(^|\.)eagle\.example$/.test((url.match(/^https?:\/\/([^/?#]+)/) || ['', ''])[1]));
    global.fetch = async () => ({ ok: false, status: 403, statusText: 'Forbidden', headers: new Headers(), body: null });
    const launches = [];
    adapter.loadPuppeteer = async () => ({
      launch: async () => {
        launches.push(1);
        return {
          userAgent: async () => 'Mozilla/5.0 Chrome/155.0.0.0',
          newPage: async () => ({ setUserAgent: async () => {}, goto: async () => ({ status: () => 200, headers: () => ({ 'content-type': 'text/html' }) }), content: async () => `<html><body>${'calendar '.repeat(40)}</body></html>` }),
          close: async () => {}
        };
      }
    });
    const lines = [];
    console.log = (line) => lines.push(String(line));
    // jlab.com, thezeroproof.com, denloungewear.com: five of the twenty
    // browser launches of the 2026-10-09 run went to sponsor links.
    await assert.rejects(() => adapter.fetchData('https://www.jlab.com/'), (error) => error.statusCode === 403);
    // The host is parked after its first 403; the refusal still stands.
    await assert.rejects(() => adapter.fetchData('https://www.jlab.com/headphones'), (error) => /403/.test(String(error.message)));
    console.log = originalLog;
    assert.equal(launches.length, 0, 'no Chrome for a site we do not read');
    assert.ok(!fs.existsSync(path.join(shared.dir, 'inbox', 'requests.json')), 'nothing for the phone either');
    assert.equal(lines.filter((line) => /not a site we read/.test(line)).length, 1, 'said once per host');
    // The question shared-core asks before lifting its skip of a parked
    // host gets the same answer (dilf.uk, linked from another site's
    // listing: asked plainly and refused on five run days, 2026-12-16 →
    // 12-26, because the skip was lifted for a browser never used).
    assert.equal(adapter.canFetchWithBrowser('https://dilf.example/events/new-years-day'), false, 'no browser route for an outbound link');
    assert.equal(adapter.canFetchWithBrowser('https://www.eagle.example/calendar3/'), true, 'the site we read keeps it');
    assert.equal(adapter.noteInboxRequest('https://dilf.example/events/new-years-day', 'the host answers the Mac 429 on every run'), false, 'and the phone is not asked');
    assert.ok(!fs.existsSync(path.join(shared.dir, 'inbox', 'requests.json')), 'still nothing for the phone');
    // The configured site still gets the browser.
    console.log = () => {};
    const page = await adapter.fetchData('https://www.eagle.example/calendar2/');
    console.log = originalLog;
    assert.ok(page && page.html.includes('calendar'));
    assert.equal(launches.length, 1);
    // No run has set a test (a bare adapter): every site passes, as before.
    const bare = new WebAdapter({ cities: CITIES, politeness: {} });
    assert.equal(bare.getFetchPoliteness().isConfiguredSiteRequest('https://www.jlab.com/'), true);
  } finally {
    console.log = originalLog;
    global.fetch = originalFetch;
    shared.restore();
  }
});

test('getPublishedCalendarRecords exposes the parsed VEVENTs and fails open', async () => {
  await withFetchStub(LA_ICS_FIXTURE, async () => {
    const adapter = makeAdapter();
    const records = await adapter.getPublishedCalendarRecords('la');
    assert.ok(Array.isArray(records));
    assert.deepEqual(records.map((r) => r.uid).sort(), ['chub-la@test', 'duro-la@test', 'gala-la@test']);
    assert.equal(records.find((r) => r.uid === 'chub-la@test').rrule, 'FREQ=MONTHLY;BYDAY=3SU');
  });
  await withFetchStub(new Error('network down'), async () => {
    const adapter = makeAdapter();
    assert.equal(await adapter.getPublishedCalendarRecords('la'), null, 'fetch failure fails open to null');
  });
});

test('disk cache honors the 0.25-day TTL across adapter instances', async () => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chunky-ics-cache-'));
  const pageCache = { enabled: true, ttlDays: 3 };
  try {
    await withFetchStub(LA_ICS_FIXTURE, async (fetchCalls) => {
      const first = makeAdapter({ pageCache });
      first.pageStorageDir = cacheDir;
      await first.getExistingEvents(scrapedDuroEvent());
      assert.equal(fetchCalls(), 1, 'cold cache fetches');

      const second = makeAdapter({ pageCache });
      second.pageStorageDir = cacheDir;
      const cachedResult = await second.getExistingEvents(scrapedDuroEvent());
      assert.equal(cachedResult.length, 1, 'cache hit still yields events');
      assert.equal(fetchCalls(), 1, 'fresh disk cache serves the second run without a fetch');

      // Age the cached file beyond the 6h (0.25d) ICS TTL → refetch.
      const cachedFiles = fs.readdirSync(cacheDir, { recursive: true })
        .map(String)
        .filter((name) => name.endsWith('.json'));
      assert.equal(cachedFiles.length, 1, 'one cached ICS payload on disk');
      const cachedPath = path.join(cacheDir, cachedFiles[0]);
      const staleTime = new Date(Date.now() - 7 * 60 * 60 * 1000);
      fs.utimesSync(cachedPath, staleTime, staleTime);

      const third = makeAdapter({ pageCache });
      third.pageStorageDir = cacheDir;
      await third.getExistingEvents(scrapedDuroEvent());
      assert.equal(fetchCalls(), 2, 'stale cache (7h > 6h TTL) triggers a refetch');
    });
  } finally {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});

test('published calendar unavailable → [] and exactly one warn per city per run', async () => {
  const warns = [];
  const originalWarn = console.warn;
  console.warn = (message) => warns.push(String(message));
  try {
    await withFetchStub(new Error('network down'), async () => {
      const adapter = makeAdapter();
      assert.deepEqual(await adapter.getExistingEvents(scrapedDuroEvent()), []);
      assert.deepEqual(await adapter.getExistingEvents(scrapedDuroEvent()), [], 'second lookup degrades the same way');
      const degraded = warns.filter((message) =>
        message.includes('published calendar unavailable for la (unreadable) — merge analysis degraded to NEW'));
      assert.equal(degraded.length, 1, 'one warn per city per run');
      assert.equal(adapter._publishedCalendarSnapshots.la.status, 'unavailable');
    });
  } finally {
    console.warn = originalWarn;
  }
});

test('unsupported RRULE degrades to non-recurring and logs once per uid', async () => {
  const logs = [];
  const originalLog = console.log;
  console.log = (message) => logs.push(String(message));
  try {
    await withFetchStub(LA_ICS_FIXTURE, async () => {
      const adapter = makeAdapter();
      const query = {
        title: 'Annual Gala',
        city: 'la',
        startDate: new Date('2026-08-09T01:00:00.000Z'),
        endDate: new Date('2026-08-09T04:00:00.000Z')
      };
      const first = await adapter.getExistingEvents(query);
      const gala = first.find((event) => event.identifier === 'gala-la@test');
      assert.ok(gala, 'the unsupported series still surfaces as a plain one-off event');
      assert.equal(gala.recurrence, undefined, 'treated as non-recurring');
      await adapter.getExistingEvents(query);
      const unsupportedLogs = logs.filter((message) =>
        message.includes('unsupported RRULE for uid gala-la@test — treated as non-recurring'));
      assert.equal(unsupportedLogs.length, 1, 'logged once per uid per run');
    });
  } finally {
    console.log = originalLog;
  }
});

test('merge analysis over ICS-derived existing events: matching pair produces MERGE, not NEW', async () => {
  await withFetchStub(LA_ICS_FIXTURE, async () => {
    const adapter = makeAdapter();
    const core = new SharedCore(CITIES, { eventSchema: EventSchema });
    const analyzed = await core.prepareEventsForCalendar([scrapedDuroEvent()], adapter, {});
    assert.equal(analyzed.length, 1);
    assert.equal(analyzed[0]._action, 'merge', 'published calendar match upgrades NEW → MERGE');
  });
});

test('recurring series match routes to the hands-off override path (no series mutation intent)', async () => {
  await withFetchStub(LA_ICS_FIXTURE, async () => {
    const adapter = makeAdapter();
    const core = new SharedCore(CITIES, { eventSchema: EventSchema });
    const scraped = {
      title: 'Club Chub',
      city: 'la',
      timezone: 'America/Los_Angeles',
      startDate: new Date('2026-08-16T22:00:00.000Z'),
      endDate: new Date('2026-08-17T02:00:00.000Z')
    };
    const existing = await adapter.getExistingEvents(scraped);
    const analysis = await core.resolveCalendarAnalysisWithSeriesProbe(scraped, existing, 'upsert', adapter);
    assert.equal(analysis.action, 'new', 'series master is never merged into');
    assert.match(analysis.reason, /creating override/, 'routes to override creation');
    assert.equal(analysis.overrideIdentity.overrideUid, 'chub-la@test');
    assert.equal(analysis.overrideIdentity.overrideRecurrenceId, '20260816T220000Z');
  });
});

test('web adapter never gains a calendar write path', () => {
  const adapter = makeAdapter();
  assert.equal(typeof adapter.executeCalendarActions, 'undefined',
    'orchestrator typeof-check must keep skipping calendar execution on Node/Mac');
});

test('displayResults attaches the published-calendar snapshot info for the server header', async () => {
  await withFetchStub(LA_ICS_FIXTURE, async () => {
    const adapter = makeAdapter();
    await adapter.getExistingEvents(scrapedDuroEvent());
    const results = { totalEvents: 0, bearEvents: 0, calendarEvents: 0, parserResults: [], errors: [] };
    await adapter.displayResults(results);
    assert.ok(results.publishedCalendarSnapshots, 'snapshots ride along in the results');
    assert.equal(results.publishedCalendarSnapshots.la.status, 'ok');
    assert.ok(results.publishedCalendarSnapshots.la.fetchedAt, 'fetch age source for "calendar snapshot: la …"');
  });
});

// ---------------------------------------------------------------------------
// Calendar targets are never invented from a city string. Run 2026-07-31
// (Club Chub) resolved a Wilton Manors address to no configured city and the
// old `chunky-dad-${city}` fallback produced the target
// "chunky-dad-wilton manors" — a name with a space in it, for a calendar that
// does not exist. Unrecognized cities now fail closed to one unknown target.
// ---------------------------------------------------------------------------

test('getCalendarName fails closed for an unrecognized city and logs it once', () => {
  const adapter = makeAdapter();
  assert.equal(adapter.getCalendarName('la'), 'chunky-dad-la', 'configured cities are untouched');

  const lines = [];
  const originalLog = console.log;
  console.log = (...args) => { lines.push(args.join(' ')); };
  let names;
  try {
    names = ['wilton manors', 'wilton manors', '', undefined, 'default']
      .map(city => adapter.getCalendarName(city));
  } finally {
    console.log = originalLog;
  }

  for (const name of names) {
    assert.equal(name, 'chunky-dad-unknown', 'every unrecognized city routes to the one unknown target');
    assert.ok(!/\s/.test(name), 'a calendar name can never contain whitespace');
  }

  const wiltonLines = lines.filter(line => line.includes('wilton manors'));
  assert.equal(wiltonLines.length, 1, 'logged once per distinct unrecognized city, not once per event');
  assert.ok(wiltonLines[0].includes('Unrecognized city'), `expected the visible drop line, got: ${wiltonLines[0]}`);
});

// ---------------------------------------------------------------------------
// REPORT-ONLY sanity flags: the small-batch event detail block prints an
// additive line for flagged events (stamped upstream by
// SharedCore.getEventSanityFlags) and stays silent otherwise.
// ---------------------------------------------------------------------------

test('displayCalendarEvents prints the sanity line only for flagged events', () => {
  const adapter = makeAdapter();
  const lines = [];
  const originalLog = console.log;
  console.log = (...args) => { lines.push(args.join(' ')); };
  try {
    adapter.displayCalendarEvents([
      {
        title: '6:30 PM',
        startDate: '2026-08-01T02:00:00.000Z',
        _sanityFlags: [{ code: 'title-is-date-phrase', detail: 'title is entirely a date/time expression' }]
      },
      { title: 'Plain', startDate: '2026-08-01T02:00:00.000Z' }
    ], { name: 'test-parser' });
  } finally {
    console.log = originalLog;
  }
  const sanityLines = lines.filter(line => line.includes('⚠️ Sanity:'));
  assert.deepEqual(sanityLines, ['   ⚠️ Sanity: title-is-date-phrase']);
});

// ---------------------------------------------------------------------------
// Shared Mac↔phone storage root (CHUNKY_SHARED_STORAGE_DIR). Opt-in: the env
// var points at the phone's chunky-dad-scraper tree and the Node adapter then
// reads/writes the SAME cache entries the phone does (device-parity keys),
// persists runs/logs with the phone's naming, defers all pruning to the
// phone, and ABORTS LOUDLY when the root is unreachable (no-partial-runs).
// ---------------------------------------------------------------------------

function makeSharedRootFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chunky-shared-root-'));
  fs.mkdirSync(path.join(root, 'storage', 'pages'), { recursive: true });
  return root;
}

async function withSharedRootEnv(value, run) {
  const prev = process.env.CHUNKY_SHARED_STORAGE_DIR;
  if (value === undefined) {
    delete process.env.CHUNKY_SHARED_STORAGE_DIR;
  } else {
    process.env.CHUNKY_SHARED_STORAGE_DIR = value;
  }
  try {
    return await run();
  } finally {
    if (prev === undefined) {
      delete process.env.CHUNKY_SHARED_STORAGE_DIR;
    } else {
      process.env.CHUNKY_SHARED_STORAGE_DIR = prev;
    }
  }
}

// The real device page entry this key derivation is verified against
// (READ-only evidence from the phone's tree):
//   storage/pages/api.redeyetickets.com/api__v1__events__search--q-1b8y3s1.json
// The phone's JavaScriptCore has no URL/URLSearchParams, so its --q- hash is
// computed over the RAW query order; Node's sorted-query derivation yields
// --q-10f5jmh for the same URL and would orphan every phone entry.
const DEVICE_PAGE_URL = 'https://api.redeyetickets.com/api/v1/events/search?q=goldiloxx&per_page=25';
const DEVICE_PAGE_HOST_DIR = 'api.redeyetickets.com';
const DEVICE_PAGE_FILE = 'api__v1__events__search--q-1b8y3s1.json';

test('shared root: env repoints the page cache at the phone tree, logs prune deferral, and adds no prune paths', async () => {
  const root = makeSharedRootFixture();
  try {
    await withSharedRootEnv(root, async () => {
      const lines = [];
      const originalLog = console.log;
      console.log = (...args) => { lines.push(args.join(' ')); };
      let adapter;
      try {
        adapter = makeAdapter();
      } finally {
        console.log = originalLog;
      }
      assert.equal(adapter.sharedStorageRoot, root);
      assert.equal(adapter.pageStorageDir, path.join(root, 'storage', 'pages'));
      const deferral = lines.filter((line) => line.includes('retention pruning is deferred to the cache owner'));
      assert.equal(deferral.length, 1, 'one loud line says the phone owns deletion');
      // The web adapter must never grow a deletion path of its own: the
      // phone owns retention for the shared tree.
      assert.equal(typeof adapter.cleanupOldFiles, 'undefined');
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('shared root: unreachable or malformed root ABORTS construction (never a silent local fallback)', async () => {
  await withSharedRootEnv(path.join(os.tmpdir(), `chunky-missing-${Date.now()}`), async () => {
    assert.throws(() => makeAdapter(), /unreachable/i, 'missing dir aborts');
  });
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'chunky-bare-root-'));
  try {
    await withSharedRootEnv(bare, async () => {
      assert.throws(() => makeAdapter(), /storage\/ subtree/i, 'a root without storage/ is the wrong directory');
    });
  } finally {
    fs.rmSync(bare, { recursive: true, force: true });
  }
});

test('shared root: device-parity page keys — a phone-written entry (raw query order) is a HIT', async () => {
  const root = makeSharedRootFixture();
  try {
    await withSharedRootEnv(root, async () => {
      const adapter = makeAdapter({ pageCache: { enabled: true, ttlDays: 3 } });
      const parts = adapter.getPageCachePathParts(DEVICE_PAGE_URL);
      assert.equal(parts.hostDir, DEVICE_PAGE_HOST_DIR);
      assert.equal(parts.fileName, DEVICE_PAGE_FILE, 'derived name matches the real device entry byte-for-byte');
      assert.equal(parts.normalizedUrl, DEVICE_PAGE_URL, 'the phone stores the raw trimmed URL');

      const hostDir = path.join(root, 'storage', 'pages', DEVICE_PAGE_HOST_DIR);
      fs.mkdirSync(hostDir, { recursive: true });
      fs.writeFileSync(path.join(hostDir, DEVICE_PAGE_FILE), JSON.stringify({
        url: DEVICE_PAGE_URL,
        fetchedAt: new Date().toISOString(),
        statusCode: 200,
        headers: {},
        fetchState: 'downloaded',
        html: '{"events":[]}'
      }, null, 2));

      const cached = await adapter.readCachedPage(DEVICE_PAGE_URL, adapter.getPageCacheConfig());
      assert.ok(cached, 'phone-seeded entry is served to the Mac run');
      assert.equal(cached.html, '{"events":[]}');
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('shared root: cache writes are temp-file-then-rename in the same dir, device envelope preserved', async () => {
  const root = makeSharedRootFixture();
  try {
    await withSharedRootEnv(root, async () => {
      const adapter = makeAdapter({ pageCache: { enabled: true, ttlDays: 3 } });
      const realFs = adapter.fs;
      const renames = [];
      adapter.fs = {
        ...realFs,
        promises: {
          ...realFs.promises,
          rename: async (from, to) => { renames.push({ from, to }); return realFs.promises.rename(from, to); }
        }
      };

      await adapter.writeCachedPage(DEVICE_PAGE_URL, {
        html: '{"events":[1]}', url: DEVICE_PAGE_URL, statusCode: 200, headers: {}
      }, adapter.getPageCacheConfig());

      assert.equal(renames.length, 1, 'write goes through rename');
      assert.equal(path.dirname(renames[0].from), path.dirname(renames[0].to), 'temp file lives in the same directory (atomic rename)');
      const finalPath = path.join(root, 'storage', 'pages', DEVICE_PAGE_HOST_DIR, DEVICE_PAGE_FILE);
      assert.equal(renames[0].to, finalPath);

      const written = JSON.parse(fs.readFileSync(finalPath, 'utf8'));
      assert.deepEqual(Object.keys(written), ['url', 'fetchedAt', 'statusCode', 'headers', 'fetchState', 'html'],
        'exact device envelope (field order included)');
      assert.equal(written.fetchState, 'downloaded');

      const leftovers = fs.readdirSync(path.dirname(finalPath)).filter((name) => name.includes('.tmp-'));
      assert.deepEqual(leftovers, [], 'no torn temp files left for iCloud to sync');
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// 2026-09-27: two minutes without a network wrote this exact record over
// bearbrum.com's cached root page, and the next four runs replayed it as a
// permanent failure. Nothing answered, so nothing is known about the page.
test('shared root: a cached CONNECTION failure is a cache MISS; a cached 404 is still replayed', async () => {
  const root = makeSharedRootFixture();
  try {
    await withSharedRootEnv(root, async () => {
      const adapter = makeAdapter({ pageCache: { enabled: true, ttlDays: 3 } });
      const outageUrl = 'https://www.bearbrum.com/';
      const outageParts = adapter.getPageCachePathParts(outageUrl);
      const outageDir = path.join(root, 'storage', 'pages', outageParts.hostDir);
      fs.mkdirSync(outageDir, { recursive: true });
      fs.writeFileSync(path.join(outageDir, outageParts.fileName), JSON.stringify({
        url: outageUrl,
        fetchedAt: '2026-09-27T15:13:08.626Z',
        statusCode: null,
        headers: {},
        fetchState: 'failed',
        failure: {
          nonRetryable: true,
          context: 'root-page',
          error: 'HTTP request failed for https://www.bearbrum.com/: fetch failed'
        }
      }, null, 2));
      const cached = await adapter.readCachedPage(outageUrl, adapter.getPageCacheConfig());
      assert.equal(cached, null, 'the page is asked for again');

      const goneUrl = 'https://precinctdtla.com/9-30-26/sissy-4/';
      const goneParts = adapter.getPageCachePathParts(goneUrl);
      const goneDir = path.join(root, 'storage', 'pages', goneParts.hostDir);
      fs.mkdirSync(goneDir, { recursive: true });
      fs.writeFileSync(path.join(goneDir, goneParts.fileName), JSON.stringify({
        url: goneUrl,
        fetchedAt: '2026-09-27T17:25:11.000Z',
        statusCode: 404,
        headers: {},
        fetchState: 'failed',
        failure: {
          nonRetryable: true,
          context: 'crawl-page',
          error: 'HTTP request failed for https://precinctdtla.com/9-30-26/sissy-4/: HTTP 404: '
        }
      }, null, 2));
      await assert.rejects(
        adapter.readCachedPage(goneUrl, adapter.getPageCacheConfig()),
        (error) => error.cachedFailure === true && error.statusCode === 404,
        'what the server answered is still remembered'
      );
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('shared root: dataless iCloud stub (0-byte placeholder) is a cache MISS, never a crash', async () => {
  const root = makeSharedRootFixture();
  try {
    await withSharedRootEnv(root, async () => {
      const adapter = makeAdapter({ pageCache: { enabled: true, ttlDays: 3 } });
      assert.equal(adapter.pageStorageDir, path.join(root, 'storage', 'pages'), 'reads target the shared tree');
      const hostDir = path.join(root, 'storage', 'pages', DEVICE_PAGE_HOST_DIR);
      fs.mkdirSync(hostDir, { recursive: true });
      fs.writeFileSync(path.join(hostDir, DEVICE_PAGE_FILE), '');
      const cached = await adapter.readCachedPage(DEVICE_PAGE_URL, adapter.getPageCacheConfig());
      assert.equal(cached, null, 'evicted stub fails open to a refetch');
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// 2026-08 incident: writeFileAtomicallyNode renamed a temp file OVER a
// dataless (evicted) iCloud placeholder, which deadlocks inside fileproviderd
// — the awaited rename never resolves and the run hangs silently. Defense:
// under the shared root the destination is unlinked before the rename.
test('shared root: writeFileAtomicallyNode unlinks an existing destination BEFORE the rename (never rename over a possibly-dataless target)', async () => {
  const root = makeSharedRootFixture();
  try {
    await withSharedRootEnv(root, async () => {
      const adapter = makeAdapter({ pageCache: { enabled: true, ttlDays: 3 } });
      const realFs = adapter.fs;
      const ops = [];
      adapter.fs = {
        ...realFs,
        promises: {
          ...realFs.promises,
          unlink: async (p) => { ops.push(['unlink', p]); return realFs.promises.unlink(p); },
          rename: async (from, to) => { ops.push(['rename', to]); return realFs.promises.rename(from, to); }
        }
      };

      const hostDir = path.join(root, 'storage', 'pages', DEVICE_PAGE_HOST_DIR);
      fs.mkdirSync(hostDir, { recursive: true });
      const finalPath = path.join(hostDir, DEVICE_PAGE_FILE);
      fs.writeFileSync(finalPath, 'stale entry (a dataless stub in production)');

      await adapter.writeFileAtomicallyNode(finalPath, 'fresh contents');

      const unlinkIndex = ops.findIndex(([op, p]) => op === 'unlink' && p === finalPath);
      const renameIndex = ops.findIndex(([op, p]) => op === 'rename' && p === finalPath);
      assert.notEqual(unlinkIndex, -1, 'existing destination is unlinked (a dataless target would deadlock the rename in fileproviderd)');
      assert.notEqual(renameIndex, -1, 'write still lands via rename');
      assert.ok(unlinkIndex < renameIndex, 'unlink happens BEFORE the rename');
      assert.equal(fs.readFileSync(finalPath, 'utf8'), 'fresh contents');
    });

    // Shared root OFF: the pure atomic rename is preserved (no unlink — the
    // local tree has no dataless files and the rename-over is what makes the
    // write atomic for concurrent readers).
    await withSharedRootEnv(undefined, async () => {
      const adapter = makeAdapter();
      const realFs = adapter.fs;
      const unlinks = [];
      adapter.fs = {
        ...realFs,
        promises: {
          ...realFs.promises,
          unlink: async (p) => { unlinks.push(p); return realFs.promises.unlink(p); }
        }
      };
      const localDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chunky-local-write-'));
      try {
        const target = path.join(localDir, 'entry.json');
        fs.writeFileSync(target, 'old');
        await adapter.writeFileAtomicallyNode(target, 'new');
        assert.deepEqual(unlinks, [], 'local writes keep the pure atomic rename');
        assert.equal(fs.readFileSync(target, 'utf8'), 'new');
      } finally {
        fs.rmSync(localDir, { recursive: true, force: true });
      }
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// JS-side timeouts cannot cancel a wedged syscall, but they MUST stop the
// run from awaiting it forever: a wedged rename/unlink under the shared root
// is treated as a failed write (loud line, error thrown to the caller's
// catch) instead of hanging the pipeline — the incident's 22-minute silence.
test('shared root: a wedged rename/unlink is bounded — fails loudly instead of hanging the run', async () => {
  const root = makeSharedRootFixture();
  const HUNG = Symbol('hung');
  const raceAgainstGuard = (promise) => Promise.race([
    promise.then(() => 'resolved', (error) => error),
    new Promise((resolve) => setTimeout(() => resolve(HUNG), 2000))
  ]);
  try {
    await withSharedRootEnv(root, async () => {
      const hostDir = path.join(root, 'storage', 'pages', DEVICE_PAGE_HOST_DIR);
      fs.mkdirSync(hostDir, { recursive: true });
      const finalPath = path.join(hostDir, DEVICE_PAGE_FILE);

      const lines = [];
      const originalLog = console.log;
      console.log = (...args) => { lines.push(args.join(' ')); originalLog.apply(console, args); };
      try {
        // Wedged rename (kernel-stuck syscall in production; a promise that
        // never settles here — the destination does not exist, so no unlink).
        const renameAdapter = makeAdapter({ timeout: 80 });
        const realFs = renameAdapter.fs;
        renameAdapter.fs = {
          ...realFs,
          promises: { ...realFs.promises, rename: () => new Promise(() => {}) }
        };
        const renameOutcome = await raceAgainstGuard(renameAdapter.writeFileAtomicallyNode(finalPath, 'contents'));
        assert.notEqual(renameOutcome, HUNG, 'a wedged rename must not hang the run (bounded shared-root fs op)');
        assert.match(renameOutcome.message, /timed out/i, 'the bounded op reports the timeout as a failed write');

        // Wedged unlink (destination exists → the unlink-first path runs).
        fs.writeFileSync(finalPath, 'existing');
        const unlinkAdapter = makeAdapter({ timeout: 80 });
        const realFs2 = unlinkAdapter.fs;
        unlinkAdapter.fs = {
          ...realFs2,
          promises: { ...realFs2.promises, unlink: () => new Promise(() => {}) }
        };
        const unlinkOutcome = await raceAgainstGuard(unlinkAdapter.writeFileAtomicallyNode(finalPath, 'contents'));
        assert.notEqual(unlinkOutcome, HUNG, 'a wedged unlink must not hang the run either');
        assert.match(unlinkOutcome.message, /timed out/i);
      } finally {
        console.log = originalLog;
      }
      assert.ok(
        lines.some((line) => line.includes('Shared storage fs op timed out')),
        'timed-out shared-root fs ops say so loudly'
      );
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('shared root: saveRunToSharedStorage writes the phone version-2 run JSON + log with YYYYMMDD-HHMMSS naming', async () => {
  const root = makeSharedRootFixture();
  try {
    await withSharedRootEnv(root, async () => {
      const adapter = makeAdapter();
      const circular = { name: 'loop' };
      circular.self = circular;
      const results = {
        totalEvents: 3,
        bearEvents: 2,
        calendarEvents: 0,
        errors: ['one error'],
        runContext: { type: 'manual', environment: 'node', trigger: 'node' },
        config: { config: { dryRun: true } },
        analyzedEvents: [{
          title: 'Test Bear Night',
          startDate: '2026-08-15T02:00:00.000Z',
          _action: 'new',
          _parserConfig: { name: 'p', parser: 'ai', dryRun: true, city: 'la', calendarSearchRangeDays: 2, urls: ['x'], hugeBlob: 'y' },
          onTap: () => {},
          circular
        }],
        bearDroppedEvents: [{ reason: 'not bear', _parserConfig: { big: true }, event: { title: 'Drop', _working: 'x' } }],
        parserResults: [{ name: 'p', bearEvents: 2, totalEvents: 3 }],
        calendarHygiene: [],
        publishedCalendarSnapshots: { la: { status: 'ok', fetchedAt: '2026-08-14T10:00:00.000Z' }, sydney: { status: 'unavailable', fetchedAt: null, reason: 'missing' } }
      };

      const runId = await adapter.saveRunToSharedStorage(results, { logText: 'line one\nline two' });
      assert.match(runId, /^\d{8}-\d{6}$/, 'phone-format run id');
      assert.equal(results.savedRunId, runId);

      const runPath = path.join(root, 'runs', `${runId}.json`);
      const payload = JSON.parse(fs.readFileSync(runPath, 'utf8'));
      assert.equal(payload.version, 2, 'phone saved-run envelope version');
      assert.deepEqual(payload.publishedCalendarSnapshots, results.publishedCalendarSnapshots,
        'which saved calendars were read rides in the run file — the deck refuses a run that read none');
      assert.equal(payload.summary.runId, runId);
      assert.deepEqual(payload.summary.totals, { totalEvents: 3, bearEvents: 2, calendarEvents: 0, errors: 1 });
      assert.deepEqual(payload.summary.parserSummaries, [{ name: 'p', bearEvents: 2, totalEvents: 3 }]);
      const savedEvent = payload.analyzedEvents[0];
      assert.deepEqual(Object.keys(savedEvent._parserConfig).sort(),
        ['calendarSearchRangeDays', 'city', 'dryRun', 'name', 'parser'],
        'parser config slimmed exactly like the phone save');
      assert.equal(savedEvent.onTap, undefined, 'functions stripped');
      assert.equal(payload.bearDroppedEvents[0]._parserConfig, undefined);
      assert.equal(payload.bearDroppedEvents[0].event._working, undefined);

      const logPath = path.join(root, 'logs', `${runId}.log`);
      const logContent = fs.readFileSync(logPath, 'utf8');
      const [firstLine] = logContent.split('\n');
      assert.match(firstLine, /^\d{4}-\d{2}-\d{2}T.* - \{/, 'phone log summary first line');
      const summary = JSON.parse(firstLine.slice(firstLine.indexOf(' - ') + 3));
      assert.equal(summary.runId, runId);
      assert.deepEqual(summary.totals, { totalEvents: 3, bearEvents: 2, calendarEvents: 0, errors: 1 });
      assert.ok(logContent.includes('line one\nline two'), 'teed console lines persisted');

      const tmpLeftovers = [...fs.readdirSync(path.join(root, 'runs')), ...fs.readdirSync(path.join(root, 'logs'))]
        .filter((name) => name.includes('.tmp-'));
      assert.deepEqual(tmpLeftovers, [], 'run/log writes are atomic too');

      // FAILED run: the log (the evidence) is still written; no run JSON.
      const runsBefore = fs.readdirSync(path.join(root, 'runs')).length;
      const failedId = await adapter.saveRunToSharedStorage(null, { logText: 'boom trace', failure: 'pipeline exploded' });
      assert.match(failedId, /^\d{8}-\d{6}$/);
      assert.equal(fs.readdirSync(path.join(root, 'runs')).length, runsBefore, 'no run JSON for a failed run');
      const failedLog = fs.readFileSync(path.join(root, 'logs', `${failedId}.log`), 'utf8');
      assert.ok(failedLog.includes('pipeline exploded'));
      assert.ok(failedLog.includes('boom trace'));
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('shared root off: saveRunToSharedStorage is a no-op and page keys keep the existing local derivation', async () => {
  await withSharedRootEnv(undefined, async () => {
    const adapter = makeAdapter();
    assert.equal(adapter.sharedStorageRoot, null);
    assert.equal(await adapter.saveRunToSharedStorage({ totalEvents: 0 }, {}), null);
    // Local derivation (sorted query) is untouched for the local cache tree.
    const parts = adapter.getPageCachePathParts(DEVICE_PAGE_URL);
    assert.equal(parts.fileName, 'api__v1__events__search--q-10f5jmh.json');
  });
});

test('CHUNKY_RUN_AUTOMATION marks the run context as a scheduled automation run', async () => {
  const prev = process.env.CHUNKY_RUN_AUTOMATION;
  try {
    process.env.CHUNKY_RUN_AUTOMATION = '1';
    const context = makeAdapter().getRunContext();
    assert.equal(context.type, 'automated');
    assert.equal(context.trigger, 'scheduled');
    assert.equal(context.automationRun, true);

    delete process.env.CHUNKY_RUN_AUTOMATION;
    const manual = makeAdapter().getRunContext();
    assert.equal(manual.type, 'manual');
  } finally {
    if (prev === undefined) delete process.env.CHUNKY_RUN_AUTOMATION;
    else process.env.CHUNKY_RUN_AUTOMATION = prev;
  }
});

// ---------------------------------------------------------------------------
// PERSISTENT MANUAL BEAR VERDICTS — web/Node twin of the Scriptable store
// (wave 5): same bear-verdicts.json contract under the adapter's local state
// dir, so Mac-server runs honor the phone's stored verdicts when the file is
// synced there (and fail soft to an empty store everywhere else).
// ---------------------------------------------------------------------------

test('bear verdict store: web adapter round-trips bear-verdicts.json under its local state dir', async () => {
  const adapter = makeAdapter();
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chunky-verdicts-'));
  adapter.localStateDir = stateDir;
  try {
    assert.deepEqual(await adapter.loadBearVerdicts(), [], 'missing file → empty store');

    await adapter.saveBearVerdicts([{
      verdict: 'bear',
      stampedAt: '2026-08-12T04:20:00.000Z',
      title: 'MEAT RACK',
      venue: 'Eagle LA'
    }]);
    const loaded = await adapter.loadBearVerdicts();
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].verdict, 'bear');
    assert.equal(loaded[0].title, 'MEAT RACK');

    // Corrupt file fails soft to an empty store, never throws.
    fs.writeFileSync(path.join(stateDir, 'bear-verdicts.json'), '{nope');
    assert.deepEqual(await adapter.loadBearVerdicts(), []);
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Curated festival dataset (data/festivals.json) — injected like bars and
// promoters; on Node the repo checkout IS the deploy source.
// ---------------------------------------------------------------------------

test('loadConfiguration (Node) injects config.festivals from data/festivals.json', async () => {
  const adapter = new WebAdapter();
  const config = await adapter.loadConfiguration();
  assert.ok(Array.isArray(config.festivals), 'festivals is an array');
  assert.ok(config.festivals.length > 0, 'the curated dataset is non-empty');
  const beefdip = config.festivals.find((entry) => entry.key === 'beefdip-bear-week');
  assert.ok(beefdip, 'the curated BeefDip entry rides along');
  assert.equal(beefdip.cityKey, 'pv');
  assert.ok(beefdip.nextDates && beefdip.nextDates.start, 'nextDates survive the load');
});

test('refreshRemoteFestivals (Node) is an honest pass-through of the repo dataset', async () => {
  const adapter = new WebAdapter();
  const local = [{ key: 'beefdip-bear-week', name: 'BeefDip Bear Week' }];
  const result = await adapter.refreshRemoteFestivals(local);
  assert.deepEqual(result.festivals, local, 'the repo checkout is already current — no network');
  assert.deepEqual(result.counts, { remote: 0, localOnly: 1 });
  const empty = await adapter.refreshRemoteFestivals(null);
  assert.deepEqual(empty.festivals, [], 'a missing list normalizes to an empty array');
});

// ---------------------------------------------------------------------------
// Learned dead-end store persistence (run 20260815-083809: scheduled Mac runs
// re-crawled the same 403'd eventim deep-links every run because the Node
// adapter's store was in-memory only — it learned dead ends and threw them
// away at process exit). Same dead-ends.json contract as the phone: at the
// shared storage root when active (the phone's tree keeps ONE store for both
// devices), under the local state dir otherwise.
// ---------------------------------------------------------------------------

const DEAD_END_STORE_FIXTURE = {
  'https://wl.eventim.us/event/out-and-abt-august/700533?afflky=3dollarbill': {
    firstSeen: '2026-08-15T08:38:09.000Z',
    lastSeen: '2026-08-15T08:38:09.000Z',
    misses: 1,
    lastStatus: 403
  },
  '::hosts': {
    'wl.eventim.us': {
      firstSeen: '2026-08-15T08:38:09.000Z',
      lastSeen: '2026-08-15T08:38:09.000Z',
      misses: 2,
      lastStatus: 403
    }
  }
};

test('dead-end store: node adapter round-trips dead-ends.json under its local state dir', async () => {
  const adapter = makeAdapter();
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chunky-deadends-'));
  adapter.localStateDir = stateDir;
  try {
    assert.deepEqual(await adapter.loadDeadEnds(), {}, 'missing file → empty store');

    await adapter.saveDeadEnds(DEAD_END_STORE_FIXTURE);
    assert.ok(fs.existsSync(path.join(stateDir, 'dead-ends.json')), 'store written to dead-ends.json');

    // A FRESH adapter instance (i.e. the next scheduled run's process) reads it back
    const nextRun = makeAdapter();
    nextRun.localStateDir = stateDir;
    assert.deepEqual(await nextRun.loadDeadEnds(), DEAD_END_STORE_FIXTURE, 'store survives across processes');

    // Corrupt file fails soft to an empty store, never throws.
    fs.writeFileSync(path.join(stateDir, 'dead-ends.json'), '{nope');
    assert.deepEqual(await nextRun.loadDeadEnds(), {});
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test('dead-end store: node adapter reads and writes dead-ends.json at the shared storage root when active', async () => {
  const root = makeSharedRootFixture();
  try {
    await withSharedRootEnv(root, async () => {
      const adapter = makeAdapter();
      assert.equal(
        adapter.getDeadEndsFilePath(),
        path.join(root, 'dead-ends.json'),
        'same location the phone keeps its store (chunky-dad-scraper root)'
      );
      await adapter.saveDeadEnds(DEAD_END_STORE_FIXTURE);

      const nextRun = makeAdapter();
      assert.deepEqual(await nextRun.loadDeadEnds(), DEAD_END_STORE_FIXTURE, 'both devices share one store');
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// OCR image downscale (run 20260815-102447: six og-image-vet passes returned
// 0 tokens with finish_reason "length" — Node sent full-size images while
// ScriptableAdapter has always capped the longest side at 1024, and the
// overflow retry's 768px request returned identical bytes so it was skipped).
// ---------------------------------------------------------------------------

test('getDownscaledImageDimensions: longest-side cap decision, fail-open on bad input', () => {
  // Landscape and portrait both scale by the longest side, aspect preserved.
  assert.deepEqual(WebAdapter.getDownscaledImageDimensions(2000, 500, 1024), { width: 1024, height: 256 });
  assert.deepEqual(WebAdapter.getDownscaledImageDimensions(500, 2000, 1024), { width: 256, height: 1024 });
  // Already fits (or exactly fits) → no resize.
  assert.equal(WebAdapter.getDownscaledImageDimensions(800, 600, 1024), null);
  assert.equal(WebAdapter.getDownscaledImageDimensions(1024, 1024, 1024), null);
  // Unusable inputs fail open — no resize rather than a guessed one.
  assert.equal(WebAdapter.getDownscaledImageDimensions(0, 500, 1024), null);
  assert.equal(WebAdapter.getDownscaledImageDimensions(undefined, 500, 1024), null);
  assert.equal(WebAdapter.getDownscaledImageDimensions(2000, 500, 0), null);
  assert.equal(WebAdapter.getDownscaledImageDimensions(2000, 500, NaN), null);
  // A pathologically thin strip never collapses to zero.
  assert.deepEqual(WebAdapter.getDownscaledImageDimensions(5000, 2, 1024), { width: 1024, height: 1 });
});

// Dependency-free PNG generator (node:zlib): 8-bit RGB, one solid color.
function makeTestPng(width, height) {
  const zlib = require('node:zlib');
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body) >>> 0, 0);
    return Buffer.concat([length, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x77)]);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

// Independent JPEG dimension reader (SOF frame header) so the resized output
// is verified without sharp/sips.
function readJpegSize(buffer) {
  if (buffer[0] !== 0xFF || buffer[1] !== 0xD8) return null;
  let offset = 2;
  while (offset + 9 < buffer.length) {
    if (buffer[offset] !== 0xFF) { offset++; continue; }
    const marker = buffer[offset + 1];
    if (marker >= 0xC0 && marker <= 0xCF && marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC) {
      return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) };
    }
    offset += 2 + buffer.readUInt16BE(offset + 2);
  }
  return null;
}

// The CI test job runs WITHOUT npm install (see .github/workflows/tests.yml),
// so resize-behavior tests only run where a capability exists: sharp
// (anywhere npm install ran) or macOS sips (the Mac scheduler's environment).
// Probed locally — not via the adapter — so these tests still RUN (and fail)
// against code without the capability ladder.
function probeLocalResizeCapability() {
  try { require('sharp'); return true; } catch (_) {}
  try {
    return process.platform === 'darwin' && require('node:fs').existsSync('/usr/bin/sips');
  } catch (_) { return false; }
}
const RESIZE_CAPABLE = probeLocalResizeCapability();

// fetch stub returning raw image bytes for the Node image-fetch tests.
async function withImageFetchStub(imageBuffer, run) {
  const originalFetch = global.fetch;
  global.fetch = async () => ({
    ok: true,
    status: 200,
    arrayBuffer: async () => imageBuffer.buffer.slice(imageBuffer.byteOffset, imageBuffer.byteOffset + imageBuffer.byteLength)
  });
  try {
    return await run();
  } finally {
    global.fetch = originalFetch;
  }
}

test('fetchImageAsBase64 (Node) caps the longest side at the default 1024 before encoding', { skip: !RESIZE_CAPABLE }, async () => {
  const bigPng = makeTestPng(2000, 500);
  await withImageFetchStub(bigPng, async () => {
    const adapter = new WebAdapter();
    const base64 = await adapter.fetchImageAsBase64('https://cdn.example/big.png');
    const size = readJpegSize(Buffer.from(base64, 'base64'));
    assert.ok(size, 'the downscaled payload is a decodable JPEG');
    assert.equal(size.width, 1024);
    assert.equal(size.height, 256);
  });
});

test('fetchImageAsBase64 (Node) honors an explicit smaller maxDimension (the overflow retry contract)', { skip: !RESIZE_CAPABLE }, async () => {
  const bigPng = makeTestPng(1600, 1600);
  await withImageFetchStub(bigPng, async () => {
    const adapter = new WebAdapter();
    const base64 = await adapter.fetchImageAsBase64('https://cdn.example/square.png', 30, 768);
    const size = readJpegSize(Buffer.from(base64, 'base64'));
    assert.ok(size, 'the downscaled payload is a decodable JPEG');
    assert.equal(size.width, 768);
    assert.equal(size.height, 768);
  });
});

test('fetchImageAsBase64 (Node) passes small images through byte-identical (no re-encode)', async () => {
  const smallPng = makeTestPng(300, 200);
  await withImageFetchStub(smallPng, async () => {
    const adapter = new WebAdapter();
    const base64 = await adapter.fetchImageAsBase64('https://cdn.example/small.png');
    assert.equal(base64, smallPng.toString('base64'),
      'an image that already fits is never recompressed');
  });
});

test('fetchImageAsBase64 (Node) with maxDimension 0 disables the cap entirely', async () => {
  const bigPng = makeTestPng(2000, 500);
  await withImageFetchStub(bigPng, async () => {
    const adapter = new WebAdapter();
    const base64 = await adapter.fetchImageAsBase64('https://cdn.example/full.png', 30, 0);
    assert.equal(base64, bigPng.toString('base64'), 'cap disabled → original bytes');
  });
});

test('downscaleImageBufferForOcr falls back LOUDLY to the original buffer on undecodable bytes', async () => {
  const adapter = new WebAdapter();
  const garbage = Buffer.from('not an image at all');
  const result = await adapter.downscaleImageBufferForOcr(garbage, 1024, 'https://cdn.example/garbage.bin');
  assert.equal(result, garbage, 'undecodable bytes degrade to the pre-fix payload, never throw');
});

// ---------------------------------------------------------------------------
// One read per URL per run: the in-memory memo in front of fetchData.
// ---------------------------------------------------------------------------

test('fetchData: fresh skips the memo; a session exchange keeps the cookie a redirect sets and sends it on every later request to that host', async () => {
  const adapter = new WebAdapter();
  const calls = [];
  const originalFetch = global.fetch;
  const headersOf = (pairs, cookies = []) => ({ get: (name) => pairs[name.toLowerCase()] || null, getSetCookie: () => cookies, entries: () => Object.entries(pairs)[Symbol.iterator]() });
  global.fetch = async (url, options) => {
    calls.push({ url: String(url), method: options.method, cookie: options.headers.Cookie || '', redirect: options.redirect || 'follow', hasBody: Boolean(options.body) });
    if (options.method === 'POST' && options.body === 'a=1') {
      return { ok: false, status: 302, statusText: 'Found', headers: headersOf({ location: '/events/' }, ['de_age=ok; Path=/; Max-Age=31536000; HttpOnly', 'theme=dark; Path=/']), text: async () => '' };
    }
    return { ok: true, status: 200, statusText: 'OK', headers: headersOf({}), text: async () => `<html><body>${options.headers.Cookie ? 'inside' : 'gate'}</body></html>` };
  };
  const quiet = console.log;
  console.log = () => {};
  try {
    const url = 'https://gated.example/events/';
    assert.match((await adapter.fetchData(url)).html, /gate/);
    assert.match((await adapter.fetchData(url)).html, /gate/);
    assert.equal(calls.length, 1, 'the repeat came from memory');
    await adapter.fetchData(url, { fresh: true, session: true });
    assert.equal(calls.length, 2, 'fresh goes to the site');
    const answered = await adapter.fetchData(url, { method: 'POST', body: 'a=1', session: true, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    assert.match(answered.html, /inside/, 'the redirect was followed by hand, with the cookie it set');
    const hops = calls.slice(2);
    assert.deepEqual(hops.map(c => [c.method, c.redirect, c.hasBody, c.cookie]), [['POST', 'manual', true, ''], ['GET', 'manual', false, 'de_age=ok; theme=dark']]);
    // Every later request of the run to that host carries it; other hosts never do.
    await adapter.fetchData('https://gated.example/wp-admin/admin-ajax.php', { method: 'POST', body: 'mec_month=10' });
    assert.equal(calls[calls.length - 1].cookie, 'de_age=ok; theme=dark');
    await adapter.fetchData('https://other.example/');
    assert.equal(calls[calls.length - 1].cookie, '');
  } finally {
    global.fetch = originalFetch;
    console.log = quiet;
  }
});

test('fetchData reads a URL once per run and serves every repeat from memory', async () => {
  const adapter = new WebAdapter();
  const calls = [];
  const originalFetch = global.fetch;
  global.fetch = async (url) => {
    calls.push(String(url));
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: new Map(),
      text: async () => '<html><body>one</body></html>'
    };
  };
  const quiet = console.log;
  console.log = () => {};
  try {
    const first = await adapter.fetchData('https://eaglela.example/events/b-bar/');
    // The SAME document under a hash and an empty query is the same read
    const second = await adapter.fetchData('https://eaglela.example/events/b-bar/#poster');
    const third = await adapter.fetchData('https://eaglela.example/events/b-bar/');
    assert.equal(calls.length, 1, 'the URL is fetched exactly once');
    assert.equal(second.html, first.html);
    assert.equal(third.html, first.html);
    // Each caller gets its own object — a stamp on one never reaches the next
    second.html = 'mutated';
    const fourth = await adapter.fetchData('https://eaglela.example/events/b-bar/');
    assert.equal(fourth.html, '<html><body>one</body></html>');
    // A different occurrence of the same page is a different URL, and a POST
    // (a month-feed replay) is never memoized
    await adapter.fetchData('https://eaglela.example/events/b-bar/?occurrence=2026-11-26');
    await adapter.fetchData('https://eaglela.example/admin-ajax.php', { method: 'POST', body: 'mec_month=1' });
    await adapter.fetchData('https://eaglela.example/admin-ajax.php', { method: 'POST', body: 'mec_month=1' });
    assert.equal(calls.length, 4);
  } finally {
    global.fetch = originalFetch;
    console.log = quiet;
  }
});

test('the run page memo stops taking entries at its byte budget instead of growing without bound', () => {
  const adapter = new WebAdapter();
  const quiet = console.log;
  console.log = () => {};
  try {
    const big = 'x'.repeat(9 * 1024 * 1024);
    for (let index = 0; index < 6; index++) {
      adapter.writeRunPageMemo(`https://example.test/${index}`, { html: big });
    }
    assert.ok(adapter._runPageMemo.size <= 3, 'the budget caps what is held');
    assert.equal(adapter.readRunPageMemo('https://example.test/0').html.length, big.length);
    // Nothing empty or bodiless is ever memoized
    adapter.writeRunPageMemo('', { html: 'x' });
    adapter.writeRunPageMemo('https://example.test/empty', { html: '' });
    assert.equal(adapter.readRunPageMemo('https://example.test/empty'), null);
  } finally {
    console.log = quiet;
  }
});

test('postForm replays a synthetic feed URL once per run too', async () => {
  const adapter = new WebAdapter();
  const calls = [];
  const originalFetch = global.fetch;
  global.fetch = async (url, init) => {
    calls.push(`${init.method} ${url}`);
    return { ok: true, status: 200, statusText: 'OK', headers: new Map(), text: async () => '{"month":"<div/>"}' };
  };
  const quiet = console.log;
  console.log = () => {};
  try {
    const body = 'action=mec_monthly_view_load_month&mec_year=2026&mec_month=11';
    const options = { cacheUrl: 'https://eaglela.example/wp-admin/admin-ajax.php?mec_month_feed=2026-11' };
    const first = await adapter.postForm('https://eaglela.example/wp-admin/admin-ajax.php', body, options);
    const second = await adapter.postForm('https://eaglela.example/wp-admin/admin-ajax.php', body, options);
    assert.equal(calls.length, 1, 'the month feed is replayed once');
    assert.equal(second.text, first.text);
    assert.equal(second.ok, true);
    // A POST with no cacheUrl names no document and is never memoized
    await adapter.postForm('https://eaglela.example/wp-admin/admin-ajax.php', body, {});
    await adapter.postForm('https://eaglela.example/wp-admin/admin-ajax.php', body, {});
    assert.equal(calls.length, 3);
  } finally {
    global.fetch = originalFetch;
    console.log = quiet;
  }
});

// ---------------------------------------------------------------------------
// Phone calendar snapshot (calendar-snapshot/<city>.json in the shared root):
// the phone's own picture of its calendar, preferred over the published ICS
// (Google's public feed lags the calendar by hours).
// ---------------------------------------------------------------------------

function withSharedRoot(setup) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chunky-web-snapshot-'));
  fs.mkdirSync(path.join(dir, 'storage'));
  fs.mkdirSync(path.join(dir, 'calendar-snapshot'));
  const previous = process.env.CHUNKY_SHARED_STORAGE_DIR;
  process.env.CHUNKY_SHARED_STORAGE_DIR = dir;
  return {
    dir,
    restore() {
      if (previous === undefined) delete process.env.CHUNKY_SHARED_STORAGE_DIR;
      else process.env.CHUNKY_SHARED_STORAGE_DIR = previous;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

test('the phone snapshot is the existing-events baseline when it covers the search, without touching the published copy', async () => {
  const shared = withSharedRoot();
  const originalFetch = global.fetch;
  let fetched = 0;
  global.fetch = async () => { fetched += 1; throw new Error('published copy must not be fetched'); };
  try {
    const now = Date.now();
    const eventStart = new Date(now + 10 * 24 * 60 * 60 * 1000);
    fs.writeFileSync(path.join(shared.dir, 'calendar-snapshot', 'la.json'), JSON.stringify({
      version: 1, cityKey: 'la', calendarName: 'chunky-dad-la', capturedAt: new Date(now - 60000).toISOString(),
      windowStart: new Date(now - 35 * 86400000).toISOString(), windowEnd: new Date(now + 120 * 86400000).toISOString(),
      events: [
        { identifier: 'ek-1', title: 'MEAT RACK', startDate: eventStart.toISOString(), endDate: new Date(eventStart.getTime() + 4 * 3600000).toISOString(), location: '34.0912, -118.2841', notes: 'bar: Eagle LA', url: '', isAllDay: false },
        { identifier: 'ek-2', title: 'Far Away', startDate: new Date(now + 60 * 86400000).toISOString(), endDate: null, location: '', notes: '', url: '', isAllDay: false }
      ]
    }));
    const adapter = new WebAdapter({ cities: CITIES });
    const existing = await adapter.getExistingEvents({ title: 'MEAT RACK', city: 'la', startDate: eventStart, endDate: new Date(eventStart.getTime() + 3600000) });
    assert.deepEqual(existing.map((event) => event.title), ['MEAT RACK'], 'the snapshot occurrence in the window is the existing event');
    assert.equal(existing[0].identifier, 'ek-1');
    assert.equal(existing[0].notes, 'bar: Eagle LA');
    assert.equal(fetched, 0, 'the published ICS was never fetched');
    assert.equal(adapter._publishedCalendarSnapshots.la.source, 'phone', 'the header can say the baseline came from the phone');
    assert.ok(adapter._publishedCalendarSnapshots.la.fetchedAt);
  } finally {
    global.fetch = originalFetch;
    shared.restore();
  }
});

test('a search outside the snapshot window, or a stale snapshot, falls back to the published copy', async () => {
  const shared = withSharedRoot();
  const originalFetch = global.fetch;
  let fetched = 0;
  global.fetch = async () => { fetched += 1; return { ok: true, status: 200, text: async () => LA_ICS_FIXTURE }; };
  try {
    const now = Date.now();
    fs.writeFileSync(path.join(shared.dir, 'calendar-snapshot', 'la.json'), JSON.stringify({
      version: 1, cityKey: 'la', calendarName: 'chunky-dad-la', capturedAt: new Date(now - 60000).toISOString(),
      windowStart: new Date(now - 35 * 86400000).toISOString(), windowEnd: new Date(now + 120 * 86400000).toISOString(), events: []
    }));
    const adapter = new WebAdapter({ cities: CITIES });
    const farStart = new Date(now + 200 * 86400000);
    await adapter.getExistingEvents({ title: 'Something', city: 'la', startDate: farStart, endDate: farStart });
    assert.equal(fetched, 1, 'beyond the snapshot window the published copy is consulted');

    fs.writeFileSync(path.join(shared.dir, 'calendar-snapshot', 'la.json'), JSON.stringify({
      version: 1, cityKey: 'la', calendarName: 'chunky-dad-la', capturedAt: new Date(now - 10 * 86400000).toISOString(),
      windowStart: new Date(now - 45 * 86400000).toISOString(), windowEnd: new Date(now + 110 * 86400000).toISOString(), events: []
    }));
    const stale = new WebAdapter({ cities: CITIES });
    assert.equal(await stale.getPhoneCalendarSnapshot('la'), null, 'a snapshot older than a week is ignored');
    const noRoot = new WebAdapter({ cities: CITIES });
    noRoot.sharedStorageRoot = null;
    assert.equal(await noRoot.getPhoneCalendarSnapshot('la'), null, 'no shared root → no snapshot');
  } finally {
    global.fetch = originalFetch;
    shared.restore();
  }
});

test('sanitizeParserResultsForRunSave keeps the public fields of raw records and drops the working keys (both events and bear drops)', () => {
  const adapter = { sanitizeDroppedEntriesForRunSave: WebAdapter.prototype.sanitizeDroppedEntriesForRunSave };
  const raw = [{
    name: 'BeefDip', parserType: 'ai-web', bearEvents: 1, totalEvents: 2, config: { parser: 'ai-web' },
    events: [{ title: 'FURBALL GEAR NIGHT', key: 'k1', ticketUrl: 'https://beefdip.com/tags/', _parserConfig: { big: 'x'.repeat(50) }, _aiPrompts: [{}], _aiValidation: {}, _fieldPriorities: {} }],
    bearDroppedEvents: [{ reason: 'no bear wording', _parserConfig: { big: 'x' }, event: { title: 'Looking', key: 'k2', _aiPrompts: [{}] } }]
  }];
  const slim = WebAdapter.prototype.sanitizeParserResultsForRunSave.call(adapter, raw);
  assert.deepEqual(slim[0].events, [{ title: 'FURBALL GEAR NIGHT', key: 'k1', ticketUrl: 'https://beefdip.com/tags/' }]);
  assert.deepEqual(slim[0].bearDroppedEvents, [{ reason: 'no bear wording', event: { title: 'Looking', key: 'k2' } }]);
  assert.equal(slim[0].name, 'BeefDip');
  assert.equal(slim[0].totalEvents, 2);
  assert.ok(raw[0].events[0]._aiPrompts, 'the live record is untouched');
  assert.deepEqual(WebAdapter.prototype.sanitizeParserResultsForRunSave.call(adapter, null), []);
});

test('bear verdict store: with a shared storage root active, the web adapter reads the store the phone and the deck write', async () => {
  const adapter = makeAdapter();
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chunky-verdicts-local-'));
  const sharedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chunky-verdicts-shared-'));
  adapter.localStateDir = stateDir;
  try {
    fs.writeFileSync(path.join(stateDir, 'bear-verdicts.json'), JSON.stringify({ version: 1, verdicts: [{ verdict: 'not_bear', title: 'STALE LOCAL', venue: 'Eagle LA' }] }));
    fs.writeFileSync(path.join(sharedDir, 'bear-verdicts.json'), JSON.stringify({ version: 1, verdicts: [{ verdict: 'bear', stampedAt: '2026-09-19T01:31:53.842Z', title: 'ONYX', venue: 'Eagle LA' }] }));
    adapter.sharedStorageRoot = sharedDir;
    assert.equal(adapter.getBearVerdictsFilePath(), path.join(sharedDir, 'bear-verdicts.json'));
    const loaded = await adapter.loadBearVerdicts();
    assert.deepEqual(loaded.map((entry) => entry.title), ['ONYX'], 'the shared store, not the local one');
    adapter.sharedStorageRoot = null;
    assert.deepEqual((await adapter.loadBearVerdicts()).map((entry) => entry.title), ['STALE LOCAL'], 'no shared root → the local store as before');
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
    fs.rmSync(sharedDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Politeness on the Mac: every live page request passes one gate.
// ---------------------------------------------------------------------------
function withRoutedFetch(route, run) {
  const originalFetch = global.fetch;
  const requested = [];
  global.fetch = async (url, options) => {
    requested.push(String(url));
    const answer = route(String(url), options) || { status: 404, body: 'nope' };
    return {
      ok: answer.status >= 200 && answer.status < 300,
      status: answer.status,
      statusText: answer.statusText || '',
      headers: { get: (name) => (answer.headers || {})[String(name).toLowerCase()] || null, entries: () => Object.entries(answer.headers || {}) },
      text: async () => answer.body
    };
  };
  return run(requested).finally(() => { global.fetch = originalFetch; });
}

test('fetchData: a host that answers 429 is parked for the run — one request, no second URL, other hosts untouched', async () => {
  const adapter = makeAdapter({ politeness: { minHostGapMs: 0, robots: 'off' } });
  await withRoutedFetch((url) => (/dilf\.example/.test(url)
    ? { status: 429, statusText: 'Too Many Requests', headers: { 'retry-after': '120' }, body: '' }
    : { status: 200, body: '<html>ok</html>' }), async (requested) => {
    await assert.rejects(adapter.fetchData('https://dilf.example/events/1'), (error) => error.retryable === false && error.statusCode === 429);
    await assert.rejects(adapter.fetchData('https://www.dilf.example/'), (error) => Boolean(error.politeness) && error.politeness.reason === 'parked');
    assert.equal((await adapter.fetchData('https://fine.example/events')).html, '<html>ok</html>');
    assert.deepEqual(requested, ['https://dilf.example/events/1', 'https://fine.example/events']);
  });
  const summary = adapter.getFetchPolitenessSummary();
  assert.match(summary.text, /2 live page request\(s\) to 2 host\(s\)/);
  assert.match(summary.text, /parked: dilf\.example \(HTTP 429, Retry-After 120\)/);
});

test('fetchData: robots.txt is read once per host through the same fetch, report-only requests the disallowed path, enforce does not', async () => {
  const route = (url) => (url.endsWith('/robots.txt')
    ? { status: 200, body: 'User-agent: *\nDisallow: /o/\n' }
    : { status: 200, body: '<html>page</html>' });
  const report = makeAdapter({ politeness: { minHostGapMs: 0, robots: 'report' } });
  await withRoutedFetch(route, async (requested) => {
    await report.fetchData('https://tickets.example/o/organizer');
    await report.fetchData('https://tickets.example/e/party');
    assert.deepEqual(requested, ['https://tickets.example/robots.txt', 'https://tickets.example/o/organizer', 'https://tickets.example/e/party']);
  });
  assert.match(report.getFetchPolitenessSummary().text, /robots\.txt disallowed path\(s\) \(report\): tickets\.example 1/);
  const enforce = makeAdapter({ politeness: { minHostGapMs: 0, robots: 'enforce' } });
  await withRoutedFetch(route, async (requested) => {
    await assert.rejects(enforce.fetchData('https://tickets.example/o/organizer'), (error) => error.politeness && error.politeness.reason === 'robots');
    await enforce.fetchData('https://tickets.example/e/party');
    assert.deepEqual(requested, ['https://tickets.example/robots.txt', 'https://tickets.example/e/party']);
  });
});

test('fetchData: two requests to one host are spaced by the configured gap; an adapter built without the block is ungated', async () => {
  const adapter = makeAdapter({ politeness: { minHostGapMs: 120, robots: 'off' } });
  await withRoutedFetch(() => ({ status: 200, body: '<html>ok</html>' }), async () => {
    const started = Date.now();
    await adapter.fetchData('https://paced.example/a');
    await adapter.fetchData('https://paced.example/b');
    assert.ok(Date.now() - started >= 110, 'the second request waited for the gap');
  });
  const bare = makeAdapter();
  assert.equal(bare.getFetchPoliteness(), null);
  assert.equal(bare.config.userAgent, 'chunky-dad-scraper/1.0 (+https://chunky.dad)');
});

test('a phone snapshot older than the phone\'s last write is not the calendar — the published copy is used', async () => {
  const shared = withSharedRoot();
  try {
    const now = Date.now();
    const writeSnapshot = (capturedMs) => fs.writeFileSync(path.join(shared.dir, 'calendar-snapshot', 'la.json'), JSON.stringify({
      version: 1, cityKey: 'la', calendarName: 'chunky-dad-la', capturedAt: new Date(capturedMs).toISOString(),
      windowStart: new Date(now - 35 * 86400000).toISOString(), windowEnd: new Date(now + 400 * 86400000).toISOString(), events: []
    }));
    const writeLedger = (executedMs) => fs.writeFileSync(path.join(shared.dir, 'written-ledger.json'), JSON.stringify({
      version: 1, entries: { 'event|bear night|eaglela|2030-01-01': { executedAt: new Date(executedMs).toISOString(), action: 'created', title: 'Bear Night', runId: 'r' } }
    }));
    // The 2026-09-27 shape: snapshot five days old, the phone wrote tonight.
    writeSnapshot(now - 5 * 86400000);
    writeLedger(now - 3600000);
    assert.equal(await new WebAdapter({ cities: CITIES }).getPhoneCalendarSnapshot('la'), null);
    // The normal flow: the snapshot is taken moments after the writes.
    writeSnapshot(now - 3600000 + 30000);
    assert.ok(await new WebAdapter({ cities: CITIES }).getPhoneCalendarSnapshot('la'), 'a snapshot taken after the last write is the calendar');
    // …and a ledger row stamped seconds after it is part of the same run.
    writeSnapshot(now - 3600000 - 30000);
    assert.ok(await new WebAdapter({ cities: CITIES }).getPhoneCalendarSnapshot('la'), 'within the slack');
    // No ledger, or an unreadable one: age alone decides, as before.
    fs.writeFileSync(path.join(shared.dir, 'written-ledger.json'), '{not json');
    writeSnapshot(now - 5 * 86400000);
    assert.ok(await new WebAdapter({ cities: CITIES }).getPhoneCalendarSnapshot('la'));
    fs.unlinkSync(path.join(shared.dir, 'written-ledger.json'));
    assert.ok(await new WebAdapter({ cities: CITIES }).getPhoneCalendarSnapshot('la'));
  } finally {
    shared.restore();
  }
});

// ---------------------------------------------------------------------------
// Answers to lookups live a year, in a cache of their own (2026-09-29: the
// geocoder was asked the same 700 questions every run because its answers
// expired with the page cache, after three days).
// ---------------------------------------------------------------------------
test('answer cache: an answer is kept while it is used, in storage/answers; pages are unaffected', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chunky-answers-'));
  const pageDir = path.join(root, 'pages');
  const answerDir = path.join(root, 'answers');
  const pageCache = { enabled: true, ttlDays: 3 };
  const lookup = 'https://geocoder.example/search?format=json&q=398+12th+St%2C+San+Francisco';
  const page = 'https://venue.example/events';
  const adapterOf = () => {
    const adapter = makeAdapter({ pageCache });
    adapter.pageStorageDir = pageDir;
    adapter.answerStorageDir = answerDir;
    return adapter;
  };
  const ageAll = (dir, days) => {
    for (const name of fs.readdirSync(dir, { recursive: true }).map(String).filter((entry) => entry.endsWith('.json'))) {
      const when = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
      fs.utimesSync(path.join(dir, name), when, when);
    }
  };
  try {
    await withFetchStub('[{"lat":"37.77","lon":"-122.41"}]', async (fetchCalls) => {
      await adapterOf().fetchData(lookup, { cacheTtlDays: 365, apiCall: true });
      await adapterOf().fetchData(page, {});
      assert.equal(fetchCalls(), 2);
      assert.equal(fs.readdirSync(answerDir, { recursive: true }).map(String).filter((name) => name.endsWith('.json')).length, 1, 'the answer is in storage/answers');
      assert.equal(fs.readdirSync(pageDir, { recursive: true }).map(String).filter((name) => name.endsWith('.json')).length, 1, 'the page is in storage/pages');

      ageAll(answerDir, 200);
      ageAll(pageDir, 4);
      const answer = await adapterOf().fetchData(lookup, { cacheTtlDays: 365, apiCall: true });
      assert.equal(fetchCalls(), 2, 'a 200-day-old answer is still the answer');
      assert.equal(JSON.parse(answer.html)[0].lat, '37.77');
      await adapterOf().fetchData(page, {});
      assert.equal(fetchCalls(), 3, 'a 4-day-old page is asked for again');

      // Reading it marked it used: its age counts from that read, so an
      // answer a venue still needs never ages out.
      const answerFile = fs.readdirSync(answerDir, { recursive: true }).map(String).find((name) => name.endsWith('.json'));
      assert.ok(Date.now() - fs.statSync(path.join(answerDir, answerFile)).mtimeMs < 60 * 1000, 'the read marked the answer as used');
      ageAll(answerDir, 3);
      await adapterOf().fetchData(lookup, { cacheTtlDays: 365, apiCall: true });
      assert.ok(Date.now() - fs.statSync(path.join(answerDir, answerFile)).mtimeMs > 2 * 24 * 60 * 60 * 1000, 'marked at most once a week, not on every read');

      ageAll(answerDir, 366);
      await adapterOf().fetchData(lookup, { cacheTtlDays: 365, apiCall: true });
      assert.equal(fetchCalls(), 4, 'an answer nothing has read for a year is asked again');
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('answer cache: an answer written to the page cache before answers had their own moves over without a request', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chunky-answers-'));
  const pageCache = { enabled: true, ttlDays: 3 };
  const lookup = 'https://geocoder.example/search?format=json&q=1123+Folsom+St';
  const adapterOf = () => {
    const adapter = makeAdapter({ pageCache });
    adapter.pageStorageDir = path.join(root, 'pages');
    adapter.answerStorageDir = path.join(root, 'answers');
    return adapter;
  };
  try {
    await withFetchStub('[{"lat":"37.776","lon":"-122.408"}]', async (fetchCalls) => {
      await adapterOf().fetchData(lookup, { apiCall: true });
      assert.equal(fetchCalls(), 1, 'the old way: into the page cache');
      const answer = await adapterOf().fetchData(lookup, { cacheTtlDays: 365, apiCall: true });
      assert.equal(fetchCalls(), 1, 'not asked again');
      assert.equal(JSON.parse(answer.html)[0].lon, '-122.408');
      const kept = fs.readdirSync(path.join(root, 'answers'), { recursive: true }).map(String).filter((name) => name.endsWith('.json'));
      assert.equal(kept.length, 1, 'and kept as an answer from now on');
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('published calendar: a city with no file yet is "missing", nothing answering is an "outage" — only the outage degrades the run', async () => {
  const notFound = Object.assign(new Error('HTTP 404: Not Found'), { statusCode: 404 });
  const originalFetch = global.fetch;
  const warns = [];
  const originalWarn = console.warn;
  console.warn = (message) => warns.push(String(message));
  try {
    global.fetch = async () => ({ ok: false, status: 404, statusText: 'Not Found', headers: new Map(), text: async () => '' });
    const cities = {
      ...CITIES,
      sydney: { calendar: 'chunky-dad-sydney', timezone: 'Australia/Sydney', patterns: ['sydney'] },
      nyc: { calendar: 'chunky-dad-nyc', timezone: 'America/New_York', patterns: ['new york'] }
    };
    const fresh = makeAdapter({ cities });
    assert.equal(await fresh.getPublishedCalendarEvents('sydney'), null);
    assert.equal(fresh._publishedCalendarSnapshots.sydney.reason, 'missing');
    global.fetch = async () => { throw new TypeError('fetch failed'); };
    const dark = makeAdapter({ cities });
    assert.equal(await dark.getPublishedCalendarEvents('nyc'), null);
    assert.equal(dark._publishedCalendarSnapshots.nyc.reason, 'outage');
    const { SharedCore } = require('../shared-core');
    assert.equal(SharedCore.describeCalendarReadHealth(fresh._publishedCalendarSnapshots).degraded, false);
    assert.equal(SharedCore.describeCalendarReadHealth(dark._publishedCalendarSnapshots).degraded, true);
    assert.ok(warns.some((line) => line.includes('no published calendar for sydney yet')));
    assert.ok(warns.some((line) => line.includes('published calendar unavailable for nyc (outage)')));
    void notFound;
  } finally {
    global.fetch = originalFetch;
    console.warn = originalWarn;
  }
});

// Run 20261110 (first try) was thrown away after 28 minutes: the site
// answered HTTP 503 once, for unknown.ics, the file of the bucket that events
// with no resolvable city land in. That file has never existed. Two rules
// came out of it: a key with no configured calendar is never asked for, and
// a real city's calendar gets one more try when the site answered "try again".
test('published calendar: the no-city bucket is never fetched, and a "try again" answer for a real city is asked once more', async () => {
  const originalFetch = global.fetch;
  const originalLog = console.log;
  const originalWarn = console.warn;
  console.log = () => {};
  console.warn = () => {};
  const { SharedCore } = require('../shared-core');
  const answer = (status, body = '') => ({ ok: status === 200, status, statusText: String(status), headers: new Map(), text: async () => body });
  try {
    let calls = 0;
    global.fetch = async () => { calls += 1; return answer(503); };
    const bucket = makeAdapter();
    assert.equal(await bucket.getPublishedCalendarEvents('unknown'), null);
    assert.equal(calls, 0, 'no request for a calendar that cannot exist');
    assert.equal(bucket._publishedCalendarSnapshots.unknown.reason, 'missing');
    assert.equal(SharedCore.describeCalendarReadHealth(bucket._publishedCalendarSnapshots).degraded, false);

    calls = 0;
    global.fetch = async () => { calls += 1; return calls === 1 ? answer(503) : answer(200, LA_ICS_FIXTURE); };
    const blip = makeAdapter();
    blip.calendarReadRetryDelayMs = 0;
    const read = await blip.getPublishedCalendarEvents('la');
    assert.equal(calls, 2, 'asked once more after the 503');
    assert.ok(read && read.records.length > 0, 'and the second answer is the calendar');
    assert.equal(blip._publishedCalendarSnapshots.la.status, 'ok');

    calls = 0;
    global.fetch = async () => { calls += 1; return answer(503); };
    const down = makeAdapter();
    down.calendarReadRetryDelayMs = 0;
    assert.equal(await down.getPublishedCalendarEvents('la'), null);
    assert.equal(calls, 2, 'one more try, not a loop');
    assert.equal(down._publishedCalendarSnapshots.la.reason, 'unreadable');
    assert.equal(SharedCore.describeCalendarReadHealth(down._publishedCalendarSnapshots).degraded, true, 'a calendar that stays unreadable still stops the run');

    calls = 0;
    global.fetch = async () => { calls += 1; throw new TypeError('fetch failed'); };
    const dark = makeAdapter();
    dark.calendarReadRetryDelayMs = 0;
    assert.equal(await dark.getPublishedCalendarEvents('la'), null);
    assert.equal(calls, 1, 'nothing answering is an outage and is not asked twice');
    assert.equal(dark._publishedCalendarSnapshots.la.reason, 'outage');
  } finally {
    global.fetch = originalFetch;
    console.log = originalLog;
    console.warn = originalWarn;
  }
});

// A saved run keeps the source's role on every record (2026-11-09): the
// phone re-analyzes the saved records before it writes, and the aggregator
// rules (discovery only; a finished night never proposed as new) read the
// role from the record's own _parserConfig. Run 20261109-053706 saved
// Gathr's 174 records with `{ name: 'Gathr' }` and nothing else.
test('run save: the slimmed parser config keeps the source\'s siteRole and nothing else new', () => {
  const adapter = new WebAdapter({ cities: CITIES });
  const saved = adapter.sanitizeEventForRunSave({
    title: 'Bears Night Out', startDate: '2026-04-05T02:00:00.000Z', _action: 'new',
    _parserConfig: { name: 'Gathr', parser: 'ai-web', siteRole: 'aggregator', urls: ['https://gathrparty.com/'], ai: { model: 'x' } }
  });
  assert.equal(saved._parserConfig.siteRole, 'aggregator');
  assert.equal(saved._parserConfig.urls, undefined);
  assert.equal(saved._parserConfig.ai, undefined);
  const { SharedCore } = require('../shared-core');
  const roundTripped = JSON.parse(JSON.stringify(saved));
  assert.equal(SharedCore.prototype.isAggregatorRecord.call({}, roundTripped), true, 'the saved record still reads as an aggregator copy');
  // A source with no role saves no key at all.
  const plain = JSON.parse(JSON.stringify(adapter.sanitizeEventForRunSave({ title: 'x', _parserConfig: { name: 'Rockbar', parser: 'ai-web' } })));
  assert.equal('siteRole' in plain._parserConfig, false);
});

// ---------------------------------------------------------------------------
// Hosts this pipeline never requests, and the redirects that lead to them.
// Run 20261109-053706: blackeagletoronto.com credits a photographer with a
// link to http://inkedkenny.com/, which redirects to
// https://www.instagram.com/inkedkennyphoto. fetch followed it; the Instagram
// profile was cached as inkedkenny.com's home page (finalUrl recorded beside
// it) and read by the crawl as a link hub. Every test stubs global fetch.
// ---------------------------------------------------------------------------

function withRedirectingFetch(routes, run) {
  const originalFetch = global.fetch;
  const originalLog = console.log;
  const calls = [];
  const logs = [];
  console.log = (message) => logs.push(String(message));
  global.fetch = async (url, options = {}) => {
    const headers = options.headers || {};
    calls.push({ url: String(url), redirect: options.redirect || 'follow', cookie: headers.Cookie || '', authorization: headers.Authorization || '', accept: headers.Accept || '' });
    const route = routes[String(url)];
    if (!route) throw new Error(`unexpected request: ${url}`);
    const pairs = route.location ? { location: route.location } : {};
    return {
      ok: !route.location && (route.status || 200) >= 200 && (route.status || 200) < 300,
      status: route.status || (route.location ? 301 : 200),
      statusText: route.location ? 'Moved Permanently' : 'OK',
      url: route.respondsAs || String(url),
      headers: { get: (name) => pairs[String(name).toLowerCase()] || null, getSetCookie: () => [], entries: () => Object.entries(pairs)[Symbol.iterator]() },
      text: async () => route.html || ''
    };
  };
  const done = () => { global.fetch = originalFetch; console.log = originalLog; };
  return Promise.resolve().then(() => run({ calls, logs })).finally(done);
}

test('redirects: a hop to a host this pipeline never requests is not made — nothing is requested there, nothing is cached, and the skip names both addresses', async () => {
  const shared = withSharedRoot();
  try {
    await withRedirectingFetch({
      'http://inkedkenny.com/': { location: 'https://www.instagram.com/inkedkennyphoto' }
    }, async ({ calls, logs }) => {
      const adapter = makeAdapter({ pageCache: { enabled: true, ttlDays: 3 }, politeness: { minHostGapMs: 0, robots: 'off' } });
      let refusal = null;
      try { await adapter.fetchData('http://inkedkenny.com/'); } catch (error) { refusal = error; }
      assert.ok(refusal, 'the page is not handed over');
      assert.equal(refusal.message, 'HTTP request failed for http://inkedkenny.com/: it redirects to https://www.instagram.com/inkedkennyphoto — www.instagram.com is a social network, never requested by this pipeline; the redirect is not followed');
      assert.equal(refusal.retryable, false);
      assert.deepEqual(refusal.politeness, { reason: 'never-request', host: 'instagram.com' });
      assert.deepEqual(calls.map(call => [call.url, call.redirect]), [['http://inkedkenny.com/', 'manual']], 'one request, to the link as written, and none to the redirect target');
      assert.ok(logs.includes('🚦 POLITE: skipped http://inkedkenny.com/ — it redirects to https://www.instagram.com/inkedkennyphoto — www.instagram.com is a social network, never requested by this pipeline; the redirect is not followed'), JSON.stringify(logs));
      assert.equal(adapter.hasFreshCachedPage('http://inkedkenny.com/'), false, 'nothing is cached as that page');
      assert.ok(!logs.some(line => line.includes('BROWSER') || line.includes('INBOX')), 'a skip: no browser, no phone inbox');
    });
  } finally {
    shared.restore();
  }
});

test('redirects: an ordinary redirect is walked by hand to the page it names, the landing address is kept, and credentials stay with their origin', async () => {
  await withRedirectingFetch({
    'https://short.example/go': { status: 302, location: '/go/2' },
    'https://short.example/go/2': { location: 'https://tickets.example/e/party-1?ref=short' },
    'https://tickets.example/e/party-1?ref=short': { html: '<html><body>Party One</body></html>' },
    'https://plain.example/': { html: '<html><body>Plain</body></html>' },
    'https://gone.example/': { status: 302 }
  }, async ({ calls }) => {
    const adapter = makeAdapter();
    const page = await adapter.fetchData('https://short.example/go', { headers: { Authorization: 'Bearer short-only', Cookie: 'sid=1' } });
    assert.match(page.html, /Party One/);
    assert.equal(page.url, 'https://short.example/go', 'filed under the address that was asked for');
    assert.equal(page.finalUrl, 'https://tickets.example/e/party-1?ref=short', 'and it says where it landed');
    assert.deepEqual(calls.map(call => [call.url, call.redirect, call.authorization, call.cookie]), [
      ['https://short.example/go', 'manual', 'Bearer short-only', 'sid=1'],
      ['https://short.example/go/2', 'manual', 'Bearer short-only', 'sid=1'],
      ['https://tickets.example/e/party-1?ref=short', 'manual', '', '']
    ]);
    assert.ok(calls.every(call => call.accept.includes('text/html')), 'ordinary headers travel with every hop');
    const plain = await adapter.fetchData('https://plain.example/');
    assert.equal(plain.finalUrl, undefined, 'no redirect, no landing address');
    // A 3xx with nowhere to go is the answer it always was.
    await assert.rejects(() => adapter.fetchData('https://gone.example/'), /HTTP 302/);
  });
});

test('redirects: a chain that comes back to an address it already asked stops at the repeat, and is not kept as a fact about the page', async () => {
  const shared = withSharedRoot();
  try {
    await withRedirectingFetch({
      'https://loop.example/events': { location: 'https://www.loop.example/events' },
      'https://www.loop.example/events': { location: 'https://loop.example/events' }
    }, async ({ calls }) => {
      const adapter = makeAdapter({ pageCache: { enabled: true, ttlDays: 3 }, politeness: { minHostGapMs: 0, robots: 'off' } });
      let failure = null;
      try { await adapter.fetchData('https://loop.example/events'); } catch (error) { failure = error; }
      assert.ok(failure, 'no page is handed over');
      assert.match(failure.message, /too many redirects from https:\/\/loop\.example\/events — the chain came back to https:\/\/loop\.example\/events after 2 hops/);
      const walk = calls.filter(call => call.redirect === 'manual').map(call => call.url);
      assert.deepEqual(walk.slice(0, 2), ['https://loop.example/events', 'https://www.loop.example/events']);
      assert.ok(walk.length % 2 === 0 && walk.length <= 8, `each attempt stops after two requests, not twenty-one (made ${walk.length})`);
      assert.equal(adapter.hasFreshCachedPage('https://loop.example/events'), false, 'nothing is cached as that page');
    });
  } finally {
    shared.restore();
  }
});

test('redirects: a cached page remembers where it landed; one that landed on a never-requested host is not served as the page it is filed under', async () => {
  const shared = withSharedRoot();
  try {
    await withRedirectingFetch({}, async ({ calls, logs }) => {
      const adapter = makeAdapter({ pageCache: { enabled: true, ttlDays: 3 } });
      const writeCached = (url, payload) => {
        const parts = adapter.getPageCachePathParts(url);
        const cacheDir = path.join(adapter.getPageCacheConfig().storageDir || adapter.pageStorageDir, parts.hostDir);
        fs.mkdirSync(cacheDir, { recursive: true });
        fs.writeFileSync(path.join(cacheDir, parts.fileName), JSON.stringify({ url, statusCode: 200, headers: {}, fetchState: 'downloaded', ...payload }));
      };
      // The real cache entry of 2026-11-08, trimmed.
      writeCached('http://inkedkenny.com/', {
        fetchedAt: '2026-11-08T11:28:55.852Z',
        finalUrl: 'https://www.instagram.com/inkedkennyphoto',
        html: '<html><head><title>Inked Kenny (&#064;inkedkennyphoto) • Instagram photos and videos</title></head><body></body></html>'
      });
      writeCached('https://short.example/go', {
        fetchedAt: '2026-11-08T11:00:00.000Z',
        finalUrl: 'https://tickets.example/e/party-1',
        html: '<html><body>Party One</body></html>'
      });

      await assert.rejects(
        () => adapter.fetchData('http://inkedkenny.com/'),
        (error) => error.politeness && error.politeness.reason === 'never-request' && error.retryable === false
          && error.message === 'HTTP request failed for http://inkedkenny.com/: it redirects to https://www.instagram.com/inkedkennyphoto — www.instagram.com is a social network, never requested by this pipeline; the copy cached 2026-11-08T11:28:55.852Z is that page, not this one, and is not read');
      assert.ok(logs.some(line => line.startsWith('🚦 POLITE: skipped http://inkedkenny.com/ — it redirects to https://www.instagram.com/inkedkennyphoto')));

      const page = await adapter.fetchData('https://short.example/go');
      assert.match(page.html, /Party One/);
      assert.equal(page.finalUrl, 'https://tickets.example/e/party-1', 'a cache hit says where the page landed, like the live read did');
      assert.equal(calls.length, 0, 'nothing went on the wire');
    });
  } finally {
    shared.restore();
  }
});

test('never requested: a picture on a social network\'s host is not downloaded — fetchImageAsBase64 refuses before the network', async () => {
  const originalFetch = global.fetch;
  let calls = 0;
  global.fetch = async () => { calls++; return { ok: true, arrayBuffer: async () => new ArrayBuffer(8) }; };
  try {
    for (const url of [
      'https://scontent-lga3-2.cdninstagram.com/v/t51.82787-15/857843056_n.jpg?stp=dst-jpg',
      'https://scontent.xx.fbcdn.net/v/t39/1.jpg',
      'https://www.instagram.com/p/abc/media/?size=l'
    ]) {
      await assert.rejects(
        () => makeAdapter().fetchImageAsBase64(url),
        (error) => error.politeness && error.politeness.reason === 'never-request' && error.retryable === false
          && /^Failed to fetch image as base64: .*social network/.test(error.message), url);
    }
    assert.equal(calls, 0, 'nothing went on the wire');
  } finally {
    global.fetch = originalFetch;
  }
});

test('never requested: a social network address is refused before memo, cache, robots.txt and network — with the gate, without it, and when fetch walked the hop itself', async () => {
  // 2026-11-08: an event's own ticket link, facebook.com/events/…, went to
  // the crawl without passing URL discovery; the gate requested
  // facebook.com/robots.txt and only robots refused the page.
  await withRedirectingFetch({
    'https://forms.example/submit': { respondsAs: 'https://m.facebook.com/login', html: '<html><body>Log in</body></html>' }
  }, async ({ calls, logs }) => {
    const ticketLink = 'https://www.facebook.com/events/1657399302403721/';
    for (const adapter of [makeAdapter({ politeness: { minHostGapMs: 0, robots: 'enforce' } }), makeAdapter()]) {
      await assert.rejects(
        () => adapter.fetchData(ticketLink),
        (error) => error.politeness && error.politeness.reason === 'never-request' && error.politeness.host === 'facebook.com' && error.retryable === false);
    }
    await assert.rejects(() => makeAdapter().fetchData('https://instagram.com/eagle_la/'), /instagram\.com is a social network, never requested by this pipeline/);
    assert.equal(calls.length, 0, 'no page request and no robots.txt request');
    assert.ok(logs.includes(`🚦 POLITE: skipped ${ticketLink} — www.facebook.com is a social network, never requested by this pipeline`), JSON.stringify(logs));

    // A POST is followed by fetch itself: the landing is known only after
    // the fact, and what came back from there is still not kept.
    await assert.rejects(
      () => makeAdapter().fetchData('https://forms.example/submit', { method: 'POST', body: 'a=1' }),
      /it redirects to https:\/\/m\.facebook\.com\/login — m\.facebook\.com is a social network, never requested by this pipeline; what came back is not kept/);

    // The networks' own picture hosts are the network (2026-12-10: eight
    // cdninstagram.com picture downloads from an embedded feed).
    assert.match(makeAdapter().getNeverRequestReason('https://scontent-lga3-1.cdninstagram.com/v/t51/x.jpg'), /belongs to Instagram/);
    // Other hosts — one that merely carries the name — are not the network.
    assert.equal(makeAdapter().getNeverRequestReason('https://notfacebook.com/events/1'), '');
    assert.equal(makeAdapter().getNeverRequestReason('https://blackeagletoronto.com/?next=https://www.instagram.com/x'), '');
  });
});

test('loadApprovedRemovals: the removed nights come from the deck\'s decision store joined with the phone\'s ledger, read-only; no store, no memory', async () => {
  const shared = withSharedRoot();
  try {
    const adapter = new WebAdapter({ cities: CITIES });
    assert.deepEqual(await adapter.loadApprovedRemovals(), [], 'no decision store yet');
    const start = new Date(Date.now() + 14 * 86400000).toISOString();
    const key = 'gone|nyc|5EFD6516-6021-4ABF-BCF4-9351357E86BE';
    const decision = (overrides = {}, snapshot = {}) => ({ key, kind: 'gone', verdict: 'approve', stampedAt: '2026-12-11T17:42:18.342Z', snapshot: { key, kind: 'gone', reason: 'date-moved', city: 'nyc', title: 'Underbear Party', startDate: start, endDate: start, bar: 'Rockbar NYC', location: '40.7326534, -74.0096996', source: 'Furball', proof: { detail: 'Furball lists it on another night' }, ...snapshot }, ...overrides });
    const decisionsPath = path.join(shared.dir, 'owner-decisions.json');
    fs.writeFileSync(decisionsPath, JSON.stringify({ version: 1, decisions: [decision(), decision({ key: 'gone|nyc|DUP' }, { reason: 'duplicate' }), decision({ key: 'gone|nyc|KEPT', verdict: 'reject' })] }));
    const before = fs.readFileSync(decisionsPath, 'utf8');
    const pending = await adapter.loadApprovedRemovals();
    assert.equal(pending.length, 1);
    assert.equal(pending[0].executed, false);
    assert.equal(pending[0].removedAt, '2026-12-11T17:42:18.342Z');
    fs.writeFileSync(path.join(shared.dir, 'written-ledger.json'), JSON.stringify({ version: 1, entries: { [key]: { executedAt: '2026-12-11T17:42:39.961Z', action: 'deleted', title: 'Underbear Party' } } }));
    const [removal] = await adapter.loadApprovedRemovals();
    assert.equal(removal.executed, true);
    assert.equal(removal.removedAt, '2026-12-11T17:42:39.961Z');
    assert.equal(removal.record.title, 'Underbear Party');
    assert.equal(removal.proof, 'Furball lists it on another night');
    assert.equal(fs.readFileSync(decisionsPath, 'utf8'), before, 'the store is read, never written');
    fs.writeFileSync(decisionsPath, '{ not json');
    assert.deepEqual(await adapter.loadApprovedRemovals(), [], 'an unreadable store remembers nothing and never fails the run');
  } finally {
    shared.restore();
  }
  const noRoot = new WebAdapter({ cities: CITIES });
  noRoot.sharedStorageRoot = null;
  assert.deepEqual(await noRoot.loadApprovedRemovals(), []);
});
