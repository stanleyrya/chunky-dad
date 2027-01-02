// ============================================================================
// EVENT NORMALIZERS - PURE JAVASCRIPT DATA CLEANING
// ============================================================================
// ⚠️  AI ASSISTANT WARNING: This file contains PURE JavaScript data normalization
//
// 🚨 CRITICAL RESTRICTIONS - NEVER ADD THESE TO THIS FILE:
// ❌ NO environment detection (typeof importModule, typeof window)
// ❌ NO Scriptable APIs (Request, Calendar, FileManager, Alert)
// ❌ NO DOM APIs (DOMParser, document, window, fetch)
// ❌ NO HTTP requests without using the provided httpAdapter
// ❌ NO calendar operations
//
// ✅ THIS FILE SHOULD ONLY CONTAIN:
// ✅ Pure JavaScript functions that transform and clean event objects
// ✅ Location enhancement and standardisation
// ✅ Google Maps URL generation
// ✅ Field sanitisation
//
// 📖 READ scripts/README.md BEFORE EDITING - Contains full architecture rules
// ============================================================================

// Provenance for a field COPIED from a curated bar record (data/bars): the
// value describes the VENUE, not this event. `_curatedVenueFields` maps the
// filled field name to the curated bar's name; the calendar merge reads it
// (SharedCore.scrapedContactValueIsVenues) so a venue's handle/link fills a
// blank calendar field and never replaces what the event already says about
// itself. Underscore field: never serialized into notes, never merged as a
// field of its own. Pure and additive — it records, it never chooses.
function markCuratedVenueField(event, fieldName, curatedBar) {
    if (!event || typeof event !== 'object' || !fieldName) return;
    if (!event._curatedVenueFields || typeof event._curatedVenueFields !== 'object') {
        event._curatedVenueFields = {};
    }
    const barName = curatedBar && typeof curatedBar.name === 'string' && curatedBar.name.trim()
        ? curatedBar.name.trim()
        : 'curated bar';
    event._curatedVenueFields[fieldName] = barName;
}

class NormalizerPipeline {
    constructor(core) {
        this.core = core;
        this.normalizers = [
            new BasicDataNormalizer(),
            new LocationNormalizer(),
            new BarDataNormalizer(),
            new OpenStreetMapNormalizer()
        ];
    }

    // Allows setting core after initialization, useful when there's a circular dependency
    setCore(core) {
        this.core = core;
        for (const normalizer of this.normalizers) {
            normalizer.core = core;
        }
    }

    // `options` is the per-run context bag (geocodeVerification, parserCity …);
    // every normalizer receives it, and the ones that do not need it ignore
    // the extra argument.
    normalizeEvent(event, options = {}) {
        if (!event) return event;
        let normalized = { ...event };
        for (const normalizer of this.normalizers) {
            normalized = normalizer.normalize(normalized, options);
        }
        return normalized;
    }

    normalizeEvents(events, options = {}) {
        if (!Array.isArray(events)) return [];
        return events.map(event => this.normalizeEvent(event, options));
    }

    async normalizeEventAsync(event, httpAdapter, options = {}) {
        if (!event) return event;
        let normalized = { ...event };
        for (const normalizer of this.normalizers) {
            normalized = normalizer.normalize(normalized, options);
            if (typeof normalizer.normalizeAsync === 'function') {
                normalized = await normalizer.normalizeAsync(normalized, httpAdapter, options);
            }
        }
        return normalized;
    }

    async normalizeEventsAsync(events, httpAdapter, options = {}) {
        if (!Array.isArray(events)) return [];
        const normalizedEvents = [];
        for (const event of events) {
            normalizedEvents.push(await this.normalizeEventAsync(event, httpAdapter, options));
        }
        return normalizedEvents;
    }
}

class BaseNormalizer {
    constructor(core) {
        this.core = core;
    }

    // Diacritic-folded lowercase view of city-ish text ("Montréal" →
    // "montreal") so accented extractions match the unaccented city config
    // patterns (run 20260727-145617). Canonical implementation lives in
    // SharedCore.foldDiacritics; the inline fallback keeps normalizers pure
    // when constructed without a core (keep the transform in sync).
    foldDiacritics(value) {
        if (this.core && typeof this.core.foldDiacritics === 'function') {
            return this.core.foldDiacritics(value);
        }
        return String(value || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .trim();
    }

    // Word-boundary containment for city-config patterns. THE bug this closes:
    // the title/venue loops in extractCityFromEvent used raw String.includes,
    // so 'TRANSFERABLE'.toLowerCase().includes('sf') === true and a Puerto
    // Vallarta party titled "DOG TAGS ARE NON REFUNDABLE OR TRANSFERABLE"
    // shipped to the sf calendar — and got its wall-clock times re-anchored to
    // America/Los_Angeles on the way out (run 20260804).
    //
    // Deliberately NOT a RegExp: the pattern list carries punctuation
    // ("p.v.", "downtown l.a.", "d>u>r>o") that a naive RegExp treats as
    // metacharacters — the pre-existing `\b${pattern}\b` shape in
    // extractCityFromAddress/extractCityFromText both mis-escaped those dots
    // AND structurally could not match a pattern that ENDS in punctuation
    // (\b after "." demands a following word character, so "…, P.V." never
    // matched "p.v."). An index scan with explicit neighbor checks handles
    // both, with no escaping to get wrong.
    //
    // Both sides must already be diacritic-folded by the caller (foldDiacritics
    // → lowercase, accents stripped) so "Montréal" still matches "montreal".
    // Internal whitespace is collapsed on both sides, preserving the `\s+`
    // tolerance the old regex had for multi-word patterns like
    // "puerto vallarta" split across a line break.
    //
    // A SHORT ALIAS INSIDE A LONGER PLACE NAME IS NOT THE ALIAS (2026-11-09,
    // whereto.party: "Ho Chi Minh City" carries the word "chi", an alias of
    // another city — whole-word clean, so the boundary check passes — and a
    // Saigon night was filed under that city and its clock). In PLACE-SHAPED
    // text (an address, a city field: options.placeName) the words around a
    // token are the rest of a name, so an alias of three letters or fewer
    // with a name word joined on BOTH sides (space or hyphen, no comma
    // between) is a syllable of that longer name, never the abbreviation
    // (placeTextHoldsShortAliasOnlyInsideNames; options.rawText is the same
    // text before folding, whose capitals tell an abbreviation apart).
    // Free text (titles) is not asked: there the neighbours are just words
    // ("FURBALL NYC PRIDE").
    matchesCityPattern(foldedText, foldedPattern, options = {}) {
        const text = String(foldedText || '').replace(/\s+/g, ' ');
        const pattern = String(foldedPattern || '').replace(/\s+/g, ' ').trim();
        if (!text || !pattern) return false;
        if (options && options.placeName
            && this.placeTextHoldsShortAliasOnlyInsideNames(options.rawText || text, pattern)) return false;

        const isWordChar = (character) => character >= 'a' && character <= 'z'
            || character >= '0' && character <= '9';

        // A boundary is only required on a side where the PATTERN itself ends
        // in a word character; "p.v." needs no boundary after its trailing dot.
        const needsLeadingBoundary = isWordChar(pattern[0]);
        const needsTrailingBoundary = isWordChar(pattern[pattern.length - 1]);

        let index = text.indexOf(pattern);
        while (index !== -1) {
            const before = index > 0 ? text[index - 1] : '';
            const afterIndex = index + pattern.length;
            const after = afterIndex < text.length ? text[afterIndex] : '';
            const leadingOk = !needsLeadingBoundary || !before || !isWordChar(before);
            const trailingOk = !needsTrailingBoundary || !after || !isWordChar(after);
            if (leadingOk && trailingOk) return true;
            index = text.indexOf(pattern, index + 1);
        }
        return false;
    }

    // Does this PLACE text spell the short alias only as a syllable of a
    // longer name? True when every whole-token occurrence has a name word
    // joined on BOTH sides (space or hyphen, no comma between) — "Ho Chi
    // Minh City" — and is not written as an abbreviation: capitals inside
    // mixed-case text ("398 12th St SF CA") are how an abbreviation is
    // written, a title-cased "Chi" is how a syllable is. Text all in one
    // case says nothing by its letters, so there the neighbours decide.
    // False when the alias is not short, is absent, or stands once.
    placeTextHoldsShortAliasOnlyInsideNames(rawText, foldedAlias) {
        const alias = String(foldedAlias || '');
        if (!/^[a-z]{1,3}$/.test(alias)) return false;
        const cased = String(rawText || '')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/\s+/g, ' ')
            .trim();
        if (!cased) return false;
        const mixedCase = /\p{Ll}/u.test(cased) && /\p{Lu}/u.test(cased);
        const finder = new RegExp(`(^|[^\\p{L}\\p{N}])(${alias})(?![\\p{L}\\p{N}])`, 'giu');
        let found = 0;
        let match = finder.exec(cased);
        while (match) {
            const start = match.index + match[1].length;
            const end = start + match[2].length;
            const token = match[2];
            const writtenAsAbbreviation = mixedCase && token === token.toUpperCase();
            const insideName = /\p{L}[ -]+$/u.test(cased.slice(0, start)) && /^[ -]+\p{L}/u.test(cased.slice(end));
            if (writtenAsAbbreviation || !insideName) return false;
            found += 1;
            finder.lastIndex = end;
            match = finder.exec(cased);
        }
        return found > 0;
    }

    // First configured city whose patterns match the given text, word-boundary
    // aware (see matchesCityPattern). Folds the text once and each pattern
    // once. Null when nothing matches; callers decide what that means.
    matchCityInText(text) {
        if (!this.core || !this.core.cityMappings) return null;
        const folded = this.foldDiacritics(text);
        if (!folded) return null;
        for (const [patterns, city] of Object.entries(this.core.cityMappings)) {
            for (const pattern of patterns.split('|')) {
                if (this.matchesCityPattern(folded, this.foldDiacritics(pattern))) {
                    return city;
                }
            }
        }
        return null;
    }

    // Coordinate-pair check kept local so the normalizers stay platform-pure
    // (mirrors SharedCore.isCoordinatePair: two finite floats, lat within ±90,
    // lng within ±180). On the base class because both the page-provenance
    // stamp and the maps-link pin rung need it.
    isCoordinatePairString(value) {
        if (typeof value !== 'string') return false;
        const match = value.trim().match(/^(-?\d{1,3}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)$/);
        if (!match) return false;
        const lat = Number(match[1]);
        const lng = Number(match[2]);
        return Number.isFinite(lat) && Number.isFinite(lng)
            && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
    }

    // CURATED-ADDRESS PIN HANDOFF (run 20260803-091019: the corpus's ONE
    // curated bar carrying an `address` with no `coordinates` — "The Yard at 9
    // Bob Note", 270 Meserole St — could never contribute a pin, so every
    // event matched to it shipped with no `location` at all, and the
    // sibling-venue tie-breaks that rank claimants by "carries curated
    // coordinates" could never rank it either).
    //
    // A curated address is the owner's own record of where the venue IS —
    // fully place-anchored (street, city, state, postal code), not a bare
    // street line lifted off a flyer — so asking a geocoder about it is safe
    // in exactly the way the unanchored scraped line #1619 removed was not.
    // The geocode itself is async and belongs to OpenStreetMapNormalizer, so
    // the sync curated rungs only HAND THE ADDRESS OVER on an underscore field
    // (metadata — systematically excluded from notes/merge serialization);
    // geocodeCuratedBarAddress is its sole consumer.
    //
    // Fail closed on every axis: only a curated bar with a non-empty address
    // and NO usable curated coordinate pair qualifies, only while the event is
    // still unpinned, and what is handed over is ALWAYS the curated address —
    // never the event's own scraped one.
    // Returns true when the handoff was stamped.
    markCuratedAddressForGeocode(event, curatedBar) {
        if (!event || !curatedBar || typeof curatedBar !== 'object') return false;
        if (typeof event.location === 'string' && event.location.trim()) return false;
        const curatedAddress = typeof curatedBar.address === 'string' ? curatedBar.address.trim() : '';
        if (!curatedAddress) return false;
        const curatedPin = typeof curatedBar.coordinates === 'string' ? curatedBar.coordinates.trim() : '';
        if (this.isCoordinatePairString(curatedPin)) return false;
        if (event._curatedPinAddress === curatedAddress) return false;
        const curatedName = typeof curatedBar.name === 'string' ? curatedBar.name.trim() : '';
        event._curatedPinAddress = curatedAddress;
        event._curatedPinBar = curatedName;
        console.log(`🗺️ CURATED PIN: curated bar "${curatedName || 'unnamed'}" has an address but no coordinates — handing "${curatedAddress}" to the geocode rung for "${event.title || 'unknown'}"`);
        return true;
    }

    normalize(event) {
        return event;
    }
}

class BasicDataNormalizer extends BaseNormalizer {
    normalize(event) {
        // Stamp page-provenance defaults BEFORE any bar match or geocoding runs
        // (BasicDataNormalizer is first in the pipeline, ahead of BarData and
        // OSM in both the sync and async paths). Coordinates/address that
        // arrived on the event from the parser (JSON-LD/page text) are
        // provenance 'page'; the later writers OVERWRITE the source only when
        // THEY set/replace the value (bar→curated, geocode→geocoded-*,
        // reverse→inferred). Pure and idempotent — only stamps an unset source
        // when the corresponding value is present.
        event = this.stampPageProvenanceDefaults(event);

        // Recurring-series stamp: a non-empty recurrenceRule (AI-extracted
        // RRULE) marks this event as a series definition. Series are
        // display+export only — the calendar-write path withholds _recurring
        // events (owner imports the ICS instead; the scraper never writes
        // recurring series). Pure and idempotent.
        if (typeof event.recurrenceRule === 'string' && event.recurrenceRule.trim() !== '') {
            event._recurring = true;
        }

        if (!this.core) return event;
        // url and website are ONE field — fold the alias into the canonical
        // `website` and drop `url` (it never exists post-normalization)
        event = this.canonicalizeIdentityLink(event);

        // Cover shape gate: prose never ships as a cover (see dropProseCover).
        event = this.dropProseCover(event);

        // An address says each of its lines once (see collapseRepeatedAddressLines).
        event = this.collapseRepeatedAddressLines(event);

        // Normalize basic text fields
        return this.core.normalizeEventTextFields(event);
    }

    // Cover is the ONE money field, and non-price prose kept shipping in it
    // (run 20260811-133948, Bearracuda: cover "21+" — the flyer's AGE
    // RESTRICTION — plus "ADV. TICKETS", "ADV. TIX AT BEARRACUDA.COM",
    // "SUPER EARLY tix available"; the cover-not-a-price sanity flag fired
    // but flags never rewrite). At normalization time — before the record is
    // final — a cover whose shape classifies as 'prose' (neither a price nor
    // a free-admission phrase, SharedCore.classifyCoverShape) is dropped
    // with a log line. One carve-out: bare numeric amounts/ranges ("10",
    // "15-20", "12.50") are prices whose currency marker the flyer omitted —
    // the classifier calls them prose (no currency symbol/ISO code), but
    // they survive. The getEventSanityFlags flag itself is untouched: it
    // still covers every path that does not run this pipeline. Platform-pure
    // (classifyCoverShape is pure); no core → fail open, change nothing.
    dropProseCover(event) {
        if (!event || typeof event !== 'object') return event;
        if (!this.core || typeof this.core.classifyCoverShape !== 'function') return event;
        const coverText = typeof event.cover === 'string' ? event.cover.trim() : '';
        if (!coverText) return event;
        if (this.core.classifyCoverShape(coverText) !== 'prose') return event;
        if (/^\d{1,4}(?:[.,]\d{1,2})?(?:\s*[-–—/]\s*\d{1,4}(?:[.,]\d{1,2})?)?$/.test(coverText)) return event;
        console.log(`🧹 NORMALIZE: dropped cover "${coverText}" for "${event.title || 'unknown'}" — neither a price nor a free-admission phrase (age restrictions and ticket-availability prose are not a cover)`);
        delete event.cover;
        return event;
    }

    // A feed that publishes the street line and the locality as separate
    // fields, where the street line already ends in the locality, comes out
    // saying it twice: dice.fm's SPOOKMINCE, run 20260929-091555 — "118
    // Curtain Rd, London EC2A 3AY, London EC2A 3AY" — and the doubled form
    // then returns 0 geocode results for its first two query variants.
    // A comma segment that repeats an earlier one word for word AND carries
    // a digit (a street line, a postcode line) is dropped; the first stays.
    // Digit-free repeats are left alone: "New York, New York" is a city and
    // a state. The rule itself lives in SharedCore.collapseRepeatedAddressLines
    // (the address merge uses it too).
    collapseRepeatedAddressLines(event) {
        if (!event || typeof event !== 'object' || typeof event.address !== 'string') return event;
        if (!this.core || typeof this.core.collapseRepeatedAddressLines !== 'function') return event;
        const collapsed = this.core.collapseRepeatedAddressLines(event.address);
        if (collapsed === event.address) return event;
        console.log(`🧹 NORMALIZE: address "${event.address}" → "${collapsed}" for "${event.title || 'unknown'}" — a line said twice is said once`);
        event.address = collapsed;
        return event;
    }

    stampPageProvenanceDefaults(event) {
        if (!event || typeof event !== 'object') return event;
        if (!event.pinSource && this.isCoordinatePairString(event.location)) {
            event.pinSource = 'page';
        }
        if (!event.addressSource && typeof event.address === 'string' && event.address.trim().length > 0) {
            event.addressSource = 'page';
        }
        return event;
    }

    // url and website are ONE field (aliases; canonical `website`, written as
    // `website:` in calendar notes). The old bidirectional sync MINTED a
    // `url` copy of every website, and that phantom twin resurfaced across
    // every seam downstream (merge candidates, comparison rows, notes
    // exclusions) — the website/url duplication debacle. Canonical form now:
    // fold `url` into an empty `website`, then delete `url` so it ceases to
    // exist as a distinct stored value the moment an event is normalized.
    // Platform-link ROUTING (dice/eventbrite/social links offered as website)
    // happens later in SharedCore.canonicalizeIdentityLinks — after dedup,
    // which needs the raw scraped link for same-event URL identity.
    canonicalizeIdentityLink(event) {
        if (!event || typeof event !== 'object') {
            return event;
        }

        const hasUrl = typeof event.url === 'string' && event.url.trim().length > 0;
        const hasWebsite = typeof event.website === 'string' && event.website.trim().length > 0;

        if (!hasWebsite && hasUrl) {
            event.website = event.url;
        }
        if ('url' in event) {
            delete event.url;
        }

        return event;
    }
}

