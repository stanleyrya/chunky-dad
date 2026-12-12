const test = require('node:test');
const assert = require('node:assert/strict');

const { EventSchema } = require('./event-schema');

// ---------------------------------------------------------------------------
// formatEventNotes → parseNotesIntoFields round-trip
// ---------------------------------------------------------------------------

test('notes round-trip: colons, backslashes, and newlines in values survive exactly', () => {
  const event = {
    title: 'FURBALL', // excluded from notes; keys below are canonical notes keys
    description: 'Doors: 9pm sharp\nDress code \\ leather welcome',
    bar: 'The Eagle: Backroom',
    shortName: 'FUR\\BALL: DALLAS',
    cover: '$10'
  };

  const notes = EventSchema.formatEventNotes(event);
  const parsed = EventSchema.parseNotesIntoFields(notes);

  assert.equal(parsed.description, 'Doors: 9pm sharp\nDress code \\ leather welcome');
  assert.equal(parsed.bar, 'The Eagle: Backroom');
  assert.equal(parsed.shortName, 'FUR\\BALL: DALLAS');
  assert.equal(parsed.cover, '$10');
  assert.equal(parsed.title, undefined, 'excluded fields never enter the notes');
});

test('notes round-trip: pinSource/addressSource persist while underscore _geocode* fields are excluded', () => {
  const event = {
    bar: 'The Eagle',
    address: '554 W 28th St, New York, NY 10001',
    pinSource: 'geocoded-exact',
    addressSource: 'page',
    // Underscore-prefixed geocode verdict fields must never enter the notes.
    _geocodeGrade: 'exact',
    _geocodeCrossCheck: 'pass',
    _geocodeSource: 'nominatim'
  };

  const notes = EventSchema.formatEventNotes(event);
  const parsed = EventSchema.parseNotesIntoFields(notes);

  assert.equal(parsed.pinSource, 'geocoded-exact', 'pinSource round-trips through notes');
  assert.equal(parsed.addressSource, 'page', 'addressSource round-trips through notes');
  assert.ok(!/_geocode/.test(notes), 'underscore geocode fields are excluded from notes');
  assert.equal(parsed._geocodeGrade, undefined);
  assert.equal(parsed._geocodeCrossCheck, undefined);
});

test('notes round-trip: URL-like values keep their unescaped colons', () => {
  const event = {
    ticketUrl: 'https://tickets.example/e/furball?time=21:00',
    website: 'https://x.example/party'
  };
  const notes = EventSchema.formatEventNotes(event);
  assert.match(notes, /ticketUrl: https:\/\/tickets\.example\/e\/furball\?time=21:00/,
    'URL fields are written verbatim, not colon-escaped');

  const parsed = EventSchema.parseNotesIntoFields(notes);
  assert.equal(parsed.ticketUrl, 'https://tickets.example/e/furball?time=21:00');
  assert.equal(parsed.website, 'https://x.example/party');
});

// ---------------------------------------------------------------------------
// Multi-orientation image slots (image / imageVertical / imageHorizontal)
// ---------------------------------------------------------------------------

test('notes round-trip: all three image slots survive byte-identically with unescaped colons', () => {
  // Real values: a Wix portrait rendition and a bearracuda landscape flyer.
  const event = {
    image: 'https://bearracuda.com/wp-content/uploads/2026/05/hottake_may2026-igposter_v2-820x1024.jpg',
    imageVertical: 'https://static.wixstatic.com/media/238fae_16613~mv2.jpg/v1/fill/w_792,h_990,al_c,q_85,enc_avif/238fae_16613~mv2.jpg',
    imageHorizontal: 'https://cdn.example.com/uploads/1920x1080/poster.jpg'
  };

  const notes = EventSchema.formatEventNotes(event);
  assert.equal(notes, [
    `image: ${event.image}`,
    `imageVertical: ${event.imageVertical}`,
    `imageHorizontal: ${event.imageHorizontal}`
  ].join('\n'), 'slots are written as bare, single-line camelCase key/URL pairs');
  assert.ok(!/\\:/.test(notes), 'URL_LIKE_FIELDS keeps slot colons unescaped');

  const parsed = EventSchema.parseNotesIntoFields(notes);
  assert.deepEqual(parsed, event, 'round-trip is byte-identical');
});

test('regression guard: a hyphenated image slot key SILENTLY VANISHES from notes', () => {
  // isValidMetadataKey allows letters/digits/spaces only. A hyphenated or
  // underscored key is not rejected loudly — the line is simply not metadata,
  // so the field disappears with no error. This is why the canonical notes
  // keys must stay camelCase.
  const url = 'https://static.wixstatic.com/media/a~mv2.jpg/v1/fill/w_792,h_990/a~mv2.jpg';
  assert.deepEqual(EventSchema.parseNotesIntoFields(`image-vertical: ${url}`), {},
    'a hyphenated key produces NO field at all');
  assert.deepEqual(EventSchema.parseNotesIntoFields(`image_vertical: ${url}`), {},
    'an underscored key produces NO field at all');
  assert.equal(EventSchema.isValidMetadataKey('image-vertical'), false);
  assert.equal(EventSchema.isValidMetadataKey('imageVertical'), true);
  // The camelCase twin of the same value does survive.
  assert.deepEqual(EventSchema.parseNotesIntoFields(`imageVertical: ${url}`), { imageVertical: url });
});

test('backward compat: an event with only image: round-trips exactly as before', () => {
  const notes = 'image: https://bearracuda.com/wp-content/uploads/2025/04/cuda-atlanta-nov_2025-web.jpg';
  const parsed = EventSchema.parseNotesIntoFields(notes);
  assert.deepEqual(parsed, {
    image: 'https://bearracuda.com/wp-content/uploads/2025/04/cuda-atlanta-nov_2025-web.jpg'
  }, 'no empty slots are invented');
  assert.equal(EventSchema.formatEventNotes(parsed), notes, 're-serializes unchanged');
});

test('image slot aliases resolve from every legal input spelling', () => {
  ['imagevertical', 'imageVertical', 'Image Vertical', 'image-vertical', 'image_vertical',
    'verticalImage', 'image portrait'].forEach(spelling => {
    assert.equal(EventSchema.canonicalizeEventKey(spelling), 'imageVertical', spelling);
  });
  ['imagehorizontal', 'imageHorizontal', 'Image Horizontal', 'image-horizontal',
    'horizontalImage', 'image landscape'].forEach(spelling => {
    assert.equal(EventSchema.canonicalizeEventKey(spelling), 'imageHorizontal', spelling);
  });
  // Builder URL params: the separator-stripping alias pass makes the illegal
  // notes spellings legal as QUERY PARAMS.
  assert.equal(EventSchema.getEventBuilderStateKey('image-vertical'), 'imageVertical');
  assert.equal(EventSchema.getEventBuilderStateKey('imageHorizontal'), 'imageHorizontal');
  assert.equal(EventSchema.getEventBuilderStateKey('image'), 'image', 'the primary is unchanged');
});

test('pickImageForOrientation walks the fallback chain and never loses an image', () => {
  const pick = EventSchema.pickImageForOrientation;
  const all = { image: 'P.jpg', imageVertical: 'V.jpg', imageHorizontal: 'H.jpg' };

  // 1. exact-orientation slot wins
  assert.equal(pick(all, 'portrait'), 'V.jpg');
  assert.equal(pick(all, 'vertical'), 'V.jpg', 'vertical is a synonym for portrait');
  assert.equal(pick(all, 'landscape'), 'H.jpg');
  assert.equal(pick(all, 'horizontal'), 'H.jpg');
  // No/unknown preference → the primary
  assert.equal(pick(all, ''), 'P.jpg');
  assert.equal(pick(all, 'square'), 'P.jpg');

  // 2. no slot + a primary that classifies as the wanted shape → the primary
  const classify = (url) => (url === 'P-portrait.jpg' ? 'portrait' : 'landscape');
  assert.equal(pick({ image: 'P-portrait.jpg' }, 'portrait', { classifyOrientation: classify }), 'P-portrait.jpg');

  // 3. ALL-UNKNOWN (the common case: ~18% of real URLs advertise dimensions)
  //    degrades to exactly today's behavior — the primary, for any request.
  assert.equal(pick({ image: 'P.jpg' }, 'portrait'), 'P.jpg');
  assert.equal(pick({ image: 'P.jpg' }, 'landscape'), 'P.jpg');
  assert.equal(pick({ image: 'P.jpg', imageVertical: 'V.jpg' }, 'landscape'), 'P.jpg',
    'an unknown primary beats the wrong-orientation slot');

  // 4. primary classifies as the OTHER shape → the other slot
  assert.equal(pick({ image: 'P-portrait.jpg', imageVertical: 'V.jpg' }, 'landscape',
    { classifyOrientation: classify }), 'V.jpg');

  // 5. last resort: the primary, even when nothing matched
  assert.equal(pick({ image: 'P-portrait.jpg' }, 'landscape', { classifyOrientation: classify }), 'P-portrait.jpg');

  // Slot-only events still answer; an image-less event answers ''
  assert.equal(pick({ imageVertical: 'V.jpg' }, 'landscape'), 'V.jpg');
  assert.equal(pick({ imageHorizontal: 'H.jpg' }, ''), 'H.jpg');
  assert.equal(pick({}, 'portrait'), '');
  assert.equal(pick(null, 'portrait'), '');
  // A throwing classifier must never break selection
  assert.equal(pick({ image: 'P.jpg' }, 'portrait', {
    classifyOrientation: () => { throw new Error('boom'); }
  }), 'P.jpg');
});

// ---------------------------------------------------------------------------
// Same-asset crop detection — the "why are square images cropped?" bug.
//
// dice.fm publishes ONE flyer and two delivery URLs for it: `image` is the whole
// 768×768 square, `imageHorizontal` is an imgix rect= crop of THAT SAME FILE
// keeping rows 154–614 (461 of 768 rows → 307 rows, 40% of the artwork, sliced
// off the top and bottom). Preferring the "horizontal" slot therefore showed the
// flyer with its head and feet cut off. A genuinely separate wide image — a
// different asset — must still win.
// ---------------------------------------------------------------------------

// Verbatim from data/calendars/london.json, event "BEEFMINCE x RVT".
const DICE_SQUARE = 'https://dice-media.imgix.net/attachments/2024-12-17/5e10abb8-c358-44be-8461-889edd0f6e3f.jpg?rect=0%2C0%2C768%2C768';
const DICE_CROP = 'https://dice-media.imgix.net/attachments/2024-12-17/5e10abb8-c358-44be-8461-889edd0f6e3f.jpg?rect=0%2C154%2C768%2C461&w=1300&h=630&auto=compress';

