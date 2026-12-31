// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-brown; icon-glyph: laptop-code;
// 
// ============================================================================
// BEAR EVENT SCRAPER - LIGHTWEIGHT ORCHESTRATOR
// ============================================================================
// ⚠️  AI ASSISTANT WARNING: This file is a LIGHTWEIGHT ORCHESTRATOR only
//
// ✅ THIS FILE SHOULD CONTAIN:
// ✅ Environment detection (Scriptable vs Web)
// ✅ Module loading and coordination
// ✅ Configuration management
// ✅ Error handling and user feedback
//
// ❌ NEVER ADD THESE TO THIS FILE:
// ❌ Business logic (that belongs in shared-core.js)
// ❌ Parsing logic (that belongs in parsers/)
// ❌ HTTP requests (that belongs in adapters/)
// ❌ Calendar operations (that belongs in adapters/)
//
// 📖 READ scripts/README.md BEFORE EDITING - Contains full architecture rules
// ============================================================================

console.log('🐻 Bear Event Scraper: Starting...');

class BearEventScraperOrchestrator {
    constructor(config = {}) {
        this.isScriptable = typeof importModule !== 'undefined';
        this.isNode = typeof module !== 'undefined' && module.exports && typeof window === 'undefined';
        this.isWeb = typeof window !== 'undefined';
        this.isInitialized = false;
        this.modules = {};
        this.config = config;
    }

    async initialize() {
        if (this.isInitialized) {
            console.log('🐻 Orchestrator: Already initialized');
            return;
        }

        try {
            const envName = this.isScriptable ? 'Scriptable' : this.isNode ? 'Node.js' : 'Web';
            console.log(`🐻 Orchestrator: Initializing for ${envName} environment`);
            
            // Load modules based on environment
            await this.loadModules();
            
            this.isInitialized = true;
        } catch (error) {
            console.error(`🐻 Orchestrator: ✗ Initialization failed: ${error}`);
            throw new Error(`Initialization failed: ${error.message}`);
        }
    }

    async loadModules() {
        if (this.isScriptable) {
            await this.loadScriptableModules();
        } else if (this.isNode) {
            await this.loadNodeModules();
        } else {
            await this.loadWebModules();
        }
    }

    async loadScriptableModules() {
        try {
            console.log('📱 Loading Scriptable modules...');
            
            // Load core modules
            const sharedCoreModule = importModule('shared-core');
            const eventSchemaModule = importModule('event-schema');
            const normalizersModule = importModule('normalizers');
            const scriptableAdapterModule = importModule('adapters/scriptable-adapter');
            
            // Load parsers
            const scriptableUrlParserModule = importModule('parsers/scriptable-url-parser');
            const aiWebParserModule = importModule('parsers/ai-web-parser');

            // Scriptable gives every imported module (and this main script) its
            // own console binding, so the adapter's console capture only ever
            // saw the adapter's own lines. Route each module's console — and
            // this script's own — into the adapter's run-log file logger.
            const consoleTee = typeof scriptableAdapterModule.getConsoleTee === 'function'
                ? scriptableAdapterModule.getConsoleTee()
                : null;
            wireConsoleTees(consoleTee, [
                sharedCoreModule,
                eventSchemaModule,
                normalizersModule,
                scriptableUrlParserModule,
                aiWebParserModule,
                { __wireConsoleTee } // this orchestrator script's own console
            ]);

            // Store modules
            this.modules = {
                SharedCore: sharedCoreModule.SharedCore,
                EventSchema: eventSchemaModule.EventSchema,
                NormalizerPipeline: normalizersModule.NormalizerPipeline,
                adapter: scriptableAdapterModule.ScriptableAdapter,
                parsers: {
                    'scriptable-input': scriptableUrlParserModule.ScriptableUrlParser,
                    'ai-web': aiWebParserModule.AiWebParser
                }
            };
            this.validateLoadedModules('Scriptable');
        } catch (error) {
            console.error(`📱 ✗ Failed to load Scriptable modules: ${error}`);
            throw new Error(`Scriptable module loading failed: ${error.message}`);
        }
    }

    async loadNodeModules() {
        try {
            console.log('🟢 Loading Node.js modules...');
            
            // Load core modules using require
            const sharedCoreModule = require('./shared-core');
            const eventSchemaModule = require('./event-schema');
            const normalizersModule = require('./normalizers');
            const webAdapterModule = require('./adapters/web-adapter');
            
            // Load parsers
            const scriptableUrlParserModule = require('./parsers/scriptable-url-parser');
            const aiWebParserModule = require('./parsers/ai-web-parser');
            
            // Store modules
            this.modules = {
                SharedCore: sharedCoreModule.SharedCore,
                EventSchema: eventSchemaModule.EventSchema,
                NormalizerPipeline: normalizersModule.NormalizerPipeline,
                adapter: webAdapterModule.WebAdapter,
                parsers: {
                    'scriptable-input': scriptableUrlParserModule.ScriptableUrlParser,
                    'ai-web': aiWebParserModule.AiWebParser
                }
            };
            this.validateLoadedModules('Node.js');
        } catch (error) {
            console.error(`🟢 ✗ Failed to load Node.js modules: ${error}`);
            throw new Error(`Node.js module loading failed: ${error.message}`);
        }
    }