class BarDataNormalizer extends BaseNormalizer {
    // A bar name that is a curated bar's own website host ("hereticatlanta"
    // for The Heretic at hereticatlanta.com): a venue site's pages are read
    // with the domain as the venue often enough, and no other rung
    // canonicalizes that spelling, so the same night read off two of the
    // site's pages carried two bar names and never folded (run
    // 20261017-054812: "Nightshift w/ Phox…" at "hereticatlanta" beside
    // "NIGHTSHIFT" at "The Heretic"). Compares the host's first label and the
    // whole host, letters-and-digits only; a label under five characters is
    // too short to be a name. No URL parser: this also runs on the phone.
    static barNameIsWebsiteHost(normalizedBarName, website) {
        if (!normalizedBarName || typeof website !== 'string' || !website.trim()) return false;
        const host = website.trim().toLowerCase()
            .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
            .split(/[/?#]/)[0]
            .replace(/^www\./, '');
        const label = host.split('.')[0];
        if (!label || label.length < 5) return false;
        const normalize = (value) => value.replace(/[^a-z0-9]/g, '');
        return normalizedBarName === normalize(label) || normalizedBarName === normalize(host);
    }

    // Two addresses that each state a numbered street door, and not the same
    // one: different house numbers, or streets that share no name
    // (SharedCore.areContradictingStreetLines). An address that states no
    // numbered door (a neighbourhood, a blank) is never "another door".
    isAnotherStreetDoor(eventAddress, barAddress) {
        if (!this.core || typeof this.core.parseAddressForComparison !== 'function') return false;
        const parsedEvent = this.core.parseAddressForComparison(typeof eventAddress === 'string' ? eventAddress : '');
        const parsedBar = this.core.parseAddressForComparison(typeof barAddress === 'string' ? barAddress : '');
        if (!parsedEvent || !parsedBar || !parsedEvent.streetNumber || !parsedBar.streetNumber) return false;
        if (parsedEvent.streetNumber !== parsedBar.streetNumber) return true;
        return typeof this.core.areContradictingStreetLines === 'function'
            && this.core.areContradictingStreetLines(eventAddress, barAddress);
    }

    // The one listed bar whose street door is this address (same house
    // number and street line, SharedCore.isSameStreetAddress), or null when
    // none or more than one stands there.
    findOnlyListedBarAtDoor(cityBars, address) {
        if (!this.core || typeof this.core.parseAddressForComparison !== 'function'
            || typeof this.core.isSameStreetAddress !== 'function') return null;
        const parsed = this.core.parseAddressForComparison(address);
        if (!parsed || !parsed.streetNumber) return null;
        const atDoor = cityBars.filter(bar => bar && typeof bar.name === 'string' && bar.name.trim() !== ''
            && typeof bar.address === 'string' && bar.address.trim() !== ''
            && this.core.isSameStreetAddress(parsed, this.core.parseAddressForComparison(bar.address)));
        return atDoor.length === 1 ? atDoor[0] : null;
    }

    normalize(event) {
        if (!event || typeof event !== 'object') return event;

        // A bar name that arrived with NO capitals at all is a casing defect
        // of the source, not a styling choice (run 20260814-195026:
        // bearitmtl.com's own JSON-LD published location.name "buddies in bad
        // times theatre" verbatim). Title-case that one shape before curated
        // matching — matching is case-insensitive, so a curated display name
        // still wins below, and this covers only venues curated data does not
        // know. Names containing ANY capital ("mister Sister", all-caps
        // brands) are intentional stylings and are never touched.
        this.titleCaseAllLowercaseBar(event);

        if (!this.core || !this.core.bars) return event;

        const cityBars = this.core.bars[event.city];
        if (!cityBars || !Array.isArray(cityBars)) return event;

        let matchedBar = null;
        let barWasSiteHost = false;

        const normalizeStr = str => str.replace(/[^a-z0-9]/g, '');

        // Try exact/substring match by bar name if event.bar is set
        if (typeof event.bar === 'string' && event.bar.trim().length > 0) {
            const lowerEventBar = event.bar.trim().toLowerCase();
            const normalizedEventBar = normalizeStr(lowerEventBar);

            matchedBar = cityBars.find(b => {
                if (typeof b.name !== 'string') return false;
                return normalizeStr(b.name.toLowerCase()) === normalizedEventBar;
            });
            if (!matchedBar) {
                matchedBar = cityBars.find(b => {
                    if (typeof b.name !== 'string') return false;
                    return normalizedEventBar.includes(normalizeStr(b.name.toLowerCase()));
                });
            }
            if (!matchedBar) {
                matchedBar = cityBars.find(b => {
                    if (typeof b.name !== 'string') return false;
                    return normalizeStr(b.name.toLowerCase()).includes(normalizedEventBar);
                });
            }
            // Inside its city a bar answers without the city's own name:
            // "The Eagle" is nyc's "Eagle NYC" (SharedCore.findCuratedBarByName's
            // city rung — exactly one curated bar, or none). Without it the
            // bare name went on to a name-only map lookup and was pinned on
            // a building of the same name in another borough (run
            // 20261211-054609).
            if (!matchedBar && typeof this.core.findCuratedBarByName === 'function') {
                matchedBar = this.core.findCuratedBarByName(cityBars, event.bar, event.city) || null;
            }
            // The venue spelled as its own domain (see barNameIsWebsiteHost).
            if (!matchedBar) {
                matchedBar = cityBars.find(b => BarDataNormalizer.barNameIsWebsiteHost(normalizedEventBar, b.website)) || null;
                if (matchedBar) barWasSiteHost = true;
            }
        }

        let titleWasVenue = false;

        // Try exact/substring match by title to see if it is venue, ONLY IF bar name didn't match
        if (!matchedBar && typeof event.title === 'string' && event.title.trim().length > 0 && event.title.length <= 50) {
            const lowerTitle = event.title.trim().toLowerCase();
            const normalizedTitle = normalizeStr(lowerTitle);

            matchedBar = cityBars.find(b => {
                if (typeof b.name !== 'string') return false;
                return normalizeStr(b.name.toLowerCase()) === normalizedTitle;
            });
            if (!matchedBar) {
                matchedBar = cityBars.find(b => {
                    if (typeof b.name !== 'string') return false;
                    const normalizedBarName = normalizeStr(b.name.toLowerCase());
                    return normalizedBarName.length > 3 && normalizedTitle.includes(normalizedBarName);
                });
            }
            if (!matchedBar) {
                matchedBar = cityBars.find(b => {
                    if (typeof b.name !== 'string') return false;
                    const normalizedBarName = normalizeStr(b.name.toLowerCase());
                    return normalizedTitle.length > 3 && normalizedBarName.includes(normalizedTitle);
                });
            }

            // A title that carries a listed bar's name over an event whose
            // own address is ANOTHER numbered street door names the host,
            // not the place ("Lodge NY: Blow Buddies NYC" at 457 W 56th St,
            // under the brand of the loft at 232 W 37th St): the stated
            // door is the hard fact, and the event keeps it unnamed.
            if (matchedBar && this.isAnotherStreetDoor(event.address, matchedBar.address)) {
                console.log(`🚪 BarDataNormalizer: title "${event.title}" carries the name of listed bar "${matchedBar.name}", but the event's own address "${event.address}" is another street door than "${matchedBar.address}" — not named after that bar`);
                matchedBar = null;
            }

            if (matchedBar) {
                titleWasVenue = true;
            }
        }

        // Try match by event.address or event.location if not matched yet
        let addressWasVenue = false;
        if (!matchedBar && typeof event.address === 'string' && event.address.trim().length > 0) {
            const lowerAddress = event.address.trim().toLowerCase();
            matchedBar = cityBars.find(b => typeof b.address === 'string' && b.address.toLowerCase() === lowerAddress);
            if (!matchedBar) {
                matchedBar = cityBars.find(b => typeof b.address === 'string' && lowerAddress.includes(b.address.toLowerCase()));
            }
            addressWasVenue = Boolean(matchedBar);
        }

        // An event that names NO venue, at an address that is the door of
        // exactly ONE listed bar (SharedCore.isCuratedBarDoor: same house
        // number and street line, however the floor, city tail or ZIP is
        // typed): the listed door names the bar, for any source. Lodge NY's
        // own calendar states only "232 W 37th St 2nd fl, New York, NY
        // 10018, USA" — in three spellings, none of them the listed one —
        // and 56 of New York's 138 upcoming nights showed a street address
        // and no venue (run 20261211-165919). Door → name only, never a name
        // → door; two listed bars behind one door name nothing; the event
        // keeps its own address and pin.
        if (!matchedBar && (typeof event.bar !== 'string' || event.bar.trim() === '')
            && typeof event.address === 'string' && event.address.trim() !== ''
            && typeof this.core.findCuratedBarsAtDoor === 'function') {
            const atDoor = this.core.findCuratedBarsAtDoor(cityBars, event.address, event.location);
            if (atDoor.length === 1) {
                matchedBar = atDoor[0];
                addressWasVenue = true;
                console.log(`🚪 BarDataNormalizer: "${event.title || 'unknown'}" names no venue, and "${event.address}" is the door of listed bar "${matchedBar.name}" (the only one there) — bar := "${matchedBar.name}"`);
            } else if (atDoor.length > 1) {
                console.log(`🚪 BarDataNormalizer: "${event.title || 'unknown'}" names no venue, and "${event.address}" is the door of ${atDoor.length} listed bars (${atDoor.map(bar => `"${bar.name}"`).join(', ')}) — none is picked`);
            }
        }

        // A page-given bar name that names no listed bar, at a street door
        // where exactly ONE listed bar stands: the door is the hard fact, the
        // name the page put in the venue slot is not ("PARK CENTRAL", the
        // shopping centre around Kobalt at 3110 N Central Ave — Megawoof
        // Phoenix, run 20261113-172540). The listed name replaces it. Same
        // numbered street line only (isSameStreetAddress, never fuzzy), and
        // two listed bars behind one door rename nothing.
        let addressNamedBar = null;
        if (addressWasVenue && typeof event.bar === 'string' && event.bar.trim() !== ''
            && typeof this.core.findCuratedBarByName === 'function'
            && !this.core.findCuratedBarByName(cityBars, event.bar)) {
            addressNamedBar = this.findOnlyListedBarAtDoor(cityBars, event.address);
        }

        if (!matchedBar && typeof event.location === 'string' && event.location.trim().length > 0) {
            const eventLocation = event.location.trim();
            matchedBar = cityBars.find(b => typeof b.coordinates === 'string' && b.coordinates.trim() === eventLocation);
        }

        let descriptionWasVenue = false;

        if (!matchedBar && typeof event.description === 'string' && event.description.trim().length > 0 && event.description.length <= 50) {
            const lowerDesc = event.description.trim().toLowerCase();
            const normalizedDesc = normalizeStr(lowerDesc);

            matchedBar = cityBars.find(b => {
                if (typeof b.name !== 'string') return false;
                return normalizeStr(b.name.toLowerCase()) === normalizedDesc;
            });
            if (!matchedBar) {
                matchedBar = cityBars.find(b => {
                    if (typeof b.name !== 'string') return false;
                    const normalizedBarName = normalizeStr(b.name.toLowerCase());
                    return normalizedBarName.length > 3 && normalizedDesc.includes(normalizedBarName);
                });
            }
            if (!matchedBar) {
                matchedBar = cityBars.find(b => {
                    if (typeof b.name !== 'string') return false;
                    const normalizedBarName = normalizeStr(b.name.toLowerCase());
                    return normalizedDesc.length > 3 && normalizedBarName.includes(normalizedDesc);
                });
            }

            if (matchedBar) {
                descriptionWasVenue = true;
            }
        }

        if (!matchedBar && !titleWasVenue && !descriptionWasVenue
            && typeof event.bar === 'string' && event.bar.trim() !== ''
            && typeof event.address === 'string' && event.address.trim() !== ''
            && typeof this.core.findCuratedBarByName === 'function'
            && !this.core.findCuratedBarByName(cityBars, event.bar)) {
            addressNamedBar = this.findOnlyListedBarAtDoor(cityBars, event.address);
            if (addressNamedBar) matchedBar = addressNamedBar;
        }

        if (matchedBar) {
            let modified = false;

            if (addressNamedBar && addressNamedBar === matchedBar && typeof matchedBar.name === 'string'
                && matchedBar.name.trim() !== '' && event.bar !== matchedBar.name) {
                console.log(`🚪 BarDataNormalizer: bar "${event.bar}" names no listed bar, and "${event.address}" is the door of listed bar "${matchedBar.name}" (the only one there) — bar := "${matchedBar.name}"`);
                event.bar = matchedBar.name;
                modified = true;
            }

            if (barWasSiteHost && typeof matchedBar.name === 'string' && matchedBar.name.trim() !== ''
                && event.bar !== matchedBar.name) {
                console.log(`🐻 BarDataNormalizer: bar "${event.bar}" is the website host of curated bar "${matchedBar.name}" — canonicalized`);
                event.bar = matchedBar.name;
                modified = true;
            }

            // Set bar name if not already set (since we matched by address/location/description/title)
            if (matchedBar.name && (!event.bar || event.bar.trim() === '' || descriptionWasVenue || titleWasVenue)) {
                if (titleWasVenue && event.bar && event.bar.trim() !== ''
                    && this.isPromotableTitleFromBarField(event.bar, matchedBar.name)) {
                    // Title was a venue, so swap bar name into title
                    const previousTitle = event.title;
                    event.title = event.bar;
                    console.log(`🏷️ BarDataNormalizer: title "${previousTitle}" was the venue → promoted bar "${event.bar}" into title (bar := "${matchedBar.name}")`);

                    // Since description is usually also the bar when this bug happens, let's clear it
                    if (event.description && event.bar && event.description.trim() === event.bar.trim()) {
                        delete event.description;
                    }
                } else if (titleWasVenue && event.bar && event.bar.trim() !== '') {
                    console.log(`🏷️ BarDataNormalizer: title "${event.title}" was the venue but bar "${event.bar}" is a variant of "${matchedBar.name}" — kept title, corrected bar only`);
                }
                event.bar = matchedBar.name;
                modified = true;
            }

            // Canonicalize a PRESENT bar name to the curated display name when
            // it matches a curated bar by strict full-name equality
            // (findCuratedBarByName / normalizeBarNameKey — the #1536/#1537
            // contract; "Massive Club" ≠ "Massive", never substring, so only
            // spelling/casing/punctuation variants of the SAME name rewrite).
            // Run 20260725-210227 shipped bar "MASSIVE" (BEARRACUDA: Seattle)
            // next to "Massive" (Treasure Trail Seattle) for the same venue.
            // Complements the rewrite above, which only fires when event.bar
            // was empty or came from title/description. Uncurated bars never
            // reach here (no strict match) and are left untouched.
            if (typeof event.bar === 'string' && event.bar.trim() !== ''
                && typeof this.core.findCuratedBarByName === 'function') {
                const curatedBar = this.core.findCuratedBarByName(cityBars, event.bar);
                if (curatedBar && typeof curatedBar.name === 'string'
                    && curatedBar.name.trim() !== ''
                    && event.bar !== curatedBar.name) {
                    console.log(`🐻 BarDataNormalizer: Canonicalized bar name "${event.bar}" → "${curatedBar.name}" (curated)`);
                    event.bar = curatedBar.name;
                    modified = true;
                }
            }

            // Remove description if it was just the venue name
            if (descriptionWasVenue && event.description) {
                delete event.description;
                modified = true;
            }

            // Prefer the bar's full address if missing in event. A PRESENT
            // address is only ever replaced by the district-fragment upgrade
            // rung below — never on length alone (fail closed: a shorter but
            // non-contained address like "Calle Casablanca 5" may be a genuine
            // contradiction of curated data and must survive to the merge).
            if (matchedBar.address && !event.address) {
                event.address = matchedBar.address;
                event.addressSource = 'curated';
                markCuratedVenueField(event, 'address', matchedBar);
                modified = true;
            }

            // District-to-curated address upgrade rung: the event's address is
            // a bare district/neighborhood fragment of the curated bar's
            // street address ("LA NOGALERA" ⊂ "Calle Danza Invisible, La
            // Nogalera 710, 29620 Torremolinos") — upgrade it to the curated
            // street address. Strictly gated on the event's BAR matching a
            // curated bar (findCuratedBarByName full-name equality), so
            // containment is only ever checked against that one bar's address.
            if (this.upgradeDistrictAddressToCurated(event)) {
                modified = true;
            }

            // Prefer the bar's coordinates if missing in event
            if (matchedBar.coordinates && !event.location) {
                event.location = matchedBar.coordinates;
                event.pinSource = 'curated';
                markCuratedVenueField(event, 'location', matchedBar);
                modified = true;
            } else if (!event.location) {
                // Curated bar with an address but no coordinates: hand the
                // CURATED address to the async geocode rung rather than leave
                // the event unpinned (see markCuratedAddressForGeocode).
                this.markCuratedAddressForGeocode(event, matchedBar);
            }

            // Prefer the bar's Google Maps link if missing in event
            if (matchedBar.googleMaps && !event.gmaps) {
                event.gmaps = matchedBar.googleMaps;
                markCuratedVenueField(event, 'gmaps', matchedBar);
                modified = true;
            }

            // Prefer the bar's Instagram link if missing in event. The
            // venue's handle describes the VENUE — it fills the blank and
            // is stamped as such (markCuratedVenueField) so the calendar
            // merge never lets it replace the handle the event already
            // carries for itself (a promoter's, the flyer's).
            if (matchedBar.instagram && !event.instagram) {
                event.instagram = matchedBar.instagram;
                markCuratedVenueField(event, 'instagram', matchedBar);
                modified = true;
            }

            if (modified && typeof this.core.formatEventNotes === 'function') {
                event.notes = this.core.formatEventNotes(event);
            }
        }

        return event;
    }

    // Deterministic district-to-curated address upgrade. Fires only when ALL
    // of the following hold (anything else returns false — fail closed):
    //   1. the event carries a non-empty bar that matches a curated bar for
    //      its city via SharedCore.findCuratedBarByName (full-name equality —
    //      the bar match is strictly the gate; a district address is NEVER
    //      compared against curated bars the event's bar does not name);
    //   2. the event's current address, normalized with the same token family
    //      the merge address rungs use (SharedCore.normalizeAddressTokens —
    //      case-insensitive, whitespace/punctuation/diacritic tolerant,
    //      abbreviations expanded), is a PROPER contiguous fragment of that
    //      one curated bar's normalized address. Identical addresses need no
    //      upgrade; a non-contained address is a potential contradiction of
    //      curated data and is never replaced.
    // On upgrade: address becomes the curated street address, addressSource
    // is stamped 'curated', and an additive 🗺️ GEOCODE VERIFY line records
    // the replacement. Returns true when the event was modified.
    // Title-case event.bar ONLY when it contains no capitals at all (see the
    // call site in normalize). Returns true when the bar was rewritten.
    titleCaseAllLowercaseBar(event) {
        if (!event || typeof event.bar !== 'string') return false;
        const cased = this.titleCaseAllLowercaseName(event.bar);
        if (!cased || cased === event.bar) return false;
        console.log(`🏷️ BarDataNormalizer: Title-cased all-lowercase bar name "${event.bar}" → "${cased}"`);
        event.bar = cased;
        return true;
    }

    // "buddies in bad times theatre" → "Buddies in Bad Times Theatre".
    // Returns '' (leave the name alone) unless the input is a non-empty name
    // with letters and not a single capital anywhere. French and English
    // connector words stay lowercase mid-name; the first word always
    // capitalizes; hyphenated parts ("saint-laurent") and single-letter
    // French elisions ("l'ours") capitalize each segment.
    titleCaseAllLowercaseName(name) {
        const text = typeof name === 'string' ? name.trim() : '';
        if (!text) return '';
        // Any capital anywhere → intentional styling, never touched.
        if (text !== text.toLowerCase()) return '';
        // No letters at all (digits/punctuation only) → nothing to case.
        if (text === text.toUpperCase()) return '';
        const smallWords = new Set([
            // English connectors
            'a', 'an', 'and', 'at', 'by', 'for', 'in', 'of', 'on', 'or', 'the', 'to',
            // French connectors
            'à', 'au', 'aux', 'de', 'des', 'du', 'en', 'et', 'la', 'le', 'les', 'sur'
        ]);
        const capitalize = (token) => token.charAt(0).toUpperCase() + token.slice(1);
        return text.split(/\s+/).map((word, index) => {
            if (index > 0 && smallWords.has(word)) return word;
            return word.split('-').map(part => {
                if (!part) return part;
                const elision = part.match(/^([a-zà-öø-ÿ])(['’])(.+)$/);
                if (elision) return capitalize(elision[1]) + elision[2] + capitalize(elision[3]);
                return capitalize(part);
            }).join('-');
        }).join(' ');
    }

    upgradeDistrictAddressToCurated(event) {
        if (!event || !this.core) return false;
        if (typeof this.core.findCuratedBarByName !== 'function'
            || typeof this.core.getCuratedCityBars !== 'function'
            || typeof this.core.normalizeAddressTokens !== 'function') return false;
        const bar = typeof event.bar === 'string' ? event.bar.trim() : '';
        const address = typeof event.address === 'string' ? event.address.trim() : '';
        if (!bar || !address) return false;
        const cityBars = this.core.getCuratedCityBars(event.city);
        if (!cityBars) return false;
        const curatedBar = this.core.findCuratedBarByName(cityBars, bar);
        if (!curatedBar || typeof curatedBar.address !== 'string' || curatedBar.address.trim() === '') return false;
        const eventTokens = this.core.normalizeAddressTokens(address);
        const curatedTokens = this.core.normalizeAddressTokens(curatedBar.address);
        // Proper fragment only: an equal-or-longer token sequence is either
        // already the curated address or something the rung must not touch.
        if (eventTokens.length === 0 || eventTokens.length >= curatedTokens.length) return false;
        let contained = false;
        for (let start = 0; start + eventTokens.length <= curatedTokens.length && !contained; start++) {
            let matches = true;
            for (let offset = 0; offset < eventTokens.length; offset++) {
                if (curatedTokens[start + offset] !== eventTokens[offset]) { matches = false; break; }
            }
            contained = matches;
        }
        if (!contained) return false;
        const title = typeof event.title === 'string' && event.title.trim() ? event.title.trim() : 'event';
        event.address = curatedBar.address;
        event.addressSource = 'curated';
        console.log(`🗺️ GEOCODE VERIFY: "${title}" upgraded district address "${address}" to curated bar address "${curatedBar.address}" (bar: ${curatedBar.name})`);
        return true;
    }

    // Guards the title<-bar promotion above. That rewrite assumes the two
    // fields are transposed — the venue landed in `title`, so `bar` must be
    // holding the real event name. When `bar` is instead ANOTHER SPELLING of
    // the same venue, the assumption is false and the promotion destroys the
    // title: run 20260801-170254 turned "CHUNK: Nova PDX" into "Nova Box"
    // (flyer OCR of "NOVA PDX") because nothing checked what was being
    // promoted.
    //
    // Positive verification required for the destructive path: promote only
    // when `bar` does NOT read as a variant of the venue it matched. A variant
    // shares a significant word with the curated name AND is no wordier than
    // it ("Nova Box" vs "Nova PDX"). A real title smuggled into `bar` carries
    // words the venue name does not ("Eagle Bear Night" vs "Eagle") and still
    // promotes exactly as before.
    isPromotableTitleFromBarField(barValue, curatedName) {
        const significantTokens = (value) => String(value || '')
            .toLowerCase()
            .split(/[^a-z0-9]+/)
            .filter(token => token.length >= 3);

        const barTokens = significantTokens(barValue);
        const curatedTokens = significantTokens(curatedName);
        if (barTokens.length === 0 || curatedTokens.length === 0) return true;

        const curatedSet = new Set(curatedTokens);
        const sharesToken = barTokens.some(token => curatedSet.has(token));
        if (!sharesToken) return true;

        return barTokens.length > curatedTokens.length;
    }
}

class LocationNormalizer extends BaseNormalizer {
    normalize(event, options = {}) {
        if (!event || !this.core) return event;

        // (Removed duplicate call to syncUrlAndWebsiteFields)

        // DEBUG: Check URL field before enrichment
        const hadUrlBefore = 'url' in event;
        const urlValueBefore = event.url;

        // Extract and normalize city
        const cityRead = this.readCityFromEvent(event);
        if (cityRead.city) {
            event.city = cityRead.city;
        }
        // A city read from a word of the title or of the venue's name stands
        // only when the door, the site and the page do not say otherwise.
        // …and never against the place the listing page's own address names.
        if (!this.settleNameWordCity(event, cityRead, options)) {
            this.settleCityAgainstPagePath(event, cityRead);
        }

        // Unrecognized-city gate — runs BEFORE the two curated backfills below
        // precisely so they get their chance (see refuseUnrecognizedCity).
        const refusedCity = this.refuseUnrecognizedCity(event);

        // A promoter's name in the venue field, at a curated bar's door.
        this.replacePromoterBarAtCuratedDoor(event);

        // Curated-bar → city backfill: an event whose page never names its
        // city (run 20260724-161423: massive.club events came out
        // city "unknown") can still resolve when its bar is a curated bar.
        // Runs BEFORE resolveWallClockDates below so the recovered city lets
        // timezone resolution re-anchor the wall-clock dates.
        this.backfillCityFromCuratedBar(event);

        // Still unresolved? The site the event came from can say where it is
        // (see backfillCityFromIdentitySignals) — same placement, BEFORE
        // resolveWallClockDates, for the same re-anchoring reason.
        this.backfillCityFromIdentitySignals(event, options);

        // Verdict on a refused city, once per refusal (flag-don't-drop: the
        // event keeps every other field and still reaches the results UI).
        if (refusedCity) {
            this.reportRefusedCityOutcome(event, refusedCity);
        }

        // Warn when the event references a city we have no config for
        // (diacritic-folded lookup so "Montréal" counts as configured)
        if (!event.timezone && event.city && this.core.cities
            && !this.core.cities[event.city] && !this.core.cities[this.foldDiacritics(event.city)]) {
            const title = event.title || 'unknown';
            this.core.warnOnce(
                `timezone:${event.city}`,
                `🚨 LocationNormalizer: No timezone config for city "${event.city}" (event: "${title}")`
            );
        }

        // Re-anchor wall-clock dates now that the city (and thus timezone) may be resolved
        this.resolveWallClockDates(event);

        // A placeholder venue ("TBA", "Check instagram for this week's
        // location.") is an instruction, not a place. Before giving up on
        // it, the title's own "<Party> at <Venue>" tail is tried — corroborated
        // by the description, a link on the record, or the city's curated
        // bars (SharedCore.getCorroboratedVenueFromTitle): Thotyssey's "Bear
        // Happy Hour at Rawhide" / "Early evening bear party at Rawhide" /
        // linktr.ee/clubrawhidenyc row published the placeholder as its
        // place (run 20260917-092851).
        const isPlaceholderVenue = (value) => Boolean(this.core && typeof this.core.isPlaceholderVenueText === 'function' && this.core.isPlaceholderVenueText(value));
        const isTBAVenue = Boolean(event.bar) && (
            isPlaceholderVenue(event.bar) ||
            event.bar.toLowerCase().includes('tba') ||
            event.bar.toLowerCase().includes('to be announced'));

        if (isTBAVenue || !event.bar) {
            const fromTitle = this.core && typeof this.core.getCorroboratedVenueFromTitle === 'function'
                ? this.core.getCorroboratedVenueFromTitle(event)
                : '';
            if (fromTitle) {
                console.log(`🗺️ LocationNormalizer: venue "${fromTitle}" read from the title of "${event.title || 'unknown'}"${event.bar ? ` — replaces the placeholder "${event.bar}"` : ' — the record named no venue'} (corroborated on the record)`);
                event.bar = fromTitle;
            }
        }

        if (isTBAVenue && !(event.bar && !isPlaceholderVenue(event.bar) && !/tba|to be announced/i.test(event.bar))) {
            console.log(`🗺️ LocationNormalizer: TBA venue "${event.bar}" detected - removing fake location data`);
            event.location = null;
            event.address = null;
            event.gmaps = '';
            return event;
        }

        // Generate Google Maps URL
        if (!event.gmaps) {
            // City context is QUERY-time decoration only: incomplete addresses
            // get the city appended for the maps lookup below, but the
            // PERSISTED event.address must never gain a city that came from
            // city RESOLUTION rather than from source text (run
            // 20260723-123149: extracted "LA NOGALERA" was stored as
            // "LA NOGALERA, Manhattan" off a wrong city, cementing the error).
            let queryAddress = event.address;
            if (event.address && event.city && !this.isFullAddress(event.address)) {
                const enhancedAddress = this.enhanceAddressWithCity(event.address, event.city);
                if (enhancedAddress !== event.address) {
                    queryAddress = enhancedAddress;
                }
            }

            // Parse coordinates from location field
            let coordinates = null;
            if (event.location && typeof event.location === 'string' && event.location.includes(',')) {
                const [lat, lng] = event.location.split(',').map(coord => parseFloat(coord.trim()));
                if (!isNaN(lat) && !isNaN(lng)) {
                    coordinates = { lat, lng };
                }
            }

            const hasFullAddress = queryAddress && this.isFullAddress(queryAddress);
            const shouldPreferAddress = hasFullAddress && !event.placeId;
            const addressForMaps = (hasFullAddress || !coordinates) ? queryAddress : null;
            const coordinatesForMaps = shouldPreferAddress ? null : coordinates;
            const venueNameForMaps = typeof event.bar === 'string' ? event.bar.trim() : null;
            const cityNameForMaps = this.getPrimaryCityName(event.city);

            const urlData = {
                coordinates: coordinatesForMaps,
                placeId: event.placeId || null,
                address: addressForMaps,
                venueName: venueNameForMaps,
                cityName: cityNameForMaps
            };

            event.gmaps = LocationNormalizer.generateGoogleMapsUrl(urlData);
        }

        // Clean up location data based on what we have
        if (event.address && this.isFullAddress(event.address)) {
            // Keep address and gmaps URL
        } else if (!event.address && event.location && event.gmaps) {
            // Keep coordinates and gmaps URL
        } else if (!event.address && event.location && !event.gmaps) {
            // No valid address or gmaps URL - keep location data anyway
        }

        // DEBUG: Check URL field after enrichment
        const hasUrlAfter = 'url' in event;
        const urlValueAfter = event.url;

        if (hadUrlBefore !== hasUrlAfter || urlValueBefore !== urlValueAfter) {
            console.error(`🗺️ LocationNormalizer: URL FIELD LOST in normalize for "${event.title}"!`);
            console.error(`🗺️ LocationNormalizer: Before: hadUrl=${hadUrlBefore}, value="${urlValueBefore}"`);
            console.error(`🗺️ LocationNormalizer: After: hasUrl=${hasUrlAfter}, value="${urlValueAfter}"`);
        }

        return event;
    }

    // Static method to generate iOS-compatible Google Maps URLs
    static generateGoogleMapsUrl({ coordinates, placeId, address, venueName, cityName }) {
        const lat = coordinates ? parseFloat(coordinates.lat) : null;
        const lng = coordinates ? parseFloat(coordinates.lng) : null;
        const hasCoordinates = Number.isFinite(lat) && Number.isFinite(lng);
        const normalizedAddress = typeof address === 'string' ? address.trim() : '';
        const hasAddress = normalizedAddress.length > 0;
        const normalizedVenue = typeof venueName === 'string' ? venueName.trim() : '';
        const hasVenue = normalizedVenue.length > 0;
        const normalizedCity = typeof cityName === 'string' ? cityName.trim() : '';
        const hasCity = normalizedCity.length > 0;
        const shouldCombineVenue = hasAddress &&
            hasVenue &&
            !normalizedAddress.toLowerCase().includes(normalizedVenue.toLowerCase());
        const addressQuery = shouldCombineVenue ? `${normalizedVenue}, ${normalizedAddress}` : normalizedAddress;
        const shouldCombineCity = hasVenue &&
            hasCity &&
            !normalizedVenue.toLowerCase().includes(normalizedCity.toLowerCase());
        const fallbackQuery = shouldCombineCity ? `${normalizedVenue}, ${normalizedCity}` :
            (hasVenue ? normalizedVenue : normalizedCity);
        const hasFallbackQuery = (hasVenue || hasCity) && fallbackQuery.length > 0;
        const encodedCoordinates = hasCoordinates ? encodeURIComponent(`${lat},${lng}`) : null;
        const encodedAddress = hasAddress ? encodeURIComponent(addressQuery) : null;
        const encodedFallbackQuery = hasFallbackQuery ? encodeURIComponent(fallbackQuery) : null;

        if (placeId && hasCoordinates) {
            return `https://www.google.com/maps/search/?api=1&query=${encodedCoordinates}&query_place_id=${placeId}`;
        } else if (placeId && hasAddress) {
            return `https://www.google.com/maps/search/?api=1&query=${encodedAddress}&query_place_id=${placeId}`;
        } else if (hasAddress) {
            return `https://www.google.com/maps/search/?api=1&query=${encodedAddress}`;
        } else if (hasCoordinates) {
            return `https://www.google.com/maps/search/?api=1&query=${encodedCoordinates}`;
        } else if (encodedFallbackQuery) {
            const placeIdParam = placeId ? `&query_place_id=${placeId}` : '';
            return `https://www.google.com/maps/search/?api=1&query=${encodedFallbackQuery}${placeIdParam}`;
        }
        return null;
    }

    // Check if an address is a full address (not just a city or region)
    isFullAddress(address) {
        if (!address || typeof address !== 'string') return false;

        const cleanAddress = address.trim();
        if (cleanAddress.length < 10) return false;

        if (/^(TBA|TBD|To Be Announced|To Be Determined)$/i.test(cleanAddress)) {
            return false;
        }

        const placeholderPatterns = [
            /^(venue|location|address)?\s*(tba|tbd|pending|coming soon|announced soon)$/i,
            /^(details|info|information)?\s*(coming|to follow|tba|tbd)$/i,
            /^(will be announced|location pending|venue pending)$/i
        ];

        if (placeholderPatterns.some(pattern => pattern.test(cleanAddress))) {
            return false;
        }

        // A neighbourhood LABEL sitting where the street address belongs, in
        // front of a "City, ST 12345" tail. Three shapes, and not one place
        // name kept by hand — the LA-specific "DTLA" token that used to open
        // the first pattern is gone, replaced by the shape it was standing in
        // for: an ALL-CAPS initialism naming a neighbourhood (DTLA, SOMA,
        // WEHO, NOHO, RINO). Case SENSITIVE on purpose — an /i version would
        // swallow any 3-6 letter leading word and flip real addresses
        // ("Ripple, Portland, OR 97217" reaches the full-address test today
        // because "Ripple" contains "pl"), while an all-caps run is what an
        // initialism actually looks like. Verified against every address-
        // shaped string in runs 20260924-055217 / 20260925-110542 and the
        // 1,702 cached page files: identical isFullAddress output throughout.
        const partialAddressPatterns = [
            /^(Downtown|Midtown|Uptown|North|South|East|West|Central)\s*,?\s*[A-Za-z\s]+,\s*[A-Z]{2}\s*\d{5}$/i,
            /^[A-Z]{3,6}(?![A-Za-z])\s*,?\s*[A-Za-z\s]+,\s*[A-Z]{2}\s*\d{5}$/,
            /^[A-Za-z\s]+\s+(District|Area|Zone|Neighborhood)\s*,?\s*[A-Za-z\s]+,\s*[A-Z]{2}\s*\d{5}$/i
        ];

        if (partialAddressPatterns.some(pattern => pattern.test(cleanAddress))) {
            return false;
        }

        const fullAddressPatterns = [
            /\d+\s+\w+.*street|st|avenue|ave|road|rd|drive|dr|boulevard|blvd|lane|ln|way|place|pl|court|ct/i,
            /\d+\s+\w+.*\s+\w+/i
        ];

        const hasAddressPattern = fullAddressPatterns.some(pattern => pattern.test(cleanAddress));
        if (!hasAddressPattern) return false;

        // A bare place name (letters and spaces only, no digits) is a city or
        // neighbourhood, never a street address. Shape rule only — the old
        // hand-kept list of city names ("new york|nyc|...|sitges") was a strict
        // subset of this pattern, so no name is ever hand-kept here.
        const cityOnlyPatterns = [
            /^[a-z\s]{3,25}$/i
        ];

        const isCityOnly = cityOnlyPatterns.some(pattern => pattern.test(cleanAddress)) &&
                          !/\d/.test(cleanAddress) &&
                          !/street|st|avenue|ave|road|rd|drive|dr|boulevard|blvd|lane|ln|way|place|pl|court|ct/i.test(cleanAddress);

        return !isCityOnly;
    }

    // Enhance address with city information if it's incomplete
    enhanceAddressWithCity(address, city) {
        if (!address || !city || !this.core || !this.core.cityMappings) {
            return address;
        }

        let cityName = '';
        for (const [patterns, mappedCity] of Object.entries(this.core.cityMappings)) {
            if (mappedCity === city) {
                const patternList = patterns.split('|');
                cityName = patternList.reduce((longest, current) =>
                    current.length > longest.length ? current : longest
                );
                break;
            }
        }

        if (!cityName) {
            return address;
        }

        const lowerAddress = address.toLowerCase();
        const lowerCityName = cityName.toLowerCase();

        const stateAbbreviations = [
            'al', 'ak', 'az', 'ar', 'ca', 'co', 'ct', 'de', 'dc', 'fl',
            'ga', 'hi', 'id', 'il', 'in', 'ia', 'ks', 'ky', 'la', 'me',
            'md', 'ma', 'mi', 'mn', 'ms', 'mo', 'mt', 'ne', 'nv', 'nh',
            'nj', 'nm', 'ny', 'nc', 'nd', 'oh', 'ok', 'or', 'pa', 'ri',
            'sc', 'sd', 'tn', 'tx', 'ut', 'vt', 'va', 'wa', 'wv', 'wi', 'wy'
        ];

        if (lowerAddress.includes(lowerCityName) ||
            stateAbbreviations.some(state => lowerAddress.includes(`, ${state}`))) {
            return address;
        }

        const needsEnhancement =
            address.length < 15 ||
            !address.includes(',') ||
            /^\d+\s+[NSEW]?\.?\s*[A-Za-z\s]+$/i.test(address.trim());

        if (needsEnhancement) {
            const properCityName = cityName.split(' ')
                .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
                .join(' ');

            return `${address.trim()}, ${properCityName}`;
        }

        return address;
    }

    // Resolve a primary city name for map queries from a city key
    getPrimaryCityName(cityKey) {
        if (!cityKey || !this.core || !this.core.cityMappings) {
            return '';
        }

        const normalizedKey = String(cityKey).trim();
        if (!normalizedKey || normalizedKey === 'unknown') {
            return '';
        }

        for (const [patterns, mappedCity] of Object.entries(this.core.cityMappings)) {
            if (mappedCity === normalizedKey) {
                const patternList = patterns.split('|').map(pattern => pattern.trim()).filter(Boolean);
                if (patternList.length > 0) {
                    return patternList[0];
                }
                break;
            }
        }

        return normalizedKey;
    }

    // Extract city from address string
    extractCityFromAddress(address) {
        if (!address || typeof address !== 'string' || !this.core || !this.core.cityMappings) return null;

        // Diacritic-folded on BOTH sides so "Montréal, QC" matches the
        // unaccented "montreal" pattern (run 20260727-145617)
        const lowerAddress = this.foldDiacritics(address);

        for (const [patterns, city] of Object.entries(this.core.cityMappings)) {
            const patternList = patterns.split('|');
            for (const pattern of patternList) {
                // Word-boundary aware and punctuation-safe (see
                // matchesCityPattern) — the old `\b${pattern}\b` regex could
                // never match a pattern ending in punctuation, which is why
                // "ZONA ROMÁNTICA, EMILIANO ZAPATA, P.V." resolved to nothing.
                if (this.matchesCityPattern(lowerAddress, this.foldDiacritics(pattern), { placeName: true, rawText: address })) {
                    return city;
                }
            }
        }

        const addressParts = address.split(',').map(part => part.trim());

        for (const part of addressParts) {
            const cityName = this.foldDiacritics(part);

            for (const [patterns, city] of Object.entries(this.core.cityMappings)) {
                const patternList = patterns.split('|');
                for (const pattern of patternList) {
                    const foldedPattern = this.foldDiacritics(pattern);
                    if (cityName === foldedPattern) {
                        return city;
                    }
                    if (this.matchesCityPattern(cityName, foldedPattern, { placeName: true, rawText: part })) {
                        return city;
                    }
                }
            }
        }

        if (addressParts.length > 0) {
            const firstPart = addressParts[0].toLowerCase();
            // Quiet resolver: this is a PROBE, not a claim about the event's
            // city — the warning half of normalizeCityName would report every
            // bare street line as an "Unknown city" (see resolveCityKeyQuietly).
            const normalizedCity = this.resolveCityKeyQuietly(firstPart);
            // Guard: the resolver echoes unmapped input back (lowercased), so
            // without this check a bare street address ("1192 folsom st") would
            // masquerade as a city and poison timezone resolution and geocoding
            // (observed 2026-07-13). Only return candidates that map to a known
            // city; otherwise report no city found so callers fall through to the
            // next strategy.
            if (normalizedCity && (
                (this.core.cities && Object.prototype.hasOwnProperty.call(this.core.cities, normalizedCity)) ||
                Object.values(this.core.cityMappings).includes(normalizedCity)
            )) {
                return normalizedCity;
            }
        }

        return null;
    }

    // Extract city from text content
    extractCityFromText(text) {
        if (!text || typeof text !== 'string' || !this.core || !this.core.cityMappings) return null;

        // Diacritic-folded on BOTH sides (see extractCityFromAddress) and
        // word-boundary aware (see matchesCityPattern).
        return this.matchCityInText(text);
    }

    // Extract city from event data or URL
    // The ai-web parser stores extracted local times as wall-clock components labeled UTC when
    // it cannot resolve a timezone at parse time (flagged via event._timezoneUnresolved).
    // Once the city is known here, convert those wall-clock values to real UTC instants.
    resolveWallClockDates(event) {
        if (!event || !event._timezoneUnresolved) return event;
        // The conversion logic lives in SharedCore.resolveWallClockDates so the
        // post-merge re-anchor pass in deduplicateEvents shares the exact same
        // behavior (merges can resolve a city AFTER this normalizer already ran).
        if (!this.core || typeof this.core.resolveWallClockDates !== 'function') return event;
        return this.core.resolveWallClockDates(event);
    }

    // True when a city string IS one of the configured cities — a key of the
    // cities config (diacritic-folded, so "montreal" answers for "Montréal")
    // or a value of the derived cityMappings. This is the ONLY allowlist:
    // nothing is enumerated in code, the injected config decides.
    isConfiguredCityKey(cityKey) {
        const key = String(cityKey === null || cityKey === undefined ? '' : cityKey).trim().toLowerCase();
        if (!key || !this.core) return false;
        const folded = this.foldDiacritics(key);
        const cities = this.core.cities;
        if (cities && typeof cities === 'object'
            && (Object.prototype.hasOwnProperty.call(cities, key)
                || Object.prototype.hasOwnProperty.call(cities, folded))) {
            return true;
        }
        const mappings = this.core.cityMappings;
        if (mappings && typeof mappings === 'object') {
            const cityKeys = Object.values(mappings);
            if (cityKeys.includes(key) || cityKeys.includes(folded)) return true;
        }
        return false;
    }

    // Unrecognized-city gate (run 20260802-221204: "ONYX" shipped
    // city "socal / southwest" — ONYX's regional-chapter branding, real flyer
    // artwork text, so the verbatim-evidence gate correctly passed it — and
    // every run since routed it to the calendar target "chunky-dad-unknown",
    // which does not exist and cannot be written; that one target appears 158
    // times across a single day's logs). The leak is that normalizeCityName
    // has the allowlist in hand, uses it only to WARN, and then echoes the
    // unmapped string straight back, so a city no calendar can ever exist for
    // propagates all the way to the calendar write.
    //
    // Fail closed instead: park the unrecognized string on _unrecognizedCity
    // (underscore field — provenance/evidence only, never serialized into
    // notes) and reset event.city to the 'unknown' sentinel the rest of the
    // pipeline already understands. Resetting is exactly what gives the
    // CURATED rungs their chance: backfillCityFromCuratedBar and
    // backfillCityFromIdentitySignals both refuse to touch a city that is
    // already set, and the SAME run logged "Backfilled city "la" from curated
    // bar "Eagle LA" for "ONYX"" twice from the detail pages — only the
    // listing page's unrecognized string survived the merge.
    //
    // Flag-don't-drop: nothing else on the event is touched, so it still
    // reaches the results UI; only the unroutable calendar target is refused.
    // Fails INERT when no cities config is injected — a missing dependency
    // must never silently erase every city on every event.
    // Returns the refused string, or '' when nothing was refused.
    refuseUnrecognizedCity(event) {
        if (!event || !this.core) return '';
        const cities = this.core.cities;
        if (!cities || typeof cities !== 'object' || Object.keys(cities).length === 0) return '';
        const raw = typeof event.city === 'string' ? event.city.trim() : '';
        if (!raw || raw.toLowerCase() === 'unknown') return '';
        if (this.isConfiguredCityKey(raw)) return '';
        const title = event.title || 'unknown';
        // A "city" copied out of the event's own street line ("s. broadway"
        // from "PRECINCT 357 S. BROADWAY" on a flyer with no other place
        // words, 2026-10-02) is a street, not a place the page named: it is
        // dropped outright, so the curated door (bar + street) can still
        // say where this is, instead of being parked as a stated city that
        // would make the curated bar a "namesake".
        const fold = (text) => String(text || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
        const foldedCity = fold(raw);
        if (foldedCity && fold(event.address).includes(foldedCity)) {
            event.city = 'unknown';
            console.log(`🗺️ LocationNormalizer: Dropped city "${raw}" for "${title}" — it is part of the street line "${event.address}", not a place name; left for the curated door to decide`);
            return '';
        }
        event._unrecognizedCity = raw;
        event.city = 'unknown';
        console.log(`🗺️ LocationNormalizer: Refused unrecognized city "${raw}" for "${title}" — no configured calendar exists for it; failing closed to "unknown" so curated signals can resolve the real city`);
        return raw;
    }

    // A PROMOTER'S NAME IS NOT A VENUE (2026-10-03). A flyer prints the
    // brand big ("BEARRACUDA LA") and the venue small ("PRECINCT 357 S.
    // BROADWAY"); the model sometimes hands the brand back as the bar.
    // Two facts decide it, nothing guessed:
    //   - the bar is a curated PROMOTER's name (data/promoters.json, name or
    //     alias), optionally followed by a place label — a configured city
    //     key or pattern, or a 2–3 letter abbreviation ("LA", "NYC") — and
    //     is not itself a curated bar;
    //   - the event's numbered street line is the street line of exactly
    //     ONE curated bar (in the event's city when it has one; anywhere
    //     when it does not — and then only when every curated bar at that
    //     line is in one city).
    // Then the venue is that curated bar: bar (and a blank city) are set,
    // stamped barSource 'curated' (it is a curated bar now) and
    // _promoterBar = the old value.
    // Anything less — no registry, an ambiguous door, a name that is more
    // than brand + place — leaves the event as it is.
    replacePromoterBarAtCuratedDoor(event) {
        const core = this.core;
        if (!event || !core || !core.bars || typeof core.bars !== 'object') return false;
        if (typeof core.getPromoterRegistryIndex !== 'function' || typeof core.areSameStreetLine !== 'function') return false;
        const barName = typeof event.bar === 'string' ? event.bar.trim() : '';
        const address = typeof event.address === 'string' ? event.address.trim() : '';
        if (!barName || !address || typeof core.parseAddressForComparison !== 'function' || !core.parseAddressForComparison(address)) return false;
        if (typeof core.findCuratedBarCityByName === 'function') {
            const named = core.findCuratedBarCityByName(barName);
            if (named && !named.ambiguousCities && !named.genericStem && named.city) return false;
        }
        const words = String(barName).toLowerCase().replace(/[^a-z0-9&\s]/g, ' ').split(/\s+/).filter(Boolean);
        const entries = (core.getPromoterRegistryIndex().entries || []);
        const promoterKeys = [];
        for (const indexed of entries) {
            const entry = indexed && indexed.entry ? indexed.entry : indexed;
            const names = [entry && entry.name, ...(entry && Array.isArray(entry.aliases) ? entry.aliases : [])];
            for (const name of names) {
                const key = typeof core.normalizePromoterNameKey === 'function' ? core.normalizePromoterNameKey(name) : '';
                if (key && key.length >= 4) promoterKeys.push(key);
            }
        }
        if (promoterKeys.length === 0) return false;
        const cityWords = new Set();
        for (const [key, city] of Object.entries(core.cities || {})) {
            cityWords.add(key.toLowerCase());
            for (const pattern of (city && Array.isArray(city.patterns) ? city.patterns : [])) cityWords.add(String(pattern).toLowerCase());
            if (city && typeof city.name === 'string') cityWords.add(city.name.toLowerCase());
        }
        const isPlaceLabel = (rest) => {
            if (rest.length === 0) return true;
            if (rest.length > 3) return false;
            const phrase = rest.join(' ');
            if (cityWords.has(phrase) || cityWords.has(rest.join('-'))) return true;
            return rest.length === 1 && /^[a-z]{2,3}$/.test(rest[0]);
        };
        let brand = '';
        for (let cut = words.length; cut >= 1 && !brand; cut--) {
            const key = core.normalizeBarNameKey(words.slice(0, cut).join(' '));
            if (promoterKeys.includes(key) && isPlaceLabel(words.slice(cut))) brand = words.slice(0, cut).join(' ');
        }
        if (!brand) return false;
        const eventCity = typeof event.city === 'string' && event.city.trim() && event.city.trim().toLowerCase() !== 'unknown' ? event.city.trim().toLowerCase() : '';
        const doors = [];
        for (const cityKey of Object.keys(core.bars)) {
            if (eventCity && cityKey !== eventCity) continue;
            for (const bar of (Array.isArray(core.bars[cityKey]) ? core.bars[cityKey] : [])) {
                if (!bar || typeof bar.name !== 'string' || typeof bar.address !== 'string') continue;
                if (core.areSameStreetLine(address, bar.address)) doors.push({ city: cityKey, bar });
            }
        }
        const title = event.title || 'unknown';
        if (doors.length !== 1) {
            if (doors.length > 1) console.log(`🗺️ LocationNormalizer: "${barName}" is the promoter's name, not a venue, but ${doors.length} curated bars answer to "${address}" — left as it is`);
            return false;
        }
        const door = doors[0];
        event._promoterBar = barName;
        event.bar = door.bar.name;
        event.barSource = 'curated';
        if (!eventCity) {
            event.city = door.city;
            event._citySource = 'curated-door';
        }
        console.log(`🗺️ LocationNormalizer: "${title}": the venue "${barName}" is the promoter's name — ${address} is the door of the curated "${door.bar.name}" (${door.city}); that is the venue`);
        return true;
    }

    // Outcome line for a refused city, emitted after the curated backfill
    // rungs have had their chance. Either a curated signal recovered the real
    // city, or the event stays visibly unresolved for a human — never a
    // silently invented calendar target.
    reportRefusedCityOutcome(event, refusedCity) {
        if (!event || !refusedCity) return event;
        const title = event.title || 'unknown';
        const cityNow = typeof event.city === 'string' ? event.city.trim() : '';
        if (cityNow && cityNow.toLowerCase() !== 'unknown') {
            console.log(`🗺️ LocationNormalizer: "${title}" city recovered as "${cityNow}" (${event._citySource || 'curated'}) after refusing "${refusedCity}"`);
            return event;
        }
        console.warn(`⚠️ LocationNormalizer: "${title}" has no resolvable city — the page said "${refusedCity}", no curated bar or site identity claims it; left unresolved for review`);
        return event;
    }

    // Curated-bar → city backfill (fail closed everywhere): fills event.city
    // ONLY when it is missing/empty/"unknown" AND the event's bar matches a
    // curated bar by strict full-name equality (normalizeBarNameKey — the
    // findCuratedBarByName contract, so "Eagle" never claims "Dallas Eagle")
    // in exactly ONE city. A name curated in multiple cities is ambiguous and
    // is never backfilled; a name that is a generic franchise stem (contained
    // inside another curated bar's name key, e.g. "Eagle" ⊂ "Dallas Eagle")
    // is never backfilled either. A present city that differs is NEVER
    // overwritten.
    // When the name decides nothing, the DOOR is asked: the venue name and
    // the event's numbered street line together answer to the curated bars
    // of exactly one city (_citySource 'curated-door').
    // Provenance is stamped via the existing _citySource convention
    // (underscore fields stay out of serialized output).
    backfillCityFromCuratedBar(event) {
        if (!event || !this.core || typeof this.core.findCuratedBarCityByName !== 'function') return event;
        const currentCity = typeof event.city === 'string' ? event.city.trim().toLowerCase() : '';
        if (currentCity && currentCity !== 'unknown') return event;
        const barName = typeof event.bar === 'string' ? event.bar.trim() : '';
        if (!barName) return event;
        let result = this.core.findCuratedBarCityByName(barName);
        // The name alone decided nothing (not a curated name in full, a
        // family stem, or curated in several cities): the DOOR may — the
        // venue name together with the numbered street line the page gave
        // (SharedCore.findCuratedBarCityByDoor).
        // A stem name is decided the same way: GRUNT's Halloween page
        // (2026-09-29) says "at the The Stud 1123 FOLSOM" — a name three
        // other curated bars contain, and that bar's own street line.
        let byDoor = false;
        if ((!result || result.ambiguousCities || result.genericStem)
            && typeof this.core.findCuratedBarCityByDoor === 'function') {
            const door = this.core.findCuratedBarCityByDoor(barName, event.address);
            if (door && !door.ambiguousCities) {
                result = door;
                byDoor = true;
            }
        }
        if (!result) return event;
        const title = event.title || 'unknown';
        // ON A VENUE'S OWN SITE, THE VENUE'S OWN NAME IS THE VENUE
        // (2026-11-09, sf-eagle.com: the listing wrote its venue as "Eagle
        // Bar", "398 12th St" — the one curated bar of that exact name is in
        // another country, and three rows were filed there and re-clocked
        // while the site-identity rung, one step below, never got its turn).
        // A match by NAME ALONE in a city other than the site's is a
        // namesake when the name, without its venue word, is a name the
        // site's OWN curated bar carries ("eagle" in "SF Eagle"): the site is
        // calling itself by its family name. The door (name + street line)
        // answering to the other city is what would make it a party out of
        // town; a name the site's own bar does not share ("Guest Takeover" at
        // another curated bar) still decides as before.
        if (!byDoor && result.city && !result.ambiguousCities && !result.genericStem) {
            const site = this.siteIdentityCity(event);
            if (site && site.city !== String(result.city).toLowerCase() && this.siteOwnBarSharesName(site, barName)) {
                const door = typeof this.core.findCuratedBarCityByDoor === 'function'
                    ? this.core.findCuratedBarCityByDoor(barName, event.address)
                    : null;
                const doorConfirms = Boolean(door && !door.ambiguousCities && door.city === result.city);
                if (!doorConfirms) {
                    console.log(`🗺️ LocationNormalizer: City backfill skipped for "${title}" — "${barName}" matches the curated "${result.bar.name}" in ${result.city} by name only, and the row is on ${site.hostKey}, the site of a curated venue in ${site.city} whose own name it shares — a namesake; the site decides`);
                    return event;
                }
            }
        }
        // The page NAMED a city we do not cover ("seoul", parked on
        // _unrecognizedCity): a bar of the same name curated elsewhere is a
        // namesake, not this venue — whereto.party's Seoul nights at "Bear
        // Cave" were filed under Sitges on the strength of Sitges' Bear Cave
        // (run 2026-09-22). The refusal stays as it was; the event waits as
        // unknown until that city has a calendar.
        // Only a NAMED PLACE counts as stated: a single proper word ("seoul",
        // "lisbon"). A region label ("socal / southwest", Eagle LA's ONYX)
        // names no place and never outranks the venue.
        // …and a listing page whose own address names its place (whereto.party
        // /in/seoul, a city-hub's /events/tokyo/) says the same thing when
        // the model returned no city at all: "Where to party in Seoul" at
        // Bear Cave still went to Sitges (run 20260923-191910).
        const statedOnPage = typeof event._unrecognizedCity === 'string' ? event._unrecognizedCity.trim() : '';
        const fromPage = statedOnPage ? '' : this.placeNameFromSourcePagePath(event._sourcePageUrl, result.city);
        const stated = statedOnPage || fromPage;
        const statedIsPlaceName = /^[\p{L}][\p{L}'’.-]*(?: [\p{L}][\p{L}'’.-]*){0,2}$/u.test(stated);
        if (stated && statedIsPlaceName && !result.ambiguousCities && result.city) {
            const statedElsewhere = stated;
            const statedKey = this.matchCityInText(statedElsewhere) || this.resolveCityKeyQuietly(statedElsewhere) || '';
            if (statedKey !== result.city) {
                console.log(`🗺️ LocationNormalizer: City backfill skipped for "${title}" — the page says "${statedElsewhere}", so the curated "${result.bar.name}" in ${result.city} is a namesake, not this venue`);
                return event;
            }
        }
        if (result.ambiguousCities) {
            console.log(`🗺️ LocationNormalizer: City backfill skipped for "${title}" — bar "${barName}" is curated in multiple cities (${result.ambiguousCities.join(', ')})`);
            return event;
        }
        // Generic-name-stem refusal (run 20260725-170926: truncated bar "Eagle"
        // uniquely matched fort-lauderdale's curated "Eagle" and backfilled
        // that city onto Dallas Eagle events). The curated corpus itself flags
        // the stem — no word lists — so fail closed and leave city unknown.
        if (result.genericStem) {
            console.log(`🗺️ LocationNormalizer: City backfill skipped for "${title}" — bar "${barName}" is a generic name stem (contained in: ${result.containedIn.join(', ')})`);
            return event;
        }
        event.city = result.city;
        event._citySource = byDoor ? 'curated-door' : 'curated-bar';
        console.log(byDoor
            ? `🗺️ LocationNormalizer: Backfilled city "${result.city}" for "${title}" from the curated door of "${result.bar.name}" — venue "${barName}" at "${String(event.address || '').trim()}" is that bar's name and street line`
            : `🗺️ LocationNormalizer: Backfilled city "${result.city}" from curated bar "${result.bar.name}" for "${title}"`);
        if (byDoor) this.fillVenueFromCuratedDoor(event, result.bar, title);
        return event;
    }

    // The door that gave the city names the VENUE too, by name and street
    // line both — so the record takes the curated record's own spelling of
    // them: the bar's curated name ("Precinct" → "Precinct LA"), its full
    // address in place of the bare street line (the same line, by the match
    // itself), and — fill-only — its pin, maps link and handle. Same stamps
    // BarDataNormalizer uses for the same values.
    fillVenueFromCuratedDoor(event, curated, title) {
        if (!event || !curated || typeof curated !== 'object') return false;
        const filled = [];
        const curatedName = typeof curated.name === 'string' ? curated.name.trim() : '';
        if (curatedName && event.bar !== curatedName) {
            event.bar = curatedName;
            event.barSource = 'curated';
            filled.push('bar');
        }
        const curatedAddress = typeof curated.address === 'string' ? curated.address.trim() : '';
        if (curatedAddress && event.address !== curatedAddress) {
            event.address = curatedAddress;
            event.addressSource = 'curated';
            markCuratedVenueField(event, 'address', curated);
            filled.push('address');
        }
        const curatedPin = typeof curated.coordinates === 'string' ? curated.coordinates.trim() : '';
        const hasPin = typeof event.location === 'string' && event.location.trim();
        if (!hasPin && this.isCoordinatePairString(curatedPin)) {
            event.location = curatedPin;
            event.pinSource = 'curated';
            markCuratedVenueField(event, 'location', curated);
            filled.push('location');
        } else if (!hasPin) {
            this.markCuratedAddressForGeocode(event, curated);
        }
        const curatedMaps = typeof curated.googleMaps === 'string' ? curated.googleMaps.trim() : '';
        if (!event.gmaps && curatedMaps) {
            event.gmaps = curatedMaps;
            markCuratedVenueField(event, 'gmaps', curated);
            filled.push('gmaps');
        }
        const curatedInstagram = typeof curated.instagram === 'string' ? curated.instagram.trim() : '';
        if (!event.instagram && curatedInstagram) {
            event.instagram = curatedInstagram;
            markCuratedVenueField(event, 'instagram', curated);
            filled.push('instagram');
        }
        if (filled.length > 0) {
            console.log(`🗺️ LocationNormalizer: Filled ${filled.join(', ')} for "${title}" from curated bar "${curatedName || 'curated bar'}" — the same door that gave the city`);
        }
        return filled.length > 0;
    }

    // Identity-signal city backfill — the rungs BELOW the curated-bar rung
    // above, for events whose page never named a venue at all (run
    // 20260802-135030: seven 3dollarbillbk.com events shipped city "unknown"
    // and routed to a "chunky-dad-unknown" calendar that does not exist. The
    // multi-event segment carried no venue line, so the evidence gate dropped
    // `bar` and the curated-bar rung had nothing to match — while the very
    // same events carried website/url pointing at a host the curated corpus
    // already attributes to a bar).
    //
    // Runs ONLY while the city is missing/empty/"unknown", and stops at the
    // first signal that yields exactly ONE city:
    //   2. site identity — the host of the event's own website/url (or the
    //      page it was extracted from) is claimed by curated bars via their
    //      `website` field. Sister venues sharing one site are NOT ambiguity
    //      (they agree on the city); claimants in different cities ARE — fail
    //      closed and leave the city unresolved, exactly as before.
    //   3. parser config — the running parser declares its own city.
    // Nothing is venue-, host- or city-specific: the curated bars data and
    // the parser config are the only inputs. A resolved city is never
    // overwritten, and provenance is stamped via the existing _citySource
    // convention.
    // The place a listing page's own path names, when that path is a city
    // slug UNDER a locative segment (/in/seoul, /city/tokyo, /events/osaka/)
    // and the slug resolves to a city different from `city` (a slug that IS
    // that city, or no city at all, says nothing). '' otherwise. Structural:
    // no site names, no slug list — the cities config is the only vocabulary
    // besides the page's own path, and an unconfigured slug counts as a
    // stated (unrecognized) place only when it is a plain word.
    // options.placeSegmentsOnly: only the segments that can hold nothing
    // but a place (/in/…, /city/…) — /events/<slug> is as often a party.
    placeNameFromSourcePagePath(sourcePageUrl, city, options = {}) {
        const parsed = this.core && typeof this.core.parseUrl === 'function' ? this.core.parseUrl(String(sourcePageUrl || '')) : null;
        const segments = parsed && typeof parsed.pathname === 'string' ? parsed.pathname.split('/').filter(Boolean) : [];
        const locative = options && options.placeSegmentsOnly
            ? /^(?:in|city|cities|location|locations|area|region)$/i
            : /^(?:in|city|cities|events|location|locations|venues|area|region)$/i;
        for (let i = 1; i < segments.length; i++) {
            if (!locative.test(segments[i - 1])) continue;
            const slug = decodeURIComponent(segments[i]).toLowerCase();
            if (!/^[\p{L}]+(?:-[\p{L}]+)*$/u.test(slug)) continue;
            const words = slug.replace(/-/g, ' ');
            const key = this.matchCityInText(words) || this.resolveCityKeyQuietly(words) || '';
            if (key && key === city) return '';
            return words;
        }
        return '';
    }

    // TRUE when the host of the event's website/url/source page is claimed
    // by curated bars of exactly one city (the same lookup, same order, as
    // backfillCityFromIdentitySignals' first rung).
    siteIdentityNamesOneCity(event) {
        return Boolean(this.siteIdentityCity(event));
    }

    // …and which city, on which host: { city, hostKey, bars } or null (no
    // curated claimant, or claimants in more than one city).
    siteIdentityCity(event) {
        if (!event || !this.core || typeof this.core.findCuratedCityByWebsiteHost !== 'function'
            || typeof this.core.getWebsiteHostKey !== 'function') return null;
        for (const candidate of [event.website, event.url, event._sourcePageUrl]) {
            const hostKey = this.core.getWebsiteHostKey(candidate);
            if (!hostKey) continue;
            const match = this.core.findCuratedCityByWebsiteHost(hostKey);
            if (!match) continue;
            if (match.ambiguousCities || !match.city) return null;
            return { city: String(match.city).toLowerCase(), hostKey, bars: Array.isArray(match.bars) ? match.bars : [] };
        }
        return null;
    }

    // Is this venue name one the site's own curated bar carries? The name's
    // bare key (SharedCore.bareBarNameKey: one venue word — bar, pub, club…
    // — dropped) is contained in the key of a bar that claims the site.
    siteOwnBarSharesName(site, barName) {
        if (!site || !Array.isArray(site.bars) || !this.core || typeof this.core.normalizeBarNameKey !== 'function') return false;
        const key = this.core.normalizeBarNameKey(barName);
        const bareOf = this.core.constructor && typeof this.core.constructor.bareBarNameKey === 'function'
            ? this.core.constructor.bareBarNameKey
            : null;
        const bare = bareOf && key ? bareOf(barName, key) : key;
        if (!bare || bare.length < 4) return false;
        return site.bars.some(bar => {
            const ownKey = bar && typeof bar.name === 'string' ? this.core.normalizeBarNameKey(bar.name) : '';
            return Boolean(ownKey) && ownKey.includes(bare);
        });
    }

    // A NAME WORD NEVER OUTRANKS THE PAGE'S OWN PLACE (2026-12-11). Run
    // 20261211-165919: seven whereto.party rows were filed under nyc — "Emo
    // Afloat" at "Queens Wharf" (from /in/brisbane, cover in AUD), "Room XO
    // Presents Bass Queens" at "ROOM XO Gurgaon", "New Year Celebration" at
    // "2027 at New York Street" — on a word of the title, of the venue's
    // name or of a street line, while the page each row was read from
    // names its place in its own address. When the listing page's path
    // names a place (placeNameFromSourcePagePath) other than the city the
    // word gave:
    //   - a configured city → the row is filed there (_citySource
    //     'page-path');
    //   - a place we do not cover, under a segment that holds nothing but
    //     a place (/in/…, /city/…) → the city is unknown and the place is
    //     parked on _unrecognizedCity, exactly as when the page text
    //     itself names an uncovered city.
    // A hard place fact that agrees with the word (the curated door, an
    // address that names the city as its locality) leaves it alone.
    // Returns true when the reading was changed.
    settleCityAgainstPagePath(event, read) {
        if (!event || !read || !this.core) return false;
        if (read.source !== 'title' && read.source !== 'venue-name' && read.source !== 'address') return false;
        const named = String(read.city || '').toLowerCase();
        if (!named || named === 'unknown' || String(event.city || '').toLowerCase() !== named) return false;
        if (typeof this.core.readCityPlaceFacts === 'function'
            && this.core.readCityPlaceFacts(event).some(fact => fact.city === named)) return false;
        const anyPlace = this.placeNameFromSourcePagePath(event._sourcePageUrl, named);
        if (!anyPlace) return false;
        const title = event.title || 'unknown';
        const where = read.source === 'title' ? 'its title' : read.source === 'venue-name' ? `its venue name "${String(event.bar || '').trim()}"` : `its street line "${String(event.address || '').trim()}"`;
        const key = this.matchCityInText(anyPlace) || this.resolveCityKeyQuietly(anyPlace) || '';
        if (key && key !== named && this.core.cities && this.core.cities[key]) {
            event.city = key;
            event._citySource = 'page-path';
            console.log(`🧭 CITY: "${title}" names ${named} in ${where}, but the page it is listed on is the ${anyPlace} page (${event._sourcePageUrl}) — a name word does not outrank the page's own place; filed under ${key}`);
            return true;
        }
        const place = this.placeNameFromSourcePagePath(event._sourcePageUrl, named, { placeSegmentsOnly: true });
        if (!place || !/^[\p{L}][\p{L}'’.-]*(?: [\p{L}][\p{L}'’.-]*){0,2}$/u.test(place)) return false;
        event.city = 'unknown';
        event._unrecognizedCity = place;
        console.log(`🧭 CITY: "${title}" names ${named} in ${where}, but the page it is listed on is the ${place} page (${event._sourcePageUrl}), a place with no calendar here — a name word does not outrank the page's own place; city left unknown`);
        return true;
    }

    // A CITY READ FROM A NAME WORD IS THE WEAKEST READING (2026-11-09). A
    // title carries a guest's home town, a brand or a drag word as often as a
    // place; a venue's name carries its neighbourhood. Before such a reading
    // stands, three things the source itself says are asked, in this order:
    //   1. THE DOOR — the venue name and the numbered street line together
    //      answer to curated bars of exactly one city
    //      (SharedCore.findCuratedBarCityByDoor). theurbanbear.com: venue
    //      "FLEX HK" (Hell's Kitchen), "455 WEST 51 ST" — "hk" read as
    //      another city's alias, calendar and clock, while the door is a
    //      curated bar's.
    //   2. THE SITE (title words only) — the page is on the site of curated
    //      bars of exactly one city. thelumberyardbar.com: "Two Queens Brunch
    //      at Lumberyard" was filed under the city that has a borough of that
    //      name. The city is reset to unknown and the site-identity rung
    //      below fills city and venue, as for every other row of that site.
    //      A venue-name word is NOT overruled by the site: a venue site
    //      naming another city's venue is announcing a party out of town.
    //   3. THE PAGE — the page has a home city (options.pageCities, read by
    //      SharedCore.readPageCities: most of its placed rows are in one
    //      city), no other row of the page is in the named city, and the
    //      VENUE is known to be in the home city:
    //      - a title word: this row's venue is the venue of another row that
    //        IS in the home city. bearssitges.org: "NOCHE BLANCA con PRAGUE
    //        BEARS en Bear-Village" — the guests' home town, at the village
    //        every other night of the programme is held in. A venue is in
    //        one place; a tour date at its own venue is left alone.
    //      - a venue-name word: the venue's name WITHOUT that word is the
    //        full name of a curated bar of the home city. theurbanbear.com:
    //        "FLEX HK" on a page whose other rows are all in the city that
    //        curates "FLEX" — the word is the bar's neighbourhood, written
    //        the way another city's alias is.
    // Every outcome leaves a line. Returns true when the reading was changed.
    settleNameWordCity(event, read, options = {}) {
        if (!event || !read || !this.core) return false;
        if (read.source !== 'title' && read.source !== 'venue-name') return false;
        const named = String(read.city || '').toLowerCase();
        if (!named || named === 'unknown') return false;
        const title = event.title || 'unknown';
        const where = read.source === 'title' ? 'its title' : `its venue name "${String(event.bar || '').trim()}"`;
        const barName = typeof event.bar === 'string' ? event.bar.trim() : '';

        // 0. THE ROW'S OWN PLACE (title words only). A feed row states where
        //    it is — a zone, a locality — in fields of its own, and a word of
        //    its title is a theme or a destination as often as a place (deck
        //    audit 2026-12-26: "BearFest 2027: Hunk: Miami Heat" at The
        //    Laird, Collingwood, Australia/Melbourne was filed under Miami;
        //    "Western Europe – Barcelona to Amsterdam Cruise" stating
        //    Barcelona under Amsterdam). The title word does not stand when
        //    the row's stated zone keeps a different clock than the named
        //    city's, or when the title also names the row's own locality and
        //    that locality is not the named city. The city goes back to
        //    unknown; the rungs after this one still get their turn.
        if (read.source === 'title') {
            const contradiction = this.titleCityContradictsStatedPlace(event, named);
            if (contradiction) {
                event.city = 'unknown';
                console.log(`🗺️ LocationNormalizer: "${title}" names ${named} in its title, but ${contradiction} — the title word is not the place, city left unknown`);
                return true;
            }
        }

        if (barName && typeof this.core.findCuratedBarCityByDoor === 'function') {
            const door = this.core.findCuratedBarCityByDoor(barName, event.address);
            if (door && !door.ambiguousCities && door.city && door.city !== named) {
                event.city = door.city;
                event._citySource = 'curated-door';
                console.log(`🗺️ LocationNormalizer: "${title}" names ${named} in ${where}, but "${barName}" at "${String(event.address || '').trim()}" is the door of the curated "${door.bar.name}" in ${door.city} — the door decides`);
                this.fillVenueFromCuratedDoor(event, door.bar, title);
                return true;
            }
            if (door && !door.ambiguousCities && door.city === named) return false;
        }

        if (read.source === 'title') {
            const site = this.siteIdentityCity(event);
            if (site && site.city !== named) {
                event.city = 'unknown';
                console.log(`🗺️ LocationNormalizer: "${title}" names ${named} in its title, but it is listed on ${site.hostKey}, the site of a curated venue in ${site.city} — a title word does not outrank the site; the site decides`);
                return true;
            }
            if (site) return false;
        }

        const page = options && options.pageCities && typeof options.pageCities === 'object' ? options.pageCities : null;
        const home = page && page.home && typeof page.home.city === 'string' ? page.home : null;
        if (!home || home.city === named || !barName) return false;
        if (page.counts && page.counts[named] > 1) return false;
        const share = `${home.count} of the page's ${home.placed} placed rows`;
        if (read.source === 'title') {
            const barKey = typeof this.core.normalizeBarNameKey === 'function' ? this.core.normalizeBarNameKey(barName) : '';
            const venueIsAtHome = Boolean(barKey && Array.isArray(page.venuesAtHome) && page.venuesAtHome.includes(barKey));
            if (!venueIsAtHome) return false;
            event.city = home.city;
            event._citySource = 'page-home';
            console.log(`🗺️ LocationNormalizer: "${title}" names ${named} in its title, but its venue "${barName}" is in ${home.city} on another row of the same page, where ${share} are — a venue is in one place; filed under ${home.city}`);
            return true;
        }
        const homeBar = this.findHomeCityBarBehindCityWord(barName, named, home.city);
        if (!homeBar) return false;
        event.city = home.city;
        event._citySource = 'page-home';
        console.log(`🗺️ LocationNormalizer: "${title}" names ${named} in its venue name "${barName}", but without that word the name is the curated "${homeBar.name}" in ${home.city}, where ${share} are — the word is part of the bar's name, not its city; filed under ${home.city}`);
        return true;
    }

    // Why a city named by a title word cannot be this row's place, in
    // words, or '' when the row's own fields do not contradict it. Reads
    // only what the source stated: `_timezoneStated` + `timezone` (the
    // row's own zone key) and `_statedLocality` (its own city key).
    titleCityContradictsStatedPlace(event, namedCity) {
        if (!event || !namedCity || !this.core || !this.core.cities) return '';
        const cityConfig = this.core.cities[namedCity] || this.core.cities[this.foldDiacritics(namedCity)];
        const Core = this.core.constructor;
        const cityZone = cityConfig && typeof cityConfig.timezone === 'string' ? cityConfig.timezone : '';
        const statedZone = event._timezoneStated === true && typeof event.timezone === 'string' ? event.timezone.trim() : '';
        if (cityZone && statedZone && cityZone !== statedZone && Core && typeof Core.zonedWallParts === 'function') {
            const at = event.startDate || Date.now();
            const here = Core.zonedWallParts(at, statedZone);
            const there = Core.zonedWallParts(at, cityZone);
            if (here && there && (here.day !== there.day || here.hour !== there.hour || here.minute !== there.minute)) {
                return `the row states its own zone ${statedZone}, which keeps a different clock than ${namedCity}'s ${cityZone}`;
            }
        }
        const locality = typeof event._statedLocality === 'string' ? event._statedLocality.trim() : '';
        if (locality && locality.length >= 3 && this.matchCityInText(locality) !== namedCity) {
            const foldedTitle = ` ${this.foldDiacritics(String(event.title || '')).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
            const foldedLocality = this.foldDiacritics(locality).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
            if (foldedLocality && foldedTitle.includes(` ${foldedLocality} `)) {
                return `the row states its own locality "${locality}", which the title names too`;
            }
        }
        return '';
    }

    // The curated bar of homeCity whose full name is this venue name with
    // the words that read as namedCity taken out ("FLEX HK" → "FLEX").
    // Exact name match only (SharedCore.findCuratedBarByName); null when the
    // name is nothing but the city word, or no curated bar answers.
    findHomeCityBarBehindCityWord(barName, namedCity, homeCity) {
        if (!this.core || !this.core.cityMappings || !this.core.bars
            || typeof this.core.findCuratedBarByName !== 'function') return null;
        const homeBars = this.core.bars[homeCity];
        if (!Array.isArray(homeBars) || homeBars.length === 0) return null;
        const folded = this.foldDiacritics(barName).replace(/\s+/g, ' ');
        for (const [patterns, city] of Object.entries(this.core.cityMappings)) {
            if (city !== namedCity) continue;
            for (const pattern of patterns.split('|')) {
                const foldedPattern = this.foldDiacritics(pattern).replace(/\s+/g, ' ').trim();
                if (!foldedPattern || !this.matchesCityPattern(folded, foldedPattern)) continue;
                const at = (` ${folded} `).indexOf(` ${foldedPattern} `);
                if (at < 0) continue;
                const rest = (folded.slice(0, at) + ' ' + folded.slice(at + foldedPattern.length)).replace(/\s+/g, ' ').trim();
                if (!rest) continue;
                const bar = this.core.findCuratedBarByName(homeBars, rest);
                if (bar) return bar;
            }
        }
        return null;
    }

    backfillCityFromIdentitySignals(event, options = {}) {
        if (!event || !this.core) return event;
        const currentCity = typeof event.city === 'string' ? event.city.trim().toLowerCase() : '';
        if (currentCity && currentCity !== 'unknown') {
            // The city is settled, but the VENUE may not be: a title that
            // names its city ("BLUF TORONTO" on blackeagletoronto.com, run
            // 20261017-054812 — 6 of 15 kept events with no bar and no pin
            // while their siblings got "Black Eagle Toronto" from this very
            // rung) resolved the city one rung earlier, and the venue fill
            // below never ran because it rode on the city fill. Same curated
            // record, same fail-closed gates, city must agree.
            this.fillVenueFromSiteIdentityInResolvedCity(event, currentCity);
            return event;
        }
        const title = event.title || 'unknown';

        if (typeof this.core.findCuratedCityByWebsiteHost === 'function'
            && typeof this.core.getWebsiteHostKey === 'function') {
            const seenHosts = [];
            for (const candidate of [event.website, event.url, event._sourcePageUrl]) {
                const hostKey = this.core.getWebsiteHostKey(candidate);
                if (!hostKey || seenHosts.includes(hostKey)) continue;
                seenHosts.push(hostKey);
                const match = this.core.findCuratedCityByWebsiteHost(hostKey);
                if (!match) continue;
                if (match.ambiguousCities) {
                    console.log(`🗺️ LocationNormalizer: City backfill skipped for "${title}" — site ${hostKey} is claimed by curated bars in multiple cities (${match.ambiguousCities.join(', ')})`);
                    break;
                }
                const claimedBy = match.bars.map(bar => `"${bar.name}"`).join(', ');
                event.city = match.city;
                event._citySource = 'curated-website';
                console.log(`🗺️ LocationNormalizer: Backfilled city "${match.city}" for "${title}" from site identity ${hostKey} (curated: ${claimedBy})`);
                // The very same curated record that named the city also names
                // the VENUE — take the rest of it too (see below).
                this.fillVenueFromCuratedSiteIdentity(event, match, hostKey, title);
                return event;
            }
        }

        const configuredCity = options && typeof options.parserCity === 'string'
            ? options.parserCity.trim()
            : '';
        if (configuredCity) {
            const normalizedCity = this.normalizeCityName(configuredCity) || configuredCity.toLowerCase();
            event.city = normalizedCity;
            event._citySource = 'parser-config';
            console.log(`🗺️ LocationNormalizer: Backfilled city "${normalizedCity}" for "${title}" from the parser config's declared city`);
        }
        return event;
    }

    // The venue half of the site-identity rung for an event whose city is
    // already known: the host's single curated claimant fills bar, address
    // and pin exactly as fillVenueFromCuratedSiteIdentity does, PROVIDED it
    // sits in the event's own city — a claimant elsewhere says the listing
    // is a venue site announcing a party out of town, and is left alone.
    // Silent when there is nothing to fill (the event names a bar already).
    fillVenueFromSiteIdentityInResolvedCity(event, currentCity) {
        if (!event || !this.core || typeof this.core.findCuratedCityByWebsiteHost !== 'function'
            || typeof this.core.getWebsiteHostKey !== 'function') return false;
        if (typeof event.bar === 'string' && event.bar.trim()) return false;
        const seenHosts = [];
        for (const candidate of [event.website, event.url, event._sourcePageUrl]) {
            const hostKey = this.core.getWebsiteHostKey(candidate);
            if (!hostKey || seenHosts.includes(hostKey)) continue;
            seenHosts.push(hostKey);
            const match = this.core.findCuratedCityByWebsiteHost(hostKey);
            if (!match || match.ambiguousCities) continue;
            if (String(match.city || '').toLowerCase() !== currentCity) {
                console.log(`🗺️ LocationNormalizer: Venue backfill skipped for "${event.title || 'unknown'}" — site ${hostKey} is a curated venue in ${match.city}, the event is in ${currentCity}`);
                return false;
            }
            return this.fillVenueFromCuratedSiteIdentity(event, match, hostKey, event.title || 'unknown');
        }
        return false;
    }

    // Site identity resolves a curated VENUE, not merely a city (run
    // 20260802-222252: "SHOCK Therapy" was backfilled city "dallas" from
    // thedallaseagle.com — whose sole curated claimant is "Dallas Eagle" —
    // and still shipped with no bar, no address and no pin, while every
    // sibling event on that page carried "Dallas Eagle",
    // "525 S Riverfront Blvd, Dallas, TX 75207" and the curated coordinates.
    // Its maps link degraded to a search for the bare word "dallas" instead
    // of the curated place_id). The city fill above and this fill read the
    // SAME curated record, so taking only the city was throwing away data
    // already in hand.
    //
    // Fail closed on every axis:
    //   • more than one curated bar claims the host (sister venues agree on
    //     the CITY but not on which building the event is in) → city only;
    //   • the event already names a bar → left alone entirely (whatever the
    //     page said outranks an inference from the host);
    //   • the event carries a street address that is NOT this venue's → it is
    //     a party at another venue announced on this site → left alone;
    //   • every field is FILL-ONLY: a value the event already carries is
    //     never replaced.
    // Provenance is honest: the bar is stamped 'venue-site-identity' (the
    // host pointed at it), while address and pin are stamped 'curated'
    // because they are the curated record verbatim — the same stamps
    // BarDataNormalizer uses for the same values.
    // Returns true when the event was modified.
    fillVenueFromCuratedSiteIdentity(event, match, hostKey, title) {
        if (!event || !match) return false;
        const bars = (Array.isArray(match.bars) ? match.bars : [])
            .filter(bar => bar && typeof bar.name === 'string' && bar.name.trim());
        if (bars.length === 0) return false;
        if (bars.length > 1) {
            console.log(`🗺️ LocationNormalizer: Venue backfill skipped for "${title}" — site ${hostKey} is claimed by ${bars.length} curated bars (${bars.map(bar => `"${bar.name}"`).join(', ')})`);
            return false;
        }
        const curated = bars[0];
        if (typeof event.bar === 'string' && event.bar.trim()) return false;
        const existingAddress = typeof event.address === 'string' ? event.address.trim() : '';
        // …or the same numbered street door, however the floor, the city
        // tail or the ZIP is typed (SharedCore.isCuratedBarDoor).
        const sameDoor = existingAddress && this.core && typeof this.core.isCuratedBarDoor === 'function'
            && this.core.isCuratedBarDoor(curated, existingAddress, event.location);
        if (existingAddress && !sameDoor && !this.addressesAgree(existingAddress, curated.address)) {
            console.log(`🗺️ LocationNormalizer: Venue backfill skipped for "${title}" — its address "${existingAddress}" is not curated "${curated.name}"'s address`);
            return false;
        }
        const filled = [];
        event.bar = curated.name.trim();
        event.barSource = 'venue-site-identity';
        filled.push('bar');
        const curatedAddress = typeof curated.address === 'string' ? curated.address.trim() : '';
        if (!existingAddress && curatedAddress) {
            event.address = curatedAddress;
            event.addressSource = 'curated';
            markCuratedVenueField(event, 'address', curated);
            filled.push('address');
        }
        const curatedPin = typeof curated.coordinates === 'string' ? curated.coordinates.trim() : '';
        const hasPin = typeof event.location === 'string' && event.location.trim();
        if (!hasPin && this.isCoordinatePairString(curatedPin)) {
            event.location = curatedPin;
            event.pinSource = 'curated';
            markCuratedVenueField(event, 'location', curated);
            filled.push('location');
        } else if (!hasPin) {
            // Same handoff the BarDataNormalizer rung makes: this curated
            // record names the venue and its address but carries no pin, so
            // the async geocode rung gets the CURATED address.
            this.markCuratedAddressForGeocode(event, curated);
        }
        const curatedMaps = typeof curated.googleMaps === 'string' ? curated.googleMaps.trim() : '';
        if (!event.gmaps && curatedMaps) {
            event.gmaps = curatedMaps;
            markCuratedVenueField(event, 'gmaps', curated);
            filled.push('gmaps');
        }
        const curatedInstagram = typeof curated.instagram === 'string' ? curated.instagram.trim() : '';
        if (!event.instagram && curatedInstagram) {
            event.instagram = curatedInstagram;
            markCuratedVenueField(event, 'instagram', curated);
            filled.push('instagram');
        }
        console.log(`🗺️ LocationNormalizer: Filled ${filled.join(', ')} for "${title}" from curated bar "${curated.name}" — the same site-identity match that gave the city (${hostKey})`);
        return true;
    }

    // Token-level address agreement for the venue backfill above: the same
    // normalization the merge address rungs use (SharedCore.normalizeAddressTokens
    // — case/punctuation/abbreviation tolerant), with containment either way so
    // a fragment ("525 S Riverfront Blvd") agrees with the full curated line.
    // Falls back to a plain comparison when the core helper is absent, and
    // fails closed (false) whenever either side is missing.
    addressesAgree(a, b) {
        const left = String(a || '').trim();
        const right = String(b || '').trim();
        if (!left || !right) return false;
        if (this.core && typeof this.core.normalizeAddressTokens === 'function') {
            const leftTokens = this.core.normalizeAddressTokens(left).join(' ');
            const rightTokens = this.core.normalizeAddressTokens(right).join(' ');
            if (!leftTokens || !rightTokens) return false;
            return leftTokens === rightTokens
                || leftTokens.includes(rightTokens)
                || rightTokens.includes(leftTokens);
        }
        return left.toLowerCase() === right.toLowerCase();
    }

    extractCityFromEvent(event) {
        return this.readCityFromEvent(event).city;
    }

    // The city AND the rung that gave it: 'stated' (the record's own city
    // field), 'venue-name' (a word of the venue's name), 'venue-address',
    // 'address', 'title' (a word of the title), 'text' (prose, context-free
    // records only) or '' (unknown). The two NAME-WORD readings are the
    // weakest — a title names a guest, a brand or a tour as often as a place,
    // a venue's name carries its neighbourhood — and settleNameWordCity gives
    // the door, the site and the page their say before one stands.
    // options.quiet: a probe (the page pre-pass) — no log lines, no warning.
    readCityFromEvent(event, options = {}) {
        const quiet = Boolean(options && options.quiet);
        if (event.city) {
            const normalizedCity = quiet ? this.resolveCityKeyQuietly(String(event.city)) : this.normalizeCityName(String(event.city));
            return { city: normalizedCity, source: 'stated' };
        }

        if (!this.core || !this.core.cityMappings) return { city: 'unknown', source: '' };

        // Diacritic-folded on BOTH sides so "Montréal" in a title/venue
        // matches the unaccented "montreal" pattern (run 20260727-145617),
        // and word-boundary aware so "TRANSFERABLE" is not an "sf" venue
        // (see matchesCityPattern).
        // A title names a brand or a tour as often as a place ("GRUNT (SF)"
        // at a Brooklyn venue, cmoneverybody.com, trial 2026-09-12: routed
        // to sf): the venue's name and the address decide first; the title
        // only when neither names a city.
        const cityFromTitle = this.matchCityInText(event.title);

        const cityFromVenueName = this.matchCityInText(event.bar);
        if (cityFromVenueName) {
            return { city: cityFromVenueName, source: 'venue-name' };
        }

        if (event.venue?.address) {
            const address = event.venue.address;
            const cityFromAddress = address.city || address.localized_area_display || '';
            if (cityFromAddress) {
                return { city: quiet ? this.resolveCityKeyQuietly(cityFromAddress) : this.normalizeCityName(cityFromAddress), source: 'venue-address' };
            }
        }

        if (event.address) {
            const cityFromAddress = this.extractCityFromAddress(event.address);
            if (cityFromAddress) {
                if (!quiet && cityFromTitle && cityFromTitle !== cityFromAddress) {
                    console.log(`🗺️ LocationNormalizer: "${String(event.title || '').trim()}" names ${cityFromTitle} but its address is in ${cityFromAddress} — the address decides`);
                }
                return { city: cityFromAddress, source: 'address' };
            }
        }

        // Free description text is NOT authoritative for routing. Every rung
        // above is location context the source asserts ABOUT this event —
        // title, venue name, venue/event address. A description is prose, and
        // prose names other cities for reasons that have nothing to do with
        // where the event happens:
        //   • "DJ TK (TORONTO) pumps the floor" — a visiting DJ's home city.
        //     A Puerto Vallarta bear-week party shipped to chunky-dad-toronto
        //     and had its times re-anchored to America/Toronto (run 20260804).
        //   • "resident drag queens" — the nyc pattern "queens", matched in
        //     plain prose, sent a Blue Chairs Resort (PV) party to nyc.
        // Neither is a substring accident; both are word-boundary CLEAN, so
        // fix 1 cannot help. The deterministic rule is precedence, not
        // cleverness: when the event carries ANY venue/address context of its
        // own and that context does not resolve, the description does not get
        // to overrule the silence — 'unknown' is the honest answer and the
        // curated-bar / site-identity / parser-config backfills downstream
        // still get their turn at it. Only a truly context-free event (no
        // venue name, no address of any kind) falls through to the prose.
        if (cityFromTitle) {
            return { city: cityFromTitle, source: 'title' };
        }

        const hasVenueContext = Boolean(
            (typeof event.bar === 'string' && event.bar.trim())
            || (event.venue && (event.venue.name || event.venue.address))
            || (typeof event.address === 'string' && event.address.trim())
        );

        if (hasVenueContext) {
            const title = String(event.title || event.name || '').trim();
            if (!quiet) console.log(`🗺️ LocationNormalizer: No city from title/venue/address for "${title || 'untitled'}" — description text is not authoritative for routing, leaving city unknown`);
            return { city: 'unknown', source: '' };
        }

        // The site the event came from is context too. A card on a curated
        // venue's OWN site names no venue because it is the venue — and its
        // blurb names other cities freely ("Coming off his set at Market Days
        // Chicago…" on precinctdtla.com sent a Los Angeles night to the
        // Chicago calendar, clock and all). When the site identity resolves
        // to one city, the prose stays out of it and the identity backfill
        // below fills city AND venue.
        if (this.siteIdentityNamesOneCity(event)) {
            return { city: 'unknown', source: '' };
        }

        const searchText = `${event.title || event.name || ''} ${event.description || ''} ${event.bar || ''}`;
        const cityFromText = this.extractCityFromText(searchText);
        if (cityFromText) {
            return { city: cityFromText, source: 'text' };
        }

        return { city: 'unknown', source: '' };
    }

    // Silent half of normalizeCityName: mapping resolution with NO warning.
    // Split out because extractCityFromAddress PROBES an address's first
    // component with it, and the warn below then reported street lines as
    // "Unknown city" — run 20260802-220918 logged
    // `Unknown city "619 e pine" (no mapping or timezone)` for an event whose
    // city was never anything but "unknown" (the probe's own guard rejects a
    // non-configured candidate two lines later). That false alarm reads as
    // "an address string was loaded into city" and it never was.
    // Returns the canonical city key, or the lowercased input when nothing
    // maps (the caller decides what that means).
    resolveCityKeyQuietly(cityName) {
        if (!cityName || typeof cityName !== 'string' || !this.core || !this.core.cityMappings) return null;

        const normalized = cityName.toLowerCase().trim();
        // Diacritic-folded on BOTH sides: "Montréal"/"MONTRÉAL" must resolve
        // to the montreal key (run 20260727-145617); unaccented input folds
        // to itself so ASCII matching is byte-identical.
        const folded = this.foldDiacritics(cityName);

        for (const [patterns, city] of Object.entries(this.core.cityMappings)) {
            const patternList = patterns.split('|');
            if (patternList.includes(normalized) || patternList.some(pattern => this.foldDiacritics(pattern) === folded)) {
                return city;
            }
        }
        return normalized;
    }

    // Normalize city name to lowercase, handle common variations
    normalizeCityName(cityName) {
        const normalized = this.resolveCityKeyQuietly(cityName);
        if (normalized === null) return null;
        const folded = this.foldDiacritics(cityName);

        if (normalized && this.core.cities && !this.core.cities[normalized] && !this.core.cities[folded]) {
            this.core.warnOnce(`city:${normalized}`, `⚠️ LocationNormalizer: Unknown city "${normalized}" (no mapping or timezone)`);
        }
        return normalized;
    }
}


// Forward-geocode candidates farther than this from the event city's center are
// rejected: a candidate 50+ km away is a same-named street/place in another city.
const CITY_CENTER_RADIUS_KM = 50;

// Hard cap on Nominatim requests per event for the forward-geocode retry
// ladder. 6 covers the full ladder (name+address, canonical address,
// unit/suite strip, postal/country strip, directional strip, venue-name
// rescue). It was 5 before the name-led rung was added in front; raising it by
// exactly one keeps every rung that existed then reachable — capping at 5
// would have silently dropped the venue+city rescue for address-bearing
// events. The added request only exists when an event has BOTH a bar and an
// address, and only fires when the name-led query returns nothing; every request
// stays 1.1s-throttled and later rungs only fire after earlier ones return
// nothing usable. A single US Census rescue request (US-looking addresses
// only) and a single Photon rescue request may follow when every Nominatim
// rung fails; both share the same rate limiter. Never raise this without
// revisiting the rate-limit budget.
const MAX_GEOCODE_QUERIES_PER_EVENT = 6;

// POI-adopted pins only: how far apart the reverse-geocoded house number and
// the adopted address's house number may sit (same street) before the reverse
// cross-check refuses the pin. Two map providers routinely interpolate the
// SAME building to nearby numbers (run 20260723-152928: Apple said "75
// Warrenton St" for OSM's "79 Warrenton Street" — the pin was refused and the
// event ended with neither address nor pin). 20 covers provider interpolation
// drift without accepting a different block. Regular address-geocoded pins
// keep the strict exact-house comparison.
const POI_PIN_HOUSE_NUMBER_TOLERANCE = 20;

// How far a page's maps-link pin (the ll= param a ticketing page publishes,
// harvested by the AI web parser behind its venue-identity guard) may sit from
// the pin the pipeline actually accepted before the disagreement is worth a
// human's attention. The measured spread decides it:
//   - Royal Vauxhall Tavern: ll= vs geocode  6 m — the same building;
//   - Horizon:               ll= is 181 m from truth (the right venue, coarse
//     platform geocode) — an imprecise pin, not a wrong one;
//   - Westminster Pier:      ll= is 936 m from truth, on a DIFFERENT pier —
//     the platform geocoded the street loosely and landed at Embankment Pier.
// 300 m clears the worst observed BENIGN error (181 m) with room, and sits
// well under the wrong-venue case (936 m), so the line fires for "these are
// different places" and stays quiet for "same place, coarser pin". It only
// governs a LOG: the accepted pin never changes because of it.
const MAPS_LINK_CONFLICT_METERS = 300;

// Street-type words a trailing directional can follow ("Cheshire Bridge Rd NE").
const GEOCODE_STREET_TYPE_WORDS = 'Street|St|Road|Rd|Avenue|Ave|Boulevard|Blvd|Drive|Dr|Lane|Ln|Way|Place|Pl|Court|Ct|Parkway|Pkwy|Highway|Hwy';
// Longest alternatives first so "Northeast" matches before "North".
const GEOCODE_DIRECTIONAL_WORDS = 'Northeast|Northwest|Southeast|Southwest|North|South|East|West|NE|NW|SE|SW|N|S|E|W';
// Nominatim result kinds that are administrative areas rather than a concrete
// venue or address. A simplified/fallback query reduced to a place name (e.g.
// "Brooklyn, nyc") happily matches the admin area itself; its centroid is a
// wrong-but-plausible coordinate that wins merges downstream — worse than no
// coordinates at all (observed 2026-07-14: "325 Franklin Ave, Brooklyn, NY
// 11238, USA" stored the Brooklyn borough centroid, ~4 km from the venue).
const GEOCODE_ADMIN_AREA_TYPES = [
    'city', 'borough', 'suburb', 'neighbourhood', 'quarter', 'town', 'village',
    'state', 'county', 'municipality', 'district', 'city_district', 'postcode'
];

// Forward-geocode grade tiers, shared between Nominatim (class/type/addresstype
// plus address.house_number) and Photon (osm_key/osm_value plus housenumber):
//   exact  — a concrete venue/building or a house-numbered address match.
//   street — a road-level match; tolerable only when the input address carries
//            no house number (or the verification mode allows flagged accepts).
//   coarse — a city/borough/suburb/state centroid. A coarse pin is always
//            worse than no pin and is refused in EVERY verification mode.
const GEOCODE_EXACT_GRADE_CLASSES = [
    'building', 'amenity', 'shop', 'leisure', 'tourism', 'office', 'club', 'craft', 'nightclub'
];
const GEOCODE_STREET_GRADE_TYPES = ['road', 'street', 'pedestrian'];
const GEOCODE_COARSE_GRADE_TYPES = [
    'city', 'town', 'village', 'suburb', 'neighbourhood', 'quarter', 'borough',
    'state', 'county', 'postcode', 'country'
];

// Street abbreviations expanded on BOTH sides of the reverse cross-check so
// "Folsom St" / "Folsom Street" and "E" / "East" compare equal.
const GEOCODE_ABBREVIATION_EXPANSIONS = {
    st: 'street', ave: 'avenue', blvd: 'boulevard', rd: 'road', dr: 'drive',
    ln: 'lane', hwy: 'highway', pl: 'place', ct: 'court',
    e: 'east', w: 'west', n: 'north', s: 'south'
};
// Overlap on generic street-type/directional words alone never proves two
// street names match ("Mission Street" vs "Folsom Street" share "street").
const GEOCODE_GENERIC_STREET_TOKENS = [
    'street', 'avenue', 'boulevard', 'road', 'drive', 'lane', 'highway',
    'place', 'court', 'east', 'west', 'north', 'south', 'way', 'the'
];

// Generic venue-type words stripped SYMMETRICALLY from the tail of both sides
// of the geo-POI ↔ bar comparison ("Massive" matches the map POI "Massive
// Nightclub"), only ever when a non-empty remainder is left. The remainder
// must equal the other side token-for-token — never a substring — so "Eagle"
// can't claim "Eagle Creek Cafe".
const GEOCODE_GENERIC_VENUE_SUFFIXES = [
    'nightclub', 'club', 'bar', 'lounge', 'theater', 'theatre', 'tavern', 'pub', 'hall'
];

// Unit/suite decoration ("Suite 200", "#4", "#UNIT 114", "Apt 5B", "Fl. 2")
// that chokes Nominatim's free-text parser; stripped as its own retry rung.
// Three alternatives (2026-07-15 run findings shaped each one):
//   1. "#" markers, optionally naming the unit kind — "#UNIT 114" must go
//      entirely (stripping only "#UNIT" left a dangling "114").
//   2. Bare unit words with their following token, or trailing with NO token
//      before a comma/end ("333 S Palm Canyon Dr Unit, Palm Springs").
//   3. Dotted "fl."/"rm." abbreviations — the dot is REQUIRED so a state+ZIP
//      tail like ", FL 33101" never matches ("floor"/"room" stay bare words).
// Word tokens are boundary-guarded so street names like "Halsted", "Steiner"
// or "Sainte-Catherine" pass through untouched.
const GEOCODE_UNIT_TOKEN_RE = new RegExp(
    ',?\\s*(?:' +
        '#\\s*(?:(?:ste|suite|apt|unit|floor|room)\\b\\.?\\s*)?[^\\s,]*' +
        '|(?:ste|suite|apt|unit|floor|room)\\b\\.?(?:\\s+[^\\s,]+|(?=\\s*(?:,|$)))' +
        '|(?:fl|rm)\\.\\s*[^\\s,]+' +
    ')',
    'gi'
);

// Leading street number ("1192 Folsom St"). Used only to decide whether a
// street-grade pin is tolerable for this input — a house-numbered address
// deserves better than a road centroid.
const GEOCODE_HOUSE_NUMBER_RE = /(^|\s)\d+[a-z]?\s+\S/i;

// Any street-type word on its own word boundary ("Folsom St", "Mt Nebo Rd").
// Together with GEOCODE_HOUSE_NUMBER_RE this decides whether an INPUT address
// carries street-level detail at all — see isStreetSpecificAddress.
const GEOCODE_STREET_TYPE_WORD_RE = new RegExp(`\\b(?:${GEOCODE_STREET_TYPE_WORDS})\\b`, 'i');

// A directional that FOLLOWS a street-type word and ends the address or a
// comma-separated segment ("...Cheshire Bridge Rd NE", "...Road Northeast,
// Atlanta"). Nominatim's free-text parser returns 0 results for these
// (verified live 2026-07-12). Directional PREFIXES that are part of the
// street name ("3702 N Halsted", "722 E Burnside") never match: there the
// directional precedes the name instead of following a street type.
const GEOCODE_TRAILING_DIRECTIONAL_RE = new RegExp(
    `\\b((?:${GEOCODE_STREET_TYPE_WORDS})\\.?)\\s+(?:${GEOCODE_DIRECTIONAL_WORDS})\\.?(?=\\s*(?:,|$))`,
    'gi'
);

class OpenStreetMapNormalizer extends BaseNormalizer {
    constructor(core) {
        super(core);
        this.lastRequestTime = 0;
        this.memoryCache = {}; // In-memory cache for this run
    }

    async delayForRateLimit() {
        const now = Date.now();
        const timeSinceLastRequest = now - this.lastRequestTime;
        const minimumDelay = 1100; // 1.1 seconds (Nominatim allows 1 request per second max)

        if (timeSinceLastRequest < minimumDelay) {
            const delay = minimumDelay - timeSinceLastRequest;
            await new Promise(resolve => {
                if (typeof setTimeout !== 'undefined') {
                    setTimeout(resolve, delay);
                } else if (typeof Timer !== 'undefined') {
                    const timer = new Timer();
                    timer.timeInterval = delay;
                    timer.schedule(() => resolve());
                } else {
                    resolve();
                }
            });
        }
        this.lastRequestTime = Date.now();
    }

    getLookupAnswerTtlDays() {
        const ctor = this.core && this.core.constructor;
        const days = ctor ? Number(ctor.LOOKUP_ANSWER_TTL_DAYS) : NaN;
        return Number.isFinite(days) && days > 0 ? days : 365;
    }

    async checkPersistentCache(url, httpAdapter) {
        if (!httpAdapter || typeof httpAdapter.getPageCacheConfig !== 'function' || typeof httpAdapter.readCachedPage !== 'function') {
            return null;
        }
        try {
            // The answer cache first (kept while used); an adapter without one
            // answers from its page cache as before.
            const answers = typeof httpAdapter.getAnswerCacheConfig === 'function'
                ? httpAdapter.getAnswerCacheConfig(this.getLookupAnswerTtlDays())
                : null;
            const config = answers && answers.enabled ? answers : httpAdapter.getPageCacheConfig();
            if (config && config.enabled) {
                const cached = await httpAdapter.readCachedPage(url, config);
                if (cached && cached.html) {
                    try {
                        return JSON.parse(cached.html);
                    } catch (e) {
                        return null;
                    }
                }
            }
        } catch (e) {
            // Ignore cache read errors
        }
        return null;
    }

    // Input-specificity gate for geocode-backed reviewer proposals: an address
    // without street-level detail ("Poconos, PA", "LA NOGALERA, Torremolinos")
    // asks a question no geocoder can answer precisely — whatever it returns
    // (even an exact-grade POI) is an arbitrary same-named candidate, never
    // proposal material. Street-specific = a house number OR a street-type word.
    // …or a house number written AFTER the street's name, the order most of
    // Europe and Latin America use ("Holbergs gate 19", "Lázaro Cárdenas
    // 525", "Eisenacher Str. 2"). Read only from the street line — the first
    // comma segment — so a postcode after a town is never a house number.
    // Until 2026-12-26 such an address counted as vague and a map place
    // found by the venue's name replaced it: norwaybears.com stated
    // "Ophelia Bar, Holbergs gate 19" and four cards shipped "Sven Bruns
    // gate, Oslo" (deck audit, run 20261226-094648).
    isStreetSpecificAddress(address) {
        const text = String(address || '');
        if (GEOCODE_HOUSE_NUMBER_RE.test(text) || GEOCODE_STREET_TYPE_WORD_RE.test(text)) return true;
        const streetLine = text.split(',')[0].trim();
        return /\p{L}{3,}\.?\s+\d{1,4}\s?[a-z]?$/iu.test(streetLine);
    }

    // Usable geocode payload: a non-empty array (forward search) or an object
    // (reverse lookup). An empty array is Nominatim's "no results" — a transient
    // bad fetch of one must never be served from the persistent cache for its
    // whole TTL (observed 2026-07-12: cached empty bodies silently skipped
    // Chicago and Provincetown venues that geocode fine live).
    isUsableGeocodeData(data) {
        if (Array.isArray(data)) return data.length > 0;
        return data !== null && data !== undefined && typeof data === 'object';
    }

    // Cache-worthiness hook handed to the adapters via options.isCacheableResponse:
    // an empty-array or unparseable Nominatim body must not be written to the disk
    // cache, and a previously cached one is treated as a miss (self-heals poisoned
    // entries from earlier runs). Adapters apply this generically; only the
    // geocode fetch path passes it, so website page caching is untouched.
    isCacheableGeocodeResponse(responseData) {
        const body = responseData && typeof responseData.html === 'string'
            ? responseData.html
            : (typeof responseData === 'string' ? responseData : null);
        if (body === null) return true; // unknown shape — leave generic caching alone
        try {
            return this.isUsableGeocodeData(JSON.parse(body));
        } catch (e) {
            return false;
        }
    }

    // Human-readable label for cache-bypass logging: the decoded q= parameter
    // when present, else the URL itself (reverse lookups have no q=).
    describeGeocodeQuery(url) {
        const match = /[?&]q=([^&]*)/.exec(String(url || ''));
        if (match) {
            try {
                return decodeURIComponent(match[1]);
            } catch (e) {
                return match[1];
            }
        }
        return String(url || '');
    }

    async fetchDataWithCacheAndRateLimit(url, options, httpAdapter) {
        // 1. Check in-memory cache (per-run: a live-fetched empty result stays
        //    here so the same address is never re-queried within one run)
        if (this.memoryCache[url]) {
            return this.memoryCache[url];
        }

        // 2. Check persistent cache. A cached empty/unusable geocode body is a
        //    poisoned entry from an earlier run — treat it as a miss and refetch.
        const persistentData = await this.checkPersistentCache(url, httpAdapter);
        if (persistentData) {
            if (this.isUsableGeocodeData(persistentData)) {
                this.memoryCache[url] = persistentData;
                return persistentData;
            }
            console.log(`🗺️ OpenStreetMapNormalizer: Ignoring cached empty geocode result for "${this.describeGeocodeQuery(url)}" — refetching`);
        }

        // 2b. A question the geocoder answered "nothing" on two separate runs
        //     is not asked again for the dead-end retry window (see
        //     noteLookupAnswer). One empty answer is never believed — that
        //     is what a throttled or half-failed fetch looks like too.
        if (this.isKnownEmptyLookup(url)) {
            const remembered = [];
            this.memoryCache[url] = remembered;
            return remembered;
        }

        // 3. Not cached, so we must fetch. Delay for rate limit first.
        await this.delayForRateLimit();

        // 4. Fetch the data
        const response = await httpAdapter.fetchData(url, options);
        let data = null;

        if (typeof response === 'string') {
            data = JSON.parse(response);
        } else if (response && response.html) {
            data = JSON.parse(response.html);
        } else if (response && (Array.isArray(response) || typeof response === 'object')) {
            data = response;
        }

        // Save to in-memory cache
        if (data) {
            this.memoryCache[url] = data;
        }
        this.noteLookupAnswer(url, data);

        return data;
    }

    // "NO MATCH" IS AN ANSWER TOO, once it has been given twice. Run
    // 20260929-144519 asked 728 geocoder questions; about 420 came back
    // empty, as they had the run before and the run before that, and they
    // used the host's budget before the new addresses were reached. An empty
    // answer is deliberately never written to the answer cache (one bad fetch
    // must not hide a venue, see isUsableGeocodeData), so the memory lives
    // where the crawler already keeps "fetched fine, yielded nothing": the
    // dead-end store, with its own rules — two misses on separate runs to
    // believe it, asked again after the retry window, forgotten the moment
    // the question gets an answer.
    getLookupDeadEndContext() {
        const core = this.core;
        const context = core && core.deadEndRunContext;
        if (!context || !context.enabled || !context.store) return null;
        if (typeof core.findDeadEndUrlEntry !== 'function' || typeof core.recordDeadEndUrlMiss !== 'function'
            || typeof core.isConfirmedDeadEndEntry !== 'function') return null;
        return context;
    }

    isKnownEmptyLookup(url, nowMs = Date.now()) {
        const context = this.getLookupDeadEndContext();
        if (!context) return false;
        const { entry } = this.core.findDeadEndUrlEntry(context, url);
        if (!entry || !this.core.isConfirmedDeadEndEntry(context, entry)) return false;
        const lastSeenMs = entry.lastSeen ? Date.parse(entry.lastSeen) : NaN;
        const retryMs = Number(context.retryDays) * 24 * 60 * 60 * 1000;
        if (!Number.isFinite(lastSeenMs) || !(retryMs > 0) || (nowMs - lastSeenMs) >= retryMs) return false;
        context.knownEmptyLookups = (Number(context.knownEmptyLookups) || 0) + 1;
        return true;
    }

    noteLookupAnswer(url, data, nowMs = Date.now()) {
        const context = this.getLookupDeadEndContext();
        if (!context) return;
        if (Array.isArray(data) && data.length === 0) {
            const noted = this.core.recordDeadEndUrlMiss(context, url, null, nowMs);
            // Counted, not listed: the run's "Learned N new dead-end URL(s)"
            // line names crawl pages, and hundreds of geocoder questions
            // would bury them.
            if (noted && noted.wasNew && Array.isArray(context.learned)) {
                const at = context.learned.lastIndexOf(this.core.findDeadEndUrlEntry(context, url).key);
                if (at !== -1) context.learned.splice(at, 1);
            }
            context.emptyLookupsNoted = (Number(context.emptyLookupsNoted) || 0) + 1;
            return;
        }
        if (!this.isUsableGeocodeData(data)) return;
        const found = this.core.findDeadEndUrlEntry(context, url);
        if (found.entry) {
            delete context.store[found.key];
            context.dirty = true;
        }
    }

    // Accept a forward-geocode result only when Nominatim's own address details
    // (city/town/village/municipality/county/suburb) or display_name mention the
    // event's city. A mismatch means the query matched a same-named street in a
    // different place entirely — worse than no coordinates at all.
    geocodeResultMatchesCity(result, city) {
        const target = String(city || '').trim().toLowerCase();
        if (!target) return true;
        const details = result && typeof result.address === 'object' && result.address ? result.address : {};
        const candidates = [
            details.city,
            details.town,
            details.village,
            details.municipality,
            details.county,
            details.suburb,
            result ? result.display_name : ''
        ];
        return candidates.some(value => typeof value === 'string' && value.toLowerCase().includes(target));
    }

    // Known city-center coordinates from the cities config (generated from
    // js/city-config.js by tools/generate-scraper-cities.js). Returns
    // { lat, lng } or null when the city is unknown or has no coordinates.
    getCityCenterCoordinates(city) {
        const key = String(city || '').trim();
        if (!key || !this.core || !this.core.cities) return null;
        const cityConfig = this.core.cities[key] || this.core.cities[this.foldDiacritics(key)];
        const coords = cityConfig && cityConfig.coordinates;
        if (!coords) return null;
        const lat = Number(coords.lat);
        const lng = Number(coords.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
        return { lat, lng };
    }

    // Great-circle distance in kilometers between two lat/lon points.
    haversineDistanceKm(lat1, lon1, lat2, lon2) {
        const toRad = deg => (deg * Math.PI) / 180;
        const earthRadiusKm = 6371;
        const dLat = toRad(lat2 - lat1);
        const dLon = toRad(lon2 - lon1);
        const sinLat = Math.sin(dLat / 2);
        const sinLon = Math.sin(dLon / 2);
        const a = sinLat * sinLat + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * sinLon * sinLon;
        return 2 * earthRadiusKm * Math.asin(Math.sqrt(Math.min(1, a)));
    }

    // Rank forward-geocode candidates by distance to the event city's center and
    // return the nearest one inside the acceptance radius, or null. This
    // supersedes the textual city check when center coordinates are known: a
    // textual "portland" match can still be the wrong Portland — distance can't.
    pickNearestGeocodeCandidate(candidates, cityCenter, eventCity, addressLabel) {
        const ranked = [];
        (Array.isArray(candidates) ? candidates : []).forEach((candidate, index) => {
            if (!candidate) return;
            const lat = Number(candidate.lat);
            const lon = Number(candidate.lon);
            if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
            ranked.push({
                index,
                lat: candidate.lat,
                lon: candidate.lon,
                distanceKm: this.haversineDistanceKm(lat, lon, cityCenter.lat, cityCenter.lng)
            });
        });
        if (ranked.length === 0) return null;
        ranked.sort((a, b) => a.distanceKm - b.distanceKm);
        const nearest = ranked[0];
        if (nearest.distanceKm > CITY_CENTER_RADIUS_KM) {
            console.warn(`🗺️ OpenStreetMapNormalizer: All ${ranked.length} geocode candidate${ranked.length === 1 ? '' : 's'} for "${addressLabel}" fall outside ${CITY_CENTER_RADIUS_KM} km of ${eventCity} center (nearest is ${nearest.distanceKm.toFixed(1)} km away) — ignoring coordinates`);
            return null;
        }
        if (ranked.length > 1) {
            console.log(`🗺️ OpenStreetMapNormalizer: ${ranked.length} candidates for "${addressLabel}"; picked #${nearest.index + 1} (${nearest.distanceKm.toFixed(1)} km from ${eventCity} center)`);
        }
        return nearest;
    }

    // True when a Nominatim result is an administrative area (city/borough/
    // suburb/neighbourhood...) rather than a concrete venue or address. Venue
    // matches (class=amenity, addresstype=amenity) are never admin areas.
    isAdminAreaGeocodeResult(result) {
        if (!result || typeof result !== 'object') return false;
        const resultClass = String(result.class || '').toLowerCase();
        const resultType = String(result.type || '').toLowerCase();
        if (resultClass === 'boundary' && resultType === 'administrative') return true;
        if (resultClass === 'place' && GEOCODE_ADMIN_AREA_TYPES.includes(resultType)) return true;
        return GEOCODE_ADMIN_AREA_TYPES.includes(String(result.addresstype || '').toLowerCase());
    }

    // Grade a forward-geocode candidate into the exact/street/coarse tiers (see
    // the tier constants above). Kinds that fit no tier grade as 'street': never
    // silently refused, but suspect enough to flag/replace for a house-numbered
    // input.
    classifyGeocodeGrade(resultClass, resultType, addressType, hasHouseNumber) {
        const cls = String(resultClass || '').toLowerCase();
        const type = String(resultType || '').toLowerCase();
        const addr = String(addressType || '').toLowerCase();
        if (hasHouseNumber || GEOCODE_EXACT_GRADE_CLASSES.includes(cls)) return 'exact';
        if (cls === 'highway' || GEOCODE_STREET_GRADE_TYPES.includes(addr)) return 'street';
        if (GEOCODE_COARSE_GRADE_TYPES.includes(addr) || GEOCODE_COARSE_GRADE_TYPES.includes(type) ||
            cls === 'place' || cls === 'boundary') return 'coarse';
        return 'street';
    }

    gradeNominatimResult(result) {
        if (!result || typeof result !== 'object') return 'coarse';
        const details = result.address && typeof result.address === 'object' ? result.address : {};
        return this.classifyGeocodeGrade(result.class, result.type, result.addresstype, !!details.house_number);
    }

    // "1192 Folsom St Suite 200, San Francisco" → "1192 Folsom St, San
    // Francisco": unit/suite/floor decoration chokes Nominatim's free-text
    // parser. Returns the address unchanged when no unit token is present.
    stripUnitTokens(address) {
        return String(address || '')
            .replace(GEOCODE_UNIT_TOKEN_RE, '')
            .replace(/\s{2,}/g, ' ')
            .replace(/\s+,/g, ',')
            .replace(/^[,\s]+|[,\s]+$/g, '');
    }

    // Lowercased, punctuation-free tokens with street abbreviations expanded —
    // the comparable form used on both sides of the reverse cross-check.
    expandAddressTokens(text) {
        return String(text || '')
            .toLowerCase()
            .replace(/[^a-z0-9\s]/g, ' ')
            .split(/\s+/)
            .filter(Boolean)
            .map(token => Object.prototype.hasOwnProperty.call(GEOCODE_ABBREVIATION_EXPANSIONS, token)
                ? GEOCODE_ABBREVIATION_EXPANSIONS[token]
                : token);
    }

    extractHouseNumber(text) {
        const match = /(^|\s)(\d+[a-z]?)\s+\S/i.exec(String(text || ''));
        return match ? match[2].toLowerCase() : '';
    }

    // Lenient reverse cross-check: compare an Apple placemark (subThoroughfare/
    // thoroughfare/locality/postalCode) against the input address. Returns
    // { matched, got } or null when the two sides share nothing comparable —
    // this is a tripwire, not a parser.
    comparePinToAddress(placemark, address) {
        if (!placemark || typeof placemark !== 'object') return null;
        const clean = value => (typeof value === 'string' || typeof value === 'number') ? String(value).trim() : '';
        const pinHouse = clean(placemark.subThoroughfare).toLowerCase();
        const pinStreet = clean(placemark.thoroughfare);
        const pinLocality = clean(placemark.locality);
        const pinPostal = clean(placemark.postalCode);
        const got = [pinHouse, pinStreet, pinLocality].filter(part => part.length > 0).join(' ') || pinPostal || 'unknown place';
        const inputTokens = this.expandAddressTokens(address);
        const inputHouse = this.extractHouseNumber(address);

        // Street-name comparison: at least one distinctive (non-generic,
        // non-numeric) token of the pin's street must appear in the input.
        // The street-branch result additionally carries streetMatched/
        // pinHouse/inputHouse (additive fields) so the POI-adoption tolerance
        // in confirmGeocodeCandidate can tell "same street, different house
        // number" apart from a genuinely different street.
        const streetTokens = this.expandAddressTokens(pinStreet)
            .filter(token => !GEOCODE_GENERIC_STREET_TOKENS.includes(token) && !/^\d/.test(token));
        if (streetTokens.length > 0 && inputTokens.length > 0) {
            const streetMatch = streetTokens.some(token => inputTokens.includes(token));
            const houseMatch = inputHouse && pinHouse ? inputHouse === pinHouse : true;
            return { matched: streetMatch && houseMatch, got, streetMatched: streetMatch, pinHouse, inputHouse };
        }

        // No street to compare — fall back to postal code, then locality.
        const zipMatch = /\b(\d{5})(?:-\d{4})?\b/.exec(String(address || ''));
        if (zipMatch && pinPostal) {
            return { matched: zipMatch[1] === pinPostal.slice(0, 5), got };
        }
        if (pinLocality && inputTokens.length > 0) {
            const localityTokens = this.expandAddressTokens(pinLocality);
            return { matched: localityTokens.some(token => inputTokens.includes(token)), got };
        }
        return null;
    }

    // Human-readable place of a reverse placemark, for the refusal log line.
    describePlacemarkPlace(placemark) {
        const clean = value => (typeof value === 'string' || typeof value === 'number') ? String(value).trim() : '';
        const parts = [
            clean(placemark && placemark.locality),
            clean(placemark && placemark.subAdministrativeArea),
            clean(placemark && placemark.administrativeArea),
            clean(placemark && placemark.country)
        ].filter(Boolean);
        const unique = [];
        parts.forEach(part => { if (!unique.includes(part)) unique.push(part); });
        return unique.join(', ') || 'an unnamed place';
    }

    // Metro consistency for an accepted pin — the half of the reverse
    // cross-check that comparePinToAddress structurally cannot do.
    //
    // comparePinToAddress compares the placemark to the INPUT ADDRESS STRING.
    // When that string carries no city ("619 E Pine"), its street name matches
    // the same street in any town on earth and the check passes: run
    // 20260802-220918 shipped a Seattle event pinned at
    // 39.2327933, -86.6282171 — southern Indiana, ~3,000 km away — stamped
    // pinSource "geocoded-exact".
    //
    // The placemark's OWN locality is the independent second opinion. It must
    // be corroborated by something the event actually claims: the configured
    // city (its key or any of its patterns), or the address text itself.
    // Consulted ONLY when there is no city center to arbitrate by distance —
    // a configured city with coordinates is already governed by the
    // CITY_CENTER_RADIUS_KM checks on every rung — and only when the placemark
    // names a place at all (no locality → nothing to compare, existing
    // behavior). Fail closed: an uncorroborated locality refuses the pin in
    // every mode but 'off', because "location is always coordinates" makes a
    // 3,000 km pin a data corruption, not a flaggable approximation.
    placemarkLocalityCorroborated(placemark, eventCity, address, cityCenter) {
        if (cityCenter) return true;
        const clean = value => (typeof value === 'string' || typeof value === 'number') ? String(value).trim() : '';
        const locality = clean(placemark && placemark.locality)
            || clean(placemark && placemark.subAdministrativeArea);
        if (!locality) return true;
        const localityTokens = this.expandAddressTokens(locality).filter(token => token.length > 2);
        if (localityTokens.length === 0) return true;

        const addressTokens = this.expandAddressTokens(address);
        if (localityTokens.some(token => addressTokens.includes(token))) return true;

        const cityKey = String(eventCity || '').trim().toLowerCase();
        if (!cityKey || cityKey === 'unknown') return false;
        const names = [cityKey];
        const cityConfig = this.core && this.core.cities
            ? (this.core.cities[cityKey] || this.core.cities[this.foldDiacritics(cityKey)])
            : null;
        if (cityConfig && Array.isArray(cityConfig.patterns)) names.push(...cityConfig.patterns);
        const cityTokens = [];
        names.forEach(name => this.expandAddressTokens(name).forEach(token => {
            if (!cityTokens.includes(token)) cityTokens.push(token);
        }));
        return localityTokens.some(token => cityTokens.includes(token));
    }

    // -----------------------------------------------------------------------
    // Geo-POI harvest + bar corroboration (bar corroboration phase 3): the
    // geocoder responses the pipeline ALREADY fetches name the place at the
    // pinned coordinates; when that map-grade name matches the event's bar,
    // the bar is corroborated by an authority independent of the source page.
    // ZERO new network calls — every name below rides on a response an
    // existing rung fetched anyway.
    // -----------------------------------------------------------------------

    // POI name from a forward-geocode result the ladder picked. Prefer the
    // explicit name field(s); fall back to the leading display_name component,
    // which is the POI for venue hits ("Massive, 619, East Pine Street, …")
    // but the house number for bare-address hits ("619, East Pine Street, …")
    // — leading-digit components are never harvested. Photon results reuse
    // this via { name: properties.name } (no display_name → same guards).
    extractNominatimPoiName(result) {
        if (!result || typeof result !== 'object') return '';
        const clean = value => typeof value === 'string' ? value.trim() : '';
        const explicit = clean(result.name)
            || (result.namedetails && typeof result.namedetails === 'object'
                ? clean(result.namedetails.name)
                : '');
        if (explicit && !/^\d/.test(explicit)) return explicit;
        const first = clean(String(result.display_name || '').split(',')[0]);
        if (first && !/^\d/.test(first)) return first;
        return '';
    }

    // The map's own word for what a place is, from the tag pair both
    // geocoders return (Nominatim class/type, Photon osm_key/osm_value):
    // amenity=restaurant → "restaurant", leisure=bowling_alley → "bowling
    // alley", building=yes → "building". '' when the answer carries none.
    // Reported as the map states it — no list of kinds lives here.
    describeMapPlaceKind(tagKey, tagValue) {
        const clean = value => (typeof value === 'string' ? value.trim().toLowerCase() : '');
        const key = clean(tagKey);
        const value = clean(tagValue);
        const word = value && value !== 'yes' && value !== 'unclassified' ? value : key;
        return /^[a-z][a-z_:-]*$/.test(word) ? word.replace(/[_:]+/g, ' ') : '';
    }

    // POI names from an Apple reverse placemark the cross-check already
    // fetched: `name` plus any `areasOfInterest` entries. Apple sets `name`
    // to the street address line when it knows no POI at the point — leading-
    // digit names and names equal to the thoroughfare are skipped. Cached
    // placemarks from before these fields were harvested simply lack them →
    // empty harvest (fail open).
    extractPlacemarkPoiNames(placemark) {
        if (!placemark || typeof placemark !== 'object') return [];
        const clean = value => typeof value === 'string' ? value.trim() : '';
        const names = [];
        const thoroughfare = clean(placemark.thoroughfare).toLowerCase();
        const name = clean(placemark.name);
        if (name && !/^\d/.test(name) && name.toLowerCase() !== thoroughfare) {
            names.push(name);
        }
        if (Array.isArray(placemark.areasOfInterest)) {
            for (const area of placemark.areasOfInterest) {
                const areaName = clean(area);
                if (areaName && !/^\d/.test(areaName)) names.push(areaName);
            }
        }
        return names;
    }

    // Names attached to an accepted pin: the forward result's POI (exact-grade
    // hits only — a street hit's "name" is the street, not a venue) plus
    // whatever the reverse cross-check placemark exposed.
    collectAcceptedPoiNames(forwardPoiName, confirmed) {
        const names = [];
        if (forwardPoiName) names.push(forwardPoiName);
        if (confirmed && Array.isArray(confirmed.poiNames)) {
            for (const name of confirmed.poiNames) {
                if (name) names.push(name);
            }
        }
        return names;
    }

    // Comparable token list for the POI ↔ bar comparison: lowercase,
    // punctuation → token breaks, leading "the" dropped — the same
    // normalization spirit as shared-core's findCuratedBarByName, kept
    // token-shaped so the generic-suffix rule can demand full-token alignment.
    tokenizePoiBarName(name) {
        // Accents folded first: the letter class below is plain a-z, so
        // "Club Café" lost its last letter ("club caf") and read as another
        // name than the page's "Club Cafe" — a "differs from bar" warning on
        // nine Boston cards (run 20261231) for one accent.
        const tokens = this.foldDiacritics(String(name || ''))
            .replace(/ß/g, 'ss')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, ' ')
            .split(/\s+/)
            .filter(Boolean);
        if (tokens.length > 1 && tokens[0] === 'the') tokens.shift();
        return tokens;
    }

    // Trailing generic-venue word(s) dropped for matching, only when a
    // non-empty remainder is left ("night club" is the one two-token form).
    stripGenericVenueSuffix(tokens) {
        if (tokens.length >= 3 && tokens[tokens.length - 2] === 'night' && tokens[tokens.length - 1] === 'club') {
            return tokens.slice(0, -2);
        }
        if (tokens.length >= 2 && GEOCODE_GENERIC_VENUE_SUFFIXES.includes(tokens[tokens.length - 1])) {
            return tokens.slice(0, -1);
        }
        return tokens;
    }

    // Full-name equality after normalization, with the generic venue suffix
    // stripped symmetrically: "Massive" ↔ "Massive Nightclub" match because
    // the stripped remainder equals the other side exactly; "Eagle" ↔ "Eagle
    // Creek Cafe" never match (no substring/prefix matching).
    poiNameMatchesBar(poiName, barName) {
        const poiTokens = this.tokenizePoiBarName(poiName);
        const barTokens = this.tokenizePoiBarName(barName);
        if (poiTokens.length === 0 || barTokens.length === 0) return false;
        const poiFull = poiTokens.join('');
        const barFull = barTokens.join('');
        if (poiFull === barFull) return true;
        const poiStripped = this.stripGenericVenueSuffix(poiTokens).join('');
        const barStripped = this.stripGenericVenueSuffix(barTokens).join('');
        return poiStripped === barFull || poiFull === barStripped || poiStripped === barStripped;
    }

    // The venue+city rescue rung asks the map for a NAME ("Island House,
    // Miami") and carries no street line. When the event itself states a
    // numbered street ("1129 Fleming St.") and the hit's own addressdetails
    // name a DIFFERENT street ("1428 Collins Avenue"), the hit is a same-named
    // place, not this venue: run 20261226 pinned a Key West pool party on a
    // Miami Beach guest house 250 km away, stamped geocoded-exact, and the
    // POI-name check then "corroborated" the bar with the very name the query
    // had asked for. On the phone the Apple reverse cross-check catches this;
    // a Node run has no reverse geocoder, and the answer already says which
    // street it is on. Returns the hit's street line when it contradicts the
    // stated one, '' otherwise (no road on the hit, nothing comparable, or the
    // same street — a different house number on the same street is left to
    // the existing checks).
    venueRescueHitContradictsStatedStreet(result, address) {
        const details = result && typeof result.address === 'object' && result.address ? result.address : {};
        const clean = value => (typeof value === 'string' || typeof value === 'number') ? String(value).trim() : '';
        const road = clean(details.road) || clean(details.pedestrian);
        if (!road) return '';
        const houseNumber = clean(details.house_number);
        // A stated line carrying the hit's own postcode agrees with it about
        // where the place is ("U-Bhf Schlesisches Tor, 10997 Berlin" names a
        // station and a postcode, no street; the hit on Oppelner Straße, 10997
        // is that venue).
        const postcode = clean(details.postcode).toLowerCase();
        if (postcode && postcode.length >= 4
            && String(address || '').toLowerCase().split(/[^a-z0-9-]+/).includes(postcode)) return '';
        // Accents folded on both sides: "Münchener Straße" on the map and
        // "Munchener Str." on the page are one street.
        const fold = value => this.foldDiacritics(String(value || '')).replace(/ß/g, 'ss');
        const comparison = this.comparePinToAddress({ thoroughfare: fold(road), subThoroughfare: houseNumber }, fold(address));
        if (!comparison || comparison.streetMatched !== false) return '';
        return houseNumber ? `${houseNumber} ${road}` : road;
    }

    // Street address assembled from a Nominatim result's addressdetails
    // components: house number + road, then locality (city/town/village/
    // municipality), then state when present. Returns '' when the details name
    // no road — a POI without a street line is not adoptable address material.
    assembleNominatimPoiAddress(result) {
        const details = result && typeof result.address === 'object' && result.address ? result.address : {};
        const clean = value => (typeof value === 'string' || typeof value === 'number') ? String(value).trim() : '';
        const road = clean(details.road);
        if (!road) return '';
        const houseNumber = clean(details.house_number);
        const streetLine = houseNumber ? `${houseNumber} ${road}` : road;
        const locality = clean(details.city) || clean(details.town) || clean(details.village) || clean(details.municipality);
        return [streetLine, locality, clean(details.state)].filter(Boolean).join(', ');
    }

    // Photon flavor of the same assembly: street/housenumber/city properties.
    assemblePhotonPoiAddress(props) {
        const clean = value => (typeof value === 'string' || typeof value === 'number') ? String(value).trim() : '';
        const street = clean(props && props.street);
        if (!street) return '';
        const houseNumber = clean(props && props.housenumber);
        const streetLine = houseNumber ? `${houseNumber} ${street}` : street;
        return [streetLine, clean(props && props.city)].filter(Boolean).join(', ');
    }

    // In-range venue-rescue candidates ordered nearest-first. Mirrors
    // pickNearestGeocodeCandidate's distance rule when the city has known
    // center coordinates; otherwise the textual city check applies and the
    // response order is kept. Input entries are { result, grade } pairs that
    // already passed the grade gate (coarse candidates never reach here).
    rankVenueRescueCandidates(gradedEntries, cityCenter, eventCity) {
        const ranked = [];
        for (const entry of Array.isArray(gradedEntries) ? gradedEntries : []) {
            if (!entry || !entry.result) continue;
            const lat = Number(entry.result.lat);
            const lon = Number(entry.result.lon);
            if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
            if (cityCenter) {
                const distanceKm = this.haversineDistanceKm(lat, lon, cityCenter.lat, cityCenter.lng);
                if (distanceKm > CITY_CENTER_RADIUS_KM) continue;
                ranked.push({ result: entry.result, grade: entry.grade, distanceKm });
            } else {
                if (eventCity && !this.geocodeResultMatchesCity(entry.result, eventCity)) continue;
                ranked.push({ result: entry.result, grade: entry.grade, distanceKm: 0 });
            }
        }
        ranked.sort((a, b) => a.distanceKm - b.distanceKm);
        return ranked;
    }

    // Venue-POI adoption pick (Part of the venue+city rescue rung): the
    // nearest in-range candidate whose map POI name MATCHES the bar
    // (poiNameMatchesBar — full-name equality with symmetric generic-suffix
    // stripping, never prefix/substring). Returns { candidate, result,
    // poiName } or null. Generic/administrative hits can never reach here —
    // the grade gate already refused them as coarse.
    findVenuePoiAdoption(rankedEntries, barName) {
        const bar = typeof barName === 'string' ? barName.trim() : '';
        if (!bar) return null;
        for (const entry of Array.isArray(rankedEntries) ? rankedEntries : []) {
            const poiName = this.extractNominatimPoiName(entry.result);
            if (poiName && this.poiNameMatchesBar(poiName, bar)) {
                return {
                    candidate: { lat: entry.result.lat, lon: entry.result.lon, grade: entry.grade },
                    result: entry.result,
                    poiName
                };
            }
        }
        return null;
    }

    // Venue-name fusion detection (flag-only, run 20260723-140457: the flyer
    // listed the venues AQUA and EMPORIO on adjacent lines and extraction
    // fused them into bar "Aqua Emporio" — a venue that does not exist, while
    // the map knows "Aqua Club" ~40 m from the pin). When the FULL bar name
    // fails POI matching but a token PREFIX of it (first 1..n-1 whitespace
    // tokens, ≥3 chars, longest first) matches a returned POI name under the
    // same poiNameMatchesBar semantics, flag it for manual review — NO
    // auto-correction, and only candidates from queries ALREADY made are
    // consulted (zero extra requests). Single-token bars never flag; a
    // full-name match never flags. Fires at most once per event (flags) and
    // records `_geoPoiFusion` for the results-UI evidence panel.
    maybeFlagVenueNameFusion(event, poiNames, flags) {
        if (!event || typeof event !== 'object') return;
        if (flags && flags.fusionFlagged) return;
        const bar = typeof event.bar === 'string' ? event.bar.trim() : '';
        if (!bar) return;
        const barTokens = bar.split(/\s+/).filter(Boolean);
        if (barTokens.length < 2) return;
        const names = [];
        for (const name of Array.isArray(poiNames) ? poiNames : []) {
            const cleanName = typeof name === 'string' ? name.trim() : '';
            if (cleanName && !names.includes(cleanName)) names.push(cleanName);
        }
        if (names.length === 0) return;
        if (names.some(name => this.poiNameMatchesBar(name, bar))) return;
        for (let count = barTokens.length - 1; count >= 1; count -= 1) {
            const prefix = barTokens.slice(0, count).join(' ');
            if (prefix.replace(/[^A-Za-z0-9]/g, '').length < 3) continue;
            const matchedName = names.find(name => this.poiNameMatchesBar(name, prefix));
            if (matchedName) {
                if (flags) flags.fusionFlagged = true;
                event._geoPoiFusion = { poi: matchedName, prefix };
                const title = event.title || 'unknown';
                console.warn(`🗺️ GEOCODE VERIFY: "${title}" bar "${bar}" may fuse multiple venue names — map knows "${matchedName}" (matches "${prefix}"); verify manually`);
                return;
            }
        }
    }

    // After a pin is accepted, map POI names vouch for the event's bar:
    //   match → an unstamped or `uncorroborated` bar upgrades to
    //           barSource 'geo-poi'; the equal-or-higher-trust stamps
    //           (curated/venue-site/page-adjacent) are NEVER overwritten;
    //   POI present but ≠ an `uncorroborated` bar → log-only mismatch flag
    //           (flag-don't-drop);
    //   no POI / no bar → nothing (fail open).
    corroborateBarWithGeoPoi(event, poiNames) {
        if (!event || typeof event !== 'object') return;
        const bar = typeof event.bar === 'string' ? event.bar.trim() : '';
        const names = [];
        for (const name of Array.isArray(poiNames) ? poiNames : []) {
            const cleanName = typeof name === 'string' ? name.trim() : '';
            if (cleanName && !names.includes(cleanName)) names.push(cleanName);
        }
        if (!bar || names.length === 0) return;
        const title = event.title || 'unknown';
        const stamp = typeof event.barSource === 'string' ? event.barSource.trim() : '';
        const matched = names.find(name => this.poiNameMatchesBar(name, bar));
        if (matched) {
            if (!stamp || stamp === 'uncorroborated') {
                event.barSource = 'geo-poi';
            }
            console.log(`🗺️ GEOCODE VERIFY: "${title}" bar "${bar}" corroborated by map POI "${matched}"`);
            return;
        }
        if (stamp === 'uncorroborated') {
            console.warn(`🗺️ GEOCODE VERIFY: "${title}" address POI is "${names[0]}" but bar is "${bar}" — possible venue-name mismatch`);
        }
    }

    // Vetoed adoption fallback: when a venue-POI adoption's PIN is refused by
    // the reverse cross-check (or the skipped-≠-pass rule), the adopted
    // ADDRESS must not be discarded with it — the POI-name match already
    // vouches for the address text (it IS the map's own record of the venue),
    // while the veto only disputes the coordinates. Keep the address, stamped
    // geo-poi and flagged for manual review, and leave the event unpinned
    // (flag-don't-drop; run 20260723-152928 left "FURBALL Boston" with
    // neither address nor pin). Returns true when the event was modified.
    keepAdoptedAddressWithoutPin(event, adoption, title) {
        if (!adoption || !adoption.address) return false;
        if (event.address === adoption.address && event.addressSource === 'geo-poi') return false;
        event.address = adoption.address;
        event.addressSource = 'geo-poi';
        console.warn(`🗺️ GEOCODE VERIFY: "${title}" POI-adopted address "${adoption.address}" kept without pin — reverse cross-check refused the pin (verify manually)`);
        return true;
    }

    // Final acceptance for a grade-gate-passing candidate: reverse cross-check
    // against the input address (Apple placemark via the adapter, when that
    // capability exists) plus suspect flagging per verification mode. Returns
    // { location, crossCheck, poiNames } — the "lat, lon" string to write, the
    // cross-check verdict ('pass' | 'fail' | 'skipped'; a 'fail' NEVER
    // returns a location — a check that ran and failed refuses the pin in
    // every mode that runs checks), and any POI names harvested from the reverse placemark
    // the cross-check already fetched (geo-POI bar corroboration; empty when
    // no placemark or no name) — or, when enforce mode sends the ladder on to
    // its next rung, { location: null, crossCheck } carrying the rejection
    // breadcrumb ('fail' for a failed cross-check, 'skipped' for a vague
    // input or an unavailable cross-check).
    async confirmGeocodeCandidate(candidate, context, httpAdapter) {
        const { title, address, inputHasHouseNumber, verifyMode, streetSpecific, flags, source, rung, poiAdopted } = context;
        // Vague-input rule (enforce only): an address without street-level
        // detail ("Poconos, PA") asks a question no geocoder can answer
        // precisely — whatever came back is an arbitrary same-named candidate.
        // Refuse it before spending cross-check budget; the flag fires once
        // per event, not per rung. Curated venues never get here — the
        // BarDataNormalizer runs before geocoding in the pipeline.
        if (verifyMode === 'enforce' && streetSpecific === false) {
            if (flags && !flags.vagueInputFlagged) {
                flags.vagueInputFlagged = true;
                console.warn(`🗺️ GEOCODE VERIFY: "${title}" address too vague for a trustworthy pin — left unpinned (enforce)`);
            }
            return { location: null, crossCheck: 'skipped' };
        }
        let crossCheck = 'skipped';
        let poiNames = [];
        if (verifyMode !== 'off' && typeof httpAdapter.reverseGeocodePlacemark === 'function') {
            let placemark = null;
            try {
                placemark = await httpAdapter.reverseGeocodePlacemark(Number(candidate.lat), Number(candidate.lon));
            } catch (err) {
                placemark = null;
            }
            if (placemark) {
                // Geo-POI harvest from the SAME placemark the cross-check
                // fetched — no additional reverse-geocode call.
                poiNames = this.extractPlacemarkPoiNames(placemark);
                // Metro consistency, BEFORE the street comparison below: the
                // street check compares the placemark against the INPUT
                // ADDRESS STRING only, so a city-less address matches its own
                // street name anywhere on earth and passes. See
                // placemarkLocalityCorroborated.
                if (!this.placemarkLocalityCorroborated(placemark, context.eventCity, address, context.cityCenter)) {
                    const placeLabel = this.describePlacemarkPlace(placemark);
                    console.warn(`🗺️ GEOCODE VERIFY: "${title}" pin refused — it sits in "${placeLabel}", which neither the event's city nor the address "${address}" names — left unpinned`);
                    return { location: null, crossCheck: 'fail' };
                }
                const comparison = this.comparePinToAddress(placemark, address);
                if (comparison) {
                    let matched = comparison.matched;
                    // POI-adopted pins only (the venue-POI adoption path —
                    // addressSource 'geo-poi'): the adopted address and the
                    // pin come from the SAME map object, so a reverse
                    // placemark naming the SAME street with a nearby house
                    // number is two providers interpolating one building, not
                    // a wrong pin (run 20260723-152928: "75 Warrenton St" vs
                    // adopted "79 Warrenton Street" vetoed the adoption).
                    // Different street name, or a gap over the tolerance,
                    // still refuses exactly as today — as do all
                    // non-POI-adopted pins.
                    if (!matched && poiAdopted === true && comparison.streetMatched === true
                        && comparison.pinHouse && comparison.inputHouse) {
                        const pinHouseNumber = parseInt(comparison.pinHouse, 10);
                        const inputHouseNumber = parseInt(comparison.inputHouse, 10);
                        if (Number.isFinite(pinHouseNumber) && Number.isFinite(inputHouseNumber)
                            && Math.abs(pinHouseNumber - inputHouseNumber) <= POI_PIN_HOUSE_NUMBER_TOLERANCE) {
                            matched = true;
                            console.log(`🗺️ GEOCODE VERIFY: "${title}" POI pin reverse check: same street, house ${comparison.pinHouse} vs ${comparison.inputHouse} — accepted (provider interpolation tolerance)`);
                        }
                    }
                    crossCheck = matched ? 'pass' : 'fail';
                    if (!matched) {
                        console.warn(`🗺️ GEOCODE VERIFY: "${title}" pin failed reverse cross-check ("${comparison.got}" vs "${address}") — verify pin`);
                        if (verifyMode === 'enforce') return { location: null, crossCheck: 'fail' };
                        // Fail closed in report mode too (run 20260811-133948,
                        // Bearracuda Phoenix: reverse cross-checks FAILED yet a
                        // pin for the same address was still accepted). A
                        // cross-check that RAN and FAILED is positive evidence
                        // the pin is wrong — "flag, don't drop" covers the
                        // suspect-but-unverifiable shapes below, never a
                        // verification that affirmatively failed. The event
                        // stays unpinned (gmaps falls back to the text query
                        // downstream); pass/skipped acceptance is untouched.
                        console.warn(`🗺️ GEOCODE VERIFY: "${title}" pin refused — reverse cross-check ran and failed, so the pin is not written (left unpinned; later rungs may still verify one)`);
                        return { location: null, crossCheck: 'fail' };
                    }
                }
            }
        }
        // Skipped ≠ pass rule (enforce only): when the platform CAN reverse
        // geocode (adapter self-description via supportsReverseGeocode) but
        // the cross-check produced no comparison (Apple rate-limited/down, no
        // placemark, nothing comparable), the candidate is rejected — the
        // 2026-07-16 run showed 'skipped' silently removing the whole safety
        // layer. Structural absence of the capability (Node/web) is not a
        // failure and accepts exactly as before. Flag once per event.
        if (crossCheck === 'skipped' && verifyMode === 'enforce' &&
            typeof httpAdapter.supportsReverseGeocode === 'function' &&
            httpAdapter.supportsReverseGeocode() === true) {
            if (flags && !flags.crossCheckUnavailableFlagged) {
                flags.crossCheckUnavailableFlagged = true;
                console.warn(`🗺️ GEOCODE VERIFY: "${title}" pin rejected — cross-check unavailable (enforce)`);
            }
            return { location: null, crossCheck: 'skipped' };
        }
        if (candidate.grade === 'street' && inputHasHouseNumber && verifyMode === 'report') {
            console.warn(`🗺️ GEOCODE VERIFY: "${title}" street-grade pin for house-numbered address "${address}" — verify pin`);
        }
        if (streetSpecific === false && verifyMode === 'report') {
            // Report mode accepts the pin (flag-don't-drop: a flagged pin
            // beats no pin on a brand-new event) but makes the vagueness
            // visible.
            console.warn(`🗺️ GEOCODE VERIFY: "${title}" pin from vague address "${address}" — verify pin`);
        }
        if (rung > 1 || crossCheck !== 'skipped') {
            console.log(`🗺️ GEOCODE VERIFY: "${title}" accepted ${candidate.grade} pin from ${source} (rung ${rung})`);
        }
        return { location: `${candidate.lat}, ${candidate.lon}`, crossCheck, poiNames };
    }

    // Canonical addresses ("1192 Folsom St, San Francisco, CA 94103, USA") return
    // 0 Nominatim results while "1192 Folsom St, San Francisco" resolves — the
    // postal-code/country decoration chokes the free-text parser (verified live
    // 2026-07-14). Drops the trailing country token plus any state/zip tokens
    // before it, keeping street + city. Returns '' when the address carries no
    // country decoration (looser addresses already geocode and the ladder budget
    // is tight) or when stripping would leave a bare place token — that query
    // could only match an admin centroid, so it must never be issued.
    stripPostalCodeAndCountry(address) {
        const parts = String(address || '').split(',').map(part => part.trim()).filter(Boolean);
        if (parts.length < 2 || !/^(USA|US|United States)$/i.test(parts[parts.length - 1])) return '';
        parts.pop();
        while (parts.length > 0) {
            const tail = parts[parts.length - 1];
            const isStateZip = /^[A-Z]{2}\s+\d{5}(-\d{4})?$/.test(tail);
            const isBareZip = /^\d{5}(-\d{4})?$/.test(tail);
            const isLoneStateCode = /^[A-Z]{2}$/.test(tail);
            if (!isStateZip && !isBareZip && !isLoneStateCode) break;
            parts.pop();
        }
        if (parts.length === 0 || (parts.length === 1 && !/\d/.test(parts[0]))) return '';
        return parts.join(', ');
    }

    // US-ish gate for the Census rescue rung: a 5-digit ZIP anywhere in the
    // address, or a two-letter state token after a comma at the tail
    // (optionally followed by a USA/US/United States segment). The gate only
    // needs to be roughly right — a false positive just sends one query the
    // Census geocoder answers with no match.
    looksLikeUsAddress(address) {
        const text = String(address || '').trim();
        if (/\b\d{5}(?:-\d{4})?\b/.test(text)) return true;
        return /,\s*[A-Za-z]{2}\.?\s*(?:,\s*(?:USA|US|United States)\s*)?$/i.test(text);
    }

    // Does the address text ITSELF say where on earth it is? A street line
    // alone ("619 E Pine") does not: the same street name exists in thousands
    // of towns, so a geocoder answering it is picking one arbitrarily (run
    // 20260802-220918 pinned a Seattle event at 39.2327933, -86.6282171 —
    // southern Indiana, ~3,000 km off — and the reverse cross-check passed it
    // because a city-less address matches its own street name anywhere).
    // Place context = a component beyond the street line (any comma), or a
    // postal code. Shape-based only: no city, state or country is named in
    // code, so this stays as portable as the addresses it reads.
    addressCarriesPlaceContext(address) {
        const text = String(address || '').trim();
        if (!text) return false;
        const parts = text.split(',').map(part => part.trim()).filter(Boolean);
        if (parts.length > 1) return true;
        return /\b\d{5}(?:-\d{4})?\b/.test(text);
    }

    // Strip directionals that FOLLOW a street-type word — at the end of the
    // address or before a comma. "2069 Cheshire Bridge Rd NE" → "2069 Cheshire
    // Bridge Rd"; "…Road Northeast, Atlanta, GA" → "…Road, Atlanta, GA".
    // Directional prefixes ("3702 N Halsted", "722 E Burnside") pass through
    // unchanged (see GEOCODE_TRAILING_DIRECTIONAL_RE).
    stripTrailingDirectionals(address) {
        return String(address || '')
            .replace(GEOCODE_TRAILING_DIRECTIONAL_RE, '$1')
            .replace(/\s+,/g, ',')
            .trim();
    }

    // Display-name anchor for outbound geocode queries. Internal city keys are
    // meaningless to geocoders ("1123 Folsom Street, sf", "Palm Springs,
    // palm-springs", "1200 Canal St, nola" all confuse Nominatim's free-text
    // parser), so anchor with the city's first configured pattern (e.g. nyc →
    // "new york"), falling back to the key itself when the config carries
    // none. Only QUERY strings use this — city-center radius lookups and
    // geocodeResultMatchesCity keep using the raw key.
    geocodeCityAnchorName(cityKey) {
        const key = String(cityKey || '').trim();
        // The 'unknown' sentinel is not a place. Run 20260802-220918 anchored
        // the ladder with it and issued the literal queries
        // "Massive Club, 619 E Pine, unknown" and "619 E Pine, unknown" — both
        // returned nothing, and the rescue rungs then fell back to the bare,
        // city-less street and pinned the Seattle event in southern Indiana.
        // No anchor is the honest answer; the callers refuse to issue a
        // region-less query rather than guess (see addressCarriesPlaceContext).
        if (key.toLowerCase() === 'unknown') return '';
        if (!key || !this.core || !this.core.cities) return key;
        const cityConfig = this.core.cities[key] || this.core.cities[this.foldDiacritics(key)];
        const patterns = cityConfig && Array.isArray(cityConfig.patterns) ? cityConfig.patterns : [];
        const displayName = typeof patterns[0] === 'string' ? patterns[0].trim() : '';
        return displayName || key;
    }

    // Forward-geocode retry ladder: deduped, ordered query strings, hard-capped
    // at MAX_GEOCODE_QUERIES_PER_EVENT. Order:
    //   1. "<bar>, <address>" — the venue name IN FRONT of its own address.
    //      Measured against verified truth: "Victoria Embankment, London, UK"
    //      (the address dice.fm publishes for Westminster Pier) resolves to a
    //      point 1075 m away — the wrong pier — while "Westminster Pier,
    //      Victoria Embankment, London, UK" resolves to 1 m. The name is the
    //      disambiguator for a vague street line. It is FIRST, not universal:
    //      the extra token over-constrains some queries (Horizon, Eden both
    //      return NOTHING with the name attached and resolve fine without it),
    //      which is exactly why the address-only rungs below still run.
    //   2. The query exactly as built before (anchored to the city display name
    //      when the address doesn't already contain it).
    //   3. The address with unit/suite tokens stripped (same anchoring) —
    //      "Suite 200" / "#4" decoration returns 0 results.
    //   4. The address with postal-code/country decoration stripped (same
    //      anchoring) — Nominatim chokes on "…, CA 94103, USA" endings.
    //   5. The address with trailing directionals stripped (same anchoring) —
    //      Nominatim's free-text parser chokes on "Rd NE" / "Road Northeast".
    //   6. "<bar>, <city>" — venue-name lookup rescues venues OSM knows by name.
    buildGeocodeQueryVariants(address, eventCity, bar) {
        const city = this.geocodeCityAnchorName(typeof eventCity === 'string' ? eventCity.trim() : '');
        const anchorToCity = (text) => {
            const includesCity = city && text.toLowerCase().includes(city.toLowerCase());
            return city && !includesCity ? `${text}, ${city}` : text;
        };
        const variants = [];
        const seen = new Set();
        const push = (query) => {
            const trimmed = typeof query === 'string' ? query.trim() : '';
            if (!trimmed) return;
            const key = trimmed.toLowerCase();
            if (seen.has(key)) return; // skip variants identical to an earlier one
            seen.add(key);
            variants.push(trimmed);
        };

        // Address-derived rungs only exist when there IS an address — a
        // no-address event (venue-POI rescue) must not emit a junk ", <city>"
        // query; its ladder is the venue+city rescue rung alone.
        const baseAddress = String(address || '').trim();
        const leadingBarName = typeof bar === 'string' ? bar.trim() : '';
        // Region gate: a street line with NO city anchor and no place context
        // of its own ("619 E Pine") names a street that exists in thousands of
        // towns — geocoding it asks the planet a question only a local can
        // answer, and run 20260802-220918 got southern Indiana back for a
        // Seattle event. Emit no address rung at all rather than a guess; the
        // venue+city rescue below is likewise already gated on a real city.
        const addressIsGeocodable = Boolean(baseAddress)
            && (Boolean(city) || this.addressCarriesPlaceContext(baseAddress));
        if (baseAddress && !addressIsGeocodable) {
            console.warn(`🗺️ OpenStreetMapNormalizer: Address "${baseAddress}" names no city or region and the event has none — refusing to geocode it globally`);
        }
        if (addressIsGeocodable) {
            // Name-led rung first (only when the address doesn't already start
            // with the venue name — ticketing pages sometimes publish it that
            // way, and a doubled name is a query nothing matches).
            if (leadingBarName && !baseAddress.toLowerCase().startsWith(leadingBarName.toLowerCase())) {
                push(anchorToCity(`${leadingBarName}, ${baseAddress}`));
            }
            push(anchorToCity(baseAddress));
            const unitStripped = this.stripUnitTokens(baseAddress);
            if (unitStripped && unitStripped !== baseAddress) push(anchorToCity(unitStripped));
            const postalStripped = this.stripPostalCodeAndCountry(baseAddress);
            if (postalStripped) push(anchorToCity(postalStripped));
            push(anchorToCity(this.stripTrailingDirectionals(baseAddress)));
        }
        const barName = typeof bar === 'string' ? bar.trim() : '';
        if (barName && city) {
            push(`${barName}, ${city}`);
        }

        return variants.slice(0, MAX_GEOCODE_QUERIES_PER_EVENT);
    }

    // CURATED-ADDRESS PIN RUNG — the first rung of the forward-geocode ladder,
    // and the only one that geocodes something the EVENT did not supply.
    //
    // Its input is the address of the CURATED bar the sync rungs matched,
    // handed over on _curatedPinAddress (see markCuratedAddressForGeocode). It
    // is never a scraped address: a curated address is the owner's own record
    // of where the venue is, complete with city and postal code, so it is
    // fully place-anchored. The city-less street line #1619 refused ("619 E
    // Pine" → a pin in southern Indiana for a Seattle event) cannot reach here
    // — this rung reads ONE field and that field is curated. The same
    // place-context guard still applies anyway: the query is built by
    // buildGeocodeQueryVariants, which emits nothing at all for an address
    // with no city anchor and no place context of its own.
    //
    // Exactly ONE query per curated address, issued through
    // fetchDataWithCacheAndRateLimit like every other geocode in this file —
    // the run-local memory cache and the adapter's persistent page cache both
    // key on the request URL, and this rung's URL is identical for every event
    // at that venue and identical across runs, so a curated address is
    // geocoded once rather than once per event or once per run. No second
    // store is introduced.
    //
    // The answer still has to earn the pin: the same grade gate, the same
    // city-center radius / city-name checks and the same reverse cross-check
    // (confirmGeocodeCandidate) every other rung passes through. Returns
    // { location, grade, crossCheck, query, poiNames } or null.
    async geocodeCuratedBarAddress(curatedAddress, context, httpAdapter, options) {
        const { eventCity, cityCenter, resultLimit, title, verifyContext, rung } = context;
        const variants = this.buildGeocodeQueryVariants(curatedAddress, eventCity, '');
        const queryText = variants.length > 0 ? variants[0] : '';
        if (!queryText) return null;
        const url = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(queryText)}&limit=${resultLimit}&addressdetails=1`;
        let data = null;
        try {
            data = await this.fetchDataWithCacheAndRateLimit(url, options, httpAdapter);
        } catch (err) {
            console.log(`🗺️ OpenStreetMapNormalizer: Failed to geocode curated address "${curatedAddress}": ${err.message}`);
            return null;
        }
        const inputHasHouseNumber = GEOCODE_HOUSE_NUMBER_RE.test(curatedAddress);
        const verifyMode = verifyContext && verifyContext.verifyMode;
        const graded = [];
        for (const result of (Array.isArray(data) ? data : [])) {
            const grade = this.gradeNominatimResult(result);
            if (grade === 'coarse') {
                const kind = result.addresstype || result.type || 'unknown';
                console.warn(`🗺️ GEOCODE VERIFY: "${title}" refused generic pin (${kind}) for curated address "${curatedAddress}"`);
                continue;
            }
            if (grade === 'street' && inputHasHouseNumber && verifyMode === 'enforce') continue;
            graded.push({ result, grade });
        }
        if (graded.length === 0) return null;
        let picked = null;
        if (cityCenter) {
            const nearest = this.pickNearestGeocodeCandidate(
                graded.map(entry => entry.result), cityCenter, eventCity, queryText);
            if (nearest) picked = { lat: nearest.lat, lon: nearest.lon, grade: graded[nearest.index].grade };
        } else {
            const first = graded[0].result;
            if (first.lat && first.lon) {
                if (eventCity && !this.geocodeResultMatchesCity(first, eventCity)) {
                    console.warn(`🗺️ OpenStreetMapNormalizer: Curated-address geocode for "${queryText}" resolved outside event city "${eventCity}" ("${first.display_name || 'no display name'}") — ignoring coordinates`);
                } else {
                    picked = { lat: first.lat, lon: first.lon, grade: graded[0].grade };
                }
            }
        }
        if (!picked) return null;
        const confirmed = await this.confirmGeocodeCandidate(
            picked,
            {
                ...verifyContext,
                address: curatedAddress,
                inputHasHouseNumber,
                streetSpecific: this.isStreetSpecificAddress(curatedAddress),
                source: 'curated-address',
                rung
            },
            httpAdapter
        );
        if (!confirmed.location) return null;
        return {
            location: confirmed.location,
            grade: picked.grade,
            crossCheck: confirmed.crossCheck,
            query: queryText,
            poiNames: Array.isArray(confirmed.poiNames) ? confirmed.poiNames : []
        };
    }

    async normalizeAsync(event, httpAdapter, pipelineOptions = {}) {
        if (!event || !httpAdapter || typeof httpAdapter.fetchData !== 'function') return event;

        const hasAddress = typeof event.address === 'string' && event.address.trim().length > 0;
        const hasLocation = typeof event.location === 'string' && event.location.trim().length > 0 && event.location.includes(',');

        // Pin verification knob (config.geocodeVerification.mode). The coarse
        // grade gate is data correctness and stays active in every mode — the
        // knob only governs the reverse cross-check and suspect handling.
        const verification = pipelineOptions && pipelineOptions.geocodeVerification && typeof pipelineOptions.geocodeVerification === 'object'
            ? pipelineOptions.geocodeVerification
            : {};
        const verifyMode = verification.mode === 'off' || verification.mode === 'enforce' ? verification.mode : 'report';

        let modified = false;

        const options = {
            headers: {
                'User-Agent': 'ChunkyDadScraper/1.0 (https://github.com/chunkeydad)'
            },
            // Cache-worthiness hook honored by the adapters' fetchData: never
            // persist an empty/unparseable Nominatim body to the disk cache and
            // treat an already-cached one as a miss (see isCacheableGeocodeResponse).
            isCacheableResponse: (responseData) => this.isCacheableGeocodeResponse(responseData),
            // Where an address is stays true: the answer goes to the
            // adapters' answer cache and is kept while it is used (pruned
            // only after LOOKUP_ANSWER_TTL_DAYS unread), not for the page
            // cache's three days.
            cacheTtlDays: this.getLookupAnswerTtlDays(),
            // A geocoder is an API used under its usage policy (paced like any
            // host by the politeness gate), not a site being crawled — its
            // robots.txt "Disallow: /search" addresses crawlers, not callers.
            apiCall: true
        };

        // Venue-POI rescue eligibility: an event with a bar but NO usable
        // address (missing entirely, dropped by the extraction plausibility
        // gate, or refused as generic by every rung below) can still earn a
        // pin AND a street address from the venue+city lookup — but ONLY when
        // the hit's map POI name matches the bar (see findVenuePoiAdoption).
        const rescueBarName = typeof event.bar === 'string' ? event.bar.trim() : '';
        // Curated address handed over by the sync curated rungs for a curated
        // bar that has no curated coordinates (markCuratedAddressForGeocode).
        const curatedPinAddress = typeof event._curatedPinAddress === 'string' ? event._curatedPinAddress.trim() : '';
        const curatedPinBar = typeof event._curatedPinBar === 'string' ? event._curatedPinBar.trim() : '';
        if (!hasLocation && (hasAddress || rescueBarName || curatedPinAddress)) {
            const address = hasAddress ? event.address.trim() : '';
            // Bare street strings geocode anywhere on the planet: a flyer-OCR typo like
            // "922 E. BURNSIDE" (real address: 722 E Burnside, Portland) resolved to
            // Burnside, Michigan. When the event knows its city, anchor the query to it.
            // When the city also has known center coordinates, request several
            // candidates and pick by distance to that center (textual matching alone
            // false-accepts "Portland, Michigan" for a Portland OR event); otherwise
            // fall back to rejecting results whose address details don't mention the city.
            const eventCity = typeof event.city === 'string' ? event.city.trim() : '';
            const cityCenter = this.getCityCenterCoordinates(eventCity);
            const resultLimit = cityCenter ? 5 : 1;
            const title = event.title || 'unknown';
            const inputHasHouseNumber = GEOCODE_HOUSE_NUMBER_RE.test(address);
            const streetSpecific = this.isStreetSpecificAddress(address);
            // The venue+city rescue query exactly as buildGeocodeQueryVariants
            // builds it — used to recognize the venue-rescue rung inside the
            // ladder and as the Photon query when the event has no address.
            const cityAnchor = this.geocodeCityAnchorName(eventCity);
            const venueRescueQuery = rescueBarName && cityAnchor ? `${rescueBarName}, ${cityAnchor}` : '';
            // Address adoption is only allowed when the event has no usable
            // street-specific address of its own (missing/gate-dropped/vague).
            const addressAdoptable = !address || !this.isStreetSpecificAddress(address);
            // flags carries the once-per-event verification flag lines across
            // ladder rungs (the per-rung spreads copy this same object reference).
            // eventCity/cityCenter ride along for the metro-consistency half of
            // the reverse cross-check (placemarkLocalityCorroborated).
            const verifyContext = { title, address, inputHasHouseNumber, verifyMode, streetSpecific, flags: {}, eventCity, cityCenter };

            // Retry ladder: when a query returns 0 candidates (or every candidate
            // is rejected by the grade gate / distance / city checks), retry with
            // progressively simplified queries. Every attempt goes through
            // fetchDataWithCacheAndRateLimit (rate-limited AND cached) and the
            // ladder is hard-capped at MAX_GEOCODE_QUERIES_PER_EVENT requests.
            const queryVariants = this.buildGeocodeQueryVariants(address, eventCity, event.bar);
            let attempts = 0;
            let resolvedLocation = null;
            // Verdict of the accepted pin ({grade, crossCheck, source, rung}),
            // committed to the event's _geocode* metadata fields below. When the
            // ladder ends UNPINNED, rejectedVerdict remembers the first candidate
            // enforce mode turned away (street-grade for a house-numbered input,
            // a cross-check failure, a vague input, or an unavailable
            // cross-check) so the calendar reviewer can tell "this
            // address only resolves to an unverifiable pin" apart from "nothing
            // resolves at all". Coarse refusals never leave a breadcrumb.
            let resolvedVerdict = null;
            let rejectedVerdict = null;
            // POI names harvested from the responses that produced/verified the
            // accepted pin (geo-POI bar corroboration; empty when unpinned).
            let resolvedPoiNames = [];
            // What the map files the picked place as (describeMapPlaceKind),
            // beside the forward POI name it belongs to. Display only.
            let resolvedPoiKind = null;
            // Whether the Nominatim venue+city rescue rung produced ANY usable
            // (non-coarse, gate-passing) candidate. When it did not — the
            // venue simply isn't on OSM under that name — the Photon rescue
            // below additionally runs the venue+city query, whose fuzzy
            // matcher may still know the venue (adoption + fusion detection).
            let venueRescueNominatimUsable = false;
            // CURATED-ADDRESS PIN RUNG — runs FIRST (curated data beats
            // derived) and only when the sync curated rungs handed over a
            // curated address for a bar the corpus gave no coordinates. When
            // it produces nothing, the event's own address rungs below run
            // completely unchanged.
            let curatedAddressPin = null;
            if (curatedPinAddress) {
                attempts += 1;
                curatedAddressPin = await this.geocodeCuratedBarAddress(
                    curatedPinAddress,
                    { eventCity, cityCenter, resultLimit, title, verifyContext, rung: attempts },
                    httpAdapter,
                    options
                );
                if (curatedAddressPin) {
                    resolvedLocation = curatedAddressPin.location;
                    resolvedVerdict = {
                        grade: curatedAddressPin.grade,
                        crossCheck: curatedAddressPin.crossCheck,
                        source: 'curated-address',
                        rung: attempts
                    };
                    resolvedPoiNames = this.collectAcceptedPoiNames('', curatedAddressPin);
                    event.location = resolvedLocation;
                    event._geocodeQuery = curatedAddressPin.query;
                    event._geocodeQueryHadAddress = true;
                    modified = true;
                    console.log(`🗺️ CURATED PIN: "${title}" pinned from curated bar "${curatedPinBar || 'unnamed'}" address "${curatedPinAddress}" -> ${resolvedLocation}`);
                } else {
                    console.log(`🗺️ CURATED PIN: curated address "${curatedPinAddress}" for "${curatedPinBar || 'unnamed'}" produced no usable pin — falling back to the event's own address rungs for "${title}"`);
                }
            }
            for (let i = 0; i < queryVariants.length && !resolvedLocation; i++) {
                const queryText = queryVariants[i];
                const url = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(queryText)}&limit=${resultLimit}&addressdetails=1`;
                attempts += 1;
                try {
                    const data = await this.fetchDataWithCacheAndRateLimit(url, options, httpAdapter);
                    // Simplified/fallback queries can degrade to a bare place name and
                    // match the admin area itself — reject those centroids. The first
                    // (full-address) query relies on the grade gate below: a full
                    // address that resolves to an admin boundary is a coarse pin.
                    let candidates = Array.isArray(data) ? data : [];
                    if (i > 0 && candidates.length > 0) {
                        candidates = candidates.filter(result => {
                            if (!this.isAdminAreaGeocodeResult(result)) return true;
                            const kind = result.addresstype || result.type || 'unknown';
                            console.warn(`🗺️ OpenStreetMapNormalizer: Rejected admin-area result for "${queryText}" (type=${kind}) — not a venue/address`);
                            return false;
                        });
                    }
                    // Grade gate (all rungs, every mode): a coarse candidate never
                    // becomes a pin; street-grade candidates are dropped up front
                    // only when enforce mode demands house-number quality.
                    const graded = [];
                    for (const result of candidates) {
                        const grade = this.gradeNominatimResult(result);
                        if (grade === 'coarse') {
                            const kind = result.addresstype || result.type || 'unknown';
                            console.warn(`🗺️ GEOCODE VERIFY: "${title}" refused generic pin (${kind}) for address "${address}"`);
                            continue;
                        }
                        if (grade === 'street' && inputHasHouseNumber && verifyMode === 'enforce') {
                            if (!rejectedVerdict) {
                                rejectedVerdict = { grade: 'street', crossCheck: 'skipped', source: 'nominatim', rung: i + 1 };
                            }
                            continue;
                        }
                        graded.push({ result, grade });
                    }
                    const isVenueRescueRung = Boolean(venueRescueQuery) && queryText === venueRescueQuery;
                    // The venue+city rescue asks for a NAME and carries no
                    // street line, so a same-named place elsewhere in the
                    // metro answers it. When the event itself states a
                    // numbered street, the hit's own road must not name a
                    // different one (venueRescueHitContradictsStatedStreet).
                    if (isVenueRescueRung && hasAddress && streetSpecific && inputHasHouseNumber) {
                        for (let g = graded.length - 1; g >= 0; g--) {
                            const hitStreet = this.venueRescueHitContradictsStatedStreet(graded[g].result, address);
                            if (!hitStreet) continue;
                            const hitName = this.extractNominatimPoiName(graded[g].result) || 'unnamed place';
                            console.warn(`🗺️ SAME NAME, OTHER STREET: "${title}" states "${address}"; the name lookup "${queryText}" answered with "${hitName}" on "${hitStreet}" — a different street, so that pin is not this venue's (refused; the stated address keeps the event)`);
                            if (!rejectedVerdict) {
                                rejectedVerdict = { grade: graded[g].grade, crossCheck: 'fail', source: 'nominatim', rung: i + 1 };
                            }
                            graded.splice(g, 1);
                        }
                    }
                    if (isVenueRescueRung && graded.length > 0) venueRescueNominatimUsable = true;
                    if (graded.length > 0) {
                        // Venue-POI adoption scan (venue-rescue rung only): the
                        // nearest in-range hit whose map POI name MATCHES the
                        // bar vouches for pin AND address; a non-matching set
                        // of candidates instead feeds fusion detection.
                        let venuePoiPick = null;
                        if (isVenueRescueRung) {
                            const rankedVenueCandidates = this.rankVenueRescueCandidates(graded, cityCenter, eventCity);
                            venuePoiPick = this.findVenuePoiAdoption(rankedVenueCandidates, rescueBarName);
                            if (!venuePoiPick) {
                                this.maybeFlagVenueNameFusion(
                                    event,
                                    rankedVenueCandidates.map(entry => this.extractNominatimPoiName(entry.result)),
                                    verifyContext.flags
                                );
                            }
                        }
                        const adoption = venuePoiPick && addressAdoptable
                            ? { poiName: venuePoiPick.poiName, address: this.assembleNominatimPoiAddress(venuePoiPick.result) }
                            : null;
                        let pickedCandidate = null;
                        let pickedResult = null;
                        if (adoption) {
                            pickedCandidate = venuePoiPick.candidate;
                            pickedResult = venuePoiPick.result;
                        } else if (!hasAddress) {
                            // Venue-only lookup (no usable address at all):
                            // nothing vouches for a hit whose POI name is NOT
                            // the bar — never pin from it (today's no-address
                            // behavior, fail open).
                        } else if (cityCenter) {
                            // Distance-ranked selection: nearest candidate within the radius wins
                            const picked = this.pickNearestGeocodeCandidate(graded.map(entry => entry.result), cityCenter, eventCity, queryText);
                            if (picked) {
                                pickedCandidate = { lat: picked.lat, lon: picked.lon, grade: graded[picked.index].grade };
                                pickedResult = graded[picked.index].result;
                            }
                        } else {
                            const firstResult = graded[0].result;
                            if (firstResult.lat && firstResult.lon) {
                                if (eventCity && !this.geocodeResultMatchesCity(firstResult, eventCity)) {
                                    console.warn(`🗺️ OpenStreetMapNormalizer: Geocode for "${queryText}" resolved outside event city "${eventCity}" ("${firstResult.display_name || 'no display name'}") — ignoring coordinates`);
                                } else {
                                    pickedCandidate = { lat: firstResult.lat, lon: firstResult.lon, grade: graded[0].grade };
                                    pickedResult = firstResult;
                                }
                            }
                        }
                        if (pickedCandidate) {
                            // Adoption context: the POI-name match IS the
                            // positive verification for this candidate, and
                            // the address the cross-check compares against is
                            // the one assembled from the hit itself — the
                            // vague-input rule must not refuse what the map
                            // just positively named (streetSpecific: true).
                            const confirmContext = adoption
                                ? { ...verifyContext, address: adoption.address || address, streetSpecific: true, poiAdopted: true, source: 'nominatim', rung: i + 1 }
                                : { ...verifyContext, source: 'nominatim', rung: i + 1 };
                            const confirmed = await this.confirmGeocodeCandidate(pickedCandidate, confirmContext, httpAdapter);
                            if (confirmed.location) {
                                resolvedLocation = confirmed.location;
                                resolvedVerdict = { grade: pickedCandidate.grade, crossCheck: confirmed.crossCheck, source: 'nominatim', rung: i + 1 };
                                resolvedPoiNames = this.collectAcceptedPoiNames(
                                    adoption
                                        ? venuePoiPick.poiName
                                        : (pickedCandidate.grade === 'exact' ? this.extractNominatimPoiName(pickedResult) : ''),
                                    confirmed
                                );
                                resolvedPoiKind = pickedResult ? {
                                    name: adoption ? venuePoiPick.poiName : this.extractNominatimPoiName(pickedResult),
                                    kind: this.describeMapPlaceKind(pickedResult.class || pickedResult.category, pickedResult.type)
                                } : null;
                                if (adoption && adoption.address) {
                                    event.address = adoption.address;
                                    event.addressSource = 'geo-poi';
                                    modified = true;
                                    console.log(`🗺️ GEOCODE VERIFY: "${title}" adopted address "${adoption.address}" from map POI "${venuePoiPick.poiName}" (venue+city lookup)`);
                                }
                            } else {
                                // Vetoed adoption: the pin is refused but the
                                // POI-vouched address survives, unpinned and
                                // flagged (see keepAdoptedAddressWithoutPin).
                                if (adoption && this.keepAdoptedAddressWithoutPin(event, adoption, title)) {
                                    modified = true;
                                }
                                if (!rejectedVerdict) {
                                    // enforce-mode rejection: 'fail' for a failed
                                    // cross-check, 'skipped' for a vague input or
                                    // an unavailable cross-check
                                    rejectedVerdict = { grade: pickedCandidate.grade, crossCheck: confirmed.crossCheck, source: 'nominatim', rung: i + 1 };
                                }
                            }
                        }
                    } else if ((!Array.isArray(data) || data.length === 0) && i < queryVariants.length - 1) {
                        console.log(`🗺️ OpenStreetMapNormalizer: 0 geocode results for "${queryText}" — trying next variant`);
                    }
                } catch (err) {
                    console.log(`🗺️ OpenStreetMapNormalizer: Failed to geocode address "${event.address}": ${err.message}`);
                }
                if (resolvedLocation) {
                    event.location = resolvedLocation;
                    // The query string that actually produced the pin.
                    // Underscore = metadata only (excluded from notes/merge
                    // loops). The maps-link rung reads it: a pin from a query
                    // carrying no street line is a name/city guess, however
                    // confident the response looked.
                    event._geocodeQuery = queryText;
                    // Did this query carry the event's ADDRESS, or was it the
                    // bare "<venue>, <city>" rescue? The maps-link rung below
                    // only outranks the latter.
                    event._geocodeQueryHadAddress = hasAddress && queryText !== venueRescueQuery;
                    modified = true;
                    console.log(`🗺️ OpenStreetMapNormalizer: Found coordinates for address "${event.address}" -> ${event.location}`);
                    if (i > 0) {
                        console.log(`🗺️ OpenStreetMapNormalizer: Geocoded via simplified query "${queryText}"`);
                    }
                }
            }
            if (!resolvedLocation && this.looksLikeUsAddress(address)) {
                // US Census rescue rung: free, no key, house-number-accurate for
                // US addresses (TIGER interpolation), tried BEFORE Photon when
                // every Nominatim rung failed or was rejected. Gated on the
                // address looking US-ish — a miss just returns no match. Same
                // rate limiter, same caches. Coordinates come back {x: lon, y: lat}.
                const censusUrl = `https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?address=${encodeURIComponent(address)}&benchmark=Public_AR_Current&format=json`;
                attempts += 1;
                try {
                    const data = await this.fetchDataWithCacheAndRateLimit(censusUrl, options, httpAdapter);
                    const matches = data && data.result && Array.isArray(data.result.addressMatches)
                        ? data.result.addressMatches
                        : [];
                    const match = matches.length > 0 ? matches[0] : null;
                    const coords = match && match.coordinates && typeof match.coordinates === 'object' ? match.coordinates : null;
                    const lon = coords ? Number(coords.x) : NaN;
                    const lat = coords ? Number(coords.y) : NaN;
                    if (Number.isFinite(lat) && Number.isFinite(lon)) {
                        const withinRadius = !cityCenter ||
                            this.haversineDistanceKm(lat, lon, cityCenter.lat, cityCenter.lng) <= CITY_CENTER_RADIUS_KM;
                        if (withinRadius) {
                            // A Census match is a house-number interpolation → grade
                            // 'exact'; it still has to survive the reverse cross-check
                            // like any other pin.
                            const confirmed = await this.confirmGeocodeCandidate(
                                { lat, lon, grade: 'exact' },
                                { ...verifyContext, source: 'census', rung: attempts },
                                httpAdapter
                            );
                            if (confirmed.location) {
                                resolvedLocation = confirmed.location;
                                resolvedVerdict = { grade: 'exact', crossCheck: confirmed.crossCheck, source: 'census', rung: attempts };
                                // Census names no POIs (address interpolation
                                // only) — harvest just the cross-check side.
                                resolvedPoiNames = this.collectAcceptedPoiNames('', confirmed);
                            } else if (!rejectedVerdict) {
                                rejectedVerdict = { grade: 'exact', crossCheck: confirmed.crossCheck, source: 'census', rung: attempts };
                            }
                        } else {
                            console.warn(`🗺️ OpenStreetMapNormalizer: Census match for "${address}" falls outside ${CITY_CENTER_RADIUS_KM} km of ${eventCity} center — ignoring coordinates`);
                        }
                    } else {
                        console.log(`🗺️ OpenStreetMapNormalizer: Census geocoder had no match for "${address}"`);
                    }
                } catch (err) {
                    console.log(`🗺️ OpenStreetMapNormalizer: Failed to geocode address "${event.address}": ${err.message}`);
                }
                if (resolvedLocation) {
                    event.location = resolvedLocation;
                    event._geocodeQuery = address; // Census only ever queries the street address
                    event._geocodeQueryHadAddress = true;
                    modified = true;
                    console.log(`🗺️ OpenStreetMapNormalizer: Found coordinates for address "${event.address}" -> ${event.location}`);
                }
            }
            if (!resolvedLocation && (hasAddress || venueRescueQuery)) {
                // Photon rescue rung: a second geocoder with a friendlier free-text
                // parser, tried once after every Nominatim rung (and the Census
                // rescue, when eligible) failed. Same rate limiter, same caches.
                // GeoJSON coordinates are [lon, lat]. Events with NO usable
                // address query the venue+city string instead — pin/address may
                // then only be adopted from a hit whose POI name matches the bar.
                // Region gate, same rule the Nominatim ladder applies (see
                // buildGeocodeQueryVariants): Photon queries the address
                // VERBATIM, so a city-less street line goes to it completely
                // unanchored. Run 20260802-220918: every city-anchored
                // Nominatim rung returned nothing, Photon was handed the bare
                // "619 E Pine", and the Seattle event was pinned in southern
                // Indiana. Refuse the query rather than ask the planet.
                const photonAddressAllowed = hasAddress
                    && (Boolean(cityAnchor) || this.addressCarriesPlaceContext(address));
                if (hasAddress && !photonAddressAllowed) {
                    console.warn(`🗺️ OpenStreetMapNormalizer: Skipped Photon rescue for "${address}" — it names no city or region and the event has none`);
                }
                const photonQueries = [];
                if (photonAddressAllowed) {
                    photonQueries.push(address);
                } else if (!hasAddress && venueRescueQuery) {
                    photonQueries.push(venueRescueQuery);
                }
                // Venue-name follow-up (run 20260723-152928: bar "AQUA
                // EMPORIO" — Nominatim's venue+city rescue knew nothing, the
                // Photon rescue only queried the address, and the fusion
                // check never saw Photon's "Aqua Club"): when the event HAS
                // an address (so the primary Photon query above is that
                // address) and the Nominatim venue+city rescue produced no
                // usable candidate, additionally run the SAME venue+city
                // query through Photon — its fuzzy matcher is the last
                // source that can still name the venue for adoption/fusion
                // detection. Existing request type, same rate limiter and
                // caches; only runs while the event is still unpinned.
                if (hasAddress && venueRescueQuery && !venueRescueNominatimUsable) {
                    photonQueries.push(venueRescueQuery);
                }
                for (const photonQuery of photonQueries) {
                    if (resolvedLocation) break;
                    // The venue-name follow-up may only pin via adoption: like the
                    // no-address venue lookup, nothing vouches for a venue-query
                    // hit whose POI name is NOT the bar (the event's own address
                    // rungs already had their chance to pin).
                    const isVenueFollowUpQuery = hasAddress && Boolean(venueRescueQuery) && photonQuery === venueRescueQuery;
                    const photonUrl = `https://photon.komoot.io/api/?q=${encodeURIComponent(photonQuery)}&limit=1`;
                    attempts += 1;
                    try {
                        const data = await this.fetchDataWithCacheAndRateLimit(photonUrl, options, httpAdapter);
                        const feature = data && Array.isArray(data.features) && data.features.length > 0 ? data.features[0] : null;
                        const coords = feature && feature.geometry && Array.isArray(feature.geometry.coordinates)
                            ? feature.geometry.coordinates
                            : null;
                        const lon = coords ? Number(coords[0]) : NaN;
                        const lat = coords ? Number(coords[1]) : NaN;
                        if (Number.isFinite(lat) && Number.isFinite(lon)) {
                            const props = feature.properties && typeof feature.properties === 'object' ? feature.properties : {};
                            const grade = this.classifyGeocodeGrade(props.osm_key, props.osm_value, props.osm_value, !!props.housenumber);
                            const withinRadius = !cityCenter ||
                                this.haversineDistanceKm(lat, lon, cityCenter.lat, cityCenter.lng) <= CITY_CENTER_RADIUS_KM;
                            const photonPoiName = this.extractNominatimPoiName({ name: props.name });
                            const photonPoiMatchesBar = Boolean(photonPoiName && rescueBarName
                                && this.poiNameMatchesBar(photonPoiName, rescueBarName));
                            const adoption = photonPoiMatchesBar && addressAdoptable && withinRadius && grade !== 'coarse'
                                ? { poiName: photonPoiName, address: this.assemblePhotonPoiAddress(props) }
                                : null;
                            if (grade === 'coarse') {
                                console.warn(`🗺️ GEOCODE VERIFY: "${title}" refused generic pin (${props.osm_value || 'unknown'}) for address "${address}"`);
                            } else if ((!hasAddress || isVenueFollowUpQuery) && !adoption) {
                                // Venue-only lookup (and the venue-name follow-up):
                                // a hit whose POI name is NOT the bar has nothing
                                // vouching for it — never pin (fail open).
                            } else if (grade === 'street' && inputHasHouseNumber && verifyMode === 'enforce') {
                                // enforce demands house-number quality; stay unpinned
                                if (!rejectedVerdict) {
                                    rejectedVerdict = { grade: 'street', crossCheck: 'skipped', source: 'photon', rung: attempts };
                                }
                            } else if (withinRadius) {
                                // Adoption context mirrors the Nominatim venue rung:
                                // the POI-name match is the positive verification.
                                const confirmContext = adoption
                                    ? { ...verifyContext, address: adoption.address || address, streetSpecific: true, poiAdopted: true, source: 'photon', rung: attempts }
                                    : { ...verifyContext, source: 'photon', rung: attempts };
                                const confirmed = await this.confirmGeocodeCandidate(
                                    { lat: coords[1], lon: coords[0], grade },
                                    confirmContext,
                                    httpAdapter
                                );
                                if (confirmed.location) {
                                    resolvedLocation = confirmed.location;
                                    resolvedVerdict = { grade, crossCheck: confirmed.crossCheck, source: 'photon', rung: attempts };
                                    resolvedPoiNames = this.collectAcceptedPoiNames(
                                        adoption
                                            ? adoption.poiName
                                            : (grade === 'exact' ? this.extractNominatimPoiName({ name: props.name }) : ''),
                                        confirmed
                                    );
                                    resolvedPoiKind = {
                                        name: adoption ? adoption.poiName : this.extractNominatimPoiName({ name: props.name }),
                                        kind: this.describeMapPlaceKind(props.osm_key, props.osm_value)
                                    };
                                    if (adoption && adoption.address) {
                                        event.address = adoption.address;
                                        event.addressSource = 'geo-poi';
                                        modified = true;
                                        console.log(`🗺️ GEOCODE VERIFY: "${title}" adopted address "${adoption.address}" from map POI "${adoption.poiName}" (venue+city lookup)`);
                                    }
                                } else {
                                    // Vetoed adoption: keep the POI-vouched
                                    // address, unpinned and flagged (see
                                    // keepAdoptedAddressWithoutPin).
                                    if (adoption && this.keepAdoptedAddressWithoutPin(event, adoption, title)) {
                                        modified = true;
                                    }
                                    if (!rejectedVerdict) {
                                        rejectedVerdict = { grade, crossCheck: confirmed.crossCheck, source: 'photon', rung: attempts };
                                    }
                                }
                            }
                            // Fusion detection (flag-only) on the candidate this
                            // already-made query returned: a non-generic POI that
                            // matches only a PREFIX of the bar name suggests the
                            // bar fused multiple venue names.
                            if (photonPoiName && !photonPoiMatchesBar && grade !== 'coarse') {
                                this.maybeFlagVenueNameFusion(event, [photonPoiName], verifyContext.flags);
                            }
                        }
                    } catch (err) {
                        console.log(`🗺️ OpenStreetMapNormalizer: Failed to geocode address "${event.address}": ${err.message}`);
                    }
                    if (resolvedLocation) {
                        event.location = resolvedLocation;
                        event._geocodeQuery = photonQuery;
                        event._geocodeQueryHadAddress = hasAddress && photonQuery !== venueRescueQuery;
                        modified = true;
                        console.log(`🗺️ OpenStreetMapNormalizer: Found coordinates for address "${event.address}" -> ${event.location}`);
                    }
                }
            }
            // Geocode verdict metadata for downstream consumers (the calendar
            // reviewer's proposal gate). Underscore-prefixed fields are
            // systematically excluded from notes/merge output. An unpinned event
            // carries the breadcrumb of the best rejected candidate, when any.
            const verdict = resolvedLocation ? resolvedVerdict : rejectedVerdict;
            if (verdict) {
                event._geocodeGrade = verdict.grade;
                event._geocodeCrossCheck = verdict.crossCheck;
                event._geocodeSource = verdict.source;
                event._geocodeRung = verdict.rung;
            }
            if (resolvedLocation) {
                // Provenance for the forward-geocoded pin: an exact grade whose
                // reverse cross-check did not fail is our best pin
                // (geocoded-exact). Everything else — street/photon/census-grade
                // or a failed cross-check — is only approximate (geocoded-approx).
                // A pin geocoded from the CURATED address is stamped
                // 'curated-geocoded' — honest on both halves: the address is
                // curated, the coordinates are the geocoder's reading of it,
                // not a surveyed curated pin. It is deliberately NOT 'curated'
                // (that would claim the corpus supplied the coordinates) and
                // deliberately not 'geocoded-*' (those mean the pin was
                // derived from the event's OWN address, which is what
                // SharedCore.getAddressPinEvidence attributes them to).
                event.pinSource = curatedAddressPin
                    ? 'curated-geocoded'
                    : ((resolvedVerdict && resolvedVerdict.grade === 'exact' && resolvedVerdict.crossCheck !== 'fail')
                        ? 'geocoded-exact'
                        : 'geocoded-approx');
                // Retain the harvested map POI name for the results-UI evidence
                // panel (underscore fields — display-only, systematically
                // excluded from notes/merge serialization; only set when THIS
                // run harvested a POI, so cached/skipped geocodes add nothing).
                // The bar-match verdict is computed here, where the existing
                // poiNameMatchesBar lives, preferring a bar-matching name over
                // the first harvested one.
                if (resolvedPoiNames.length > 0) {
                    const poiBar = typeof event.bar === 'string' ? event.bar.trim() : '';
                    const matchedPoiName = poiBar
                        ? resolvedPoiNames.find(name => this.poiNameMatchesBar(name, poiBar))
                        : undefined;
                    event._geoPoiName = matchedPoiName || resolvedPoiNames[0];
                    if (poiBar) event._geoPoiBarMatch = Boolean(matchedPoiName);
                    // WHAT KIND OF PLACE THE MAP SAYS IT IS, kept beside the
                    // name it belongs to (never beside a name the reverse
                    // lookup supplied). A new-bar card shows it: a
                    // restaurant, a fountain and a community hall were all
                    // offered as bars with nothing on the card saying so.
                    if (resolvedPoiKind && resolvedPoiKind.kind && resolvedPoiKind.name === event._geoPoiName) {
                        event._geoPoiKind = resolvedPoiKind.kind;
                        console.log(`🏷️ MAP PLACE KIND: "${title}" — the map files "${event._geoPoiName}" as ${resolvedPoiKind.kind}`);
                    }
                }
                // Geo-POI bar corroboration: the map names harvested from the
                // accepted pin's own responses vouch for (or question) the bar.
                this.corroborateBarWithGeoPoi(event, resolvedPoiNames);
            }
            if (!resolvedLocation && hasAddress) {
                // Exact shape counted by run-log-summary's geocodeNoResults
                // guard. Only address-bearing events emit it — the no-address
                // venue-POI lookup never logged before and stays quiet when it
                // finds nothing adoptable.
                console.warn(`🗺️ OpenStreetMapNormalizer: No geocode results for "${address}" (${eventCity || 'no city'}) after ${attempts} ${attempts === 1 ? 'query' : 'queries'} — leaving location empty`);
                if (inputHasHouseNumber) {
                    console.warn(`🗺️ GEOCODE VERIFY: "${title}" full address but no usable geocoordinate — left unpinned`);
                }
            }
        } else if (hasLocation && !hasAddress) {
            const parts = event.location.split(',').map(p => p.trim());
            if (parts.length === 2) {
                const lat = parseFloat(parts[0]);
                const lon = parseFloat(parts[1]);

                if (!isNaN(lat) && !isNaN(lon)) {
                    // Prefer the adapter's native reverse geocoder when it exposes
                    // one (Scriptable's Location.reverseGeocode — no network quota,
                    // no Nominatim rate-limit budget). Nominatim stays the fallback.
                    let nativeAddress = null;
                    if (typeof httpAdapter.reverseGeocode === 'function') {
                        try {
                            nativeAddress = await httpAdapter.reverseGeocode(lat, lon);
                        } catch (err) {
                            console.log(`🗺️ OpenStreetMapNormalizer: Native reverse geocode failed for "${event.location}": ${err.message}`);
                        }
                    }
                    if (typeof nativeAddress === 'string' && nativeAddress.trim().length > 0) {
                        event.address = nativeAddress.trim();
                        // Reverse-geocoded from the pin — the address is inferred.
                        event.addressSource = 'inferred';
                        modified = true;
                        console.log(`🗺️ OpenStreetMapNormalizer: Found address for coordinates "${event.location}" -> ${event.address} (native reverse geocode)`);
                    } else {
                        const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lon}`;
                        try {
                            const data = await this.fetchDataWithCacheAndRateLimit(url, options, httpAdapter);
                            if (data && data.display_name) {
                                event.address = data.display_name;
                                // Reverse-geocoded from the pin — the address is inferred.
                                event.addressSource = 'inferred';
                                modified = true;
                                console.log(`🗺️ OpenStreetMapNormalizer: Found address for coordinates "${event.location}" -> ${event.address}`);
                            }
                        } catch (err) {
                            console.log(`🗺️ OpenStreetMapNormalizer: Failed to reverse geocode location "${event.location}": ${err.message}`);
                        }
                    }
                }
            }
        }

        // Last rung of the pin ladder: the page's own maps-link pin, used only
        // when curated data and the geocoder above both came up empty. Also
        // reports a disagreement when they didn't.
        if (this.applyMapsLinkCoordinateFallback(event)) modified = true;

        if (modified && this.core && typeof this.core.formatEventNotes === 'function') {
            event.notes = this.core.formatEventNotes(event);
        }

        return event;
    }

    // MAPS-LINK PIN — the last rung of the location ladder.
    //
    // The AI web parser harvests the ll= coordinate a ticketing page publishes
    // in its "Open in maps" link and stashes it on _mapsLinkCoordinate, but
    // ONLY after its identity guard confirms the name the link leads with IS
    // the event's venue (placeholders like "Venue TBA" never get stashed).
    // This method is where that candidate meets the pipeline's own answers,
    // and the precedence is:
    //
    //   1. curated coordinates from data/bars — BarDataNormalizer fills them
    //      earlier in this same pipeline, so they are already on the event
    //      when we get here, and they are never touched;
    //   2. a forward geocode — the ladder above runs "<venue>, <address>" then
    //      the address-only variants then "<venue>, <city>", so its result is
    //      already on the event;
    //   3. THIS pin — written ONLY when 1 and 2 left location blank.
    //
    // It fills a blank; it never replaces a pin. Filling a blank is a clear
    // win (the alternative is no pin at all). Replacing one is a coin flip, and
    // the coin was actually flipped: for a pin from the name-only
    // "<venue>, <city>" rung — the weakest geocode we produce — the two
    // measured cases point opposite ways. With the address missing, "Horizon,
    // brighton" resolved to a house called Horizon on Ainsworth Avenue, 5069 m
    // out, where the maps-link pin was right; "Westminster Pier, london"
    // resolved EXACTLY right, where the maps-link pin is 936 m out at another
    // pier. Nothing available at runtime separates them: both came back
    // exact-grade, and the 5069 m hit even carried a POI name matching the bar.
    // Swapping at even odds buys no accuracy and adds variance, so the
    // disagreement is FLAGGED and the geocoded pin is kept (see
    // isNameOnlyGeocodedPin). If the flagged cases accumulate and the maps link
    // is usually the right one, that is the evidence for enabling a swap later.
    //
    // Returns true when it wrote a location (so the caller refreshes notes).
    applyMapsLinkCoordinateFallback(event) {
        const candidate = event && typeof event === 'object' ? event._mapsLinkCoordinate : null;
        if (!candidate || typeof candidate !== 'object') return false;
        const candidateLocation = typeof candidate.location === 'string' ? candidate.location.trim() : '';
        const claimed = this.parseCoordinatePairString(candidateLocation);
        // Fails closed on its own input rather than trusting the stash: shape,
        // range, and Null Island (the shape a failed geocode takes) are
        // re-checked here even though the parser already refused them.
        if (!claimed || (claimed.lat === 0 && claimed.lon === 0)) return false;

        const title = event.title || 'unknown';
        const venueName = typeof candidate.venueName === 'string' && candidate.venueName.trim()
            ? candidate.venueName.trim()
            : (typeof event.bar === 'string' ? event.bar.trim() : 'unknown venue');
        const existingLocation = typeof event.location === 'string' ? event.location.trim() : '';

        if (existingLocation) {
            // A better-sourced pin already won. Report the disagreement anyway:
            // this is the line that surfaces the next Westminster Pier, where a
            // ticketing platform's own map points at a different place than the
            // venue's address does.
            const accepted = this.parseCoordinatePairString(existingLocation);
            if (!accepted) return false;
            const distanceMeters = Math.round(this.haversineDistanceKm(
                accepted.lat, accepted.lon, claimed.lat, claimed.lon) * 1000);
            if (distanceMeters < MAPS_LINK_CONFLICT_METERS) return false;
            const acceptedSource = typeof event.pinSource === 'string' && event.pinSource.trim()
                ? event.pinSource.trim()
                : 'unknown source';
            if (this.isNameOnlyGeocodedPin(event)) {
                // FLAG ONLY — the pin is NOT replaced. See the note above
                // isNameOnlyGeocodedPin for why swapping here is a coin flip.
                console.warn(`🗺️ MAPS LINK DECLINED: "${title}" geocoded pin ${existingLocation} came from the name-only query "${event._geocodeQuery || 'unknown'}" (no address in it) and is ${distanceMeters} m from the page's maps link ${candidateLocation} for "${venueName}" — geocoded pin kept, maps-link pin NOT applied; verify which is the real venue`);
                // An address adopted from that same map hit is evidence from a
                // source this line has just questioned. It is FLAGGED, not
                // deleted: the two observed cases point opposite ways (the
                // Horizon hit's "56 Ainsworth Avenue" is wrong; the Westminster
                // Pier hit's "Victoria Embankment" is right), so dropping it
                // would be a guess of its own.
                if (event.addressSource === 'geo-poi' && event.address) {
                    console.warn(`🗺️ MAPS LINK DECLINED: "${title}" address "${event.address}" was adopted from that same questioned map hit; verify it`);
                }
                return false;
            }
            console.warn(`🗺️ MAPS LINK CONFLICT: "${title}" accepted pin ${existingLocation} (${acceptedSource}) is ${distanceMeters} m from the page's maps link ${candidateLocation} for "${venueName}" — accepted pin kept; verify which is the real venue`);
            return false;
        }

        event.location = candidateLocation;
        event.pinSource = 'maps-link';
        console.log(`🗺️ OpenStreetMapNormalizer: No curated or geocoded pin for "${title}" — using the page's maps link for "${venueName}" -> ${candidateLocation}`);
        return true;
    }

    // Is the event's accepted pin a GEOCODED pin that came from a NAME-ONLY
    // query — "<venue>, <city>" with no address text in it at all?
    //
    // This selects which WARNING to emit; it never changes a pin. A name-only
    // pin is the weakest geocode the ladder produces, so its disagreement with
    // an identity-guarded maps-link pin is reported as its own line (and its
    // own run-summary counter) rather than folded in with ordinary conflicts.
    //
    // The test is deliberately query-side, not response-side. Nominatim's
    // response grade is the precision signal this file trusts everywhere else,
    // and it does not work here: the 5069 m "Horizon, brighton" hit came back
    // EXACT grade, with a POI name that matched the bar. Nothing in the
    // response said "this is a guess". The query did.
    //
    // "Name-only" is the narrowest possible reading — the query carried no
    // address, i.e. it was the venue+city rescue rung or the no-address venue
    // lookup. A query built from the event's address does not count even when
    // the street line has no house number or street-type word ("Victoria
    // Embankment, London, UK").
    //
    // Conservative on every axis:
    //   - only geocoded pins qualify (curated and page pins are never
    //     second-guessed here, and a maps-link pin cannot re-judge itself);
    //   - the flag must be explicitly false — a pin carrying no flag at all
    //     (an older record, another writer) takes the ordinary conflict line.
    isNameOnlyGeocodedPin(event) {
        const pinSource = typeof event.pinSource === 'string' ? event.pinSource.trim() : '';
        if (!pinSource.startsWith('geocoded-')) return false;
        return event._geocodeQueryHadAddress === false;
    }

    // "lat, lon" text → { lat, lon } numbers, or null. Local to the
    // normalizers (this file stays platform-pure and dependency-free);
    // isCoordinatePairString above already vets the shape.
    parseCoordinatePairString(value) {
        if (!this.isCoordinatePairString(value)) return null;
        const parts = String(value).split(',');
        const lat = Number(parts[0].trim());
        const lon = Number(parts[1].trim());
        return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null;
    }
}