test('imageAssetKey/isSameImageAsset: one stored file under different delivery queries', () => {
  const key = EventSchema.imageAssetKey;
  assert.equal(key(DICE_SQUARE), key(DICE_CROP), 'crop params are not part of the asset identity');
  assert.ok(EventSchema.isSameImageAsset(DICE_SQUARE, DICE_CROP));

  // Scheme and host case are irrelevant; the path is not.
  assert.ok(EventSchema.isSameImageAsset('http://CDN.example/a/flyer.jpg', 'https://cdn.example/a/flyer.jpg'));
  assert.ok(EventSchema.isSameImageAsset('//cdn.example/a/flyer.jpg', 'https://cdn.example/a/flyer.jpg?w=10'));
  assert.equal(EventSchema.isSameImageAsset('https://cdn.example/a/flyer.jpg', 'https://cdn.example/a/wide.jpg'), false);
  assert.equal(EventSchema.isSameImageAsset('https://cdn.example/a/flyer.jpg', 'https://other.example/a/flyer.jpg'), false);
  assert.equal(EventSchema.isSameImageAsset('https://cdn.example/A/flyer.jpg', 'https://cdn.example/a/flyer.jpg'), false);
  // Root-relative (downloaded flyers) compares verbatim; blanks are never a match.
  assert.ok(EventSchema.isSameImageAsset('/images/events/x.jpg?v=2', '/images/events/x.jpg'));
  assert.equal(EventSchema.isSameImageAsset('', ''), false);
  assert.equal(EventSchema.isSameImageAsset(DICE_CROP, ''), false);
  assert.equal(EventSchema.isSameImageAsset(null, undefined), false);
});

test('pickImageForOrientation: a crop of the primary loses, a separate wide image still wins', () => {
  const pick = EventSchema.pickImageForOrientation;

  // The real dice.fm event: landscape asked for, uncropped square handed back.
  assert.equal(pick({ image: DICE_SQUARE, imageHorizontal: DICE_CROP }, 'landscape'), DICE_SQUARE);
  assert.equal(pick({ image: DICE_SQUARE, imageHorizontal: DICE_CROP }, 'horizontal'), DICE_SQUARE);

  // A genuinely different asset keeps the owner's orientation preference.
  assert.equal(pick({ image: 'https://cdn.example/a/square.jpg', imageHorizontal: 'https://cdn.example/a/wide.jpg' }, 'landscape'),
    'https://cdn.example/a/wide.jpg');

  // Portrait obeys the same rule in both directions.
  assert.equal(pick({ image: DICE_SQUARE, imageVertical: DICE_CROP }, 'portrait'), DICE_SQUARE);
  assert.equal(pick({ image: 'https://cdn.example/a/square.jpg', imageVertical: 'https://cdn.example/a/tall.jpg' }, 'portrait'),
    'https://cdn.example/a/tall.jpg');

  // …and on the other-slot fallback (step 4): portrait wanted, no vertical slot,
  // and a primary that classifies as the WRONG shape, so the horizontal slot is
  // the last thing left to try.
  const classifyLandscape = () => 'landscape';
  assert.equal(pick({ image: DICE_SQUARE, imageHorizontal: DICE_CROP }, 'portrait',
    { classifyOrientation: classifyLandscape }), DICE_SQUARE,
  'a crop of the primary is not a fallback worth taking');
  assert.equal(pick({ image: 'https://cdn.example/a/square.jpg', imageHorizontal: 'https://cdn.example/a/wide.jpg' }, 'portrait',
    { classifyOrientation: classifyLandscape }), 'https://cdn.example/a/wide.jpg',
  'a different asset is still better than nothing');
  // With no classifier the unknown primary wins, exactly as before.
  assert.equal(pick({ image: DICE_SQUARE, imageHorizontal: DICE_CROP }, 'portrait'), DICE_SQUARE);

  // No primary to fall back to → the slot is still used (never blank).
  assert.equal(pick({ imageHorizontal: DICE_CROP }, 'landscape'), DICE_CROP);
  assert.equal(pick({ imageVertical: DICE_CROP }, 'portrait'), DICE_CROP);
});

// ---------------------------------------------------------------------------
// The website side of the same rule: DynamicCalendarLoader.getFlyerCandidates
// owns what the card actually renders. It is a browser script (no module
// exports), so it is evaluated in a vm context with the same globals the page
// gives it — the same "load the real file, don't reimplement it" approach the
// adapter tests use.
// ---------------------------------------------------------------------------

let cachedLoaderClass = null;
function loadCalendarLoaderClass() {
  if (cachedLoaderClass) return cachedLoaderClass;
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const noop = () => {};
  const context = {
    console,
    window: {},
    document: { addEventListener: noop },
    navigator: {},
    logger: new Proxy({}, { get: () => noop }),
    setTimeout,
    clearTimeout,
    module: { exports: {} }
  };
  context.globalThis = context;
  vm.createContext(context);
  ['calendar-core.js', 'event-schema.js', 'dynamic-calendar-loader.js'].forEach(file => {
    const full = path.join(__dirname, '..', 'js', file);
    context.module = { exports: {} };
    vm.runInContext(fs.readFileSync(full, 'utf8'), context, { filename: file });
  });
  cachedLoaderClass = context.window.DynamicCalendarLoader;
  assert.equal(typeof cachedLoaderClass, 'function', 'DynamicCalendarLoader loaded');
  return cachedLoaderClass;
}

// Prototype-only instance: getFlyerCandidates touches no constructor state, and
// constructing the real loader would go looking for the DOM.
function flyerLoader() {
  return Object.create(loadCalendarLoaderClass().prototype);
}

test('getFlyerCandidates: an imgix crop of the primary never leads the flyer chain', () => {
  const loader = flyerLoader();

  const real = loader.getFlyerCandidates({ image: DICE_SQUARE, imageHorizontal: DICE_CROP }, 'landscape');
  assert.equal(real[0].u, DICE_SQUARE, 'the uncropped square is displayed');
  assert.ok(real.some(candidate => candidate.u === DICE_CROP),
    'the crop stays in the fallback chain rather than being thrown away');

  // Portrait request, same asset in the vertical slot.
  const portrait = loader.getFlyerCandidates({ image: DICE_SQUARE, imageVertical: DICE_CROP }, 'portrait');
  assert.equal(portrait[0].u, DICE_SQUARE);
});

test('getFlyerCandidates: with no preference (the cards) the full primary image leads; the slots are alternates', () => {
  const loader = flyerLoader();
  // Goldiloxx: Bear Tea, Oct 3 — full portrait poster as primary (and vertical), a venue's cropped banner as horizontal.
  const poster = 'https://d3flpus5evl89n.cloudfront.net/x/scaled_896.jpg';
  const banner = 'https://images.squarespace-cdn.com/content/v1/x/BEARTEA%2BSEP12.png';
  const card = loader.getFlyerCandidates({ image: poster, imageVertical: poster, imageHorizontal: banner });
  const flat = (list) => Array.from(list, c => c.u + ' ' + c.o).join(' | ');
  assert.equal(flat(card), poster + ' portrait | ' + banner + ' landscape');
  // No primary: the slots still show, portrait first; nothing at all → nothing.
  assert.equal(flat(loader.getFlyerCandidates({ imageHorizontal: banner, imageVertical: poster })), poster + ' portrait | ' + banner + ' landscape');
  assert.equal(flat(loader.getFlyerCandidates({ imageHorizontal: banner })), banner + ' landscape');
  assert.equal(loader.getFlyerCandidates({}).length, 0);
  // A caller that asks for a shape still gets it.
  assert.equal(loader.getFlyerCandidates({ image: poster, imageHorizontal: banner }, 'landscape')[0].u, banner);
});

test('getFlyerCandidates: a separate wide image still wins, and a lone slot is still shown', () => {
  const loader = flyerLoader();

  const separate = loader.getFlyerCandidates(
    { image: 'https://cdn.example/a/square.jpg', imageHorizontal: 'https://cdn.example/a/wide.jpg' }, 'landscape');
  assert.equal(separate[0].u, 'https://cdn.example/a/wide.jpg', "the owner's landscape preference is intact");
  assert.equal(separate[0].o, 'landscape');

  const tall = loader.getFlyerCandidates(
    { image: 'https://cdn.example/a/square.jpg', imageVertical: 'https://cdn.example/a/tall.jpg' }, 'portrait');
  assert.equal(tall[0].u, 'https://cdn.example/a/tall.jpg');

  // Only the horizontal slot exists → it is still used (no regression to blank).
  const only = loader.getFlyerCandidates({ imageHorizontal: DICE_CROP }, 'landscape');
  assert.equal(only.length, 1);
  assert.equal(only[0].u, DICE_CROP);

  // Only a primary → unchanged single-image behaviour. Field-by-field, not
  // deepEqual: these objects are made inside the vm context, so they are
  // cross-realm and never structurally equal to a plain object made here.
  const single = loader.getFlyerCandidates({ image: DICE_SQUARE }, 'landscape');
  assert.equal(single.length, 1);
  assert.equal(single[0].u, DICE_SQUARE);
  assert.equal(single[0].o, '');

  // No images at all → no candidates.
  assert.equal(loader.getFlyerCandidates({}, 'landscape').length, 0);
});

test('isSiteHostedImageUrl: a picture under chunky.dad/img/ is the repo\'s own file — used as it is, never downloaded or rewritten to a derived local path', () => {
  const { isSiteHostedImageUrl } = require('../js/filename-utils.js');
  assert.equal(isSiteHostedImageUrl('https://chunky.dad/img/inbox/2026-11-14-bearracuda-la-8485c386.jpg'), true);
  assert.equal(isSiteHostedImageUrl('https://www.chunky.dad/img/events/x/y.jpg'), true);
  assert.equal(isSiteHostedImageUrl('https://chunky.dad/advice/'), false, 'not a picture');
  assert.equal(isSiteHostedImageUrl('https://cdn.example.com/img/a.jpg'), false, 'another host');
  assert.equal(isSiteHostedImageUrl('img/inbox/a.jpg'), false, 'a relative path is not an address');
  assert.equal(isSiteHostedImageUrl(''), false);
});

test('Instagram profile favicon: a curated per-handle slot, never the platform glyph, never fetched', () => {
  const f = require('../js/filename-utils.js');
  assert.equal(f.getInstagramHandle('https://www.instagram.com/woof.ps?stkn=abc'), 'woof.ps');
  assert.equal(f.getInstagramHandle('https://instagram.com/BearHoodBerlin/'), 'bearhoodberlin', 'handles are case-insensitive');
  assert.equal(f.getInstagramHandle('https://www.instagram.com/p/C1abc/'), null, 'a post is not a profile');
  assert.equal(f.getInstagramHandle('https://www.instagram.com/accounts/login/'), null);
  assert.equal(f.getInstagramHandle('https://www.instagram.com/'), null);
  assert.equal(f.getInstagramHandle('https://linktr.ee/woof.ps'), null, 'another host');
  // An explicit favicon: resolves to the handle's own slot, like a Linktree profile…
  assert.equal(f.convertWebsiteUrlToFaviconPath('https://www.instagram.com/woof.ps', '/img/favicons'),
    '/img/favicons/favicon-instagram.com-woof.ps-64px.png');
  assert.equal(f.generateInstagramFaviconFilename('https://www.instagram.com/woof.ps', '256'), 'favicon-instagram.com-woof.ps-256px.png');
  // …while a website: pointing at Instagram is still a platform address the loader skips.
  assert.equal(f.isPlatformFaviconUrl('https://www.instagram.com/woof.ps'), true);
  assert.equal(f.isInstagramProfileUrl('https://www.instagram.com/explore/'), false);
});

