// ============================================================================
// WEB ADAPTER - BROWSER ENVIRONMENT SPECIFIC CODE
// ============================================================================
// ⚠️  AI ASSISTANT WARNING: This file contains Browser/Web ONLY code
//
// ✅ THIS FILE SHOULD CONTAIN:
// ✅ Web APIs (fetch, DOMParser, localStorage, document, window)
// ✅ Browser-specific HTTP requests and DOM operations
// ✅ Web-specific UI and display functionality
//
// ❌ NEVER ADD THESE TO THIS FILE:
// ❌ Scriptable APIs (Request, Calendar, FileManager, Alert, Notification)
// ❌ Business logic (that belongs in shared-core.js)
// ❌ Parsing logic (that belongs in parsers/)
//
// 📖 READ scripts/README.md BEFORE EDITING - Contains full architecture rules
// ============================================================================

const PAGE_CACHE_MAX_FILE_BASENAME = 120;
// The phone snapshots its calendars moments after it writes them, and the
// ledger row and the snapshot are stamped by separate steps of one run: a
// write this close to the snapshot is part of it, not news since.
const PHONE_SNAPSHOT_WRITE_SLACK_MS = 2 * 60 * 1000;
const PAGE_CACHE_TRUNCATED_PREFIX_LENGTH = 80;
// Sentinel for bounded shared-root fs operations (dataless iCloud stubs).
// Originally only the cache read was bounded; the 2026-08 scheduled-run hang
// proved EVERY fs op against an evicted file can wedge (see boundedSharedFsOp).
const SHARED_CACHE_READ_TIMED_OUT = Symbol('shared-cache-read-timed-out');
// Byte budget for the one-read-per-URL-per-run memo (see getRunPageMemoKey).
// Generous enough to hold every page of a normal venue run and small enough
// that a hundreds-of-pages crawl cannot eat the process.
const RUN_PAGE_MEMO_MAX_BYTES = 24 * 1024 * 1024;
// Copy of the Scriptable adapter's SIMPLE_URL_PARSE_REGEX (device-parity page
// cache keys — see getDeviceParityPageCachePathParts).
// Captures: 1=scheme, 2=authority, 3=path, 4=query (without fragment).
const DEVICE_PARITY_URL_PARSE_REGEX = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]+)([^?#]*)(\?[^#]*)?/i;

class WebAdapter {
    constructor(config = {}) {
        this.config = {
            timeout: config.timeout || 30000,
            // Honest and reachable: a site owner who dislikes the traffic can
            // find out who we are instead of blocking an anonymous client.
            userAgent: config.userAgent || 'chunky-dad-scraper/1.0 (+https://chunky.dad)',
            ...config
        };
        
        // Store cities configuration for calendar mapping
        this.cities = config.cities || {};
        // Learned dead-end store: Node runs persist dead-ends.json (shared
        // storage root when active, local state dir otherwise — see
        // getDeadEndsFilePath); this in-memory copy is the browser fallback.
        this.deadEndStore = {};
        this.isNode = typeof process !== 'undefined' && !!(process.versions && process.versions.node);
        this.fs = null;
        this.path = null;
        this.pageStorageDir = null;
        // Long-lived answers to lookups (see getAnswerCacheConfig).
        this.answerStorageDir = null;
        // Local state dir for adapter-owned JSON stores (bear-verdicts.json);
        // Node-only, same root the page cache lives under.
        this.localStateDir = null;

        this.sharedStorageRoot = null;

        if (this.isNode) {
            try {
                this.fs = require('fs');
                this.path = require('path');
                const os = require('os');
                this.localStateDir = this.path.join(os.homedir(), '.chunky-dad-scraper');
                this.pageStorageDir = this.path.join(this.localStateDir, 'storage', 'pages');
                this.answerStorageDir = this.path.join(this.localStateDir, 'storage', 'answers');
            } catch (error) {
                console.log(`🟢 Node.js: Page cache setup unavailable: ${error.message}`);
            }

            // Shared Mac↔phone cache root (opt-in): CHUNKY_SHARED_STORAGE_DIR
            // points at the phone's `chunky-dad-scraper` tree (the directory
            // that CONTAINS storage/, runs/ and logs/ — on the real device
            // dir that is .../iCloud~dk~simonbs~Scriptable/Documents/
            // chunky-dad-scraper). The on-disk key derivation and JSON
            // envelopes are already byte-identical across platforms, so
            // repointing the roots makes device entries and Mac entries
            // interchangeable. Validation is deliberately OUTSIDE the
            // try/catch above: an unreachable shared root must ABORT the run
            // loudly (no-partial-runs doctrine) — a silent fallback to the
            // local cache would produce a degraded run that later syncs
            // confusing state.
            const sharedRoot = this.resolveSharedStorageRootSetting();
            if (sharedRoot) {
                this.assertSharedStorageRootUsable(sharedRoot);
                this.sharedStorageRoot = sharedRoot;
                this.pageStorageDir = this.path.join(sharedRoot, 'storage', 'pages');
                this.answerStorageDir = this.path.join(sharedRoot, 'storage', 'answers');
                console.log(`🟢 Node.js: Shared storage root active: ${sharedRoot} — caches, runs and logs read/write the phone's tree; retention pruning is deferred to the cache owner (the phone)`);
            }
        }
    }

    // The raw CHUNKY_SHARED_STORAGE_DIR setting (trimmed), or '' when the
    // feature is off. Node-only by construction: browsers have no process.env.
    resolveSharedStorageRootSetting() {
        if (!this.isNode || typeof process === 'undefined' || !process.env) return '';
        return String(process.env.CHUNKY_SHARED_STORAGE_DIR || '').trim();
    }

    // NO PARTIAL RUNS: the shared root must already exist AND contain the
    // phone-created storage/ subtree. Never mkdir here — if iCloud is signed
    // out or the path is wrong, creating the tree would silently fork a local
    // orphan that later syncs confusing state into the real cache.
    assertSharedStorageRootUsable(sharedRoot) {
        if (!this.fs || !this.path) {
            throw new Error(`CHUNKY_SHARED_STORAGE_DIR is set but Node fs/path are unavailable — aborting instead of running with a local cache`);
        }
        let rootStat = null;
        try {
            rootStat = this.fs.statSync(sharedRoot);
        } catch (_) {
            rootStat = null;
        }
        if (!rootStat || !rootStat.isDirectory()) {
            throw new Error(`Shared storage root unreachable: ${sharedRoot} does not exist or is not a directory (iCloud signed out? wrong path?) — aborting the run instead of silently falling back to the local cache`);
        }
        const storageDir = this.path.join(sharedRoot, 'storage');
        let storageStat = null;
        try {
            storageStat = this.fs.statSync(storageDir);
        } catch (_) {
            storageStat = null;
        }
        if (!storageStat || !storageStat.isDirectory()) {
            throw new Error(`Shared storage root ${sharedRoot} has no storage/ subtree — expected the phone's chunky-dad-scraper directory (did you point at .../Documents instead of .../Documents/chunky-dad-scraper?) — aborting the run`);
        }
    }

    // Cache writes under an iCloud-synced tree must never leave a torn file
    // for the sync engine to ship: write the full payload to a temp file in
    // the SAME directory, then rename over the final name (atomic on APFS).
    //
    // DATALESS-TARGET HAZARD (2026-08 scheduled-run hang): renaming a temp
    // file OVER a dataless (evicted) iCloud placeholder deadlocks inside
    // fileproviderd — the rename syscall never returns and the awaited
    // promise never settles, silently hanging the whole run. So when the
    // shared root is active, the destination is unlinked FIRST. The unlink
    // itself can also wedge on a dataless file, which is why (a) the startup
    // materialization sweep in tools/run-once.js downloads every evicted file
    // before parser work begins, and (b) every op here is bounded by
    // boundedSharedFsOp as belt-and-braces on top of that sweep.
    async writeFileAtomicallyNode(filePath, contents) {
        const tmpPath = `${filePath}.tmp-${process.pid.toString(36)}-${Date.now().toString(36)}`;
        await this.boundedSharedFsOp(() => this.fs.promises.writeFile(tmpPath, contents, 'utf8'), `write ${tmpPath}`);
        if (this.sharedStorageRoot) {
            // Never rename over a possibly-dataless target (fileproviderd
            // deadlock). ENOENT is the normal first-write case.
            try {
                await this.boundedSharedFsOp(() => this.fs.promises.unlink(filePath), `unlink ${filePath}`);
            } catch (error) {
                if (!error || error.code !== 'ENOENT') {
                    throw error;
                }
            }
        }
        await this.boundedSharedFsOp(() => this.fs.promises.rename(tmpPath, filePath), `rename ${tmpPath} -> ${filePath}`);
    }

    // Run a shared-root fs operation with an upper bound. When the shared
    // root is OFF this is a pure passthrough (no timers, byte-identical
    // behavior for local-cache runs).
    //
    // WHY THIS EXISTS: syscalls against dataless (evicted) iCloud files can
    // block in the kernel indefinitely (open/read/stat/rename/unlink alike —
    // the 2026-08 incident sampled two of them wedged for 22+ minutes). A
    // JS-side timeout CANNOT cancel the syscall: the libuv threadpool slot
    // stays hostage even after this helper gives up, and four wedged ops
    // exhaust the default 4-slot pool and starve every later fs/dns call.
    // That is why (1) tools/run-once.js materializes the whole tree BEFORE
    // parser work — this helper is only the last line of defense — and
    // (2) run-once bumps UV_THREADPOOL_SIZE so a few leaked slots cannot
    // stall the loop. On timeout the op is treated as FAILED (reads report a
    // miss, writes are skipped by the caller's catch) with a loud log line,
    // and the run keeps moving.
    async boundedSharedFsOp(startOp, label, options = {}) {
        if (!this.sharedStorageRoot) {
            return startOp();
        }
        const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : this.config.timeout;
        const opPromise = startOp();
        let timer = null;
        const timeoutPromise = new Promise((resolve) => {
            timer = setTimeout(() => resolve(SHARED_CACHE_READ_TIMED_OUT), timeoutMs);
        });
        try {
            const result = await Promise.race([opPromise, timeoutPromise]);
            if (result === SHARED_CACHE_READ_TIMED_OUT) {
                // The abandoned promise may still settle (or reject) later;
                // never let it surface as an unhandled rejection.
                opPromise.catch(() => {});
                if (!options.quiet) {
                    console.log(`🟢 Node.js: Shared storage fs op timed out after ${timeoutMs}ms (dataless iCloud stub? fileproviderd wedge?) — treating as failed: ${label}`);
                }
                const error = new Error(`Shared storage fs op timed out after ${timeoutMs}ms: ${label}`);
                error.code = 'ESHAREDFSTIMEOUT';
                error.sharedFsTimeout = true;
                throw error;
            }
            return result;
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    // -----------------------------------------------------------------------
    // PERSISTENT MANUAL BEAR VERDICTS — web/Node twin of the Scriptable
    // store (bear-verdicts.json, same shape: { version, verdicts: [...] }).
    // The phone's results UI is where verdicts are tapped; here the store is
    // honored when the file exists under the local state dir (e.g. synced
    // for Mac-server runs) and fails soft to empty everywhere else. Browser
    // runs have no local file access and report an empty store.
    // -----------------------------------------------------------------------
    // The store lives where the phone and the review deck write it: the
    // shared root when active (run 20260918-214248 read ~/.chunky-dad-scraper
    // instead and dropped ONYX, MEAT RACK and eleven other parties the
    // owner had just marked bear on the deck); the local state dir only
    // when no shared root is configured.
    getBearVerdictsFilePath() {
        if (!this.isNode || !this.path) return null;
        if (this.sharedStorageRoot) {
            return this.path.join(this.sharedStorageRoot, 'bear-verdicts.json');
        }
        if (!this.localStateDir) return null;
        return this.path.join(this.localStateDir, 'bear-verdicts.json');
    }

    async loadBearVerdicts() {
        const filePath = this.getBearVerdictsFilePath();
        if (!filePath || !this.fs) return [];
        try {
            if (!this.fs.existsSync(filePath)) return [];
            const parsed = JSON.parse(await this.fs.promises.readFile(filePath, 'utf8'));
            const verdicts = parsed && !Array.isArray(parsed) && Array.isArray(parsed.verdicts)
                ? parsed.verdicts
                : Array.isArray(parsed) ? parsed : null;
            if (!verdicts) {
                console.log('🟢 Node.js: Bear verdict store has unexpected shape — starting empty');
                return [];
            }
            const usable = verdicts.filter(entry => entry && typeof entry === 'object');
            console.log(`🟢 Node.js: Bear verdicts — ${usable.length} loaded from ${filePath}`);
            return usable;
        } catch (error) {
            console.log(`🟢 Node.js: Bear verdict store read failed (${error.message}) — starting empty`);
            return [];
        }
    }

    async saveBearVerdicts(verdicts) {
        const filePath = this.getBearVerdictsFilePath();
        if (!filePath || !this.fs || !Array.isArray(verdicts)) return;
        try {
            await this.fs.promises.mkdir(this.localStateDir, { recursive: true });
            await this.fs.promises.writeFile(filePath, JSON.stringify({ version: 1, verdicts }, null, 2), 'utf8');
            console.log(`🟢 Node.js: ✓ Saved bear verdict store (${verdicts.length} entries) to ${filePath}`);
        } catch (error) {
            console.log(`🟢 Node.js: Bear verdict store write failed: ${error.message}`);
        }
    }

    // Apple's native reverse geocoder is a Scriptable-only capability; Node has
    // no equivalent, so this honestly reports absence and the normalizer skips
    // its geocode-verification cross-check.
    async reverseGeocodePlacemark() {
        return null;
    }

    // Adapter self-description for normalizers' enforce mode: Node has no
    // Apple geocoding service, so the reverse cross-check capability is
    // structurally absent — a skipped cross-check here is not a failure and
    // enforce mode accepts it as before.
    supportsReverseGeocode() {
        return false;
    }

    // On Scriptable the reviewer refreshes bar data from the live site; on
    // Node the repo checkout IS the source the site deploys from, so the
    // local bars are already current — pass them through honestly.
    async refreshRemoteBars(cityKeys, localBars) {
        const bars = localBars && typeof localBars === 'object' ? localBars : {};
        return {
            bars,
            counts: { remote: 0, local: Object.keys(bars).length, unavailable: 0 }
        };
    }

    // Same honest pass-through for the curated promoter registry: on Node the
    // repo checkout IS the source chunky.dad deploys data/promoters.json
    // from, so the local registry is already current.
    async refreshRemotePromoters(localPromoters) {
        const promoters = Array.isArray(localPromoters) ? localPromoters : [];
        return {
            promoters,
            counts: { remote: 0, localOnly: promoters.length }
        };
    }

    // Same honest pass-through for the curated festival dataset: on Node the
    // repo checkout IS the source chunky.dad deploys data/festivals.json
    // from, so the local list is already current.
    async refreshRemoteFestivals(localFestivals) {
        const festivals = Array.isArray(localFestivals) ? localFestivals : [];
        return {
            festivals,
            counts: { remote: 0, localOnly: festivals.length }
        };
    }

    getPageCacheConfig() {
        const pageCache = this.config.pageCache || {};
        const ttlDays = Number(pageCache.ttlDays);
        return {
            enabled: pageCache.enabled === true && this.isNode && !!this.fs && !!this.path && !!this.pageStorageDir,
            ttlDays: Number.isFinite(ttlDays) && ttlDays > 0 ? ttlDays : 3
        };
    }

    // The cache for answers that stay true much longer than a page does —
    // a geocoder's answer about an address (options.cacheTtlDays on
    // fetchData). Same envelope and the same key derivation as the page
    // cache, in a directory of its own (storage/answers) so the page cache's
    // short prune never reaches it.
    getAnswerCacheConfig(ttlDays) {
        const page = this.getPageCacheConfig();
        const days = Number(ttlDays);
        return {
            enabled: page.enabled && !!this.answerStorageDir && Number.isFinite(days) && days > 0,
            ttlDays: days,
            storageDir: this.answerStorageDir,
            // Kept while used: a read marks the entry (see
            // touchAnswerOnRead), so ttlDays counts from the last use.
            keepWhileUsed: true
        };
    }

    // An answer that was just read is still in use: its file time moves to
    // now, at most once every LOOKUP_ANSWER_TOUCH_DAYS, so age is "time
    // since last use" and the prune (file time alone) never takes an answer
    // a venue still needs. A failed touch is harmless.
    async touchAnswerOnRead(cachePath, modifiedAtMs) {
        const core = this.getSharedCoreRef();
        const days = core && Number(core.LOOKUP_ANSWER_TOUCH_DAYS) > 0 ? Number(core.LOOKUP_ANSWER_TOUCH_DAYS) : 7;
        if (!Number.isFinite(modifiedAtMs) || (Date.now() - modifiedAtMs) < days * 24 * 60 * 60 * 1000) return false;
        try {
            const now = new Date();
            await this.boundedSharedFsOp(() => this.fs.promises.utimes(cachePath, now, now), `touch ${cachePath}`);
            return true;
        } catch (_) {
            return false;
        }
    }

    normalizePageCacheUrl(url) {
        try {
            const normalized = new URL(String(url));
            normalized.hash = '';
            normalized.protocol = normalized.protocol.toLowerCase();
            normalized.hostname = normalized.hostname.toLowerCase();

            const searchEntries = Array.from(normalized.searchParams.entries())
                .sort(([leftKey, leftValue], [rightKey, rightValue]) => {
                    if (leftKey === rightKey) {
                        return leftValue.localeCompare(rightValue);
                    }
                    return leftKey.localeCompare(rightKey);
                });

            normalized.search = '';
            searchEntries.forEach(([key, value]) => normalized.searchParams.append(key, value));

            return normalized.toString();
        } catch (_) {
            // Twin of ScriptableAdapter.normalizePageCacheUrl's fallback — the
            // fragment goes even here, because the cache FILENAME never
            // included it and a payload that disagrees with its own key is
            // just stale noise waiting to be read back as an event's website.
            return String(url || '').trim().split('#')[0];
        }
    }

    sanitizePageCacheSegment(segment) {
        return String(segment || 'index')
            .toLowerCase()
            .replace(/[^a-z0-9._-]+/g, '-')
            .replace(/^-+|-+$/g, '') || 'index';
    }

    hashPageCacheValue(value) {
        // FNV-1a 32-bit hash for compact deterministic cache keys.
        let hash = 2166136261;
        const input = String(value || '');
        for (let i = 0; i < input.length; i++) {
            hash ^= input.charCodeAt(i);
            hash = Math.imul(hash, 16777619);
        }
        return (hash >>> 0).toString(36);
    }

    // Device-parity page cache keys. The phone's JavaScriptCore has no
    // URL/URLSearchParams, so ScriptableAdapter.normalizePageCacheUrl ALWAYS
    // lands in its catch (raw trimmed URL, query order preserved) and
    // parsePageCacheUrl always takes its regex fallback. Node's `new URL`
    // branch re-sorts and re-encodes the query, so the SAME page would get a
    // DIFFERENT filename (verified against the real device entry
    // api__v1__events__search--q-1b8y3s1.json — the sorted-query hash is
    // 10f5jmh). When the shared root is active the phone's derivation is
    // canonical, so this replicates its regex path byte-for-byte.
    getDeviceParityPageCachePathParts(url) {
        // Device normalizePageCacheUrl: `new URL` throws (undefined) → catch.
        // That catch drops the #fragment (and only the fragment), so this
        // replica must too or the two would disagree on the stored payload
        // url. Filenames are unaffected either way — the regex path below
        // never read the fragment into the name.
        const normalizedUrl = String(url || '').trim().split('#')[0];
        const match = normalizedUrl.match(DEVICE_PARITY_URL_PARSE_REGEX);
        if (!match) {
            return {
                normalizedUrl,
                hostDir: 'unknown-host',
                fileName: `${this.hashPageCacheValue(normalizedUrl || url)}.json`
            };
        }

        // Device parsePageCacheUrl regex path: lowercase authority, strip
        // userinfo, keep the port in `host` (which names the host dir).
        const authority = String(match[2] || '').toLowerCase();
        let host = authority;
        const authSeparatorIndex = host.lastIndexOf('@');
        if (authSeparatorIndex >= 0) {
            host = host.slice(authSeparatorIndex + 1);
        }
        let hostname = host;
        if (host.startsWith('[')) {
            const ipv6EndIndex = host.indexOf(']');
            hostname = ipv6EndIndex > 0 ? host.slice(0, ipv6EndIndex + 1) : host;
        } else {
            hostname = host.split(':')[0] || '';
        }
        const pathname = match[3] || '/';
        const search = match[4] || '';

        const hostDir = this.sanitizePageCacheSegment(host || hostname || 'unknown-host');
        const pathSegments = pathname
            .split('/')
            .filter(Boolean)
            .map(segment => this.sanitizePageCacheSegment(segment));

        let fileBase = pathSegments.length > 0 ? pathSegments.join('__') : 'index';
        if (search) {
            fileBase += `--q-${this.hashPageCacheValue(search)}`;
        }
        if (fileBase.length > PAGE_CACHE_MAX_FILE_BASENAME) {
            fileBase = `${fileBase.slice(0, PAGE_CACHE_TRUNCATED_PREFIX_LENGTH)}--${this.hashPageCacheValue(fileBase)}`;
        }

        return {
            normalizedUrl,
            hostDir,
            fileName: `${fileBase}.json`
        };
    }

    getPageCachePathParts(url) {
        if (this.sharedStorageRoot) {
            return this.getDeviceParityPageCachePathParts(url);
        }
        const normalizedUrl = this.normalizePageCacheUrl(url);

        try {
            const parsed = new URL(normalizedUrl);
            const hostDir = this.sanitizePageCacheSegment(parsed.host || parsed.hostname || 'unknown-host');
            const pathSegments = parsed.pathname
                .split('/')
                .filter(Boolean)
                .map(segment => this.sanitizePageCacheSegment(segment));

            let fileBase = pathSegments.length > 0 ? pathSegments.join('__') : 'index';
            if (parsed.search) {
                fileBase += `--q-${this.hashPageCacheValue(parsed.search)}`;
            }
            if (fileBase.length > PAGE_CACHE_MAX_FILE_BASENAME) {
                fileBase = `${fileBase.slice(0, PAGE_CACHE_TRUNCATED_PREFIX_LENGTH)}--${this.hashPageCacheValue(fileBase)}`;
            }

            return {
                normalizedUrl,
                hostDir,
                fileName: `${fileBase}.json`
            };
        } catch (_) {
            const fallbackName = `${this.hashPageCacheValue(normalizedUrl || url)}.json`;
            return {
                normalizedUrl,
                hostDir: 'unknown-host',
                fileName: fallbackName
            };
        }
    }

    async readCachedPage(url, pageCacheConfig) {
        if (!pageCacheConfig.enabled) {
            return null;
        }

        const { hostDir, fileName, normalizedUrl } = this.getPageCachePathParts(url);
        const cachePath = this.path.join(pageCacheConfig.storageDir || this.pageStorageDir, hostDir, fileName);

        try {
            // stat can also wedge against a dataless stub (the incident's
            // kernel samples were open() and rename(), but any path-based
            // syscall on an evicted file qualifies) — bounded like the read;
            // a timeout throws, lands in the catch below, and reads as a miss.
            const stats = await this.boundedSharedFsOp(() => this.fs.promises.stat(cachePath), `stat ${cachePath}`);
            const maxAgeMs = pageCacheConfig.ttlDays * 24 * 60 * 60 * 1000;
            if ((Date.now() - stats.mtimeMs) > maxAgeMs) {
                return null;
            }

            const cachedText = await this.readCacheFileBounded(cachePath);
            // Dataless-file handling: macOS evicts iCloud files to placeholder
            // stubs, and an evicted/timed-out/empty entry is a cache MISS, not
            // a crash — the run refetches and rewrites it (fail open).
            if (typeof cachedText !== 'string' || cachedText.trim().length === 0) {
                return null;
            }
            const cached = JSON.parse(cachedText);
            const fetchState = typeof cached.fetchState === 'string' ? cached.fetchState.toLowerCase() : '';
            if (fetchState === 'failed' && cached.failure && cached.failure.nonRetryable === true) {
                // A note that records "nothing answered" is about the network
                // that minute, not about the page: a miss, so the page is
                // asked for again (SharedCore.isTransportFailureNote).
                const core = this.getSharedCoreRef();
                if (core && typeof core.isTransportFailureNote === 'function' && core.isTransportFailureNote(cached)) {
                    console.log(`🟢 Node.js: Ignoring a cached connection failure for ${normalizedUrl} (noted ${cached.fetchedAt || 'earlier'}) — nothing answered then, asking again`);
                    return null;
                }
                // A refusal (403/429) was about the request the server saw
                // that minute, not the page (SharedCore.isClientRefusalNote):
                // a miss, and the browser route below gets its turn.
                if (core && typeof core.isClientRefusalNote === 'function' && core.isClientRefusalNote(cached)) {
                    console.log(`🟢 Node.js: Ignoring a cached refusal${Number.isFinite(cached.statusCode) ? ` (HTTP ${cached.statusCode})` : ''} for ${normalizedUrl} (noted ${cached.fetchedAt || 'earlier'}) — that was about the client, asking again`);
                    return null;
                }
                const failureMessage = typeof cached.failure.error === 'string'
                    ? cached.failure.error
                    : (cached.failure.error && typeof cached.failure.error.message === 'string'
                        ? cached.failure.error.message
                        : `Cached non-retryable failure for ${normalizedUrl}`);
                // Said out loud: a replayed note makes no request, and a
                // source that fails with no request line in the log is
                // otherwise unexplained.
                console.log(`🟢 Node.js: Page cache holds a failure note for ${normalizedUrl} (noted ${cached.fetchedAt || 'earlier'}) — not asked again until the note expires`);
                const failureError = new Error(failureMessage);
                failureError.retryable = false;
                failureError.cachedFailure = true;
                if (Number.isFinite(cached.statusCode)) {
                    failureError.statusCode = cached.statusCode;
                }
                throw failureError;
            }
            if (fetchState !== 'downloaded') {
                return null;
            }
            if (!cached || typeof cached.html !== 'string' || cached.html.length === 0) {
                return null;
            }

            if (pageCacheConfig.keepWhileUsed === true) await this.touchAnswerOnRead(cachePath, stats.mtimeMs);

            return {
                html: cached.html,
                // Entries written before the fragment strip below (every entry
                // the phone has ever written) stored the anchored URL beside a
                // fragment-free filename; heal them on read rather than
                // waiting out the TTL. See ScriptableAdapter for the twin.
                url: this.normalizePageCacheUrl(cached.url || normalizedUrl),
                statusCode: cached.statusCode || 200,
                headers: cached.headers || {},
                fetchedAt: cached.fetchedAt || null,
                // Where the redirect landed when the page was fetched: the
                // crawl judges a page by its landing address, live or cached.
                ...(typeof cached.finalUrl === 'string' && cached.finalUrl ? { finalUrl: cached.finalUrl } : {}),
                modifiedAtMs: Number.isFinite(stats.mtimeMs) ? stats.mtimeMs : null,
                cachePath
            };
        } catch (error) {
            if (error?.cachedFailure) {
                throw error;
            }
            if (error && error.code !== 'ENOENT') {
                console.log(`🟢 Node.js: Page cache read failed for ${url}: ${error.message}`);
            }
            return null;
        }
    }

    // Read a cache file with an upper bound when the shared root is active:
    // opening a dataless iCloud stub normally blocks while fileproviderd
    // downloads the bytes (which IS the cheap materialization trigger), but a
    // dead network could park that read forever, so it is raced against the
    // adapter's existing timeout and a timeout is reported as a miss.
    // Built on boundedSharedFsOp (quiet: this path keeps its own miss line).
    async readCacheFileBounded(cachePath) {
        const timeoutMs = this.config.timeout;
        try {
            return await this.boundedSharedFsOp(
                () => this.fs.promises.readFile(cachePath, 'utf8'),
                `read ${cachePath}`,
                { timeoutMs, quiet: true }
            );
        } catch (error) {
            if (error && error.sharedFsTimeout) {
                console.log(`🟢 Node.js: Shared cache read timed out after ${timeoutMs}ms (dataless iCloud stub still downloading?) — treating ${cachePath} as a cache miss`);
                return null;
            }
            throw error;
        }
    }

    // Hours below 24h ("5.3h"), days otherwise ("2.1d"); null when unknown.
    formatPageCacheAge(ageMs) {
        if (!Number.isFinite(ageMs) || ageMs < 0) {
            return null;
        }
        const hours = ageMs / (60 * 60 * 1000);
        return hours < 24 ? `${hours.toFixed(1)}h` : `${(hours / 24).toFixed(1)}d`;
    }

    // Cache hits were previously silent, hiding why a page showed stale content.
    logPageCacheHit(url, cachedPage, pageCacheConfig) {
        const fetchedAtMs = cachedPage.fetchedAt ? Date.parse(cachedPage.fetchedAt) : NaN;
        const baseMs = Number.isFinite(fetchedAtMs) ? fetchedAtMs : Number(cachedPage.modifiedAtMs);
        const age = Number.isFinite(baseMs) && baseMs > 0 ? this.formatPageCacheAge(Date.now() - baseMs) : null;
        const agePart = age ? `age ${age}, ` : '';
        console.log(`🟢 Node.js: Page cache hit (${agePart}ttl ${pageCacheConfig.ttlDays}d) for ${url}`);
    }

    // Is a fresh page for this URL in the cache, without reading it? Used
    // by shared-core before a dead-end host skip: a page the phone fetched
    // for the Mac (see the inbox below) is already here, and the host's
    // park is about LIVE requests. Sync on purpose — the enqueue filter is.
    hasFreshCachedPage(url) {
        try {
            const pageCacheConfig = this.getPageCacheConfig();
            if (!pageCacheConfig.enabled) return false;
            const { hostDir, fileName } = this.getPageCachePathParts(url);
            const cachePath = this.path.join(pageCacheConfig.storageDir || this.pageStorageDir, hostDir, fileName);
            const stats = this.fs.statSync(cachePath);
            if (!stats.isFile() || stats.size === 0) return false;
            return (Date.now() - stats.mtimeMs) <= pageCacheConfig.ttlDays * 24 * 60 * 60 * 1000;
        } catch (_) {
            return false;
        }
    }

    // A REAL BROWSER FOR A HOST THAT REFUSES A PLAIN REQUEST. dilf.uk answers
    // curl 429 whatever the User-Agent and headless Chrome 200 (2026-10-01,
    // one request each); eaglebarwm.com answers 403 to everything that is
    // not a browser (2026-10-07): the refusal is about the client's shape,
    // not the machine. So a GET that came back 429 or 403 is tried once more in Chrome —
    // the installed one (config.browserFetch.executablePath or the macOS
    // default), headless, one page per launch, closed in finally — and the
    // rendered document is the page. Pacing of its own: BROWSER_FETCH_GAP_MS
    // between launches, at most BROWSER_FETCH_HOST_CAP per site and
    // BROWSER_FETCH_CAP per run, 45 s per page.
    // Off with config.browserFetch.mode "off"; absent Chrome = off. The
    // phone's inbox remains the fallback.
    getBrowserFetchConfig() {
        const raw = this.config && this.config.browserFetch && typeof this.config.browserFetch === 'object' ? this.config.browserFetch : {};
        const mode = typeof raw.mode === 'string' ? raw.mode.trim().toLowerCase() : 'enforce';
        const executablePath = typeof raw.executablePath === 'string' && raw.executablePath
            ? raw.executablePath
            : (process.env.PUPPETEER_EXECUTABLE_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
        return {
            mode,
            executablePath,
            cap: Number.isFinite(Number(raw.cap)) ? Number(raw.cap) : WebAdapter.BROWSER_FETCH_CAP,
            hostCap: Number.isFinite(Number(raw.hostCap)) ? Number(raw.hostCap) : WebAdapter.BROWSER_FETCH_HOST_CAP
        };
    }

    // THE BROWSER BUDGET IS PER SITE. One run-wide count let the first
    // walled site spend the lot: on 2026-11-08 Folsom Europe's programme
    // pages took all twenty, and Eagle Wilton Manors and Eagle Portland —
    // both of which answer only a browser — were "not tried" and read as
    // 0 and 4 events (102 the next morning, by luck of ordering). So each
    // site has its own allowance (hostCap); the run-wide cap stays only as
    // a ceiling on run time.
    getBrowserFetchHostKey(url) {
        return (String(url || '').match(/^https?:\/\/([^/?#]+)/i) || ['', ''])[1].toLowerCase().replace(/^www\./, '');
    }

    getBrowserFetchRefusal(url, settings, state) {
        if (state.count >= settings.cap) return `${settings.cap} browser fetches already this run`;
        const hostKey = this.getBrowserFetchHostKey(url);
        if (hostKey && state.refusedHosts && state.refusedHosts[hostKey]) return `${hostKey} ${state.refusedHosts[hostKey]}`;
        const spent = hostKey && state.hosts ? Number(state.hosts[hostKey]) || 0 : 0;
        if (hostKey && spent >= settings.hostCap) return `${settings.hostCap} browser fetches of ${hostKey} already this run`;
        return '';
    }

    // A page on a site this run reads (FetchPoliteness.isConfiguredSiteRequest).
    // The browser and the phone's inbox are for those only, never for an
    // outbound link a page happens to carry. With no gate, every URL passes.
    isSiteWeRead(url) {
        const gate = typeof this.getFetchPoliteness === 'function' ? this.getFetchPoliteness() : null;
        return !gate || typeof gate.isConfiguredSiteRequest !== 'function' || gate.isConfiguredSiteRequest(url);
    }

    // Is the browser route open this run? (Mode on, Chrome present, cap
    // not reached.) shared-core asks before skipping a host it is leaving
    // alone for 429: with a browser to hand, the page is tried, not skipped.
    canFetchWithBrowser(url = '') {
        if (!this.isNode) return false;
        const settings = this.getBrowserFetchConfig();
        if (settings.mode === 'off') return false;
        // The same answer fetchData gives: the browser is for the sites we
        // read. Without it shared-core lifted its skip of a parked host for
        // a browser that fetchData then refused to use, and the outbound
        // link was asked plainly instead — dilf.uk, linked from another
        // site's listing, answered 429 on five run days and was a run
        // error on each (2026-12-16 → 12-26).
        if (url && !this.isSiteWeRead(url)) return false;
        const state = this._browserFetch || { count: 0, unavailable: '', hosts: {} };
        if (state.unavailable || this.getBrowserFetchRefusal(url, settings, state)) return false;
        try { return this.fs.existsSync(settings.executablePath); } catch (_) { return false; }
    }

    // THE BROWSER IS TOLD NO, TOO. A host parked by the gate for answering
    // a plain request 429/403 is still asked through the browser — on the
    // hosts seen so far that refusal means "you are not a browser". But
    // when the BROWSER is the one refused, the site has said no to the
    // last door: on 2026-12-10 ems.switchedapp.com answered the third
    // browser read 429 and seventeen more followed, three seconds apart,
    // until the per-site allowance ran out. Same reading as the gate
    // (FetchPoliteness.recordFailure): 429 = leave it alone at once; 403 =
    // when the host never served a browser this run, or said it three
    // times running. The pages left over go to the phone's inbox as for
    // any other refusal.
    noteBrowserAnswer(url, status, state) {
        const hostKey = this.getBrowserFetchHostKey(url);
        if (!hostKey) return;
        if (!state.refusedHosts) state.refusedHosts = {};
        if (!state.served) state.served = {};
        if (!state.forbidden) state.forbidden = {};
        if (status !== 429 && status !== 403) {
            if (status >= 200 && status < 400) state.served[hostKey] = (state.served[hostKey] || 0) + 1;
            state.forbidden[hostKey] = 0;
            return;
        }
        if (state.refusedHosts[hostKey]) return;
        let reason = '';
        if (status === 429) {
            reason = 'answered a real browser 429 this run';
        } else {
            state.forbidden[hostKey] = (state.forbidden[hostKey] || 0) + 1;
            if (!state.served[hostKey]) reason = 'answered a real browser 403 before serving it any page this run';
            else if (state.forbidden[hostKey] >= 3) reason = 'answered a real browser 403 three times running';
        }
        if (!reason) return;
        state.refusedHosts[hostKey] = reason;
        console.log(`🧭 BROWSER: ${hostKey} ${reason} — the browser leaves it alone for the rest of this run, no retry`);
    }

    async fetchWithBrowser(url, options = {}) {
        if (!this.isNode) return null;
        const settings = this.getBrowserFetchConfig();
        if (settings.mode === 'off') return null;
        if (!this._browserFetch) this._browserFetch = { count: 0, lastAt: 0, unavailable: '', hosts: {} };
        const state = this._browserFetch;
        if (!state.hosts) state.hosts = {};
        if (state.unavailable) return null;
        const refusal = this.getBrowserFetchRefusal(url, settings, state);
        if (refusal) {
            console.log(`🧭 BROWSER: ${url} not tried — ${refusal}`);
            return null;
        }
        try {
            if (!this.fs.existsSync(settings.executablePath)) {
                state.unavailable = `no browser at ${settings.executablePath}`;
                console.log(`🧭 BROWSER: ${state.unavailable} — plain requests only`);
                return null;
            }
            const wait = WebAdapter.BROWSER_FETCH_GAP_MS - (Date.now() - state.lastAt);
            if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
            state.count += 1;
            const hostKey = this.getBrowserFetchHostKey(url);
            if (hostKey) state.hosts[hostKey] = (Number(state.hosts[hostKey]) || 0) + 1;
            state.lastAt = Date.now();
            const startedAt = Date.now();
            const puppeteer = await this.loadPuppeteer();
            if (!puppeteer) {
                state.unavailable = 'puppeteer is not installed';
                console.log(`🧭 BROWSER: ${state.unavailable} — plain requests only`);
                return null;
            }
            // THE WATCHDOG. A proof run on 2026-10-08 sat more than ten
            // minutes at 0% CPU inside this route — Chrome alive, no cache
            // write, page.goto's own 45 s timeout never firing. Nothing in
            // here may hold a run: the whole attempt (launch, navigation,
            // body) races a hard deadline, and on the deadline the browser
            // is closed and, when it will not close, killed.
            let browser = null;
            const closeBrowser = async () => {
                if (!browser) return;
                const target = browser;
                browser = null;
                await Promise.race([
                    target.close().catch(() => {}),
                    new Promise(resolve => setTimeout(resolve, WebAdapter.BROWSER_CLOSE_TIMEOUT_MS))
                ]);
                try {
                    const proc = typeof target.process === 'function' ? target.process() : null;
                    if (proc && !proc.killed && typeof proc.kill === 'function') proc.kill('SIGKILL');
                } catch (_) { /* already gone */ }
            };
            const attempt = async () => {
                browser = await puppeteer.launch({ executablePath: settings.executablePath, headless: true, args: ['--no-sandbox', '--disable-gpu'] });
                const page = await browser.newPage();
                // The browser's own User-Agent with the scraper's token on
                // the end: a real browser, and it still says who it is.
                // dilf.uk: our plain UA in Chrome → 429; Chrome's UA + the
                // token → 200 (one request each, 2026-10-01).
                const token = this.config.userAgent || 'chunky-dad-scraper/1.0 (+https://chunky.dad)';
                // Headless Chrome calls itself "HeadlessChrome", and a bot
                // wall reads the word: eaglebarwm.com 403 with it, 200
                // without (2026-10-07, one request each). The browser is
                // the same browser either way, and the token still says
                // who is asking.
                const browserAgent = String(typeof browser.userAgent === 'function' ? await browser.userAgent() : '').replace(/HeadlessChrome/g, 'Chrome');
                await page.setUserAgent(browserAgent ? `${browserAgent} ${token}` : token);
                const response = await page.goto(url, { waitUntil: 'networkidle2', timeout: WebAdapter.BROWSER_FETCH_TIMEOUT_MS });
                const status = response ? response.status() : 0;
                this.noteBrowserAnswer(url, status, state);
                if (status >= 400 || status === 0) {
                    console.log(`🧭 BROWSER: ${url} answered HTTP ${status || 'nothing'} to a real browser too`);
                    // Refused again (403/429, or nothing): the phone may
                    // still get it. Any other status is the server's answer
                    // about the PAGE — a 404 to a real browser is a 404 —
                    // and the caller reports it as such (no inbox).
                    const core = this.getSharedCoreRef();
                    const refusedAgain = status === 0 || (core && typeof core.isClientRefusalStatus === 'function' ? core.isClientRefusalStatus(status) : (status === 403 || status === 429));
                    return refusedAgain ? null : { answered: status };
                }
                // A document is what the browser rendered (scripts run, as
                // for any shell page). Anything else — a Tribe feed, an ICS,
                // a JSON API behind the same wall — is the body as the server
                // sent it, not the viewer Chrome wraps it in.
                const responseHeaders = response && typeof response.headers === 'function' ? (response.headers() || {}) : {};
                const contentType = String(responseHeaders['content-type'] || '');
                const isDocument = !contentType || /html|xhtml/i.test(contentType);
                const html = isDocument ? await page.content() : (response && typeof response.text === 'function' ? await response.text() : await page.content());
                if (!html || (isDocument && html.length < 200)) {
                    console.log(`🧭 BROWSER: ${url} rendered ${html ? html.length : 0} chars — not a page`);
                    return null;
                }
                console.log(`🧭 BROWSER: ${url} refused a plain request but served a real browser — ${html.length} chars${isDocument ? '' : ` of ${contentType.split(';')[0]}`} in ${Date.now() - startedAt} ms (${state.count}/${settings.cap} this run)`);
                return { html, url, statusCode: status, headers: { 'x-fetched-by': 'mac-browser', 'content-type': isDocument ? 'text/html' : contentType } };
            };
            let timer = null;
            const deadline = new Promise(resolve => {
                timer = setTimeout(() => resolve({ timedOut: true }), WebAdapter.BROWSER_FETCH_HARD_TIMEOUT_MS);
            });
            try {
                const outcome = await Promise.race([attempt().then(result => ({ result }), error => ({ error })), deadline]);
                if (outcome && outcome.timedOut) {
                    console.log(`🧭 BROWSER: ${url} — gave up after ${Math.round(WebAdapter.BROWSER_FETCH_HARD_TIMEOUT_MS / 1000)} s, the browser never answered; closing it`);
                    return null;
                }
                if (outcome && outcome.error) throw outcome.error;
                return outcome ? outcome.result : null;
            } finally {
                clearTimeout(timer);
                await closeBrowser();
            }
        } catch (error) {
            console.log(`🧭 BROWSER: ${url} — ${error && error.message ? error.message : error}`);
            return null;
        }
    }

    async loadPuppeteer() {
        if (this._puppeteer !== undefined) return this._puppeteer;
        this._puppeteer = null;
        for (const name of ['puppeteer-core', 'puppeteer']) {
            try {
                const loaded = await import(name);
                this._puppeteer = loaded && (loaded.default || loaded);
                if (this._puppeteer && typeof this._puppeteer.launch === 'function') break;
                this._puppeteer = null;
            } catch (_) {
                this._puppeteer = null;
            }
        }
        return this._puppeteer;
    }

    // THE INBOX: pages the Mac cannot fetch, asked of the phone. A host
    // that answers the Mac 429 (dilf.uk, 2026-09-30 → 10-01: every run,
    // robots.txt included) answers the owner's phone normally — the probe
    // read dilf.uk/events headlessly in 3.6 s, no login. So a URL the
    // politeness gate parks for 429, or a host the dead-end store leaves
    // alone for the same reason, is written to
    // <shared root>/inbox/requests.json; the phone
    // (scriptable-adapter.fulfillInboxRequests, on its snapshot refresh)
    // loads each in a never-presented WebView and writes the page into the
    // SHARED page cache in the cache's own shape, so the next Mac run reads
    // it as a plain cache hit. Robots refusals are never asked of the phone
    // — the site's answer is the site's answer. Requests are de-duplicated
    // by URL, capped, and dropped after INBOX_REQUEST_DAYS.
    getInboxRequestsPath() {
        return this.sharedStorageRoot ? this.path.join(this.sharedStorageRoot, 'inbox', 'requests.json') : '';
    }

    // THE INBOX'S OWN FILES. Anything the owner drops into <shared
    // root>/inbox/ (a flyer screenshot, a page saved from a logged-in tab —
    // see run-once addSharedPagesParser) is addressed inside the pipeline
    // under SharedCore.SHARED_INBOX_HOST, a host that does not exist:
    // https://inbox.chunky.dad/file/<name> is the file, /page/<name> the
    // page that shows it. Those addresses are answered from disk here —
    // fetchData and fetchImageAsBase64 never put them on the wire. A file
    // a run has consumed sits in inbox/done/ for a while, so a picture is
    // still readable after its page was handed to the parser.
    getSharedInboxDir() {
        return this.sharedStorageRoot ? this.path.join(this.sharedStorageRoot, 'inbox') : '';
    }

    isSharedInboxUrl(url) {
        const core = this.getSharedCoreRef();
        return Boolean(core && typeof core.isSharedInboxUrl === 'function' && core.isSharedInboxUrl(url));
    }

    // { file, buffer } for a name in the inbox (or its done/ folder), else
    // null. One path segment only — never a path.
    readSharedInboxFile(name) {
        const dir = this.getSharedInboxDir();
        const clean = String(name || '');
        if (!dir || !clean || clean === '.' || clean === '..' || /[\\/]/.test(clean)) return null;
        for (const folder of [dir, this.path.join(dir, 'done')]) {
            const file = this.path.join(folder, clean);
            try {
                if (this.fs.statSync(file).isFile()) return { file, buffer: this.fs.readFileSync(file) };
            } catch (_) { /* not here */ }
        }
        return null;
    }

    // The page that shows one inbox picture: nothing but the picture, so
    // the parser's zero-text path (buildFlyerOnlySegments) reads the flyer
    // itself as the corpus.
    static buildSharedPicturePage(name) {
        const core = typeof SharedCore !== 'undefined' ? SharedCore : require('../shared-core').SharedCore;
        const escape = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        const fileUrl = core.sharedInboxUrl('file', name);
        return `<!doctype html><html><head><meta charset="utf-8"><title>${escape(name)}</title></head><body><img src="${escape(fileUrl)}" alt=""></body></html>`;
    }

    // An inbox address answered from disk, in fetchData's response shape;
    // null for any other address. A /page/ address is the picture page
    // built fresh; a /file/ address is the file's text. Throws when the
    // file is gone (consumed and pruned) — never falls through to the wire.
    readSharedInboxPage(url) {
        const core = this.getSharedCoreRef();
        const parsed = core && typeof core.parseSharedInboxUrl === 'function' ? core.parseSharedInboxUrl(url) : null;
        if (!parsed) return null;
        const found = this.readSharedInboxFile(parsed.name);
        if (!found) throw new Error(`Shared inbox file is gone: ${parsed.name} (${url})`);
        const headers = { 'x-fetched-by': 'shared-inbox', 'content-type': parsed.kind === 'page' || /\.html?$/i.test(parsed.name) ? 'text/html' : 'application/octet-stream' };
        const html = parsed.kind === 'page' && !/\.html?$/i.test(parsed.name)
            ? WebAdapter.buildSharedPicturePage(parsed.name)
            : found.buffer.toString('utf8');
        return { html, url, statusCode: 200, headers };
    }

    // Pictures from the inbox the review server has put on the website
    // (<shared root>/inbox/published.json, written by tools/review-queue
    // publishSharedPicture when the owner approves a card): inbox address →
    // { url, path, publishedAt }. Null when there is none; read by
    // SharedCore.holdSharedPicturesBack.
    getPublishedPicturesPath() {
        const dir = this.getSharedInboxDir();
        return dir ? this.path.join(dir, 'published.json') : '';
    }

    async loadPublishedPictures() {
        const file = this.getPublishedPicturesPath();
        if (!file) return null;
        try {
            if (!this.fs.existsSync(file)) return null;
            const parsed = JSON.parse(await this.fs.promises.readFile(file, 'utf8'));
            return parsed && typeof parsed.pictures === 'object' && parsed.pictures ? parsed.pictures : null;
        } catch (error) {
            console.log(`🟢 Node.js: Published pictures store read failed (${error.message}) — inbox pictures stay held back`);
            return null;
        }
    }

    // The bytes of an inbox picture, for the vision model. HEIC never gets
    // here: run-once's intake re-encodes it as a JPEG beside the original.
    async readSharedInboxImage(url) {
        const core = this.getSharedCoreRef();
        const parsed = core && typeof core.parseSharedInboxUrl === 'function' ? core.parseSharedInboxUrl(url) : null;
        if (!parsed || parsed.kind !== 'file') return null;
        const found = this.readSharedInboxFile(parsed.name);
        if (!found) throw new Error(`Shared inbox file is gone: ${parsed.name}`);
        return found.buffer;
    }

    noteInboxRequest(url, reason) {
        const file = this.getInboxRequestsPath();
        if (!file || !url || !/^https?:\/\//i.test(String(url))) return false;
        // Pages only: a robots refusal, robots.txt itself, an API call.
        if (/robots/i.test(String(reason || '')) || /\/robots\.txt(?:[?#]|$)/i.test(String(url))) return false;
        // The phone is asked for the sites we read, never for an outbound link.
        if (!this.isSiteWeRead(url)) return false;
        try {
            let store = { version: 1, requests: [] };
            if (this.fs.existsSync(file)) {
                try { store = JSON.parse(this.fs.readFileSync(file, 'utf8')); } catch (_) { store = { version: 1, requests: [] }; }
            }
            if (!Array.isArray(store.requests)) store.requests = [];
            const nowMs = Date.now();
            const keepMs = WebAdapter.INBOX_REQUEST_DAYS * 24 * 60 * 60 * 1000;
            store.requests = store.requests.filter((entry) => entry && entry.url && Number.isFinite(Date.parse(entry.askedAt)) && (nowMs - Date.parse(entry.askedAt)) < keepMs);
            const existing = store.requests.find((entry) => entry.url === url);
            if (existing) {
                existing.askedAt = new Date(nowMs).toISOString();
                existing.reason = String(reason || existing.reason || '');
                existing.times = (Number(existing.times) || 1) + 1;
            } else {
                if (store.requests.length >= WebAdapter.INBOX_REQUEST_CAP) return false;
                const host = (String(url).match(/^https?:\/\/([^/?#]+)/i) || ['', ''])[1].toLowerCase().replace(/^www\./, '');
                store.requests.push({ url, host, reason: String(reason || ''), askedAt: new Date(nowMs).toISOString(), times: 1 });
            }
            this.fs.mkdirSync(this.path.dirname(file), { recursive: true });
            this.fs.writeFileSync(file, JSON.stringify(store, null, 2));
            if (!this._inboxNoted) this._inboxNoted = new Set();
            if (!this._inboxNoted.has(url)) {
                this._inboxNoted.add(url);
                console.log(`📥 INBOX: asking the phone to fetch ${url} (${reason}) — ${store.requests.length} request(s) waiting`);
            }
            return true;
        } catch (error) {
            console.log(`📥 INBOX: could not record a request for ${url} (${error.message})`);
            return false;
        }
    }

    async writeCachedPage(url, responseData, pageCacheConfig) {
        if (!pageCacheConfig.enabled || !responseData || typeof responseData.html !== 'string' || responseData.html.length === 0) {
            return;
        }

        const { hostDir, fileName, normalizedUrl } = this.getPageCachePathParts(url);
        const cacheDir = this.path.join(pageCacheConfig.storageDir || this.pageStorageDir, hostDir);
        const cachePath = this.path.join(cacheDir, fileName);
        const payload = {
            url: normalizedUrl,
            fetchedAt: new Date().toISOString(),
            statusCode: responseData.statusCode || 200,
            headers: responseData.headers || {},
            fetchState: 'downloaded',
            ...(responseData.finalUrl ? { finalUrl: responseData.finalUrl } : {}),
            html: responseData.html
        };

        try {
            await this.fs.promises.mkdir(cacheDir, { recursive: true });
            // temp-file-then-rename: under the shared iCloud root a plain
            // writeFile can be synced mid-write; the rename is atomic.
            await this.writeFileAtomicallyNode(cachePath, JSON.stringify(payload, null, 2));
        } catch (error) {
            console.log(`🟢 Node.js: Page cache write failed for ${url}: ${error.message}`);
        }
    }
    
    // Learned dead-end store persistence — the Node twin of the Scriptable
    // adapter's dead-ends.json. Before run 20260815-083809 this was
    // in-memory only, so scheduled Mac runs re-crawled the same 403'd
    // eventim deep-links on every run: the store learned them and threw
    // them away at process exit. Location mirrors the phone's contract:
    // at the shared storage root when active (the phone's tree keeps ONE
    // dead-ends.json both devices read and write), under the local state
    // dir otherwise. Browser runs keep the old in-memory fallback.
    getDeadEndsFilePath() {
        if (!this.isNode || !this.path) return null;
        if (this.sharedStorageRoot) {
            return this.path.join(this.sharedStorageRoot, 'dead-ends.json');
        }
        if (!this.localStateDir) return null;
        return this.path.join(this.localStateDir, 'dead-ends.json');
    }

    async loadDeadEnds() {
        const filePath = this.getDeadEndsFilePath();
        if (!filePath || !this.fs) {
            if (!this.deadEndStore || typeof this.deadEndStore !== 'object' || Array.isArray(this.deadEndStore)) {
                this.deadEndStore = {};
            }
            return this.deadEndStore;
        }
        try {
            if (!this.fs.existsSync(filePath)) return {};
            const raw = await this.boundedSharedFsOp(
                () => this.fs.promises.readFile(filePath, 'utf8'),
                `read ${filePath}`
            );
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                console.log('🟢 Node.js: Dead-end store has unexpected shape — starting with empty store');
                return {};
            }
            return parsed;
        } catch (error) {
            // Corrupt or unreadable file must never break a run — the store
            // is a pure optimization and rebuilds itself over later runs.
            console.log(`🟢 Node.js: Dead-end store read failed (${error.message}) — starting with empty store`);
            return {};
        }
    }

    async saveDeadEnds(store) {
        if (!store || typeof store !== 'object' || Array.isArray(store)) {
            return;
        }
        const filePath = this.getDeadEndsFilePath();
        if (!filePath || !this.fs) {
            this.deadEndStore = store;
            return;
        }
        try {
            if (!this.sharedStorageRoot) {
                // Never mkdir under the shared root (the phone owns that
                // tree); the local state dir is ours to create.
                await this.fs.promises.mkdir(this.localStateDir, { recursive: true });
            }
            await this.writeFileAtomicallyNode(filePath, JSON.stringify(store, null, 2));
            console.log(`🟢 Node.js: ✓ Saved dead-end store (${Object.keys(store).length} entries) to ${filePath}`);
        } catch (error) {
            console.log(`🟢 Node.js: Dead-end store write failed: ${error.message}`);
        }
    }

    getRunContext() {
        const isNode = typeof window === 'undefined';
        const environment = isNode ? 'node' : 'web';
        // Scheduled Mac runs (tools/schedule-mac-run.sh → tools/run-once.js
        // with CHUNKY_RUN_AUTOMATION set) mirror the phone's automation runs:
        // the run context says so, so saved runs and the results header report
        // the honest trigger instead of "manual".
        if (this.isAutomationRunRequested()) {
            return {
                type: 'automated',
                environment,
                trigger: 'scheduled',
                automationRun: true
            };
        }
        return {
            type: 'manual',
            environment,
            trigger: environment
        };
    }

    // Truthy CHUNKY_RUN_AUTOMATION (Node only) marks this process's run as an
    // automation run — same meaning as the phone's scheduled automation.
    isAutomationRunRequested() {
        if (!this.isNode || typeof process === 'undefined' || !process.env) return false;
        const raw = String(process.env.CHUNKY_RUN_AUTOMATION || '').trim().toLowerCase();
        return raw === '1' || raw === 'true' || raw === 'yes';
    }

    // ------------------------------------------------------------------
    // Shared runs/logs (Mac↔phone). When the shared storage root is active,
    // Mac runs persist into the SAME runs/ and logs/ dirs the phone writes,
    // with the phone's YYYYMMDD-HHMMSS naming and version-2 run envelope, so
    // the phone's saved-run browser (display-saved-run.js) and the tailnet
    // server list Mac runs exactly like phone runs. Timestamp-second ids
    // keep Mac and phone writes from colliding. The phone's "save before UI"
    // ordering maps here to "save before the caller renders/publishes":
    // tools/run-once.js calls this FIRST, before writing its own
    // latest-run.json for the server to render.
    // ------------------------------------------------------------------

    // Same filesystem-friendly local-time id the Scriptable adapter mints.
    getRunId(timestamp = new Date()) {
        const pad = (n) => String(n).padStart(2, '0');
        const y = timestamp.getFullYear();
        const m = pad(timestamp.getMonth() + 1);
        const d = pad(timestamp.getDate());
        const hh = pad(timestamp.getHours());
        const mm = pad(timestamp.getMinutes());
        const ss = pad(timestamp.getSeconds());
        return `${y}${m}${d}-${hh}${mm}${ss}`;
    }

    // Node copy of ScriptableAdapter.sanitizeEventForRunSave — same slimming
    // rules so a Mac-saved run renders identically in the phone's browser.
    sanitizeEventForRunSave(event) {
        if (!event || typeof event !== 'object') return event;
        const seen = new WeakSet();
        try {
            return JSON.parse(JSON.stringify(event, (key, value) => {
                if (key === '_parserConfig' && value) {
                    return {
                        name: value.name,
                        parser: value.parser,
                        dryRun: value.dryRun,
                        city: value.city,
                        calendarSearchRangeDays: value.calendarSearchRangeDays,
                        // Kept for the execute path's re-analysis (see the
                        // Scriptable adapter): aggregator rules read it.
                        siteRole: value.siteRole
                    };
                }
                if (key === '_existingEvent' && value) {
                    return {
                        title: value.title,
                        identifier: value.identifier,
                        startDate: value.startDate,
                        endDate: value.endDate,
                        location: value.location,
                        url: value.url
                    };
                }
                if (key === '_conflicts' && value && Array.isArray(value)) {
                    return value.map((conflict) => ({
                        title: conflict.title,
                        startDate: conflict.startDate,
                        endDate: conflict.endDate,
                        identifier: conflict.identifier
                    }));
                }
                if (key === 'calendar' && value && value.title && value.identifier) {
                    return {
                        title: value.title,
                        identifier: value.identifier
                    };
                }
                if (typeof value === 'function') {
                    return undefined;
                }
                if (value && typeof value === 'object') {
                    if (seen.has(value)) {
                        return undefined;
                    }
                    seen.add(value);
                }
                return value;
            }));
        } catch (error) {
            console.log(`🟢 Node.js: Failed to serialize event "${event.title || event.name || 'unknown'}" for run save: ${error.message}`);
            return {
                title: event.title || event.name || '',
                startDate: event.startDate || null,
                endDate: event.endDate || null,
                location: event.location || event.venue || '',
                // url/website are ONE field — website is canonical; the url
                // key is kept for older saved-run readers as a view of it.
                url: event.website || event.url || '',
                city: event.city || '',
                _action: event._action || null,
                _analysis: event._analysis || null,
                _mergeDiff: event._mergeDiff || null,
                _original: event._original || null
            };
        }
    }

    sanitizeEventsForRunSave(events) {
        if (!Array.isArray(events)) return [];
        return events
            .map((event) => this.sanitizeEventForRunSave(event))
            .filter(Boolean);
    }

    // Node copy of ScriptableAdapter.sanitizeDroppedEntriesForRunSave.
    sanitizeDroppedEntriesForRunSave(entries) {
        if (!Array.isArray(entries)) return [];
        return entries.map((entry) => {
            if (!entry || typeof entry !== 'object') return entry;
            const copy = { ...entry };
            delete copy._parserConfig;
            if (copy.event && typeof copy.event === 'object') {
                const event = {};
                for (const key of Object.keys(copy.event)) {
                    if (key.startsWith('_')) continue;
                    event[key] = copy.event[key];
                }
                copy.event = event;
            }
            return copy;
        });
    }

    // parserResults[] in a saved run carried every raw record a second time
    // (events + bearDroppedEvents, each with its `_parserConfig`,
    // `_aiPrompts`, `_aiValidation`, `_fieldPriorities` working keys): 7.7MB
    // of the 12.3MB run 20260916-053541, and the phone downloads and parses
    // all of it before a reviewed execute can start. Nothing reads those
    // working keys back from a saved file — the results UI reads
    // analyzedEvents and the top-level bearDroppedEvents, the deck reads
    // events[].key, replay-run the public fields — so the saved copy keeps
    // the public fields only. Shallow copies: the live objects stay intact.
    sanitizeParserResultsForRunSave(parserResults) {
        if (!Array.isArray(parserResults)) return [];
        const publicFields = (event) => {
            if (!event || typeof event !== 'object') return event;
            const copy = {};
            for (const key of Object.keys(event)) {
                if (key.startsWith('_')) continue;
                copy[key] = event[key];
            }
            return copy;
        };
        return parserResults.map((result) => {
            if (!result || typeof result !== 'object') return result;
            const copy = { ...result };
            if (Array.isArray(copy.events)) copy.events = copy.events.map(publicFields);
            if (Array.isArray(copy.bearDroppedEvents)) copy.bearDroppedEvents = this.sanitizeDroppedEntriesForRunSave(copy.bearDroppedEvents);
            return copy;
        });
    }

    // The phone stringifies its run payload plainly (and a cycle fails the
    // save); Node results occasionally self-reference, so try the identical
    // plain stringify first and only fall back to dropping repeated object
    // branches — the same semantics sanitizeEventForRunSave already applies
    // per event.
    stringifyRunPayload(payload) {
        try {
            return JSON.stringify(payload);
        } catch (_) {
            const seen = new WeakSet();
            return JSON.stringify(payload, (key, value) => {
                if (value && typeof value === 'object') {
                    if (seen.has(value)) return undefined;
                    seen.add(value);
                }
                return value;
            });
        }
    }

    // Persist this run's JSON and log into the shared root's runs/ and logs/
    // dirs. `results` may be null for a FAILED run — the log (the evidence of
    // what went wrong) is still written; the run JSON is not. Returns the
    // runId, or null when the shared root is off or the save failed.
    // Source ledger (metrics/sources.ndjson + metrics/source-upcoming.json):
    // one line per run per website, written by every run — the Mac's daily
    // scrape included, which the per-parser metrics.ndjson never recorded.
    // Idempotent per run id: a phone execute re-saving this run adds nothing.
    getSourceLedgerPaths() {
        const metricsDir = this.path.join(this.sharedStorageRoot, 'metrics');
        return {
            metricsDir,
            ledger: this.path.join(metricsDir, 'sources.ndjson'),
            upcoming: this.path.join(metricsDir, 'source-upcoming.json')
        };
    }

    // The previous run's source-upcoming state (hosts' expected events,
    // signal history, gone-from-source streaks). Null when unreadable.
    async loadSourceUpcoming() {
        if (!this.isNode || !this.sharedStorageRoot || !this.fs || !this.path) return null;
        try {
            return JSON.parse(await this.fs.promises.readFile(this.getSourceLedgerPaths().upcoming, 'utf8'));
        } catch (_) {
            return null;
        }
    }

    // The nights the owner removed with a removal card, for the removed-
    // night rule (SharedCore.withholdRemovedNights): the deck's decision
    // store (owner-decisions.json) joined with the phone's written ledger
    // (written-ledger.json), both read-only here. No file of its own — the
    // two stores already are the durable record. [] when there is no shared
    // root or a store cannot be read (nothing is then held back).
    async loadApprovedRemovals() {
        if (!this.isNode || !this.sharedStorageRoot || !this.fs || !this.path) return [];
        const SharedCoreClass = this.getSharedCoreRef();
        if (!SharedCoreClass || typeof SharedCoreClass.buildApprovedRemovals !== 'function') return [];
        const read = (name) => {
            const filePath = this.path.join(this.sharedStorageRoot, name);
            return this.fs.existsSync(filePath) ? JSON.parse(this.fs.readFileSync(filePath, 'utf8')) : null;
        };
        try {
            const decisions = read('owner-decisions.json');
            if (!decisions || !Array.isArray(decisions.decisions)) return [];
            let ledger = null;
            try { ledger = read('written-ledger.json'); } catch (_) { ledger = null; }
            return SharedCoreClass.buildApprovedRemovals(decisions.decisions, ledger && ledger.entries);
        } catch (error) {
            console.log(`🖥️ WebAdapter: approved removals unreadable (${error.message}) — no removed night is remembered this run`);
            return [];
        }
    }

    // Every saved upcoming event per city, for the gone-from-source check:
    // the phone's snapshot when it is fresh and covers the window, else the
    // published ICS expanded over today-1 → +400 days. Each record carries
    // its identifier, the uid behind it, and `series` for an occurrence of
    // a recurring event (never a candidate). { city: { source, events } }.
    async listSavedUpcomingEvents(cityKeys) {
        const out = {};
        const core = this.getSharedCoreRef();
        if (!core) return out;
        const start = new Date();
        start.setDate(start.getDate() - 1);
        start.setHours(0, 0, 0, 0);
        const end = new Date();
        end.setDate(end.getDate() + 400);
        end.setHours(23, 59, 59, 999);
        for (const cityKey of Array.isArray(cityKeys) ? cityKeys : []) {
            const city = String(cityKey || '').trim();
            if (!city) continue;
            try {
                let events = null;
                let source = '';
                const snapshot = await this.getPhoneCalendarSnapshot(city);
                if (snapshot && snapshot.windowStart && snapshot.windowEnd
                    && snapshot.windowStart.getTime() <= start.getTime() && snapshot.windowEnd.getTime() >= end.getTime()) {
                    events = snapshot.events.filter((event) => event.startDate && event.startDate.getTime() >= start.getTime() && event.startDate.getTime() <= end.getTime());
                    source = 'phone';
                } else {
                    const published = await this.getPublishedCalendarEvents(city);
                    if (!published) continue;
                    events = core.expandPublishedCalendarEventsInWindow(published.records, start, end).events;
                    source = 'published';
                }
                // An identifier shared by several occurrences is a series.
                const perIdentifier = new Map();
                for (const event of events) {
                    const id = String(event.identifier || '');
                    if (id) perIdentifier.set(id, (perIdentifier.get(id) || 0) + 1);
                }
                out[city] = {
                    source,
                    events: events.map((event) => ({
                        identifier: String(event.identifier || ''),
                        uid: typeof core.savedEventUid === 'function' ? core.savedEventUid(event.identifier) : String(event.identifier || ''),
                        title: String(event.title || ''),
                        startDate: event.startDate,
                        endDate: event.endDate || null,
                        location: String(event.location || ''),
                        notes: String(event.notes || ''),
                        url: String(event.url || ''),
                        isAllDay: event.isAllDay === true,
                        series: Boolean(event.recurrence) || (perIdentifier.get(String(event.identifier || '')) || 0) > 1
                    }))
                };
                console.log(`🖥️ WebAdapter: saved upcoming events for ${city} — ${out[city].events.length} from the ${source === 'phone' ? 'phone snapshot' : 'published calendar'} (gone-from-source check)`);
            } catch (error) {
                console.log(`🖥️ WebAdapter: saved upcoming events for ${city} unreadable (${error.message}) — not checked for gone-from-source`);
            }
        }
        return out;
    }

    async appendSourceLedger(payload, runId) {
        if (!this.isNode || !this.sharedStorageRoot || !this.fs || !this.path) return null;
        const SharedCoreRef = this.getSharedCoreRef();
        if (!SharedCoreRef || typeof SharedCoreRef.buildSourceLedger !== 'function') return null;
        const paths = this.getSourceLedgerPaths();
        await this.fs.promises.mkdir(paths.metricsDir, { recursive: true });
        let existing = '';
        try { existing = await this.fs.promises.readFile(paths.ledger, 'utf8'); } catch (_) { existing = ''; }
        if (runId && existing.includes(`"run_id":"${runId}"`)) {
            console.log(`🟢 Node.js: Source ledger already has run ${runId} — nothing to add`);
            return null;
        }
        let previousUpcoming = null;
        try { previousUpcoming = JSON.parse(await this.fs.promises.readFile(paths.upcoming, 'utf8')); } catch (_) { previousUpcoming = null; }
        const built = SharedCoreRef.buildSourceLedger(payload, { runId, previousUpcoming, now: new Date() });
        if (!built.records.length) return built;
        const lines = built.records.map((record) => JSON.stringify(record)).join('\n') + '\n';
        const content = existing && !existing.endsWith('\n') ? `${existing}\n${lines}` : `${existing}${lines}`;
        await this.writeFileAtomicallyNode(paths.ledger, content);
        await this.writeFileAtomicallyNode(paths.upcoming, JSON.stringify(built.upcoming));
        const trouble = built.records.filter((record) => record.status !== 'ok' || record.vanished.length > 0).length;
        console.log(`🟢 Node.js: 📒 Source ledger +${built.records.length} host line(s) for run ${runId}${trouble ? ` — ${trouble} host(s) with trouble` : ''}`);
        return built;
    }

    async saveRunToSharedStorage(results, options = {}) {
        if (!this.isNode || !this.sharedStorageRoot || !this.fs || !this.path) return null;
        try {
            const ts = new Date();
            const runId = this.getRunId(ts);
            const runsDir = this.path.join(this.sharedStorageRoot, 'runs');
            const logsDir = this.path.join(this.sharedStorageRoot, 'logs');
            await this.fs.promises.mkdir(runsDir, { recursive: true });
            await this.fs.promises.mkdir(logsDir, { recursive: true });

            const runContext = (results && results.runContext) || this.getRunContext();
            const totals = {
                totalEvents: (results && results.totalEvents) || 0,
                bearEvents: (results && results.bearEvents) || 0,
                calendarEvents: (results && results.calendarEvents) || 0,
                errors: ((results && results.errors) || []).length
            };

            if (results && typeof results === 'object') {
                const summary = {
                    runId,
                    timestamp: ts.toISOString(),
                    runContext,
                    totals,
                    parserSummaries: (results.parserResults || []).map((r) => ({
                        name: r.name,
                        bearEvents: r.bearEvents,
                        totalEvents: r.totalEvents
                    }))
                };
                const payload = {
                    version: 2,
                    summary,
                    runContext,
                    config: results.config || null,
                    analyzedEvents: this.sanitizeEventsForRunSave(results.analyzedEvents || []),
                    bearDroppedEvents: this.sanitizeDroppedEntriesForRunSave(results.bearDroppedEvents),
                    parserResults: this.sanitizeParserResultsForRunSave(results.parserResults),
                    errors: results.errors || [],
                    calendarHygiene: Array.isArray(results.calendarHygiene)
                        ? results.calendarHygiene
                        : [],
                    // Which saved calendars the analysis could read — the
                    // review deck refuses to default to a run that could not
                    // (SharedCore.describeCalendarReadHealth).
                    ...(results.publishedCalendarSnapshots && typeof results.publishedCalendarSnapshots === 'object'
                        ? { publishedCalendarSnapshots: results.publishedCalendarSnapshots }
                        : {}),
                    // New-venue candidates ride with the run so the Mac
                    // server's review deck (tools/review-queue.js) can offer
                    // them as cards.
                    ...(Array.isArray(results.newVenueCandidates) && results.newVenueCandidates.length > 0
                        ? { newVenueCandidates: results.newVenueCandidates }
                        : {}),
                    // "Gone from its source" cards and their streak state
                    // (SharedCore.buildGoneFromSourceCandidates): the deck
                    // offers the cards, the ledger carries the state.
                    ...(results.goneFromSource && typeof results.goneFromSource === 'object'
                        ? { goneFromSource: results.goneFromSource }
                        : {})
                };
                const runFilePath = this.path.join(runsDir, `${runId}.json`);
                await this.writeFileAtomicallyNode(runFilePath, this.stringifyRunPayload(payload));
                results.savedRunId = runId;
                results.savedRunPath = runFilePath;
                console.log(`🟢 Node.js: 💾 Saved run ${runId} to ${runFilePath} (shared storage — the phone's saved-run browser lists it like a phone run)`);
                try {
                    await this.appendSourceLedger(payload, runId);
                } catch (ledgerError) {
                    console.log(`🟢 Node.js: Source ledger write failed: ${ledgerError && ledgerError.message ? ledgerError.message : ledgerError}`);
                }
            }

            // Same first-line shape as the phone's appendLogSummary, so log
            // tooling can parse phone and Mac logs identically.
            const logSummary = {
                timestamp: new Date().toISOString(),
                runId,
                runContext,
                totals,
                ...(options.failure ? { failure: String(options.failure) } : {})
            };
            const summaryLine = `${new Date().toISOString()} - ${JSON.stringify(logSummary)}`;
            const logText = typeof options.logText === 'string' ? options.logText : '';
            const content = logText ? `${summaryLine}\n${logText}` : `${summaryLine}\n`;
            const logFilePath = this.path.join(logsDir, `${runId}.log`);
            await this.writeFileAtomicallyNode(logFilePath, content);
            console.log(`🟢 Node.js: 💾 Log for run ${runId} written to ${logFilePath} (shared storage)`);
            return runId;
        } catch (error) {
            console.log(`🟢 Node.js: ✗ Failed to save run to shared storage: ${error.message}`);
            return null;
        }
    }

    // Get calendar name for a city (matching scriptable-adapter pattern)
    getCalendarName(city) {
        if (city && this.cities[city] && this.cities[city].calendar) {
            return this.cities[city].calendar;
        }
        // Fail closed — same contract as the Scriptable adapter: an
        // unrecognized city never mints `chunky-dad-<raw string>` (run
        // 2026-07-31 produced "chunky-dad-wilton manors", a target with a
        // space in it). Routes to the one unknown target, logged once.
        const core = this.getSharedCoreRef();
        const target = core && typeof core.resolveCalendarTarget === 'function'
            ? core.resolveCalendarTarget(this.cities, city)
            : { name: 'chunky-dad-unknown', recognized: false, requested: String(city == null ? '' : city).trim() };
        this.logUnrecognizedCalendarCity(target);
        return target.name;
    }

    // Additive, once per distinct unrecognized city.
    logUnrecognizedCalendarCity(target) {
        if (!target || target.recognized) return;
        if (!this._unrecognizedCalendarCities) {
            this._unrecognizedCalendarCities = new Set();
        }
        const key = target.requested || '(empty)';
        if (this._unrecognizedCalendarCities.has(key)) return;
        this._unrecognizedCalendarCities.add(key);
        console.log(`🖥️ WebAdapter: ⚠️ Unrecognized city "${key}" has no configured calendar — routed to "${target.name}" (no calendar name is ever invented from a city string)`);
    }

    // ONE READ PER URL PER RUN. The disk page cache makes a second read of
    // the same document cheap, so nothing ever counted them: eaglela.com was
    // read 133 times for 85 distinct URLs in one run (audit 2026-09-13) —
    // both configured URLs replayed the same MEC month feeds and re-enriched
    // the same event pages, and the crawl then read pages the grid had
    // already produced events from. Each of those re-reads carries real work
    // behind it (JSON-LD re-parsing, whole AI extraction passes), so the memo
    // sits at the fetch seam where every route passes.
    //
    // Bounded on purpose: a run that crawls hundreds of pages must not hold
    // all of them, so the memo stops taking new entries past a byte budget
    // and simply behaves as it did before. GET-only, body-free, and keyed by
    // the same normalized URL the disk cache uses, so "…/x" and "…/x?" are
    // one document and a POST feed replay is never memoized.
    getRunPageMemoKey(url, options) {
        if ((options && options.method ? String(options.method) : 'GET').toUpperCase() !== 'GET') return '';
        if (options && options.body) return '';
        if (typeof options?.isCacheableResponse === 'function') return '';
        try {
            return this.normalizePageCacheUrl(url) || String(url || '');
        } catch (_) {
            return String(url || '');
        }
    }

    readRunPageMemo(key) {
        if (!key || !this._runPageMemo) return null;
        const entry = this._runPageMemo.get(key);
        // A shallow copy: consumers may stamp their own fields on the response
        // object, and the disk cache handed each caller a fresh one.
        return entry ? { ...entry } : null;
    }

    writeRunPageMemo(key, responseData) {
        if (!key || !responseData || typeof responseData.html !== 'string' || !responseData.html) return;
        if (!this._runPageMemo) {
            this._runPageMemo = new Map();
            this._runPageMemoBytes = 0;
        }
        if (this._runPageMemo.has(key)) return;
        const size = responseData.html.length;
        if (this._runPageMemoBytes + size > RUN_PAGE_MEMO_MAX_BYTES) {
            if (!this._runPageMemoFullLogged) {
                this._runPageMemoFullLogged = true;
                console.log(`🟢 Node.js: Run page memo full at ${this._runPageMemo.size} page(s) — later pages are re-read from the page cache as before`);
            }
            return;
        }
        this._runPageMemoBytes += size;
        this._runPageMemo.set(key, { ...responseData });
    }

    // The one gate every live page request passes through (per-host pacing,
    // 429/403 parking, per-run budget, robots.txt) — see
    // SharedCore.FetchPoliteness. Null when SharedCore is unavailable or the
    // config switches it off; callers then fetch exactly as before.
    getFetchPoliteness() {
        if (this._fetchPoliteness !== undefined) return this._fetchPoliteness;
        this._fetchPoliteness = null;
        // The orchestrator always hands a politeness object to a run's adapter
        // ({} = defaults). No key at all = an adapter built outside a run.
        const settings = this.config && this.config.politeness && typeof this.config.politeness === 'object' ? this.config.politeness : null;
        if (!settings || settings.enabled === false) return null;
        const core = this.getSharedCoreRef();
        if (!core || typeof core.FetchPoliteness !== 'function') return null;
        this._fetchPoliteness = new core.FetchPoliteness({
            minHostGapMs: settings.minHostGapMs,
            maxCrawlDelayMs: settings.maxCrawlDelayMs,
            maxRequestsPerHost: settings.maxRequestsPerHost,
            robots: settings.robots,
            exemptHosts: Array.isArray(settings.exemptHosts) ? [...core.FetchPoliteness.DEFAULT_EXEMPT_HOSTS, ...settings.exemptHosts] : undefined,
            userAgentToken: String(this.config.userAgent || '').split('/')[0],
            sleep: (delayMs) => new Promise(resolve => setTimeout(resolve, delayMs)),
            now: () => Date.now(),
            log: (message) => console.log(message),
            fetchRobotsText: (robotsUrl) => this.fetchRobotsText(robotsUrl)
        });
        return this._fetchPoliteness;
    }

    // robots.txt through the page cache, so a host is asked once per cache
    // lifetime, not once per run. A missing file (404/410) is remembered the
    // same way — as an empty rule set — instead of being re-requested.
    async fetchRobotsText(robotsUrl) {
        try {
            const response = await this.fetchData(robotsUrl, { politenessBypass: true, headers: { Accept: 'text/plain,*/*;q=0.5' } });
            return response && typeof response.html === 'string' ? response.html : '';
        } catch (error) {
            const statusCode = this.extractHttpStatusCodeFromError(error);
            if (statusCode === 404 || statusCode === 410) {
                const pageCacheConfig = this.getPageCacheConfig();
                if (pageCacheConfig.enabled) {
                    await this.writeCachedPage(robotsUrl, { html: `# no robots.txt (HTTP ${statusCode})\n`, url: robotsUrl, statusCode: 200, headers: {} }, pageCacheConfig);
                }
            }
            return '';
        }
    }

    // Run a live round trip through the politeness gate (or straight through
    // when the gate is off / bypassed for the gate's own robots read).
    async runPolitely(url, options, perform, kind = 'page') {
        const gate = options && options.politenessBypass ? null : this.getFetchPoliteness();
        return gate ? gate.run(url, perform, { kind: options && options.apiCall ? 'api' : kind }) : perform();
    }

    getFetchPolitenessSummary() {
        const gate = this._fetchPoliteness;
        return gate ? { text: gate.describeSummary(), ...gate.summary() } : null;
    }

    // HTTP Adapter Implementation
    async fetchData(url, options = {}) {
        // Declared ahead of the try: the browser retry in the catch below
        // caches and memoizes what it brings back like any other page.
        let memoKey = null;
        let canUseCache = false;
        let pageCacheConfig = null;
        let isCacheableResponse = () => true;
        try {
            // options.fresh: the caller needs what the site says NOW (a form
            // nonce, a page behind a gate it just passed) — no memo, no disk
            // cache on the way in; the answer still refreshes both.
            const wantsFresh = options.fresh === true;
            // A host this pipeline never requests (SharedCore.FetchPoliteness
            // .neverRequestReason) is refused here too: the gate is absent
            // for an adapter built outside a run and bypassed for robots.txt.
            const neverReason = this.getNeverRequestReason(url);
            if (neverReason) throw this.buildNeverRequestRefusal(neverReason, url);
            memoKey = this.getRunPageMemoKey(url, options);
            const memoized = wantsFresh ? null : this.readRunPageMemo(memoKey);
            if (memoized) {
                console.log(`🟢 Node.js: Page already read this run — no re-read for ${url}`);
                return memoized;
            }
            // options.cacheTtlDays: the caller says how long the answer stays
            // true (a lookup, not a page) — read from and written to the
            // answer cache under that life.
            const answerCacheConfig = Number(options.cacheTtlDays) > 0 ? this.getAnswerCacheConfig(options.cacheTtlDays) : null;
            pageCacheConfig = answerCacheConfig && answerCacheConfig.enabled ? answerCacheConfig : this.getPageCacheConfig();
            canUseCache = pageCacheConfig.enabled && (options.method || 'GET').toUpperCase() === 'GET' && !options.body;
            // Optional caller hook (options.isCacheableResponse): a response it
            // rejects is neither served from the disk cache nor written to it —
            // used by the geocode path so an empty Nominatim body can't poison a
            // venue for the whole TTL. Callers that don't pass it are unaffected.
            isCacheableResponse = (responseData) =>
                typeof options.isCacheableResponse !== 'function' || options.isCacheableResponse(responseData) !== false;
            if (canUseCache && !wantsFresh) {
                const cachedPage = await this.readCachedPage(url, pageCacheConfig);
                const cachedLandingRefusal = cachedPage && cachedPage.finalUrl ? this.getNeverRequestReason(cachedPage.finalUrl) : '';
                if (cachedLandingRefusal) {
                    throw this.buildNeverRequestRefusal(`it redirects to ${cachedPage.finalUrl} — ${cachedLandingRefusal}; the copy cached ${cachedPage.fetchedAt || 'earlier'} is that page, not this one, and is not read`, cachedPage.finalUrl);
                }
                if (cachedPage && isCacheableResponse(cachedPage)) {
                    this.logPageCacheHit(url, cachedPage, pageCacheConfig);
                    this.writeRunPageMemo(memoKey, cachedPage);
                    return cachedPage;
                }
                // An answer still sitting in the page cache (written before
                // answers had a cache of their own) moves over instead of
                // being asked for again.
                if (pageCacheConfig.storageDir) {
                    const inherited = await this.readCachedPage(url, this.getPageCacheConfig());
                    if (inherited && isCacheableResponse(inherited)) {
                        await this.writeCachedPage(url, inherited, pageCacheConfig);
                        this.logPageCacheHit(url, inherited, this.getPageCacheConfig());
                        this.writeRunPageMemo(memoKey, inherited);
                        return inherited;
                    }
                }
            }

            // An inbox address (the owner's own files) is answered from disk.
            if (this.isSharedInboxUrl(url)) {
                const inboxPage = this.readSharedInboxPage(url);
                if (!inboxPage) throw new Error(`Not an inbox address (one name under /file/ or /page/): ${url}`);
                if (canUseCache) await this.writeCachedPage(url, inboxPage, pageCacheConfig);
                this.writeRunPageMemo(memoKey, inboxPage);
                return inboxPage;
            }

            const fetchUrl = this.config.corsProxy
                ? `${this.config.corsProxy}${encodeURIComponent(url)}`
                : url;

            const fetchOptions = {
                method: options.method || 'GET',
                headers: {
                    'User-Agent': this.config.userAgent,
                    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                    ...options.headers
                },
                signal: AbortSignal.timeout(this.config.timeout)
            };
            
            if (options.body) {
                fetchOptions.body = options.body;
            }
            // A host that set a cookie in a session exchange (an age-gate
            // confirmation) gets it back on every later request of the run.
            const sessionCookie = this.getRunSessionCookieHeader(url);
            if (sessionCookie && !fetchOptions.headers.Cookie && !fetchOptions.headers.cookie) fetchOptions.headers.Cookie = sessionCookie;
            
            // A plain page GET walks its redirects by hand, so a hop to a
            // host this pipeline never requests is refused BEFORE it is made
            // (fetch would have followed it and handed back the other
            // site's page as this one). Node only: a browser's manual
            // redirect is opaque.
            const walksRedirects = this.isNode && !this.config.corsProxy && fetchOptions.method.toUpperCase() === 'GET' && !options.body && options.session !== true;
            let landedUrl = '';
            const { response, html } = await this.runPolitely(url, options, async () => {
                let liveResponse;
                if (options.session === true) {
                    liveResponse = await this.fetchWithRunSession(fetchUrl, fetchOptions);
                } else if (walksRedirects) {
                    const walked = await this.fetchWalkingRedirects(fetchUrl, fetchOptions);
                    liveResponse = walked.response;
                    landedUrl = walked.landedUrl;
                } else {
                    liveResponse = await fetch(fetchUrl, fetchOptions);
                }
                // Where fetch walked the hop itself (a POST, a browser), the
                // landing is only known afterwards: what a never-requested
                // host answered is still not the page.
                const followedTo = !walksRedirects && liveResponse && typeof liveResponse.url === 'string' ? liveResponse.url : '';
                const followedRefusal = followedTo && followedTo !== url && followedTo !== fetchUrl ? this.getNeverRequestReason(followedTo) : '';
                if (followedRefusal) {
                    this.discardResponseBody(liveResponse);
                    throw this.buildNeverRequestRefusal(`it redirects to ${followedTo} — ${followedRefusal}; what came back is not kept`, followedTo);
                }
                if (!liveResponse.ok) {
                    // A refused response still has a body on the wire. Left
                    // unread it stays open, and when the server later closes
                    // the connection the stream errors with nobody listening —
                    // which ends the whole run (precinctdtla.com, a dozen
                    // 404s on one HTTP/2 connection: "other side closed").
                    this.discardResponseBody(liveResponse);
                    const failure = new Error(`HTTP ${liveResponse.status}: ${liveResponse.statusText}`);
                    failure.statusCode = liveResponse.status;
                    failure.retryAfter = liveResponse.headers.get('retry-after') || '';
                    throw failure;
                }
                return { response: liveResponse, html: await liveResponse.text() };
            });
            
            if (html && html.length > 0) {
                const responseData = {
                    html: html,
                    url: url,
                    statusCode: response.status,
                    headers: Object.fromEntries(response.headers.entries())
                };
                // Where a followed redirect landed, when it went somewhere
                // else (a platform's tracking hop to the organiser's page).
                const landedAt = walksRedirects ? landedUrl : response.url;
                if (landedAt && landedAt !== url && landedAt !== fetchUrl) responseData.finalUrl = landedAt;

                if (canUseCache && isCacheableResponse(responseData)) {
                    await this.writeCachedPage(url, responseData, pageCacheConfig);
                }
                this.writeRunPageMemo(memoKey, responseData);

                return responseData;
            } else {
                console.error(`🌐 Web: ✗ Empty response from ${url}`);
                throw new Error(`Empty response from ${url}`);
            }
            
        } catch (error) {
            if (error?.cachedFailure) {
                throw error;
            }
            // A never-requested host (named, redirected to, or cached from a
            // redirect): a skip — no browser, no phone inbox, whatever
            // digits the address in the message happens to carry.
            if (error && error.politeness && error.politeness.reason === 'never-request') {
                console.log(`🚦 POLITE: skipped ${url} — ${error.message}`);
                const skipped = new Error(`HTTP request failed for ${url}: ${error.message}`);
                skipped.retryable = false;
                skipped.politeness = error.politeness;
                throw skipped;
            }
            // A refusal by the politeness gate (parked host, budget, robots)
            // never left the machine: it is a skip, reported as one, and it
            // keeps its non-retryable stamp through the rewrap below.
            // A 429 or a 403 to a plain request is, on the hosts seen so far,
            // "you are not a browser" (dilf.uk: curl with a Safari UA 429,
            // headless Chrome 200 in 2.2 s; eaglebarwm.com: 403 to curl, Node
            // and Chrome announcing itself Headless, 200 to Chrome plain,
            // 2026-10-07) — so a real browser is asked next, through its own
            // pacing; the phone's inbox is the fallback when the browser
            // fails too. A page the browser brought back is a page.
            const refusalStatus = Number(error && error.statusCode) || Number((error && error.politeness && String(error.message || '').match(/\b(429|403)\b/) || [])[1]) || 0;
            const refused = refusalStatus === 429 || refusalStatus === 403;
            // The browser and the phone are for the sites we read (the
            // registrable domain of a configured URL), never for an
            // outbound link a page happens to carry — see
            // FetchPoliteness.isConfiguredSiteRequest.
            const ownSite = this.isSiteWeRead(url);
            if (refused && !ownSite) {
                const hostKey = (String(url).match(/^https?:\/\/([^/?#]+)/i) || ['', ''])[1].toLowerCase().replace(/^www\./, '');
                if (!this._browserSkippedHosts) this._browserSkippedHosts = new Set();
                if (hostKey && !this._browserSkippedHosts.has(hostKey)) {
                    this._browserSkippedHosts.add(hostKey);
                    console.log(`🧭 BROWSER: ${url} not tried — not a site we read (an outbound link); its refusal stands`);
                }
            }
            // Pages only: never robots.txt, never an API call, never a POST.
            if (refused && ownSite && (options.method || 'GET').toUpperCase() === 'GET' && !options.body && !options.apiCall && !/\/robots\.txt(?:[?#]|$)/i.test(String(url))) {
                const browserPage = await this.fetchWithBrowser(url, options);
                if (browserPage && browserPage.html) {
                    if (canUseCache && isCacheableResponse(browserPage)) await this.writeCachedPage(url, browserPage, pageCacheConfig);
                    this.writeRunPageMemo(memoKey, browserPage);
                    return browserPage;
                }
                if (browserPage && browserPage.answered) {
                    // The server answered a real browser with a status about
                    // the page (404, 410, 500): that is the page's answer.
                    // Nothing for the phone; the dead-end store hears the
                    // real status, not the wall's 403.
                    console.log(`🌐 Web: ✗ HTTP request failed for ${url}: HTTP ${browserPage.answered} (to a real browser)`);
                    const answered = new Error(`HTTP request failed for ${url}: HTTP ${browserPage.answered}: answered to a real browser`);
                    answered.statusCode = browserPage.answered;
                    if (browserPage.answered < 500) answered.retryable = false;
                    throw answered;
                }
            }
            if (error && error.politeness) {
                console.log(`🚦 POLITE: skipped ${url} — ${error.message}`);
                if (refused && ownSite && !options.apiCall) this.noteInboxRequest(url, `the host answers the Mac ${refusalStatus}`);
            } else {
                console.log(`🌐 Web: ✗ HTTP request failed for ${url}: ${error.message}`);
                if (refused && ownSite && !options.apiCall) this.noteInboxRequest(url, `HTTP ${refusalStatus}`);
            }
            const wrapped = new Error(`HTTP request failed for ${url}: ${error.message}`);
            if (error && typeof error.retryable === 'boolean') wrapped.retryable = error.retryable;
            if (error && error.politeness) wrapped.politeness = error.politeness;
            if (error && Number.isFinite(error.statusCode)) wrapped.statusCode = error.statusCode;
            throw wrapped;
        }
    }

    // Why this URL is never requested ('' when it may be) — the core's one
    // rule, SharedCore.FetchPoliteness.neverRequestReason.
    getNeverRequestReason(url) {
        const core = this.getSharedCoreRef();
        const gateClass = core && core.FetchPoliteness;
        return gateClass && typeof gateClass.neverRequestReason === 'function' ? gateClass.neverRequestReason(url) : '';
    }

    buildNeverRequestRefusal(message, refusedUrl) {
        const error = new Error(message);
        error.retryable = false;
        error.politeness = {
            reason: 'never-request',
            host: (String(refusedUrl || '').match(/^https?:\/\/(?:[^/?#@]*@)?([^/?#:]+)/i) || ['', ''])[1].toLowerCase().replace(/^www\./, '')
        };
        return error;
    }

    // A GET with its redirects walked by hand: every hop is asked about
    // before it is made (getNeverRequestReason), so a link that redirects to
    // a never-requested host stops at the redirect. Otherwise what fetch
    // does by itself: 301/302/303/307/308 with a Location, twenty hops,
    // credentials dropped when the origin changes, the run's cookie session
    // of the host each hop goes to. Returns { response, landedUrl }.
    async fetchWalkingRedirects(fetchUrl, fetchOptions) {
        let currentUrl = fetchUrl;
        let headers = { ...(fetchOptions.headers || {}) };
        // The same address asked with the same cookie answers the same
        // redirect: a second visit is a loop, and the eighteen hops left
        // would only repeat it (redroom.club, 2026-12-29: 21 requests in two
        // seconds). Stopped at the first repeat.
        const asked = new Set();
        for (let hop = 0; hop <= 20; hop++) {
            const askedKey = `${currentUrl}\n${headers.Cookie || headers.cookie || ''}`;
            if (asked.has(askedKey)) {
                throw new Error(`too many redirects from ${fetchUrl} — the chain came back to ${currentUrl} after ${hop} hop${hop === 1 ? '' : 's'}`);
            }
            asked.add(askedKey);
            const response = await fetch(currentUrl, { ...fetchOptions, headers, redirect: 'manual' });
            const redirected = [301, 302, 303, 307, 308].includes(response.status);
            const location = redirected && response.headers && typeof response.headers.get === 'function' ? response.headers.get('location') : '';
            if (!location) return { response, landedUrl: currentUrl };
            let nextUrl = null;
            try { nextUrl = new URL(location, currentUrl); } catch (_) { nextUrl = null; }
            if (!nextUrl || !/^https?:$/.test(nextUrl.protocol)) return { response, landedUrl: currentUrl };
            this.discardResponseBody(response);
            const refusal = this.getNeverRequestReason(nextUrl.toString());
            if (refusal) {
                throw this.buildNeverRequestRefusal(`it redirects to ${nextUrl.toString()} — ${refusal}; the redirect is not followed`, nextUrl.toString());
            }
            if (nextUrl.origin !== new URL(currentUrl).origin) {
                headers = Object.fromEntries(Object.entries(headers).filter(([name]) => !/^(?:authorization|proxy-authorization|cookie)$/i.test(name)));
                const sessionCookie = this.getRunSessionCookieHeader(nextUrl.toString());
                if (sessionCookie) headers.Cookie = sessionCookie;
            }
            currentUrl = nextUrl.toString();
        }
        throw new Error(`too many redirects from ${fetchUrl}`);
    }

    discardResponseBody(response) {
        try {
            const body = response && response.body;
            if (body && typeof body.cancel === 'function') Promise.resolve(body.cancel()).catch(() => {});
        } catch (_) { /* nothing to discard */ }
    }

    // ── Run cookie session ──────────────────────────────────────────────
    // Only hosts that answered a session exchange (options.session) ever get
    // a jar; it lives for one run, in memory, and holds name=value pairs only.
    getRunSessionCookieHeader(url) {
        const jar = this._runSessionCookies;
        if (!(jar instanceof Map) || jar.size === 0) return '';
        let host = '';
        try { host = new URL(url).hostname.toLowerCase(); } catch (_) { return ''; }
        const cookies = jar.get(host);
        return cookies && cookies.size > 0 ? [...cookies].map(([name, value]) => `${name}=${value}`).join('; ') : '';
    }

    noteRunSessionCookies(url, response) {
        const lines = response && response.headers && typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
        if (!lines || lines.length === 0) return;
        let host = '';
        try { host = new URL(url).hostname.toLowerCase(); } catch (_) { return; }
        if (!(this._runSessionCookies instanceof Map)) this._runSessionCookies = new Map();
        const cookies = this._runSessionCookies.get(host) || new Map();
        for (const line of lines) {
            const pair = /^\s*([^=;\s]+)=([^;]*)/.exec(String(line || ''));
            if (pair) cookies.set(pair[1], pair[2]);
        }
        this._runSessionCookies.set(host, cookies);
    }

    // fetch() drops the Set-Cookie of a redirect it follows by itself — and a
    // form answer is exactly "302 + Set-Cookie". Redirects are walked by hand
    // (same site only, five hops), every hop's cookies kept, and a POST
    // becomes a GET after 301/302/303 as a browser would.
    async fetchWithRunSession(fetchUrl, fetchOptions) {
        let currentUrl = fetchUrl;
        let options = { ...fetchOptions, redirect: 'manual' };
        for (let hop = 0; hop < 6; hop++) {
            const cookie = this.getRunSessionCookieHeader(currentUrl);
            const headers = { ...options.headers };
            if (cookie) headers.Cookie = cookie;
            const response = await fetch(currentUrl, { ...options, headers });
            this.noteRunSessionCookies(currentUrl, response);
            const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : '';
            if (!location) return response;
            this.discardResponseBody(response);
            const nextUrl = new URL(location, currentUrl);
            if (nextUrl.hostname.replace(/^www\./, '') !== new URL(currentUrl).hostname.replace(/^www\./, '')) return response;
            currentUrl = nextUrl.toString();
            if (response.status !== 307 && response.status !== 308) {
                const { body, ...rest } = options;
                const { 'Content-Type': _contentType, ...plainHeaders } = rest.headers || {};
                options = { ...rest, method: 'GET', headers: plainHeaders };
            }
        }
        throw new Error('too many redirects in a session exchange');
    }

    // Would the politeness gate refuse this URL outright (its host is parked
    // or out of budget)? Lets the crawl loop skip it quietly instead of
    // collecting one error per URL of a host that already said no.
    getFetchRefusalReason(url) {
        const gate = this._fetchPoliteness;
        return gate && typeof gate.refusalReasonFor === 'function' ? gate.refusalReasonFor(url) : '';
    }

    extractHttpStatusCodeFromError(error) {
        const message = error && typeof error.message === 'string' ? error.message : '';
        const match = message.match(/HTTP\s+(\d{3})/i);
        if (!match) {
            return null;
        }
        const statusCode = Number(match[1]);
        return Number.isFinite(statusCode) ? statusCode : null;
    }


    // Longest-side cap decision for the Node image fetch below: returns the
    // target {width, height} when the image exceeds maxDimension, null when it
    // already fits (or the inputs are unusable — fail open, no resize). Pure
    // math, extracted so the downscale decision is unit-testable without
    // sharp or network. Mirrors ScriptableAdapter.fetchImageAsBase64Once's
    // inline DrawContext math exactly.
    // Stamp the true pre-downscale size onto an optional out-param. Silent and
    // harmless when no object was passed or the probe produced nothing usable —
    // the caller then falls back to measuring the bytes, exactly as before.
    static recordOriginalImageDimensions(imageMeta, width, height) {
        if (!imageMeta || typeof imageMeta !== 'object') return;
        const w = Number(width);
        const h = Number(height);
        if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return;
        imageMeta.originalWidth = Math.round(w);
        imageMeta.originalHeight = Math.round(h);
    }

    static getDownscaledImageDimensions(width, height, maxDimension) {
        const w = Number(width);
        const h = Number(height);
        const max = Number(maxDimension);
        if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
        if (!Number.isFinite(max) || max <= 0) return null;
        if (Math.max(w, h) <= max) return null;
        const scale = max / Math.max(w, h);
        return {
            width: Math.max(1, Math.round(w * scale)),
            height: Math.max(1, Math.round(h * scale))
        };
    }

    // Resolve the platform's image-resize capability ONCE per adapter:
    //   - sharp: the resize library the repo already ships for its image
    //     tooling (tools/download-images.js) — present wherever npm install
    //     ran (CI, tools environments);
    //   - macOS sips: the Mac scheduler runs WITHOUT node_modules, and
    //     /usr/bin/sips is part of the OS — the same system-binary precedent
    //     as tools/run-once.js calling /usr/bin/brctl;
    //   - none: announced LOUDLY once; callers keep the pre-fix full-size
    //     behavior, and the parser's overflow warnings make every skipped
    //     downscale visible per image.
    getImageResizeCapability() {
        if (this._imageResizeCapability !== undefined) return this._imageResizeCapability;
        let capability = null;
        try {
            capability = { kind: 'sharp', sharp: require('sharp') };
        } catch (_) {
            try {
                if (typeof process !== 'undefined' && process.platform === 'darwin'
                    && this.fs && this.path && this.fs.existsSync('/usr/bin/sips')) {
                    capability = { kind: 'sips' };
                }
            } catch (ignored) {}
        }
        if (!capability) {
            console.warn(`🌐 Web: No image-resize capability on this platform (sharp not installed, sips unavailable) — OCR images will be sent full-size and oversized ones may overflow the vision model context`);
        }
        this._imageResizeCapability = capability;
        return capability;
    }

    // Vision-model image tokens scale with pixel count, not file size —
    // oversized payloads overflow the model context and come back as 0 tokens
    // with finish_reason "length" (run 20260815-102447: six og-image-vet
    // passes silently decided nothing this way). ScriptableAdapter has capped
    // the longest side at 1024 via DrawContext all along; this is the Node
    // twin. Every failure path is LOUD and falls back to the original bytes:
    // behavior degrades to exactly the pre-fix payload, never silently to
    // something else. JPEG re-encode matches ScriptableAdapter
    // (Data.fromJPEG): the downscaled rendition only ever feeds the vision
    // model, never the stored event image URL.
    // `imageMeta` (optional out-param, same convention as callAiGenerate's
    // diagnostics) receives the PRE-downscale pixel size. Callers measure the
    // bytes this returns, which are the shrunken rendition — without this the
    // real shape is lost and every OCR'd image records as <=maxDimension wide.
    async downscaleImageBufferForOcr(buffer, maxDimension, url, imageMeta = null) {
        if (!Number.isFinite(Number(maxDimension)) || Number(maxDimension) <= 0) return buffer;
        const capability = this.getImageResizeCapability();
        if (!capability) return buffer;
        try {
            if (capability.kind === 'sharp') {
                const image = capability.sharp(buffer);
                const metadata = await image.metadata();
                WebAdapter.recordOriginalImageDimensions(imageMeta, metadata.width, metadata.height);
                const target = WebAdapter.getDownscaledImageDimensions(metadata.width, metadata.height, maxDimension);
                if (!target) return buffer;
                const resized = await image.resize(target.width, target.height).jpeg({ quality: 85 }).toBuffer();
                console.log(`🌐 Web: Downscaled image ${metadata.width}x${metadata.height} → ${target.width}x${target.height} for OCR: ${url}`);
                return resized;
            }
            return await this.downscaleImageBufferWithSips(buffer, maxDimension, url, imageMeta);
        } catch (error) {
            console.warn(`🌐 Web: Image downscale failed for ${url} (${error.message}) — sending full-size image; oversized images may overflow the vision model context`);
            return buffer;
        }
    }

    // sips leg of downscaleImageBufferForOcr: probe dimensions, decide with
    // the same helper as the sharp leg (byte-identical passthrough when the
    // image already fits), then resample the longest side and re-encode JPEG.
    // Errors propagate to the caller's LOUD fallback.
    async downscaleImageBufferWithSips(buffer, maxDimension, url, imageMeta = null) {
        const os = require('os');
        const { execFile } = require('child_process');
        const tmpDir = this.fs.mkdtempSync(this.path.join(os.tmpdir(), 'chunky-ocr-resize-'));
        const inPath = this.path.join(tmpDir, 'image-in');
        const outPath = this.path.join(tmpDir, 'image-out.jpg');
        const runSips = (args) => new Promise((resolve, reject) => {
            execFile('/usr/bin/sips', args, { timeout: 30000 }, (error, stdout) => {
                if (error) reject(error);
                else resolve(String(stdout || ''));
            });
        });
        try {
            await this.fs.promises.writeFile(inPath, buffer);
            const probe = await runSips(['-g', 'pixelWidth', '-g', 'pixelHeight', inPath]);
            const width = Number((probe.match(/pixelWidth:\s*(\d+)/) || [])[1]);
            const height = Number((probe.match(/pixelHeight:\s*(\d+)/) || [])[1]);
            WebAdapter.recordOriginalImageDimensions(imageMeta, width, height);
            const target = WebAdapter.getDownscaledImageDimensions(width, height, maxDimension);
            if (!target) return buffer;
            await runSips(['-Z', String(Number(maxDimension)), '-s', 'format', 'jpeg', '-s', 'formatOptions', '85', inPath, '--out', outPath]);
            const resized = await this.fs.promises.readFile(outPath);
            console.log(`🌐 Web: Downscaled image ${width}x${height} → ${target.width}x${target.height} for OCR: ${url}`);
            return resized;
        } finally {
            try { this.fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
        }
    }

    // Default maxDimension of 1024 matches ScriptableAdapter.fetchImageAsBase64:
    // full-size first attempts reliably overflowed the vision model's context
    // (0 tokens, finish_reason "length") on Node because this adapter used to
    // ignore the cap entirely — including the overflow retry's explicit 768px
    // request, which therefore returned identical bytes and was skipped.
    async fetchImageAsBase64(url, timeoutSeconds = 30, maxDimension = 1024, imageMeta = null) {
        // A picture download is a request too, and it does not pass
        // fetchData: the never-requested hosts (the social networks and
        // their picture hosts) are refused here as well, whoever asks.
        const neverReason = this.getNeverRequestReason(url);
        if (neverReason) throw this.buildNeverRequestRefusal(`Failed to fetch image as base64: ${neverReason}`, url);
        if (this.isNode) {
            try {
                let bytes;
                if (this.isSharedInboxUrl(url)) {
                    bytes = await this.readSharedInboxImage(url);
                    if (!bytes) throw new Error(`not an inbox file address`);
                } else {
                    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutSeconds * 1000) });
                    if (!response.ok) throw new Error(`HTTP ${response.status}`);
                    bytes = Buffer.from(await response.arrayBuffer());
                }
                const payload = await this.downscaleImageBufferForOcr(bytes, maxDimension, url, imageMeta);
                return payload.toString('base64');
            } catch (error) {
                throw new Error(`Failed to fetch image as base64: ${error.message}`);
            }
        } else {
            try {
                const response = await fetch(url, { signal: AbortSignal.timeout(timeoutSeconds * 1000) });
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const buffer = await response.arrayBuffer();
                let binary = '';
                const bytes = new Uint8Array(buffer);
                for (let i = 0; i < bytes.length; i++) {
                    binary += String.fromCharCode(bytes[i]);
                }
                return btoa(binary);
            } catch (error) {
                throw new Error(`Failed to fetch image as base64: ${error.message}`);
            }
        }
    }

    // Mirror of ScriptableAdapter.throwIfRetryableHttpStatus so the two POST
    // methods keep one contract on both platforms: transient statuses
    // (5xx/429 — SharedCore.isRetryableHttpStatus, the same list
    // isRetryableFailure classifies stamped statuses by) THROW with
    // `error.statusCode` stamped; client rejections (4xx) keep the
    // {ok: false} return shape callers already branch on. If SharedCore is
    // unavailable (browser page without the script tag) the pre-fix
    // {ok: false} return survives unchanged.
    throwIfRetryableHttpStatus(label, url, statusCode, responseText) {
        if (!Number.isFinite(statusCode)) return;
        if (statusCode >= 200 && statusCode < 300) return;
        const core = this.getSharedCoreRef();
        if (!core || typeof core.isRetryableHttpStatus !== 'function') return;
        if (!core.isRetryableHttpStatus(statusCode)) return;
        const error = new Error(`${label} failed: HTTP ${statusCode} from ${url}`);
        error.statusCode = statusCode;
        error.responseText = typeof responseText === 'string' ? responseText : '';
        throw error;
    }

    async postJson(url, payload, options = {}) {
        const timeout = options.timeoutSeconds ? options.timeoutSeconds * 1000 : this.config.timeout;
        let result;
        try {
            const response = await fetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...options.headers
                },
                body: JSON.stringify(payload),
                signal: AbortSignal.timeout(timeout)
            });
            result = {
                ok: response.ok,
                status: response.status,
                text: await response.text()
            };
        } catch (error) {
            throw new Error(`POST request failed: ${error.message}`);
        }
        this.throwIfRetryableHttpStatus('POST request', url, result.status, result.text);
        return result;
    }

    // Node-side mirror of ScriptableAdapter.postForm: form-encoded POST (the
    // shape WordPress admin-ajax endpoints expect) with the same optional
    // cacheUrl contract — a stable synthetic URL the response is remembered
    // as in the page cache (POSTs can never ride fetchData's GET-only cache).
    async postForm(url, body, options = {}) {
        const pageCacheConfig = this.getPageCacheConfig();
        const cacheUrl = typeof options.cacheUrl === 'string' && options.cacheUrl ? options.cacheUrl : null;
        // One read per URL per run reaches the replayed feeds too: a cacheUrl
        // is a stable synthetic name for one response (the MEC month grid),
        // and two configured URLs of one site replay exactly the same months.
        const memoKey = cacheUrl ? `POST ${cacheUrl}` : '';
        const memoized = this.readRunPageMemo(memoKey);
        if (memoized) {
            console.log(`🟢 Node.js: Feed already read this run — no re-read for ${cacheUrl}`);
            return { ok: true, status: memoized.statusCode || 200, text: memoized.html };
        }
        const canUseCache = pageCacheConfig.enabled && cacheUrl !== null;
        if (canUseCache) {
            const cachedPage = await this.readCachedPage(cacheUrl, pageCacheConfig);
            if (cachedPage) {
                this.logPageCacheHit(cacheUrl, cachedPage, pageCacheConfig);
                this.writeRunPageMemo(memoKey, cachedPage);
                return {
                    ok: true,
                    status: cachedPage.statusCode || 200,
                    text: cachedPage.html
                };
            }
        }
        const timeout = options.timeoutSeconds ? options.timeoutSeconds * 1000 : this.config.timeout;
        let result;
        try {
            // A form POST replays a site's own AJAX call against the site —
            // it is paced, budgeted and parked like any page request.
            result = await this.runPolitely(url, options, async () => {
                const response = await fetch(url, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                        'User-Agent': this.config.userAgent,
                        // The run's cookie session (an age gate confirmed earlier)
                        // covers the site's AJAX feeds too.
                        ...(this.getRunSessionCookieHeader(url) ? { Cookie: this.getRunSessionCookieHeader(url) } : {}),
                        ...options.headers
                    },
                    body: String(body == null ? '' : body),
                    signal: AbortSignal.timeout(timeout)
                });
                if (response.status === 429 || response.status === 403) {
                    const failure = new Error(`HTTP ${response.status}: ${response.statusText}`);
                    failure.statusCode = response.status;
                    failure.retryAfter = response.headers.get('retry-after') || '';
                    throw failure;
                }
                return { ok: response.ok, status: response.status, text: await response.text() };
            });
        } catch (error) {
            if (error && error.politeness) throw error;
            if (error && (error.statusCode === 429 || error.statusCode === 403)) {
                // Parked by the gate: report the refusal in the shape callers
                // branch on, never the retryable throw below.
                return { ok: false, status: error.statusCode, text: '' };
            }
            throw new Error(`Form POST request failed: ${error.message}`);
        }
        // Same transient-status contract as postJson: 5xx/429 throw with the
        // status stamped, everything else keeps the {ok:false} shape.
        this.throwIfRetryableHttpStatus('Form POST request', url, result.status, result.text);
        // options.isCacheableResponse: an answer the caller calls a refusal (a
        // 200 that says "nonce expired") is returned but never remembered.
        const worthKeeping = typeof options.isCacheableResponse !== 'function' || options.isCacheableResponse({ text: result.text, html: result.text }) !== false;
        if (result.ok && worthKeeping && typeof result.text === 'string' && result.text.length > 0) {
            if (canUseCache) {
                await this.writeCachedPage(
                    cacheUrl,
                    { html: result.text, url: cacheUrl, statusCode: result.status, headers: {} },
                    pageCacheConfig
                );
            }
            this.writeRunPageMemo(memoKey, { html: result.text, url: cacheUrl, statusCode: result.status });
        }
        return result;
    }

async saveFailureNote(url, error, metadata = {}) {
        if (metadata && metadata.retryable === true) {
            return false;
        }
        if (!this.isNode || !this.fs || !this.path || !this.pageStorageDir) {
            return false;
        }

        const { hostDir, fileName, normalizedUrl } = this.getPageCachePathParts(url);
        const cacheDir = this.path.join(this.pageStorageDir, hostDir);
        const cachePath = this.path.join(cacheDir, fileName);
        const statusCode = Number.isFinite(metadata.statusCode)
            ? metadata.statusCode
            : this.extractHttpStatusCodeFromError(error);
        const payload = {
            url: normalizedUrl,
            fetchedAt: new Date().toISOString(),
            statusCode: Number.isFinite(statusCode) ? statusCode : null,
            headers: {},
            fetchState: 'failed',
            failure: {
                nonRetryable: true,
                context: metadata.context || 'crawl',
                error: error && error.message ? error.message : 'Unknown error'
            }
        };

        await this.fs.promises.mkdir(cacheDir, { recursive: true });
        await this.writeFileAtomicallyNode(cachePath, JSON.stringify(payload, null, 2));
        console.log(`🌐 Web: 📝 Saved non-retryable failure cache entry to ${cachePath}`);
        return true;
    }

    // Configuration Loading
    async loadConfiguration() {
        try {
            let config;
            let cities;
            
            // Check if we're in Node.js environment
            if (typeof window === 'undefined' && typeof require !== 'undefined') {
                // Node.js environment - use require to load JS module
                const configPath = require('path').join(__dirname, '..', 'scraper-input.js');
                delete require.cache[require.resolve(configPath)]; // Clear cache for fresh load
                config = require(configPath);
                
                const citiesPath = require('path').join(__dirname, '..', 'scraper-cities.js');
                delete require.cache[require.resolve(citiesPath)]; // Clear cache for fresh load
                cities = require(citiesPath);

                const barsPath = require('path').join(__dirname, '..', 'scraper-bars.js');
                if (require('fs').existsSync(barsPath)) {
                    delete require.cache[require.resolve(barsPath)]; // Clear cache for fresh load
                    config.bars = require(barsPath);
                } else {
                    config.bars = {};
                }

                const promotersPath = require('path').join(__dirname, '..', 'scraper-promoters.js');
                if (require('fs').existsSync(promotersPath)) {
                    delete require.cache[require.resolve(promotersPath)]; // Clear cache for fresh load
                    config.promoters = require(promotersPath);
                } else {
                    config.promoters = [];
                }

                // Curated festival dataset ships as pure JSON (data/festivals.json,
                // the same file chunky.dad serves) — no generated module needed.
                // Fail-soft: a missing/unparseable file means no festival
                // awareness, never a failed run.
                const festivalsPath = require('path').join(__dirname, '..', '..', 'data', 'festivals.json');
                config.festivals = [];
                if (require('fs').existsSync(festivalsPath)) {
                    try {
                        const festivalsRaw = JSON.parse(require('fs').readFileSync(festivalsPath, 'utf8'));
                        if (festivalsRaw && Array.isArray(festivalsRaw.festivals)) {
                            config.festivals = festivalsRaw.festivals;
                        }
                    } catch (e) {
                        config.festivals = [];
                    }
                }
            } else {
                // Browser environment - use pre-loaded globals if available (loaded via script tags),
                // otherwise fall back to fetching (only works when page is served from scripts/ directory)
                if (typeof window.scraperConfig !== 'undefined') {
                    config = window.scraperConfig;
                } else {
                    const response = await fetch('./scraper-input.js');
                    
                    if (!response.ok) {
                        throw new Error(`Configuration file not found: ${response.status} ${response.statusText}`);
                    }
                    
                    const configText = await response.text();
                    
                    if (!configText || configText.trim().length === 0) {
                        throw new Error('Configuration file is empty');
                    }
                    
                    // Execute the JS file to get the configuration
                    eval(configText);
                    config = window.scraperConfig;
                }
                
                if (typeof window.scraperCities !== 'undefined') {
                    cities = window.scraperCities;
                } else {
                    const citiesResponse = await fetch('./scraper-cities.js');
                    
                    if (!citiesResponse.ok) {
                        throw new Error(`City configuration file not found: ${citiesResponse.status} ${citiesResponse.statusText}`);
                    }
                    
                    const citiesText = await citiesResponse.text();
                    
                    if (!citiesText || citiesText.trim().length === 0) {
                        throw new Error('City configuration file is empty');
                    }
                    
                    eval(citiesText);
                    cities = window.scraperCities;
                }

                if (typeof window.scraperBars !== 'undefined') {
                    config.bars = window.scraperBars;
                } else {
                    try {
                        const barsResponse = await fetch('./scraper-bars.js');
                        if (barsResponse.ok) {
                            const barsText = await barsResponse.text();
                            if (barsText && barsText.trim().length > 0) {
                                eval(barsText);
                                config.bars = window.scraperBars || {};
                            } else {
                                config.bars = {};
                            }
                        } else {
                            config.bars = {};
                        }
                    } catch (e) {
                        config.bars = {};
                    }
                }

                if (typeof window.scraperPromoters !== 'undefined') {
                    config.promoters = window.scraperPromoters;
                } else {
                    try {
                        const promotersResponse = await fetch('./scraper-promoters.js');
                        if (promotersResponse.ok) {
                            const promotersText = await promotersResponse.text();
                            if (promotersText && promotersText.trim().length > 0) {
                                eval(promotersText);
                                config.promoters = window.scraperPromoters || [];
                            } else {
                                config.promoters = [];
                            }
                        } else {
                            config.promoters = [];
                        }
                    } catch (e) {
                        config.promoters = [];
                    }
                }

                // Curated festival dataset (browser): fetched relative to the
                // scripts/ directory the page is served from. Fail-soft like
                // bars/promoters — no festivals means no festival awareness.
                config.festivals = [];
                try {
                    const festivalsResponse = await fetch('../data/festivals.json');
                    if (festivalsResponse.ok) {
                        const festivalsRaw = await festivalsResponse.json();
                        if (festivalsRaw && Array.isArray(festivalsRaw.festivals)) {
                            config.festivals = festivalsRaw.festivals;
                        }
                    }
                } catch (e) {
                    config.festivals = [];
                }
            }

            // Validate configuration structure
            if (!config.parsers || !Array.isArray(config.parsers)) {
                throw new Error('Configuration missing parsers array');
            }
            
            if (!cities || typeof cities !== 'object') {
                throw new Error('Configuration missing cities data');
            }
            
            config.cities = cities;
            
            return config;
            
        } catch (error) {
            console.log(`🌐 Web: ✗ Failed to load configuration: ${error.message}`);
            throw new Error(`Configuration loading failed: ${error.message}`);
        }
    }

    // Calendar Integration (Web version - display only, no actual calendar writes)
    async addToCalendar(events, parserConfig) {
        if (!events || events.length === 0) {

            return 0;
        }

        try {
            // In web environment, we can't actually write to calendar
            // Instead, we could generate .ics files or display the events
            this.displayCalendarEvents(events, parserConfig);
            
            // Return the count as if we added them (for consistency with Scriptable)
            return events.length;
            
        } catch (error) {
            console.log(`🌐 Web: ✗ Calendar display error: ${error.message}`);
            throw new Error(`Calendar display failed: ${error.message}`);
        }
    }

    displayCalendarEvents(events, parserConfig) {
        console.log(`🌐 Web: Calendar Events for ${parserConfig.name}:`);
        
        // Show summary for large batches, details for small batches
        if (events.length > 5) {
            console.log(`📅 Summary: ${events.length} events found`);
            const venues = [...new Set(events.map(e => e.venue).filter(Boolean))];
            if (venues.length > 0) {
                console.log(`📍 Venues: ${venues.slice(0, 3).join(', ')}${venues.length > 3 ? ` + ${venues.length - 3} more` : ''}`);
            }
            const dateRange = events.length > 1 ? 
                `${events[0].startDate} to ${events[events.length - 1].startDate}` : 
                events[0].startDate;
            console.log(`📅 Date range: ${dateRange}`);
            console.log('   ---');
        } else {
            events.forEach((event, index) => {
                console.log(`📅 Event ${index + 1}:`);
                console.log(`   Title: ${event.title}`);
                console.log(`   Date: ${event.startDate}`);
                console.log(`   Venue: ${event.venue || 'N/A'}`);
                console.log(`   URL: ${event.website || event.url || 'N/A'}`);
                // Additive line: report-only sanity flags stamped by
                // SharedCore.getEventSanityFlags (absent → nothing printed).
                if (Array.isArray(event._sanityFlags) && event._sanityFlags.length > 0) {
                    console.log(`   ⚠️ Sanity: ${event._sanityFlags.map(flag => flag.code).join(', ')}`);
                }
                console.log('   ---');
            });
        }
    }

    // Generate downloadable .ics file for calendar import
    generateICSFile(events, filename = 'bear-events.ics') {
        const icsContent = this.eventsToICS(events);
        const blob = new Blob([icsContent], { type: 'text/calendar' });
        const url = URL.createObjectURL(blob);
        
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }

    eventsToICS(events) {
        const lines = [
            'BEGIN:VCALENDAR',
            'VERSION:2.0',
            'PRODID:-//Chunky Dad//Bear Event Scraper//EN'
        ];
        
        events.forEach(event => {
            const startDate = new Date(event.startDate).toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
            const endDate = event.endDate ? 
                new Date(event.endDate).toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z' :
                startDate;
            
            lines.push(
                'BEGIN:VEVENT',
                `DTSTART:${startDate}`,
                `DTEND:${endDate}`,
                `SUMMARY:${event.title}`,
                `DESCRIPTION:${event.description || ''}`,
                `LOCATION:${event.venue || ''}`,
                (event.website || event.url) ? `URL:${event.website || event.url}` : '',
                `UID:${event.title}-${startDate}@chunkydad.com`,
                'END:VEVENT'
            );
        });
        
        lines.push('END:VCALENDAR');
        return lines.filter(line => line).join('\r\n');
    }

    // SharedCore class reference: browser runs load it as a script-tag global;
    // Node runs require it lazily (never at module load, so browser bundling
    // of this file stays require-free on the hot path).
    getSharedCoreRef() {
        if (typeof SharedCore !== 'undefined') return SharedCore;
        if (this.isNode && typeof require !== 'undefined') {
            try {
                return require('../shared-core').SharedCore;
            } catch (error) {
                console.log(`🖥️ WebAdapter: SharedCore unavailable: ${error.message}`);
                return null;
            }
        }
        return null;
    }

    // Fetch + parse the published calendar ICS for one city
    // (https://chunky.dad/data/calendars/<cityKey>.ics, refreshed ~2-hourly).
    // Mirrors ScriptableAdapter.getPublishedRecurringUids' fetch/cache shape:
    // per-run memo + the Node page cache with a short TTL (0.25 days). Returns
    // { records, fetchedAt } or null on any failure (callers degrade to NEW,
    // with one warn per city per run).
    async getPublishedCalendarEvents(cityKey) {
        const key = String(cityKey || '').trim();
        if (!key) return null;
        if (!this._publishedCalendarByCity) this._publishedCalendarByCity = {};
        if (Object.prototype.hasOwnProperty.call(this._publishedCalendarByCity, key)) {
            return this._publishedCalendarByCity[key];
        }
        if (!this._publishedCalendarSnapshots) this._publishedCalendarSnapshots = {};
        let entry = null;
        // Why the calendar could not be read, when it could not (see
        // SharedCore.describeCalendarReadHealth): 'missing' is a city with
        // no published file yet, 'outage' is nothing answering, 'unreadable'
        // anything else.
        let unavailableReason = 'unreadable';
        // A city with no configured calendar ("unknown", the bucket events
        // with no resolvable city land in) has no published file and never
        // will: nothing is ever written there. It is 'missing' by
        // definition, without a request. Asking for it anyway is how one
        // HTTP 503 from the site on unknown.ics discarded a whole 28-minute
        // run (2026-11-10: "1 saved calendar(s) could not be read (unknown)").
        const core = this.getSharedCoreRef();
        const configuredCities = this.cities && typeof this.cities === 'object' ? this.cities : {};
        if (Object.keys(configuredCities).length > 0
            && !(configuredCities[key] && configuredCities[key].calendar)) {
            this._publishedCalendarSnapshots[key] = { status: 'unavailable', fetchedAt: null, reason: 'missing' };
            this._publishedCalendarByCity[key] = null;
            return null;
        }
        // A real city's calendar gets one more try when the site ANSWERED
        // with a "try again" status (SharedCore.isRetryableHttpStatus): a
        // deploy in progress answers 503 for a few seconds, and a run that
        // cannot read a calendar is thrown away (no partial runs). Nothing
        // answering at all is an outage and is not asked twice.
        const attempts = 2;
        for (let attempt = 1; attempt <= attempts && !entry; attempt++) {
            let retryableStatus = false;
            try {
                const url = `https://chunky.dad/data/calendars/${encodeURIComponent(key)}.ics`;
                const icsCacheConfig = {
                    enabled: this.getPageCacheConfig().enabled,
                    ttlDays: 0.25
                };
                let body = null;
                let fetchedAt = null;
                const cached = await this.readCachedPage(url, icsCacheConfig);
                if (cached && typeof cached.html === 'string') {
                    body = cached.html;
                    fetchedAt = cached.fetchedAt ||
                        (Number.isFinite(cached.modifiedAtMs) ? new Date(cached.modifiedAtMs).toISOString() : null);
                } else {
                    const responseData = await this.fetchData(url, {
                        headers: { Accept: 'text/calendar' },
                        isCacheableResponse: () => false
                    });
                    if (responseData && typeof responseData.html === 'string') {
                        body = responseData.html;
                        fetchedAt = new Date().toISOString();
                        await this.writeCachedPage(url, responseData, icsCacheConfig);
                    }
                }
                const records = (body && core) ? core.parsePublishedCalendarIcs(body) : null;
                if (Array.isArray(records)) {
                    entry = { records, fetchedAt };
                }
            } catch (error) {
                entry = null;
                const message = error && typeof error.message === 'string' ? error.message : '';
                const named = message.match(/HTTP\s+(\d{3})/i);
                const statusCode = error && Number.isFinite(error.statusCode) ? error.statusCode : (named ? Number(named[1]) : null);
                unavailableReason = 'unreadable';
                if (statusCode === 404 || statusCode === 410) unavailableReason = 'missing';
                else if (statusCode === null && ((core && typeof core.isTransportFailureMessage === 'function' && core.isTransportFailureMessage(message))
                    || /parked for this run \(no answer/i.test(message))) unavailableReason = 'outage';
                retryableStatus = statusCode !== null && Boolean(core && typeof core.isRetryableHttpStatus === 'function' && core.isRetryableHttpStatus(statusCode));
                if (retryableStatus && attempt < attempts) {
                    const waitMs = Number.isFinite(this.calendarReadRetryDelayMs) ? this.calendarReadRetryDelayMs : 8000;
                    console.log(`🖥️ WebAdapter: published calendar for ${key} answered HTTP ${statusCode} — asking once more in ${Math.round(waitMs / 1000)}s`);
                    if (waitMs > 0) await new Promise(resolve => setTimeout(resolve, waitMs));
                }
            }
            if (!retryableStatus) break;
        }
        if (entry) {
            this._publishedCalendarSnapshots[key] = { status: 'ok', fetchedAt: entry.fetchedAt };
        } else {
            console.warn(unavailableReason === 'missing'
                ? `🖥️ WebAdapter: no published calendar for ${key} yet — its events are analysed as new`
                : `🖥️ WebAdapter: published calendar unavailable for ${key} (${unavailableReason}) — merge analysis degraded to NEW`);
            this._publishedCalendarSnapshots[key] = { status: 'unavailable', fetchedAt: null, reason: unavailableReason };
        }
        this._publishedCalendarByCity[key] = entry;
        return entry;
    }

    // The phone's own calendar snapshot for a city
    // (<sharedRoot>/calendar-snapshot/<cityKey>.json, written by
    // ScriptableAdapter.writeCalendarSnapshots after every phone run and
    // execution): occurrences already expanded by EventKit, in the shape
    // getExistingEvents returns. Preferred over the published ICS whenever
    // it exists and is recent (the published copy comes from Google's public
    // feed, which lags hours behind the calendar). null when absent, stale
    // or unreadable. Memoized per run.
    // When the phone last wrote to a calendar, from its own written ledger
    // (written-ledger.json, phone-owned, Mac read-only). NaN when there is
    // no ledger or it cannot be read — the snapshot rule then falls back to
    // age alone, exactly as before.
    getPhoneLastWriteMs() {
        if (this._phoneLastWriteMs !== undefined) return this._phoneLastWriteMs;
        let latest = NaN;
        try {
            if (this.sharedStorageRoot && this.fs && this.path) {
                const filePath = this.path.join(this.sharedStorageRoot, 'written-ledger.json');
                if (this.fs.existsSync(filePath)) {
                    const parsed = JSON.parse(this.fs.readFileSync(filePath, 'utf8'));
                    const entries = parsed && parsed.entries && typeof parsed.entries === 'object' ? Object.values(parsed.entries) : [];
                    for (const entry of entries) {
                        const ms = Date.parse(entry && entry.executedAt);
                        if (Number.isFinite(ms) && !(ms <= latest)) latest = ms;
                    }
                }
            }
        } catch (error) {
            console.log(`🖥️ WebAdapter: written ledger unreadable (${error.message}) — snapshot freshness judged by age alone`);
            latest = NaN;
        }
        this._phoneLastWriteMs = latest;
        return latest;
    }

    async getPhoneCalendarSnapshot(cityKey) {
        const key = String(cityKey || '').trim();
        if (!key || !this.sharedStorageRoot || !this.fs || !this.path) return null;
        if (!this._phoneCalendarSnapshotByCity) this._phoneCalendarSnapshotByCity = {};
        if (Object.prototype.hasOwnProperty.call(this._phoneCalendarSnapshotByCity, key)) {
            return this._phoneCalendarSnapshotByCity[key];
        }
        let snapshot = null;
        try {
            const filePath = this.path.join(this.sharedStorageRoot, 'calendar-snapshot', `${key}.json`);
            if (this.fs.existsSync(filePath)) {
                const parsed = JSON.parse(this.fs.readFileSync(filePath, 'utf8'));
                const capturedMs = Date.parse(parsed && parsed.capturedAt);
                const maxAgeMs = 7 * 24 * 60 * 60 * 1000;
                // A snapshot OLDER than the phone's last write is not the
                // calendar any more. The phone snapshots right after it
                // writes; when that step does not finish (2026-09-27: the
                // app died after 36 creates), the last good snapshot keeps
                // being preferred for up to a week and everything written
                // since comes back as "new". The written ledger is the
                // phone's own record of when it last wrote.
                const lastWriteMs = this.getPhoneLastWriteMs();
                if (parsed && Array.isArray(parsed.events) && Number.isFinite(capturedMs)
                    && Number.isFinite(lastWriteMs) && lastWriteMs > capturedMs + PHONE_SNAPSHOT_WRITE_SLACK_MS) {
                    console.log(`🖥️ WebAdapter: phone calendar snapshot for ${key} (${parsed.capturedAt}) is older than the phone's last write (${new Date(lastWriteMs).toISOString()}) — ignored, published copy used`);
                } else if (parsed && Array.isArray(parsed.events) && Number.isFinite(capturedMs)
                    && Date.now() - capturedMs <= maxAgeMs) {
                    const coerce = (value) => {
                        const parsedDate = value ? new Date(value) : null;
                        return parsedDate && !isNaN(parsedDate.getTime()) ? parsedDate : null;
                    };
                    const events = parsed.events
                        .map((event) => ({
                            identifier: String((event && event.identifier) || ''),
                            title: String((event && event.title) || ''),
                            startDate: coerce(event && event.startDate),
                            endDate: coerce(event && event.endDate),
                            location: String((event && event.location) || ''),
                            notes: String((event && event.notes) || ''),
                            url: String((event && event.url) || ''),
                            isAllDay: Boolean(event && event.isAllDay),
                            // The days an all-day record covers, as the
                            // phone read them (SharedCore.getStoredAllDayDays).
                            ...(event && event.isAllDay && typeof event.allDayStartDay === 'string'
                                ? { allDayStartDay: event.allDayStartDay, allDayEndDay: typeof event.allDayEndDay === 'string' ? event.allDayEndDay : event.allDayStartDay }
                                : {})
                        }))
                        .filter((event) => event.startDate);
                    snapshot = {
                        events,
                        capturedAt: new Date(capturedMs).toISOString(),
                        windowStart: coerce(parsed.windowStart),
                        windowEnd: coerce(parsed.windowEnd),
                        calendarName: String(parsed.calendarName || '')
                    };
                    console.log(`🖥️ WebAdapter: phone calendar snapshot for ${key} — ${events.length} occurrence(s) captured ${snapshot.capturedAt} — used as the existing-events baseline over the published copy`);
                } else if (parsed && Number.isFinite(capturedMs)) {
                    console.log(`🖥️ WebAdapter: phone calendar snapshot for ${key} is older than 7 days (${parsed.capturedAt}) — ignored, published copy used`);
                }
            }
        } catch (error) {
            console.log(`🖥️ WebAdapter: phone calendar snapshot for ${key} unreadable (${error.message}) — published copy used`);
            snapshot = null;
        }
        this._phoneCalendarSnapshotByCity[key] = snapshot;
        return snapshot;
    }

    // Get existing events for a specific event (called by shared-core for
    // analysis). Node/Mac runs have no EventKit, so the published per-city
    // calendar ICS is the existing-events source: fetch + parse the event's
    // city file, expand recurring series into the same search window the
    // Scriptable adapter uses, and return plain event objects in the shape
    // the merge machinery consumes. Read-only by design — this adapter never
    // gains executeCalendarActions, so no write path exists.
    async getExistingEvents(event) {
        try {
            const city = event.city || 'default';

            const coerceDate = (value) => {
                if (!value) return null;
                if (value instanceof Date) {
                    return isNaN(value.getTime()) ? null : value;
                }
                const parsed = new Date(value);
                return isNaN(parsed.getTime()) ? null : parsed;
            };

            const identifierRaw = event && (event.identifier || event.id)
                ? String(event.identifier || event.id).trim()
                : '';
            const hasIdentifier = Boolean(identifierRaw);

            const startDate = coerceDate(event.startDate);
            const endDate = coerceDate(event.endDate || event.startDate);
            const searchStartDate = coerceDate(event.searchStartDate);
            const searchEndDate = coerceDate(event.searchEndDate);
            const dateCandidates = hasIdentifier
                ? [searchStartDate, searchEndDate].filter(Boolean)
                : [startDate, endDate].filter(Boolean);

            if (dateCandidates.length === 0) {
                return [];
            }

            // Same window math as ScriptableAdapter.getExistingEvents: one
            // day-aligned window around the event dates (expanded only when
            // the parser configures calendarSearchRangeDays) for scraper
            // events; per-date windows of ±rangeDays for identifier edits.
            const configuredRangeDays = Number(event._parserConfig?.calendarSearchRangeDays || 0);
            const rangeDays = Number.isFinite(configuredRangeDays) && configuredRangeDays > 0
                ? configuredRangeDays
                : 2;
            const buildWindow = (date, days) => {
                const start = new Date(date);
                start.setHours(0, 0, 0, 0);
                start.setDate(start.getDate() - days);
                const end = new Date(date);
                end.setHours(23, 59, 59, 999);
                end.setDate(end.getDate() + days);
                return { start, end };
            };

            const windows = [];
            if (!hasIdentifier) {
                const earliestTime = Math.min(...dateCandidates.map((date) => date.getTime()));
                const latestTime = Math.max(...dateCandidates.map((date) => date.getTime()));
                const searchStart = new Date(earliestTime);
                searchStart.setHours(0, 0, 0, 0);
                const searchEnd = new Date(latestTime);
                searchEnd.setHours(23, 59, 59, 999);
                if (Number.isFinite(configuredRangeDays) && configuredRangeDays > 0) {
                    searchStart.setDate(searchStart.getDate() - configuredRangeDays);
                    searchEnd.setDate(searchEnd.getDate() + configuredRangeDays);
                }
                windows.push({ start: searchStart, end: searchEnd });
            } else {
                const windowKeys = new Set();
                dateCandidates.forEach((date) => {
                    const windowKey = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
                    if (windowKeys.has(windowKey)) return;
                    windowKeys.add(windowKey);
                    windows.push(buildWindow(date, rangeDays));
                });
            }
            if (windows.length === 0) {
                return [];
            }

            const core = this.getSharedCoreRef();
            if (!core) {
                return [];
            }
            const overallStart = new Date(Math.min(...windows.map((w) => w.start.getTime())));
            const overallEnd = new Date(Math.max(...windows.map((w) => w.end.getTime())));

            // The phone's own snapshot first — when it exists, is recent and
            // its window covers this search, it IS the calendar.
            const phoneSnapshot = await this.getPhoneCalendarSnapshot(city);
            const snapshotCovers = Boolean(phoneSnapshot && phoneSnapshot.windowStart && phoneSnapshot.windowEnd
                && phoneSnapshot.windowStart.getTime() <= overallStart.getTime()
                && phoneSnapshot.windowEnd.getTime() >= overallEnd.getTime());
            let expansion;
            let published = null;
            if (snapshotCovers) {
                if (!this._publishedCalendarSnapshots) this._publishedCalendarSnapshots = {};
                this._publishedCalendarSnapshots[city] = { status: 'ok', fetchedAt: phoneSnapshot.capturedAt, source: 'phone' };
                expansion = { events: phoneSnapshot.events, unsupportedRrules: [] };
            } else {
                if (phoneSnapshot) {
                    console.log(`🖥️ WebAdapter: phone calendar snapshot for ${city} does not cover ${overallStart.toISOString().slice(0, 10)} → ${overallEnd.toISOString().slice(0, 10)} — published copy used for this search`);
                }
                published = await this.getPublishedCalendarEvents(city);
                if (!published) {
                    return [];
                }
                expansion = core.expandPublishedCalendarEventsInWindow(
                    published.records, overallStart, overallEnd
                );
            }

            // Unsupported RRULE shapes degrade to non-recurring; log once per uid.
            if (!this._unsupportedRruleLoggedUids) this._unsupportedRruleLoggedUids = new Set();
            for (const unsupported of expansion.unsupportedRrules) {
                if (this._unsupportedRruleLoggedUids.has(unsupported.uid)) continue;
                this._unsupportedRruleLoggedUids.add(unsupported.uid);
                console.log(`🖥️ WebAdapter: unsupported RRULE for uid ${unsupported.uid} — treated as non-recurring`);
            }

            const inAnyWindow = (existingEvent) => windows.some((w) => {
                const eventStart = existingEvent.startDate;
                const eventEnd = existingEvent.endDate || existingEvent.startDate;
                return eventStart.getTime() <= w.end.getTime() && eventEnd.getTime() >= w.start.getTime();
            });
            const matched = expansion.events.filter(inAnyWindow);
            console.log(
                `🖥️ WebAdapter: Existing event search city=${city} window=${overallStart.toISOString()} → ${overallEnd.toISOString()} found=${matched.length} (${published ? `published VEVENTs=${published.records.length}` : `phone snapshot occurrences=${expansion.events.length}`})`
            );
            return matched;
        } catch (error) {
            console.log(`🖥️ WebAdapter: ✗ Failed to get existing events: ${error.message}`);
            return [];
        }
    }

    // Node-side mirror of ScriptableAdapter.getWideWindowCalendarEvents (the
    // saved-series lookup's candidate source): expand the published city
    // calendar over the same now-anchored -35d..+70d window the identifier
    // probe uses. Expanded series occurrences carry `recurrence`, which the
    // lookup reads as the candidate's series evidence. Fails open to null.
    async getWideWindowCalendarEvents(event) {
        try {
            const city = (event && event.city) || 'default';
            const published = await this.getPublishedCalendarEvents(city);
            const core = this.getSharedCoreRef();
            if (!published || !core) return null;
            const now = new Date();
            const windowStart = new Date(now.getTime() - 35 * 24 * 60 * 60 * 1000);
            const windowEnd = new Date(now.getTime() + 70 * 24 * 60 * 60 * 1000);
            const expansion = core.expandPublishedCalendarEventsInWindow(
                published.records, windowStart, windowEnd
            );
            return { calendarName: city, events: expansion.events };
        } catch (error) {
            return null;
        }
    }

    // Node-side mirror of ScriptableAdapter.probeRecurringSeries: is this
    // stored record an occurrence of a saved SERIES? Without it the Mac's
    // analysis read a scraped single that landed on a series occurrence as
    // a plain merge ("update the Dec 27 Sunday to 9 PM") while the phone,
    // which has the probe, turns the same record into an override event at
    // execution — the deck promised one write and the phone did another
    // (South Seattle Bear Social, 2026-09-30: the owner's imported weekly
    // series vs the site's themed Sundays). Same two layers as the phone:
    //   1. the identifier's ICS uid is a series VEVENT (RRULE, no
    //      RECURRENCE-ID) in the city's published calendar → true; a uid
    //      the published calendar knows as a single → false;
    //   2. else the phone snapshot holds two or more occurrences carrying
    //      this identifier (SharedCore.resolveSeriesProbeDecision) → true.
    // Cached per identifier; fails open to false.
    async probeRecurringSeries(existingEvent, scrapedEvent = null) {
        try {
            const identifier = existingEvent && existingEvent.identifier ? String(existingEvent.identifier).trim() : '';
            if (!identifier) return false;
            if (!this._seriesProbeCache) this._seriesProbeCache = {};
            if (Object.prototype.hasOwnProperty.call(this._seriesProbeCache, identifier)) return this._seriesProbeCache[identifier];
            // getSharedCoreRef hands back the SharedCore class (its statics).
            const core = this.getSharedCoreRef();
            const city = (scrapedEvent && scrapedEvent.city) || (existingEvent && existingEvent.city) || '';
            const title = (existingEvent && existingEvent.title) || (scrapedEvent && scrapedEvent.title) || 'Unknown';
            let decision = null;
            const uid = core && typeof core.extractIcsUidFromIdentifier === 'function'
                ? core.extractIcsUidFromIdentifier(identifier)
                : null;
            if (uid && city) {
                const records = await this.getPublishedCalendarRecords(city);
                const known = Array.isArray(records) ? records.filter(record => record && record.uid === uid) : [];
                if (known.length > 0) {
                    decision = known.some(record => record.rrule && !record.recurrenceId);
                    if (decision) console.log(`🔁 RECURRING: series confirmed via published calendar ICS for "${title}"`);
                }
            }
            if (decision === null && city) {
                const snapshot = await this.getPhoneCalendarSnapshot(city);
                const occurrences = snapshot && Array.isArray(snapshot.events) ? snapshot.events : [];
                const probe = core && typeof core.resolveSeriesProbeDecision === 'function'
                    ? core.resolveSeriesProbeDecision(occurrences, identifier)
                    : { isSeries: false, instanceCount: 0 };
                if (probe.isSeries) {
                    decision = true;
                    console.log(`🔁 RECURRING: series confirmed via the phone snapshot for "${title}" (${probe.instanceCount} occurrences share its identifier)`);
                }
            }
            this._seriesProbeCache[identifier] = decision === true;
            return this._seriesProbeCache[identifier];
        } catch (error) {
            return false;
        }
    }

    // Node-side mirror of ScriptableAdapter.getPublishedCalendarRecords: the
    // parsed VEVENT records already fetched for getExistingEvents. Null on
    // any failure (callers fail open).
    async getPublishedCalendarRecords(cityKey) {
        try {
            const published = await this.getPublishedCalendarEvents(cityKey || '');
            return published && Array.isArray(published.records) ? published.records : null;
        } catch (error) {
            return null;
        }
    }

    // Display/Logging Adapter Implementation
    async logInfo(message) {
        console.log(`%cℹ️ ${message}`, 'color: #2196F3');
    }

    async logSuccess(message) {
        console.log(`%c✅ ${message}`, 'color: #4CAF50');
    }

    async logWarn(message) {
        console.warn(`%c⚠️ ${message}`, 'color: #FF9800');
    }

    async logError(message) {
        console.error(`%c❌ ${message}`, 'color: #F44336');
    }

    // Results Display - Enhanced with detailed analysis
    async displayResults(results) {
        try {
            // Store results for use in other methods
            this.lastResults = results;
            results.runContext = results.runContext || this.getRunContext();
            // Published-calendar snapshot info (which city ICS files fed the
            // merge analysis, and how fresh each fetch was) rides along in the
            // results so the Mac server header can surface staleness.
            if (this._publishedCalendarSnapshots && Object.keys(this._publishedCalendarSnapshots).length > 0) {
                results.publishedCalendarSnapshots = { ...this._publishedCalendarSnapshots };
            }
            console.log(`Run Type: ${results.runContext.type} (${results.runContext.trigger})`);
            
            // Show enhanced display features in console for debugging
            await this.displayEventAnalysis(results);
            await this.displayParserBreakdown(results);
            
            // Show console summary
            console.log('\n' + '='.repeat(60));
            console.log('%c🐻 BEAR EVENT SCRAPER RESULTS', 'font-size: 16px; font-weight: bold; color: #FF6B35');
            console.log('='.repeat(60));
            
            console.log(`📊 Total Events Found: ${results.totalEvents} (all events from all sources)`);
            console.log(`🐻 Raw Bear Events: ${results.rawBearEvents || 'N/A'} (after bear filtering)`);
            if (results.duplicatesRemoved > 0) {
                console.log(`🔄 Duplicates Removed: ${results.duplicatesRemoved}`);
                console.log(`🐻 Final Bear Events: ${results.bearEvents} (${results.rawBearEvents} - ${results.duplicatesRemoved} dupes)`);
            } else {
                console.log(`🐻 Final Bear Events: ${results.bearEvents} (no duplicates found)`);
            }
            console.log(`📅 Calendar Events: ${results.calendarEvents}${results.calendarEvents === 0 ? ' (dry run/preview mode - no events written)' : ''}`);
            
            // Explain the math breakdown
            if (results.totalEvents > results.bearEvents) {
                const pastEvents = results.totalEvents - (results.rawBearEvents || results.bearEvents);
                if (pastEvents > 0) {
                    console.log(`💡 Math Breakdown: ${results.totalEvents} total → ${pastEvents} past events filtered out → ${results.rawBearEvents || results.bearEvents} future bear events${results.duplicatesRemoved > 0 ? ` → ${results.duplicatesRemoved} duplicates removed → ${results.bearEvents} final` : ''}`);
                }
            }
            
            // Show event actions summary if available
            const allEvents = this.getAllEventsFromResults(results);
            if (allEvents && allEvents.length > 0) {
                const actionsCount = {
                    new: 0, add: 0, merge: 0, conflict: 0, enriched: 0
                };
                
                let hasActions = false;
                allEvents.forEach(event => {
                    if (event._action) {
                        hasActions = true;
                        const action = event._action.toLowerCase();
                        if (actionsCount.hasOwnProperty(action)) {
                            actionsCount[action]++;
                        }
                    }
                });
                
                if (hasActions) {
                    console.log('\n🎯 Event Actions:');
                    Object.entries(actionsCount).forEach(([action, count]) => {
                        if (count > 0) {
                            const actionIcon = {
                                'new': '➕', 'add': '➕', 'merge': '🔄',
                                'conflict': '⚠️', 'enriched': '✨'
                            }[action] || '❓';
                            console.log(`   ${actionIcon} ${action.toUpperCase()}: ${count}`);
                        }
                    });
                }
            }
            
            if (results.errors.length > 0) {
                console.log(`❌ Errors: ${results.errors.length}`);
                results.errors.forEach(error => console.log(`   • ${error}`));
            }
            
            console.log('\n📋 Parser Results:');
            results.parserResults.forEach(result => {
                console.log(`   • ${result.name}: ${result.bearEvents} bear events`);
            });

            // Node-side mirror of the Scriptable results-UI hygiene section:
            // report-only checklist, additive lines only, absent when empty.
            if (Array.isArray(results.calendarHygiene) && results.calendarHygiene.length > 0) {
                console.log(`\n🧹 Calendar hygiene: ${results.calendarHygiene.length} event(s) look superseded by saved series (report-only — deletion stays manual):`);
                results.calendarHygiene.forEach(finding => {
                    if (!finding) return;
                    const series = finding.series || {};
                    const label = finding.kind === 'off-pattern' ? 'off-pattern vs' : 'covered by';
                    const caution = finding.caution ? ` [CAUTION: ${finding.cautionReason}]` : '';
                    console.log(`   • "${finding.title}" ${finding.day || ''} [${finding.calendarName}] — ${label} series "${series.title || ''}" (${series.rrule || '?'}; ${series.instances || 0} instance(s)) — ${finding.reason || ''}${caution}`);
                });
            }

            if (results.discoveredVenueSummary) {
                console.log('\n' + results.discoveredVenueSummary);
            }

            if (results.foreignOrgCrawlSummary) {
                console.log('\n' + results.foreignOrgCrawlSummary);
            }

            // New venue candidates: read-only display on web. Queueing lives
            // in the Scriptable adapter only, and that queue is gathering-only
            // evidence — it never affects scraping behavior.
            if (Array.isArray(results.newVenueCandidates) && results.newVenueCandidates.length > 0) {
                console.log(`\n🆕 New venue candidates (${results.newVenueCandidates.length}) — read-only here (queueing is Scriptable-only):`);
                results.newVenueCandidates.forEach(candidate => {
                    const signals = Array.isArray(candidate.signals) ? candidate.signals.join(', ') : '';
                    const addressSuffix = candidate.address ? ` — ${candidate.address}` : '';
                    console.log(`   • "${candidate.name}" (${candidate.city}) — signals: ${signals}${addressSuffix}`);
                    // Computed evidence lines (SharedCore.buildNewVenueCandidates
                    // attaches candidate.evidence); absent → nothing printed.
                    if (Array.isArray(candidate.evidence)) {
                        candidate.evidence.forEach(line => console.log(`     evidence: ${line}`));
                    }
                });
            }

            // Show summary and recommended actions
            await this.displaySummaryAndActions(results);
            
            console.log('\n' + '='.repeat(60));
            
            // Create results display in DOM if possible
            this.createResultsDisplay(results);
            
            // Offer to download .ics file if events found
            if (results.bearEvents > 0) {
                const allEvents = results.parserResults.flatMap(r => r.events || []);
                console.log('🌐 Web: Events available for .ics download');
                
                // You could automatically trigger download or show a button
                // this.generateICSFile(allEvents);
            }
            
        } catch (error) {
            console.log(`🌐 Web: Error displaying results: ${error.message}`);
        }
    }

    createResultsDisplay(results) {
        try {
            // Skip DOM manipulation in Node.js environment
            if (typeof document === 'undefined') {
                console.log('🟢 Node.js: Skipping DOM results display (not available in Node.js)');
                return;
            }
            
            // Create or update results display in DOM
            let resultsDiv = document.getElementById('scraper-results');
            if (!resultsDiv) {
                resultsDiv = document.createElement('div');
                resultsDiv.id = 'scraper-results';
                resultsDiv.style.cssText = `
                    position: fixed;
                    top: 20px;
                    right: 20px;
                    background: #fff;
                    border: 2px solid #FF6B35;
                    border-radius: 8px;
                    padding: 16px;
                    max-width: 300px;
                    box-shadow: 0 4px 12px rgba(0,0,0,0.15);
                    z-index: 9999;
                    font-family: monospace;
                    font-size: 12px;
                `;
                document.body.appendChild(resultsDiv);
            }
            
            const deduplicationInfo = results.duplicatesRemoved > 0 ? 
                `<div style="font-size: 12px; color: #666;"><strong>Raw Bear Events:</strong> ${results.rawBearEvents} | <strong>Duplicates removed:</strong> ${results.duplicatesRemoved}</div>` : 
                `<div style="font-size: 12px; color: #666;"><strong>Raw Bear Events:</strong> ${results.rawBearEvents || 'N/A'}</div>`;
            resultsDiv.innerHTML = `
                <h3 style="margin: 0 0 12px 0; color: #FF6B35;">🐻 Bear Events Found</h3>
                <div><strong>Total Events Found:</strong> ${results.totalEvents} (all sources)</div>
                ${deduplicationInfo}
                <div><strong>Final Bear Events:</strong> ${results.bearEvents}${results.duplicatesRemoved > 0 ? ` (${results.rawBearEvents} - ${results.duplicatesRemoved} dupes)` : ''}</div>
                <div><strong>Calendar Events:</strong> ${results.calendarEvents}</div>
                ${results.errors.length > 0 ? `<div style="color: #F44336;"><strong>Errors:</strong> ${results.errors.length}</div>` : ''}
                <div style="margin-top: 12px; font-size: 10px;">
                    ${results.parserResults.map(r => `• ${r.name}: ${r.bearEvents} events`).join('<br>')}
                </div>
                <button onclick="this.parentElement.remove()" style="
                    position: absolute;
                    top: 4px;
                    right: 8px;
                    background: none;
                    border: none;
                    font-size: 16px;
                    cursor: pointer;
                ">×</button>
            `;
            
        } catch (error) {
            console.log(`🌐 Web: Error creating results display: ${error.message}`);
        }
    }

    // Error handling with browser alerts
    async showError(title, message) {
        try {
            // Skip alert in Node.js environment
            if (typeof alert !== 'undefined') {
                alert(`${title}\n\n${message}`);
            } else {
                console.log(`🟢 Node.js: ${title} - ${message}`);
            }
            
            // Could also create a custom modal here
            console.error(`🌐 Web: ${title} - ${message}`);
        } catch (error) {
            console.log(`Failed to show error alert: ${error.message}`);
        }
    }

    // Enhanced Display Methods
    async displayEventAnalysis(results) {
        console.log('\n' + '='.repeat(60));
        console.log('📊 EVENT ANALYSIS & BREAKDOWN');
        console.log('='.repeat(60));
        
        const allEvents = this.getAllEventsFromResults(results);
        if (!allEvents || !allEvents.length) {
            console.log('❌ No event data available for analysis');
            return;
        }

        // Analyze events by city
        const cityBreakdown = {};
        const venueBreakdown = {};
        const dateBreakdown = {};
        
        allEvents.forEach(event => {
            // City analysis
            const city = event.city || 'unknown';
            cityBreakdown[city] = (cityBreakdown[city] || 0) + 1;
            
            // Venue analysis
            const venue = event.venue || 'unknown';
            venueBreakdown[venue] = (venueBreakdown[venue] || 0) + 1;
            
            // Date analysis (by month)
            if (event.startDate) {
                const date = new Date(event.startDate);
                const monthKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
                dateBreakdown[monthKey] = (dateBreakdown[monthKey] || 0) + 1;
            }
        });
        
        console.log('🏙️ Events by City:');
        Object.entries(cityBreakdown)
            .sort(([,a], [,b]) => b - a)
            .forEach(([city, count]) => {
                console.log(`   • ${city}: ${count} events`);
            });
        
        console.log('\n📍 Top Venues:');
        Object.entries(venueBreakdown)
            .sort(([,a], [,b]) => b - a)
            .slice(0, 10)
            .forEach(([venue, count]) => {
                console.log(`   • ${venue}: ${count} events`);
            });
        
        console.log('\n📅 Events by Month:');
        Object.entries(dateBreakdown)
            .sort(([a], [b]) => a.localeCompare(b))
            .forEach(([month, count]) => {
                console.log(`   • ${month}: ${count} events`);
            });
    }

    async displayParserBreakdown(results) {
        console.log('\n' + '='.repeat(60));
        console.log('🔧 PARSER PERFORMANCE BREAKDOWN');
        console.log('='.repeat(60));
        
        if (!results.parserResults || !results.parserResults.length) {
            console.log('❌ No parser results available');
            return;
        }
        
        results.parserResults.forEach((result, index) => {
            console.log(`\n📋 Parser ${index + 1}: ${result.name}`);
            console.log(`   • Total Events: ${result.totalEvents || 0}`);
            console.log(`   • Bear Events: ${result.bearEvents || 0}`);
            console.log(`   • Success Rate: ${result.totalEvents > 0 ? Math.round((result.bearEvents / result.totalEvents) * 100) : 0}%`);
            
            if (result.errors && result.errors.length > 0) {
                console.log(`   • Errors: ${result.errors.length}`);
                result.errors.forEach(error => {
                    console.log(`     - ${error}`);
                });
            }
        });
    }

    async displaySummaryAndActions(results) {
        console.log('\n' + '='.repeat(60));
        console.log('📋 SUMMARY & RECOMMENDED ACTIONS');
        console.log('='.repeat(60));
        
        const allEvents = this.getAllEventsFromResults(results);
        
        if (results.bearEvents === 0) {
            console.log('⚠️ No bear events found. Consider:');
            console.log('   • Checking bear keyword filters');
            console.log('   • Verifying event sources are active');
            console.log('   • Expanding date range');
            console.log('   • Reviewing parser configurations');
        } else if (results.calendarEvents === 0) {
            console.log('🔒 Dry run mode - events found but not written to calendar');
            console.log('   • Set dryRun: false to enable calendar writes');
            console.log('   • Review event details before enabling writes');
        } else {
            console.log('✅ Events successfully processed');
            console.log(`   • ${results.bearEvents} bear events found`);
            console.log(`   • ${results.calendarEvents} events written to calendar`);
        }
        
        if (results.errors.length > 0) {
            console.log('\n⚠️ Issues to address:');
            results.errors.forEach(error => {
                console.log(`   • ${error}`);
            });
        }
        
        // Show next steps
        console.log('\n🎯 Next Steps:');
        if (results.bearEvents > 0) {
            console.log('   • Review events in calendar app');
            console.log('   • Share .ics file with others');
            console.log('   • Set up automated runs');
        } else {
            console.log('   • Check parser configurations');
            console.log('   • Verify event sources');
            console.log('   • Review bear detection keywords');
        }
    }

    // Helper method to extract all events from parser results
    getAllEventsFromResults(results) {
        // Events must be analyzed to have action types - no fallback to raw parser results
        if (!results || !results.analyzedEvents || !Array.isArray(results.analyzedEvents)) {
            throw new Error('No analyzed events available - event analysis must succeed for the system to function');
        }
        
        return results.analyzedEvents;
    }
}

// Export for both environments
// Per site, and a ceiling for the whole run (see getBrowserFetchRefusal).
WebAdapter.BROWSER_FETCH_HOST_CAP = 20;
WebAdapter.BROWSER_FETCH_CAP = 80;
WebAdapter.BROWSER_FETCH_GAP_MS = 3000;
WebAdapter.BROWSER_FETCH_TIMEOUT_MS = 45000;
// Hard deadline for one browser attempt (launch + navigation + body) and
// for closing the browser afterwards — see the watchdog in fetchWithBrowser.
WebAdapter.BROWSER_FETCH_HARD_TIMEOUT_MS = 90000;
WebAdapter.BROWSER_CLOSE_TIMEOUT_MS = 5000;
WebAdapter.INBOX_REQUEST_DAYS = 7;
WebAdapter.INBOX_REQUEST_CAP = 200;

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { WebAdapter };
} else if (typeof window !== 'undefined') {
    window.WebAdapter = WebAdapter;
} else {
    // Scriptable environment
    this.WebAdapter = WebAdapter;
}
