// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: deep-brown; icon-glyph: book-open;

// Display Saved Bear Event Scraper Run
// Loads previously saved run JSON from iCloud and renders via ScriptableAdapter
// 
// MODES:
// - Widget/Read-Only (readOnly: true): Safe viewing only, forces isDryRun override
// - Manual Run (readOnly: false): Preserves original config, allows calendar updates
// - Reviewed execute (query reviewExecute=1&runId=<id>): NO WebView — loads
//   that saved run plus the Mac-written owner-decisions.json and hands both
//   to ScriptableAdapter.executeReviewedSavedRun, which writes only what the
//   owner approved on the Mac server's swipe deck (tools/serve-results.js
//   /review builds the scriptable:///run link).

// Display-specific functionality
class SavedRunDisplay {
    constructor() {
        this.adapter = null;
        this.trace = [];
        this.macOrigin = '';     // the Mac server's https origin, from the execute link
        this.macFetchNote = '';  // why the Mac's copy of a run was not used
    }

    // Every "📱 Display:" line goes to the console AND to a short trace, so
    // a failure can carry the steps that led to it (see recordFailure).
    note(message) {
        console.log(message);
        this.trace.push(message);
        if (this.trace.length > 200) this.trace.shift();
    }

    // A failed load used to leave nothing behind: the script only prints to
    // Scriptable's console, which lives on the phone — "Could not load saved
    // run" on 2026-10-27 could not be diagnosed from the Mac. Every failure
    // now appends one JSON line to logs/phone-display-errors.ndjson under the
    // data folder (iCloud, so the Mac reads it) with the trace and the data
    // root the phone resolved; if that folder cannot be written, the old
    // Documents/chunky-dad-scraper folder gets the note. Returns the file
    // written, or null under Node / when nothing could be written.
    recordFailure(title, message, extra = {}) {
        if (typeof FileManager === 'undefined') return null;
        let fm = null;
        try { fm = FileManager.iCloud(); } catch (_) { return null; }
        const roots = [];
        try { roots.push(this.resolveDataRoot(fm)); } catch (_) { /* noted below */ }
        try { roots.push(fm.joinPath(fm.documentsDirectory(), 'chunky-dad-scraper')); } catch (_) { /* no documents dir */ }
        const line = JSON.stringify({
            at: new Date().toISOString(),
            title,
            message,
            dataRoot: roots[0] || null,
            ...extra,
            trace: this.trace.slice(-60)
        });
        for (const root of roots) {
            try {
                const dir = fm.joinPath(root, 'logs');
                if (!fm.fileExists(dir)) fm.createDirectory(dir, true);
                const file = fm.joinPath(dir, SavedRunDisplay.FAILURE_NOTE_FILE);
                let existing = '';
                if (fm.fileExists(file)) {
                    try { existing = fm.readString(file) || ''; } catch (_) { existing = ''; }
                }
                fm.writeString(file, existing + line + '\n');
                return file;
            } catch (_) { /* try the next root */ }
        }
        return null;
    }

    // Alert + note: the alert names the file so the owner knows the Mac can
    // read what happened without the phone's console.
    async failLoud(title, message, extra = {}) {
        const file = this.recordFailure(title, message, extra);
        await this.postPhoneNote(title, message, extra);
        const where = file ? `logs/${SavedRunDisplay.FAILURE_NOTE_FILE}` : '';
        await this.showError(title, where ? `${message}\n\nWhat happened is noted in ${where} in iCloud, so the Mac can read it.` : message);
    }

    async showError(title, message) {
        const alert = new Alert();
        alert.title = title;
        alert.message = message;
        alert.addAction('OK');
        await alert.present();
    }

    async listSavedRuns() {
        // Read directory contents directly - no index needed
        try {
            const fm = FileManager.iCloud();
            const rootDir = this.resolveDataRoot(fm);
            const runsDir = fm.joinPath(rootDir, 'runs');
            
            this.note(`📱 Display: Checking for saved runs in ${runsDir}`);
            
            // Check if root directory exists first
            if (!fm.fileExists(rootDir)) {
                fm.createDirectory(rootDir, true);
            }
            
            if (!fm.fileExists(runsDir)) {
                fm.createDirectory(runsDir, true);
                this.note(`📱 Display: No saved runs found - created runs directory`);
                return [];
            }
            
            // LIST WITHOUT DOWNLOADING: enumeration is metadata-only
            // (listContents/isDirectory/isFileDownloaded). The old per-file
            // downloadFileFromiCloud here blocked the entire screen on one
            // Mac-written run file still uploading to iCloud (2026-08-15
            // hang). The YYYYMMDD-HHMMSS filename already carries the list
            // label; the actual download happens on OPEN, bounded — see
            // loadSavedRun.
            const { ScriptableAdapter } = importModule('adapters/scriptable-adapter');
            const { entries: jsonFiles, errors: fileErrors } =
                ScriptableAdapter.listSavedRunEntries(fm, runsDir);

            this.note(`📱 Display: Found ${jsonFiles.length} saved runs${fileErrors.length > 0 ? ` (${fileErrors.length} files had errors)` : ''}`);

            if (jsonFiles.length === 0) {
                this.note(`📱 Display: No .json run files found in directory`);
            }

            const syncingCount = jsonFiles.filter(e => e.downloaded === false).length;
            if (syncingCount > 0) {
                this.note(`📱 Display: ${syncingCount} run(s) not yet downloaded from iCloud — listed as syncing, downloaded on open`);
            }

            return jsonFiles;
        } catch (e) {
            this.note(`📱 Display: Failed to read runs directory: ${e.message}`);
            return [];
        }
    }