test('getFlyerCandidates: local img/events paths still resolve via the stamped source URLs', () => {
  // parseEventData rewrites cached slots to img/events paths whose filename is a
  // hash of the FULL url, so the two delivery variants of one file land on two
  // unrelated names — 2026-10-17_beefmince-x-rvt_5929ec4.jpg (768×768) and
  // …_683d1276.jpg (768×461), both committed under img/events. Without the
  // stamped originals nothing downstream can tell they are one picture.
  const { convertImageUrlToLocalPath } = require('../js/filename-utils.js');
  const loader = flyerLoader();
  const eventInfo = { name: 'BEEFMINCE x RVT', startDate: '2026-10-17T22:00:00.000Z', recurring: false };
  const localPrimary = '/' + convertImageUrlToLocalPath(DICE_SQUARE, eventInfo, 'img/events');
  const localCrop = '/' + convertImageUrlToLocalPath(DICE_CROP, eventInfo, 'img/events');
  assert.notEqual(localPrimary, localCrop, 'the two crops hash to different local files');

  const candidates = loader.getFlyerCandidates({
    image: localPrimary,
    imageHorizontal: localCrop,
    _imageSourceUrls: { image: DICE_SQUARE, imageHorizontal: DICE_CROP }
  }, 'landscape');
  assert.equal(candidates[0].u, localPrimary, 'the uncropped local file leads');

  // Without the stamp the paths are genuinely unrelated and the slot preference
  // stands — the rule must not guess.
  const unstamped = loader.getFlyerCandidates({ image: localPrimary, imageHorizontal: localCrop }, 'landscape');
  assert.equal(unstamped[0].u, localCrop);
});

test('getFlyerCandidates: every published same-asset flyer pair resolves to the uncropped image', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const loader = flyerLoader();
  const dir = path.join(__dirname, '..', 'data', 'calendars');
  const pairs = [];
  fs.readdirSync(dir).filter(name => name.endsWith('.json')).forEach(name => {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    const events = Array.isArray(parsed) ? parsed : (parsed.events || []);
    events.forEach(event => {
      const fields = EventSchema.parseNotesIntoFields(event.unprocessedDescription || '');
      const image = event.image || fields.image;
      const horizontal = event.imageHorizontal || fields.imageHorizontal;
      if (image && horizontal && EventSchema.isSameImageAsset(image, horizontal)) {
        pairs.push({ image, horizontal });
      }
    });
  });
  // Guards the fixture itself: if the published data ever stops carrying these
  // pairs this test must fail loudly rather than silently assert nothing.
  assert.ok(pairs.length > 0, 'published calendars carry same-asset image/imageHorizontal pairs');
  pairs.forEach(pair => {
    const candidates = loader.getFlyerCandidates({ image: pair.image, imageHorizontal: pair.horizontal }, 'landscape');
    assert.equal(candidates[0].u, pair.image, `uncropped flyer chosen for ${pair.image}`);
  });
});

test('parseNotesIntoFields: a value line that looks like "key: value" stays part of the value', () => {
  // The multi-line description contains an escaped "Doors\: 9pm" line; it must not
  // be promoted to its own field.
  const event = { description: 'Big party\nDoors: 9pm\nCover: cheap' };
  const notes = EventSchema.formatEventNotes(event);
  const parsed = EventSchema.parseNotesIntoFields(notes);
  assert.deepEqual(parsed, { description: 'Big party\nDoors: 9pm\nCover: cheap' });
});

test('parseNotesIntoFields canonicalizes aliased keys (notes context maps location → bar)', () => {
  const parsed = EventSchema.parseNotesIntoFields([
    'venue: The Eagle',
    'location: STATION 4',
    'tickets: https://t.example/x'
  ].join('\n'));
  assert.equal(parsed.bar, 'STATION 4', 'both venue and location canonicalize to bar; last one wins');
  assert.equal(parsed.ticketUrl, 'https://t.example/x');
});

test('parseNotesIntoFields tolerates empty and non-string input', () => {
  assert.deepEqual(EventSchema.parseNotesIntoFields(''), {});
  assert.deepEqual(EventSchema.parseNotesIntoFields(null), {});
  assert.deepEqual(EventSchema.parseNotesIntoFields(undefined), {});
  assert.deepEqual(EventSchema.parseNotesIntoFields(42), {});
});

// ---------------------------------------------------------------------------
// canonicalizeEventKey
// ---------------------------------------------------------------------------

test('canonicalizeEventKey normalizes casing, spaces, dashes, and underscores', () => {
  assert.equal(EventSchema.canonicalizeEventKey('Start Date'), 'startDate');
  assert.equal(EventSchema.canonicalizeEventKey('start_date'), 'startDate');
  assert.equal(EventSchema.canonicalizeEventKey('START-DATE'), 'startDate');
  assert.equal(EventSchema.canonicalizeEventKey('Short Name'), 'shortName');
});

test('canonicalizeEventKey resolves aliases to canonical fields', () => {
  assert.equal(EventSchema.canonicalizeEventKey('venue'), 'bar');
  assert.equal(EventSchema.canonicalizeEventKey('name'), 'title');
  assert.equal(EventSchema.canonicalizeEventKey('summary'), 'title');
  assert.equal(EventSchema.canonicalizeEventKey('url'), 'website');
  assert.equal(EventSchema.canonicalizeEventKey('link'), 'website');
  assert.equal(EventSchema.canonicalizeEventKey('tickets'), 'ticketUrl');
  assert.equal(EventSchema.canonicalizeEventKey('insta'), 'instagram');
  assert.equal(EventSchema.canonicalizeEventKey('rrule'), 'recurrence');
  assert.equal(EventSchema.canonicalizeEventKey('id'), 'identifier');
  assert.equal(EventSchema.canonicalizeEventKey('duration'), 'durationMinutes');
});

test('canonicalizeEventKey maps location → bar only in the notes context', () => {
  assert.equal(EventSchema.canonicalizeEventKey('location'), 'location');
  assert.equal(EventSchema.canonicalizeEventKey('location', { context: 'notes' }), 'bar');
  // Other keys are unaffected by the notes context
  assert.equal(EventSchema.canonicalizeEventKey('venue', { context: 'notes' }), 'bar');
});

test('canonicalizeEventKey passes unknown and falsy keys through unchanged', () => {
  assert.equal(EventSchema.canonicalizeEventKey('someCustomField'), 'someCustomField');
  assert.equal(EventSchema.canonicalizeEventKey(''), '');
  assert.equal(EventSchema.canonicalizeEventKey(null), null);
  assert.equal(EventSchema.canonicalizeEventKey(undefined), undefined);
  assert.equal(EventSchema.canonicalizeEventKey(0), 0);
});

// ---------------------------------------------------------------------------
// findUnescaped / unescapeText
// ---------------------------------------------------------------------------

test('findUnescaped finds the first unescaped delimiter and skips escaped ones', () => {
  assert.equal(EventSchema.findUnescaped('bar: The Eagle', ':'), 3);
  // 'a\:b:c' — the first colon is escaped, the second is not
  assert.equal(EventSchema.findUnescaped('a\\:b:c', ':'), 4);
  // 'a\\:b' — double backslash escapes itself, so the colon IS unescaped
  assert.equal(EventSchema.findUnescaped('a\\\\:b', ':'), 3);
  // 'a\\\:b' — three backslashes: pair + escape, so the colon is escaped
  assert.equal(EventSchema.findUnescaped('a\\\\\\:b', ':'), -1);
});

test('findUnescaped honors startIndex and missing-delimiter cases', () => {
  assert.equal(EventSchema.findUnescaped('a:b:c', ':', 2), 3);
  assert.equal(EventSchema.findUnescaped('no delimiter here', ':'), -1);
  assert.equal(EventSchema.findUnescaped('', ':'), -1);
  assert.equal(EventSchema.findUnescaped(null, ':'), -1);
  assert.equal(EventSchema.findUnescaped('abc', ''), -1);
});

test('unescapeText reverses escapeText', () => {
  assert.equal(EventSchema.unescapeText('Doors\\: 9pm'), 'Doors: 9pm');
  assert.equal(EventSchema.unescapeText('back\\\\slash'), 'back\\slash');
  assert.equal(EventSchema.unescapeText('plain text'), 'plain text');
  assert.equal(EventSchema.unescapeText(123), 123, 'non-strings pass through');

  const original = 'a:b\\c: d';
  assert.equal(EventSchema.unescapeText(EventSchema.escapeText(original)), original);
});

// ---------------------------------------------------------------------------
// isValidMetadataKey
// ---------------------------------------------------------------------------

test('isValidMetadataKey accepts letter-led alphanumeric keys (spaces allowed inside)', () => {
  assert.equal(EventSchema.isValidMetadataKey('bar'), true);
  assert.equal(EventSchema.isValidMetadataKey('ticketUrl'), true);
  assert.equal(EventSchema.isValidMetadataKey('short name'), true);
  assert.equal(EventSchema.isValidMetadataKey('a1'), true);
  assert.equal(EventSchema.isValidMetadataKey('  bar  '), true, 'surrounding whitespace is trimmed');
});

test('isValidMetadataKey rejects garbage', () => {
  assert.equal(EventSchema.isValidMetadataKey(''), false);
  assert.equal(EventSchema.isValidMetadataKey(null), false);
  assert.equal(EventSchema.isValidMetadataKey(undefined), false);
  assert.equal(EventSchema.isValidMetadataKey(42), false);
  assert.equal(EventSchema.isValidMetadataKey('a'), false, 'too short');
  assert.equal(EventSchema.isValidMetadataKey('9lives'), false, 'must start with a letter');
  assert.equal(EventSchema.isValidMetadataKey('has-dash'), false);
  assert.equal(EventSchema.isValidMetadataKey('under_score'), false);
  assert.equal(EventSchema.isValidMetadataKey('https://x.example'), false);
  assert.equal(EventSchema.isValidMetadataKey('x'.repeat(31)), false, 'max 30 chars');
  assert.equal(EventSchema.isValidMetadataKey('x'.repeat(30)), true);
});

// ---------------------------------------------------------------------------
// DEFAULT_NOTES_EXCLUDED_FIELDS
// ---------------------------------------------------------------------------

test('formatEventNotes omits default-excluded fields, underscore fields, and empty values', () => {
  const event = {
    title: 'FURBALL',
    startDate: new Date('2026-07-05T22:00:00.000Z'),
    endDate: new Date('2026-07-06T02:00:00.000Z'),
    city: 'dallas',
    source: 'ai-web',
    url: 'https://x.example',
    notes: 'pre-existing notes',
    matchKey: 'furball|2026-07-05',
    _parserConfig: { name: 'secret' },
    emptyField: '',
    nullField: null,
    bar: 'STATION 4'
  };
  const notes = EventSchema.formatEventNotes(event);
  assert.equal(notes, 'bar: STATION 4', 'only the non-excluded, non-empty field remains');
});