// ----------------------------------------------------------------------------
// DESCRIPTION FORMATTING SANITIZER (pure, standalone)
// ----------------------------------------------------------------------------
// Event descriptions arrive carrying raw formatting from the source platform
// (run 20260729-125201: dice.fm shipped markdown "**BEEFMINCE | The UK's
// Tastiest Bear Club** **\*Now on Saturdays\***"; a Wix site shipped raw HTML
// with a LITERAL backslash-n "<p>Dress the part ... </p>\n"). This strips
// HTML tags (block-level boundaries become newlines), decodes common HTML
// entities, converts literal two-character "\n" sequences into real newlines,
// removes markdown emphasis runs (** / *** / __), heading markers, link
// syntax, and backslash-escaped punctuation, then collapses whitespace.
// Single "*" characters are deliberately left alone — they appear
// legitimately in event text as bullets/emphasis of unknown intent.
//
// Runs to a fixed point (bounded), so the function is idempotent:
// sanitizeDescriptionFormatting(sanitizeDescriptionFormatting(x)) ===
// sanitizeDescriptionFormatting(x). Plain text passes through byte-identical.

// Block-level tags whose boundaries read as line breaks in plain text.
const SANITIZE_BLOCK_TAG_PATTERN = /<\/?(?:p|div|li|ul|ol|br|hr|h[1-6]|tr|table|thead|tbody|section|article|header|footer|blockquote|pre)\b[^<>]*\/?>/gi;
// Known inline/void HTML tags (stripped to nothing). A KNOWN-NAME whitelist,
// not "anything tag-shaped": legitimate text like "<3", "a < b", or an
// entity-decoded "<here>" must survive — critically, that also keeps the
// sanitizer idempotent (a decoded "&lt;here&gt;" is never re-eaten as a tag
// on the next pass).
const SANITIZE_INLINE_TAG_PATTERN = /<\/?(?:a|abbr|b|bdi|bdo|big|button|center|cite|code|data|dfn|em|figcaption|figure|font|form|i|iframe|img|input|ins|del|kbd|label|main|mark|nav|aside|option|picture|q|rb|rp|rt|ruby|s|samp|select|small|source|span|strike|strong|style|sub|sup|textarea|time|u|var|video|audio|wbr|script|noscript|svg|path|html|head|body|meta|link|title)\b[^<>]*\/?>/gi;
// Placeholders (private-use codepoints) protecting backslash-escaped emphasis
// characters while emphasis RUNS are deleted, so "\*\*TBC\*\**" never has its
// escaped asterisks miscounted as markdown runs.
const SANITIZE_ESCAPED_ASTERISK_PLACEHOLDER = '\uE000';
const SANITIZE_ESCAPED_UNDERSCORE_PLACEHOLDER = '\uE001';