    async loadSavedRun(runId) {
        try {
            this.note(`📱 Display: loadSavedRun called with runId: ${JSON.stringify(runId)} (type: ${typeof runId})`);
            
            const fm = FileManager.iCloud();
            const documentsDir = fm.documentsDirectory();
            const rootDir = this.resolveDataRoot(fm);
            const runsDir = fm.joinPath(rootDir, 'runs');
            const fileName = `${runId}.json`;
            const runFilePath = fm.joinPath(runsDir, fileName);
            
            this.note(`📱 Display: Path components - documentsDir: ${documentsDir}`);
            this.note(`📱 Display: Path components - rootDir: ${rootDir}`);
            this.note(`📱 Display: Path components - runsDir: ${runsDir}`);
            this.note(`📱 Display: Path components - fileName: ${fileName}`);
            this.note(`📱 Display: Loading run from: ${runFilePath}`);
            if (!fm.fileExists(runFilePath)) {
                // Not an error in the run: iCloud has not delivered the Mac's
                // file to this phone yet (2026-10-29, twice: "Could not load
                // saved run" within 15 minutes of the Mac writing it, the
                // Mac reporting every upload done). The caller may fetch it
                // from the Mac instead (fetchRunFromMac).
                this.note(`📱 Display: Run file is not on this phone yet (iCloud has not delivered it): ${runFilePath}`);
                return { __icloudSyncPending: true, notOnPhone: true, runId };
            }

            // DOWNLOAD ON OPEN, BOUNDED: fetch just this run's file with a
            // 30s cap so an iCloud sync stall surfaces an alert and returns
            // to the list instead of hanging the screen. On timeout the
            // kicked download keeps running in the background, so trying
            // again shortly usually finds the file already local.
            const { ScriptableAdapter } = importModule('adapters/scriptable-adapter');
            const syncTimeoutMs = 30000;
            this.note(`📱 Display: Ensuring run file is local (bounded ${syncTimeoutMs / 1000}s iCloud download): ${fileName}`);
            const download = await ScriptableAdapter.downloadFileBounded(fm, runFilePath, syncTimeoutMs);
            if (!download.ok && download.timedOut) {
                this.note(`📱 Display: Run ${runId} is still syncing from iCloud after ${syncTimeoutMs / 1000}s — not blocking the list`);
                return { __icloudSyncPending: true, runId };
            }
            if (!download.ok && download.error) {
                this.note(`📱 Display: Bounded iCloud download reported: ${download.error} — falling through to read retries`);
            }

            // Robust iCloud download with multiple retries
            let content = null;
            const maxRetries = 3;
            
            for (let attempt = 1; attempt <= maxRetries; attempt++) {
                this.note(`📱 Display: Download attempt ${attempt}/${maxRetries}`);
                
                try {
                    // The bounded download above already confirmed the
                    // file is local on a clean first pass — a second
                    // downloadFileFromiCloud on a 12MB run file is a
                    // second wait for nothing.
                    if (download.ok && attempt === 1) {
                        this.note(`📱 Display: Bounded download confirmed the file is local — reading it`);
                    } else {
                        await fm.downloadFileFromiCloud(runFilePath);
                        this.note(`📱 Display: Download completed for attempt ${attempt}`);
                    }
                } catch (downloadError) {
                    this.note(`📱 Display: Download attempt ${attempt} failed: ${downloadError.message}`);
                }
                
                // Try to read the file
                content = fm.readString(runFilePath);
                this.note(`📱 Display: Read attempt ${attempt} result: ${content === null ? 'null' : content === undefined ? 'undefined' : `${content.length} characters`}`);
                
                if (content !== null && content !== undefined && content.trim().length > 0) {
                    this.note(`📱 Display: Successfully got content on attempt ${attempt}`);
                    break;
                }
                
                if (attempt < maxRetries) {
                    this.note(`📱 Display: Waiting 2 seconds before retry...`);
                    await new Promise(resolve => Timer.schedule(2000, false, resolve));
                }
            }
            
            if (content === null || content === undefined) {
                this.note(`📱 Display: File content is null or undefined after retry`);
                return null;
            }
            
            if (content.trim().length === 0) {
                this.note(`📱 Display: File content is empty`);
                return null;
            }
            
            this.note(`📱 Display: Successfully read file, content length: ${content.length}`);
            const parseStartedAt = Date.now();
            const parsed = JSON.parse(content);
            this.note(`📱 Display: Successfully parsed JSON in ${Date.now() - parseStartedAt}ms, keys: ${Object.keys(parsed)}`);
            return parsed;
        } catch (e) {
            this.note(`📱 Display: Failed to load run ${runId}: ${e.message}`);
            return null;
        }
    }