test('DEFAULT_NOTES_EXCLUDED_FIELDS covers the calendar-native and internal fields', () => {
  const excluded = EventSchema.DEFAULT_NOTES_EXCLUDED_FIELDS;
  ['title', 'startDate', 'endDate', 'location', 'notes', 'url', 'city', 'source',
    'coordinates', 'lat', 'lng', 'matchKey', 'recurrence'].forEach(field => {
    assert.equal(excluded.has(field), true, `${field} should be excluded from notes`);
  });
  ['bar', 'address', 'shortName', 'ticketUrl', 'timezone', 'cover'].forEach(field => {
    assert.equal(excluded.has(field), false, `${field} should be allowed in notes`);
  });
});

test('formatEventNotes honors a custom excludeFields set', () => {
  const event = { bar: 'STATION 4', cover: '$10' };
  const notes = EventSchema.formatEventNotes(event, { excludeFields: new Set(['cover']) });
  assert.equal(notes, 'bar: STATION 4');
});

// ---------------------------------------------------------------------------
// Recurring-event ICS export (buildRecurringEventIcs)
// ---------------------------------------------------------------------------

function buildRecurringFixtureEvent(overrides = {}) {
  return {
    title: 'FUZZY',
    startDate: new Date('2026-08-08T02:00:00.000Z'), // Fri 2026-08-07 21:00 America/Chicago (CDT)
    endDate: new Date('2026-08-08T07:00:00.000Z'),   // Sat 2026-08-08 02:00 America/Chicago
    recurrenceRule: 'FREQ=WEEKLY;BYDAY=FR',
    bar: 'Dallas Eagle',
    cover: '$10',
    website: 'https://example.com/fuzzy',
    location: '32.7767,-96.797',
    city: 'dallas',
    ...overrides
  };
}

const RECURRING_ICS_NOW = new Date('2026-05-03T20:35:32.000Z');

test('buildRecurringEventIcs: RRULE line, UID shape, and TZID-correct DTSTART/DTEND', () => {
  const ics = EventSchema.buildRecurringEventIcs(buildRecurringFixtureEvent(), {
    timezone: 'America/Chicago',
    now: RECURRING_ICS_NOW
  });
  const unfolded = ics.replace(/\r\n[ \t]/g, '');
  assert.ok(unfolded.includes('BEGIN:VCALENDAR'), 'VCALENDAR wrapper present');
  assert.ok(unfolded.includes('BEGIN:VEVENT'), 'VEVENT present');
  assert.ok(unfolded.includes('RRULE:FREQ=WEEKLY;BYDAY=FR'), 'RRULE emitted verbatim');
  // UID matches the event-builder style: <slug>-<utcstamp>@chunky.dad
  assert.ok(unfolded.includes('UID:fuzzy-20260503T203532Z@chunky.dad'), `UID shape (got: ${unfolded.match(/UID:[^\r\n]*/)})`);
  assert.match(unfolded, /UID:[a-z0-9-]+-\d{8}T\d{6}Z@chunky\.dad/);
  // TZID correctness: 02:00Z / 07:00Z on Aug 8 are 21:00 / 02:00 wall-clock in Chicago (CDT, UTC-5)
  assert.ok(unfolded.includes('DTSTART;TZID=America/Chicago:20260807T210000'), 'DTSTART local wall-clock with TZID');
  assert.ok(unfolded.includes('DTEND;TZID=America/Chicago:20260808T020000'), 'DTEND local wall-clock with TZID');
  assert.ok(unfolded.includes('SUMMARY:FUZZY'));
  assert.ok(unfolded.includes('LOCATION:32.7767\\,-96.797'), 'LOCATION comma is ICS-escaped');
});

test('buildRecurringEventIcs: DESCRIPTION carries standard notes plus the recurrence detection line', () => {
  const ics = EventSchema.buildRecurringEventIcs(buildRecurringFixtureEvent(), {
    timezone: 'America/Chicago',
    now: RECURRING_ICS_NOW
  });
  const unfolded = ics.replace(/\r\n[ \t]/g, '');
  const descriptionMatch = unfolded.match(/DESCRIPTION:([^\r\n]*)/);
  assert.ok(descriptionMatch, 'DESCRIPTION present');
  const description = descriptionMatch[1];
  // Standard notes lines (EventSchema.formatEventNotes) survive, newline-escaped
  assert.ok(description.includes('bar: Dallas Eagle'), 'standard notes present');
  assert.ok(description.includes('cover: $10'));
  assert.ok(description.includes('website: https://example.com/fuzzy'));
  // The detection channel: an explicit canonical recurrence line (the default
  // notes-exclusion list applies to scraper calendar writes, not this ICS)
  assert.ok(description.includes('recurrence: FREQ=WEEKLY\\;BYDAY=FR'), 'recurrence line present (ICS-escaped)');
  // recurrenceRule itself never leaks as a raw notes key
  assert.ok(!description.includes('recurrenceRule:'), 'no duplicate raw recurrenceRule key');
});

test('buildRecurringEventIcs: ICS escaping and 75-octet folding', () => {
  const event = buildRecurringFixtureEvent({
    title: 'FUZZY; the big, hairy\nparty',
    description: 'A very long description that keeps going and going to force RFC 5545 line folding, with commas, semicolons; and more text well past seventy-five octets total.'
  });
  const ics = EventSchema.buildRecurringEventIcs(event, { timezone: 'America/Chicago', now: RECURRING_ICS_NOW });
  const lines = ics.split('\r\n');
  for (const line of lines) {
    assert.ok(Buffer.byteLength(line, 'utf8') <= 75, `line exceeds 75 octets: ${line}`);
  }
  assert.ok(lines.some(line => line.startsWith(' ')), 'long content folded onto continuation lines');
  const unfolded = ics.replace(/\r\n[ \t]/g, '');
  assert.ok(unfolded.includes('SUMMARY:FUZZY\\; the big\\, hairy\\nparty'), 'SUMMARY escaped');
});

test('buildRecurringEventIcs: UTC fallback when no timezone is resolvable', () => {
  const ics = EventSchema.buildRecurringEventIcs(buildRecurringFixtureEvent(), { now: RECURRING_ICS_NOW });
  const unfolded = ics.replace(/\r\n[ \t]/g, '');
  assert.ok(unfolded.includes('DTSTART:20260808T020000Z'), 'DTSTART falls back to UTC-Z');
  assert.ok(!unfolded.includes('TZID='), 'no TZID without a timezone');
});

// ---------------------------------------------------------------------------
// Refactor pin: extracting the shared VEVENT emitter (buildEventVeventLines)
// must leave buildRecurringEventIcs BYTE-IDENTICAL. These expected strings
// were captured from the pre-refactor implementation on base — every byte,
// including CRLF line endings and the RFC 5545 fold points.
// ---------------------------------------------------------------------------

test('buildRecurringEventIcs: byte-identical pin — full-fidelity recurring event', () => {
  const ics = EventSchema.buildRecurringEventIcs(buildRecurringFixtureEvent(), {
    timezone: 'America/Chicago',
    now: RECURRING_ICS_NOW
  });
  assert.equal(
    ics,
    'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//chunky.dad//Event Builder//EN\r\nCALSCALE:GREGORIAN\r\nMETHOD:PUBLISH\r\nBEGIN:VEVENT\r\nUID:fuzzy-20260503T203532Z@chunky.dad\r\nDTSTAMP:20260503T203532Z\r\nDTSTART;TZID=America/Chicago:20260807T210000\r\nDTEND;TZID=America/Chicago:20260808T020000\r\nSUMMARY:FUZZY\r\nDESCRIPTION:bar: Dallas Eagle\\ncover: $10\\nwebsite: https://example.com/fuz\r\n zy\\nrecurrence: FREQ=WEEKLY\\;BYDAY=FR\r\nURL:https://example.com/fuzzy\r\nSTATUS:CONFIRMED\r\nTRANSP:OPAQUE\r\nRRULE:FREQ=WEEKLY;BYDAY=FR\r\nLOCATION:32.7767\\,-96.797\r\nEND:VEVENT\r\nEND:VCALENDAR'
  );
});

test('buildRecurringEventIcs: byte-identical pin — one-off event, UTC fallback, sparse fields', () => {
  const ics = EventSchema.buildRecurringEventIcs(
    { title: 'One Off Party', startDate: new Date('2026-09-01T02:00:00.000Z'), bar: 'The Eagle' },
    { now: RECURRING_ICS_NOW }
  );
  assert.equal(
    ics,
    'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//chunky.dad//Event Builder//EN\r\nCALSCALE:GREGORIAN\r\nMETHOD:PUBLISH\r\nBEGIN:VEVENT\r\nUID:one-off-party-20260503T203532Z@chunky.dad\r\nDTSTAMP:20260503T203532Z\r\nDTSTART:20260901T020000Z\r\nSUMMARY:One Off Party\r\nDESCRIPTION:bar: The Eagle\r\nSTATUS:CONFIRMED\r\nTRANSP:OPAQUE\r\nEND:VEVENT\r\nEND:VCALENDAR'
  );
});

test('mintIcsUid matches the uid buildRecurringEventIcs emits for the same now', () => {
  const event = buildRecurringFixtureEvent();
  const uid = EventSchema.mintIcsUid(event, RECURRING_ICS_NOW);
  assert.equal(uid, 'fuzzy-20260503T203532Z@chunky.dad');
  const ics = EventSchema.buildRecurringEventIcs(event, { timezone: 'America/Chicago', now: RECURRING_ICS_NOW });
  assert.ok(ics.includes(`UID:${uid}`), 'ledger uid and export uid agree');
});

// ---------------------------------------------------------------------------
// Per-calendar batch export (buildCalendarBatchIcs)
// ---------------------------------------------------------------------------

test('buildCalendarBatchIcs: one VCALENDAR, N VEVENTs, X-WR-CALNAME, unique uids', () => {
  const built = EventSchema.buildCalendarBatchIcs([
    buildRecurringFixtureEvent(),
    buildRecurringFixtureEvent({ title: 'CUBSCOUT', recurrenceRule: 'FREQ=WEEKLY;BYDAY=SA' }),
    // Same title as the first — every batch event shares one `now` stamp, so
    // this would mint a DUPLICATE uid without the collision counter.
    buildRecurringFixtureEvent({ recurrenceRule: 'FREQ=MONTHLY;BYDAY=1FR' })
  ], { calendarName: 'chunky-dad-dallas', timezone: 'America/Chicago', now: RECURRING_ICS_NOW });

  const unfolded = built.icsText.replace(/\r\n[ \t]/g, '');
  // Lint the VCALENDAR structure: single wrapper, N VEVENTs.
  assert.equal((unfolded.match(/BEGIN:VCALENDAR/g) || []).length, 1, 'single VCALENDAR wrapper');
  assert.equal((unfolded.match(/END:VCALENDAR/g) || []).length, 1);
  assert.equal((unfolded.match(/BEGIN:VEVENT/g) || []).length, 3, 'one VEVENT per event');
  assert.equal((unfolded.match(/END:VEVENT/g) || []).length, 3);
  assert.ok(unfolded.startsWith('BEGIN:VCALENDAR'), 'wrapper opens the file');
  assert.ok(unfolded.endsWith('END:VCALENDAR'), 'wrapper closes the file');
  // Target calendar name rides X-WR-CALNAME.
  assert.ok(unfolded.includes('X-WR-CALNAME:chunky-dad-dallas'), 'X-WR-CALNAME present');
  // Unique uids, collision suffixed, and the manifest reports exactly them.
  const uids = [...unfolded.matchAll(/UID:([^\r\n]+)/g)].map((m) => m[1]);
  assert.equal(new Set(uids).size, 3, 'uids are unique within the batch');
  assert.deepEqual(built.events.map((e) => e.uid), uids, 'manifest uids match emission order');
  assert.deepEqual(uids, [
    'fuzzy-20260503T203532Z@chunky.dad',
    'cubscout-20260503T203532Z@chunky.dad',
    'fuzzy-2-20260503T203532Z@chunky.dad'
  ]);
  // Each VEVENT keeps the single-export projections: RRULE, URL, DESCRIPTION
  // with the recurrence detection line.
  assert.ok(unfolded.includes('RRULE:FREQ=WEEKLY;BYDAY=SA'));
  assert.ok(unfolded.includes('RRULE:FREQ=MONTHLY;BYDAY=1FR'));
  assert.equal((unfolded.match(/URL:https:\/\/example\.com\/fuzzy/g) || []).length, 3);
  assert.equal((unfolded.match(/recurrence: FREQ=/g) || []).length, 3, 'recurrence detection line per event');
  // RFC 5545 folding applies to the whole batch document.
  for (const line of built.icsText.split('\r\n')) {
    assert.ok(Buffer.byteLength(line, 'utf8') <= 75, `line exceeds 75 octets: ${line}`);
  }
});