function sanitizeDescriptionFormattingOnce(text) {
    let result = text;

    // Literal escaped line breaks — the two characters backslash+n (run
    // evidence: a Wix description ended in a literal "\n"), not real
    // newlines. Runs before markdown unescaping so "\n" is never mistaken
    // for an escape of "n".
    result = result
        .replace(/\\r\\n/g, '\n')
        .replace(/\\n/g, '\n')
        .replace(/\\r/g, '');

    // HTML: comments vanish, block-tag boundaries become newlines, remaining
    // inline tags vanish.
    result = result.replace(/<!--[\s\S]*?-->/g, '');
    result = result.replace(SANITIZE_BLOCK_TAG_PATTERN, '\n');
    result = result.replace(SANITIZE_INLINE_TAG_PATTERN, '');

    // Common HTML entities. &amp; decodes FIRST so double-encoded entities
    // ("&amp;lt;") resolve within the fixed-point loop instead of leaking.
    result = result
        .replace(/&amp;/gi, '&')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&lt;/gi, '<')
        .replace(/&gt;/gi, '>')
        .replace(/&quot;/gi, '"')
        .replace(/&(?:#39|#039|apos);/gi, "'")
        .replace(/&#(\d+);/g, (match, code) => {
            const codePoint = parseInt(code, 10);
            return codePoint > 0 && codePoint < 0x110000 ? String.fromCodePoint(codePoint) : match;
        })
        .replace(/&#x([0-9a-f]+);/gi, (match, code) => {
            const codePoint = parseInt(code, 16);
            return codePoint > 0 && codePoint < 0x110000 ? String.fromCodePoint(codePoint) : match;
        });

    // Markdown links: [text](url) → text.
    result = result.replace(/\[([^\[\]\n]*)\]\([^()\n]*\)/g, '$1');

    // Markdown heading markers at line start ("# Heading"). The
    // required trailing whitespace keeps hashtags ("#bear") intact.
    result = result.replace(/^[ \t]*#{1,6}[ \t]+/gm, '');

    // Markdown emphasis runs: protect backslash-escaped characters, delete
    // runs of ** / *** / __ entirely, restore escapes as the bare character
    // (which unescapes \* and \_ in the same motion). Single unescaped "*"
    // characters are never touched.
    result = result
        .split('\\*').join(SANITIZE_ESCAPED_ASTERISK_PLACEHOLDER)
        .split('\\_').join(SANITIZE_ESCAPED_UNDERSCORE_PLACEHOLDER)
        .replace(/\*{2,}/g, '')
        .replace(/_{2,}/g, '')
        .split(SANITIZE_ESCAPED_ASTERISK_PLACEHOLDER).join('*')
        .split(SANITIZE_ESCAPED_UNDERSCORE_PLACEHOLDER).join('_');

    // Remaining backslash escapes of markdown punctuation → bare character.
    result = result.replace(/\\([#\[\].])/g, '$1');

    // Whitespace: real carriage returns normalize away, spaces collapse,
    // line-edge spaces trim, 3+ newlines collapse to a paragraph break.
    result = result
        .replace(/\r\n?/g, '\n')
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n[ \t]+/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();

    return result;
}

function sanitizeDescriptionFormatting(text) {
    if (typeof text !== 'string' || text === '') return text;
    let current = text;
    for (let pass = 0; pass < 5; pass++) {
        const next = sanitizeDescriptionFormattingOnce(current);
        if (next === current) break;
        current = next;
    }
    return current;
}

// Instance-reachable delegate: shared-core holds only the injected pipeline
// instance (never this module), so the final analyzed-event build calls the
// sanitizer through it.
NormalizerPipeline.prototype.sanitizeDescriptionFormatting = function (text) {
    return sanitizeDescriptionFormatting(text);
};

// Export for both environments
if (typeof module !== 'undefined' && module.exports) {
    module.exports = { NormalizerPipeline, BasicDataNormalizer, LocationNormalizer, BarDataNormalizer, OpenStreetMapNormalizer, sanitizeDescriptionFormatting };
} else if (typeof window !== 'undefined') {
    window.NormalizerPipeline = NormalizerPipeline;
    window.BasicDataNormalizer = BasicDataNormalizer;
    window.LocationNormalizer = LocationNormalizer;
    window.BarDataNormalizer = BarDataNormalizer;
    window.OpenStreetMapNormalizer = OpenStreetMapNormalizer;
    window.sanitizeDescriptionFormatting = sanitizeDescriptionFormatting;
} else {
    // Scriptable environment
    this.NormalizerPipeline = NormalizerPipeline;
    this.BasicDataNormalizer = BasicDataNormalizer;
    this.LocationNormalizer = LocationNormalizer;
    this.BarDataNormalizer = BarDataNormalizer;
    this.OpenStreetMapNormalizer = OpenStreetMapNormalizer;
    this.sanitizeDescriptionFormatting = sanitizeDescriptionFormatting;
}

// Scriptable gives every imported module its own console binding, so the
// adapter's console capture (run-log file) can't see this module's output.
// The orchestrator wires the adapter's file logger in here at startup.
// Returns a restore function; no-ops (returns null) if tee is not a function.
// log/warn/error keep echoing to the visible console; debug becomes file-only
// (full AI payload dumps belong in the run log, not on screen). Idempotent per
// console object: re-wiring returns the existing restore instead of stacking.
function __wireConsoleTee(tee) {
    if (typeof tee !== 'function' || typeof console === 'undefined' || !console) {
        return null;
    }
    if (typeof console.__consoleTeeRestore === 'function') {
        return console.__consoleTeeRestore;
    }
    const original = {
        log: console.log,
        warn: console.warn,
        error: console.error,
        debug: console.debug
    };
    const wrap = (level, method, echo) => function (...args) {
        try {
            tee(level, args);
        } catch (teeError) {
            // Log capture must never break the caller.
        }
        if (echo && typeof method === 'function') {
            method.apply(console, args);
        }
    };
    console.log = wrap('info', original.log, true);
    console.warn = wrap('warn', original.warn, true);
    console.error = wrap('error', original.error, true);
    console.debug = wrap('debug', original.debug, false);
    const restore = function () {
        console.log = original.log;
        console.warn = original.warn;
        console.error = original.error;
        console.debug = original.debug;
        delete console.__consoleTeeRestore;
    };
    console.__consoleTeeRestore = restore;
    return restore;
}
if (typeof module !== 'undefined' && module.exports) {
    module.exports.__wireConsoleTee = __wireConsoleTee;
}