    async loadWebModules() {
        try {
            console.log('🌐 Loading web modules...');
            
            // Check if modules are available (should be loaded via script tags)
            const requiredModules = [
                'EventSchema', 'SharedCore', 'NormalizerPipeline', 'WebAdapter'
            ];

            const missingModules = requiredModules.filter(module => !window[module]);

            if (missingModules.length > 0) {
                throw new Error(`Missing web modules: ${missingModules.join(', ')}. Ensure all files are loaded via script tags.`);
            }

            // Store modules
            const parsers = {};

            if (window.ScriptableUrlParser) {
                parsers['scriptable-input'] = window.ScriptableUrlParser;
            }
            if (window.AiWebParser) {
                parsers['ai-web'] = window.AiWebParser;
            }

            this.modules = {
                EventSchema: window.EventSchema,
                SharedCore: window.SharedCore,
                NormalizerPipeline: window.NormalizerPipeline,
                adapter: window.WebAdapter,
                parsers
            };
            this.validateLoadedModules('Web');
        } catch (error) {
            console.error(`🌐 ✗ Failed to load web modules: ${error}`);
            throw new Error(`Web module loading failed: ${error.message}`);
        }
    }

    validateLoadedModules(environmentName) {
        const schema = this.modules && this.modules.EventSchema;
        if (!schema) {
            throw new Error(`${environmentName} modules missing EventSchema`);
        }
        const requiredSchemaFns = [
            'canonicalizeEventKey',
            'parseNotesIntoFields',
            'formatEventNotes',
            'findUnescaped',
            'unescapeText',
            'isValidMetadataKey'
        ];
        requiredSchemaFns.forEach(fnName => {
            if (typeof schema[fnName] !== 'function') {
                throw new Error(`${environmentName} EventSchema missing required function: ${fnName}`);
            }
        });
        if (!schema.DEFAULT_NOTES_EXCLUDED_FIELDS || typeof schema.DEFAULT_NOTES_EXCLUDED_FIELDS.has !== 'function') {
            throw new Error(`${environmentName} EventSchema missing DEFAULT_NOTES_EXCLUDED_FIELDS Set`);
        }
    }