test('buildCalendarBatchIcs: a batch VEVENT is byte-identical to the single export VEVENT', () => {
  const event = buildRecurringFixtureEvent();
  const single = EventSchema.buildRecurringEventIcs(event, { timezone: 'America/Chicago', now: RECURRING_ICS_NOW });
  const built = EventSchema.buildCalendarBatchIcs([event], { calendarName: 'chunky-dad-dallas', timezone: 'America/Chicago', now: RECURRING_ICS_NOW });
  const extractVevent = (text) => text.slice(text.indexOf('BEGIN:VEVENT'), text.indexOf('END:VEVENT') + 'END:VEVENT'.length);
  assert.equal(extractVevent(built.icsText), extractVevent(single), 'shared emitter: same VEVENT bytes in both channels');
});

test('buildCalendarBatchIcs: per-event getTimezone resolution and null on nothing exportable', () => {
  const built = EventSchema.buildCalendarBatchIcs(
    [buildRecurringFixtureEvent(), buildRecurringFixtureEvent({ title: 'LA BEAR', city: 'la' })],
    {
      calendarName: 'chunky-dad-mixed',
      getTimezone: (event) => (event.city === 'la' ? 'America/Los_Angeles' : 'America/Chicago'),
      now: RECURRING_ICS_NOW
    }
  );
  const unfolded = built.icsText.replace(/\r\n[ \t]/g, '');
  assert.ok(unfolded.includes('DTSTART;TZID=America/Chicago:20260807T210000'), 'first event keeps Chicago wall-clock');
  assert.ok(unfolded.includes('DTSTART;TZID=America/Los_Angeles:20260807T190000'), 'second event resolved per event');

  assert.equal(EventSchema.buildCalendarBatchIcs([], { calendarName: 'x' }), null, 'empty list → null');
  assert.equal(EventSchema.buildCalendarBatchIcs(null, { calendarName: 'x' }), null, 'non-array → null');
  assert.equal(EventSchema.buildCalendarBatchIcs([null, 'nope'], { calendarName: 'x' }), null, 'no object events → null');
});

test('round-trip: js/calendar-core.js parseICalData parses a batch ICS into N events', () => {
  const noop = () => {};
  globalThis.logger = globalThis.logger || {
    componentInit: noop, componentLoad: noop, componentError: noop,
    apiCall: noop, debug: noop, info: noop, warn: noop, time: noop, timeEnd: noop
  };
  const CalendarCore = require('../js/calendar-core.js');
  const built = EventSchema.buildCalendarBatchIcs([
    buildRecurringFixtureEvent(),
    buildRecurringFixtureEvent({ title: 'CUBSCOUT', recurrenceRule: 'FREQ=WEEKLY;BYDAY=SA' })
  ], { calendarName: 'chunky-dad-dallas', timezone: 'America/Chicago', now: RECURRING_ICS_NOW });
  const core = new CalendarCore();
  const events = core.parseICalData(built.icsText);
  assert.equal(events.length, 2, 'both VEVENTs parsed from the one file');
  assert.deepEqual(events.map((e) => e.name).sort(), ['CUBSCOUT', 'FUZZY']);
  assert.ok(events.every((e) => e.recurring === true), 'both parsed as recurring');
});

test('round-trip: js/calendar-core.js parseICalData parses the generated ICS and reports recurrence', () => {
  const noop = () => {};
  globalThis.logger = {
    componentInit: noop, componentLoad: noop, componentError: noop,
    apiCall: noop, debug: noop, info: noop, warn: noop, time: noop, timeEnd: noop
  };
  const CalendarCore = require('../js/calendar-core.js');
  const ics = EventSchema.buildRecurringEventIcs(buildRecurringFixtureEvent(), {
    timezone: 'America/Chicago',
    now: RECURRING_ICS_NOW
  });
  const core = new CalendarCore();
  const events = core.parseICalData(ics);
  assert.equal(events.length, 1, 'one VEVENT parsed');
  const parsed = events[0];
  assert.equal(parsed.name, 'FUZZY');
  assert.equal(parsed.recurring, true, 'parser reports the event as recurring');
  assert.equal(parsed.recurrence, 'FREQ=WEEKLY;BYDAY=FR', 'RRULE round-trips verbatim');
  assert.equal(parsed.eventType, 'weekly');
  assert.equal(parsed.uid, 'fuzzy-20260503T203532Z@chunky.dad');
  assert.equal(parsed.startTimezone, 'America/Chicago', 'TZID round-trips');
  assert.equal(parsed.bar, 'Dallas Eagle', 'DESCRIPTION notes fields round-trip');
});

// ---------------------------------------------------------------------------
// computeNextRruleOccurrence — deterministic next-occurrence date math for
// dateless recurring events (practical subset; unsupported forms → null)
// ---------------------------------------------------------------------------

test('computeNextRruleOccurrence: weekly, monthly-ordinal, and daily forms from an injected now', () => {
  const f = EventSchema.computeNextRruleOccurrence;
  const wedJul22 = new Date(2026, 6, 22, 15, 30, 0); // Wed 2026-07-22, local

  // weekly, single BYDAY: nearest Friday
  assert.equal(f('FREQ=WEEKLY;BYDAY=FR', wedJul22), '2026-07-24');
  // today counts as an occurrence
  assert.equal(f('FREQ=WEEKLY;BYDAY=WE', wedJul22), '2026-07-22');
  // weekly, multiple BYDAY: nearest of the set (Fri Jul 24 beats Tue Jul 28)
  assert.equal(f('FREQ=WEEKLY;BYDAY=TU,FR', wedJul22), '2026-07-24');
  // monthly ordinal: July's 1st Friday (Jul 3) is past → Aug 7
  assert.equal(f('FREQ=MONTHLY;BYDAY=1FR', wedJul22), '2026-08-07');
  // monthly ordinal still ahead in the current month
  assert.equal(f('FREQ=MONTHLY;BYDAY=2FR', new Date(2026, 6, 1)), '2026-07-10');
  // last-weekday form (-1)
  assert.equal(f('FREQ=MONTHLY;BYDAY=-1FR', wedJul22), '2026-07-31');
  // daily: today
  assert.equal(f('FREQ=DAILY', wedJul22), '2026-07-22');
  // an RRULE: prefix is tolerated (normalizeRruleValue strips it upstream)
  assert.equal(f('RRULE:FREQ=WEEKLY;BYDAY=FR', wedJul22), '2026-07-24');
});

test('computeNextRruleOccurrence: unsupported forms return null (event stays discarded)', () => {
  const f = EventSchema.computeNextRruleOccurrence;
  const now = new Date(2026, 6, 22);
  assert.equal(f('FREQ=WEEKLY', now), null, 'weekly without BYDAY has no anchor');
  assert.equal(f('FREQ=MONTHLY;BYDAY=FR', now), null, 'monthly needs an ordinal BYDAY');
  assert.equal(f('FREQ=MONTHLY;BYDAY=1FR,3FR', now), null, 'multiple monthly ordinals are out of subset');
  assert.equal(f('FREQ=WEEKLY;INTERVAL=2;BYDAY=FR', now), null, 'INTERVAL>1 has no DTSTART to phase it');
  assert.equal(f('FREQ=YEARLY', now), null, 'unknown FREQ');
  assert.equal(f('1ST FRIDAY OF THE MONTH', now), null, 'prose is not an RRULE');
  assert.equal(f('', now), null);
  assert.equal(f('FREQ=WEEKLY;BYDAY=FR', new Date('nonsense')), null, 'invalid fromDate');
  assert.equal(f('FREQ=WEEKLY;BYDAY=XX', now), null, 'unknown weekday code');
  assert.equal(f('FREQ=DAILY;BYDAY=FR', now), null, 'filtered daily rules are out of subset');
});

// ---------------------------------------------------------------------------
// Cross-realm Date coercion (2026-08-03 run review).
//
// Scriptable loads every file through its own importModule, so `event-schema`
// and the parsers hold DIFFERENT Date constructors. A perfectly good Date built
// in ai-web-parser is `typeof 'object'` here and fails `instanceof Date`.
// computeNextRruleOccurrence was the ONLY date-taking function in this file
// without the coercion its siblings do, so it returned null for every real
// caller — silently disabling both the dateless-weekly synthesis (#1616) and
// the derived-occurrence path (#1563). Evidence: the success log line
// `🔁 RECURRING: derived next occurrence` appears ZERO times across every run
// ever recorded on device.
//
// `vm.runInNewContext` reproduces the realm split exactly; a plain `new Date()`
// here CANNOT catch this regression.
// ---------------------------------------------------------------------------

const vm = require('node:vm');

function foreignDate(iso) {
  const made = vm.runInNewContext('new Date(iso)', { iso });
  assert.equal(made instanceof Date, false, 'guard: the fixture must be cross-realm');
  assert.equal(Object.prototype.toString.call(made), '[object Date]', 'guard: still a real Date');
  return made;
}

test('computeNextRruleOccurrence: a cross-realm Date resolves like a native one', () => {
  const f = EventSchema.computeNextRruleOccurrence;
  // 2026-08-03 is a Monday.
  const native = new Date(2026, 7, 3, 12, 0, 0);
  const foreign = foreignDate('2026-08-03T12:00:00');

  assert.equal(f('FREQ=WEEKLY;BYDAY=WE', foreign), f('FREQ=WEEKLY;BYDAY=WE', native));
  assert.equal(f('FREQ=WEEKLY;BYDAY=WE', foreign), '2026-08-05', 'the real Lumberyard QUEERAOKE case');
  assert.equal(f('FREQ=MONTHLY;BYDAY=2SU', foreign), f('FREQ=MONTHLY;BYDAY=2SU', native));
  assert.equal(f('FREQ=DAILY', foreign), '2026-08-03');
});