    // The saved-run → adapter contract, shared by the display and the
    // reviewed-execute paths. readOnly !== false forces dryRun on every
    // parser (display safety); the reviewed path passes readOnly: false.
    buildResultsLike(saved, options = {}) {
        // Normalize to the same shape expected by display/present methods
        // (re-saving is prevented by the _isDisplayingSavedRun flag the adapter checks)
        let config = saved?.config;
        
        // If readOnly mode (default), force isDryRun override for all parsers
        if (options.readOnly !== false && config && config.parsers) {
            config = JSON.parse(JSON.stringify(config)); // Clone
            config.parsers = config.parsers.map(parser => ({
                ...parser,
                dryRun: true  // Total override - force dry run mode
            }));
        }
        
        const savedRunContext = saved?.runContext || saved?.summary?.runContext || null;
        const resultsLike = {
            totalEvents: saved?.summary?.totals?.totalEvents || 0,
            bearEvents: saved?.summary?.totals?.bearEvents || 0,
            calendarEvents: 0, // Display-only value; the adapter's _isDisplayingSavedRun guard is what prevents re-saving
            errors: saved?.errors || [],
            parserResults: saved?.parserResults || [],
            analyzedEvents: Array.isArray(saved?.analyzedEvents) ? saved.analyzedEvents : [],
            // Dropped non-bear events are part of the run's result and the
            // results UI renders them as real event cards. Omitting them
            // here made that whole section invisible for saved runs — the
            // one place you actually review a past run's bear calls.
            // (Overrides stay inert: _isDisplayingSavedRun renders the
            // section read-only.)
            bearDroppedEvents: Array.isArray(saved?.bearDroppedEvents) ? saved.bearDroppedEvents : [],
            // Report-only calendar hygiene checklist — render it for
            // saved runs too (older runs simply have none).
            calendarHygiene: Array.isArray(saved?.calendarHygiene) ? saved.calendarHygiene : [],
            // "Gone from its source" cards (SharedCore
            // .buildGoneFromSourceCandidates): the reviewed execute deletes
            // the ones the owner approved on the deck.
            goneFromSource: saved?.goneFromSource && typeof saved.goneFromSource === 'object' ? saved.goneFromSource : null,
            config: config,
            sourceRunId: saved?.summary?.runId || null,
            // Execute-from-saved-run support (adapter feature-detects all
            // of these; older adapters simply ignore them):
            // — the run's saved timestamp drives the staleness guard and
            //   keeps a post-execution rewrite on the SAME file/timestamp
            _savedRunTimestamp: saved?.summary?.timestamp || null,
            // — prior executions are threaded back so a re-execution
            //   APPENDS to the audit trail instead of overwriting it
            savedRunExecutions: Array.isArray(saved?.executions) ? saved.executions : [],
            // — prior ICS-export UID ledger entries thread back the same
            //   way, so a post-execution rewrite appends instead of
            //   erasing the uids earlier exports minted
            icsExports: Array.isArray(saved?.icsExports) ? saved.icsExports : [],
            // — the ORIGINAL config (pre readOnly dryRun-forcing clone),
            //   so a post-execution rewrite records what the run really ran with
            _savedRunOriginalConfig: saved?.config || null,
            runContext: {
                type: 'display',
                environment: 'scriptable',
                trigger: 'saved-run',
                original: savedRunContext
            },
            _savedRunContext: savedRunContext,
            _isDisplayingSavedRun: true // Flag to indicate this is a saved run display
        };
        return resultsLike;
    }