    async run() {
        try {
            // Initialize if not already done
            if (!this.isInitialized) {
                await this.initialize();
            }

            // Create adapter instance first
            const adapter = new this.modules.adapter();
            
            // Load configuration early so we can pass cities config to SharedCore
            const config = await adapter.loadConfiguration();

            const bars = config.bars || {};
            const promoters = config.promoters || [];
            const festivals = Array.isArray(config.festivals) ? config.festivals : [];

            // Create the normalizer pipeline first
            const normalizerPipeline = new this.modules.NormalizerPipeline();

            // Create shared core instance with cities configuration
            const sharedCore = new this.modules.SharedCore(config.cities, {
                eventSchema: this.modules.EventSchema,
                normalizerPipeline: normalizerPipeline,
                additionalExcludedFields: this.modules.adapter.NOTES_EXCLUDED_FIELDS,
                pageClassificationRules: config.config?.pageClassificationRules || [],
                bars,
                promoters,
                festivals
            });
            
            // Wire the core back into the pipeline
            normalizerPipeline.setCore(sharedCore);

            // Create adapter with cities configuration
            let finalAdapter = adapter;
            if (config.cities) {
                finalAdapter = new this.modules.adapter({
                    cities: config.cities,
                    pageCache: config.config?.pageCache || null,
                    // How the scraper behaves on other people's sites (per-host
                    // pacing, 429 parking, request budget, robots.txt mode)
                    // ON for every real run, with defaults when the config
                    // has no block; an adapter built without the key (unit
                    // tests, one-off tools) fetches ungated.
                    politeness: (config.config && typeof config.config.politeness === 'object' && config.config.politeness) || {},
                    // Global OCR block, for the end-of-run cache-retention prune
                    ocr: config.config?.ocr || null,
                    // Carry the resolved run context (automation overrides) into the
                    // instance that saves runs/metrics, not just the config object
                    runtime: config.runtime || null,
                    ...this.config
                });
            }

            // Network resilience: the adapter owns the retry/give-up state
            // because it owns the timers, but the crawl and parser loops in
            // shared-core have to see the same verdict to stop a doomed run.
            // One instance, shared. Adapters without it (web) leave core null
            // and behave exactly as before.
            if (typeof finalAdapter.getNetworkResilience === 'function') {
                sharedCore.networkResilience = finalAdapter.getNetworkResilience();
            }

            // Curated bar data: the website's merged copy is fresher than any
            // local scraper-bars.js the moment a bar edit lands. Refresh ALL
            // cities up front (null cityKeys — the scraper can't know its
            // cities before normalization assigns them) on finalAdapter, whose
            // pageCache config gives the combined file its 1-day TTL. Fail-soft:
            // any error keeps the local bars, and adapters without the method
            // (web) are tolerated — scraping must never depend on chunky.dad
            // being up.
            if (typeof finalAdapter.refreshRemoteBars === 'function') {
                try {
                    const refreshed = await finalAdapter.refreshRemoteBars(null, bars);
                    if (refreshed && refreshed.bars && typeof refreshed.bars === 'object') {
                        sharedCore.bars = refreshed.bars;
                    }
                } catch (error) {
                    console.log(`🐻 Orchestrator: Bar data refresh failed (${error.message}) — continuing with local bars`);
                }
            }

            // Curated promoter registry: same freshness story as bars — the
            // website's copy of data/promoters.json is fresher than any local
            // scraper-promoters.js the moment a registry edit lands. Fail-soft
            // like the bars refresh: any error keeps the local registry, and
            // adapters without the method are tolerated.
            if (typeof finalAdapter.refreshRemotePromoters === 'function') {
                try {
                    const refreshed = await finalAdapter.refreshRemotePromoters(promoters);
                    if (refreshed && Array.isArray(refreshed.promoters)) {
                        sharedCore.promoters = refreshed.promoters;
                    }
                } catch (error) {
                    console.log(`🐻 Orchestrator: Promoter data refresh failed (${error.message}) — continuing with local promoters`);
                }
            }

            // Curated festival dataset: same freshness story as bars and
            // promoters — data/festivals.json is served from chunky.dad, the
            // phone refreshes it with the same 1-day-TTL cached fetch, and on
            // Node the repo checkout IS the deploy source (honest
            // pass-through). Fail-soft: any error keeps the injected local
            // list, and adapters without the method are tolerated.
            if (typeof finalAdapter.refreshRemoteFestivals === 'function') {
                try {
                    const refreshed = await finalAdapter.refreshRemoteFestivals(festivals);
                    if (refreshed && Array.isArray(refreshed.festivals)) {
                        sharedCore.festivals = refreshed.festivals;
                    }
                } catch (error) {
                    console.log(`🐻 Orchestrator: Festival data refresh failed (${error.message}) — continuing with local festivals`);
                }
            }

            // Create parser instances
            const parsers = {};
            for (const [name, ParserClass] of Object.entries(this.modules.parsers)) {
                try {
                    if (name === 'scriptable-input') {
                        parsers[name] = new ParserClass({}, {
                            eventSchema: this.modules.EventSchema
                        });
                    } else if (name === 'ai-web') {
                        const aiParser = new ParserClass({
                            normalizeUrl: sharedCore.normalizeUrl.bind(sharedCore)
                        });
                        aiParser.core = sharedCore;
                        sharedCore.aiResponseCache = aiParser.getAiResponseCache();
                        // OCR title-evidence for image merges: shared-core's
                        // arbitration reads what both image candidates SAY
                        // (verdict store + persistent OCR cache) through this
                        // injected lookup — platform-pure, fails open when
                        // either side has no readable text.
                        sharedCore.setOcrImageTextLookup(
                            (imageUrl, httpAdapter) => aiParser.getCachedOcrTextForImage(imageUrl, httpAdapter)
                        );
                        // The dated-flyer picture rung reads what day each
                        // flyer prints: the parser's own date reader.
                        if (typeof aiParser.readFlyerOcrDates === 'function') {
                            sharedCore.setFlyerDateReader(text => aiParser.readFlyerOcrDates(text));
                        }
                        // The bear, tag and audience checks read each event's
                        // own poster beside its description: same injection.
                        sharedCore.setFlyerEvidenceLookup(
                            (imageUrl, httpAdapter) => aiParser.getFlyerEvidenceForImage(imageUrl, httpAdapter)
                        );
                        // The flyer look on dropped events (a notice on the
                        // deck's not-bear cards): same injection, same reason.
                        // The third argument carries another question for the
                        // same picture (shared-core's PICTURE_SCENE_CHECKS).
                        sharedCore.setFlyerLookReader(
                            (imageUrl, httpAdapter, options) => aiParser.getFlyerLookResponse(imageUrl, httpAdapter, options)
                        );
                        parsers[name] = aiParser;
                    } else {
                        parsers[name] = new ParserClass();
                    }
                } catch (error) {
                    console.error(`🐻 Orchestrator: ✗ Failed to create ${name} parser: ${error}`);
                    throw new Error(`Failed to create ${name} parser: ${error.message}`);
                }
            }

            // Learned dead-end store: adapter owns persistence, shared-core owns
            // the (pure) skip/retry semantics — load before the run, save after.
            try {
                if (typeof finalAdapter.loadDeadEnds === 'function') {
                    config.deadEndStore = await finalAdapter.loadDeadEnds();
                }
            } catch (error) {
                console.log(`🐻 Orchestrator: Dead-end store load failed (${error.message}) — continuing with empty store`);
                config.deadEndStore = {};
            }

            // Persistent manual bear verdicts: the adapter owns the file
            // (bear-verdicts.json, written the moment a verdict is tapped in
            // the results UI), shared-core consumes the entries as a pure
            // injected list — a stored verdict outranks the automatic bear
            // cascade in both directions.
            try {
                if (typeof finalAdapter.loadBearVerdicts === 'function') {
                    const storedVerdicts = await finalAdapter.loadBearVerdicts();
                    sharedCore.bearVerdicts = Array.isArray(storedVerdicts) ? storedVerdicts : [];
                    if (sharedCore.bearVerdicts.length > 0) {
                        console.log(`🐻 Orchestrator: Loaded ${sharedCore.bearVerdicts.length} stored manual bear verdict(s)`);
                    }
                }
            } catch (error) {
                console.log(`🐻 Orchestrator: Bear verdict store load failed (${error.message}) — continuing without stored verdicts`);
                sharedCore.bearVerdicts = [];
            }

            // Process events using shared core
            const results = await sharedCore.processEvents(config, finalAdapter, finalAdapter, parsers);

            // AI reachability check (no-partial-runs). A run whose AI server is
            // down still finishes and still reports success — events come from
            // the response cache, from JSON-LD and from non-AI parsers — so the
            // degradation is invisible in the summary. That is how 2026-09-06
            // through 09-09 shipped four AI-blind scheduled runs unnoticed.
            // Say so LOUDLY rather than letting the calendar quietly rot.
            const unreachableAi = sharedCore.getUnreachableAiEndpoints();
            if (unreachableAi.length > 0) {
                const detail = unreachableAi
                    .map(entry => `${entry.endpoint} (${entry.attempts} request${entry.attempts === 1 ? '' : 's'}, 0 answered)`)
                    .join('; ');
                console.error(`🚨 Orchestrator: AI DEGRADED RUN — no response from ${detail}. Every AI pass on that endpoint fell back or was skipped, so extraction, OCR and bear checks are running blind. Start the model server (see scripts/README.md) and re-run; results from this run are NOT trustworthy.`);
                results.aiUnreachableEndpoints = unreachableAi;
            }

            try {
                if (results.deadEndStoreChanged && results.deadEndStore && typeof finalAdapter.saveDeadEnds === 'function') {
                    await finalAdapter.saveDeadEnds(results.deadEndStore);
                }
            } catch (error) {
                console.log(`🐻 Orchestrator: Dead-end store save failed: ${error.message}`);
            }

            results.config = config;
            results.calendarEvents = 0;
            if (!Array.isArray(results.analyzedEvents)) {
                results.analyzedEvents = [];
            }

            // Add to calendar if not dry run and we have events. Enforce-mode
            // bear-check drops still get their prep-time manual-override check
            // (a calendar record stamped `bearSource: manual-bear…` rescues
            // them) even when every scraped event was dropped.
            const hasBearDrops = Array.isArray(results.bearDroppedEvents) && results.bearDroppedEvents.length > 0;
            if ((results.allProcessedEvents && results.allProcessedEvents.length > 0) || hasBearDrops) {
                console.log(`🐻 Orchestrator: Preparing ${results.allProcessedEvents.length} events for calendar...`);

                let calendarEvents = 0;

                // Check if we should add to calendar
                const isDryRun = Boolean(config.config?.dryRun);
                // A run the network truncated is NOT a run. "I don't want
                // partial runs… I will rerun when I can" — so it is refused
                // here exactly like a dry run, while everything below still
                // renders so the owner can see what was found before the
                // service dropped. The results UI gate mirrors this.
                const networkTruncated = Boolean(results.networkTruncated);

                // Always prepare events for analysis (even in dry run mode) to show action types
                // Perform cross-parser deduplication to merge events from different parsers
                const deduplicatedEvents = await sharedCore.deduplicateEvents(results.allProcessedEvents, finalAdapter, config.config);

                // An aggregator's record is a pointer (shared-core
                // reconcileAggregatorPointers): a copy still standing after
                // the fold while pointing into a site a first-party source
                // read this run is withheld to the deck with both sides'
                // facts; a picture it borrowed from another night's event
                // on that source is cleared.
                // One night, one verdict (shared-core
                // carryOwnerVerdictsAcrossCopies): the owner's stored verdict
                // on one source's record of a night covers every other
                // source's copy of it — a kept copy of a night he called not
                // bear goes to the dropped pile with that verdict as its
                // reason. Asked after the cross-parser fold, with the fold's
                // own identity.
                if (typeof sharedCore.carryOwnerVerdictsAcrossCopies === 'function' && Array.isArray(results.bearDroppedEvents)) {
                    const carried = sharedCore.carryOwnerVerdictsAcrossCopies(deduplicatedEvents, results.bearDroppedEvents);
                    if (carried.demoted.length > 0) results.bearDroppedEvents.push(...carried.demoted);
                    if (carried.demoted.length > 0 || carried.settled > 0 || carried.bothWays > 0 || carried.slotOnly > 0) {
                        console.log(`🧷 Orchestrator: one night, one verdict — ${carried.demoted.length} kept cop${carried.demoted.length === 1 ? 'y' : 'ies'} of a night you judged on another source moved to the dropped pile, ${carried.settled} dropped cop${carried.settled === 1 ? 'y' : 'ies'} of a night you kept settled${carried.bothWays > 0 ? `, ${carried.bothWays} night(s) the store holds both ways left alone` : ''}${carried.slotOnly > 0 ? `, ${carried.slotOnly} pairing(s) sharing only a slot or a name left alone (no hard fact)` : ''}`);
                    }
                }

                const pointerSummary = sharedCore.reconcileAggregatorPointers(deduplicatedEvents, results);
                if (pointerSummary.venueOtherNight > 0) {
                    console.log(`🧭📆 Orchestrator: ${pointerSummary.venueOtherNight} aggregator cop${pointerSummary.venueOtherNight === 1 ? 'y' : 'ies'} withheld — the venue's own calendar lists the party on another night`);
                }
                if (pointerSummary.withheld > 0 || pointerSummary.imagesCleared > 0 || pointerSummary.backedByDropped > 0 || pointerSummary.pageUnread > 0 || pointerSummary.foldedInSlot > 0) {
                    console.log(`🧭 Orchestrator: aggregator pointers — ${pointerSummary.foldedInSlot} cop${pointerSummary.foldedInSlot === 1 ? 'y' : 'ies'} folded into the slot the site lists, ${pointerSummary.withheld} cop${pointerSummary.withheld === 1 ? 'y' : 'ies'} withheld (the site pointed at lists no such night), ${pointerSummary.backedByDropped} backed by a bear-dropped night, ${pointerSummary.imagesCleared} reused picture${pointerSummary.imagesCleared === 1 ? '' : 's'} cleared${pointerSummary.pageUnread > 0 ? `, ${pointerSummary.pageUnread} pointing at a page the source did not read (left as found)` : ''}`);
                }

                // Manual bear/not-bear overrides stored on calendar records win
                // over this run's automatic verdicts, in both directions.
                const bearOverrideContext = {
                    droppedEvents: hasBearDrops ? results.bearDroppedEvents : [],
                    demoted: [],
                    rescued: []
                };

                const analyzedEvents = await sharedCore.prepareEventsForCalendar(deduplicatedEvents, finalAdapter, config.config, bearOverrideContext);
                console.log(`🐻 Orchestrator: Calendar analysis complete (${deduplicatedEvents.length} unique)`);

                // Demoted events (kept by the cascade, overridden by a calendar
                // manual-not-bear record) surface alongside the cascade's drops;
                // rescued drops are already flagged `rescued` on their entries.
                if (bearOverrideContext.demoted.length > 0) {
                    if (!Array.isArray(results.bearDroppedEvents)) {
                        results.bearDroppedEvents = [];
                    }
                    results.bearDroppedEvents.push(...bearOverrideContext.demoted);
                }

                // A night the owner removed is remembered (shared-core
                // withholdRemovedNights): a NEW proposal that is the night
                // an approved removal card took off the calendar, resting
                // only on a listing site, is not proposed again — it goes to
                // the dropped pile with the removal's date and reason; a
                // first-party source stating the night again is proposed,
                // and its card says so. Adapters without the decision store
                // (the phone's own run) skip it. Nothing is deleted here.
                try {
                    if (typeof finalAdapter.loadApprovedRemovals === 'function'
                        && typeof sharedCore.withholdRemovedNights === 'function') {
                        const removals = await finalAdapter.loadApprovedRemovals();
                        const removed = sharedCore.withholdRemovedNights(analyzedEvents, removals);
                        if (removed.withheld.length > 0) {
                            if (!Array.isArray(results.bearDroppedEvents)) results.bearDroppedEvents = [];
                            results.bearDroppedEvents.push(...removed.withheld);
                        }
                        if (removed.removals > 0) {
                            console.log(`🕳️ Orchestrator: removed nights — ${removed.removals} approved removal(s) still to come remembered: ${removed.withheld.length} listing-site cop${removed.withheld.length === 1 ? 'y' : 'ies'} not proposed again (dropped pile), ${removed.stated} stated again by a first-party source (proposed, marked)${removed.broughtBack > 0 ? `, ${removed.broughtBack} brought back by you (proposed, marked)` : ''}`);
                        }
                    }
                } catch (error) {
                    console.log(`🕳️ Orchestrator: removed-night check skipped — ${error && error.message ? error.message : error}`);
                }

                // Store analyzed events back into results for display
                results.analyzedEvents = analyzedEvents;

                // REPORT-ONLY calendar hygiene: singles the run's matched
                // saved series appear to supersede. Runs AFTER the calendar
                // prep so the write path is byte-identical; any failure just
                // leaves the checklist empty. Deletion stays manual — nothing
                // here feeds executeCalendarActions.
                try {
                    if (typeof sharedCore.collectCalendarHygieneFindings === 'function') {
                        results.calendarHygiene = await sharedCore.collectCalendarHygieneFindings(analyzedEvents, finalAdapter);
                    }
                } catch (error) {
                    results.calendarHygiene = [];
                }

                // REPORT-ONLY "gone from its source": saved upcoming events
                // whose own links point into a site a first-party source
                // read in full this run, that nothing in the run matched,
                // two runs in a row (SharedCore.buildGoneFromSourceCandidates).
                // Rides with the run for the deck; the phone deletes only
                // what the owner approves there. Adapters without a saved-
                // events reader (the phone's own run) skip it.
                try {
                    if (typeof finalAdapter.listSavedUpcomingEvents === 'function'
                        && typeof sharedCore.buildGoneFromSourceCandidates === 'function') {
                        const cityKeys = new Set();
                        for (const event of analyzedEvents) {
                            const city = event && typeof event.city === 'string' ? event.city.trim() : '';
                            if (city && city !== 'unknown') cityKeys.add(city);
                        }
                        const savedByCity = await finalAdapter.listSavedUpcomingEvents([...cityKeys]);
                        const previousUpcoming = typeof finalAdapter.loadSourceUpcoming === 'function'
                            ? await finalAdapter.loadSourceUpcoming()
                            : null;
                        // A pin that disagrees with the same bar's other saved
                        // nights (SharedCore.stampPinsElsewhereForBar): a fact
                        // on the deck card, never a change.
                        try {
                            if (typeof sharedCore.stampPinsElsewhereForBar === 'function') {
                                // Past nights too: the published calendars the
                                // run already read (cached on the adapter).
                                const pastByCity = {};
                                if (typeof finalAdapter.getPublishedCalendarEvents === 'function') {
                                    for (const city of cityKeys) {
                                        const published = await finalAdapter.getPublishedCalendarEvents(city);
                                        if (published && Array.isArray(published.records)) pastByCity[city] = { records: published.records };
                                    }
                                }
                                sharedCore.stampPinsElsewhereForBar(analyzedEvents, savedByCity, { pastByCity });
                            }
                        } catch (pinError) {
                            console.log(`📍 Orchestrator: pin-elsewhere check skipped — ${pinError && pinError.message ? pinError.message : pinError}`);
                        }
                        const gone = sharedCore.buildGoneFromSourceCandidates(results, savedByCity, { previousUpcoming, cities: config.cities });
                        results.goneFromSource = gone;
                        // CALENDAR TWINS (SharedCore.buildCalendarTwinCandidates):
                        // one night saved twice in a city calendar. Every
                        // configured city, not only the ones this run read —
                        // a twin is the calendar's own state. Same card shape
                        // and the same phone path as a gone card.
                        try {
                            if (typeof sharedCore.buildCalendarTwinCandidates === 'function') {
                                const restCities = Object.keys(config.cities || {}).filter((city) => !cityKeys.has(city));
                                const restSaved = restCities.length > 0 ? await finalAdapter.listSavedUpcomingEvents(restCities) : {};
                                // The copy this run matched the site's listing to
                                // is the one kept, and a copy that already has a
                                // gone-from-source card gets no second card.
                                const twins = sharedCore.buildCalendarTwinCandidates({ ...savedByCity, ...restSaved }, {
                                    cities: config.cities,
                                    keptByRun: gone.keptByRun,
                                    matchedByRun: new Set(gone.matched),
                                    refusedByRun: gone.refused,
                                    carded: new Set(gone.candidates.map((card) => card.key))
                                });
                                gone.twins = twins.summary;
                                gone.candidates.push(...twins.candidates);
                                const t = twins.summary;
                                console.log(`👯 Orchestrator: calendar twins — ${t.singles} saved single(s) in ${t.cities} city calendar(s): ${t.pairs} pair(s) that are one night, ${t.candidates} on the deck${t.byRun ? `, ${t.byRun} with the extra copy named by this run's own match` : ''}${t.covered ? `, ${t.covered} already on a gone-from-source card` : ''}`);
                                for (const card of twins.candidates) {
                                    // The mirror is the kept copy, never a card.
                                    if (card.twinMirror) continue;
                                    console.log(`👯 TWIN: "${card.title}" (${card.city}, ${card.startDate ? card.startDate.slice(0, 10) : '?'}) is one night with the saved "${card.twinOf.title}" — ${card.why.join('; ')}; this copy is the extra (${card.extraWhy.length ? card.extraWhy.join(', ') : 'a tie, picked by uid'}). On the deck.`);
                                }
                            }
                        } catch (twinError) {
                            console.log(`👯 Orchestrator: calendar twins check skipped — ${twinError && twinError.message ? twinError.message : twinError}`);
                        }
                        // WHAT THE VENUE ITSELF SAYS (SharedCore
                        // .buildVenueStatementCandidates): its own "closed"
                        // row for a day, or its own calendar listing the
                        // party on another night than the only (aggregator)
                        // copies of a saved night. Ordinary gone cards.
                        try {
                            if (typeof sharedCore.buildVenueStatementCandidates === 'function') {
                                const stated = sharedCore.buildVenueStatementCandidates(results, savedByCity, {
                                    cities: config.cities,
                                    carded: new Set(gone.candidates.map((card) => card.key))
                                });
                                gone.venueStatements = stated.summary;
                                gone.candidates.push(...stated.candidates);
                                const v = stated.summary;
                                if (v.closures > 0 || v.otherNights > 0) {
                                    console.log(`🚪🕳️ Orchestrator: venue statements — ${v.closures} closure notice(s) read, ${v.closedNights} saved night(s) at a closed venue on the deck; ${v.otherNights} saved night(s) the venue's own calendar lists on another night on the deck`);
                                }
                                for (const card of stated.candidates) {
                                    console.log(`${card.proof.kind === 'venue-closed' ? '🚪🕳️ CLOSED' : '📆🕳️ OTHER NIGHT'}: saved "${card.title}" (${card.city}, ${card.startDate ? card.startDate.slice(0, 10) : '?'}${card.bar ? `, ${card.bar}` : ''}) — ${card.proof.detail}. On the deck as a removal card (${card.reason}); nothing is removed without your swipe.`);
                                }
                            }
                        } catch (statementError) {
                            console.log(`🚪🕳️ Orchestrator: venue statements check skipped — ${statementError && statementError.message ? statementError.message : statementError}`);
                        }
                        const s = gone.summary;
                        console.log(`🕳️ Orchestrator: gone from source — ${s.saved} saved upcoming event(s) in ${s.cities} city calendar(s), ${s.attributed} pointing into ${s.sites} site(s) read this run: ${s.seen} matched, ${s.firstMisses} first miss(es), ${s.candidates} on the deck (missing 2+ runs)${s.beyondHorizon ? `, ${s.beyondHorizon} beyond the source's horizon` : ''}${s.series ? `, ${s.series} series occurrence(s) left alone` : ''}${s.suppressedThin ? `, ${s.suppressedThin} frozen (thin read)` : ''}${s.suppressedDrift ? `, ${s.suppressedDrift} frozen (host in drift)` : ''}${s.suppressedCollapse ? `, ${s.suppressedCollapse} frozen (source degraded — a batch of its events went missing together)` : ''}${s.notRead ? `, ${s.notRead} pointing into a source that was NOT READ this run (nothing concluded)` : ''}${s.heldNoProof ? `, ${s.heldNoProof} not seen but held (no proof the site removed it)` : ''}${s.identityMisses ? `, ${s.identityMisses} listed by the site but not folded by the run (identity miss — logged, no card)` : ''}`);
                        // Held back, never silently: a card was due and
                        // nothing PROVES the site removed the event.
                        for (const item of Array.isArray(gone.held) ? gone.held : []) {
                            const label = item.reason === 'not-read' ? 'source not read' : item.reason === 'collapse' ? 'source degraded' : 'no proof';
                            console.log(`🕳️ HELD: "${item.title}" (${item.city}, ${item.day}) — no removal card (${label}): ${item.detail}.`);
                        }
                        for (const miss of Array.isArray(gone.identityMisses) ? gone.identityMisses : []) {
                            if (miss.proposal === 'still-listed' || miss.proposal === 'set-aside') {
                                console.log(`🕳️ IDENTITY: saved "${miss.title}" (${miss.city}, ${miss.day}${miss.bar ? `, ${miss.bar}` : ''}) is missing from ${miss.host}'s read, but the audit's deep check says ${miss.proposal === 'still-listed' ? 'its words are still on the site' : 'the run holds it under another title'} — a read problem, not a gone event; no card.`);
                                continue;
                            }
                            console.log(`🕳️ IDENTITY: saved "${miss.title}" (${miss.city}, ${miss.day}${miss.bar ? `, ${miss.bar}` : ''}) is listed by ${miss.host} that night at the same place as "${miss.listed}", but the run ${miss.proposal === 'new' ? 'proposes it as a NEW event' : miss.proposal === 'dropped' ? 'dropped it as not bear' : 'did not fold them'} — an identity gap, not a gone event; no card.`);
                        }
                        for (const card of gone.candidates) {
                            // A calendar twin has its own line above (👯 TWIN).
                            if (card.reason === 'twin') continue;
                            const instead = card.reason === 'duplicate'
                                ? ` — the site lists it and the run matched that to the saved "${card.duplicateOf.title}" (${card.duplicateOf.uid}): this copy is the extra`
                                : card.instead.sameNight.length > 0
                                ? ` — that night it lists: ${card.instead.sameNight.slice(0, 3).map((row) => `"${row.title}"${row.bar ? ` at ${row.bar}` : ''}${row.similar ? ' (similar name, other place — moved?)' : ''}`).join(', ')}`
                                : ' — nothing that night';
                            const moved = card.instead.sameTitle.length > 0 ? `; same name on ${card.instead.sameTitle.map((row) => row.day).join(', ')}` : '';
                            const deep = `${card.deepCheck ? `; deep check: ${card.deepCheck.verdict}` : ''}${card.proof && card.proof.detail ? `; proof: ${card.proof.detail}` : ''}`;
                            console.log(`🕳️ GONE: "${card.title}" (${card.city}, ${card.startDate ? card.startDate.slice(0, 10) : '?'}) — ${card.source} read ${card.host} this run (${card.siteEvents} events, through ${card.horizonDay}) and ${card.reason === 'duplicate' || card.reason === 'moved' ? 'the run has matched nothing to this saved copy' : 'has not listed it'} for ${card.misses} runs${instead}${moved}${deep}. On the deck.`);
                        }
                    }
                } catch (error) {
                    results.goneFromSource = null;
                    console.log(`🕳️ Orchestrator: gone-from-source check skipped — ${error && error.message ? error.message : error}`);
                }

                // Update totals to reflect cross-parser deduplication
                results.deduplicatedEvents = deduplicatedEvents.length;

                // Determine execution mode based on environment
                const automationRun = Boolean(config?.runtime?.automationRun);
                const isWidget = this.isScriptable && Boolean(config?.runtime?.runsInWidget);
                const hasDisplay = (this.isScriptable || this.isWeb) && !automationRun;
                if (automationRun) {
                    console.log('🐻 Orchestrator: Automation run detected - executing without UI prompt');
                }

                if (networkTruncated) {
                    const truncation = results.networkTruncated;
                    console.error(`🐻 Orchestrator: 🛑 NETWORK-TRUNCATED RUN — refusing the calendar write. The network was unreachable for ${truncation.idleSeconds}s (${truncation.failures} failures across ${truncation.hosts.length} hosts). Nothing was written; rerun when you have service and the cache will pick up where this stopped.`);
                    results.errors.push(`Run truncated: network unreachable for ${truncation.idleSeconds}s — calendar write refused, nothing was saved`);
                } else if (!isDryRun && typeof finalAdapter.executeCalendarActions === 'function' && analyzedEvents) {
                    if (hasDisplay && !isWidget) {
                        // If we have a display (not widget), show results first and let user decide
                        console.log('🐻 Orchestrator: Display mode - review results before execution');
                        // The display will handle the execution decision
                    } else {
                        // No display (automation or widget mode) - execute directly,
                        // excluding events from parsers marked dryRun
                        const executableEvents = this.modules.SharedCore.filterEventsForExecution(analyzedEvents);
                        const dryRunSkipped = analyzedEvents.length - executableEvents.length;
                        if (dryRunSkipped > 0) {
                            console.log(`🐻 Orchestrator: Excluding ${dryRunSkipped} events from dry-run parsers`);
                        }
                        // Big-drift merges wait on the deck (shared-core
                        // assessMergeDrift); the headless write never applies them.
                        const bigDriftWithheld = typeof this.modules.SharedCore.isBigDriftWithheld === 'function'
                            ? analyzedEvents.filter(event => this.modules.SharedCore.isBigDriftWithheld(event))
                            : [];
                        if (bigDriftWithheld.length > 0) {
                            console.log(`🐻 Orchestrator: 🧭 ${bigDriftWithheld.length} big-drift merge${bigDriftWithheld.length === 1 ? '' : 's'} withheld — waiting on the deck: ${bigDriftWithheld.map(event => `"${event.title || 'Unknown'}"`).join(', ')}`);
                        }
                        console.log(`🐻 Orchestrator: Executing calendar actions (${executableEvents.length} events)`);
                        try {
                            calendarEvents = await finalAdapter.executeCalendarActions(executableEvents, config);
                            console.log(`🐻 Orchestrator: ✓ Processed ${calendarEvents} events to calendar`);
                        } catch (error) {
                            console.error(`🐻 Orchestrator: ✗ Failed to process events to calendar: ${error.message}`);
                            results.errors.push(`Calendar processing failed: ${error.message}`);
                        }
                    }
                } else {
                    console.log('🐻 Orchestrator: Skipping calendar execution (dry run or unsupported)');
                }

                results.calendarEvents = calendarEvents;
            }

            // After calendar prep/dedup so merge-arbitration hits are counted too
            const aiWebParser = parsers['ai-web'];
            if (aiWebParser && aiWebParser.aiResponseCacheStats) {
                const { hits, misses, writes } = aiWebParser.aiResponseCacheStats;
                console.log(`🤖 AI Web: AI response cache summary — ${hits} hits, ${misses} misses, ${writes} writes`);
            }

            // Display results
            await finalAdapter.displayResults(results);

            return results;

        } catch (error) {
            console.error(`🐻 Orchestrator: ✗ Event scraping failed: ${error}`);
            
            // Only log error details if they exist and are meaningful
            if (error.stack && error.stack.trim()) {
                console.error(`🐻 Orchestrator: ✗ Error stack trace: ${error.stack}`);
            }
            if (error.name && error.name.trim()) {
                console.error(`🐻 Orchestrator: ✗ Error name: ${error.name}`);
            }
            if (error.message && error.message.trim()) {
                console.error(`🐻 Orchestrator: ✗ Error message: ${error.message}`);
            }
            
            // Try to show user-friendly error
            if (this.modules?.adapter) {
                try {
                    const adapter = new this.modules.adapter();
                    const errorName = error.name || 'Unknown Error';
                    const errorMessage = error.message || 'An unexpected error occurred';
                    await adapter.showError('Bear Event Scraper Error', `${errorName}: ${errorMessage}\n\nCheck console for full details.`);
                            } catch (displayError) {
                console.error(`🐻 Orchestrator: ✗ Failed to show error dialog: ${displayError}`);
            }
            }
            
            throw error;
        }
    }

    // Static method for easy execution
    static async execute() {
        const orchestrator = new BearEventScraperOrchestrator();
        return await orchestrator.run();
    }
}

// Wire the adapter's run-log tee into each loaded module's console. Modules
// without a __wireConsoleTee helper are skipped (event-schema never logs); a
// missing tee is a no-op — the Node/web adapters never expose one, so nothing
// changes off-device. Returns the collected restore functions (used by tests).
function wireConsoleTees(tee, modules) {
    const restores = [];
    if (typeof tee !== 'function' || !Array.isArray(modules)) {
        return restores;
    }
    for (const moduleExports of modules) {
        if (!moduleExports || typeof moduleExports.__wireConsoleTee !== 'function') {
            continue;
        }
        try {
            const restore = moduleExports.__wireConsoleTee(tee);
            if (typeof restore === 'function') {
                restores.push(restore);
            }
        } catch (wireError) {
            // Log wiring must never block startup.
        }
    }
    return restores;
}

// Auto-execute when loaded — but never on require(): in Node, only run when
// invoked directly, so tests/tools can import the orchestrator without scraping.
// Scriptable also defines a module global, so check importModule first.
const isScriptableEnvironment = typeof importModule !== 'undefined';
const isNodeEnvironment = !isScriptableEnvironment && typeof module !== 'undefined' && module.exports && typeof window === 'undefined';
const isDirectNodeRun = isNodeEnvironment && typeof require !== 'undefined' && require.main === module;
if (!isNodeEnvironment || isDirectNodeRun) {
    (async () => {
        try {
            const results = await BearEventScraperOrchestrator.execute();
            console.log('🐻 Bear Event Scraper: Execution completed successfully');
        } catch (error) {
            console.error(`🐻 Bear Event Scraper: Execution failed: ${error}`);
            if (typeof process !== 'undefined') {
                process.exitCode = 1;
            }
        } finally {
            if (typeof Script !== 'undefined' && typeof Script.complete === 'function') {
                Script.complete();
            }
        }
    })();
}

// Export for manual execution if needed
if (typeof module !== 'undefined' && module.exports) {
    module.exports = { BearEventScraperOrchestrator, wireConsoleTees };
} else if (typeof window !== 'undefined') {
    window.BearEventScraperOrchestrator = BearEventScraperOrchestrator;
} else {
    // Scriptable environment
    this.BearEventScraperOrchestrator = BearEventScraperOrchestrator;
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