test('computeNextRruleOccurrence: coercion accepts an ISO string but still rejects junk', () => {
  const f = EventSchema.computeNextRruleOccurrence;
  assert.equal(f('FREQ=WEEKLY;BYDAY=WE', '2026-08-03T12:00:00'), '2026-08-05');
  assert.equal(f('FREQ=WEEKLY;BYDAY=WE', 'not a date'), null);
  assert.equal(f('FREQ=WEEKLY;BYDAY=WE', null), null);
  assert.equal(f('FREQ=WEEKLY;BYDAY=WE', undefined), null);
  assert.equal(f('FREQ=WEEKLY;BYDAY=WE', {}), null);
});

// ---------------------------------------------------------------------------
// url/website are ONE field: notes carry exactly one `website:` line, `url`
// never lands in any write path (notes or ICS export).
// ---------------------------------------------------------------------------
test('write paths: website is canonical — url is notes-excluded and the ICS URL line reads website', () => {
  const event = {
    title: 'BEEFMINCE x RVT',
    website: 'https://beefmince.com',
    url: 'https://beefmince.com', // legacy alias still present on old records
    ticketUrl: 'https://dice.fm/event/yoepxa-beefmince-x-rvt-19th-sep-the-royal-vauxhall-tavern-london-tickets',
    recurrenceRule: 'FREQ=MONTHLY;BYDAY=3SA',
    startDate: new Date('2026-09-19T21:00:00.000Z')
  };

  const notes = EventSchema.formatEventNotes(event);
  const noteLines = notes.split('\n');
  assert.equal(noteLines.filter((line) => line.startsWith('website:')).length, 1,
    'exactly one website: line in notes');
  assert.equal(noteLines.some((line) => /^url:/.test(line)), false,
    'url is notes-excluded on every write');

  const ics = EventSchema.buildRecurringEventIcs(event);
  assert.ok(ics.includes('URL:https://beefmince.com'), 'ICS URL property reads the canonical website');
  assert.equal((ics.match(/^URL:/gm) || []).length, 1, 'one URL property per VEVENT');
  assert.equal(/DESCRIPTION:[^\r\n]*url:/.test(ics), false, 'no url: key leaks into the ICS description notes');
});

// ---------------------------------------------------------------------------
// Event tags (2026-11-05): the vocabulary, the notes line, the derived bear-run
// ---------------------------------------------------------------------------

test('tags: any spelling folds to the canonical list; the notes line is the storable set; derived tags never land in a record', () => {
  assert.deepEqual(EventSchema.normalizeEventTags('Leather, Bear Crowd; leather\nbear_run'), ['bear-crowd', 'bear-run', 'leather']);
  assert.deepEqual(EventSchema.normalizeEventTags(['  LEATHER ', '', null, 'kink!']), ['kink', 'leather']);
  assert.deepEqual(EventSchema.storableEventTags(['bear-run', 'leather']), ['leather']);
  assert.equal(EventSchema.formatEventTags(['bear-run', 'Leather', 'bear-crowd']), 'bear-crowd, leather');
  assert.equal(EventSchema.formatEventTags(['bear-run']), '', 'nothing storable → no line');
  assert.deepEqual(EventSchema.mergeEventTags('leather', ['bear-crowd'], undefined), ['bear-crowd', 'leather']);
  assert.equal(EventSchema.canonicalizeEventKey('tag', { context: 'notes' }), 'tags');
  assert.equal(EventSchema.getEventBuilderStateKey('tags'), 'tags');
  const notes = EventSchema.formatEventNotes({ title: 'Leather Night', tags: 'leather' });
  assert.equal(notes, 'tags: leather');
  assert.equal(EventSchema.parseNotesIntoFields(notes).tags, 'leather');
  assert.equal(EventSchema.EVENT_TAGS['bear-crowd'].who, 'owner');
  // Every machine tag carries the gloss the bear-check prompt prints for it.
  Object.keys(EventSchema.EVENT_TAGS).filter(tag => EventSchema.EVENT_TAGS[tag].who === 'machine').forEach(tag => {
    assert.ok(EventSchema.EVENT_TAGS[tag].hint, `${tag} has a hint`);
    assert.equal(EventSchema.EVENT_TAGS[tag].shown, true, `${tag} is an event-kind tag, shown on the card`);
  });
  assert.deepEqual(EventSchema.normalizeEventTags('drag, kink, Rubber, diaper, leather, pup, underwear'), ['diaper', 'drag', 'kink', 'leather', 'pup', 'rubber', 'underwear']);
  assert.equal(EventSchema.isDerivedEventTag('bear-run'), true);
});

test('deriveFestivalTags: a city-reach run tags every event in town inside its window (end inclusive, plus the night after); a venues-reach run tags only its bars; no reach tags nothing', () => {
  const festivals = [
    { key: 'spooky-bear', category: 'bear-run', cityKey: 'ptown', reach: 'city', nextDates: { start: '2026-10-29', end: '2026-11-01' } },
    { key: 'urban-bear-nyc', category: 'bear-run', cityKey: 'nyc', reach: 'venues', venues: ['Eagle NYC', 'Rockbar'], nextDates: { start: '2026-09-17', end: '2026-09-20' } },
    { key: 'mad-bear', category: 'bear-run', cityKey: 'madrid', nextDates: { start: '2026-12-03', end: '2026-12-09' } },
    { key: 'folsom', category: 'kink', cityKey: 'sf', reach: 'city', nextDates: { start: '2026-09-27', end: '2026-09-27' } }
  ];
  const derive = (event, options) => EventSchema.deriveFestivalTags(event, festivals, options);
  assert.deepEqual(derive({ city: 'ptown', startDate: '2026-10-30T22:00:00Z' }), ['bear-run']);
  // The last night runs past midnight: 11 PM Eastern on the 1st is the 2nd in UTC, still inside.
  assert.deepEqual(derive({ city: 'ptown', startDate: '2026-11-02T03:00:00Z' }), ['bear-run']);
  assert.deepEqual(derive({ city: 'ptown', startDate: '2026-11-02T03:00:00Z', timezone: 'America/New_York' }), ['bear-run']);
  assert.deepEqual(derive({ city: 'ptown', startDate: '2026-11-03T03:00:00Z' }), [], 'the night after the night after is outside');
  assert.deepEqual(derive({ city: 'ptown', startDate: '2026-10-28T22:00:00Z' }), [], 'the day before is outside');
  assert.deepEqual(derive({ startDate: '2026-10-30T22:00:00Z' }, { cityKey: 'ptown' }), ['bear-run'], 'the page\'s city stands in for a blank one');
  assert.deepEqual(derive({ city: 'boston', startDate: '2026-10-30T22:00:00Z' }), [], 'another city is not in the run');
  assert.deepEqual(derive({ city: 'nyc', bar: 'The Eagle NYC', startDate: '2026-09-18T23:00:00Z' }), ['bear-run']);
  assert.deepEqual(derive({ city: 'nyc', bar: 'Club Cumming', startDate: '2026-09-18T23:00:00Z' }), [], 'a bar the run does not name');
  assert.deepEqual(derive({ city: 'nyc', startDate: '2026-09-18T23:00:00Z' }), [], 'no venue, no venues-reach tag');
  assert.deepEqual(derive({ city: 'madrid', bar: 'Eagle', startDate: '2026-12-05T23:00:00Z' }), [], 'no reach → the festival renders, nothing around it is tagged');
  assert.deepEqual(derive({ city: 'sf', startDate: '2026-09-27T20:00:00Z' }), [], 'only bear runs derive bear-run');
  assert.deepEqual(derive({ city: 'ptown' }), [], 'no date, no window');
});

test('bear runs: a destination town implies city reach; a big city implies none; a stated reach overrules the town; keepingEventTags is the keep list', () => {
  const festivals = [
    { key: 'spooky-bear', name: 'Spooky Bear', category: 'bear-run', cityKey: 'ptown', nextDates: { start: '2026-10-29', end: '2026-11-01' } },
    { key: 'urban-bear-nyc', category: 'bear-run', cityKey: 'nyc', nextDates: { start: '2026-09-17', end: '2026-09-20' } },
    { key: 'quiet-run', category: 'bear-run', cityKey: 'sitges', reach: 'none', nextDates: { start: '2026-09-04', end: '2026-09-13' } },
    { key: 'ptown-pride', category: 'pride', cityKey: 'ptown', nextDates: { start: '2026-06-05', end: '2026-06-07' } },
    { key: 'no-city', category: 'bear-run', nextDates: { start: '2026-10-29', end: '2026-11-01' } }
  ];
  const config = { ptown: { destination: true }, sitges: { destination: true }, nyc: {} };
  const shapes = [config, ['ptown', 'sitges'], new Set(['ptown', 'sitges']), { ptown: true, sitges: true }];
  for (const destinations of shapes) {
    assert.equal(EventSchema.isDestinationCity('PTOWN', destinations), true);
    assert.equal(EventSchema.isDestinationCity('nyc', destinations), false);
    const found = EventSchema.findBearRunForEvent({ city: 'ptown', startDate: '2026-10-30T22:00:00Z' }, festivals, { destinations });
    assert.equal(found && found.key, 'spooky-bear');
    assert.deepEqual(EventSchema.deriveFestivalTags({ city: 'ptown', startDate: '2026-10-30T22:00:00Z' }, festivals, { destinations }), ['bear-run']);
    assert.equal(EventSchema.findBearRunForEvent({ city: 'nyc', startDate: '2026-09-18T23:00:00Z' }, festivals, { destinations }), null, 'a big city: not necessarily bear');
    assert.equal(EventSchema.findBearRunForEvent({ city: 'sitges', startDate: '2026-09-05T20:00:00Z' }, festivals, { destinations }), null, 'reach: none overrules the town');
    assert.equal(EventSchema.findBearRunForEvent({ city: 'ptown', startDate: '2026-06-06T20:00:00Z' }, festivals, { destinations }), null, 'a pride is not a bear run');
  }
  assert.equal(EventSchema.isDestinationCity('ptown', null), false);
  assert.equal(EventSchema.isDestinationCity('', config), false);
  assert.equal(EventSchema.findBearRunForEvent({ city: 'ptown', startDate: '2026-10-30T22:00:00Z' }, festivals), null, 'no destinations handed in, no implied reach');

  assert.deepEqual(EventSchema.keepingEventTags('drag, kink, pup, underwear, rubber, diaper'), []);
  assert.deepEqual(EventSchema.keepingEventTags('kink, leather'), ['leather']);
  assert.deepEqual(EventSchema.keepingEventTags('gainer, naked'), ['gainer']);
  assert.deepEqual(EventSchema.keepingEventTags(['bear-crowd', 'drag']), ['bear-crowd']);
  for (const [tag, entry] of Object.entries(EventSchema.EVENT_TAGS)) {
    assert.equal(Boolean(entry.keeps), ['leather', 'gainer', 'bear-crowd', 'bear-run'].includes(tag), `${tag} keeps flag`);
  }
});