    // The data folder, wherever it is (ScriptableAdapter.resolveDataRoot:
    // the chunky-dad-data bookmark once the data moved there, else
    // Documents/chunky-dad-scraper).
    resolveDataRoot(fm) {
        try {
            const { ScriptableAdapter } = importModule('adapters/scriptable-adapter');
            if (typeof ScriptableAdapter.resolveDataRoot === 'function') return ScriptableAdapter.resolveDataRoot(fm);
        } catch (_) { /* old adapter: the old place */ }
        return fm.joinPath(fm.documentsDirectory(), 'chunky-dad-scraper');
    }

    createAdapter() {
        const scraperConfig = importModule('scraper-input');
        const scraperCities = importModule('scraper-cities');
        const { ScriptableAdapter } = importModule('adapters/scriptable-adapter');
        this.adapter = new ScriptableAdapter({
            ...scraperConfig,
            cities: scraperCities
        });
        return this.adapter;
    }

    // SNAPSHOT ONLY (owner, 2026-09-30: "is there a way we can update one
    // of the scripts on my phone to write the file we need without going
    // through the whole rigamaroo of doing a scrape?"). The Mac analyses its
    // runs against calendar-snapshot/<city>.json and reads which calendars
    // the phone has from calendar-snapshot/calendars.json; both were only
    // ever written at the end of a phone run or a reviewed execute, so new
    // calendars stayed "missing on the phone" on the deck until one of those
    // happened. This reads every configured city's calendar and writes both,
    // and nothing else: no fetch, no run file, no calendar write.
    async refreshCalendarSnapshots() {
        const startedAt = Date.now();
        const adapter = this.createAdapter();
        if (typeof adapter.writeCalendarSnapshots !== 'function') {
            await this.showError('Adapter too old', 'This adapter has no writeCalendarSnapshots — update scripts/adapters/scriptable-adapter.js.');
            return null;
        }
        const cities = adapter.cities && typeof adapter.cities === 'object' ? adapter.cities : {};
        const cityKeys = Object.keys(cities).filter((key) => cities[key] && typeof cities[key].calendar === 'string' && cities[key].calendar);
        const written = await adapter.writeCalendarSnapshots(cityKeys);
        const summary = SavedRunDisplay.describeSnapshotRefresh(cityKeys, written, cities, Date.now() - startedAt);
        this.note(`📱 Display: ${summary.line}`);
        // The inbox: pages the Mac asked the phone to fetch (hosts that
        // answer the Mac 429), read here through a headless web view into
        // the shared page cache. Part of "the phone does its part".
        if (typeof adapter.fulfillInboxRequests === 'function') {
            const inbox = await adapter.fulfillInboxRequests();
            if (inbox.asked > 0) {
                const line = `Inbox: ${inbox.fetched} page(s) fetched for the Mac${inbox.failed ? `, ${inbox.failed} failed` : ''}${inbox.skipped ? `, ${inbox.skipped} left for next time` : ''}`;
                this.note(`📱 Display: ${line}`);
                summary.message += `\n\n${line}${inbox.details.length ? `\n${inbox.details.slice(0, 6).join('\n')}` : ''}`;
            }
        }
        try {
            const alert = new Alert();
            alert.title = summary.title;
            alert.message = summary.message;
            alert.addAction('OK');
            await alert.present();
        } catch (_) { /* no UI (a shortcut run): the log line above is the record */ }
        return { cityKeys, written, missing: summary.missing };
    }

    // What a snapshot refresh did, in the owner's terms: how many calendars
    // were read, how many occurrences, and which configured cities have no
    // calendar on this phone (by the exact calendar name to create).
    static describeSnapshotRefresh(cityKeys, written, cities, elapsedMs) {
        const keys = Array.isArray(cityKeys) ? cityKeys : [];
        const done = Array.isArray(written) ? written : [];
        const have = new Set(done.map((entry) => entry && entry.cityKey));
        const missing = keys.filter((key) => !have.has(key))
            .map((key) => (cities && cities[key] && cities[key].calendar) || key);
        const events = done.reduce((sum, entry) => sum + (Number(entry && entry.events) || 0), 0);
        const seconds = Math.round((Number(elapsedMs) || 0) / 100) / 10;
        const title = missing.length === 0 ? 'Snapshot refreshed' : `Snapshot refreshed — ${missing.length} calendar${missing.length === 1 ? '' : 's'} missing`;
        const lines = [`${done.length} of ${keys.length} city calendars read, ${events} event${events === 1 ? '' : 's'}, in ${seconds}s.`];
        if (missing.length > 0) lines.push(`Not on this phone: ${missing.join(', ')}.`);
        lines.push('The Mac uses this on its next run; the review deck shows it on reload.');
        return { title, message: lines.join('\n\n'), missing, line: `Calendar snapshot refreshed — ${done.length} of ${keys.length} calendars, ${events} events, ${missing.length} missing${missing.length ? ` (${missing.join(', ')})` : ''}` };
    }