test('destination towns: scripts/scraper-cities.js carries exactly the flags js/city-config.js states (generated, never hand-edited)', () => {
  const siteConfig = require('../js/city-config.js');
  const siteCities = siteConfig.CITY_CONFIG || siteConfig;
  const scraperCities = require('./scraper-cities');
  const stated = Object.keys(siteCities).filter(key => siteCities[key] && siteCities[key].destination === true).sort();
  const generated = Object.keys(scraperCities).filter(key => scraperCities[key] && scraperCities[key].destination === true).sort();
  assert.ok(stated.length > 0, 'at least one destination town is stated');
  assert.deepEqual(generated, stated);
});

// ---------------------------------------------------------------------------
// Calendar-provider meeting text is not event text (wave 2026-12-11d, lodge)
// ---------------------------------------------------------------------------

const W1211D_LODGE_FENCE = '-::~:~::~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~:~::~:~::-';

test('meeting block: the export tail, the fenced block and inline copies leave a description; an organiser\'s own link stays', () => {
  const strip = EventSchema.stripCalendarProviderBoilerplate;
  assert.equal(strip('For daddies and younger guys. More info at dadsnladsnyc.com.\n\nJoin with Google Meet: https://meet.google.com/myz-kxus-jag\n\nLearn more about Meet at: https://support.google.com/a/users/answer/9282720'),
    'For daddies and younger guys. More info at dadsnladsnyc.com.');
  const fenced = ['Party text', '', W1211D_LODGE_FENCE, 'Join with Google Meet: https://meet.google.com/abc-defg-hij', 'Or dial: (US) +1 555-555-5555 PIN: 123456789#',
    'More phone numbers: https://tel.meet/abc-defg-hij?pin=1', 'Learn more about Meet at: https://support.google.com/a/users/answer/9282720', '', 'Please do not edit this section.', W1211D_LODGE_FENCE].join('\n');
  assert.equal(strip(fenced), 'Party text');
  assert.equal(strip(fenced, { intactBlocksOnly: true }), 'Party text');
  // Flattened onto one line, colons escaped by the notes format.
  assert.equal(strip('For daddies. Join with Google Meet\\: https\\://meet.google.com/myz-kxus-jag Learn more about Meet at\\: https\\://support.google.com/a/users/answer/9282720'), 'For daddies.');
  // Dial-in lines of the export.
  assert.equal(strip('Tea dance\n\nJoin with Google Meet: https://meet.google.com/abc-defg-hij\nJoin by phone\n(US) +1 402-555-0100 PIN: 987 654 321#\nView more phone numbers: https://tel.meet/abc-defg-hij?pin=1&hs=7'), 'Tea dance');
  // Not the provider's shape: untouched, byte for byte.
  for (const own of ['We\'ll connect with ZOOM, using this link:\nhttps://zoom.us/j/332432165\nDoors: 9pm', 'Meet the bears at the bar.\n\nTickets: https://example.com/t', '____________________\n\nATTENTION!', '']) {
    assert.equal(strip(own), own);
  }
  assert.equal(strip(null), null);
  // Loose lines survive the intact-only reading (a comparison must still see them).
  const loose = 'bar: X\nJoin with Google Meet: https://meet.google.com/abc-defg-hij';
  assert.equal(strip(loose, { intactBlocksOnly: true }), loose);
});

test('meeting block: saved notes that stored the block as key: value lines parse to the event\'s own fields only', () => {
  const notes = ['description: For daddies and younger guys. More info at dadsnladsnyc.com.', 'address: 232 W 37th St 2nd fl, New York, NY 10018, USA', 'bearSource: keyword',
    'Join with Google Meet: https://meet.google.com/fhz-eetn-vno',
    'The Google Meet link was automatically updated to keep the meeting private and secure. Learn more about Google Meet meeting codes at: ',
    'https: //support.google.com/calendar?p=meeting_code_reuse', 'Please do not edit this section.',
    W1211D_LODGE_FENCE.replace(/:/g, '\\:'),
    'Learn more about Meet at: https://support.google.com/a/users/answer/9282720', 'pinSource: geocoded-exact'].join('\n');
  const fields = EventSchema.parseNotesIntoFields(notes);
  assert.deepEqual(Object.keys(fields).sort(), ['address', 'bearSource', 'description', 'pinSource']);
  assert.equal(fields.description, 'For daddies and younger guys. More info at dadsnladsnyc.com.');
  assert.equal(fields.bearSource, 'keyword');
});

// ---------------------------------------------------------------------------
// The city page's venue rule (js/calendar-core.js describeVenue) and what the
// loader draws from it: curated names, venue notes, the bar's icon as a
// fallback and the neutral letter chip.
// ---------------------------------------------------------------------------

function w1211dSiteCalendarCore() {
  const noop = () => {};
  globalThis.logger = globalThis.logger || {
    componentInit: noop, componentLoad: noop, componentError: noop,
    apiCall: noop, debug: noop, info: noop, warn: noop, time: noop, timeEnd: noop
  };
  const CalendarCore = require('../js/calendar-core.js');
  return new CalendarCore();
}

const W1211D_SITE_NYC_CONFIG = { name: 'New York', aliases: ['new-york'], patterns: ['new york', 'nyc', 'manhattan', 'brooklyn', 'queens', 'bronx'] };
const W1211D_SITE_NYC_BARS = [
  { name: 'Rockbar', website: 'https://www.rockbarnyc.com', faviconBg: '#030303', faviconPlate: '#000000', palette: '#030303:90:0 #ffffff:10:0', accent: '#030303' },
  { name: 'Eagle NYC', website: 'http://eagle-ny.com' },
  { name: 'Nowhere Bar' },
  { name: "Ty's" },
  { name: 'Bareburger' },
  { name: "Bareburger Hell's Kitchen" },
  { name: 'The Stonewall Inn', website: 'https://thestonewallinnnyc.com' }
];

test('describeVenue: two spellings of one curated bar are one venue under the curated name', () => {
  const core = w1211dSiteCalendarCore();
  const at = bar => core.describeVenue({ bar, coordinates: { lat: 40.7, lng: -74 } }, W1211D_SITE_NYC_BARS, 'nyc', W1211D_SITE_NYC_CONFIG);
  for (const spelling of ['Rockbar', 'Rockbar NYC', 'ROCKBAR NYC', 'rockbar ', 'The Rockbar']) {
    const venue = at(spelling);
    assert.equal(venue.kind, 'bar', spelling);
    assert.equal(venue.label, 'Rockbar', spelling);
    assert.equal(venue.key, 'bar:rockbar', spelling);
  }
  assert.equal(at('Nowhere').label, 'Nowhere Bar', 'one venue word dropped, exactly one bar answers');
  assert.equal(at('Nowhere Bar').key, at('Nowhere').key);
  assert.equal(at('The Eagle').label, 'Eagle NYC', "the city's own name set aside");
  assert.equal(at('Eagle NYC ').label, 'Eagle NYC', 'a trailing space is not a different venue');
  assert.equal(at('Stonewall Inn').label, 'The Stonewall Inn');

  // Never folded: a name no curated bar answers to, and a bare name two bars share.
  assert.equal(at('Somewhere Else').kind, 'place');
  assert.equal(at('Somewhere Else').label, 'Somewhere Else');
  assert.equal(at('Bareburger').label, 'Bareburger', 'the whole-name rung wins');
  const two = core.describeVenue({ bar: 'Eagle' }, [{ name: 'Eagle NYC' }, { name: 'The Eagle Brooklyn' }], 'nyc', W1211D_SITE_NYC_CONFIG);
  assert.equal(two.kind, 'place', 'two curated bars share the bare name: neither');
  assert.equal(two.label, 'Eagle');
  // No bars data: every label as written.
  assert.equal(core.describeVenue({ bar: 'Rockbar NYC' }, null, 'nyc', W1211D_SITE_NYC_CONFIG).label, 'Rockbar NYC');
  assert.equal(core.describeVenue({ bar: 'Rockbar NYC' }, [], 'nyc', W1211D_SITE_NYC_CONFIG).label, 'Rockbar NYC');
});

test('describeVenue: a venue with no pin, no curated bar and the shape of a sentence is a note, by shape alone', () => {
  const core = w1211dSiteCalendarCore();
  const of = (bar, coordinates) => core.describeVenue({ bar, coordinates }, W1211D_SITE_NYC_BARS, 'nyc', W1211D_SITE_NYC_CONFIG);
  for (const sentence of ['Check instagram for this week’s location.', 'Check instagram for this week\'s location', 'DM us for the address!', 'location announced the day before', 'Somewhere in midtown, we will post it Friday.']) {
    assert.equal(of(sentence).kind, 'note', sentence);
    assert.equal(of(sentence).label, sentence);
    assert.equal(of(sentence).key, '', 'a note is never a venue to group by');
  }
  // With a pin it is a place whatever it says.
  assert.equal(of('Check instagram for this week’s location.', { lat: 40.7, lng: -74 }).kind, 'place');
  // Names stay names: short, capitalised, name-plus-address, other scripts.
  for (const name of ['TBA', 'Online/Virtual', 'WAREHOUSE', 'Oslo Bar & Bowling, Torggata 16, 0181 Oslo, Norge', 'Workshow — 173 rue Saint-Martin, 75003',
    'The Yard at 9 Bob Note', 'The Pier by Hotel Delfin', 'Seattle Men in Leather', '烏托邦 Utopia Taipei', 'Bar Inc. of 5th St.', 'Harrison & 11th Streets', 'Virgin Voyages Brilliant Lady']) {
    assert.equal(of(name).kind, 'place', name);
    assert.equal(of(name).label, name);
  }
  assert.equal(of('').kind, 'none');
  assert.equal(of('', { lat: 40.7, lng: -74 }).label, 'Location');
});

test('describeVenue mirrors the scraper: every published venue value resolves to the same curated bar as SharedCore.resolveCuratedBarOfName', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const core = w1211dSiteCalendarCore();
  const { SharedCore } = require('./shared-core');
  const siteConfig = require('../js/city-config.js');
  const siteCities = siteConfig.CITY_CONFIG || siteConfig;
  const scraperCities = require('./scraper-cities');
  const root = path.join(__dirname, '..', 'data');
  const bars = {};
  for (const file of fs.readdirSync(path.join(root, 'bars')).filter(name => name.endsWith('.json'))) {
    const parsed = JSON.parse(fs.readFileSync(path.join(root, 'bars', file), 'utf8'));
    if (Array.isArray(parsed)) bars[file.replace(/\.json$/, '')] = parsed;
  }
  const scraper = new SharedCore(scraperCities, { eventSchema: EventSchema, bars });
  const quiet = console.log;
  console.log = () => {};
  let checked = 0;
  let curated = 0;
  try {
    for (const city of Object.keys(bars)) {
      const values = new Set(bars[city].map(bar => bar && bar.name).filter(Boolean));
      // Fixed spellings that exercise every rung, in every city that has bars.
      bars[city].forEach(bar => {
        if (!bar || typeof bar.name !== 'string') return;
        values.add(`The ${bar.name}`);
        values.add(`${bar.name} ${(siteCities[city] && siteCities[city].name) || city}`);
        values.add(bar.name.toUpperCase());
        values.add(`${bar.name} Bar`);
        values.add(bar.name.replace(/\s+(bar|club|lounge|pub)$/i, ''));
      });
      let calendar = null;
      try { calendar = JSON.parse(fs.readFileSync(path.join(root, 'calendars', `${city}.json`), 'utf8')); } catch (error) { calendar = null; }
      ((calendar && calendar.events) || []).forEach(event => { if (event && typeof event.bar === 'string' && event.bar.trim()) values.add(event.bar); });
      for (const value of values) {
        if (SharedCore.isPlaceholderVenueText(value)) continue;   // the scraper refuses these before the name rungs
        const theirs = scraper.resolveCuratedBarOfName(value, city);
        const ours = core.resolveCuratedBar(value, bars[city], city, siteCities[city]);
        assert.equal(ours ? ours.name : null, theirs ? theirs.name : null, `${city}: "${value}"`);
        checked++;
        if (ours) curated++;
      }
    }
  } finally {
    console.log = quiet;
  }
  assert.ok(checked > 500, `values compared: ${checked}`);
  assert.ok(curated > 200, `curated answers compared: ${curated}`);
});