    // scriptable:///run?scriptName=<this>&runId=<id>&reviewExecute=1 — the
    // Mac server's "Execute on phone" link. Loads the named run, the owner's
    // decisions, and executes without presenting the results sheet.
    // iCloud is not the only road to the Mac's run file. The deck's execute
    // link carries runUrl, the Mac server's own copy of the run over the
    // tailnet (/review/run/<id>.json, https only): when iCloud has not
    // delivered the file to this phone, fetch it from there, keep it in the
    // runs folder like a synced one, and carry on. Returns the parsed run or
    // null (the note says why).
    async fetchRunFromMac(runId, runUrl) {
        const url = typeof runUrl === 'string' ? runUrl.trim() : '';
        // Why the Mac's copy was not used — the alert repeats it
        // (describeSyncPending), so "still syncing" never hides a dead link.
        this.macFetchNote = '';
        const fail = (why) => { this.macFetchNote = why; this.note(`📱 Display: ${why}`); return null; };
        if (!url) return fail('the execute link carried no Mac address for the run (open the deck over its https tailnet name)');
        if (!/^https:\/\//i.test(url)) return fail(`the Mac address is not https (${url}) — not trusted`);
        try {
            this.note(`📱 Display: iCloud has not delivered run ${runId} — fetching it from the Mac: ${url}`);
            const startedAt = Date.now();
            const request = new Request(url);
            request.timeoutInterval = 120;
            const text = await request.loadString();
            const status = request.response && typeof request.response.statusCode === 'number' ? request.response.statusCode : 200;
            if (status !== 200 || typeof text !== 'string' || !text.trim()) {
                return fail(`the Mac answered ${status} with ${typeof text === 'string' ? text.length : 0} characters — not a run`);
            }
            const parsed = JSON.parse(text);
            const fetchedRunId = parsed && parsed.summary && typeof parsed.summary.runId === 'string' ? parsed.summary.runId : '';
            if (fetchedRunId !== runId) {
                return fail(`the Mac's file names run "${fetchedRunId}", not ${runId} — ignored`);
            }
            const fm = FileManager.iCloud();
            const runsDir = fm.joinPath(this.resolveDataRoot(fm), 'runs');
            const runFilePath = fm.joinPath(runsDir, `${runId}.json`);
            try {
                if (!fm.fileExists(runsDir)) fm.createDirectory(runsDir, true);
                if (!fm.fileExists(runFilePath)) fm.writeString(runFilePath, text);
            } catch (writeError) {
                this.note(`📱 Display: could not keep the fetched run in iCloud (${writeError.message}) — using it for this execute only`);
            }
            this.note(`📱 Display: run ${runId} fetched from the Mac in ${Date.now() - startedAt}ms (${text.length} characters)`);
            return parsed;
        } catch (error) {
            return fail(`fetching run ${runId} from the Mac (${url}) failed: ${error.message}`);
        }
    }

    // The run file when iCloud has already delivered it to this phone: a
    // metadata check (isFileDownloaded) and a read, no download wait. Null
    // when the file is missing, still a cloud placeholder, or unreadable.
    readRunAlreadyOnPhone(runId) {
        try {
            const fm = FileManager.iCloud();
            const runFilePath = fm.joinPath(fm.joinPath(this.resolveDataRoot(fm), 'runs'), `${runId}.json`);
            if (!fm.fileExists(runFilePath)) return null;
            if (typeof fm.isFileDownloaded === 'function' && fm.isFileDownloaded(runFilePath) !== true) {
                this.note(`📱 Display: run ${runId} is on this phone as an iCloud placeholder only — not downloaded yet`);
                return null;
            }
            const content = fm.readString(runFilePath);
            if (typeof content !== 'string' || !content.trim()) return null;
            const parsed = JSON.parse(content);
            this.note(`📱 Display: run ${runId} was already on this phone (${content.length} characters)`);
            return parsed;
        } catch (error) {
            this.note(`📱 Display: reading the phone's copy of run ${runId} failed: ${error.message}`);
            return null;
        }
    }

    // The Mac server's https origin, from the execute link's runUrl.
    resolveMacOrigin(runUrl) {
        const match = /^(https:\/\/[^/?#]+)/i.exec(typeof runUrl === 'string' ? runUrl.trim() : '');
        return match ? match[1] : '';
    }

    // One line to the Mac server (POST /review/phone-note) so what the phone
    // did or hit reads on the deck at once, instead of after iCloud syncs
    // logs/ back to the Mac (hours on 2026-10-30: three executes, no trace).
    // Best effort: nothing without an https Mac origin, never throws, 10 s.
    async postPhoneNote(title, message, extra = {}) {
        if (!this.macOrigin || typeof Request === 'undefined') return false;
        try {
            const request = new Request(`${this.macOrigin}/review/phone-note`);
            request.method = 'POST';
            request.headers = { 'Content-Type': 'application/json' };
            request.timeoutInterval = 10;
            request.body = JSON.stringify({ at: new Date().toISOString(), title, message, ...SavedRunDisplay.compactForNote(extra), trace: this.trace.slice(-30) });
            await request.loadString();
            return true;
        } catch (error) {
            this.note(`📱 Display: could not tell the Mac (${error.message})`);
            return false;
        }
    }

    // Keep a note small: top-level values whose JSON stays short.
    static compactForNote(value) {
        if (!value || typeof value !== 'object') return {};
        const out = {};
        for (const [key, entry] of Object.entries(value)) {
            try {
                const json = JSON.stringify(entry);
                if (typeof json === 'string' && json.length <= 4000) out[key] = JSON.parse(json);
            } catch (_) { /* unserialisable — left out */ }
        }
        return out;
    }

    // One sentence for a run iCloud has not delivered or finished syncing.
    describeSyncPending(saved, runId, macNote = '') {
        const base = saved && saved.notOnPhone
            ? `Run ${runId} has not reached this phone from iCloud yet — the Mac's upload or this phone's sync is still in flight. Try the link again in a few minutes, or open the file in Files › iCloud Drive › chunky-dad-data › runs to pull it.`
            : `Run ${runId} is still syncing from iCloud — try the link again shortly.`;
        return macNote ? `${base}\n\nThe Mac could not hand it over either: ${macNote}.` : base;
    }

    async executeReviewedRun(options = {}) {
        const runId = typeof options.runId === 'string' ? options.runId.trim() : '';
        if (!runId) {
            await this.failLoud('No run named', 'reviewExecute needs a runId — open the link from the Mac server\'s review page.', { options });
            return null;
        }
        // Phase timings in the log: "the script takes forever to load" needs
        // a number per phase (iCloud download + read + parse of the run
        // file, adapter + decisions load) before anything can be sped up.
        const startedAt = Date.now();
        // The Mac is one request away over the tailnet; iCloud is minutes to
        // hours behind it (2026-10-30: three executes in a row ended at
        // "Still syncing from iCloud" while the Mac served the same 20 MB
        // file in a third of a second). So: the phone's own copy when iCloud
        // has already delivered it, else the Mac, and iCloud's download only
        // when the link named no Mac or the Mac did not answer.
        this.macOrigin = this.resolveMacOrigin(options.runUrl);
        let saved = options.runUrl ? this.readRunAlreadyOnPhone(runId) : null;
        let macNote = options.runUrl ? '' : 'the execute link carried no Mac address for the run';
        if (!saved && options.runUrl) {
            saved = await this.fetchRunFromMac(runId, options.runUrl);
            if (!saved) macNote = this.macFetchNote || 'the Mac did not answer';
        }
        if (!saved) saved = await this.loadSavedRun(runId);
        const loadedAt = Date.now();
        if (saved && saved.__icloudSyncPending === true) {
            await this.failLoud('Still syncing from iCloud', this.describeSyncPending(saved, runId, macNote), { runId, runUrl: options.runUrl || null, macNote });
            return null;
        }
        if (!saved) {
            await this.failLoud('Load failed', `Could not load saved run: ${runId}`, { runId });
            return null;
        }
        const resultsLike = this.buildResultsLike(saved, { readOnly: false });
        const adapter = this.createAdapter();
        // The decisions take the same road as the run: the Mac's own copy
        // first, iCloud's only when the Mac does not answer and only when it
        // is the store the deck showed (the link's decisions/decisionsAt).
        // An older copy is a refusal, never an execute on part of the
        // swipes (2026-11-18: 79 approved removals unseen, nothing said).
        let decisions = [];
        let decisionSource = null;
        if (typeof adapter.loadOwnerDecisionsForExecute === 'function') {
            decisionSource = await adapter.loadOwnerDecisionsForExecute({
                macOrigin: this.macOrigin,
                expectedCount: Number.isInteger(options.decisionCount) ? options.decisionCount : null,
                expectedNewest: options.decisionsAt || ''
            });
            if (decisionSource.refused) {
                await this.failLoud(decisionSource.title, decisionSource.message, {
                    runId, phoneDecisions: decisionSource.count, phoneNewest: decisionSource.newest || null,
                    deckDecisions: Number.isInteger(options.decisionCount) ? options.decisionCount : null, deckNewest: options.decisionsAt || null,
                    macNote: decisionSource.macNote
                });
                return null;
            }
            decisions = decisionSource.decisions;
        } else if (typeof adapter.loadOwnerDecisions === 'function') {
            decisions = await adapter.loadOwnerDecisions();
        }
        this.note(`📱 Display: Reviewed execute of run ${runId} with ${decisions.length} owner decision(s)${decisionSource ? ` from ${decisionSource.source === 'mac' ? 'the Mac' : 'the phone\'s iCloud copy'}` : ''} — run file loaded in ${loadedAt - startedAt}ms, adapter + decisions in ${Date.now() - loadedAt}ms`);
        if (typeof adapter.executeReviewedSavedRun !== 'function') {
            await this.showError('Adapter too old', 'This adapter has no executeReviewedSavedRun — update scripts/adapters/scriptable-adapter.js.');
            return null;
        }
        const summary = await adapter.executeReviewedSavedRun(resultsLike, decisions, { decisionSource });
        const tally = summary && summary.decisions && typeof summary.decisions === 'object' ? summary.decisions : null;
        const tallyText = tally
            ? ` — decisions: ${tally.inStore} in the store (${tally.source === 'mac' ? 'from the Mac' : 'the phone\'s iCloud copy'}), ${tally.actedOn} acted on, ${tally.skipped} skipped`
            : '';
        await this.postPhoneNote('Executed', `Run ${runId} executed on the phone${tallyText}`, { runId, summary });
        return summary;
    }

    async displaySavedRun(options = {}) {
        try {
            const runs = await this.listSavedRuns();
            if (!runs || runs.length === 0) {
                await this.failLoud('No saved runs', 'No saved runs were found to display.\n\nTo create runs, first run the bear-event-scraper-unified.js script.\n\nRuns are saved in the chunky-dad-scraper/runs/ directory relative to where this script is located.');
                return;
            }

            // Interactive mode loops back to the picker when a run's iCloud
            // download times out, instead of hanging or dead-ending.
            const interactive = !options.runId && !options.last && options.presentHistory;
            let saved = null;
            let runIdString = null;
            for (;;) {
                let runToShow = null;
                if (options.runId) {
                    runToShow = options.runId;
                } else if (options.last) {
                    runToShow = runs[0].runId || runs[0];
                } else if (options.presentHistory) {
                    // Simple selection UI using Alert
                    const alert = new Alert();
                    alert.title = 'Select Saved Run';
                    alert.message = 'Choose a run to display';
                    runs.slice(0, 25).forEach((r, idx) => {
                        const syncMark = r.downloaded === false ? ' ☁️ syncing…' : '';
                        const label = (r.timestamp ? `${idx + 1}. ${r.timestamp}` : `${idx + 1}. ${r.runId}`) + syncMark;
                        alert.addAction(label);
                    });
                    alert.addCancelAction('Cancel');
                    const idx = await alert.present();
                    if (idx < 0 || idx >= runs.length) return;
                    runToShow = runs[idx].runId || runs[idx];
                }

                if (!runToShow) {
                    runToShow = runs[0].runId || runs[0];
                }

                this.note(`📱 Display: About to load runToShow: ${JSON.stringify(runToShow)} (type: ${typeof runToShow})`);

                // Ensure runToShow is a string, not an object
                runIdString = typeof runToShow === 'string' ? runToShow : runToShow.runId || runToShow.toString();
                this.note(`📱 Display: Final runId to load: ${runIdString}`);

                saved = await this.loadSavedRun(runIdString);
                if (saved && saved.__icloudSyncPending === true) {
                    await this.showError('Still syncing from iCloud', this.describeSyncPending(saved, runIdString));
                    if (interactive) {
                        saved = null;
                        continue; // back to the run list
                    }
                    return;
                }
                break;
            }

            if (!saved) {
                await this.failLoud('Load failed', `Could not load saved run: ${runIdString}`, { runId: runIdString });
                return;
            }

            const resultsLike = this.buildResultsLike(saved, options);

            // Initialize adapter and display results
            const adapter = this.createAdapter();
            await adapter.displayResults(resultsLike);
        } catch (e) {
            this.note(`📱 Display: Failed to display saved run: ${e.message}`);
        }
    }
}

SavedRunDisplay.FAILURE_NOTE_FILE = 'phone-display-errors.ndjson';

// Launch options from the URL-scheme / widget parameters. Pure, exported
// for tests: runId (query runId/runid or widget "runid:<id>"), last (query
// or widget "last"), presentHistory, readOnly (default true), and
// reviewExecute (the Mac server's link — needs runId).
function parseLaunchOptions(query = {}, widgetParam = null) {
    const toBool = (value, fallback) => {
        if (value === undefined || value === null) return fallback;
        if (typeof value === 'boolean') return value;
        const normalized = String(value).toLowerCase();
        if (['1', 'true', 'yes', 'y', 'on'].includes(normalized)) return true;
        if (['0', 'false', 'no', 'n', 'off'].includes(normalized)) return false;
        return fallback;
    };
    const params = query && typeof query === 'object' ? query : {};
    const runIdFromQuery = params.runId || params.runid || null;
    let runIdFromParam = null;
    let lastFromParam = false;
    if (widgetParam) {
        const trimmed = String(widgetParam).trim();
        if (trimmed.toLowerCase() === 'last') {
            lastFromParam = true;
        } else if (trimmed.toLowerCase().startsWith('runid:')) {
            runIdFromParam = trimmed.slice('runid:'.length).trim();
        }
    }
    const runId = runIdFromQuery || runIdFromParam || null;
    const last = runId ? false : (toBool(params.last, false) || lastFromParam);
    const presentHistoryDefault = !runId && !last;
    const reviewExecute = Boolean(runId) && toBool(params.reviewExecute, false);
    // The Mac server's own copy of the run (https only — the tailnet name),
    // for when iCloud has not delivered the file to this phone.
    const runUrlRaw = typeof params.runUrl === 'string' ? params.runUrl.trim() : '';
    const runUrl = reviewExecute && /^https:\/\//i.test(runUrlRaw) ? runUrlRaw : null;
    // The Mac's decision store as the deck showed it (count + newest stamp):
    // what the phone's iCloud copy must match when the Mac does not answer.
    const decisionCountRaw = reviewExecute && /^\d+$/.test(String(params.decisions || '').trim()) ? Number(String(params.decisions).trim()) : null;
    const decisionsAtRaw = typeof params.decisionsAt === 'string' ? params.decisionsAt.trim() : '';
    const decisionsAt = reviewExecute && decisionCountRaw !== null && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(decisionsAtRaw) ? decisionsAtRaw : '';
    // scriptable:///run?scriptName=<this>&snapshot=1 (or the widget/shortcut
    // parameter "snapshot"): read the calendars and write the snapshot files
    // the Mac analyses against — no scrape, no run, no calendar write.
    const snapshot = toBool(params.snapshot, false)
        || (widgetParam !== null && widgetParam !== undefined && String(widgetParam).trim().toLowerCase() === 'snapshot');
    return {
        snapshot,                               // refresh the calendar snapshot only
        last,                                   // auto-load most recent
        runId,                                  // a specific runId like "20250101-120000"
        presentHistory: toBool(params.presentHistory, presentHistoryDefault),
        readOnly: toBool(params.readOnly, true), // TOTAL OVERRIDE: forces isDryRun=true, set false for calendar updates
        reviewExecute,                          // execute the owner-reviewed plan, no results sheet
        runUrl,                                 // where the Mac serves this run when iCloud lags
        // the deck's decision store stamp, when the link carries one
        ...(decisionCountRaw !== null ? { decisionCount: decisionCountRaw, decisionsAt } : {})
    };
}

// Auto-execute when loaded in Scriptable — never on require() in Node, so
// scripts/display-saved-run.test.js can import the class and the option
// parser (same guard as bear-event-scraper-unified.js).
const isScriptableEnvironment = typeof importModule !== 'undefined';
const isNodeEnvironment = !isScriptableEnvironment && typeof module !== 'undefined' && module.exports && typeof window === 'undefined';
if (!isNodeEnvironment) {
    (async () => {
        try {
            const display = new SavedRunDisplay();
            const query = (typeof args !== 'undefined' && args.queryParameters) ? args.queryParameters : {};
            const widgetParam = (typeof args !== 'undefined' && args.widgetParameter) ? args.widgetParameter : null;
            const OPTIONS = parseLaunchOptions(query, widgetParam);
            if (OPTIONS.snapshot) {
                await display.refreshCalendarSnapshots();
            } else if (OPTIONS.reviewExecute) {
                await display.executeReviewedRun(OPTIONS);
            } else {
                await display.displaySavedRun(OPTIONS);
            }
        } catch (e) {
            console.error(`Display Saved Run failed: ${e.message}`);
            try { display.recordFailure('Display Saved Run Error', e.message, { stack: String(e.stack || '') }); } catch (_) { /* the alert still shows */ }
            try { await display.postPhoneNote('Display Saved Run Error', e.message, { stack: String(e.stack || '') }); } catch (_) { /* best effort */ }
            const alert = new Alert();
            alert.title = 'Display Saved Run Error';
            alert.message = `${e.message}`;
            alert.addAction('OK');
            await alert.present();
        } finally {
            if (typeof Script !== 'undefined' && typeof Script.complete === 'function') {
                Script.complete();
            }
        }
    })();
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { SavedRunDisplay, parseLaunchOptions };
}