let w1211dSiteLoaderClass = null;
function w1211dSiteLoader(cityBars) {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  if (!w1211dSiteLoaderClass) {
    const noop = () => {};
    const context = {
      console,
      window: {},
      document: { addEventListener: noop },
      navigator: {},
      logger: new Proxy({}, { get: () => noop }),
      setTimeout,
      clearTimeout,
      URL,
      performance,
      module: { exports: {} }
    };
    context.globalThis = context;
    vm.createContext(context);
    ['filename-utils.js', 'calendar-core.js', 'event-schema.js', 'dynamic-calendar-loader.js'].forEach(file => {
      context.module = file === 'filename-utils.js' ? undefined : { exports: {} };
      vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'js', file), 'utf8'), context, { filename: file });
    });
    w1211dSiteLoaderClass = context.window.DynamicCalendarLoader;
    assert.equal(typeof context.window.FilenameUtils.convertWebsiteUrlToFaviconPath, 'function', 'FilenameUtils loaded for the page');
    assert.equal(typeof context.window.chunkyCardIconFailed, 'function', 'the failed-icon handler is published for the inline onerror');
    w1211dSiteLoaderClass.w1211dSiteIconFailed = context.window.chunkyCardIconFailed;
  }
  // Prototype-only instance with just the state the venue and icon paths read.
  const loader = Object.create(w1211dSiteLoaderClass.prototype);
  loader.currentCity = 'nyc';
  loader.currentCityConfig = W1211D_SITE_NYC_CONFIG;
  loader.dataSource = 'cached';
  loader.cityBarsByCity = new Map(cityBars ? [['nyc', cityBars]] : []);
  loader.venueInfoCache = new WeakMap();
  loader.venueLogged = new Set();
  loader.eventColorsByCity = new Map([['nyc', new Map()]]);
  loader.eventColorsRequests = new Map();
  return loader;
}

test('city page venue row: curated name for a drifted spelling, a note without pin or map link, a place as written', () => {
  const loader = w1211dSiteLoader(W1211D_SITE_NYC_BARS);
  const drifted = loader.generateAuroraVenueRow({ bar: 'Rockbar NYC', coordinates: { lat: 40.73, lng: -74.01 } });
  assert.match(drifted, />Rockbar<\/a>/, 'the curated name is the label');
  assert.match(drifted, /class="map-link"/, 'a pinned bar keeps its directions link');
  assert.doesNotMatch(drifted, /Rockbar NYC/);

  const note = loader.generateAuroraVenueRow({ bar: 'Check instagram for this week’s location.' });
  assert.match(note, /ec-venue-note/);
  assert.match(note, /Check instagram for this week’s location\./, 'the whole sentence, never cut');
  assert.doesNotMatch(note, /map-link|href=/, 'no link to nowhere');
  assert.doesNotMatch(note, new RegExp('M8 16s6-5.686'), 'not the map pin glyph');

  const place = loader.generateAuroraVenueRow({ bar: 'WAREHOUSE' });
  assert.match(place, />WAREHOUSE</);
  assert.doesNotMatch(place, /ec-venue-note|href=/);
  assert.equal(loader.generateAuroraVenueRow({}), '', 'no venue, no row');

  // Tooltips and the hidden venue text follow the same answer.
  assert.equal(loader.pillTooltip({ name: 'Bear Happy Hour', bar: 'Check instagram for this week’s location.', time: '5PM-9PM' }),
    'Bear Happy Hour (Check instagram for this week’s location.) - 5PM-9PM');
  assert.equal(loader.pillTooltip({ name: 'UNDERBEAR "BAD" SANTA', bar: 'Rockbar NYC', time: '10PM-2AM' }),
    'UNDERBEAR &quot;BAD&quot; SANTA at Rockbar - 10PM-2AM', 'curated name, and a quote can no longer end the attribute');
  assert.equal(loader.venueNameForDisplay({ bar: 'Nowhere' }), 'Nowhere Bar');
  assert.equal(loader.venueNameForDisplay({ bar: 'Check instagram for this week’s location.' }), '', 'a note is not a venue name');

  // A stale calendar-core beside this loader (js is served with a cache TTL):
  // yesterday's labels, never a thrown error.
  const stale = w1211dSiteLoader(W1211D_SITE_NYC_BARS);
  stale.describeVenue = undefined;
  assert.match(stale.generateAuroraVenueRow({ bar: 'Rockbar NYC', coordinates: { lat: 40.73, lng: -74.01 } }), />Rockbar NYC<\/a>/);
  assert.equal(stale.getEventIcon({ name: 'BEAST', bar: 'Rockbar' }), null);

  // Without bars data the page shows what the calendar says, as before.
  const bare = w1211dSiteLoader(null);
  assert.match(bare.generateAuroraVenueRow({ bar: 'Rockbar NYC', coordinates: { lat: 40.73, lng: -74.01 } }), />Rockbar NYC<\/a>/);
  assert.match(bare.generateAuroraVenueRow({ bar: 'Check instagram for this week’s location.' }), /ec-venue-note/, 'the note needs no bars data');
});

test('city page pictures: own icon, then the curated bar\'s icon and colours, then the letter chip only on a card with no picture', () => {
  const loader = w1211dSiteLoader(W1211D_SITE_NYC_BARS);
  const own = loader.getEventIcon({ name: 'Bears Are Animals', bar: 'Rockbar', website: 'https://animal.nyc' });
  assert.equal(own.from, 'event');
  assert.match(own.url, /^\/img\/favicons\/favicon-animal\.nyc/);

  const borrowed = loader.getEventIcon({ name: 'BEAST', bar: 'ROCKBAR NYC', instagram: 'https://instagram.com/x' });
  assert.equal(borrowed.from, 'bar');
  assert.match(borrowed.url, /^\/img\/favicons\/favicon-rockbarnyc\.com/);
  // A ticketing page is not the event's identity: the bar's icon stands in.
  assert.equal(loader.getEventIcon({ name: 'GORDITOS', bar: 'Rockbar', website: 'https://www.eventbrite.com/e/1' }).from, 'bar');
  assert.equal(loader.getFaviconPlateForEvent({ slug: 'beast', name: 'BEAST', bar: 'Rockbar' }), '#000000', "the bar's plate behind the bar's icon");
  assert.ok(loader.getAuroraColorsForEvent({ slug: 'beast', name: 'BEAST', bar: 'Rockbar' }), "the bar's colours when the event has none");

  assert.equal(loader.getEventIcon({ name: 'Fursdays', bar: "Ty's" }), null, 'a curated bar with no website has no icon to lend');
  assert.equal(loader.getEventIcon({ name: 'Pop-up', bar: 'Somewhere Else' }), null);
  assert.equal(loader.getAuroraColorsForEvent({ slug: 'popup', name: 'Pop-up', bar: 'Somewhere Else' }), null);

  const tile = loader.generateAuroraFaviconHtml({ name: 'BEAST', bar: 'Rockbar' }, true);
  assert.match(tile, /<span class="ec-fav"><img src="\/img\/favicons\/favicon-rockbarnyc\.com/);
  const tileNoFlyer = loader.generateAuroraFaviconHtml({ name: 'BEAST', bar: 'Rockbar' }, false);
  assert.match(tileNoFlyer, /data-letter="B"/, 'a failed icon on a picture-less card falls back to the chip');
  assert.equal(loader.generateAuroraFaviconHtml({ name: 'Fursdays', bar: "Ty's" }, true), '', 'a card with a flyer needs no chip');
  assert.equal(loader.generateAuroraFaviconHtml({ name: '🐻 fursdays', bar: "Ty's" }, false), '<span class="ec-fav ec-fav-blank" aria-hidden="true">F</span>');
  assert.equal(loader.generateAuroraFaviconHtml({ name: '🐻🍺', bar: "Ty's" }, false), '', 'nothing to letter, nothing drawn');

  // The inline onerror handler: chip when the card has no picture, gone otherwise.
  const failed = w1211dSiteLoaderClass.w1211dSiteIconFailed;
  const tileOf = letter => {
    const state = { removed: false, classes: [], text: null, attrs: { 'data-letter': letter } };
    const node = {
      getAttribute: name => state.attrs[name] || null,
      removeAttribute: name => { delete state.attrs[name]; },
      remove: () => { state.removed = true; },
      classList: { add: name => state.classes.push(name) }
    };
    Object.defineProperty(node, 'textContent', { set: value => { state.text = value; } });
    return { node, state };
  };
  const withLetter = tileOf('B');
  failed({ parentNode: withLetter.node });
  assert.deepEqual([withLetter.state.removed, withLetter.state.classes, withLetter.state.text], [false, ['ec-fav-blank'], 'B']);
  const withFlyer = tileOf('');
  failed({ parentNode: withFlyer.node });
  assert.equal(withFlyer.state.removed, true);
});

test('grid settle: the late scroll event of the page\'s own placement is not a swipe; a real scroll is, even back onto the same pixel', async () => {
  const loader = w1211dSiteLoader(null);
  const listeners = {};
  const grid = { dataset: {}, scrollTop: 0, scrollLeft: 0, addEventListener: (name, fn) => { listeners[name] = fn; } };
  let settles = 0;
  loader.onGridSettle = () => { settles++; };
  loader.suppressGridScrollUntil = 0;
  loader.gridScrollTimer = 0;
  loader.armGridScroll(grid);
  const settleWindow = () => new Promise(resolve => setTimeout(resolve, 220));

  // The page placed the strip at 1276 and its scroll event arrives after the suppression window.
  grid.scrollTop = 1276;
  loader.gridPlacedAt = { top: 1276, left: 0 };
  listeners.scroll();
  listeners.scroll();
  await settleWindow();
  assert.equal(settles, 0, 'still where it was placed: nobody scrolled');

  // A person scrolls away: settles, and the placement is spent.
  grid.scrollTop = 3876;
  listeners.scroll();
  await settleWindow();
  assert.equal(settles, 1);
  assert.equal(loader.gridPlacedAt, null);

  // …and back onto the very same pixel: still a real scroll.
  grid.scrollTop = 1276;
  listeners.scroll();
  await settleWindow();
  assert.equal(settles, 2);

  // Inside the suppression window nothing is scheduled, as before.
  loader.suppressGridScrollUntil = performance.now() + 5000;
  grid.scrollTop = 9000;
  listeners.scroll();
  await settleWindow();
  assert.equal(settles, 2);
});
