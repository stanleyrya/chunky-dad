#!/usr/bin/env node
// ============================================================================
// MAC/TAILNET RESULTS SERVER (Node-only; lives in tools/ so it NEVER ships to
// the phone — nothing under scripts/ may depend on this file)
// ============================================================================
// v1 of the "run the scraper from the couch" server:
//
//   RUN in a child process — POST /run spawns `node tools/run-once.js`, which
//   drives the real orchestrator with clean globals (the orchestrator sniffs
//   `typeof importModule` at require time, so the pipeline must never see the
//   Scriptable stubs this parent installs for rendering) and dumps results
//   JSON to ~/.chunky-dad-scraper/server/latest-run.json. dryRun is FORCED —
//   v1 is report-only.
//
//   RENDER in the parent — GET / loads the latest results dump, installs the
//   ~25-line Scriptable global stubs (same pattern as
//   scripts/adapters/scriptable-adapter.test.js), requires the untouched
//   scriptable-adapter, and calls generateRichHTML(results) to get the real
//   results UI. The chunkyscrape:// webview→native bridge dead-ends in a
//   browser, so the rendered HTML is post-processed (rewriteBridgeHtml):
//     copy buttons   → navigator.clipboard with a textarea/execCommand
//                      fallback (plain-HTTP tailnet = non-secure context)
//     open-url links → plain <a target="_blank"> with the real URL
//     export-ics     → navigates to /ics/<id> (served below)
//     mark-bear / queue-venue → disabled, title "phone-only in v1"
//
// Endpoints: GET / (results or run form) · GET/POST /run · GET /run-form ·
// GET /log · GET /ics/<id> · GET /ics-batch/<id> · GET /ics/series/<run>/<key>
//
//   REVIEW (v2, the swipe deck) — GET /review renders one saved run from the
//   shared iCloud runs/ dir (newest by default, ?run=<id> for another) as a
//   deck of cards: new events, merges that change a stored field, new bars.
//   Swipes POST /review/decide into <sharedRoot>/owner-decisions.json (the
//   Mac is that file's only writer; tools/review-queue.js owns the shape).
//   "Execute on phone" is a scriptable:///run link that opens
//   display-saved-run.js with reviewExecute=1 — the PHONE re-analyzes the
//   run against the live calendar and writes only what was approved (plus
//   notes-only housekeeping merges). This server still never writes a
//   calendar. Endpoints: GET /review · GET /review/deck.json ·
//   POST /review/decide · GET /review/decisions.json · GET /review/rejections
//   GET /review/source-audit (+ .json: the automated audit's findings, tools/source-audit.js)
//   · GET /inbox/file/<name> (a picture from the shared inbox, for the deck)
//
// House style: no `new URL` / URLSearchParams anywhere (matches the iOS-shared
// scripts even though this file is Node-only). Pure helpers are exported for
// scripts/tools-serve-results.test.js.
// ============================================================================

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const zlib = require('zlib');
const { spawn, execFileSync } = require('child_process');

const reviewQueue = require('./review-queue');
const eventShape = require('./event-shape');
const shapeReaderModule = require('./shape-reader');

const repoRoot = path.resolve(__dirname, '..');
const serverDir = process.env.CHUNKY_SERVER_DIR && String(process.env.CHUNKY_SERVER_DIR).trim()
    ? path.resolve(String(process.env.CHUNKY_SERVER_DIR).trim())
    : path.join(os.homedir(), '.chunky-dad-scraper', 'server');
const latestRunPath = path.join(serverDir, 'latest-run.json');
// The second reader of deck cards (tools/shape-reader.js): one for the life
// of the server, its answers kept beside the server's other local state.
// It is on only in a started server (startServer), never when this file is
// loaded as a module; CHUNKY_SHAPE_READER=off keeps it off there too.
let shapeReaderEnabled = false;
let shapeReaderInstance = null;
let shapeReadAheadRunId = null;
function getShapeReader(payload) {
    if (!shapeReaderEnabled) return null;
    const ai = shapeReaderModule.resolveReaderAi(payload);
    if (!shapeReaderInstance) {
        if (!ai) return null;
        shapeReaderInstance = shapeReaderModule.createShapeReader({
            cachePath: path.join(serverDir, shapeReaderModule.READER_CACHE_FILE_NAME),
            ai,
            log: (line) => console.log(line)
        });
    } else {
        shapeReaderInstance.setAi(ai);
    }
    return shapeReaderInstance;
}
// What the phone tells this server (POST /review/phone-note): executes it
// finished, alerts it showed. Local to the Mac — iCloud's sync of the phone's
// logs/ ran hours behind on 2026-10-30, which is the point of the file.
function resolvePhoneNotesPath(env = process.env) {
    const dir = env && env.CHUNKY_SERVER_DIR && String(env.CHUNKY_SERVER_DIR).trim() ? path.resolve(String(env.CHUNKY_SERVER_DIR).trim()) : serverDir;
    return path.join(dir, 'phone-notes.ndjson');
}
const PHONE_NOTES_KEPT = 200;
const PHONE_NOTE_MAX_BYTES = 64 * 1024;

const DEFAULT_PORT = 8734;
const LOG_TAIL_LINES = 500;
// The Scriptable script name of scripts/display-saved-run.js on the phone
// (Scriptable names scripts by file stem). Override with
// CHUNKY_REVIEW_SCRIPT_NAME if the copy on the phone is named differently.
const REVIEW_SCRIPT_NAME_DEFAULT = 'display-saved-run';

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------

// Minimal request-URL parser — path + query map — built with split/
// decodeURIComponent only (house style: no `new URL`, no URLSearchParams).
function parseRequestUrl(rawUrl) {
    const url = String(rawUrl || '');
    const queryIndex = url.indexOf('?');
    const pathname = queryIndex === -1 ? url : url.slice(0, queryIndex);
    const query = {};
    if (queryIndex !== -1) {
        const pairs = url.slice(queryIndex + 1).split('&');
        for (const pair of pairs) {
            if (!pair) continue;
            const eqIndex = pair.indexOf('=');
            const rawKey = eqIndex === -1 ? pair : pair.slice(0, eqIndex);
            const rawValue = eqIndex === -1 ? '' : pair.slice(eqIndex + 1);
            try {
                query[decodeURIComponent(rawKey)] = decodeURIComponent(rawValue.replace(/\+/g, ' '));
            } catch (error) {
                query[rawKey] = rawValue;
            }
        }
    }
    return { pathname, query };
}

// Single-flight run lock: one pipeline run at a time; a second acquire fails
// (the server answers 409). Pure state machine so tests can drive it.
function createRunLock() {
    let active = null;
    return {
        tryAcquire(meta = {}) {
            if (active) return null;
            active = { startedAt: new Date().toISOString(), ...meta };
            return active;
        },
        release() {
            const wasActive = active !== null;
            active = null;
            return wasActive;
        },
        isActive() {
            return active !== null;
        },
        current() {
            return active;
        }
    };
}

// Parser names from a scraper-input-shaped config ({ parsers: [{name, enabled}] }).
function listParserNames(config) {
    const parsers = config && Array.isArray(config.parsers) ? config.parsers : [];
    return parsers
        .filter((parser) => parser && typeof parser.name === 'string' && parser.name.trim())
        .map((parser) => ({ name: parser.name, enabled: parser.enabled !== false }));
}

function escapeHtmlText(value) {
    return String(value == null ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

// JSON destined for an inline <script> — escape `<` so `</script>` in payload
// text can never terminate the block.
function jsonForInlineScript(value) {
    return JSON.stringify(value == null ? null : value).replace(/</g, '\\u003c');
}

const BRIDGE_SHIM_MARKER = 'chunky-server-bridge-shim';

// ---------------------------------------------------------------------------
// Bridge rewrite: adapt the chunkyscrape:// webview→native handlers for a
// plain browser over the tailnet. Registries come from the adapter instance
// right after generateRichHTML (same per-render maps native reads on-device).
//   registries = {
//     mapVerifyUrls:   { id → real https URL }   (open-url bridge)
//     venueSnippets:   { index → parser entry }  (copy-venue bridge)
//   }
// ---------------------------------------------------------------------------
function rewriteBridgeHtml(html, registries = {}) {
    let out = String(html || '');
    if (out.includes(BRIDGE_SHIM_MARKER)) {
        return out; // idempotent: already rewritten
    }
    const mapVerifyUrls = registries.mapVerifyUrls && typeof registries.mapVerifyUrls === 'object'
        ? registries.mapVerifyUrls
        : {};
    const venueSnippets = registries.venueSnippets && typeof registries.venueSnippets === 'object'
        ? registries.venueSnippets
        : {};

    // 1) open-url → plain anchors: swap the bridge onclick for the real URL
    //    from the per-render registry, opening in a new tab.
    out = out.replace(
        /href="#" onclick="return openMapVerify\(this\)" data-map-url-id="([^"]*)"/g,
        (match, id) => {
            const realUrl = mapVerifyUrls[id];
            if (typeof realUrl !== 'string' || !realUrl) {
                return `href="#" data-map-url-id="${id}"`;
            }
            return `href="${escapeHtmlText(realUrl)}" target="_blank" rel="noopener noreferrer" data-map-url-id="${id}"`;
        }
    );

    // 2) Neutralize every literal chunkyscrape:// left in the original page
    //    scripts. The handlers are also redefined below, so this is belt and
    //    suspenders: even a missed call path can only hit an inert scheme.
    out = out.split('chunkyscrape://').join('bridge-disabled://');

    // 3) Append the shim script: later function declarations override the
    //    originals for every subsequent onclick dispatch.
    // The Withheld header carries one "💾 <calendar> (N)" batch button per
    // calendar in a flex row that cannot wrap: eight calendars made the
    // whole page 1041px wide on a 390px phone (2026-09-29), so every card
    // scrolled sideways. And the run's errors were its faintest text:
    // rgb(255,107,107) on rgb(255,240,240), 2.5:1 — the same red, darkened
    // to 5.9:1. Server-side overrides only — the phone's own sheet is
    // rendered by the adapter and is not touched from here.
    const shim = `
<!-- ${BRIDGE_SHIM_MARKER} -->
<style>
.section-header { flex-wrap: wrap; row-gap: 6px; column-gap: 6px; }
.section-header .section-title { flex: 1 1 8em; }
.error-item { color: #b3261e; overflow-wrap: anywhere; }
</style>
<script>
(function () {
    window.__serverBridgeData = {
        venueSnippets: ${jsonForInlineScript(venueSnippets)}
    };
})();
// Clipboard with non-secure-context fallback: navigator.clipboard only exists
// on HTTPS/localhost, and this page is usually plain HTTP on the tailnet —
// so fall back to a hidden textarea + document.execCommand('copy').
function serverCopyText(text, done) {
    function finish(ok) { if (typeof done === 'function') done(ok); }
    if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(text).then(function () { finish(true); }, function () { fallback(); });
        return;
    }
    fallback();
    function fallback() {
        try {
            var area = document.createElement('textarea');
            area.value = text;
            area.setAttribute('readonly', '');
            area.style.position = 'fixed';
            area.style.left = '-9999px';
            document.body.appendChild(area);
            area.select();
            var ok = document.execCommand('copy');
            document.body.removeChild(area);
            finish(ok);
        } catch (error) {
            finish(false);
        }
    }
}
// copy-venue: snippet text is injected server-side (native kept it in a
// Pasteboard registry; the browser gets the same map inline).
function copyVenueEntry(btn) {
    var idx = btn ? (btn.getAttribute('data-venue-index') || '') : '';
    var snippet = window.__serverBridgeData.venueSnippets[idx];
    if (typeof snippet !== 'string' || !snippet) return;
    serverCopyText(snippet, function (ok) {
        if (ok && typeof markVenueEntryCopied === 'function') markVenueEntryCopied(idx);
        if (!ok) window.prompt('Copy manually (clipboard needs HTTPS — try tailscale serve):', snippet);
    });
}
// export-ics: native built the ICS and opened DocumentPicker; the browser
// just downloads it from the server's per-render registry.
function exportRecurringIcs(btn) {
    var id = btn ? (btn.getAttribute('data-ics-export-id') || '') : '';
    if (id === '') return;
    window.location.href = '/ics/' + encodeURIComponent(id);
}
// export-ics-batch: same treatment for the per-calendar "💾 ICS (N)" batch
// buttons — the server rebuilds the whole calendar's batch on demand.
function exportBatchIcs(btn) {
    var id = btn ? (btn.getAttribute('data-ics-batch-id') || '') : '';
    if (id === '') return;
    window.location.href = '/ics-batch/' + encodeURIComponent(id);
}
// mark-bear / queue-venue write to on-device state (calendar overrides, the
// gathering-only venue queue) — phone-only in v1, so the buttons go inert.
function markBearOverride() {}
function queueVenueCandidate() {}
// The liveness beacons and the native log/prompt copy bridges have no browser
// counterpart (there is no Scriptable console to log into, and the log text
// lives on the phone). Inert here so a plain browser never attempts a
// bridge-disabled:// navigation — the beacon fires by itself on every load.
function sendResultsBeacon() {}
function requestNativeLogCopy() {}
function showAiPromptPicker() {}
(function disablePhoneOnlyButtons() {
    var buttons = document.querySelectorAll('.bear-override-btn, .venue-queue-btn');
    for (var i = 0; i < buttons.length; i++) {
        buttons[i].disabled = true;
        buttons[i].title = 'phone-only in v1';
    }
})();
</script>`;

    const bodyCloseIndex = out.lastIndexOf('</body>');
    if (bodyCloseIndex === -1) {
        return out + shim;
    }
    return out.slice(0, bodyCloseIndex) + shim + out.slice(bodyCloseIndex);
}

const HEADER_BAR_MARKER = 'chunky-server-header-bar';

// "34m" / "1.5h" / "2.1d" age label for the calendar-snapshot header segment.
function formatSnapshotAge(ageMs) {
    if (!Number.isFinite(ageMs) || ageMs < 0) return null;
    const minutes = ageMs / (60 * 1000);
    if (minutes < 60) return `${Math.round(minutes)}m`;
    const hours = minutes / 60;
    if (hours < 24) return `${hours.toFixed(1)}h`;
    return `${(hours / 24).toFixed(1)}d`;
}

// v2: published-calendar snapshot freshness per consulted city, e.g.
// "calendar snapshot: seattle 34m old · nyc unavailable". Empty string when
// the run consulted no published calendars (pre-v2 runs, or no events).
//
// A full run consults every city (33 on 2026-09-29) and all but one or two
// were fetched by the same run, so they read the same: named one by one the
// line was eleven rows of a sticky bar on the phone. Cities that say the
// same thing are counted ("31 cities 1.1h old") once SNAPSHOT_FOLD_MIN of
// them agree; the ones that differ — the stale one, the unavailable one —
// keep their names, because those are the ones worth reading.
const SNAPSHOT_FOLD_MIN = 4;
function formatCalendarSnapshotLabel(snapshots, nowMs = Date.now()) {
    if (!snapshots || typeof snapshots !== 'object') return '';
    const entries = [];
    for (const city of Object.keys(snapshots).sort()) {
        const snapshot = snapshots[city];
        if (!snapshot || typeof snapshot !== 'object') continue;
        if (snapshot.status === 'ok' && snapshot.fetchedAt) {
            const fetchedMs = Date.parse(snapshot.fetchedAt);
            const age = Number.isFinite(fetchedMs) ? formatSnapshotAge(nowMs - fetchedMs) : null;
            entries.push({ city, state: `${age ? `${age} old` : 'fresh'}${snapshot.source === 'phone' ? ' (phone)' : ''}` });
        } else {
            entries.push({ city, state: 'unavailable' });
        }
    }
    if (entries.length === 0) return '';
    const sizes = new Map();
    for (const entry of entries) sizes.set(entry.state, (sizes.get(entry.state) || 0) + 1);
    const folded = [...sizes.keys()].filter((state) => sizes.get(state) >= SNAPSHOT_FOLD_MIN)
        .sort((a, b) => sizes.get(b) - sizes.get(a) || a.localeCompare(b));
    const segments = folded.map((state) => `${sizes.get(state)} cities ${state}`)
        .concat(entries.filter((entry) => !folded.includes(entry.state)).map((entry) => `${entry.city} ${entry.state}`));
    return `calendar snapshot: ${segments.join(' · ')}`;
}

// Small server header bar injected right after <body>. Idempotent: a page
// that already carries the marker is returned unchanged.
function injectHeaderBar(html, info = {}) {
    let out = String(html || '');
    if (out.includes(HEADER_BAR_MARKER)) {
        return out;
    }
    const reviewCount = Number.isFinite(info.reviewPending) && info.reviewPending > 0
        ? ` (${info.reviewPending})`
        : '';
    const runLabel = info.savedAt
        ? `Run saved ${escapeHtmlText(info.savedAt)}`
        : 'No run metadata';
    const parserLabel = info.parserFilter
        ? ` · parser: ${escapeHtmlText(info.parserFilter)}`
        : ' · all enabled parsers';
    const snapshotLabel = formatCalendarSnapshotLabel(info.calendarSnapshots);
    const snapshotSpan = snapshotLabel
        ? `\n    <span style="opacity:0.85;">${escapeHtmlText(snapshotLabel)}</span>`
        : '';
    // Two rows: the links stay in reach while the page scrolls (sticky),
    // the run facts are read once and scroll away with the page. As one
    // sticky block the bar stood 350px tall on a 390px-wide phone — 41% of
    // the screen, on every one of the page's ~335 screens.
    const bar = `
<div id="${HEADER_BAR_MARKER}" style="position:sticky; top:0; z-index:9999; display:flex; gap:6px 16px; align-items:center; flex-wrap:wrap; padding:8px 14px; padding-top:calc(8px + env(safe-area-inset-top)); background:#1c1c1e; color:#f2f2f7; font:13px -apple-system, sans-serif; border-bottom:2px solid #ff6b35;">
    <span style="font-weight:700;">chunky.dad scraper server</span>
    <a href="/run-form" style="color:#ffd60a; font-weight:600; text-decoration:none;">▶ Run scraper</a>
    <a href="/review" style="color:#ffd60a; font-weight:600; text-decoration:none;">🃏 Review${reviewCount}</a>
    <a href="/log" style="color:#ffd60a; text-decoration:none;">Log</a>
</div>
<div id="chunky-server-run-info" style="display:flex; gap:4px 14px; flex-wrap:wrap; padding:6px 14px; background:#1c1c1e; color:#f2f2f7; font:12px -apple-system, sans-serif;">
    <span>${runLabel}${parserLabel}</span>${snapshotSpan}
    <span style="opacity:0.7;">ICS links belong to this render — after a new run, reload before saving events.</span>
</div>`;
    const bodyMatch = out.match(/<body[^>]*>/i);
    if (!bodyMatch) {
        return bar + out;
    }
    const insertAt = bodyMatch.index + bodyMatch[0].length;
    return out.slice(0, insertAt) + bar + out.slice(insertAt);
}

// Per-event ICS via the shared builder (scripts/event-schema.js — untouched:
// buildRecurringEventIcs already omits RRULE when the event has no
// recurrence rule, so one-off events export as plain single VEVENTs).
function buildEventIcs(event, cities, eventSchema) {
    if (!event || typeof event !== 'object' || !eventSchema) return null;
    const cityConfig = cities && event.city ? cities[event.city] : null;
    const timezone = (cityConfig && cityConfig.timezone) || event.timezone || 'UTC';
    const icsText = eventSchema.buildRecurringEventIcs(event, { timezone });
    if (!icsText) return null;
    const slug = typeof eventSchema.slugifyIcsText === 'function'
        ? eventSchema.slugifyIcsText(event.title || event.name || '')
        : '';
    return { icsText, fileName: `${slug || 'chunky-dad-event'}.ics` };
}

// Per-calendar batch ICS via the shared builder — the browser counterpart of
// the adapter's exportCalendarBatchIcs. Same timezone resolution as
// buildEventIcs. (No UID ledger here: v1 of the server is report-only and
// never rewrites the phone's run JSON.)
function buildBatchIcs(batch, cities, eventSchema) {
    if (!batch || typeof batch !== 'object' || !eventSchema) return null;
    if (typeof eventSchema.buildCalendarBatchIcs !== 'function') return null;
    const built = eventSchema.buildCalendarBatchIcs(batch.events, {
        calendarName: batch.calendarName,
        getTimezone: (event) => {
            const cityConfig = cities && event.city ? cities[event.city] : null;
            return (cityConfig && cityConfig.timezone) || event.timezone || 'UTC';
        }
    });
    if (!built || !built.icsText) return null;
    const slug = typeof eventSchema.slugifyIcsText === 'function'
        ? eventSchema.slugifyIcsText(batch.calendarName || '')
        : '';
    return { icsText: built.icsText, fileName: `${slug || 'chunky-dad'}-series.ics` };
}

// Last N lines of a (possibly large) log text.
function tailLines(text, maxLines = LOG_TAIL_LINES) {
    const lines = String(text || '').split('\n');
    return lines.slice(Math.max(0, lines.length - maxLines)).join('\n');
}

// Minimal run-form page: parser dropdown + POST /run.
function renderRunFormPage(parserEntries, options = {}) {
    const entries = Array.isArray(parserEntries) ? parserEntries : [];
    const optionsHtml = ['<option value="">All parsers</option>']
        .concat(entries.map((entry) => {
            const name = escapeHtmlText(entry.name);
            return `<option value="${name}">${name}</option>`;
        }))
        .join('\n');
    const notice = options.notice
        ? `<p style="color:#b25000; font-weight:600;">${escapeHtmlText(options.notice)}</p>`
        : '';
    const hasRun = options.hasRun
        ? '<p><a href="/">← Back to latest results</a></p>'
        : '<p>No results yet — run the scraper to render the results UI here.</p>';
    return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>chunky.dad scraper server</title></head>
<body style="font:15px -apple-system, sans-serif; max-width:640px; margin:40px auto; padding:0 16px;">
<h1>🐻 chunky.dad scraper server</h1>
${notice}
<p>Runs are <strong>report-only</strong> (dryRun forced) in v1 — no calendar writes.</p>
<form method="POST" action="/run">
    <label>Parser: <select name="parser">${optionsHtml}</select></label>
    <button type="submit" style="margin-left:10px; padding:6px 18px; font-weight:700;">Run scraper</button>
</form>
${hasRun}
<p><a href="/log">View latest run log</a></p>
</body></html>`;
}

// GET /run browser-convenience confirm page (never runs on GET).
function renderConfirmRunPage(parserName) {
    const label = parserName ? `parser <strong>${escapeHtmlText(parserName)}</strong>` : 'all enabled parsers';
    const hiddenValue = escapeHtmlText(parserName || '');
    return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Confirm run</title></head>
<body style="font:15px -apple-system, sans-serif; max-width:640px; margin:40px auto; padding:0 16px;">
<h1>Start a scraper run?</h1>
<p>This will run ${label} (report-only, dryRun forced).</p>
<form method="POST" action="/run">
    <input type="hidden" name="parser" value="${hiddenValue}">
    <button type="submit" style="padding:6px 18px; font-weight:700;">Yes, run now</button>
    <a href="/" style="margin-left:14px;">Cancel</a>
</form>
</body></html>`;
}

// ---------------------------------------------------------------------------
// Review deck (pure renderers, exported for tests)
// ---------------------------------------------------------------------------

function resolveReviewScriptName(env = process.env) {
    const raw = env && env.CHUNKY_REVIEW_SCRIPT_NAME;
    return raw && String(raw).trim() ? String(raw).trim() : REVIEW_SCRIPT_NAME_DEFAULT;
}

// The "Execute on phone" link: opens display-saved-run.js in Scriptable with
// the run id; the phone does the rest (see the file header).
function buildScriptableExecuteLink(runId, scriptName = resolveReviewScriptName(), runUrl = '', decisionStore = null) {
    if (!runId) return '';
    const base = `scriptable:///run?scriptName=${encodeURIComponent(scriptName)}&runId=${encodeURIComponent(runId)}&reviewExecute=1`;
    // runUrl: this server's https copy of the run (buildRunUrl) — the phone
    // takes the run from there before waiting on iCloud.
    const withRun = runUrl ? `${base}&runUrl=${encodeURIComponent(runUrl)}` : base;
    return `${withRun}${buildDecisionStoreQuery(decisionStore)}`;
}

// The decision store's stamp on the execute link (reviewQueue
// .decisionStoreStamp): the phone asks this server for the store itself
// (GET /review/decisions.json), and when the server is out of reach its
// iCloud copy must be THIS store — same count, same newest stamp — or it
// refuses to execute. The page keeps the stamp current after every swipe
// (the same text is built there: decisionStoreQuery).
function buildDecisionStoreQuery(decisionStore) {
    if (!decisionStore || typeof decisionStore !== 'object' || !Number.isInteger(decisionStore.count)) return '';
    return `&decisions=${decisionStore.count}&decisionsAt=${encodeURIComponent(String(decisionStore.newest || ''))}`;
}

// The same script, asked only to read the calendars and write the snapshot
// files (display-saved-run.js refreshCalendarSnapshots): no scrape, no write.
function buildScriptableSnapshotLink(scriptName = resolveReviewScriptName()) {
    return `scriptable:///run?scriptName=${encodeURIComponent(scriptName)}&snapshot=1`;
}

// This server's https address on the tailnet, for the phone. The execute link
// used to take it from the page's own origin — a deck opened over plain http
// (http://rybook:8734) then handed the phone nothing it would trust, and the
// phone waited on iCloud instead (2026-10-30, three executes). So the server
// names itself: CHUNKY_REVIEW_PUBLIC_ORIGIN, else the tailscale CLI's own
// view of this machine (Self.DNSName, only when it holds an https cert).
function parsePublicOriginFromTailscaleStatus(statusJson) {
    let status;
    try { status = typeof statusJson === 'string' ? JSON.parse(statusJson) : statusJson; } catch (_) { return ''; }
    const name = status && status.Self && typeof status.Self.DNSName === 'string' ? status.Self.DNSName.trim().replace(/\.$/, '') : '';
    if (!name) return '';
    const certDomains = Array.isArray(status.CertDomains) ? status.CertDomains.map((d) => String(d).replace(/\.$/, '')) : [];
    return certDomains.includes(name) ? `https://${name}` : '';
}

const TAILSCALE_BINARIES = ['tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale'];

function resolvePublicOrigin(env = process.env) {
    const configured = env && env.CHUNKY_REVIEW_PUBLIC_ORIGIN ? String(env.CHUNKY_REVIEW_PUBLIC_ORIGIN).trim().replace(/\/+$/, '') : '';
    if (configured) return /^https:\/\/[^/?#]+$/i.test(configured) ? configured : '';
    for (const binary of TAILSCALE_BINARIES) {
        try {
            const out = execFileSync(binary, ['status', '--json'], { encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] });
            const origin = parsePublicOriginFromTailscaleStatus(out);
            if (origin) return origin;
        } catch (_) { /* not installed here, or not running — try the next */ }
    }
    return '';
}

function buildRunUrl(publicOrigin, runId) {
    const origin = typeof publicOrigin === 'string' ? publicOrigin.trim().replace(/\/+$/, '') : '';
    return origin && runId ? `${origin}/review/run/${encodeURIComponent(runId)}.json` : '';
}

// ---- phone notes (what the phone reports back) ------------------------------

function readPhoneNotes(limit = 5, filePath = resolvePhoneNotesPath()) {
    let text = '';
    try { text = fs.readFileSync(filePath, 'utf8'); } catch (_) { return []; }
    const notes = [];
    for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        try { notes.push(JSON.parse(line)); } catch (_) { /* a torn line */ }
    }
    return notes.slice(-Math.max(1, limit)).reverse();
}

// One line appended; the file is trimmed to the last PHONE_NOTES_KEPT.
function appendPhoneNote(body, filePath = resolvePhoneNotesPath()) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
    const note = {
        receivedAt: new Date().toISOString(),
        at: typeof body.at === 'string' ? body.at : null,
        title: typeof body.title === 'string' ? body.title.slice(0, 200) : '',
        message: typeof body.message === 'string' ? body.message.slice(0, 4000) : '',
        runId: typeof body.runId === 'string' ? body.runId : null,
        summary: body.summary && typeof body.summary === 'object' ? body.summary : null,
        macNote: typeof body.macNote === 'string' ? body.macNote : null,
        trace: Array.isArray(body.trace) ? body.trace.slice(-30).map((line) => String(line).slice(0, 500)) : []
    };
    if (!note.title && !note.message) return null;
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const existing = readPhoneNotes(PHONE_NOTES_KEPT - 1, filePath).reverse();
    existing.push(note);
    fs.writeFileSync(filePath, existing.map((entry) => JSON.stringify(entry)).join('\n') + '\n');
    return note;
}

// ---- dates -----------------------------------------------------------------

function reviewZoneFormatter(timezone, options) {
    try {
        return new Intl.DateTimeFormat('en-US', { timeZone: timezone || 'UTC', ...options });
    } catch (error) {
        return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...options });
    }
}

// One instant in the event's own zone: day "Fri, Oct 3", dayYear
// "Fri, Oct 3, 2030", time "10:00 PM", zone "EDT", dayKey for same-day tests.
function reviewDateParts(iso, timezone) {
    const date = iso ? new Date(iso) : null;
    if (!date || Number.isNaN(date.getTime())) return null;
    const zone = timezone || 'UTC';
    let zoneLabel = '';
    try {
        const part = reviewZoneFormatter(zone, { timeZoneName: 'short' }).formatToParts(date)
            .find((piece) => piece.type === 'timeZoneName');
        zoneLabel = part ? part.value : '';
    } catch (error) {
        zoneLabel = '';
    }
    return {
        day: reviewZoneFormatter(zone, { weekday: 'short', month: 'short', day: 'numeric' }).format(date),
        dayYear: reviewZoneFormatter(zone, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }).format(date),
        time: reviewZoneFormatter(zone, { hour: 'numeric', minute: '2-digit' }).format(date),
        zone: zoneLabel,
        dayKey: reviewZoneFormatter(zone, { year: 'numeric', month: '2-digit', day: '2-digit' }).format(date),
        ms: date.getTime()
    };
}

// "Fri, Oct 3, 2030 · 10:00 PM – 2:00 AM EDT" — same rules as the results
// card: an end renders only when it is strictly after the start (never a
// fabricated "9 PM – 9 PM"), an end on another day names that day, and an
// event with no timezone shows UTC and says so.
//
// `options.endDefaulted`: the page stated no end and the end on the record
// is the pipeline's one default (shared-core ONE END CONTRACT). Printed as
// a closing time it read "12:00 AM – 3:00 AM" on a party whose page names
// no hours at all; the line says what is true — none listed — and what the
// calendar will be given.
function formatReviewDateLine(startIso, endIso, timezone, options = {}) {
    const start = reviewDateParts(startIso, timezone);
    if (!start) return '';
    const end = reviewDateParts(endIso, timezone);
    // `options.wholeDay`: the event is saved as a whole day
    // (SharedCore.applyAllDayConvention) — 'all-day' for a real all-day event
    // (a festival, a weekend), 'time-unknown' for an ordinary event whose
    // time the page never gave. The line names the day — or the first and
    // last day — says which kind, and never prints a clock.
    if (options.wholeDay === 'all-day' || options.wholeDay === 'time-unknown') {
        const lastDay = end && end.dayKey !== start.dayKey ? ` – ${end.dayYear}` : '';
        const kind = options.wholeDay === 'time-unknown' ? 'time not listed (saved as all-day)' : 'all day';
        const late = typeof options.endNote === 'string' && options.endNote.trim() ? ` · the page says: ${options.endNote.trim()}` : '';
        return `${start.dayYear}${lastDay} · ${kind}${late}${timezone ? '' : ' — no timezone on the event'}`;
    }
    const hasEnd = Boolean(end && end.ms > start.ms);
    const hasRealEnd = hasEnd && options.endDefaulted !== true;
    let line = `${start.dayYear} · ${start.time}`;
    if (hasRealEnd) line += end.dayKey === start.dayKey ? ` – ${end.time}` : ` – ${end.day} ${end.time}`;
    if (start.zone) line += ` ${start.zone}`;
    if (!hasRealEnd) {
        const hours = hasEnd ? (end.ms - start.ms) / 3600000 : 0;
        line += hasEnd
            ? ` (no end listed — saved with the ${Number.isInteger(hours) ? hours : hours.toFixed(1)} h default)`
            : ' (no end listed)';
    }
    // What the page said in place of a closing time ("til late").
    if (typeof options.endNote === 'string' && options.endNote.trim()) line += ` · the page says: ${options.endNote.trim()}`;
    if (!timezone) line += ' — no timezone on the event';
    return line;
}

// The UTC verification line the results card carries ("🌍 … UTC"): the one
// thing that exposes a timezone bug before it lands on the calendar.
function formatReviewUtcLine(startIso, endIso) {
    const start = reviewDateParts(startIso, 'UTC');
    if (!start) return '';
    const end = reviewDateParts(endIso, 'UTC');
    const hasRealEnd = Boolean(end && end.ms > start.ms);
    const endText = hasRealEnd ? ` – ${end.dayKey === start.dayKey ? '' : `${end.day} `}${end.time}` : '';
    return `🌍 ${start.day} ${start.time}${endText} UTC`;
}

// "2 h later" / "30 min earlier" / "3 days later" for a changed instant.
function describeReviewTimeDelta(fromIso, toIso) {
    const from = Date.parse(fromIso);
    const to = Date.parse(toIso);
    if (!Number.isFinite(from) || !Number.isFinite(to) || from === to) return '';
    const diff = to - from;
    const direction = diff > 0 ? 'later' : 'earlier';
    const minutes = Math.round(Math.abs(diff) / 60000);
    if (minutes < 60) return `${minutes} min ${direction}`;
    const hours = Math.abs(diff) / 3600000;
    if (hours < 48) return `${Number.isInteger(hours) ? hours : hours.toFixed(1)} h ${direction}`;
    return `${Math.round(hours / 24)} days ${direction}`;
}

// ---- links / places --------------------------------------------------------

function reviewAnchor(href, text, extraClass = '') {
    if (!href) return escapeHtmlText(text);
    return `<a${extraClass ? ` class="${extraClass}"` : ''} href="${escapeHtmlText(href)}" target="_blank" rel="noopener noreferrer">${escapeHtmlText(text)}</a>`;
}

// The URL as stored, minus the scheme and www. — never just the domain
// (owner: a domain-only label showed "bearracuda.com → bearracuda.com" for
// a link that gained "/events/denver17/"; the path IS the change).
function reviewUrlLabel(url, maxLength = 0) {
    const text = String(url || '').trim().replace(/^https?:\/\//i, '').replace(/^www\./i, '');
    if (maxLength > 0 && text.length > maxLength) return `${text.slice(0, maxLength - 1)}…`;
    return text;
}

// A link chip: @handle for instagram, the page for facebook, "maps" for the
// maps link, and the stored URL (scheme dropped, path kept) for everything
// else.
function reviewChip(ctx, kind, icon, url) {
    const adapter = ctx && ctx.adapter;
    const text = typeof url === 'string' ? url.trim() : '';
    if (!text) return '';
    const safe = adapter ? adapter.isSafeExternalUrl(text) : /^https?:\/\/\S+$/i.test(text);
    if (!safe) return '';
    const label = adapter && (kind === 'instagram' || kind === 'facebook' || kind === 'gmaps')
        ? adapter.formatLinkChipLabel(kind, text)
        : reviewUrlLabel(text, 48);
    // The maps chip says what the link is: the listed place itself, the
    // pin, or a search for words (which a map may answer with another door).
    const mapsKind = kind === 'gmaps' ? REVIEW_MAPS_LINK_WORDS[reviewQueue.classifyMapsLink(text, ctx && ctx.core)] || '' : '';
    return `<a class="chip" href="${escapeHtmlText(text)}" target="_blank" rel="noopener noreferrer" title="${escapeHtmlText(text)}">${icon ? `${icon} ` : ''}${escapeHtmlText(label)}${mapsKind ? ` <span class="muted">· ${escapeHtmlText(mapsKind)}</span>` : ''}</a>`;
}

const REVIEW_MAPS_LINK_WORDS = { place: 'listed place', pin: 'the pin', search: 'word search', short: 'short link' };

// The place check under the route line (reviewQueue.buildPlaceCheck): the
// worst line first, in its colour; an all-clear is one line.
function renderReviewPlaceCheck(check) {
    if (!check || typeof check !== 'object' || !Array.isArray(check.lines) || check.lines.length === 0) return '';
    const rank = { warn: 0, check: 1, note: 2, ok: 3 };
    const marks = { ok: '✓', note: '·', check: '▲', warn: '▲' };
    const level = Object.prototype.hasOwnProperty.call(rank, check.level) ? check.level : 'note';
    const lines = check.lines
        .filter((line) => line && typeof line.text === 'string' && line.text && Object.prototype.hasOwnProperty.call(rank, line.level))
        .slice().sort((a, b) => (a.level === level ? -1 : rank[a.level]) - (b.level === level ? -1 : rank[b.level]))
        .slice(0, level === 'ok' ? 1 : 3);
    return `<div class="place-check pc-${level}">${lines.map((line) => `<div class="pc-line pc-${line.level}"><span class="pc-mark">${marks[line.level]}</span> ${escapeHtmlText(line.text)}</div>`).join('')}</div>`;
}

function reviewPinLabel(ctx, coordinates) {
    const adapter = ctx && ctx.adapter;
    const pair = adapter ? adapter.parseCoordinatePairText(coordinates) : null;
    return pair ? `${pair.lat.toFixed(4)}, ${pair.lng.toFixed(4)}` : String(coordinates || '');
}

// "📍 Rockbar ↗ · 185 Christopher St ↗ · 📌 40.7331, -74.0055 ↗ · 🧭 Route ↗"
// — the results card's route line, with plain anchors (no bridge). Every
// stored place signal is one tap from a map; the Route link draws them
// against each other (a ~0 m route = the same place).
function renderReviewRouteLine(ctx, place = {}) {
    const adapter = ctx && ctx.adapter;
    const bar = String(place.bar || '').trim();
    const address = String(place.address || '').trim();
    const city = String(place.city || '').trim();
    const coordinates = String(place.coordinates || '').trim();
    const parts = [];
    // A curated bar is the one place fact worth a mark on the face: the
    // name, address and pin all come from data/bars, not from the page.
    const curatedMark = place.barSource === 'curated' ? ' <span class="curated" title="curated bar">✓</span>' : '';
    if (bar) parts.push(reviewAnchor(adapter ? adapter.buildBarMapsSearchUrl(bar, city) : '', bar) + curatedMark);
    if (address) {
        const street = address.split(',')[0].trim() || address;
        parts.push(reviewAnchor(adapter ? adapter.buildAddressMapsSearchUrl(address, city) : '', street));
    }
    if (coordinates && adapter && adapter.parseCoordinatePairText(coordinates)) {
        parts.push(reviewAnchor(adapter.buildPinMapsSearchUrl(coordinates), `📌 ${reviewPinLabel(ctx, coordinates)}`));
    }
    const route = adapter ? adapter.buildRouteMapsDirectionsUrl({ bar, city, address, coordinates }) : '';
    if (route) parts.push(reviewAnchor(route, '🧭 Route'));
    const cityName = city && adapter ? adapter.getCityDisplayNameForMaps(city) : city;
    const check = renderReviewPlaceCheck(place.check);
    if (parts.length === 0) return `<div class="line route">📍 (no place)${cityName ? ` <span class="muted">· ${escapeHtmlText(cityName)}</span>` : ''}</div>${check}`;
    return `<div class="line route">📍 ${parts.join(' · ')}${cityName ? ` <span class="muted">· ${escapeHtmlText(cityName)}</span>` : ''}</div>${check}`;
}

// A day inside a sentence: "Sat, Nov 14", never "2026-11-14". A bare
// YYYY-MM-DD is that calendar day; a timestamp is read in the event's own
// zone (UTC without one). The year is printed only when it is not the
// year of the event the card is about (`refIso`).
function reviewProseDay(value, timezone, refIso) {
    const raw = String(value == null ? '' : value).trim();
    if (!raw) return '';
    const bare = /^\d{4}-\d{2}-\d{2}$/.test(raw);
    const date = new Date(bare ? `${raw}T12:00:00Z` : raw);
    if (Number.isNaN(date.getTime())) return raw.slice(0, 10);
    const zone = bare ? 'UTC' : (timezone || 'UTC');
    const format = (options) => { try { return reviewZoneFormatter(zone, options).format(date); } catch (_) { return reviewZoneFormatter('UTC', options).format(date); } };
    const ref = refIso ? new Date(refIso) : null;
    const year = format({ year: 'numeric' });
    const sameYear = !ref || Number.isNaN(ref.getTime()) || String(ref.getUTCFullYear()) === year;
    return format({ weekday: 'short', month: 'short', day: 'numeric' }) + (sameYear ? '' : `, ${year}`);
}

// The day of a stamp the deck itself wrote (a swipe, a check): its stored
// calendar day, the one the verdict store's own lines carry ("verdict
// store 2026-11-18" → "on Nov 18"), so two lines of one card never name
// two days for one swipe. Only an event's night is read in its zone.
function reviewStampDay(value) {
    const raw = String(value == null ? '' : value).trim();
    return /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : raw;
}

// ---- merge change rows -----------------------------------------------------

const REVIEW_CHANGE_LABELS = { title: 'Title', startDate: 'Starts', endDate: 'Ends', location: 'Pin', url: 'Event page', bar: 'Venue' };

// { fromHtml, toHtml, noteHtml, warn } for one changed field, in the
// language of the field: dates in the event's zone with the day printed
// once, pins as map links with the distance moved, links as domains.
function describeReviewChange(field, change, proposal, ctx, options = {}) {
    const from = change && change.from != null ? String(change.from) : '';
    const to = change && change.to != null ? String(change.to) : '';
    const adapter = ctx && ctx.adapter;
    const core = ctx && ctx.core;
    const none = '<span class="none">∅</span>';
    if (field === 'startDate' || field === 'endDate') {
        const tz = proposal && proposal.timezone ? proposal.timezone : null;
        const fp = reviewDateParts(from, tz);
        const tp = reviewDateParts(to, tz);
        const sameDay = fp && tp && fp.dayKey === tp.dayKey;
        const fromHtml = fp ? escapeHtmlText(sameDay ? `${fp.day} · ${fp.time}` : `${fp.day} ${fp.time}`) : none;
        const toHtml = tp
            ? escapeHtmlText(sameDay ? tp.time : `${tp.day} ${tp.time}`)
            : (field === 'endDate' ? '<span class="none">(no end listed)</span>' : none);
        // The event becomes a whole day: the row says which kind instead of
        // printing the span's own "11:59 PM" as if it were a closing time.
        if (proposal && (proposal.wholeDay === 'all-day' || proposal.wholeDay === 'time-unknown')) {
            const kind = proposal.wholeDay === 'time-unknown' ? 'time not listed (saved as all-day)' : 'all day';
            const label = field === 'endDate'
                ? (tp && fp && tp.dayKey !== fp.dayKey ? `${kind}, through ${tp.day}` : kind)
                : (tp ? `${tp.day} · ${kind}` : kind);
            return { fromHtml, toHtml: escapeHtmlText(label), noteHtml: '', warn: false };
        }
        const delta = fp && tp ? describeReviewTimeDelta(from, to) : '';
        // The new end is the one default the pipeline writes when the page
        // states none: the row says so, as the card's date line does,
        // instead of printing it as the party's closing time.
        if (field === 'endDate' && tp && options && options.endDefaulted === true) {
            return { fromHtml, toHtml: `${toHtml} <span class="chg-default">3 h default — no end listed</span>`, noteHtml: escapeHtmlText(delta), warn: false };
        }
        return { fromHtml, toHtml, noteHtml: escapeHtmlText(delta), warn: false };
    }
    if (field === 'location') {
        const fromPair = adapter && adapter.parseCoordinatePairText(from);
        const toPair = adapter && adapter.parseCoordinatePairText(to);
        const fromHtml = fromPair ? reviewAnchor(adapter.buildPinMapsSearchUrl(from), `📌 ${reviewPinLabel(ctx, from)}`) : (from ? escapeHtmlText(from) : none);
        const toHtml = toPair ? reviewAnchor(adapter.buildPinMapsSearchUrl(to), `📌 ${reviewPinLabel(ctx, to)}`) : (to ? escapeHtmlText(to) : none);
        let note = '';
        let warn = false;
        if (fromPair && toPair && core && typeof core.coordinatePairDistanceKm === 'function') {
            const km = core.coordinatePairDistanceKm(from, to);
            if (Number.isFinite(km)) {
                warn = km > 0.15;
                const directions = `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(`${fromPair.lat},${fromPair.lng}`)}&destination=${encodeURIComponent(`${toPair.lat},${toPair.lng}`)}`;
                note = `${warn ? '⚠️ ' : ''}moved ${escapeHtmlText(core.formatEvidenceDistance(km))} · ${reviewAnchor(directions, '🧭 old → new')}`;
            }
        } else if (!fromPair && toPair) {
            note = 'pin added';
        } else if (fromPair && !toPair) {
            note = '⚠️ pin removed';
            warn = true;
        }
        return { fromHtml, toHtml, noteHtml: note, warn };
    }
    if (field === 'url') {
        const fromHtml = from ? reviewAnchor(from, reviewUrlLabel(from)) : none;
        const toHtml = to ? reviewAnchor(to, reviewUrlLabel(to)) : none;
        return { fromHtml, toHtml, noteHtml: '', warn: false };
    }
    return { fromHtml: from ? escapeHtmlText(from) : none, toHtml: to ? escapeHtmlText(to) : none, noteHtml: '', warn: false };
}

// `context` = { field: why } from the merge's own decision records (the
// same wording the results card shows under its rows). For an override the
// left column is the series night being replaced.
function renderReviewChangeRows(changes, proposal = {}, ctx = {}, context = {}, extraRows = '', options = {}) {
    const fields = changes && typeof changes === 'object' ? Object.keys(changes) : [];
    if (fields.length === 0 && !extraRows) return '';
    const rows = fields.map((field) => {
        const described = describeReviewChange(field, changes[field] || {}, proposal, ctx, options);
        const label = REVIEW_CHANGE_LABELS[field] || field;
        const why = context && typeof context[field] === 'string' ? context[field] : '';
        return `<div class="chg" data-field="${escapeHtmlText(field)}"><span class="chg-k">${escapeHtmlText(label)}</span><span class="chg-v"><span class="was">${described.fromHtml}</span><span class="arrow">→</span><span class="now">${described.toHtml}</span></span>${described.noteHtml ? `<span class="chg-n${described.warn ? ' warn' : ''}">${described.noteHtml}</span>` : ''}${why ? `<span class="chg-n why">${escapeHtmlText(why)}</span>` : ''}</div>`;
    }).join('');
    const head = proposal.kind === 'override'
        ? '<span>series night has</span><span>this night becomes</span>'
        : '<span>calendar has</span><span>would become</span>';
    return `<div class="chgs"><div class="chgs-head">${head}</div>${rows}${extraRows || ''}</div>`;
}

// Notes-level changes as rows of their own, under the stored-field rows —
// with values, so an update whose stored fields all match still shows what
// it writes (CUBSCOUT: "Short name CUB-SCOUT → CUB·SCOUT"). Invisible
// characters are made visible (a soft hyphen renders as "·").
const REVIEW_NOTES_LABELS = {
    shortName: 'Short name', shorterName: 'Shorter name', description: 'Description', website: 'Website', ticketUrl: 'Tickets',
    instagram: 'Instagram', facebook: 'Facebook', cover: 'Cover', bar: 'Venue', address: 'Address', image: 'Image',
    imageVertical: 'Image (portrait)', imageHorizontal: 'Image (landscape)', bearSource: 'Bear verdict', bearReview: 'Bear review',
    festival: 'Festival', tea: 'Tea', recurrence: 'Recurrence', city: 'City', allDay: 'All-day event', timeUnknown: 'Time unknown', endNote: 'Ends'
};
const REVIEW_NOTES_FLAGS = new Set(['allDay', 'timeUnknown', 'endUnknown']);
function reviewVisibleText(value) {
    return String(value == null ? '' : value).replace(/\u00ad/g, '·').replace(/[\u200b\u200c\u200d\ufeff]/g, '⁞');
}
// `url` and `website` are one field under two names (the stored url, and
// the notes line that mirrors it): a link change that is already a stored
// row is not printed a second time as "Website" with the same two values
// (14 of the 20 update cards of 2026-09-29 carried both).
function isSameReviewLink(a, b) {
    const fold = (value) => reviewUrlLabel(value).replace(/\/+$/, '').toLowerCase();
    return fold(a) === fold(b);
}
function renderReviewNotesChangeRows(display = {}, shown = {}) {
    const storedUrl = shown && typeof shown === 'object' && shown.url && typeof shown.url === 'object' ? shown.url : null;
    const list = (Array.isArray(display.notesChanges) ? display.notesChanges : [])
        .filter((change) => !(change && shown && typeof shown === 'object' && shown[change.key]))
        .filter((change) => !(change && change.key === 'website' && storedUrl
            && isSameReviewLink(change.from, storedUrl.from) && isSameReviewLink(change.to, storedUrl.to)));
    if (list.length === 0) return '';
    const none = '<span class="none">∅</span>';
    // One picture written under two names is one change: the portrait /
    // landscape row is left out when it repeats the Image row's two values.
    const imageRow = list.find((change) => change && change.key === 'image') || (shown && shown.image && typeof shown.image === 'object' ? shown.image : null);
    const rows = list.filter((change) => !(change && (change.key === 'imageVertical' || change.key === 'imageHorizontal') && imageRow
        && String(change.from || '') === String(imageRow.from || '') && String(change.to || '') === String(imageRow.to || '')));
    const cell = (value, key) => {
        // A yes/no line reads as yes or no, never "true → ∅".
        if (REVIEW_NOTES_FLAGS.has(key)) return String(value || '').trim().toLowerCase() === 'true' ? 'yes' : 'no';
        if (!value) return none;
        // The bear verdict in the words of the card's own bear row.
        if (key === 'bearSource') return describeBearSource(value);
        const text = reviewVisibleText(value);
        if (/^https?:\/\//i.test(text)) return reviewAnchor(text, reviewUrlLabel(text, 60));
        return escapeHtmlText(text.length > 160 ? `${text.slice(0, 160)}…` : text);
    };
    return rows.map((change) => {
        const label = REVIEW_NOTES_LABELS[change.key] || change.key;
        const softHyphen = /\u00ad/.test(String(change.to || '')) || /\u00ad/.test(String(change.from || ''));
        return `<div class="chg chg-notes" data-field="${escapeHtmlText(change.key)}"><span class="chg-k">${escapeHtmlText(label)}</span><span class="chg-v"><span class="was">${cell(change.from, change.key)}</span><span class="arrow">→</span><span class="now">${cell(change.to, change.key)}</span></span>${softHyphen ? '<span class="chg-n">· marks a soft hyphen (a line-break hint, invisible on the site)</span>' : ''}</div>`;
    }).join('');
}

// ---- cards -----------------------------------------------------------------

function renderReviewBadges(display = {}) {
    const badges = [];
    if (display.bigDrift) badges.push(`<span class="badge warn drift">🧭 big drift — ${escapeHtmlText(display.bigDrift.reason || 'identity changed')} · withheld until you decide</span>`);
    if (display.aggregatorUnbacked) badges.push(`<span class="badge warn drift">🧭 ${escapeHtmlText(display.aggregatorUnbacked.aggregator || 'aggregator')}'s copy — ${escapeHtmlText(display.aggregatorUnbacked.site || 'the site it points at')} lists no such night · withheld until you decide</span>`);
    if (display.removedNight) badges.push(`<span class="badge warn">🕳️ you removed this night on ${escapeHtmlText(reviewProseDay(reviewStampDay(display.removedNight.removedAt), null, display.proseRef) || 'an earlier day')}${display.removedNight.broughtBackAt ? ` and brought it back on ${escapeHtmlText(reviewProseDay(reviewStampDay(display.removedNight.broughtBackAt), null, display.proseRef))}` : ` — ${escapeHtmlText(display.removedNight.statedBy || 'its own source')} states it again`}</span>`);
    if (display.loneCrawl) badges.push(`<span class="badge warn drift">🧭 the only event read off a crawled page — no date beside its name · withheld until you decide</span>`);
    if (display.imageReusedFrom) badges.push(`<span class="badge warn">🖼️ picture cleared — it is the flyer of “${escapeHtmlText(display.imageReusedFrom.title || 'another event')}” (${escapeHtmlText(display.imageReusedFrom.day || 'another night')})</span>`);
    if (display.recurring) badges.push(display.seriesWrite
        // Said as it is: the phone writes a series only under seriesWrites
        // "enforce"; otherwise the approval is followed by a Save here.
        ? (display.seriesByFile
            ? '<span class="badge">🔁 recurring — approve it, then save it to the calendar from this page</span>'
            : '<span class="badge">🔁 recurring — the phone writes it once approved</span>')
        : '<span class="badge">🔁 recurring — ICS only</span>');
    if (display.seriesMatchTitle) badges.push(`<span class="badge">🔁 matches saved series “${escapeHtmlText(display.seriesMatchTitle)}”</span>`);
    if (Array.isArray(display.sanityCodes) && display.sanityCodes.length > 0) badges.push(`<span class="badge warn">⚠️ ${escapeHtmlText(display.sanityCodes.join(', '))}</span>`);
    if (Array.isArray(display.slotWins) && display.slotWins.length > 0) badges.push(`<span class="badge">🪑 takes the slot from ${escapeHtmlText(display.slotWins.join(', '))} — that night is withheld</span>`);
    if (display.slotTakeover && display.slotTakeover.from) badges.push(`<span class="badge">🪑 takes the slot of the saved ${escapeHtmlText(display.slotTakeover.fromCadence || '')} night “${escapeHtmlText(display.slotTakeover.from)}”</span>`);
    if (Array.isArray(display.venueOverlaps) && display.venueOverlaps.length > 0) badges.push(`<span class="badge warn">⚔️ overlaps ${escapeHtmlText(display.venueOverlaps.join(', '))}</span>`);
    // A saved event this card would stand beside: the one it was refused
    // the fold into, or the one whose slot it sits in. Skipped for a slot
    // the refused fold already names.
    const refusedFolds = Array.isArray(display.refusedFolds) ? display.refusedFolds.filter((fold) => fold && fold.title) : [];
    for (const fold of refusedFolds) {
        badges.push(`<span class="badge warn">🛑 not folded into the saved “${escapeHtmlText(fold.title)}”${fold.contradiction ? ` — their ${escapeHtmlText(fold.contradiction)} contradict` : ''} · approve = both on the calendar</span>`);
    }
    for (const slot of Array.isArray(display.sameSlotAsSaved) ? display.sameSlotAsSaved : []) {
        if (!slot || !slot.title || refusedFolds.some((fold) => fold.title === slot.title && String(fold.startDate || '') === String(slot.startDate || ''))) continue;
        badges.push(`<span class="badge warn">🔁 same slot as the saved “${escapeHtmlText(slot.title)}”${slot.bar ? ` at ${escapeHtmlText(slot.bar)}` : ''} — ${escapeHtmlText([slot.place, slot.hours].filter(Boolean).join(', '))}; ${slot.sameName ? 'the same name, proposed again as new' : 'a rename?'} · approve = both on the calendar</span>`);
    }
    return badges.length > 0 ? `<div class="badges">${badges.join('')}</div>` : '';
}

// The big-drift facts block (review-queue buildReviewDisplayContext →
// shared-core assessMergeDrift): the identity fields that move are
// already rows above; this names the rung that matched the two records,
// the hard facts that still agree, and the two pages the owner can open
// to see for himself. Only on a card whose merge is withheld for drift.
function renderReviewDriftFacts(display = {}) {
    const drift = display && display.bigDrift && typeof display.bigDrift === 'object' ? display.bigDrift : null;
    if (!drift) return '';
    const labels = { title: 'title', startDay: 'start day', bar: 'venue', url: 'event link', location: 'pin' };
    const moved = (Array.isArray(drift.fields) ? drift.fields : [])
        .map((entry) => `${labels[entry.field] || entry.field}${entry.kind === 'rename' ? ' (renamed — no shared word)' : entry.field === 'location' && Number.isFinite(entry.km) ? ` (moved ${entry.km >= 1 ? `${entry.km.toFixed(1)} km` : `${Math.round(entry.km * 1000)} m`})` : ''}`);
    const rows = [
        `<div class="fact"><span class="fact-k">moves</span><span class="fact-v warn">${moved.length > 0 ? escapeHtmlText(moved.join(' · ')) : '—'}</span></div>`,
        `<div class="fact"><span class="fact-k">matched as one event by</span><span class="fact-v">${escapeHtmlText(drift.matchedBy || 'unknown')}</span></div>`,
        `<div class="fact"><span class="fact-k">still agrees on</span><span class="fact-v">${Array.isArray(drift.agree) && drift.agree.length > 0 ? escapeHtmlText(drift.agree.join(' · ')) : '<span class="none">nothing</span>'}</span></div>`,
        `<div class="fact"><span class="fact-k">scraped from</span><span class="fact-v">${drift.sourcePageUrl ? reviewAnchor(drift.sourcePageUrl, reviewUrlLabel(drift.sourcePageUrl, 60)) : '<span class="none">∅</span>'}</span></div>`,
        `<div class="fact"><span class="fact-k">calendar link</span><span class="fact-v">${drift.calendarUrl ? reviewAnchor(drift.calendarUrl, reviewUrlLabel(drift.calendarUrl, 60)) : '<span class="none">∅</span>'}</span></div>`
    ];
    return `<div class="drift"><div class="drift-head">🧭 Big drift — nothing is written until you decide</div>${rows.join('')}</div>`;
}

// An aggregator's copy that the site it points at does not list
// (review-queue buildReviewDisplayContext → shared-core
// reconcileAggregatorPointers): what the aggregator says, where it points,
// what that site lists, the nearest event there — and, when the copy wore
// another night's flyer, whose picture that was.
function renderReviewPointerFacts(display = {}) {
    const unbacked = display && display.aggregatorUnbacked && typeof display.aggregatorUnbacked === 'object' ? display.aggregatorUnbacked : null;
    const reused = display && display.imageReusedFrom && typeof display.imageReusedFrom === 'object' ? display.imageReusedFrom : null;
    const lone = display && display.loneCrawl && typeof display.loneCrawl === 'object' ? display.loneCrawl : null;
    if (!unbacked && !reused && !lone) return '';
    const rows = [];
    if (lone) {
        // The page the crawl reached and the lines around the name, as the
        // model saw them: the owner judges whether a night is really there.
        rows.push(`<div class="fact"><span class="fact-k">read from</span><span class="fact-v">${lone.page ? reviewAnchor(lone.page, reviewUrlLabel(lone.page, 60)) : '<span class="none">∅</span>'}</span></div>`);
        rows.push(`<div class="fact"><span class="fact-k">dated</span><span class="fact-v warn">${escapeHtmlText(lone.day || 'undated')} — ${escapeHtmlText(lone.reason || 'no date is stated beside its name')}</span></div>`);
        const near = Array.isArray(lone.near) ? lone.near.filter(Boolean) : [];
        rows.push(`<div class="fact"><span class="fact-k">around the name</span><span class="fact-v">${near.length > 0 ? `<ul class="evidence">${near.map((line) => `<li>${escapeHtmlText(line)}</li>`).join('')}</ul>` : '<span class="none">the name is not in the page\'s text</span>'}</span></div>`);
    }
    if (unbacked) {
        rows.push(`<div class="fact"><span class="fact-k">${escapeHtmlText(unbacked.aggregator || 'aggregator')} says</span><span class="fact-v">${escapeHtmlText(unbacked.day || 'undated')}</span></div>`);
        rows.push(`<div class="fact"><span class="fact-k">points at</span><span class="fact-v">${unbacked.link ? reviewAnchor(unbacked.link, reviewUrlLabel(unbacked.link, 60)) : escapeHtmlText(unbacked.site || '∅')}</span></div>`);
        const sameNight = Array.isArray(unbacked.sameNight) ? unbacked.sameNight : [];
        const otherNights = unbacked.kind === 'venue-other-night' && Array.isArray(unbacked.otherNights) ? unbacked.otherNights : [];
        if (otherNights.length > 0) {
            // The venue's own calendar lists this party on another night.
            const describe = (entry) => `${entry.url ? reviewAnchor(entry.url, escapeHtmlText(entry.title || 'event')) : escapeHtmlText(entry.title || 'event')} · ${escapeHtmlText(entry.day || '')}${entry.bar ? ` · ${escapeHtmlText(entry.bar)}` : ''}`;
            rows.push(`<div class="fact"><span class="fact-k">${escapeHtmlText(unbacked.source || 'the venue')} lists it on</span><span class="fact-v warn">${otherNights.map(describe).join(' · ')} — and nothing by that name on ${escapeHtmlText(unbacked.day || 'that night')}</span></div>`);
        } else if (sameNight.length > 0) {
            // A same-DAY neighbour hours away is not "that night": a 4pm tea
            // beside a 10pm party. Each entry says its hour and the distance.
            const allClose = sameNight.every((entry) => Number.isFinite(entry.hoursApart) && Math.abs(entry.hoursApart) < 3);
            const describe = (entry) => {
                const name = entry.url ? reviewAnchor(entry.url, escapeHtmlText(entry.title || 'event')) : escapeHtmlText(entry.title || 'event');
                const far = Number.isFinite(entry.hoursApart) && Math.abs(entry.hoursApart) >= 3;
                const when = far ? ` (${escapeHtmlText(entry.clock || '')}, ${Math.round(Math.abs(entry.hoursApart))} h ${entry.hoursApart < 0 ? 'before' : 'after'} this copy's ${escapeHtmlText(unbacked.claimClock || 'start')})` : '';
                return `${name}${entry.bar ? ` · ${escapeHtmlText(entry.bar)}` : ''}${when}`;
            };
            rows.push(`<div class="fact"><span class="fact-k">${allClose ? 'that night' : 'that day'} the site lists</span><span class="fact-v warn">${sameNight.map(describe).join(' · ')} — not folded with this copy: one event or two?</span></div>`);
        } else {
            rows.push(`<div class="fact"><span class="fact-k">that site lists</span><span class="fact-v warn">${escapeHtmlText(`${unbacked.siteEvents} event${unbacked.siteEvents === 1 ? '' : 's'} (read by ${unbacked.source || 'its source'} this run) — none that night`)}</span></div>`);
        }
        const nearest = unbacked.nearest;
        if (sameNight.length === 0 && otherNights.length === 0) rows.push(`<div class="fact"><span class="fact-k">nearest there</span><span class="fact-v">${nearest ? `${nearest.url ? reviewAnchor(nearest.url, escapeHtmlText(nearest.title || 'event')) : escapeHtmlText(nearest.title || 'event')} · ${escapeHtmlText(nearest.day || '')}${nearest.bar ? ` · ${escapeHtmlText(nearest.bar)}` : ''}` : '<span class="none">nothing</span>'}</span></div>`);
    }
    if (reused) {
        rows.push(`<div class="fact"><span class="fact-k">its picture</span><span class="fact-v warn">${reused.image ? reviewAnchor(reused.image, 'the flyer') : 'the flyer'} of ${reused.url ? reviewAnchor(reused.url, escapeHtmlText(reused.title || 'another event')) : escapeHtmlText(reused.title || 'another event')} (${escapeHtmlText(reused.day || 'another night')}, ${escapeHtmlText(reused.source || 'its source')}) — cleared</span></div>`);
    }
    const head = lone && !unbacked ? '🧭 The only event read off a crawled page — nothing is written until you decide' : '🧭 An aggregator\'s copy — nothing is written until you decide';
    return `<div class="drift"><div class="drift-head">${head}</div>${rows.join('')}</div>`;
}

function renderReviewEvidence(lines) {
    const list = Array.isArray(lines) ? lines.filter(Boolean).slice(0, 6) : [];
    if (list.length === 0) return '';
    return `<ul class="evidence">${list.map((line) => `<li>${escapeHtmlText(line)}</li>`).join('')}</ul>`;
}

// The notes the phone would write, as labelled rows (the real parser, not a
// line splitter), behind one collapsed disclosure.
function renderReviewNotes(notes, ctx) {
    const text = typeof notes === 'string' ? notes.trim() : '';
    if (!text) return '';
    const core = ctx && ctx.core;
    let fields = null;
    if (core && typeof core.parseNotesIntoFields === 'function') {
        try {
            fields = core.parseNotesIntoFields(text);
        } catch (error) {
            fields = null;
        }
    }
    const entries = fields && typeof fields === 'object' && Object.keys(fields).length > 0
        ? Object.keys(fields).map((key) => [key, String(fields[key] == null ? '' : fields[key])])
        : text.split('\n').filter(Boolean).map((line) => {
            const index = line.indexOf(':');
            return index > 0 ? [line.slice(0, index).trim(), line.slice(index + 1).trim()] : ['', line.trim()];
        });
    const rows = entries.map(([key, value]) => {
        const shown = value.length > 160 ? `${value.slice(0, 160)}… (${value.length} chars)` : value;
        return `<tr><th>${escapeHtmlText(key)}</th><td>${escapeHtmlText(shown)}</td></tr>`;
    }).join('');
    return `<details class="notes"><summary>📝 Calendar notes (${entries.length})</summary><table>${rows}</table></details>`;
}

function renderReviewThumb(display = {}, fallbackImage = '') {
    const image = String(display.image || fallbackImage || '').trim();
    if (!image) return '';
    const orientation = display.imageOrientation && display.imageOrientation !== 'unknown' ? display.imageOrientation : '';
    const dims = display.imageDimensions && display.imageDimensions.width && display.imageDimensions.height ? display.imageDimensions : null;
    const repeat = Number(display.imageRepeatCount) || 0;
    const placeholder = repeat >= 3;
    // Tap-to-enlarge is wired by the page (a tap that did not become a
    // swipe), so no inline handler here.
    return `<div class="thumb${orientation ? ` ${orientation}` : ''}${placeholder ? ' placeholder' : ''}"><img src="${escapeHtmlText(image)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.parentNode.style.display='none'"${dims ? ` style="aspect-ratio:${dims.width}/${dims.height}"` : ''}>${placeholder ? `<div class="thumb-badge">🖼️ placeholder ×${repeat}</div>` : ''}</div>`;
}

// Why an event is on the site, in the owner's words rather than the
// pipeline's bearSource vocabulary (owner 2026-11-14: "make the tags
// clearer"). A kept card's swipe never changes this; it is information.
function describeBearSource(source) {
    const raw = String(source || '').trim();
    const inner = (raw.match(/\((.*)\)\s*$/) || [])[1] || '';
    const stamp = (inner.match(/verdict store (\d{4}-\d{2}-\d{2})/) || [])[1] || '';
    const when = stamp ? ` on ${new Date(`${stamp}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}` : '';
    if (/^manual-bear\b/.test(raw)) return `🐻 bear, because you said so${when}`;
    if (/^manual-tagged\b/.test(raw)) return `🏷 not bear, kept because you tagged it${when}`;
    if (/^manual-not-bear\b/.test(raw)) return `🚫 not bear, you said so${when}`;
    if (/^tagged\b/.test(raw)) {
        const why = inner.replace(/^(?:ai|keyword):\s*/i, '').replace(/^bear-run:\s*/i, 'during a bear run: ').replace(/^bear-crowd:\s*/i, '');
        return `🏷 not bear, kept for its tags${why ? `: ${escapeHtmlText(why)}` : ''}`;
    }
    if (/^keyword\b/.test(raw)) return '🐻 bear: a bear word in its name or description';
    if (/^ai\b/.test(raw)) return '🐻 bear: the AI read it as bear';
    if (/^config\b/.test(raw)) return '🐻 bear: every event from this source counts';
    if (/^poster\b/.test(raw)) return '🐻 bear: a bear word on its own poster, at a bar you marked bear';
    return `🐻 bear — ${escapeHtmlText(raw)}`;
}

// The tags line: what approving writes, and which tags keep a not-bear
// event on the site (EVENT_TAGS `keeps`) versus only describe it.
function describeEventTags(tags, dropped, bear, by = {}) {
    const list = (Array.isArray(tags) ? tags : []).filter(Boolean);
    if (list.length === 0) return '';
    let vocabulary = {};
    try { vocabulary = require(path.join(repoRoot, 'scripts', 'event-schema')).EventSchema.EVENT_TAGS || {}; } catch (_) { vocabulary = {}; }
    // Who gave each tag, in a word: "you" (your own verdict on the party),
    // "festival" (derived from a bear run's dates), "rule" (a tag only you
    // give, stamped here by a rule on the bar's mark), "AI" (a word in the
    // event's text that the AI confirmed). Read from the vocabulary's `who`
    // and the card's own stored verdict; nothing is guessed past that.
    const ownerTags = new Set(Array.isArray(by.ownerTags) ? by.ownerTags : []);
    const source = String(by.bearSource || '').trim();
    const decider = (tag, entry) => {
        if (ownerTags.has(tag)) return 'you';
        if (entry.who === 'derived') return 'festival';
        if (entry.who === 'owner') return new RegExp(`^tagged\\s*\\(\\s*${tag}\\b`).test(source) ? 'rule' : 'you';
        return entry.who === 'machine' ? 'AI' : '';
    };
    // Tags are chips of their own shape (square, small capitals), never the
    // round link chips: they are facts about the night, not links. On a
    // not-bear night the orange ones are what keeps it on the site.
    const named = list.map((tag) => {
        const entry = vocabulary[tag] || {};
        const who = decider(tag, entry);
        return `<span class="tag-chip${entry.keeps && !bear ? ' keeps' : ''}" data-tag="${escapeHtmlText(tag)}">${escapeHtmlText(entry.label || tag)}${who ? `<span class="by">${who}</span>` : ''}</span>`;
    }).join('');
    const keeps = list.some((tag) => vocabulary[tag] && vocabulary[tag].keeps);
    // On a bear event a tag only describes (owner, 2026-11-19, reading
    // "leather (bold keeps a not-bear night on the site)" on a bear card:
    // "Why is this leather and not bear?").
    if (bear) return `<span class="bear-tags">🏷 Approving saves: ${named}</span>`;
    const lead = dropped ? '🏷 Tags it would carry' : '🏷 Approving saves';
    return `<span class="bear-tags">${lead}: ${named}${keeps && !dropped ? '<span class="tag-note">orange keeps a not-bear night on the site</span>' : ''}</span>`;
}

// The bear check, as information: what the run decided and why, plus any
// verdict already stored. The verdict itself is a gesture, never a button —
// on a dropped card the swipe IS the verdict; on a kept card, rejecting with
// the "not bear" chip records one (one gesture, both stores).
function renderReviewBearRow(display = {}, proposal = {}) {
    const stored = display.bearVerdict === 'bear' || display.bearVerdict === 'tagged' || display.bearVerdict === 'not_bear' ? display.bearVerdict : null;
    const storedTags = Array.isArray(display.bearVerdictTags) ? display.bearVerdictTags : [];
    const eventTags = Array.isArray(display.tags) ? display.tags : [];
    // A maybe is the owner's own "not now": the party is held out of the
    // calendar and waits on the Maybes tab. It is never shown as a verdict.
    const maybe = !stored && display.maybe && typeof display.maybe === 'object' ? display.maybe : null;
    let state;
    if (proposal.kind === 'dropped') {
        const raw = String(proposal.dropReason || '');
        const reason = raw.replace(/^ai:\s*/i, 'AI: ');
        // A removed night is not a bear verdict (shared-core
        // withholdRemovedNights): the row says what happened and how to
        // bring the night back.
        state = proposal.removedNight ? `🕳️ ${reason.replace(/^removed night:\s*/i, '')}. Swipe 🐻 to bring it back`
            : !/^manual store: maybe\b/.test(raw) ? `🚫 dropped as not bear${reason ? ` — ${reason}` : ''}`
            : maybe ? '🤔 held out of the calendar — your maybe'
            : '🤔 held as a maybe when this run read it — the next run judges it afresh';
    } else if (display.bearReview) {
        state = `🐻 kept, but ${display.bearReview}`;
    } else if (display.bearSource) {
        state = describeBearSource(display.bearSource);
    } else {
        state = '🐻 bear (no check recorded)';
    }
    const storedLabel = stored === 'bear' ? '🐻 bear' : stored === 'tagged' ? `🏷 kept for ${escapeHtmlText(storedTags.join(', ') || 'its tags')}` : '🚫 not bear';
    const readsBear = proposal.kind !== 'dropped' && !display.bearReview && !/^(?:manual-)?tagged\b|^manual-not-bear\b/.test(String(display.bearSource || '').trim());
    const tagText = describeEventTags(eventTags, proposal.kind === 'dropped', readsBear, { ownerTags: storedTags, bearSource: display.bearSource });
    const storedText = stored
        ? `<span class="bear-stored">you said: ${storedLabel}${display.bearVerdictStampedAt ? ` (${escapeHtmlText(reviewProseDay(reviewStampDay(display.bearVerdictStampedAt), null, proposal.startDate))})` : ''}${display.bearVerdictOn ? ` — on the same party, listed as “${escapeHtmlText(display.bearVerdictOn)}”` : ''}${display.bearVerdictVia ? ` — on the same night, listed${display.bearVerdictVia.source ? ` by ${escapeHtmlText(display.bearVerdictVia.source)}` : ''} as “${escapeHtmlText(display.bearVerdictVia.title || '')}”` : ''}</span>`
        : '';
    const maybeText = maybe
        ? `<span class="bear-stored">🤔 you parked this as a maybe${maybe.stampedAt ? ` (${escapeHtmlText(reviewProseDay(reviewStampDay(maybe.stampedAt), null, proposal.startDate))})` : ''}${maybe.on ? ` — on the same party, listed as “${escapeHtmlText(maybe.on)}”` : ''} — nothing is written until you answer</span>`
        : '';
    // What speaks for the event (owner 2026-11-10: "keep some type of bear
    // bar and fat picture notices/qualifications"). Facts, never a verdict:
    // the bar's scene is the owner's own mark on his bars list, and the flyer
    // look is a machine's.
    const notices = [];
    const bar = display.barNotice && typeof display.barNotice === 'object' ? display.barNotice : null;
    if (bar && bar.bar) {
        const parties = (Number(bar.kept) || 0) + (Number(bar.dropped) || 0);
        const listed = bar.scene === 'bear' ? 'A bear bar on your list' : bar.scene === 'leather' ? 'A leather bar on your list' : bar.scene === 'adjacent' ? 'A bear-adjacent bar on your list' : 'On your bars list';
        notices.push(`🍺 ${listed}: ${bar.bar}.${bar.ownSite ? ' Read from its own site.' : ''}${parties > 0 ? ` This run kept ${Number(bar.kept) || 0} of its ${parties} ${parties === 1 ? 'party' : 'parties'}.` : ''}`);
    }
    const flyer = display.flyerNotice && typeof display.flyerNotice === 'object' ? display.flyerNotice : null;
    if (flyer) {
        const who = flyer.heavyset && flyer.bigBearded ? 'a heavyset, big bearded man' : flyer.heavyset ? 'a heavyset man' : 'a big bearded man';
        notices.push(`🧔 The flyer shows ${who}${flyer.description ? ` — “${flyer.description}”` : ''} (a machine look)`);
    }
    // A kept card whose only bear word is one another scene also uses, and
    // whose flyer shows that other scene. Says what the machine saw; the
    // card stays an ordinary kept card and the swipe is still his.
    const picture = proposal.kind !== 'dropped' && display.pictureNotice && typeof display.pictureNotice === 'object' ? display.pictureNotice : null;
    if (picture && picture.shows) {
        const words = Array.isArray(picture.words) && picture.words.length > 0 ? `“${picture.words.join('”, “')}”` : 'one word';
        notices.push(`🎭 Its only bear word is ${words}, and the flyer shows ${picture.shows}${picture.seen ? ` — “${picture.seen}”` : ''} (a machine look)`);
    }
    // A kept card whose bear wording is on the poster only: the page text
    // never said it, a machine read it off the picture. The flyer is on the
    // card, so he can check the words against it.
    const flyerWords = proposal.kind !== 'dropped' && Array.isArray(display.flyerWordsNotice) ? display.flyerWordsNotice.filter(Boolean) : [];
    if (flyerWords.length > 0) {
        notices.push(`🖼️ The bear wording is only on the flyer: “${flyerWords.join('”, “')}” (read off the picture by a machine)`);
    }
    // A pin far from where the same bar's other saved nights stand: both
    // points, neither picked (SharedCore.stampPinsElsewhereForBar).
    const pinElsewhere = proposal.kind !== 'dropped' && display.pinNotice && typeof display.pinNotice === 'object' && Array.isArray(display.pinNotice.others) ? display.pinNotice : null;
    if (pinElsewhere && pinElsewhere.others.length > 0) {
        const first = pinElsewhere.others[0];
        const more = (Number(pinElsewhere.count) || pinElsewhere.others.length) - 1;
        notices.push(`📍 This map point (${pinElsewhere.pin}) is ${first.km} km from where ${pinElsewhere.bar} stands on your other saved nights: “${first.title}” ${first.day} at ${first.pin}${more > 0 ? `, and ${more} more` : ''}. One of them is off.`);
    }
    const noticeHtml = notices.map((line) => `<div class="bear-notice">${escapeHtmlText(line)}</div>`).join('');
    return `<div class="bear-row"><div class="bear-state">${escapeHtmlText(state)}${tagText ? ` ${tagText}` : ''}${storedText ? ` ${storedText}` : ''}${maybeText ? ` ${maybeText}` : ''}</div>${noticeHtml}</div>`;
}

function renderReviewBarCard(entry, ctx = {}) {
    const proposal = entry.proposal || {};
    const adapter = ctx.adapter;
    const core = ctx.core;
    const city = String(proposal.city || '');
    const cityName = adapter ? adapter.getCityDisplayNameForMaps(city) : city;
    let distance = '';
    if (core && typeof core.getCityCenterCoordinatePair === 'function') {
        const center = core.getCityCenterCoordinatePair(city);
        const km = center ? core.coordinatePairDistanceKm(center, proposal.coordinates) : null;
        if (Number.isFinite(km)) distance = `${core.formatEvidenceDistance(km)} from ${cityName || 'the city'} center`;
    }
    const facts = [distance, proposal.signals && proposal.signals.length ? `seen as ${proposal.signals.join(', ')}` : ''].filter(Boolean);
    // One night listed by two sources is one line here.
    const seenSources = new Set();
    const sources = (proposal.sourceEvents || []).map((event) => {
        const parts = reviewDateParts(event.date, null);
        return `<li>${escapeHtmlText(event.title || '')}${parts ? ` <span class="muted">— ${escapeHtmlText(parts.day)}</span>` : ''}</li>`;
    }).filter((line) => !seenSources.has(line) && seenSources.add(line)).join('');
    // The distance from the centre is on the face already: its evidence
    // line would say it a second time.
    const evidence = (Array.isArray(proposal.evidence) ? proposal.evidence : []).filter((line) => !(distance && /^pin is [\d.,]+ k?m from .* cent(?:er|re)$/i.test(String(line || '').trim())));
    const embed = adapter ? adapter.buildOsmEmbedUrl(proposal.coordinates) : '';
    return `<div class="card-body">
  <div class="kind kind-bar">🏳️‍🌈 New bar</div>
  <h2>${escapeHtmlText(proposal.name)}</h2>
  ${renderReviewRouteLine(ctx, { bar: proposal.name, address: proposal.address, city, coordinates: proposal.coordinates })}
  ${facts.length ? `<div class="line muted">${escapeHtmlText(facts.join(' · '))}</div>` : ''}
  <div class="chips">${reviewChip(ctx, 'website', '🔗', proposal.website)}${reviewChip(ctx, 'instagram', '📸', adapter ? adapter.normalizeInstagramChipUrl(proposal.instagram) : proposal.instagram)}</div>
  ${embed ? `<div class="map"><iframe src="${escapeHtmlText(embed)}" loading="lazy" title="map"></iframe></div>` : ''}
  ${sources ? `<div class="label">Events seen here</div><ul class="sources">${sources}</ul>` : ''}
  ${renderReviewEvidence(evidence)}
</div>`;
}

// One card's HTML. `entry.proposal` is the decision snapshot (what gets
// stored); `entry.display` is everything else the owner needs to judge it,
// read from the full analyzed event at deck time and absent on entries
// re-rendered from a stored snapshot. `ctx` = { adapter, core } for the maps
// URL builders, link labels and distances; every part degrades without it.
// A card the owner already judged, back because the scraper now shows
// something else for it (tools/review-queue.js attaches `prior`): say so,
// with the earlier reason and what changed, so a fix gets its second look
// with the first verdict in view.
const REVIEW_PRIOR_FIELD_WORDS = { startDate: 'start', endDate: 'end', location: 'pin', url: 'event page', bar: 'venue', image: 'picture' };
function renderReviewPriorRow(prior, proposal = {}) {
    if (!prior || (prior.verdict !== 'reject' && prior.verdict !== 'approve')) return '';
    const when = prior.stampedAt ? reviewProseDay(reviewStampDay(prior.stampedAt), null, proposal.startDate) : '';
    const reason = prior.reason
        ? [Array.isArray(prior.reason.tags) ? prior.reason.tags.join(', ') : '', prior.reason.text || ''].filter(Boolean).join(' — ')
        : '';
    // The fields in the words the change rows use, never their code names
    // ("startDate, endDate" → "start, end").
    const fieldWords = (field) => (REVIEW_PRIOR_FIELD_WORDS[field] || REVIEW_CHANGE_LABELS[field] || REVIEW_NOTES_LABELS[field] || String(field).replace(/([a-z])([A-Z])/g, '$1 $2')).toLowerCase();
    const changed = Array.isArray(prior.drift) && prior.drift.length > 0 ? prior.drift.map(fieldWords).join(', ') : '';
    const drift = prior.night ? (changed || 'nothing visible') : (changed ? `changed since: ${changed}` : 'nothing changed');
    // A decision on another night of the same party: this night is on the
    // deck only because it looks different (a new flyer, another host).
    const what = prior.night ? ` this party's ${escapeHtmlText(reviewProseDay(prior.night, proposal.timezone, proposal.startDate))} night` : ' this';
    const back = prior.night ? 'This night differs' : 'Back for a second look';
    return `<div class="prior">↩︎ You ${prior.verdict === 'reject' ? 'rejected' : 'approved'}${what}${when ? ` on ${escapeHtmlText(when)}` : ''}${reason ? ` — “${escapeHtmlText(reason)}”` : ''}. ${back}: ${escapeHtmlText(drift)}.</div>`;
}

// Calendar link memory on a NEW card: the link came from an earlier
// night of this party, or there is none anywhere — which is the moment a
// paste into any occurrence pays off for every later night.
function renderReviewLinkHistory(entry, proposal, display) {
    if (!entry || entry.kind !== 'new') return '';
    const history = display && display.linkHistory && typeof display.linkHistory === 'object' ? display.linkHistory : null;
    if (!history) return '';
    if (history.website && (history.website === proposal.url || history.website === proposal.ticketUrl)) {
        return `<div class="line muted">🔗 link inherited from the calendar's ${escapeHtmlText(history.from || 'earlier')} night of this party</div>`;
    }
    if (!proposal.url && !proposal.ticketUrl && history.occurrences > 0) {
        return `<div class="line muted">🔗 no link on this row or on the calendar's ${history.occurrences} earlier night${history.occurrences === 1 ? '' : 's'} of this party — paste one into any occurrence and later nights inherit it</div>`;
    }
    return '';
}

// A "gone from its source" card: the saved event as the calendar holds
// it, the source's read this run (how many events, how far ahead), how
// many runs it has been missing, why it is here (gone / the extra copy of
// a twin / moved / date moved), what the site lists instead that night,
// the same name on other nights, and the audit's deep check when there is
// one. Left swipe = take it off (the phone removes it on the next execute);
// right swipe = keep it.
function renderReviewGoneCard(entry, ctx = {}) {
    const p = entry && entry.proposal ? entry.proposal : {};
    const adapter = ctx.adapter;
    const tz = p.timezone || null;
    const wholeDay = p.isAllDay ? 'all-day' : '';
    const dateLine = formatReviewDateLine(p.startDate, p.endDate, tz, { wholeDay });
    const cityConfig = adapter && adapter.cities && p.city ? adapter.cities[p.city] : null;
    const calendarName = cityConfig && typeof cityConfig.calendar === 'string' ? cityConfig.calendar : '';
    const horizon = p.horizonDay ? reviewDateParts(`${p.horizonDay}T12:00:00Z`, 'UTC') : null;
    // The streak counts runs that matched nothing to THIS saved record.
    // For a gone or date-moved card that is "the site has not listed it";
    // for an extra copy or a moved night the site DOES list it (the next
    // line says so), and "not listed for 66 runs" above "the site does
    // list it" was the card contradicting itself (BEEFMINCE: BOATMINCE,
    // SUNDAY BEER BUST of Jan 17, deck of 2026-12-31).
    const readLine = `${escapeHtmlText(p.source || p.host || 'the source')} read ${escapeHtmlText(p.host || p.site || '')} this run — ${Number(p.siteEvents) || 0} event${Number(p.siteEvents) === 1 ? '' : 's'}${horizon ? `, listings through ${escapeHtmlText(horizon.day)}` : ''} — and ${p.reason === 'duplicate' || p.reason === 'moved' ? 'the run has matched nothing to this saved copy' : 'has not listed this one'} for <b>${Number(p.misses) || 0} run${Number(p.misses) === 1 ? '' : 's'}</b> in a row`;
    const reasonLine = p.reason === 'duplicate' && p.duplicateOf
        ? `<div class="line">👯 The site does list it — and the run matched that to the saved “${escapeHtmlText(p.duplicateOf.title || '')}” (${escapeHtmlText(String(p.duplicateOf.uid || '').slice(0, 8))}…). This record (${escapeHtmlText(String(p.uid || '').slice(0, 8))}…) is the extra copy.</div>`
        : p.reason === 'moved'
        ? '<div class="line">📍 The site lists it that night at another place — it moved, or the saved place is wrong. The new place is on its own card.</div>'
        : p.reason === 'date-moved'
        ? '<div class="line">📆 The site lists the same name on other nights only — the date moved, or this night is over.</div>'
        : '';
    const night = (row) => {
        const parts = reviewDateParts(row.startDate, tz);
        return parts ? parts.time : '';
    };
    const sameNight = Array.isArray(p.instead && p.instead.sameNight) ? p.instead.sameNight : [];
    const sameTitle = Array.isArray(p.instead && p.instead.sameTitle) ? p.instead.sameTitle : [];
    const insteadRows = sameNight.map((row) => {
        const flag = row.samePlace && row.similar ? ' <span class="muted">— same place, same name</span>'
            : row.samePlace ? ' <span class="muted">— same place</span>'
            : row.similar ? ' <span class="muted">— similar name, other place</span>'
            : row.dropped ? ' <span class="muted">— dropped as not bear</span>' : '';
        return `<li>${escapeHtmlText(row.title || '')}${night(row) ? ` <span class="muted">${escapeHtmlText(night(row))}</span>` : ''}${row.bar ? ` <span class="muted">at ${escapeHtmlText(row.bar)}</span>` : ''}${flag}</li>`;
    }).join('');
    const movedRows = sameTitle.map((row) => {
        const parts = reviewDateParts(row.startDate, tz);
        return `<li>${escapeHtmlText(row.title || '')}${parts ? ` <span class="muted">— ${escapeHtmlText(parts.day)}</span>` : ''}${row.bar ? ` <span class="muted">at ${escapeHtmlText(row.bar)}</span>` : ''}</li>`;
    }).join('');
    // Labels only. "The site removed it" is said when the check names its
    // proof; a bare "site-removed" from before 2026-11-09 only ever meant
    // "the title was not in the text read". The proof the card rests on
    // (its own page answers 404/410, the listing covers the day, the site
    // lists it elsewhere that night) gets its own line.
    const deepWords = p.deepCheck && p.deepCheck.verdict === 'site-removed'
        ? (p.deepCheck.proof ? 'the site removed it' : 'not found in the text read (no proof by itself)')
        : p.deepCheck && p.deepCheck.verdict === 'still-listed' ? 'the site still lists it'
        : p.deepCheck && p.deepCheck.verdict === 'unknown' ? 'could not tell — the site’s own pages did not settle it either way'
        : (p.deepCheck ? p.deepCheck.verdict : '');
    const deepLine = p.deepCheck && p.deepCheck.verdict
        ? `<div class="line muted">🔎 deep check${p.deepCheck.at ? ` (${escapeHtmlText(reviewProseDay(reviewStampDay(p.deepCheck.at), null, p.startDate))})` : ''}: ${escapeHtmlText(deepWords)}</div>`
        : '';
    const proofLine = p.proof && p.proof.detail ? `<div class="line">🧾 Proof: ${escapeHtmlText(String(p.proof.detail))}</div>` : '';
    const deep = `${proofLine}${deepLine}`;
    const chips = [
        reviewChip(ctx, 'website', '🔗', p.url),
        reviewChip(ctx, 'tickets', '🎟', p.ticketUrl),
        p.cover ? `<span class="chip">💵 ${escapeHtmlText(p.cover)}</span>` : ''
    ].filter(Boolean).join('');
    const description = String(p.description || '');
    return `<div class="card-body">
  ${renderReviewThumb({}, p.image)}
  <div class="kind-row"><span class="kind kind-gone">🕳️ ${p.reason === 'duplicate' ? 'Extra copy of a saved event' : 'Gone from its source'}</span><span class="muted reason">← take it off the calendar · → keep it</span></div>
  <h2>${escapeHtmlText(p.title)}</h2>
  <div class="line">📅 ${escapeHtmlText(dateLine)}</div>
  ${renderReviewRouteLine(ctx, { bar: p.bar, address: p.address, city: p.city, coordinates: p.location })}
  <div class="line muted">${calendarName ? `📱 ${escapeHtmlText(calendarName)} · ` : ''}saved event ${escapeHtmlText(String(p.uid || '').slice(0, 8))}…</div>
  <div class="line">${readLine}</div>
  ${reasonLine}
  ${deep}
  ${insteadRows ? `<div class="label">That night the site lists</div><ul class="sources">${insteadRows}</ul>` : '<div class="line muted">That night the site lists nothing.</div>'}
  ${movedRows ? `<div class="label">Same name on other nights</div><ul class="sources">${movedRows}</ul>` : ''}
  ${chips ? `<div class="chips">${chips}</div>` : ''}
  ${description ? `<div class="desc clamped">${escapeHtmlText(description)}</div>${description.length > 220 ? '<div class="desc-more">… more</div>' : ''}` : ''}
</div>`;
}

// A "you said both" card: the verdict store holds this party both ways
// (tools/review-queue.js buildDeck, kind verdict-conflict), so no stored
// verdict applies and the run judged the row itself. The run's own row —
// flyer, date, place, links — so he recognises the party, then every stored
// entry side by side: the verdict, the day he gave it, the spelling it was
// given on. Right swipe = bear, left = not bear; one settle replaces every
// entry. No "later": a conflict the store keeps is a verdict it withholds.
function renderReviewVerdictConflictCard(entry, ctx = {}) {
    const p = entry && entry.proposal ? entry.proposal : {};
    const display = entry && entry.display ? entry.display : {};
    const adapter = ctx.adapter;
    const tz = p.timezone || null;
    const dateLine = formatReviewDateLine(p.startDate, p.endDate, tz, {});
    const cityConfig = adapter && adapter.cities && p.city ? adapter.cities[p.city] : null;
    const calendarName = cityConfig && typeof cityConfig.calendar === 'string' ? cityConfig.calendar : '';
    const sourceBits = [
        display.parserName || p.source || 'unknown source',
        display.pageHost ? `from ${display.pageHost}` : '',
        calendarName ? `📱 ${calendarName}` : ''
    ].filter(Boolean);
    const tiles = (Array.isArray(p.hits) ? p.hits : []).map((hit) => {
        const bear = hit.verdict === 'bear' || hit.verdict === 'tagged';
        const tileLabel = hit.verdict === 'bear' ? '🐻 bear' : hit.verdict === 'tagged' ? `🏷 kept for ${escapeHtmlText((Array.isArray(hit.tags) ? hit.tags : []).join(', ') || 'its tags')}` : '🚫 not bear';
        const when = hit.stampedAt ? reviewProseDay(reviewStampDay(hit.stampedAt), null, p.startDate) : '';
        const spelling = hit.title && hit.title !== p.title ? `as “${escapeHtmlText(hit.title)}”` : 'on this title';
        return `<div class="verdict ${bear ? 'is-bear' : 'is-not-bear'}"><b>${tileLabel}</b><small>you said${when ? ` on ${escapeHtmlText(when)}` : ''}<br>${spelling}${hit.venue && hit.venue !== p.bar ? `<br>at ${escapeHtmlText(hit.venue)}` : ''}</small></div>`;
    }).join('');
    const how = p.matchedBy === 'party' ? 'the same party under different spellings' : 'the same title at this place';
    const chips = [
        reviewChip(ctx, 'website', '🔗', p.url),
        reviewChip(ctx, 'tickets', '🎟', p.ticketUrl),
        p.cover ? `<span class="chip">💵 ${escapeHtmlText(p.cover)}</span>` : ''
    ].filter(Boolean).join('');
    const description = String(p.description || '');
    return `<div class="card-body">
  ${renderReviewThumb(display, p.image)}
  <div class="kind-row"><span class="kind kind-conflict">⚖️ You said both</span><span class="muted reason">→ bear · ← not bear${p.occurrences > 1 ? ` · ${p.occurrences} rows this run` : ''}</span></div>
  <h2>${escapeHtmlText(p.title)}</h2>
  ${dateLine ? `<div class="line">📅 ${escapeHtmlText(dateLine)}</div>` : ''}
  ${renderReviewRouteLine(ctx, { bar: p.bar, address: p.address, city: p.city, coordinates: p.location, barSource: display.barSource, check: display.placeCheck })}
  <div class="line muted">${escapeHtmlText(sourceBits.join(' · '))}</div>
  ${chips ? `<div class="chips">${chips}</div>` : ''}
  <div class="verdicts">${tiles}</div>
  <div class="line muted">Two verdicts on ${escapeHtmlText(how)}, so neither applies: the run judged this row itself${p.runSaid ? ` (${escapeHtmlText(p.runSaid)})` : ''}. Your swipe replaces both, and the next run honours it.</div>
  ${description ? `<div class="desc clamped">${escapeHtmlText(description)}</div>${description.length > 220 ? '<div class="desc-more">… more</div>' : ''}` : ''}
</div>`;
}

// A "left out, date not settled" card (tools/review-queue.js buildDeck, kind
// undated): the reader's start date contradicted the words it quoted for it
// and nothing else on the page dated the record, so the run left it out.
// The card only informs — the title, the page, the date read, the words
// quoted — and says so. Either swipe records that he has seen it; nothing
// is written, removed or changed. Neutral band: the calendar-hygiene
// colours belong to cards that edit his calendar.
function renderReviewUndatedCard(entry, ctx = {}) {
    const p = entry && entry.proposal ? entry.proposal : {};
    const sourceBits = [p.source || '', p.host ? `from ${p.host}` : ''].filter(Boolean);
    const chip = reviewChip(ctx, 'website', '🔗', p.url);
    return `<div class="card-body">
  <div class="kind-row"><span class="kind kind-notice">📅 Left out — date not settled</span><span class="muted reason">for your information · either swipe = seen${p.occurrences > 1 ? ` · ${p.occurrences} rows this run` : ''}</span></div>
  <h2>${escapeHtmlText(p.title || 'Untitled')}</h2>
  ${sourceBits.length > 0 ? `<div class="line muted">${escapeHtmlText(sourceBits.join(' · '))}</div>` : ''}
  ${chip ? `<div class="chips">${chip}</div>` : ''}
  <div class="line">📅 Date the reader returned: <b>${escapeHtmlText(p.modelDate || 'none')}</b></div>
  <div class="line">💬 Words it quoted for that date: ${p.quote ? `“${escapeHtmlText(p.quote)}”` : '<span class="muted">none recorded</span>'}</div>
  <div class="line muted">This event was left out of the run because its date could not be settled: the date returned is not the day the quoted words state, and nothing else on the page dates it. Nothing was written to your calendar, and swiping this card changes nothing — it only marks it as seen.</div>
</div>`;
}

// A MANUAL card (tools/review-queue.js loadManualCards): a one-off the
// assistant wrote by hand — "set this end time", "remove this stale record",
// "which of these two is the real night?". Teal, with its own band, so the
// owner knows at a glance it came from the assistant and not from a run.
// remove → the phone deletes through the gone path and its guards; edit →
// the phone applies the before→after changes once the before still matches;
// choose → right is the first option, left the second, nothing executes.
// ONE DIRECTION, EVERY CARD: left takes an event off (not bear, not ours,
// remove it), right keeps it. A removal card used to be the one exception
// — right approved the removal — and read as the opposite of every card
// around it. The stored verdict is unchanged (approve = do what the card
// proposes); only the gesture that sends it moved.
// A saved party, shown whole (manual `party` card, owner 2026-11-14: "I
// can't read anything about it. I can't tell what tags it has"): the
// flyer, the night, the bar, the page, the description, why it is on the
// site now and the tags it carries. Right is bear; left opens the sheet
// with its tags preset — keep it for them, not bear, or not now. The
// answer is a verdict; nothing is deleted by it.
function renderReviewPartyCard(entry, ctx = {}) {
    const p = entry && entry.proposal ? entry.proposal : {};
    const tz = p.timezone || null;
    const dateLine = p.startDate ? formatReviewDateLine(p.startDate, p.endDate, tz, {}) : '';
    const nights = Math.max(1, Number(p.nights) || 1);
    const tags = Array.isArray(p.tags) ? p.tags : [];
    let vocabulary = {};
    try { vocabulary = require(path.join(repoRoot, 'scripts', 'event-schema')).EventSchema.EVENT_TAGS || {}; } catch (_) { vocabulary = {}; }
    const tagLine = tags.length > 0
        ? `🏷 Tags now: ${tags.map((tag) => { const e = vocabulary[tag] || {}; const label = escapeHtmlText(e.label || tag); return e.keeps ? `<b>${label}</b>` : label; }).join(', ')}${tags.some((tag) => vocabulary[tag] && vocabulary[tag].keeps) ? ' (bold would keep it on the site if it is not bear)' : ''}`
        : '🏷 No tags yet';
    const pageChip = reviewChip(ctx, 'website', '🔗', p.url);
    return `<div class="card-body manual party">
  <div class="manual-band">🔎 Check a saved party · ${nights === 1 ? 'this night' : `all ${nights} upcoming nights`}</div>
  ${renderReviewThumb({}, p.image)}
  <div class="kind-row"><span class="kind kind-manual">🔎 Bear or not?</span><span class="muted reason">→ bear · ← keep it for its tags, or not bear</span></div>
  <h2>${escapeHtmlText(p.title)}</h2>
  ${dateLine ? `<div class="line">📅 ${escapeHtmlText(dateLine)}${nights > 1 ? ` · and ${nights - 1} more` : ''}</div>` : ''}
  ${p.bar || p.address ? renderReviewRouteLine(ctx, { bar: p.bar, address: p.address, city: p.city, coordinates: '' }) : ''}
  ${pageChip ? `<div class="chips">${pageChip}</div>` : ''}
  <div class="bear-row party-why"><div>${p.bearSource ? describeBearSource(p.bearSource) : '🐻 on the site (no reason recorded)'}</div><div>${tagLine}</div></div>
  ${p.description ? `<div class="line muted party-description">${escapeHtmlText(p.description)}</div>` : ''}
  ${p.why ? `<div class="line manual-why">${escapeHtmlText(p.why)}</div>` : ''}
</div>`;
}

function renderReviewManualCard(entry, ctx = {}) {
    const p = entry && entry.proposal ? entry.proposal : {};
    const adapter = ctx.adapter;
    const tz = p.timezone || null;
    const cityConfig = adapter && adapter.cities && p.city ? adapter.cities[p.city] : null;
    const calendarName = cityConfig && typeof cityConfig.calendar === 'string' ? cityConfig.calendar : '';
    const dateLine = p.startDate ? formatReviewDateLine(p.startDate, p.endDate, tz, {}) : '';
    if (p.action === 'party') return renderReviewPartyCard(entry, ctx);
    const action = p.action === 'remove' ? 'Remove this saved event' : p.action === 'edit' ? 'Edit this saved event' : 'Your call';
    const hint = p.action === 'choose' && Array.isArray(p.options)
        ? `→ ${escapeHtmlText(p.options[0])} · ← ${escapeHtmlText(p.options[1])}`
        : p.action === 'remove' ? '← take it off the calendar · → keep it' : '→ apply the change · ← not now';
    const fieldLabel = { title: 'title', startDate: 'start', endDate: 'end', location: 'location', url: 'link', notes: 'notes' };
    const showValue = (field, value) => {
        if (!value) return '<span class="muted">(blank)</span>';
        if (field === 'startDate' || field === 'endDate') {
            const parts = reviewDateParts(value, tz);
            return parts ? escapeHtmlText(`${parts.day} ${parts.time}`) : escapeHtmlText(String(value));
        }
        const text = String(value);
        return escapeHtmlText(text.length > 160 ? `${text.slice(0, 160)}…` : text);
    };
    const changes = p.action === 'edit' && p.changes && typeof p.changes === 'object'
        ? `<table class="manual-changes"><tbody>${Object.keys(p.changes).map((field) => `<tr><th>${escapeHtmlText(fieldLabel[field] || field)}</th><td class="from">${showValue(field, p.changes[field].from)}</td><td class="arrow">→</td><td class="to">${showValue(field, p.changes[field].to)}</td></tr>`).join('')}</tbody></table>`
        : '';
    // Two pictures to choose between (an icon change): each sits inside its
    // own option, on a checked backdrop so a white or clear icon still shows.
    const optionImages = p.action === 'choose' && Array.isArray(p.optionImages) && p.optionImages.length === 2 ? p.optionImages : null;
    const optionPicture = (index) => optionImages ? `<img class="opt-img" src="${escapeHtmlText(optionImages[index])}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '';
    const options = p.action === 'choose' && Array.isArray(p.options)
        ? `<div class="manual-options${optionImages ? ' with-pictures' : ''}"><div class="opt a"><span class="twin-tag">→ swipe right</span>${optionPicture(0)}${escapeHtmlText(p.options[0])}</div><div class="opt b"><span class="twin-tag">← swipe left</span>${optionPicture(1)}${escapeHtmlText(p.options[1])}</div></div>`
        : '';
    const record = p.uid || p.bar || p.address
        ? `<div class="line muted">${calendarName ? `📱 ${escapeHtmlText(calendarName)} · ` : ''}${p.uid ? `saved event ${escapeHtmlText(String(p.uid).slice(0, 8))}… · ` : ''}${escapeHtmlText(p.city || '')}</div>`
        : '';
    const pageChip = reviewChip(ctx, 'website', '🔗', p.url);
    return `<div class="card-body manual">
  <div class="manual-band">${optionImages ? '🖼️ Icon change' : '✍️ Manual card · a one-off from the assistant'}${p.createdAt ? ` · ${escapeHtmlText(reviewProseDay(reviewStampDay(p.createdAt), null, p.startDate))}` : ''}</div>
  ${renderReviewThumb({}, p.image)}
  <div class="kind-row"><span class="kind kind-manual">✍️ ${action}</span><span class="muted reason">${optionImages ? `← ${escapeHtmlText(p.options[1])} · ${escapeHtmlText(p.options[0])} →` : hint}</span></div>
  <h2>${escapeHtmlText(p.title)}</h2>
  ${optionImages ? options : ''}
  ${dateLine ? `<div class="line">📅 ${escapeHtmlText(dateLine)}</div>` : ''}
  ${p.bar || p.address ? renderReviewRouteLine(ctx, { bar: p.bar, address: p.address, city: p.city, coordinates: '' }) : ''}
  ${record}
  ${pageChip ? `<div class="chips">${pageChip}</div>` : ''}
  <div class="line manual-why">${escapeHtmlText(p.why || '')}</div>
  ${changes}
  ${optionImages ? '' : options}
</div>`;
}

// A calendar twin (SharedCore.buildCalendarTwinCandidates): one night the
// calendar holds twice. Not a source proposal — a hand-made or past-run
// record the owner is asked to clear — so it wears its own colour (the
// twin band and tint, kind-twin) and never passes for a new event. The
// copy on the card is the EXTRA one (fewer facts); the twin it keeps is
// shown beside it, fact by fact, so the choice is visible. A left swipe
// takes this copy off on the next phone execute; a right swipe keeps both
// (the sheet asks why — "keep the other one instead" is a note for the
// next pass, not a delete).
function renderReviewTwinCard(entry, ctx = {}) {
    const p = entry && entry.proposal ? entry.proposal : {};
    const adapter = ctx.adapter;
    const tz = p.timezone || null;
    const twin = p.twinOf && typeof p.twinOf === 'object' ? p.twinOf : {};
    const cityConfig = adapter && adapter.cities && p.city ? adapter.cities[p.city] : null;
    const calendarName = cityConfig && typeof cityConfig.calendar === 'string' ? cityConfig.calendar : '';
    const dateOf = (row) => formatReviewDateLine(row.startDate, row.endDate, tz, { wholeDay: row.isAllDay ? 'all-day' : '' });
    const why = Array.isArray(p.why) ? p.why : [];
    const extraWhy = Array.isArray(p.extraWhy) ? p.extraWhy : [];
    const facts = (row) => [
        row.bar ? `🍺 ${escapeHtmlText(row.bar)}` : '<span class="muted">no bar</span>',
        row.address ? `📍 ${escapeHtmlText(row.address)}` : '<span class="muted">no address</span>',
        row.location ? '🗺 pin' : '<span class="muted">no pin</span>',
        row.image ? '🖼 flyer' : '<span class="muted">no flyer</span>',
        row.ticketUrl ? reviewChip(ctx, 'tickets', '🎟', row.ticketUrl) : '<span class="muted">no ticket link</span>',
        row.cover ? `💵 ${escapeHtmlText(row.cover)}` : ''
    ].filter(Boolean).map((item) => `<li>${item}</li>`).join('');
    const side = (label, cls, row, note) => `<section class="twin-side ${cls}">
    <div class="twin-tag">${label}</div>
    <h3>${escapeHtmlText(row.title || '')}</h3>
    <div class="line">📅 ${escapeHtmlText(dateOf(row))}</div>
    <ul class="twin-facts">${facts(row)}</ul>
    ${note ? `<div class="line muted">${note}</div>` : ''}
    <div class="line muted">saved event ${escapeHtmlText(String(row.uid || '').slice(0, 8))}…</div>
  </section>`;
    const extraNote = extraWhy.length ? `why this one: ${escapeHtmlText(extraWhy.join(', '))}` : (p.tie ? 'a tie on facts — picked by id, so the same copy is on this card every run' : '');
    return `<div class="card-body twin">
  <div class="twin-band">👯 Calendar twin · one night saved twice · a hand-kept record, not a source proposal</div>
  <div class="kind-row"><span class="kind kind-twin">👯 Remove the extra copy</span><span class="muted reason">← take this copy off · → keep both</span></div>
  <h2>${escapeHtmlText(p.title)}</h2>
  <div class="line">${why.length ? `One night because: ${escapeHtmlText(why.join('; '))}` : ''}</div>
  <div class="line muted">${calendarName ? `📱 ${escapeHtmlText(calendarName)} · ` : ''}${escapeHtmlText(p.city || '')}</div>
  <div class="twin-pair">
    ${side('Remove', 'twin-extra', p, extraNote)}
    ${side('Keep', 'twin-keep', twin, '')}
  </div>
  ${p.description ? `<div class="desc clamped">${escapeHtmlText(String(p.description))}</div>` : ''}
</div>`;
}

// The shape report on a card (tools/event-shape.js): what failed, in
// words, and what the flyer's own text confirmed. The run's own flags are
// badges already, so they are not repeated here. A failed "usual" check is
// a difference from the nights he approved, not a fault, and reads quieter.
const SHAPE_ROW_SKIPPED_CHECKS = new Set(['pipeline-flags', 'held-back', 'slot-clash']);
function renderReviewShapeRow(entry) {
    const shape = entry && entry.shape;
    if (!shape || !Array.isArray(shape.checks)) return '';
    const failed = shape.checks.filter((check) => check.ok === false && check.detail && !SHAPE_ROW_SKIPPED_CHECKS.has(check.code));
    const faults = failed.filter((check) => !String(check.code).startsWith('usual-') && !String(check.code).startsWith('reader-'));
    const unusual = failed.filter((check) => String(check.code).startsWith('usual-'));
    // The second reader's lines are the model's, and it is wrong often
    // enough (a third to half of its flags, measured 2026-11-11) that the
    // card says whose they are.
    const readerLines = failed.filter((check) => String(check.code).startsWith('reader-'));
    const agrees = shape.checks.filter((check) => check.ok === true && check.detail && String(check.code).startsWith('flyer-'));
    const lines = faults.map((check) => `<div class="shape-line warn">⚠️ ${escapeHtmlText(check.detail)}</div>`);
    for (const check of readerLines) lines.push(`<div class="shape-line">🤖 a second reader (AI, can be wrong): ${escapeHtmlText(check.detail)}</div>`);
    if (unusual.length > 0) lines.push(`<div class="shape-line">↔️ not like the nights you approved: ${escapeHtmlText(unusual.map((check) => check.detail).join('; '))}</div>`);
    if (agrees.length > 0) lines.push(`<div class="shape-line muted">🖼 the flyer text agrees: ${escapeHtmlText(agrees.map((check) => check.detail.replace(/^the flyer (says|prints) /, '')).join(', '))}</div>`);
    const heldClass = entry.lowRiskHeld && eventShape.LOW_RISK_CLASSES[entry.lowRiskHeld];
    if (heldClass) lines.push(`<div class="shape-line muted">🟢 low risk (${escapeHtmlText(heldClass.label.toLowerCase())}), pulled out by you</div>`);
    return lines.length > 0 ? `<div class="shape-row">${lines.join('')}</div>` : '';
}

// A correction to a saved SERIES (SharedCore.foldSeriesLevelOverrideChanges):
// the change a source proposes identically on every night it lists, stated
// once, with the nights it was seen on. Report-only: neither swipe writes
// anything. The phone cannot edit a recurring event, and the deck has no
// ICS for an existing series (the per-event ICS mints a new UID, which
// imports as a second series), so the card says where the edit is made.
const REVIEW_SERIES_CHANGE_LABELS = { title: 'Title', startDate: 'Starts', endDate: 'Ends', location: 'Pin', url: 'Link', bar: 'Venue' };
function reviewSeriesClockWords(value) {
    const match = /^(\d{2}):(\d{2})$/.exec(String(value || ''));
    if (!match) return String(value || '');
    const hour = Number(match[1]);
    return `${hour % 12 === 0 ? 12 : hour % 12}:${match[2]} ${hour < 12 ? 'AM' : 'PM'}`;
}
function reviewSeriesNightLabel(day) {
    const ms = Date.parse(`${String(day || '')}T12:00:00Z`);
    if (!Number.isFinite(ms)) return String(day || '');
    return new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(ms));
}
function renderReviewSeriesChangeCard(entry, ctx = {}) {
    const proposal = entry && entry.proposal ? entry.proposal : {};
    const display = entry && entry.display ? entry.display : {};
    const tz = proposal.timezone || null;
    const changes = proposal.changes && typeof proposal.changes === 'object' ? proposal.changes : {};
    const nights = Array.isArray(proposal.seriesNights) ? proposal.seriesNights : [];
    const rows = Object.keys(changes).map((field) => {
        const isClock = field === 'startDate' || field === 'endDate';
        const words = (value) => (isClock ? reviewSeriesClockWords(value) : reviewVisibleText(value));
        return `<div class="chg" data-field="${escapeHtmlText(field)}"><span class="chg-k">${escapeHtmlText(REVIEW_SERIES_CHANGE_LABELS[field] || field)}</span><span class="chg-v"><span class="was">${escapeHtmlText(words(changes[field].from)) || '<span class="muted">(empty)</span>'}</span><span class="arrow">→</span><span class="now">${escapeHtmlText(words(changes[field].to))}</span></span></div>`;
    }).join('');
    const shown = nights.slice(0, 6).map(reviewSeriesNightLabel).join(', ');
    const cityConfig = ctx.adapter && ctx.adapter.cities && proposal.city ? ctx.adapter.cities[proposal.city] : null;
    const calendarName = cityConfig && typeof cityConfig.calendar === 'string' ? cityConfig.calendar : '';
    const sourceBits = [proposal.source || display.parserName || 'unknown source', calendarName ? `📱 ${calendarName}` : ''].filter(Boolean);
    const dateLine = formatReviewDateLine(proposal.startDate, proposal.endDate, tz, {});
    return `<div class="card-body">
  ${renderReviewThumb(display, proposal.image)}
  <div class="kind-row"><span class="kind kind-merge">🔁 Series correction — one card for ${nights.length} night${nights.length === 1 ? '' : 's'}</span></div>
  ${renderReviewPriorRow(entry.prior, proposal)}
  <h2>${escapeHtmlText(proposal.title)}</h2>
  <div class="line">📅 saved series night: ${escapeHtmlText(dateLine)}</div>
  ${renderReviewRouteLine(ctx, { bar: proposal.bar, address: proposal.address, city: proposal.city, coordinates: proposal.location, barSource: display.barSource, check: display.placeCheck })}
  <div class="line muted">${escapeHtmlText(sourceBits.join(' · '))}</div>
  <div class="chgs"><div class="chgs-head"><span>saved series has</span><span>the source says, every night</span></div>${rows}</div>
  <div class="line muted">seen on ${nights.length} night${nights.length === 1 ? '' : 's'}: ${escapeHtmlText(shown)}${nights.length > 6 ? ', …' : ''}</div>
  <div class="line muted">Nothing is written by either swipe: the phone never edits a recurring event. → Approve = you will correct the series yourself (Event Builder → edit the saved series → ICS); the per-night overrides stay folded. ← Not yet = not a correction; the same change is not offered again.</div>
</div>`;
}

function renderReviewCard(entry, ctx = {}) {
    if (entry && entry.kind === 'manual') return renderReviewManualCard(entry, ctx);
    if (entry && entry.kind === 'bar') return renderReviewBarCard(entry, ctx);
    if (entry && entry.kind === 'gone' && entry.proposal && entry.proposal.reason === 'twin') return renderReviewTwinCard(entry, ctx);
    if (entry && entry.kind === 'gone') return renderReviewGoneCard(entry, ctx);
    if (entry && entry.kind === 'verdict-conflict') return renderReviewVerdictConflictCard(entry, ctx);
    if (entry && entry.kind === 'undated') return renderReviewUndatedCard(entry, ctx);
    if (entry && entry.kind === 'series-change') return renderReviewSeriesChangeCard(entry, ctx);
    const proposal = entry && entry.proposal ? entry.proposal : {};
    const display = entry && entry.display ? entry.display : {};
    const adapter = ctx.adapter;
    const isOverride = entry.kind === 'override';
    const isMerge = entry.kind === 'merge' || isOverride;
    const isDropped = entry.kind === 'dropped';
    const isSeries = entry.kind === 'series';
    const tz = proposal.timezone || null;
    const endDefaulted = display.endDefaulted === true;
    const wholeDay = proposal.wholeDay === 'all-day' || proposal.wholeDay === 'time-unknown' ? proposal.wholeDay : '';
    const dateLine = formatReviewDateLine(proposal.startDate, proposal.endDate, tz, { endDefaulted, wholeDay, endNote: proposal.endNote });
    // A whole-day event is a day, not an instant: no UTC line to check.
    const utcLine = wholeDay ? '' : formatReviewUtcLine(proposal.startDate, endDefaulted ? null : proposal.endDate);
    const changes = isMerge && proposal.changes && typeof proposal.changes === 'object' ? proposal.changes : {};
    const existingTitle = isMerge && proposal.existingTitle && proposal.existingTitle !== proposal.title && !changes.title
        ? `<div class="line muted">${isOverride ? 'series' : 'calendar title'}: ${escapeHtmlText(proposal.existingTitle)}</div>`
        : '';
    const overrideNight = isOverride && proposal.overrideOf
        ? (() => { const parts = reviewDateParts(proposal.overrideOf, tz); return parts ? `<div class="line muted">replaces the series night of ${escapeHtmlText(parts.day)} (${escapeHtmlText(proposal.existingTitle || 'series')})</div>` : ''; })()
        : '';
    // A series card: the rule in words, the first night, and the nights
    // the rule yields next — what the phone would put on the calendar as
    // ONE recurring event. Nothing in it comes from EventKit.
    const seriesLines = isSeries
        ? (() => {
            const nowMs = Date.now();
            const nights = (Array.isArray(proposal.seriesNights) ? proposal.seriesNights : [])
                .filter((night) => { const ms = Date.parse(night); return Number.isFinite(ms) && ms >= nowMs; })
                .map((night) => reviewDateParts(night, tz)).filter(Boolean);
            const start = reviewDateParts(proposal.startDate, tz);
            const bounded = /COUNT=|UNTIL=/.test(String(proposal.recurrence || ''));
            return `<div class="line">🔁 ${escapeHtmlText(proposal.recurrenceWords || proposal.recurrence || 'repeats')}${start ? ` · ${escapeHtmlText(start.time)}` : ''}${proposal.recurrenceWords ? ` <span class="muted">(${escapeHtmlText(proposal.recurrence || '')})</span>` : ''}</div>`
                + (nights.length ? `<div class="line muted">next: ${escapeHtmlText(nights.slice(0, 4).map((night) => night.day).join(', '))}${nights.length > 4 ? ', …' : ''}</div>` : '')
                + `<div class="line muted">one recurring calendar event${bounded ? '' : ', no end date — it runs until you end it on the phone'}</div>`;
        })()
        : '';
    const cityConfig = adapter && adapter.cities && proposal.city ? adapter.cities[proposal.city] : null;
    const calendarName = cityConfig && typeof cityConfig.calendar === 'string' ? cityConfig.calendar : '';
    const sourceBits = [
        display.parserName || proposal.source || 'unknown source',
        display.pageHost ? `from ${display.pageHost}` : '',
        calendarName ? `📱 ${calendarName}` : ''
    ].filter(Boolean);
    const description = String(proposal.description || '');
    const instagram = adapter ? adapter.normalizeInstagramChipUrl(display.instagram) : display.instagram;
    // The favicon field is the event's OWN brand site (Goldiloxx's
    // linktr.ee, not Red Eye's homepage), so it leads the links when it
    // differs from the event page.
    const brand = display.favicon && reviewUrlLabel(display.favicon) !== reviewUrlLabel(proposal.url) ? display.favicon : '';
    const chips = [
        reviewChip(ctx, 'brand', '🏷', brand),
        reviewChip(ctx, 'website', '🔗', proposal.url),
        reviewChip(ctx, 'tickets', '🎟', proposal.ticketUrl),
        reviewChip(ctx, 'instagram', '📸', instagram),
        reviewChip(ctx, 'facebook', '📘', display.facebook),
        reviewChip(ctx, 'gmaps', '🗺', display.gmaps),
        proposal.cover ? `<span class="chip">💵 ${escapeHtmlText(proposal.cover)}</span>` : ''
    ].filter(Boolean).join('');
    return `<div class="card-body">
  ${renderReviewThumb(display, proposal.image)}
  <div class="kind-row"><span class="kind ${isMerge ? 'kind-merge' : isDropped ? 'kind-dropped' : 'kind-new'}">${isSeries ? '🔁 New series — one recurring event' : isOverride ? '🗓️ Override — this night only' : isMerge ? '🔀 Update saved event' : isDropped ? '🚫 Dropped as not bear' : '✨ New event'}</span>${isDropped && proposal.occurrences > 1 ? `<span class="muted reason">${proposal.occurrences} occurrences</span>` : display.analysisReason ? `<span class="muted reason">${escapeHtmlText(display.analysisReason)}</span>` : ''}</div>
  ${renderReviewPriorRow(entry.prior, proposal)}
  <h2>${escapeHtmlText(proposal.title)}</h2>
  ${existingTitle}
  ${overrideNight}
  ${seriesLines}
  ${renderReviewBadges({ ...display, proseZone: tz, proseRef: proposal.startDate, seriesWrite: isSeries, seriesByFile: isSeries && ctx.seriesSaveMode !== 'enforce' })}
  <div class="line">📅 ${isSeries ? 'first night: ' : ''}${escapeHtmlText(dateLine)}</div>
  ${utcLine ? `<div class="utc">${escapeHtmlText(utcLine)}</div>` : ''}
  ${renderReviewRouteLine(ctx, { bar: proposal.bar, address: proposal.address, city: proposal.city, coordinates: proposal.location, barSource: display.barSource, check: display.placeCheck })}
  ${renderReviewShapeRow(entry)}
  <div class="line muted">${escapeHtmlText(sourceBits.join(' · '))}</div>
  ${chips ? `<div class="chips">${chips}</div>` : ''}
  ${renderReviewLinkHistory(entry, proposal, display)}
  ${renderReviewBearRow(display, proposal)}
  ${renderReviewFriendRows(entry)}
  ${renderReviewPictureRow(entry)}
  ${isMerge ? renderReviewChangeRows(changes, proposal, ctx, display.changeContext, renderReviewNotesChangeRows(display, changes), { endDefaulted }) : ''}
  ${isMerge ? renderReviewDriftFacts(display) : ''}
  ${renderReviewPointerFacts(display)}
  ${description ? `<div class="desc clamped">${escapeHtmlText(description)}</div>${description.length > 220 ? '<div class="desc-more">… more</div>' : ''}` : ''}
  ${renderReviewNotes(display.notes, ctx)}
</div>`;
}

// What friends said about this card (phone a friend), and who was asked
// and has not answered yet. Advice is evidence; the swipe stays the owner's.
function renderReviewFriendRows(entry = {}) {
    const advice = Array.isArray(entry.advice) ? entry.advice : [];
    const asked = Array.isArray(entry.asked) ? entry.asked : [];
    const word = (answer) => ({ yes: '✅ looks right', no: '🚫 not bear', fix: '🔧 needs a fix', 'not-event': '🗑 not an event', off: '✕ not right', unsure: '🤔 not sure' }[answer] || '🤔 not sure');
    const rows = advice.map((row) => `<div class="line friend">🙋 ${escapeHtmlText(row.friend)}: ${word(row.answer)}${Array.isArray(row.tags) && row.tags.length ? ` (${escapeHtmlText(row.tags.join(', '))})` : ''}${row.note ? ` — “${escapeHtmlText(row.note)}”` : ''}</div>`);
    if (asked.length > 0) rows.push(`<div class="line muted">🙋 asked ${escapeHtmlText(asked.map((a) => a.friend).join(', '))} — no answer yet</div>`);
    return rows.join('\n');
}

// An inbox picture on its way to the website (see review-queue
// publishSharedPicture): review-only until approved, then waiting on the
// pictures PR, then on the website.
function renderReviewPictureRow(entry = {}) {
    const picture = entry.picture && typeof entry.picture === 'object' ? entry.picture : null;
    if (!picture) return '';
    if (picture.state === 'published') return `<div class="line muted">🖼️ picture is on the website</div>`;
    if (picture.state === 'pr') return `<div class="line muted">🖼️ picture waits for the pictures PR${picture.pr && picture.pr.number ? ` <a href="${escapeHtmlText(String(picture.pr.url || ''))}">#${escapeHtmlText(String(picture.pr.number))}</a>` : ''} — merge it before executing to put it on the event</div>`;
    return `<div class="line muted">🖼️ picture from your inbox — shown here only; approving sends it to the website through a PR</div>`;
}

// The Source audit page: read-only findings of the Mac's automated audit
// The source ledger on the Mac: GET /metrics renders what the phone's
// Sources view shows — the verdict table and the yield table — from the
// same builders (scripts/metrics-sections.js), so the owner at the Mac
// sees "Sparse · place 10%" without opening the phone. Sorting is a page
// reload with ?sort=&dir= (Sources) and ?ysort=&ydir= (Yield): the sort
// buttons the builders emit are turned into links by a few lines of script.
// Read only; nothing here writes.
// Off the site, with tags: the latest run's dropped events that carry a tag
// that does not keep them (yet). One table per tag, one row per party.
function renderTaggedDropsHtml(groups) {
    if (!Array.isArray(groups)) return '';
    const esc = escapeHtmlText;
    const day = (iso) => new Date(iso).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
    const body = groups.length === 0
        ? '<div class="muted">No tagged events were left off in the latest run.</div>'
        : groups.map((group) => `<h3>${esc(group.label)} · ${esc(String(group.rows.length))}</h3><div class="table-wrapper"><table class="metrics-table"><thead><tr><th>Party</th><th>Venue</th><th>City</th><th>Next</th><th>Nights</th><th>Tags</th></tr></thead><tbody>${group.rows.map((row) => `<tr><td>${row.url ? `<a href="${esc(row.url)}" target="_blank" rel="noopener">${esc(row.title)}</a>` : esc(row.title)}</td><td>${esc(row.venue)}</td><td>${esc(row.city)}</td><td>${esc(day(row.next))}</td><td>${esc(String(row.nights))}</td><td>${esc(row.tags.join(', '))}</td></tr>`).join('')}</tbody></table></div>`).join('');
    return `<div class="card"><h2>Off the site, with tags</h2><div class="sub">upcoming events the latest run left off because they are not bear, with the tags they would carry · one switch per tag puts them back later</div>${body}</div>`;
}

// THE SILENT OUTAGE. From 2026-12-01 to 12-09 no run completed (the AI
// servers' tailnet name stopped resolving; two days the Mac slept) and
// nothing said so: the deck went on showing the Nov 30 run as if it were
// the day's. The pages people already open now say it themselves — a plain
// banner on the deck and on /metrics when the newest completed run is older
// than RUN_STALE_AFTER_MS, with when that run finished and, from the logs
// the failed attempts left in logs/ (a failed run writes its log and no run
// JSON), how many tried since and what the last one died of. Read only;
// null when the runs are fresh or nothing can be told.
const RUN_STALE_AFTER_MS = 48 * 60 * 60 * 1000;
const RUN_FAILURE_LINE = /⛔ STALL|ABORTING|Run discarded|Bear Event Scraper Error/;

function runIdToDate(runId) {
    const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(String(runId || ''));
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])) : null;
}

// The last line of a failed run's log that says why, without the machine's
// home path (it carries the account name, which no page shows).
function readRunFailureReason(logPath) {
    let text = '';
    let fd = null;
    try {
        fd = fs.openSync(logPath, 'r');
        const size = fs.fstatSync(fd).size;
        const length = Math.min(size, 16384);
        const buffer = Buffer.alloc(length);
        fs.readSync(fd, buffer, 0, length, size - length);
        text = buffer.toString('utf8');
    } catch (_) {
        return '';
    } finally {
        if (fd !== null) { try { fs.closeSync(fd); } catch (_) { /* closed */ } }
    }
    const lines = text.split(/\r?\n/).filter((line) => RUN_FAILURE_LINE.test(line));
    if (!lines.length) return '';
    let reason = lines[lines.length - 1]
        .replace(/^\d{2}:\d{2}:\d{2}\s+/, '')
        .replace(/^.*?Bear Event Scraper Error - (?:Error: )?/, '')
        .replace(/^⛔\s*/, '')
        .replace(/^run-once:\s*/, '')
        .replace(/\/(?:Users|home)\/[^/\s]+/g, '~')
        .trim();
    if (reason.length > 320) reason = `${reason.slice(0, 317).trimEnd()}…`;
    return reason;
}

function describeRunStaleness(sharedRoot, options = {}) {
    const now = Number.isFinite(options.now) ? options.now : Date.now();
    const staleAfterMs = Number.isFinite(options.staleAfterMs) ? options.staleAfterMs : RUN_STALE_AFTER_MS;
    let lastRunId = null;
    try {
        const runs = reviewQueue.describeRunFiles(sharedRoot).filter((entry) => entry.available);
        const complete = runs.find((entry) => reviewQueue.isCompleteRunShape(entry.shape));
        lastRunId = (complete || runs[0] || {}).runId || null;
    } catch (_) { lastRunId = null; }
    const lastCompletedAt = runIdToDate(lastRunId);
    if (lastCompletedAt && now - lastCompletedAt.getTime() <= staleAfterMs) return null;
    // Attempts since: a log in logs/ newer than that run with no run JSON beside it.
    const failed = [];
    try {
        const runsDir = path.join(sharedRoot, 'runs');
        for (const name of fs.readdirSync(path.join(sharedRoot, 'logs'))) {
            const m = /^(\d{8}-\d{6})\.log$/.exec(name);
            if (!m || (lastRunId && m[1] <= lastRunId)) continue;
            if (fs.existsSync(path.join(runsDir, `${m[1]}.json`))) continue;
            failed.push(m[1]);
        }
    } catch (_) { /* no logs dir: the age alone is the warning */ }
    failed.sort();
    if (!lastCompletedAt && failed.length === 0) return null;
    const lastFailureId = failed.length ? failed[failed.length - 1] : null;
    return {
        lastRunId,
        lastCompletedAt,
        ageMs: lastCompletedAt ? now - lastCompletedAt.getTime() : null,
        failedAttempts: failed.length,
        lastFailureId,
        lastFailureAt: runIdToDate(lastFailureId),
        lastFailureReason: lastFailureId ? readRunFailureReason(path.join(sharedRoot, 'logs', `${lastFailureId}.log`)) : ''
    };
}

function renderRunStalenessBanner(staleness) {
    if (!staleness) return '';
    const when = (date) => (date ? date.toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
    const age = staleness.ageMs === null ? '' : (staleness.ageMs >= 48 * 3600000 ? `${Math.floor(staleness.ageMs / 86400000)} days` : `${Math.floor(staleness.ageMs / 3600000)} hours`);
    const head = staleness.lastCompletedAt
        ? `No scraper run has completed for ${age}.`
        : 'No scraper run has completed yet.';
    const last = staleness.lastCompletedAt ? ` The last one finished ${when(staleness.lastCompletedAt)}; what this page shows is from then.` : '';
    const tried = staleness.failedAttempts > 0
        ? ` ${staleness.failedAttempts} attempt${staleness.failedAttempts === 1 ? '' : 's'} since then failed${staleness.lastFailureAt ? `, the latest ${when(staleness.lastFailureAt)}` : ''}${staleness.lastFailureReason ? ':' : '.'}`
        : (staleness.lastCompletedAt ? ' No attempt since then left a log (the Mac may have been asleep or the daily job did not start).' : '');
    const reason = staleness.failedAttempts > 0 && staleness.lastFailureReason
        ? `<div style="margin-top:6px;font:12px/1.4 ui-monospace,Menlo,monospace;opacity:.92;word-break:break-word;">${escapeHtmlText(staleness.lastFailureReason)}</div>`
        : '';
    return `<div class="run-stale-banner" role="alert" style="margin:0;padding:10px 14px;background:#7a1f1f;color:#fff;border-bottom:1px solid rgba(255,255,255,.25);font:600 14px/1.4 -apple-system,system-ui,sans-serif;">⚠️ ${escapeHtmlText(head + last + tried)}${reason}</div>`;
}

// The banner for a page, never the reason a page fails to render.
function runStalenessBannerFor(sharedRoot) {
    try { return renderRunStalenessBanner(describeRunStaleness(sharedRoot)); } catch (_) { return ''; }
}

function renderMetricsPage(loaded, options = {}) {
    const esc = escapeHtmlText;
    const MetricsSections = require(path.join(repoRoot, 'scripts', 'metrics-sections'));
    const health = loaded && loaded.health ? loaded.health : null;
    const records = loaded && Array.isArray(loaded.records) ? loaded.records : [];
    const sourceSort = options.sourceSort || null;
    const yieldSort = options.yieldSort || null;
    const faviconUrl = (row) => `https://chunky.dad/img/favicons/favicon-${String(row.host).replace(/[^a-zA-Z0-9.-]/g, '-')}-64px.ico`;
    const hostUrl = (row) => (row.url ? String(row.url) : `https://${row.host}/`);
    const yieldData = MetricsSections.buildSourceYieldRows(records, { runs: 7 });
    const counters = health ? MetricsSections.buildSourceCountersHtml(health) : '';
    const sourcesTable = health ? MetricsSections.buildSourcesTableHtml(health, { sortState: sourceSort, hostUrl, faviconUrl }) : `<div class="muted">${esc(MetricsSections.SOURCE_LEDGER_EMPTY_MESSAGE)}</div>`;
    const yieldTable = MetricsSections.buildSourceYieldTableHtml(yieldData, { sortState: yieldSort, hostUrl, faviconUrl });
    const verdictCss = (MetricsSections.SOURCE_VERDICT_ORDER || []).map((verdict) => `.verdict-${verdict} { color: var(--v-${verdict}); border-color: var(--v-${verdict}); }`).join('\n');
    const troubled = health ? `${health.troubled} of ${health.hosts} sites need a look` : 'no source ledger yet';
    const taggedOff = renderTaggedDropsHtml(options.taggedDrops);
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Metrics · chunky.dad (on your Mac)</title>
<link rel="icon" type="image/png" sizes="32x32" href="/favicons/favicon-32x32.png">
<meta name="theme-color" content="#151412">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Poppins:wght@600;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/bootstrap-icons@1.11.3/font/bootstrap-icons.min.css">
<style>
:root { color-scheme:dark; --bg:#0b0d13; --card:#1c2235; --ink:#f6f7ff; --muted:#8e94b6; --line:rgba(255,255,255,0.09); --accent:#ff7b2f; --accent-soft:#ffa24a; --brand:#667eea; --background-light:rgba(255,255,255,.06); --border-color:var(--line); --text-secondary:var(--muted); --color-neutral:#a7b0cc; --color-success:#2ed573;
  --v-dead:#ff6b6b; --v-stopped:#ff9f43; --v-shrunk:#feca57; --v-sparse:#f0a04b; --v-drift:#c8a2ff; --v-lost:#ff7eb6; --v-empty:#9b8cff; --v-vanished:#e056a0; --v-quiet:#54a0ff; --v-companion:#8395a7; --v-ok:#a7b0cc; }
* { box-sizing:border-box; }
html { background:var(--bg); }
body { background:radial-gradient(circle at top, #1b2033 0%, #0b0d13 45%, #07090f 100%) fixed; margin:0; color:var(--ink); font:14px/1.4 -apple-system, "SF Pro Text", system-ui, sans-serif; }
a { color:var(--accent); }
.top { position:sticky; top:0; z-index:5; display:flex; flex-wrap:wrap; gap:8px 12px; align-items:center; padding:10px 14px 11px; background:var(--brand); border-bottom:1px solid rgba(255,255,255,.18); }
.top .brand { display:flex; align-items:center; gap:8px; color:#fff; text-decoration:none; }
.top .brand-name { font:700 21px/1.1 Poppins, -apple-system, system-ui, sans-serif; }
.top .tool-page-label { font:600 11px/1 Poppins, sans-serif; letter-spacing:.08em; text-transform:uppercase; color:rgba(255,255,255,.88); padding:4px 8px; border-radius:999px; background:rgba(255,255,255,.14); }
.top h1 { margin:0; } .top h1 .logo { width:34px; height:34px; }
.top .tool-buttons { display:flex; gap:8px; flex-wrap:wrap; margin-left:auto; }
.action-button { display:inline-flex; align-items:center; gap:7px; font:600 13px/1 Poppins, sans-serif; padding:9px 13px; border-radius:12px; text-decoration:none; color:#c4c8e4; background:rgba(15,20,34,.9); border:1px solid rgba(255,162,74,.25); }
.wrap { max-width:1200px; margin:14px auto 40px; padding:0 14px; }
.intro { color:var(--muted); font-size:13px; margin:0 0 12px; }
.card { background:var(--card); border-radius:18px; padding:14px 16px 16px; margin-bottom:14px; }
.card h2 { margin:0 0 8px; font:700 18px/1.2 Poppins, sans-serif; }
.card .sub { color:var(--muted); font-size:12px; margin:-4px 0 10px; }
.muted { color:var(--muted); }
.source-counters { display:flex; flex-wrap:wrap; gap:6px; margin-bottom:10px; }
.metric-chip { display:inline-flex; gap:6px; align-items:baseline; font-size:12px; padding:3px 9px; border-radius:999px; border:1px solid var(--line); background:var(--background-light); }
.metric-chip-value { font-weight:700; }
.metric-chip.danger { border-color:var(--v-dead); color:var(--v-dead); }
.table-wrapper { overflow-x:auto; }
.card h3 { margin:14px 0 6px; font:600 15px/1.2 Poppins, sans-serif; }
.metrics-table { width:100%; border-collapse:collapse; font-size:13px; }
.metrics-table th, .metrics-table td { padding:6px 8px; border-bottom:1px solid var(--line); text-align:left; vertical-align:middle; }
.metrics-table th.num, .metrics-table td.num { text-align:right; }
.sort-button { background:none; border:none; color:var(--muted); font:600 11px/1 Poppins, sans-serif; letter-spacing:.05em; text-transform:uppercase; cursor:pointer; padding:0; }
.sort-button.active { color:var(--ink); }
.cell-title { font-weight:600; } .cell-subtitle { font-size:11px; color:var(--muted); }
.row-link { color:var(--ink); text-decoration:none; }
.source-site { display:flex; align-items:center; gap:6px; }
.source-favicon { width:14px; height:14px; border-radius:3px; } .source-favicon.placeholder { display:inline-block; border:1px dashed var(--line); }
.verdict-chip { display:inline-block; font-size:11px; font-weight:700; padding:1px 7px; border-radius:8px; border:1px solid; margin-right:3px; }
${verdictCss}
.quality-chips { display:flex; flex-wrap:wrap; gap:3px; max-width:200px; }
.quality-chip { font-size:10px; padding:1px 6px; border-radius:8px; border:1px solid var(--v-shrunk); color:var(--v-shrunk); white-space:nowrap; }
.quality-chip.quality-audit { border-color:var(--v-lost); color:var(--v-lost); font-weight:700; }
.quality-chip.quality-flagged { border-color:var(--v-sparse); color:var(--v-sparse); font-weight:700; }
.quality-chip.quality-ok { border-color:var(--color-success); color:var(--color-success); }
.quality-chip.quality-more { border-color:var(--line); color:var(--muted); }
.sparkline { color:var(--accent-soft); }
.lost-count { color:var(--v-lost); }
.field-bars { display:inline-flex; gap:2px; align-items:flex-end; }
.field-bar { position:relative; width:11px; height:22px; border-radius:2px; background:var(--background-light); overflow:hidden; color:var(--color-neutral); }
.field-bar.low { color:var(--v-sparse); } .field-bar.none { border:1px dashed var(--line); background:transparent; }
.field-bar-fill { position:absolute; left:0; right:0; bottom:0; background:currentColor; opacity:.75; }
.field-bar-key { position:absolute; left:0; right:0; bottom:-1px; font-size:7px; line-height:1; text-align:center; color:var(--muted); }
.lowest-low { color:var(--v-sparse); }
</style></head>
<body>
<header class="top">
  <h1><a class="brand" href="https://chunky.dad/" aria-label="chunky.dad home"><img class="logo" src="/favicons/favicon-96x96.png" alt="" width="34" height="34"><span class="brand-name">chunky.dad</span><span class="tool-page-label">Metrics</span></a></h1>
  <div class="tool-buttons">
    <a class="action-button" href="/review"><i class="bi bi-layers" aria-hidden="true"></i><span>Review</span></a>
    <a class="action-button" href="/review/source-audit"><i class="bi bi-search" aria-hidden="true"></i><span>Source audit</span></a>
    <a class="action-button" href="/metrics.json"><i class="bi bi-braces" aria-hidden="true"></i><span>JSON</span></a>
    <a class="action-button" href="/"><i class="bi bi-list-ul" aria-hidden="true"></i><span>Results</span></a>
  </div>
</header>
${options.runStaleBanner || ''}<div class="wrap">
<p class="intro">The source ledger (metrics/sources.ndjson, one line per run per website) as the phone's Sources view reads it: ${esc(troubled)}. Read only.</p>
<div class="card"><h2>Sources</h2><div class="sub">one row per website host, trouble first · Extr · Bear · Up = the latest run</div>${counters}${sourcesTable}</div>
<div class="card"><h2>Yield</h2><div class="sub">bear kept / extracted (medians over the last ${esc(String(yieldData.runs.length))} runs) · bars = share of kept events with a time, place, coordinates, link, image, description · lowest yield first</div>${yieldTable}</div>
${taggedOff}
</div>
<script>
(function () {
  var params = new URLSearchParams(location.search);
  document.querySelectorAll('[data-sort-view]').forEach(function (button) {
    button.addEventListener('click', function () {
      var view = button.getAttribute('data-sort-view');
      var keyName = view === 'yield' ? 'ysort' : 'sort';
      var dirName = view === 'yield' ? 'ydir' : 'dir';
      params.set(keyName, button.getAttribute('data-sort-key') || '');
      params.set(dirName, button.getAttribute('data-sort-dir') || 'asc');
      location.search = params.toString();
    });
  });
})();
</script>
</body></html>`;
}

// (tools/source-audit.js) — per audited host the date, its badges, what the
// page lists that we did not extract, what we extracted that is not an
// event, and how each lost series fared on the site. The deck's look, no
// buttons: the answers are the fix queue (/review/source-audit.json).
function renderSourceAuditPage(store, options = {}) {
    const esc = escapeHtmlText;
    const sourceAudit = require(path.join(__dirname, 'source-audit'));
    const state = sourceAudit.normalizeSourceAuditStore(store);
    const hosts = Object.keys(state.hosts).map((host) => Object.assign({ host }, state.hosts[host]));
    const open = hosts.filter(sourceAudit.hostHasOpenFindings).sort((x, y) => String(y.date).localeCompare(String(x.date)) || x.host.localeCompare(y.host));
    const quiet = hosts.filter((entry) => !sourceAudit.hostHasOpenFindings(entry)).sort((x, y) => String(y.date).localeCompare(String(x.date)) || x.host.localeCompare(y.host));
    const stillChip = (item) => item.verdict === 'still-listed'
        ? `<span class="badge still-listed">still listed — our miss</span>`
        : (item.verdict === 'site-removed' ? (item.proof ? '<span class="badge still-removed">site removed</span>' : '<span class="badge">unknown — not found, no proof</span>')
            : (item.verdict === 'set-aside' ? `<span class="badge still-removed">held by the run${item.how === 'bear-dropped' ? ' — bear check' : (item.how === 'renamed' ? ' — renamed' : '')}</span>` : '<span class="badge">unknown</span>'));
    const card = (entry) => `
<div class="card${sourceAudit.hostHasOpenFindings(entry) ? ' open' : ''}">
  <h2><img src="https://chunky.dad/img/favicons/favicon-${esc(entry.host.replace(/[^a-zA-Z0-9.-]/g, '-'))}-64px.ico" alt="" onerror="this.remove()">${esc(entry.host)}<span class="when">${esc(entry.date)}${entry.run_id ? ` · run ${esc(entry.run_id)}` : ''}</span></h2>
  <div class="badges"><span class="badge verdict v-${esc(entry.verdict || 'ok')}">${esc(entry.verdict || 'ok')}</span>${entry.badges.map((chip) => `<span class="badge quality">${esc(chip)}</span>`).join('')}${entry.ai !== 'ok' ? `<span class="badge">ai: ${esc(entry.ai)}${entry.reason ? ` · ${esc(entry.reason)}` : ''}</span>` : ''}</div>
  ${entry.page && entry.page.url ? `<p class="page-meta"><a href="${esc(entry.page.url)}" target="_blank" rel="noopener">${esc(entry.page.url)}</a>${entry.page.fetchedAt ? ` · fetched ${esc(String(entry.page.fetchedAt).slice(0, 16).replace('T', ' '))}Z` : ''}${entry.page.chars ? ` · ${esc(String(entry.page.chars))} chars` : ''}</p>` : '<p class="page-meta">no listing page could be read</p>'}
  <div class="cols">
    <div><h3>On the page, not extracted (${entry.missing.length})</h3>${entry.missing.length ? `<ul class="findings">${entry.missing.map((item) => `<li><b>${esc(item.title)}</b>${item.date ? ` <span class="muted">${esc(item.date)}</span>` : ''}</li>`).join('')}</ul>` : '<p class="muted">none</p>'}</div>
    <div><h3>Extracted, not an event (${entry.fake.length})</h3>${entry.fake.length ? `<ul class="findings">${entry.fake.map((item) => `<li><b>${esc(item.title)}</b>${item.reason ? ` <span class="muted">— ${esc(item.reason)}</span>` : ''}</li>`).join('')}</ul>` : '<p class="muted">none</p>'}</div>
    <div><h3>Extracted, wrong date or place (${entry.wrong.length})</h3>${entry.wrong.length ? `<ul class="findings">${entry.wrong.map((item) => `<li><b>${esc(item.title)}</b>${item.issue ? ` <span class="muted">— ${esc(item.issue)}</span>` : ''}</li>`).join('')}</ul>` : '<p class="muted">none</p>'}</div>
    <div><h3>Lost series on the site (${entry.still.length})</h3>${entry.still.length ? `<ul class="findings">${entry.still.map((item) => `<li>${stillChip(item)} <b>${esc(item.title)}</b>${item.line && item.verdict === 'still-listed' ? ` <span class="muted">“${esc(String(item.line).slice(0, 90))}”</span>` : ''}</li>`).join('')}</ul>` : '<p class="muted">none open</p>'}</div>
  </div>
  ${entry.note ? `<p class="note">${esc(entry.note)}</p>` : ''}
</div>`;
    const lastRun = state.runs.length ? state.runs[state.runs.length - 1] : null;
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Source audit · chunky.dad (on your Mac)</title>
<link rel="icon" type="image/png" sizes="32x32" href="/favicons/favicon-32x32.png">
<meta name="theme-color" content="#151412">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Poppins:wght@600;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/bootstrap-icons@1.11.3/font/bootstrap-icons.min.css">
<style>
:root { color-scheme:dark; --bg:#0b0d13; --card:#1c2235; --panel:#141826; --ink:#f6f7ff; --muted:#8e94b6; --line:rgba(255,255,255,0.09); --accent:#ff7b2f; --accent-soft:#ffa24a; --brand:#667eea; --ok:#2f9e5f; --no:#d0453c; --lost:#ff7eb6; --shadow:0 14px 32px rgba(0,0,0,0.45); }
* { box-sizing:border-box; }
html { background:var(--bg); }
body { background:radial-gradient(circle at top, #1b2033 0%, #0b0d13 45%, #07090f 100%) fixed; margin:0; color:var(--ink); font:15px/1.4 -apple-system, "SF Pro Text", system-ui, sans-serif; -webkit-text-size-adjust:100%; }
a { color:var(--accent); }
.top { position:sticky; top:0; z-index:5; display:flex; flex-wrap:wrap; gap:8px 12px; align-items:center; padding:10px 14px 11px; padding-top:calc(10px + env(safe-area-inset-top)); background:var(--brand); border-bottom:1px solid rgba(255,255,255,.18); box-shadow:0 12px 26px rgba(0,0,0,.35); }
.top .brand { display:flex; align-items:center; gap:8px; color:#fff; text-decoration:none; min-width:0; }
.top .brand-name { font:700 21px/1.1 Poppins, -apple-system, system-ui, sans-serif; letter-spacing:-.01em; }
.top .tool-page-label { font:600 11px/1 Poppins, -apple-system, sans-serif; letter-spacing:.08em; text-transform:uppercase; color:rgba(255,255,255,.88); white-space:nowrap; padding:4px 8px; border-radius:999px; background:rgba(255,255,255,.14); }
.top h1 { margin:0; min-width:0; }
.top h1 .logo { width:34px; height:34px; }
.top .tool-buttons { display:flex; gap:8px; flex-wrap:wrap; align-items:center; margin-left:auto; }
.action-button { display:inline-flex; align-items:center; justify-content:center; gap:7px; font:600 13px/1 Poppins, -apple-system, system-ui, sans-serif; padding:9px 13px; min-height:36px; border-radius:12px; text-decoration:none; cursor:pointer; white-space:nowrap; border:none; }
.action-button i { font-size:15px; line-height:1; }
.secondary-button { color:#c4c8e4; background:rgba(15,20,34,.9); border:1px solid rgba(255,162,74,.25); }
@media (max-width: 560px) { .top .tool-buttons { width:100%; margin-left:0; } .top .tool-buttons > * { flex:1 1 0; min-width:0; } }
.wrap { max-width:1100px; margin:14px auto 40px; padding:0 14px; }
.intro { color:var(--muted); font-size:13px; margin:0 0 12px; }
.card { background:var(--card); border-radius:18px; box-shadow:var(--shadow); padding:14px 16px 16px; margin-bottom:14px; }
.card.open { border:1px solid rgba(255,126,182,.35); }
.card h2 { margin:0 0 6px; font:700 18px/1.2 Poppins, -apple-system, system-ui, sans-serif; letter-spacing:-.01em; display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
.card h2 img { width:20px; height:20px; border-radius:4px; }
.card h2 .when { font:400 12px/1 -apple-system, system-ui, sans-serif; color:var(--muted); }
.card h3 { margin:8px 0 6px; font:600 12px/1.2 Poppins, -apple-system, sans-serif; letter-spacing:.05em; text-transform:uppercase; color:var(--muted); }
.muted { color:var(--muted); }
.badges { display:flex; flex-wrap:wrap; gap:6px; margin:6px 0; }
.badge { font-size:12px; padding:2px 8px; border-radius:6px; background:var(--bg); border:1px solid var(--line); color:var(--ink); }
.badge.verdict { font-weight:700; text-transform:uppercase; letter-spacing:.04em; }
.badge.v-dead, .badge.v-stopped { color:var(--no); border-color:var(--no); }
.badge.v-shrunk, .badge.v-empty, .badge.v-sparse { color:var(--accent-soft); border-color:var(--accent-soft); }
.badge.v-lost { color:var(--lost); border-color:var(--lost); }
.badge.v-ok { color:var(--ok); border-color:var(--ok); }
.badge.quality { color:var(--accent-soft); }
.badge.still-listed { color:var(--no); border-color:var(--no); font-weight:700; }
.badge.still-removed { color:var(--muted); }
.page-meta { font-size:12px; color:var(--muted); margin:0 0 4px; word-break:break-all; }
.cols { display:grid; grid-template-columns:1fr; gap:4px 14px; }
@media (min-width: 820px) { .cols { grid-template-columns:1fr 1fr; align-items:start; } }
.findings { margin:0; padding-left:18px; font-size:13px; line-height:1.45; }
.findings li { margin:2px 0; }
.note { margin:10px 0 0; font-size:13px; font-style:italic; color:var(--ink); opacity:.85; }
</style></head>
<body>
<header class="top">
  <h1><a class="brand" href="https://chunky.dad/" aria-label="chunky.dad home"><img class="logo" src="/favicons/favicon-96x96.png" alt="" width="34" height="34"><span class="brand-name">chunky.dad</span><span class="tool-page-label">Source audit</span></a></h1>
  <div class="tool-buttons">
    <a class="action-button secondary-button" href="/review"><i class="bi bi-layers" aria-hidden="true"></i><span>Review</span></a>
    <a class="action-button secondary-button" href="/review/source-audit.json"><i class="bi bi-braces" aria-hidden="true"></i><span>JSON</span></a>
    <a class="action-button secondary-button" href="/"><i class="bi bi-list-ul" aria-hidden="true"></i><span>Results</span></a>
  </div>
</header>
<div class="wrap">
<p class="intro">The Mac audits three sites after every run (troubled and lost ones first, every site about every two weeks): the listing page's own text beside what the run extracted, read by the local model; every lost series is looked for on its site. Findings are a report for the fix queue — nothing here writes to the calendar.${lastRun ? ` Last audit ${esc(lastRun.date)} (run ${esc(lastRun.run_id)}): ${esc(String(lastRun.audited.length))} site${lastRun.audited.length === 1 ? '' : 's'} audited${lastRun.losses.length ? `, ${esc(String(lastRun.losses.length))} loss check${lastRun.losses.length === 1 ? '' : 's'}` : ''}.` : ' No audit has run yet.'}</p>
${open.length ? `<h3 class="muted" style="margin:0 0 8px;">${open.length} site${open.length === 1 ? '' : 's'} with open findings</h3>${open.map(card).join('')}` : '<div class="card"><h2>Nothing open</h2><p class="muted">No site has findings waiting on a fix.</p></div>'}
${quiet.length ? `<h3 class="muted" style="margin:14px 0 8px;">${quiet.length} site${quiet.length === 1 ? '' : 's'} audited, nothing open</h3>${quiet.map(card).join('')}` : ''}
</div></body></html>`;
}

function renderReviewEmptyPage(message, options = {}) {
    return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Review · chunky.dad</title></head>
<body style="font:15px -apple-system, sans-serif; max-width:640px; margin:40px auto; padding:0 16px;">
<h1>🃏 Review</h1>
${options.runStaleBanner || ''}<p>${escapeHtmlText(message)}</p>
${options.sharedRoot ? `<p style="opacity:0.7;">Shared dir: <code>${escapeHtmlText(options.sharedRoot)}</code></p>` : ''}
<p><a href="/">← Results</a> · <a href="/run-form">▶ Run scraper</a></p>
</body></html>`;
}

// The deck page. Cards are server-rendered (renderReviewCard) and shipped
// inline with the deck JSON; the page script owns the stack, the swipe
// gesture, the reject sheet, undo, and the decide POSTs.
// THE FRIEND'S PAGE (phone-a-friend/index.html on the website — owner, 2026-10-03:
// "same ui that I have for the most part. It should get our future
// improvements too"). It IS the review deck, rendered in friend mode with
// no cards: the same CSS, card stack, gestures and reasons sheet. The
// cards arrive in the link as the deck's own card HTML; decisions stay on
// the page and leave as a reply link. tools/build-phone-a-friend-page.js writes
// it; a test fails when the committed file is not what this renders, so
// every deck change reaches friends with the next build.
function renderFriendPage() {
    return renderReviewPage({ runId: '', savedAt: null, environment: null, cards: [], decided: [], counts: {}, waitingGone: [], friends: [] },
        { friendMode: true, runs: [], ctx: {}, scriptName: 'display-saved-run' });
}

function renderReviewPage(deck, options = {}) {
    const runs = Array.isArray(options.runs) ? options.runs : [];
    // The link without the decision stamp: the page adds it, and keeps it
    // current after every swipe (renderExecute).
    const scriptLink = buildScriptableExecuteLink(deck.runId, options.scriptName, deck.runUrl || '');
    const ctx = options.ctx || {};
    const cards = deck.cards.map((entry) => ({
        id: entry.id,
        kind: entry.kind,
        key: entry.key,
        sourceIndex: entry.sourceIndex,
        proposal: entry.proposal,
        bearIdentity: entry.display && entry.display.bearIdentity ? entry.display.bearIdentity : null,
        eventTags: entry.display && Array.isArray(entry.display.tags) ? entry.display.tags : [],
        bearVerdictTags: entry.display && Array.isArray(entry.display.bearVerdictTags) ? entry.display.bearVerdictTags : [],
        fixTarget: entry.fixTarget || null,
        series: entry.series || null,
        asked: entry.asked || [],
        advice: entry.advice || [],
        picture: entry.picture || null,
        // Low risk (tools/event-shape.js): the class of a card whose shape
        // report is clean, or the class it had before the owner pulled it
        // out to the stack.
        lowRisk: entry.lowRisk || null,
        lowRiskHeld: entry.lowRiskHeld || null,
        // Parked as a maybe (the Maybes tab only); what makes a not-bear
        // card worth a look (its tab's order).
        parked: entry.parked === true,
        worth: Array.isArray(entry.worth) ? entry.worth : [],
        html: renderReviewCard(entry, ctx)
    }));
    const decided = deck.decided.map((entry) => ({
        id: entry.id,
        kind: entry.kind,
        key: entry.key,
        verdict: entry.decision.verdict,
        stampedAt: entry.decision.stampedAt || null,
        reason: entry.decision.reason || null,
        executed: entry.executed || null,
        pendingExecute: entry.pendingExecute === true,
        phoneRefused: entry.phoneRefused || null,
        via: entry.via || null,
        // An approved series the phone does not write: its Save file's UID
        // and, once the calendar answers for it, where it was seen.
        seriesSave: entry.seriesSave || null,
        rejectionMode: entry.rejectionMode || '',
        title: entry.kind === 'bar' ? entry.proposal.name : entry.proposal.title,
        proposal: entry.proposal,
        bearIdentity: entry.display && entry.display.bearIdentity ? entry.display.bearIdentity : null,
        fixTarget: entry.fixTarget || null,
        noteKey: entry.noteKey || '',
        asked: entry.asked || [],
        advice: entry.advice || [],
        picture: entry.picture || null,
        // Approved by the deck under a low-risk switch: its class.
        auto: eventShape.readLowRiskAutoClass(entry.decision.reason) || (entry.autoApproved && entry.autoApproved.lowRisk) || null,
        html: renderReviewCard(entry, ctx)
    }));
    // The tags a swipe may give (EventSchema.EVENT_TAGS, minus the derived
    // ones): the sheet's "keep it, not bear" chips.
    const eventTagChoices = (() => {
        try {
            const { EventSchema } = require(path.join(repoRoot, 'scripts', 'event-schema'));
            const vocabulary = EventSchema.EVENT_TAGS || {};
            return Object.keys(vocabulary).filter((tag) => vocabulary[tag] && vocabulary[tag].who !== 'derived')
                .map((tag) => ({ tag, label: vocabulary[tag].label || tag }));
        } catch (_) { return []; }
    })();
    const payload = {
        eventTagChoices,
        runId: deck.runId,
        savedAt: deck.savedAt,
        environment: deck.environment,
        cityNames: deck.cityNames && typeof deck.cityNames === 'object' ? deck.cityNames : {},
        cards,
        decided,
        waitingGone: Array.isArray(deck.waitingGone) ? deck.waitingGone : [],
        // "report" (the default): the phone writes no series, an approved
        // one waits for its Save; the calendar each city's file goes into.
        seriesSaveMode: deck.seriesSave && typeof deck.seriesSave.mode === 'string' ? deck.seriesSave.mode : 'report',
        calendarNames: (() => {
            const names = {};
            const cities = ctx && ctx.adapter && ctx.adapter.cities && typeof ctx.adapter.cities === 'object' ? ctx.adapter.cities : {};
            for (const [key, config] of Object.entries(cities)) {
                if (config && typeof config.calendar === 'string' && config.calendar.trim()) names[key] = config.calendar.trim();
            }
            return names;
        })(),
        counts: deck.counts,
        lastExecution: deck.lastExecution || null,
        runUrl: deck.runUrl || null,
        decisionStore: deck.decisionStore && Number.isInteger(deck.decisionStore.count) ? { count: deck.decisionStore.count, newest: String(deck.decisionStore.newest || '') } : null,
        phoneNotes: Array.isArray(deck.phoneNotes) ? deck.phoneNotes.map((note) => ({ at: note.at || note.receivedAt || null, title: note.title || '', message: note.message || '', runId: note.runId || null, summary: note.summary || null })) : [],
        tags: reviewQueue.REVIEW_REASON_TAGS,
        goneTags: reviewQueue.GONE_REASON_TAGS,
        manualTags: reviewQueue.MANUAL_REASON_TAGS,
        twinTags: reviewQueue.TWIN_REASON_TAGS,
        executeLink: scriptLink,
        friends: Array.isArray(deck.friends) ? deck.friends : [],
        // The Low risk tab: class labels and which classes are switched on.
        lowRisk: deck.lowRisk && typeof deck.lowRisk === 'object' ? deck.lowRisk : { classes: eventShape.LOW_RISK_CLASSES, auto: eventShape.emptyDeckSettings().auto, held: 0 },
        adviceBase: deck.adviceBase || reviewQueue.ADVICE_PAGE_DEFAULT_BASE,
        // The friend's copy of this page (renderFriendPage): no server
        // behind it — the cards arrive in the link, the answers leave in one.
        friendMode: options.friendMode === true
    };
    // The newest 20 runs, plus the deck's own run when it is older than that
    // (the picker must always show what is on screen).
    const listed = runs.slice(0, 20);
    if (deck.runId && !listed.some((run) => run.runId === deck.runId)) {
        listed.push({ runId: deck.runId, available: true });
    }
    const runOptions = listed.map((run) => {
        const selected = run.runId === deck.runId ? ' selected' : '';
        const shapeLabel = reviewQueue.describeRunShapeLabel(run.shape);
        const label = `${run.runId}${run.available ? '' : ' (syncing)'}${shapeLabel ? ` · ${shapeLabel}` : ''}`;
        return `<option value="${escapeHtmlText(run.runId)}"${selected}${run.available ? '' : ' disabled'}>${escapeHtmlText(label)}</option>`;
    }).join('');
    const SharedCore = require(path.join(repoRoot, 'scripts', 'shared-core')).SharedCore;
    const shapeLabel = reviewQueue.describeRunShapeLabel(deck.runShape);
    const savedLabel = deck.savedAt || deck.runId
        ? escapeHtmlText(`run ${SharedCore.formatRunAgeLabel(deck.savedAt, deck.runId)}${shapeLabel ? ` · ${shapeLabel}` : ''}`)
        : '';
    const missingCalendars = Array.isArray(deck.missingCalendars) ? deck.missingCalendars : [];
    const snapshotLink = buildScriptableSnapshotLink(options.scriptName);
    const phoneListAge = typeof options.phoneCalendarListCapturedAt === 'string' && options.phoneCalendarListCapturedAt
        ? options.phoneCalendarListCapturedAt.slice(0, 10)
        : '';
    // The snapshot refresh is always on the page, not only inside the
    // missing-calendar notice (owner, 2026-09-30: "I don't see an option to
    // refresh the local file on scriptable" — the notice was the only place
    // it lived, and it shows only while a calendar is missing).
    const snapshotBlock = `<div class="snapshot"><a href="${escapeHtmlText(snapshotLink)}">🔄 Refresh the phone's calendar snapshot</a><small>Opens Scriptable: reads the phone's calendars and rewrites the snapshot the Mac analyses against — no scrape, no calendar write.${phoneListAge ? ` The phone's calendar list is from ${escapeHtmlText(phoneListAge)}.` : ''}</small></div>`;
    const missingCalendarNotice = missingCalendars.length > 0
        ? `<div class="missing-cal">❌ No calendar on the phone for ${missingCalendars.map((entry) => `<b>${escapeHtmlText(entry.city)}</b> (${escapeHtmlText(entry.calendarName)} · ${entry.events} event${entry.events === 1 ? '' : 's'})`).join(', ')} — the phone cannot write those until a calendar with that exact name exists.${phoneListAge ? ` The phone's calendar list is from ${escapeHtmlText(phoneListAge)}.` : ''} <a href="${escapeHtmlText(snapshotLink)}">Refresh it on the phone</a> after adding calendars.</div>`
        : '';
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">${options.friendMode === true ? '\n<meta name="robots" content="noindex">' : ''}
<title>${options.friendMode === true ? 'chunky.dad/phone-a-friend' : 'Review · chunky.dad (on your Mac)'}</title>
<link rel="icon" type="image/png" sizes="32x32" href="/favicons/favicon-32x32.png">
<link rel="apple-touch-icon" sizes="180x180" href="${options.friendMode === true ? '/favicons/apple-touch-icon.png' : '/favicons/review-icon-180.png'}">
${options.friendMode === true ? '' : '<link rel="manifest" href="/review/manifest.webmanifest">\n<meta name="apple-mobile-web-app-capable" content="yes">\n<meta name="mobile-web-app-capable" content="yes">\n<meta name="apple-mobile-web-app-title" content="Review">\n<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">'}
<meta name="theme-color" content="#151412">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Poppins:wght@600;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/bootstrap-icons@1.11.3/font/bootstrap-icons.min.css">
${options.friendMode === true ? '<script src="/js/offline.js" defer></script>\n' : `<script src="/review-outbox.js"></script>
<script id="deck-worker">
// The deck's own service worker (tools/review-sw.js): the last loaded deck
// opens with no connection to the Mac. Only over HTTPS (the tailnet name)
// or localhost — a worker needs a secure page; over the bare IP nothing
// changes. The first page load is not seen by the worker, so it is sent.
(function () {
  if (typeof navigator === 'undefined' || typeof location === 'undefined' || !('serviceWorker' in navigator)) return;
  if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') return;
  var had = !!navigator.serviceWorker.controller;
  window.addEventListener('load', function () {
    navigator.serviceWorker.register('/review-sw.js', { scope: '/' }).then(function (registration) {
      if (had) return;
      navigator.serviceWorker.ready.then(function (ready) {
        var worker = navigator.serviceWorker.controller || (ready && ready.active) || registration.active;
        var loaded = [];
        try { performance.getEntriesByType('resource').forEach(function (e) { if (e.name && loaded.indexOf(e.name) === -1) loaded.push(e.name); }); } catch (e) {}
        if (worker) { try { worker.postMessage({ type: 'save-page', url: location.href, resources: loaded }); } catch (e) {} }
      }, function () {});
    }).catch(function () {});
  });
})();
</script>
`}<style>
/* The tool pages' look (testing/event-builder.html): one dark scheme,
   the site's purple header, navy panels, an orange primary. */
:root { color-scheme:dark; --bg:#0b0d13; --card:#1c2235; --panel:#141826; --ink:#f6f7ff; --muted:#8e94b6; --line:rgba(255,255,255,0.09); --accent:#ff7b2f; --accent-soft:#ffa24a; --brand:#667eea; --ok:#2f9e5f; --no:#d0453c; --skip:#8e94b6; --shadow:0 14px 32px rgba(0,0,0,0.45); }
* { box-sizing:border-box; }
html { background:var(--bg); }
body { background:radial-gradient(circle at top, #1b2033 0%, #0b0d13 45%, #07090f 100%) fixed; }
html, body { margin:0; color:var(--ink); font:15px/1.4 -apple-system, "SF Pro Text", system-ui, sans-serif; -webkit-text-size-adjust:100%; }
/* iOS Safari zoom traps: a double-tap on a button (two quick swipes or
   taps on Approve/Reject) is a double-tap-to-zoom unless the element opts
   out with touch-action:manipulation, and focusing any form control whose
   font is under 16px auto-zooms the page in (and back out on blur) — the
   reject sheet's textarea did exactly that. Pinch-zoom stays allowed. */
html, body, button, a, .controls, .sheet, .top { touch-action:manipulation; }
select, textarea, input { font-size:16px; }
a { color:var(--accent); }
.top { position:sticky; top:0; z-index:5; display:flex; flex-wrap:wrap; gap:8px 12px; align-items:center; padding:10px 14px 11px; padding-top:calc(10px + env(safe-area-inset-top)); background:var(--brand); border-bottom:1px solid rgba(255,255,255,.18); box-shadow:0 12px 26px rgba(0,0,0,.35); }
.top .brand { display:flex; align-items:center; gap:8px; color:#fff; text-decoration:none; min-width:0; }
.top .brand-name { font:700 21px/1.1 Poppins, -apple-system, system-ui, sans-serif; letter-spacing:-.01em; }
.top .tool-page-label { font:600 11px/1 Poppins, -apple-system, sans-serif; letter-spacing:.08em; text-transform:uppercase; color:rgba(255,255,255,.88); white-space:nowrap; padding:4px 8px; border-radius:999px; background:rgba(255,255,255,.14); }
.top .tool-buttons { display:flex; gap:8px; flex-wrap:wrap; align-items:center; margin-left:auto; }
.action-button { display:inline-flex; align-items:center; justify-content:center; gap:7px; font:600 13px/1 Poppins, -apple-system, system-ui, sans-serif; padding:9px 13px; min-height:36px; border-radius:12px; text-decoration:none; cursor:pointer; white-space:nowrap; }
.action-button i { font-size:15px; line-height:1; }
.primary-button { border:none; color:#1b1308; background:linear-gradient(135deg, var(--accent-soft), var(--accent)); box-shadow:0 10px 24px rgba(0,0,0,.35); }
.secondary-button { color:#c4c8e4; background:rgba(15,20,34,.9); border:1px solid rgba(255,162,74,.25); }
.subbar { display:flex; flex-wrap:wrap; gap:6px 12px; align-items:center; max-width:560px; margin:10px auto 0; padding:0 14px; }
@media (max-width: 560px) { .top .tool-buttons { width:100%; margin-left:0; } .top .tool-buttons > * { flex:1 1 0; min-width:0; } }
/* Every row of the header is a row the card does not get: on a phone the
   Results link shares the first row with the run picker instead of taking
   a row of its own under the pills, and the age line and pills follow.
   Four things on that row (the run, Results, Source audit, Metrics) do not
   fit with their words at phone width — the words overran their icons and
   each other (2026-10-26) — so there the links are their icons (each keeps
   its title), and the run picker takes the room they give up. The friend
   page's orange Send back keeps its words: it is the one button there. */
@media (max-width: 560px) {
  .top .tool-buttons .secondary-button span { position:absolute; width:1px; height:1px; overflow:hidden; clip:rect(0 0 0 0); white-space:nowrap; }
  .top .tool-buttons a.secondary-button { flex:0 0 auto; padding:9px 12px; }
  .top .tool-buttons a.secondary-button i { font-size:17px; }
  .top .tool-buttons select.action-button { flex:1 1 0; }
}

.top h1 { margin:0; min-width:0; }
.top h1 .logo { width:34px; height:34px; }
.card h2 { font-family:Poppins, -apple-system, system-ui, sans-serif; letter-spacing:-.01em; }
.top select.action-button { font-size:14px; appearance:none; -webkit-appearance:none; padding-right:28px; background:rgba(15,20,34,.9) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6'%3E%3Cpath d='M0 0l5 6 5-6z' fill='%23c4c8e4'/%3E%3C/svg%3E") no-repeat right 10px center; }
.pills { display:flex; gap:6px; flex-wrap:wrap; }
.pill { font-size:12px; padding:3px 9px; border-radius:999px; border:1px solid var(--line); background:var(--card); color:var(--muted); cursor:pointer; }
.pill.on { border-color:var(--accent); color:var(--ink); font-weight:600; }
.pill b { color:var(--ink); }
/* The filter tabs are ONE row that scrolls sideways. Wrapped, a dozen tabs
   took four rows and pushed the Approve row below the fold at iPhone Safari
   height (664px). A fade marks an edge that has more tabs behind it
   (fitFilters in the page script sets cut-l / cut-r). */
#filters { flex:1 1 100%; min-width:0; flex-wrap:nowrap; overflow-x:auto; overscroll-behavior-x:contain; -webkit-overflow-scrolling:touch; scrollbar-width:none; padding:8px 0; margin:-8px 0; }
#filters::-webkit-scrollbar { display:none; }
#filters .pill { flex:0 0 auto; white-space:nowrap; }
#filters.cut-r { -webkit-mask-image:linear-gradient(to left, transparent 0, #000 36px); mask-image:linear-gradient(to left, transparent 0, #000 36px); }
#filters.cut-l { -webkit-mask-image:linear-gradient(to right, transparent 0, #000 36px); mask-image:linear-gradient(to right, transparent 0, #000 36px); }
#filters.cut-l.cut-r { -webkit-mask-image:linear-gradient(to right, transparent 0, #000 36px, #000 calc(100% - 36px), transparent 100%); mask-image:linear-gradient(to right, transparent 0, #000 36px, #000 calc(100% - 36px), transparent 100%); }
/* The stack's height is what the screen has left once the header, the
   buttons and the hint line are on it (fitStage in the page script sets
   --stage-h). A fixed 68vh put the Approve / Not yet row below the fold on
   any screen shorter than ~770px — iPhone Safari with its toolbars showing
   is 664px — and the flyer, sized in vh, took the card with it. */
.stage { position:relative; max-width:560px; margin:14px auto 0; padding:0 14px; height:var(--stage-h, min(68vh, 640px)); }
/* A card dragged or thrown sideways must never widen the page: iOS grows
   the layout to fit it and the whole screen stretches and bounces. */
html, body { overflow-x:clip; overscroll-behavior-x:none; }
body { overscroll-behavior-y:none; }
.card { position:absolute; inset:0 14px; background:var(--card); border-radius:18px; box-shadow:var(--shadow); overflow:hidden; touch-action:pan-y; user-select:none; -webkit-user-select:none; transition:transform .25s ease, opacity .25s ease; will-change:transform; }
.card.dragging { transition:none; }
.card.behind { pointer-events:none; }
.card.behind2 { pointer-events:none; }
/* The cards underneath are only edges: their words never show through. */
.card.behind > *, .card.behind2 > * { visibility:hidden; }
.card.gone-right, .card.gone-left, .card.gone-down { pointer-events:none; }
.card.behind, .card.behind2 { transform:translate3d(0,10px,0) scale(.96); }
.card.behind2 { transform:translate3d(0,20px,0) scale(.92); }
@media (prefers-reduced-motion: reduce) { .card { transition:none; } }
.card-body { height:100%; overflow-y:auto; -webkit-overflow-scrolling:touch; padding:14px 16px 18px; }
.thumb { margin:-14px -16px 12px; background:#0d0c0b; display:flex; justify-content:center; position:relative; cursor:zoom-in; }
.card { -webkit-touch-callout:none; }
.thumb img { display:block; max-width:100%; width:auto; height:auto; max-height:40vh; max-height:calc(var(--stage-h, 68vh) * 0.59); object-fit:contain; }
.thumb.portrait img { max-height:46vh; max-height:calc(var(--stage-h, 68vh) * 0.68); }
.thumb.landscape img { width:100%; max-height:32vh; max-height:calc(var(--stage-h, 68vh) * 0.47); }
.thumb.placeholder img { filter:grayscale(1); opacity:.5; }
.thumb-badge { position:absolute; left:10px; bottom:10px; font-size:11px; background:rgba(0,0,0,.65); color:#fff; padding:2px 8px; border-radius:999px; }
.kind-row { display:flex; flex-wrap:wrap; gap:8px; align-items:center; margin-bottom:8px; }
.kind-row .reason { font-size:12px; }
.badges { display:flex; flex-wrap:wrap; gap:6px; margin:6px 0; }
.badge { font-size:12px; padding:2px 8px; border-radius:6px; background:var(--bg); border:1px solid var(--line); color:var(--ink); }
.badge.warn { color:var(--no); border-color:var(--no); }
.utc { font-size:12px; color:var(--muted); margin:0 0 3px 22px; }
.route a { color:var(--ink); text-decoration:underline; text-decoration-color:var(--line); text-underline-offset:3px; }
.chgs { margin:10px 0; border:1px solid var(--line); border-radius:10px; overflow:hidden; }
.chgs-head { display:flex; justify-content:space-between; padding:5px 10px; font-size:11px; text-transform:uppercase; letter-spacing:.05em; color:var(--muted); background:var(--bg); }
.chg { display:grid; grid-template-columns:84px 1fr; gap:3px 10px; padding:8px 10px; border-top:1px solid var(--line); font-size:14px; }
.chg-k { font-size:11px; text-transform:uppercase; letter-spacing:.05em; color:var(--muted); padding-top:2px; }
.chg-v { word-break:break-word; }
.chg .was { color:var(--muted); }
.chg .arrow { margin:0 6px; color:var(--muted); }
.chg .now { color:var(--ok); font-weight:600; }
.chg .now a { color:var(--ok); }
.chg .now .chg-default { display:block; color:var(--muted); font-weight:400; font-size:12px; }
.chg .none { color:var(--muted); font-style:italic; font-weight:400; }
.chg-n { grid-column:2; font-size:12px; color:var(--muted); }
.chg-n.warn { color:var(--no); font-weight:600; }
.chg-n.why { color:var(--ink); opacity:.8; }
.chg-notes .now { color:var(--ink); }
.badge.drift { font-weight:600; }
.drift { margin:10px 0; border:1px solid var(--no); border-radius:10px; overflow:hidden; }
.drift-head { padding:5px 10px; font-size:11px; text-transform:uppercase; letter-spacing:.05em; color:var(--no); background:var(--bg); font-weight:600; }
.fact { display:grid; grid-template-columns:96px 1fr; gap:3px 10px; padding:7px 10px; border-top:1px solid var(--line); font-size:13px; }
.fact-k { font-size:11px; text-transform:uppercase; letter-spacing:.05em; color:var(--muted); padding-top:2px; }
.fact-v { word-break:break-word; }
.fact-v.warn { color:var(--no); font-weight:600; }
.fact-v .none { color:var(--muted); font-style:italic; }
.evidence { margin:8px 0 0; padding-left:18px; font-size:12px; color:var(--muted); }
.notes { margin-top:10px; font-size:12px; }
.notes summary { cursor:pointer; color:var(--muted); }
.notes table { width:100%; border-collapse:collapse; margin-top:6px; }
.notes th, .notes td { text-align:left; vertical-align:top; padding:3px 6px; border-top:1px solid var(--line); word-break:break-word; }
.notes th { color:var(--muted); font-weight:600; width:30%; }
.map { margin:10px -16px 0; height:170px; pointer-events:none; background:var(--bg); }
.map iframe { width:100%; height:100%; border:0; }
.desc-more { font-size:12px; color:var(--accent); cursor:pointer; margin-top:2px; }
.desc:not(.clamped) + .desc-more { display:none; }
.lightbox { position:fixed; inset:0; z-index:40; display:none; align-items:center; justify-content:center; background:rgba(5,6,10,.93); padding:calc(14px + env(safe-area-inset-top)) 14px calc(14px + env(safe-area-inset-bottom)); cursor:zoom-out; }
.lightbox.open { display:flex; }
.lightbox img { max-width:100%; max-height:100%; width:auto; height:auto; object-fit:contain; border-radius:12px; box-shadow:0 18px 60px rgba(0,0,0,.6); }
.kind { display:inline-block; font-size:12px; font-weight:700; letter-spacing:.04em; text-transform:uppercase; padding:3px 8px; border-radius:6px; margin-bottom:8px; }
.kind-new { background:rgba(47,158,95,.14); color:var(--ok); }
.kind-merge { background:rgba(255,107,53,.16); color:var(--accent); }
.kind-bar { background:rgba(80,120,255,.14); color:#4a6cf7; }
.kind-dropped { background:rgba(208,69,60,.14); color:var(--no); }
.kind-notice { background:rgba(142,148,182,.16); color:var(--muted); }
/* A title, a host or quoted poster text can be one unbroken run of letters
   (a URL inside the quote): it wraps inside the card instead of running
   off its right edge, where the card clips it. */
.card-body h2, .card-body .line { overflow-wrap:anywhere; }
.kind-gone { background:rgba(122,92,199,.16); color:#7a5cc7; }
/* Manual cards: the assistant's one-offs — teal, a band across the top, a tinted body. */
.kind-manual { background:rgba(0,140,140,.18); color:#0a7f7f; }
.card-body.manual { background:linear-gradient(180deg, rgba(0,140,140,.12), rgba(0,140,140,.04) 120px, transparent 200px); }
.card:has(> .card-body.manual) { box-shadow:0 0 0 2px rgba(0,140,140,.6), var(--shadow); }
.manual-band { margin:-14px -16px 10px; padding:7px 16px; background:#0a7f7f; color:#fff; font-size:12px; font-weight:700; letter-spacing:.03em; }
.manual-why { font-size:15px; margin:8px 0; }
.manual-band + .thumb { margin-top:-10px; }
.party-why { display:flex; flex-direction:column; gap:4px; }
.sheet.party .mode-never, .sheet.party #sheet-tags, .sheet.party .sheet-fix-note { display:none; }
.party-description { display:-webkit-box; -webkit-line-clamp:6; -webkit-box-orient:vertical; overflow:hidden; }
.manual-changes { border-collapse:collapse; width:100%; margin:8px 0; font-size:13px; }
.manual-changes th { text-align:left; font-weight:600; padding:4px 6px 4px 0; white-space:nowrap; vertical-align:top; }
.manual-changes td { padding:4px 4px; vertical-align:top; overflow-wrap:anywhere; }
.manual-changes td.from { color:#b3261e; text-decoration:line-through; }
.manual-changes td.to { color:#1f6f43; font-weight:600; }
.manual-changes td.arrow { color:var(--muted); white-space:nowrap; }
.manual-options { display:grid; grid-template-columns:1fr; gap:8px; margin:8px 0; }
.manual-options .opt { border-radius:10px; padding:10px 12px; border:1px solid rgba(0,140,140,.45); font-weight:600; }
.manual-options .opt .twin-tag { display:block; color:#0a7f7f; margin-bottom:4px; }
.manual-options .opt.b { border-style:dashed; }
.manual-options.with-pictures { grid-template-columns:1fr 1fr; }
/* Side by side, each option sits on the side its swipe goes to. */
.manual-options.with-pictures .opt.a { order:2; }
.manual-options.with-pictures .opt.b { order:1; }
.manual-options .opt-img { display:block; width:96px; height:96px; object-fit:contain; margin:4px auto 8px; border-radius:12px; image-rendering:auto; background:repeating-conic-gradient(#d9d9d9 0% 25%, #f4f4f4 0% 50%) 50% / 16px 16px; }
/* Calendar twins: a hand-kept record to clear, never a source proposal — its own colour family (amber), a band across the top and a tinted body. */
.kind-twin { background:rgba(214,122,0,.18); color:#b35c00; }
.card-body.twin { background:linear-gradient(180deg, rgba(214,122,0,.10), rgba(214,122,0,.03) 120px, transparent 200px); }
.card:has(> .card-body.twin) { box-shadow:0 0 0 2px rgba(214,122,0,.55), var(--shadow); }
.twin-band { margin:-14px -16px 10px; padding:7px 16px; background:#d67a00; color:#fff; font-size:12px; font-weight:700; letter-spacing:.03em; }
.twin-pair { display:grid; grid-template-columns:minmax(0, 1fr); gap:10px; margin:10px 0; }
@media (min-width:700px) { .twin-pair { grid-template-columns:minmax(0, 1fr) minmax(0, 1fr); } }
/* A grid column of plain 1fr is as wide as its longest unbreakable line: a
   long link chip pushed the whole side off the card's right edge. */
.twin-side { border-radius:10px; padding:10px 12px; border:1px solid rgba(214,122,0,.35); min-width:0; overflow-wrap:anywhere; }
.twin-side h3 { margin:2px 0 6px; font-size:15px; }
.twin-side.twin-extra { background:rgba(179,38,30,.08); border-color:rgba(179,38,30,.45); }
.twin-side.twin-keep { background:rgba(31,111,67,.08); border-color:rgba(31,111,67,.45); }
.twin-tag { font-size:11px; font-weight:800; letter-spacing:.08em; text-transform:uppercase; }
.twin-extra .twin-tag { color:#b3261e; } .twin-keep .twin-tag { color:#1f6f43; }
.twin-facts { list-style:none; margin:4px 0; padding:0; font-size:13px; line-height:1.5; overflow-wrap:anywhere; }
.twin-facts .chip { display:inline-block; max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; vertical-align:bottom; }
.kind-conflict { background:rgba(255,123,47,.16); color:var(--accent); }
/* The stored verdicts side by side: one tile each, the bear side in the
   approve green, the not-bear side in the reject red, so the tiles read
   like the swipe that settles them. */
.verdicts { display:grid; grid-template-columns:repeat(auto-fit, minmax(140px, 1fr)); gap:8px; margin:8px 0; }
.verdicts .verdict { padding:8px 10px; border:1px solid var(--line); border-radius:10px; background:var(--bg); font-size:13px; }
.verdicts .verdict b { display:block; font-size:15px; margin-bottom:2px; }
.verdicts .verdict small { color:var(--muted); font-size:12px; line-height:1.35; }
.verdicts .is-bear { border-color:var(--ok); }
.verdicts .is-bear b { color:var(--ok); }
.verdicts .is-not-bear { border-color:var(--no); }
.verdicts .is-not-bear b { color:var(--no); }
.sheet.gone .sheet-modes .mode-notbear, .sheet.gone .sheet-modes .mode-never, .sheet.gone .sheet-fix-note { display:none; }
.curated { color:var(--ok); font-weight:700; }
.place-check { font-size:13px; line-height:1.35; margin:1px 0 4px 22px; }
.pc-line.pc-ok { color:var(--ok); }
.pc-line.pc-note { color:var(--muted); }
.pc-line.pc-check { color:var(--accent-soft); }
.pc-line.pc-warn { color:var(--no); font-weight:600; }
.bear-row { margin:8px 0; padding:6px 10px; border:1px solid var(--line); border-radius:10px; background:var(--bg); font-size:13px; }
.bear-notice { margin-top:5px; padding-top:5px; border-top:1px dashed var(--line); }
.shape-row { margin:6px 0; font-size:13px; line-height:1.4; }
.shape-line { padding:1px 0; }
.shape-line.warn { color:var(--accent-soft); font-weight:600; }
.shape-line.muted { color:var(--muted); }
.lowrisk { max-width:720px; margin:10px auto 0; padding:0 14px 8px; }
.lr-head { display:flex; gap:12px; align-items:center; justify-content:space-between; flex-wrap:wrap; padding:10px 12px; border:1px solid var(--line); border-radius:12px; background:var(--card); }
.lr-say { flex:1 1 220px; min-width:0; font-size:12px; color:var(--muted); line-height:1.4; }
.lr-say b { display:block; font-size:16px; color:var(--ink); font-variant-numeric:tabular-nums; }
.lr-approve { font:inherit; font-size:15px; font-weight:700; padding:10px 16px; border-radius:999px; border:none; background:var(--ok); color:#fff; cursor:pointer; white-space:nowrap; }
.lr-approve:disabled { opacity:.4; cursor:default; }
.lr-class { margin-top:16px; }
.lr-class-head { display:flex; gap:10px; align-items:flex-start; justify-content:space-between; }
.lr-class-head h3 { margin:0; font-size:14px; }
.lr-class-head h3 b { color:var(--muted); font-weight:600; margin-left:4px; font-variant-numeric:tabular-nums; }
.lr-class-head p { margin:2px 0 0; font-size:12px; color:var(--muted); line-height:1.35; }
.lr-switch { flex:none; display:inline-flex; align-items:center; gap:7px; font:inherit; font-size:12px; color:var(--muted); background:none; border:none; padding:2px 0; cursor:pointer; white-space:nowrap; }
.lr-switch .track { width:34px; height:20px; border-radius:999px; background:var(--line); position:relative; transition:background .15s; flex:none; }
.lr-switch .track::after { content:''; position:absolute; top:2px; left:2px; width:16px; height:16px; border-radius:50%; background:var(--muted); transition:transform .15s, background .15s; }
.lr-switch.on { color:var(--ink); }
.lr-switch.on .track { background:var(--ok); }
.lr-switch.on .track::after { transform:translateX(14px); background:#fff; }
.lr-grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(104px, 1fr)); gap:8px; margin-top:8px; }
.lr-tile { display:flex; flex-direction:column; text-align:left; font:inherit; color:var(--ink); background:var(--card); border:1px solid var(--line); border-radius:10px; padding:0; overflow:hidden; cursor:pointer; min-width:0; }
.lr-tile .pic { width:100%; aspect-ratio:1/1; object-fit:cover; background:var(--line); display:flex; align-items:center; justify-content:center; font-size:26px; }
.lr-tile .pic.none { font-size:11px; color:var(--muted); }
.lr-tile .t { font-size:12px; font-weight:600; line-height:1.25; padding:6px 7px 0; display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden; overflow-wrap:anywhere; }
.lr-tile .d { font-size:11px; color:var(--muted); padding:2px 7px 0; line-height:1.3; overflow-wrap:anywhere; }
.lr-tile .d:last-child { padding-bottom:7px; }
.lr-none, .lr-held { font-size:12px; color:var(--muted); margin-top:8px; }
.lr-held button, .lr-tile .undo { font:inherit; font-size:12px; font-weight:600; background:var(--card); color:var(--ink); border:1px solid var(--line); border-radius:999px; padding:4px 10px; cursor:pointer; white-space:nowrap; }
.lr-held button { margin-left:6px; }
.lr-tile.done { cursor:default; }
.lr-tile.done .ok { color:var(--ok); font-weight:600; }
.lr-tile .undo { align-self:flex-start; margin:6px 7px 7px; }
.lr-tile:focus-visible, .lr-switch:focus-visible, .lr-approve:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
@media (prefers-reduced-motion: reduce) { .lr-switch .track, .lr-switch .track::after { transition:none; } }
.missing-cal { margin:8px 16px 0; padding:8px 12px; border:1px solid var(--no); border-radius:10px; font-size:13px; background:var(--card); }
.series { margin:0 0 8px; padding:6px 10px; border:1px solid var(--line); border-radius:10px; font-size:13px; background:var(--bg); }
.series .nights { display:flex; flex-wrap:wrap; gap:4px; margin-top:6px; }
.series .nights .chip { font-size:12px; padding:2px 8px; }
.sheet-modes { display:grid; gap:8px; margin:10px 0 12px; }
.sheet-modes .mode { display:flex; flex-direction:column; gap:2px; text-align:left; font:inherit; padding:12px 14px; border-radius:12px; border:1px solid var(--line); background:var(--bg); color:var(--ink); cursor:pointer; }
.sheet-modes .mode b { font-size:16px; }
.sheet-modes .mode span { font-size:12px; color:var(--muted); }
.sheet-modes .mode-fix { border-color:var(--accent, #ff6b35); }
.sheet-modes .mode-tagged-wrap { padding:0; border:0; background:none; gap:6px; }
.sheet-modes .mode-tagged { border-color:#2bb3a3; width:100%; }
.sheet-modes .mode-bear-tags { border-color:#c98a2b; width:100%; }
.tag-chips-label { font-size:12px; color:var(--muted, #777); padding:0 2px; }
.sheet-modes .tag-chips { display:flex; flex-wrap:wrap; gap:6px; padding:0 2px; }
.sheet-modes .tag-chips .chip.on { background:#2bb3a3; border-color:#2bb3a3; color:#fff; }
.sheet.no-tags .mode-tagged-wrap { display:none; }
.sheet.fix-first .sheet-modes .mode:not(.mode-fix) { opacity:.45; }
.sheet.fix-first .sheet-modes .mode-fix { border-width:2px; }
.sheet-fix-note, .waiting-note { font-size:12px; color:var(--muted); margin:0 0 6px; }
.sheet-friend { display:none; gap:6px; flex-wrap:wrap; align-items:center; margin:0 0 10px; }
.sheet.ask .sheet-friend { display:flex; }
.sheet-friend input { flex:1 1 140px; font:inherit; padding:8px 10px; border-radius:10px; border:1px solid var(--line); background:var(--bg); color:var(--ink); }
.line.friend { color:var(--ink); font-weight:600; }
.friends .who { display:flex; gap:8px; align-items:center; flex-wrap:wrap; padding:10px 0 4px; font-weight:600; }
.friends .who button, .friends .reply button { font:inherit; font-size:13px; border:1px solid var(--line); border-radius:8px; background:var(--accent); color:#fff; padding:5px 10px; cursor:pointer; }
.friends .reply { display:flex; gap:8px; margin:8px 0 4px; }
.friends .reply input { flex:1; font:inherit; font-size:13px; padding:6px 10px; border-radius:8px; border:1px solid var(--line); background:var(--bg); color:var(--ink); }
.friends .link { font-size:12px; color:var(--muted); word-break:break-all; margin:4px 0; }
.waiting li .status { font-size:12px; color:var(--muted); }
.series-note { margin-top:4px; color:var(--muted); font-size:12px; }
.series .change-row { margin-top:6px; font-size:13px; overflow-wrap:anywhere; }
.series-join { font:inherit; font-size:12px; background:none; border:1px solid var(--line); border-radius:8px; color:var(--ink); padding:2px 8px; cursor:pointer; }
.series .nights a.chip { text-decoration:none; color:inherit; }
.night-compare { margin-top:6px; font-size:12px; }
.night-compare summary { cursor:pointer; color:var(--muted); }
/* The table is wider than a phone and scrolls sideways. Two cues say so:
   a line of words above it (hidden once the screen is wide enough to show
   every column), and an edge that glows while columns are cut off behind
   it — the glow is a background that stays put, the cover over it scrolls
   away with the table (no script). */
.night-hint { color:var(--muted); font-size:11px; margin-top:4px; }
@media (min-width:700px) { .night-hint { display:none; } }
.night-table { overflow-x:auto; margin-top:4px;
  background:
    linear-gradient(to right, var(--bg) 40%, rgba(11,13,19,0)) left center / 28px 100% no-repeat local,
    linear-gradient(to left, var(--bg) 40%, rgba(11,13,19,0)) right center / 28px 100% no-repeat local,
    linear-gradient(to right, rgba(255,162,74,.55), rgba(255,162,74,0)) left center / 12px 100% no-repeat scroll,
    linear-gradient(to left, rgba(255,162,74,.55), rgba(255,162,74,0)) right center / 12px 100% no-repeat scroll; }
.night-table table { border-collapse:collapse; width:100%; }
.night-table th, .night-table td { text-align:left; vertical-align:top; padding:3px 8px 3px 0; border-top:1px solid var(--line); white-space:nowrap; }
.night-table th { color:var(--muted); font-weight:500; border-top:none; }
.night-table td a { color:inherit; }
.night-thumb { width:36px; height:36px; object-fit:cover; border-radius:4px; display:block; }
.series-split { font:inherit; font-size:12px; background:none; border:1px solid var(--line); border-radius:8px; color:var(--ink); padding:2px 8px; cursor:pointer; }
.prior { margin:0 0 8px; padding:6px 10px; border:1px dashed var(--no); border-radius:10px; font-size:13px; }
.bear-stored { font-weight:600; }
.bear-tags, .bear-stored { display:block; margin-top:4px; }
.tag-chip { display:inline-block; margin:1px 4px 1px 0; padding:1px 6px; border-radius:4px; font-size:11px; font-weight:700; letter-spacing:.05em; text-transform:uppercase; background:rgba(102,126,234,.2); color:#c9d1ff; white-space:nowrap; }
.tag-chip.keeps { background:rgba(255,123,47,.2); color:var(--accent-soft); }
.tag-note { display:block; color:var(--muted); font-size:12px; }
.tag-chip .by { margin-left:5px; font-weight:500; letter-spacing:0; text-transform:none; opacity:.75; }
h2 { font-size:20px; line-height:1.2; margin:0 0 8px; text-wrap:balance; }
.line { margin:3px 0; }
.muted { color:var(--muted); }
.label { margin-top:12px; font-size:12px; text-transform:uppercase; letter-spacing:.05em; color:var(--muted); }
/* A finger needs 40px. The tabs (25px), the link chips (28px) and the route
   links (18px) keep their size: an invisible box centred on each one takes
   the tap. Chip rows are 34px apart, so their boxes meet only in the gap
   between rows. Route links are words on wrapped lines: the lines sit 29px
   apart (8px more than plain text), which is the least that keeps one
   line's box off the words of the line above it. */
.pill, a.chip, .route a { position:relative; }
.pill::after, a.chip::after, .route a::after { content:''; position:absolute; left:0; right:0; top:50%; height:40px; min-width:40px; transform:translateY(-50%); }
.line.route { line-height:29px; }
.chips { display:flex; flex-wrap:wrap; gap:6px; margin:10px 0; }
.chip { font-size:13px; padding:4px 10px; border-radius:999px; border:1px solid var(--line); text-decoration:none; color:var(--ink); background:var(--bg); }
.chip.on { background:var(--accent); border-color:var(--accent); color:#fff; }
.desc { margin-top:10px; white-space:pre-line; color:var(--ink); }
.desc.clamped { display:-webkit-box; -webkit-line-clamp:4; -webkit-box-orient:vertical; overflow:hidden; }
.sources { margin:4px 0 0; padding-left:18px; }
.stamp { position:absolute; top:22px; padding:6px 12px; border:3px solid; border-radius:8px; font-weight:800; font-size:22px; letter-spacing:.08em; opacity:0; transform:rotate(-12deg); pointer-events:none; }
.stamp.ok { left:18px; color:var(--ok); border-color:var(--ok); }
.stamp.no { right:18px; color:var(--no); border-color:var(--no); transform:rotate(12deg); }
.stamp.ask { left:50%; top:18px; color:var(--accent); border-color:var(--accent); transform:translateX(-50%) rotate(-3deg); font-size:18px; white-space:nowrap; }
.controls { display:grid; grid-auto-flow:column; grid-auto-columns:minmax(0, 1fr); gap:4px; max-width:520px; margin:0 auto; padding:12px 10px 4px; }
/* One round button and a caption per answer, every column the same width:
   nothing can run out of its button at any phone width. */
.controls button { display:flex; flex-direction:column; align-items:center; gap:5px; min-width:0; padding:0; border:none; background:none; color:var(--muted); font:600 11px/1.2 Poppins, -apple-system, system-ui, sans-serif; cursor:pointer; -webkit-tap-highlight-color:transparent; }
.controls .ic { width:min(54px, 100%); aspect-ratio:1 / 1; border-radius:50%; display:flex; align-items:center; justify-content:center; font-size:22px; font-weight:700; color:var(--ink); background:var(--card); border:1px solid var(--line); box-shadow:0 4px 14px rgba(0,0,0,.18); transition:transform .12s ease; }
.controls .lb { max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.controls button:active .ic { transform:scale(.92); }
.controls .btn-no .ic { background:var(--no); border-color:transparent; color:#fff; }
.controls .btn-ok .ic { background:var(--ok); border-color:transparent; color:#fff; }
.controls button:disabled { opacity:.35; cursor:default; }
.sheet.ask-only #sheet-tags, .sheet.ask-only .sheet-modes, .sheet.ask-only .sheet-fix-note { display:none; }
.sheet.ask-only .sheet-friend { margin-top:6px; }
.sheet.ask-only #sheet-ask { display:none; }
#sheet-ask-go { display:none; }
.sheet.ask-only #sheet-ask-go { display:inline-block; background:var(--accent); color:#fff; font-weight:700; flex:1; }
.meta { text-align:center; color:var(--muted); font-size:13px; padding:0 14px 8px; }
@media (pointer: coarse) { .meta .keys { display:none; } }
.meta button { font:inherit; background:none; border:none; color:var(--accent); cursor:pointer; padding:0 6px; }
/* Out of reach: the deck served from its saved copy, swipes waiting in the
   outbox (tools/review-outbox.js) — one amber line, never a modal. */
.outbox { max-width:560px; margin:8px auto 0; padding:10px 14px; border-radius:12px; background:rgba(214,122,0,.14); border:1px solid rgba(214,122,0,.5); font-size:14px; line-height:1.4; }
.outbox button { font:inherit; font-size:13px; font-weight:700; padding:4px 10px; border-radius:8px; border:1px solid rgba(214,122,0,.6); background:transparent; color:inherit; margin-left:6px; }
.execute { display:block; max-width:560px; margin:8px auto 0; padding:0 14px; }
.execute a, .execute span { display:block; text-align:center; padding:12px; border-radius:12px; font-weight:700; text-decoration:none; }
.execute a { background:var(--accent); color:#fff; }
.execute span { background:var(--card); color:var(--muted); border:1px dashed var(--line); }
.execute small { display:block; text-align:center; color:var(--muted); font-weight:400; margin-top:6px; }
.snapshot { display:block; max-width:560px; margin:10px auto 0; padding:0 14px; }
.snapshot a { display:block; text-align:center; padding:10px; border-radius:12px; font-weight:600; text-decoration:none; color:var(--ink); background:var(--card); border:1px solid var(--line); }
.snapshot small { display:block; text-align:center; color:var(--muted); font-weight:400; margin-top:6px; }
.decided { max-width:560px; margin:18px auto 40px; padding:0 14px; }
.decided summary { cursor:pointer; font-weight:600; }
.decided ul { list-style:none; padding:0; margin:8px 0 0; }
.decided li { display:flex; gap:8px; align-items:flex-start; padding:8px 0; border-top:1px solid var(--line); }
.decided .v { font-size:18px; width:24px; flex:none; }
.decided .t { flex:1; min-width:0; }
.decided .r { color:var(--muted); font-size:13px; }
.decided .r.ok { color:var(--ok); }
.decided button { font:inherit; font-size:13px; background:none; border:1px solid var(--line); border-radius:8px; color:var(--ink); padding:3px 8px; cursor:pointer; }
.decided a.save { flex:none; font-size:13px; font-weight:600; text-decoration:none; border:1px solid var(--line); border-radius:8px; color:var(--ink); background:var(--card); padding:6px 10px; touch-action:manipulation; }
.sheet { position:fixed; inset:0; background:rgba(0,0,0,.45); display:none; align-items:flex-end; z-index:20; }
.sheet.open { display:flex; }
/* The panel is 607px tall and the keyboard leaves ~330–510px: it scrolls
   inside whatever is visible (fitSheet pins .sheet to the visual viewport),
   so "Needs a fix" is never off the top of the screen with no way back. */
.sheet .panel { width:100%; max-width:560px; max-height:100%; overflow-y:auto; -webkit-overflow-scrolling:touch; overscroll-behavior:contain; margin:0 auto; background:var(--card); border-radius:18px 18px 0 0; padding:16px 16px calc(16px + env(safe-area-inset-bottom)); }
.sheet h3 { margin:0 0 10px; font-size:16px; }
.sheet textarea { width:100%; min-height:72px; font:inherit; font-size:16px; padding:8px 10px; border-radius:10px; border:1px solid var(--line); background:var(--bg); color:var(--ink); margin-top:10px; }
.sheet .actions { display:flex; gap:10px; justify-content:flex-end; margin-top:12px; }
.sheet .actions button { font:inherit; font-weight:700; border:none; border-radius:999px; padding:10px 18px; cursor:pointer; }
.empty { text-align:center; color:var(--muted); padding:60px 20px; }
/* Words, views, list and sources (owner, 2026-10-01: "review events
   scraped from the same website at a high level", "review them all in
   list format, then when I click it it goes to that event in the queue",
   "filter by words … remove items by words"). */
.tools { display:flex; gap:8px; align-items:center; flex-wrap:wrap; max-width:560px; margin:10px auto 0; padding:0 14px; }
.tools input { flex:1 1 160px; min-width:0; font:inherit; font-size:16px; padding:7px 10px; border-radius:10px; border:1px solid var(--line); background:var(--card); color:var(--ink); }
.tools select { flex:0 1 auto; max-width:46%; min-width:0; font:inherit; font-size:16px; padding:7px 10px; border-radius:10px; border:1px solid var(--line); background:var(--card); color:var(--ink); }
.tools select.on { border-color:var(--accent); color:var(--ink); font-weight:600; }
.tools .views { display:flex; gap:6px; }
.tools .bulk { display:flex; gap:6px; flex-wrap:wrap; width:100%; }
.tools .bulk button, .lrow button, .src button { font:inherit; font-size:12px; font-weight:600; background:var(--card); color:var(--ink); border:1px solid var(--line); border-radius:999px; padding:4px 10px; cursor:pointer; white-space:nowrap; }
.tools .bulk button.no, .lrow button.no, .src button.no { border-color:var(--no); color:var(--no); }
.tools .bulk button.ok, .lrow button.ok, .src button.ok { border-color:var(--ok); color:var(--ok); }
.hidden { display:none !important; }
.list, .sources { max-width:560px; margin:10px auto 0; padding:0 14px; }
.lrow { display:flex; gap:10px; align-items:flex-start; padding:9px 0; border-top:1px solid var(--line); }
.lrow:first-child { border-top:none; }
.lrow .lthumb { width:64px; height:64px; flex:none; border-radius:8px; object-fit:cover; background:var(--line); cursor:pointer; }
.lrow .lthumb.none { display:flex; align-items:center; justify-content:center; color:var(--muted); font-size:22px; }
.lrow .lbody { flex:1; min-width:0; cursor:pointer; }
.lrow .lbody h4 { margin:0; font-size:15px; line-height:1.25; }
.lrow .lbody .lmeta { color:var(--muted); font-size:12px; margin-top:2px; }
.lrow .lbody .lkind { display:inline-block; font-size:10px; font-weight:700; letter-spacing:.04em; text-transform:uppercase; color:var(--accent); margin-right:6px; }
.lrow .lacts { display:flex; flex-direction:column; gap:5px; flex:none; }
.src { padding:12px 0; border-top:1px solid var(--line); }
.src:first-child { border-top:none; }
.src h4 { margin:0 0 4px; font-size:15px; display:flex; align-items:baseline; gap:8px; flex-wrap:wrap; }
.src h4 small { color:var(--muted); font-weight:400; font-size:12px; }
.src .facts { color:var(--muted); font-size:12px; line-height:1.5; }
.src .facts b { color:var(--ink); font-weight:600; }
.src .sacts { display:flex; gap:6px; flex-wrap:wrap; margin-top:7px; }
.toast { position:fixed; left:50%; bottom:calc(24px + env(safe-area-inset-bottom)); transform:translateX(-50%); background:var(--ink); color:var(--bg); padding:8px 14px; border-radius:999px; font-size:13px; opacity:0; transition:opacity .2s; pointer-events:none; z-index:30; }
.toast.show { opacity:1; }
@media (prefers-reduced-motion: reduce) { .card { transition:none; } }
/* Friend mode (renderFriendPage): the same deck, nothing that needs the Mac. */
.friend-mode #run-select, .friend-mode #results-link, .friend-mode .subbar, .friend-mode .tools, .friend-mode .missing-cal,
.friend-mode #btn-ask, .friend-mode #btn-maybe, .friend-mode #sheet-ask-mode, .friend-mode .sheet-friend, .friend-mode .execute, .friend-mode .snapshot, .friend-mode #waiting-wrap, .friend-mode #friends-wrap, .friend-mode #decided-wrap, .friend-mode .meta .keys { display:none !important; }
#friend-sms { display:none; }
.friend-mode #friend-sms { display:inline-flex; }
.friend-mode #lowrisk { display:none; }
</style></head>
<body${options.friendMode === true ? ' class="friend-mode"' : ''}>
<header class="top">
  <h1><a class="brand" href="https://chunky.dad/" aria-label="chunky.dad home"><img class="logo" src="/favicons/favicon-96x96.png" srcset="/favicons/favicon-96x96.png 1x, /favicons/favicon-192x192.png 2x" alt="" width="34" height="34"><span class="brand-name">chunky.dad</span><span class="tool-page-label" id="top-title">${options.friendMode === true ? 'Phone a friend' : 'Review'}</span></a></h1>
  <div class="tool-buttons">
    <select id="run-select" class="action-button secondary-button" aria-label="Run" onchange="location.href='/review?run='+encodeURIComponent(this.value)">${runOptions}</select>
    <a id="results-link" class="action-button secondary-button" href="/" title="Results" aria-label="Results"><i class="bi bi-list-ul" aria-hidden="true"></i><span>Results</span></a>${options.friendMode === true ? '' : `\n    <a id="source-audit-link" class="action-button secondary-button" href="/review/source-audit" title="Source audit" aria-label="Source audit"><i class="bi bi-search" aria-hidden="true"></i><span>Source audit${Number(options.sourceAuditOpen) > 0 ? ` (${Number(options.sourceAuditOpen)})` : ''}</span></a>\n    <a id="metrics-link" class="action-button secondary-button" href="/metrics" title="Metrics" aria-label="Metrics"><i class="bi bi-activity" aria-hidden="true"></i><span>Metrics</span></a>`}
    <a id="friend-sms" class="action-button primary-button" href="#"><i class="bi bi-send" aria-hidden="true"></i><span id="friend-send-label">Send back</span></a>
  </div>
</header>
${options.friendMode === true ? '' : (options.runStaleBanner || '')}<div class="subbar"><span class="muted top-age" style="font-size:12px;">${savedLabel}${deck.environment ? ` · ${escapeHtmlText(deck.environment)}` : ''}${Number(deck.counts && deck.counts.verdictConflictsInStore) > 0 ? ` · <a href="/review/verdict-conflicts.json">⚖️ ${Number(deck.counts.verdictConflictsInStore)} verdict${Number(deck.counts.verdictConflictsInStore) === 1 ? '' : 's'} both ways in the store</a>` : ''}</span><div class="pills" id="filters"></div></div>
${missingCalendarNotice}
<div class="tools">
  <input id="word" type="search" placeholder="filter by words (-word excludes)" autocapitalize="none" autocorrect="off">
  <select id="city" title="Show one city's cards" aria-label="City"></select>
  <div class="views pills" id="views"></div>
  <div class="bulk hidden" id="bulk"></div>
</div>
<div class="list hidden" id="list"></div>
<div class="sources hidden" id="sources"></div>
<div class="lowrisk hidden" id="lowrisk"></div>
<div class="stage" id="stage"></div>
<div class="controls">
  <button class="btn-no" id="btn-reject" type="button"><span class="ic">✕</span><span class="lb">Not yet</span></button>
  <button class="btn-notbear" id="btn-notbear" type="button" title="Not a bear event — one tap, final, covers every night of the party (key: n)"><span class="ic">🚫</span><span class="lb">Not bear</span></button>
  <button class="btn-ask" id="btn-ask" type="button" title="Not sure? Put it on a friend's list — they answer from a link (key: f)"><span class="ic">🙋</span><span class="lb">Ask</span></button>
  <button class="btn-maybe" id="btn-maybe" type="button" title="Not sure yet? Park the party — every night of it stays off the calendar and waits on the Maybes tab (key: m)"><span class="ic">🤔</span><span class="lb">Maybe</span></button>
  <button class="btn-skip" id="btn-skip" type="button"><span class="ic">↷</span><span class="lb">Skip</span></button>
  <button class="btn-ok" id="btn-approve" type="button"><span class="ic">✓</span><span class="lb">Approve</span></button>
</div>
<div class="meta"><span id="left"></span> · <button type="button" id="btn-undo">↩︎ Undo</button><span class="keys"> · ← not yet · ↖ not bear · ↙ needs a fix · ↓ pull down: ask a friend · → approve · ␣ skip · n not bear · m maybe · f ask a friend · on a removal card: ← take it off · → keep it</span></div>
<div class="outbox" id="outbox" hidden></div>
<div class="execute" id="execute"></div>
${snapshotBlock}
<details class="decided waiting" id="series-save-wrap" hidden open>
  <summary>🔁 Series waiting to be saved <span id="series-save-count"></span></summary>
  <p class="waiting-note">Approved, and not in the calendar yet. A repeating event is added from a file, not by the phone: tap "Save to calendar", choose the calendar named on the row, and add it. Until then none of its nights are on the site. A row leaves this list by itself once the calendar holds the series.</p>
  <ul id="series-save"></ul>
</details>
<details class="decided waiting" id="waiting-wrap" hidden>
  <summary>🔧 Waiting on a fix <span id="waiting-count"></span></summary>
  <p class="waiting-note">Sent back with a note. Each comes back to the stack by itself when the scraper's card for it changes — nothing to hunt for. "Bring back" returns it now.</p>
  <ul id="waiting"></ul>
</details>
<details class="decided friends" id="friends-wrap" hidden>
  <summary>🙋 Friends <span id="friends-count"></span></summary>
  <p class="waiting-note">Cards you asked a friend about. "Share" makes one link to the page on chunky.dad with the cards in it (no server — the cards travel in the link); the friend answers there and sends a link back. Paste that link below and the cards return to the stack with the advice on them.</p>
  <div id="friends"></div>
</details>
<details class="decided" id="decided-wrap">
  <summary>Decided <span id="decided-count"></span> · <button type="button" id="btn-copy-rejections" onclick="event.preventDefault(); copyRejections();">Copy rejections</button></summary>
  <ul id="decided"></ul>
</details>
<div class="sheet" id="sheet">
  <div class="panel">
    <h3><span id="sheet-heading">Not yet — why?</span> <span class="muted" id="sheet-title"></span></h3>
    <div class="sheet-fix-note">What is wrong? Tap what applies, then pick an answer.</div>
    <div class="chips" id="sheet-tags"></div>
    <div class="sheet-modes">
      <button type="button" class="mode mode-fix" id="sheet-fix"><b>🔧 Needs a fix</b><span>Good event, wrong card. It waits, and comes back by itself once the card changes.</span></button>
      <button type="button" class="mode mode-notbear" id="sheet-notbear"><b>🚫🐻 Not bear</b><span>Not ours. Final — every night of this party.</span></button>
      <div class="mode mode-tagged-wrap"><div class="tag-chips-label">🏷 Tags — tap to add or remove. The ones already on are its tags now.</div><div class="chips tag-chips" id="sheet-event-tags"></div><button type="button" class="mode mode-bear-tags" id="sheet-bear-tags"><b>🐻 Bear, with these tags</b><span>It is bear. Every night of this party carries exactly the tags you left on.</span></button><button type="button" class="mode mode-tagged" id="sheet-tagged"><b>🏷 Keep it — not bear, but…</b><span>Not bear, kept for the tags you left on. Every night of this party; the next run writes them.</span></button></div>
      <button type="button" class="mode mode-never" id="sheet-never"><b>🗑 Not an event</b><span>A duplicate, a fragment, junk. Final, whatever it says later.</span></button>
      <button type="button" class="mode mode-ask" id="sheet-ask-mode"><b>🙋 Ask a friend</b><span>Not sure? A friend who knows the city answers from a page; their answer lands on this card, the swipe stays yours.</span></button>
    </div>
    <div class="sheet-friend" id="sheet-friend"><input id="sheet-friend-name" type="text" placeholder="Friend's name" autocapitalize="words"><span class="chips" id="sheet-friend-chips"></span><button type="button" id="sheet-ask" style="background:var(--accent); color:#fff;">Ask</button></div>
    <textarea id="sheet-text" placeholder="Anything else (optional)"></textarea>
    <div class="actions">
      <button type="button" id="sheet-cancel" style="background:var(--line); color:var(--ink);">Cancel</button>
      <button type="button" id="sheet-ask-go">Add to their list</button>
    </div>
  </div>
</div>
<div class="lightbox" id="lightbox" onclick="closeFlyer()"><img alt=""></div>
<div class="toast" id="toast"></div>
<script>
// A tap is a touch AND, a few milliseconds later, the click the browser
// makes up for it — aimed at whatever is under the finger by then. The
// flyer opened on the touch and that click landed on the lightbox it had
// just opened, which closes on a click: the flyer flashed and was gone.
// The lightbox ignores a close that arrives with the tap that opened it.
var flyerOpenedAt = 0;
function openFlyer(el) {
  var img = el && el.querySelector ? el.querySelector('img') : null;
  if (!img || !img.src) return;
  var box = document.getElementById('lightbox');
  box.querySelector('img').src = img.src;
  box.classList.add('open');
  flyerOpenedAt = Date.now();
}
function closeFlyer() {
  if (Date.now() - flyerOpenedAt < 400) return;
  document.getElementById('lightbox').classList.remove('open');
}
function toggleDesc(el) { if (el) el.classList.toggle('clamped'); }
</script>
<script>
window.__reviewDeck = ${jsonForInlineScript(payload)};
// FRIEND MODE: the cards ride in the link as #j2.<base64url(deflate-raw
// JSON)> — the deck's own card HTML, so a friend sees exactly the card
// the owner sees (tools/review-queue buildFriendLink). Decoded here, then
// the deck starts as usual.
window.__loadFriendDeck = function () {
  var deck = window.__reviewDeck;
  var m = String(location.hash || '').match(/^#j2[.]([A-Za-z0-9_-]+)$/);
  function fail(text) { document.getElementById('stage').innerHTML = '<div class="empty" style="padding:40px 16px; text-align:center;">' + text + '</div>'; }
  if (!m) { fail('This page needs a phone-a-friend link.'); return; }
  try {
    var b64 = m[1].split('-').join('+').split('_').join('/');
    while (b64.length % 4) b64 += '=';
    var bin = atob(b64), bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    var stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    new Response(stream).text().then(function (text) {
      var data = JSON.parse(text);
      deck.cards = (data.c || []).map(function (c, i) {
        return { id: 'c' + i, kind: c.k || 'new', key: 'c' + i, proposal: c.p || { title: c.t || '' }, html: c.h || '', series: null, asked: [], advice: [] };
      });
      deck.decided = [];
      deck.friend = data.f || '';
      deck.exportId = data.e || '';
      deck.smsTo = data.to || '';
      deck.back = /^https?:[/][/]/.test(data.back || '') ? data.back : '';
      window.__startDeck();
    }).catch(function () { fail('This link could not be read — ask for a new one.'); });
  } catch (e) { fail('This link could not be read — ask for a new one.'); }
};
window.__startDeck = function () {
  var deck = window.__reviewDeck;
  var friendMode = deck.friendMode === true;
  // Friend mode: what was answered, by card key ('c' + index).
  var friendAnswers = {};
  // A card asked of a friend and not answered waits in the Friends
  // section, not the stack.
  function awaitingFriend(c) { return (c.asked || []).length > 0 && (c.advice || []).length === 0; }
  // Every card with an open ask is listed under Friends (the link is
  // built from them); only one with no answer at all leaves the stack.
  var friends = deck.cards.filter(function (c) { return (c.asked || []).length > 0; });
  // Swipes that wait (tools/review-outbox.js): decisions the Mac has not
  // received yet. Their cards are decided as far as this page is
  // concerned, and the decided list shows them as waiting.
  var outbox = !friendMode && window.ReviewOutbox ? window.ReviewOutbox.create({ send: function (p, b) { return sendTo(p, b); }, onRefused: function (entry, error) { toast('The Mac refused a waiting swipe: ' + error.message); } }) : null;
  var waitingKeys = outbox ? outbox.keys() : {};
  var offlineInfo = null; // { cachedAt } when the page or its data came from the worker's saved copy, {} when the browser says offline
  // A maybe that waits to be sent parks its card, it does not decide it
  // (the last waiting word on a key is the one that counts).
  var parkedWaiting = {};
  if (outbox) outbox.entries().forEach(function (entry) {
    var body = entry.body || {};
    if (body.key) parkedWaiting[body.key] = entry.path === '/review/bear' && body.verdict === 'maybe';
  });
  var queue = deck.cards.filter(function (c) {
    if (parkedWaiting[c.key]) c.parked = true;
    return !awaitingFriend(c) && (!waitingKeys[c.key] || parkedWaiting[c.key]);
  });
  var decided = deck.decided.slice();
  if (outbox) {
    outbox.entries().forEach(function (entry) {
      var body = entry.body || {};
      if (!body.key || body.verdict === 'clear' || parkedWaiting[body.key]) return;
      var card = deck.cards.filter(function (c) { return c.key === body.key; })[0];
      var isBearPost = entry.path === '/review/bear';
      if (decided.some(function (d) { return d.key === body.key; })) return;
      decided.push({ id: card ? card.id : undefined, kind: body.kind || (card ? card.kind : 'new'), key: body.key, verdict: isBearPost ? (body.verdict === 'bear' ? 'approve' : 'reject') : body.verdict, title: (body.snapshot && (body.snapshot.title || body.snapshot.name)) || (card && card.proposal && (card.proposal.title || card.proposal.name)) || body.key, reason: body.reason || null, stampedAt: entry.at, replaced: null, queued: true });
    });
    outbox.onChange(function (n) {
      if (n === 0) decided.forEach(function (d) { delete d.queued; });
      renderOutbox(); renderDecided();
    });
  }
  var knownFriends = (deck.friends || []).slice();
  var history = [];
  var filter = 'all';
  var view = 'stack'; // stack | list | sources
  var words = ''; // the word filter, as typed
  var sourceOnly = ''; // a source chosen on the sources view ('' = every source)
  var cityOnly = ''; // a city chosen in the city select ('' = every city) — owner 2026-10-29: "approve/deny spooky bear events for provincetown"

  var pending = null; // stack item awaiting the reject sheet, or { bulk: [items] }
  var solo = {}; // series the owner chose to decide night by night
  var lastTouchAt = 0; // when a finger last touched a card (see attachDrag)
  var clearedGone = {}; // waiting notes dropped on this page load
  var stage = document.getElementById('stage');
  var toastEl = document.getElementById('toast');
  var toastTimer = null;

  function toast(text) {
    toastEl.textContent = text;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('show'); }, 1800);
  }
  function tabOf(kind) { return kind === 'override' ? 'merge' : kind === 'series-change' ? 'series' : kind; } // 'series' is its own tab; a series correction waits there too
  // Every word typed must appear somewhere on the card (title, source,
  // venue, address, city, links, description); a word led by "-" must
  // not. Case-insensitive, nothing clever.
  function haystack(c) {
    var p = c.proposal || {};
    return [p.title, p.name, p.source, p.bar, p.address, p.city, p.url, p.ticketUrl, p.website, p.description, c.kind, dayOf(c.key)]
      .map(function (v) { return String(v || ''); }).join(' | ').toLowerCase();
  }
  function cityOf(c) { return String((c.proposal || {}).city || ''); }
  function matchesCity(c) { return !cityOnly || cityOf(c) === cityOnly; }
  function matchesWords(c) {
    if (!matchesCity(c)) return false;
    if (sourceOnly && String((c.proposal || {}).source || '') !== sourceOnly) return false;
    var terms = words.toLowerCase().split(' ').filter(Boolean);
    if (terms.length === 0) return true;
    var hay = haystack(c);
    for (var i = 0; i < terms.length; i++) {
      var t = terms[i];
      if (t[0] === '-') { if (t.length > 1 && hay.indexOf(t.slice(1)) !== -1) return false; }
      else if (hay.indexOf(t) === -1) return false;
    }
    return true;
  }
  // PARKED ("maybe", owner 2026-11-10): the party is a maybe in the
  // verdict store. Its cards stay on the page with every control, on the
  // Maybes tab only — a later answer is an ordinary swipe there.
  // WORTH A LOOK is a view of the Not-bear pile: the cards with something
  // speaking for them (card.worth): flyers that show a big man first, then
  // his bear bars, his leather bars, his adjacent bars.
  function canPark(c) { return !friendMode && Boolean(c) && !c.parked && (c.kind === 'dropped' || c.kind === 'new'); }
  var WORTH_ORDER = ['flyer', 'bear-bar', 'leather-bar', 'adjacent-bar'];
  function worthRank(c) {
    var worth = c.worth || [];
    for (var i = 0; i < WORTH_ORDER.length; i++) if (worth.indexOf(WORTH_ORDER[i]) !== -1) return i;
    return WORTH_ORDER.length;
  }
  // LOW RISK (owner 2026-11-11: "we need to start automating"): card.lowRisk
  // is the class the deck gave a card whose shape report is clean
  // (tools/event-shape.js): another night of a party he approved, one night
  // of a weekly series, an update that touches neither the name nor the
  // link. Those cards leave every other tab and wait on their own as a
  // grid: one button approves them all, a tap pulls one out to the stack.
  // A class he switches on is approved for him when the deck is built and
  // listed under "Approved for you" with an undo.
  var lowRiskInfo = deck.lowRisk || { classes: {}, auto: {} };
  function isLowRisk(c) { return !friendMode && Boolean(c) && Boolean(c.lowRisk) && !c.parked; }
  function autoDecided() { return decided.filter(function (d) { return Boolean(d.auto) && d.verdict === 'approve'; }); }
  function lowRiskTabShown(n) {
    if (friendMode) return false;
    var auto = lowRiskInfo.auto || {};
    return n > 0 || filter === 'lowrisk' || autoDecided().length > 0 || Object.keys(auto).some(function (cls) { return auto[cls] === true; });
  }
  function inTab(c) {
    if (filter === 'maybe') return c.parked === true;
    if (c.parked) return false;
    if (filter === 'lowrisk') return isLowRisk(c);
    if (isLowRisk(c)) return false;
    if (filter === 'worth') return c.kind === 'dropped' && (c.worth || []).length > 0;
    return filter === 'all' ? c.kind !== 'dropped' : tabOf(c.kind) === filter;
  }
  function visible() {
    var list = queue.filter(function (c) { return inTab(c) && matchesWords(c); });
    if (filter === 'worth') list = list.map(function (c, at) { return [worthRank(c), at, c]; }).sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; }).map(function (ranked) { return ranked[2]; });
    return list;
  }
  // The stack shows ITEMS: a card, or every pending night of one party
  // (card.series) folded into one — one swipe decides them all, each under
  // its own key. "one at a time" unfolds a party for this page load.
  function items() {
    var out = [], seen = {};
    visible().forEach(function (c) {
      var s = c.series && !solo[c.series.key] ? c.series.key : null;
      if (!s) { out.push({ key: c.key, cards: [c] }); return; }
      if (seen[s]) { seen[s].cards.push(c); return; }
      seen[s] = { key: 'series:' + s, series: c.series, cards: [c] };
      out.push(seen[s]);
    });
    return out;
  }
  function nightLabel(c) {
    var nights = c.series && c.series.nights ? c.series.nights : [];
    for (var i = 0; i < nights.length; i++) if (nights[i].key === c.key) return nights[i].label || nights[i].day;
    return c.key.split('|')[3] || '';
  }
  // The night-by-night values the server compared (series.nights[].values)
  // and which of them differ (series.differs). Every night is saved as its
  // own event with its own values — the strip says so, names what differs,
  // and "compare" lays the nights side by side.
  var NIGHT_FIELDS = ${JSON.stringify(reviewQueue.NIGHT_COMPARE_FIELDS)};
  function nightOf(c) {
    var nights = c.series && c.series.nights ? c.series.nights : [];
    for (var i = 0; i < nights.length; i++) if (nights[i].key === c.key) return nights[i];
    return null;
  }
  function shortLink(url) {
    var text = String(url || '').replace(/^https?:[/][/](www[.])?/, '');
    return text.length > 46 ? text.slice(0, 22) + '…' + text.slice(-22) : text;
  }
  function nightCell(field, value) {
    if (!value) return '<span class="muted">—</span>';
    if (field === 'image') return '<a href="' + escapeHtml(value) + '" target="_blank" rel="noopener"><img class="night-thumb" src="' + escapeHtml(value) + '" alt="" loading="lazy"></a>';
    if (field === 'url' || field === 'ticketUrl') return '<a href="' + escapeHtml(value) + '" target="_blank" rel="noopener">' + escapeHtml(shortLink(value)) + '</a>';
    return escapeHtml(value);
  }
  function nightChip(c, differs) {
    var night = nightOf(c);
    var values = night && night.values ? night.values : {};
    var own = differs.indexOf('ticketUrl') !== -1 ? values.ticketUrl : (differs.indexOf('url') !== -1 ? values.url : '');
    var label = escapeHtml(nightLabel(c));
    return own
      ? '<a class="chip" href="' + escapeHtml(own) + '" target="_blank" rel="noopener" title="the page of this night">' + label + ' ↗</a>'
      : '<span class="chip">' + label + '</span>';
  }
  function seriesCompare(item, differs) {
    if (differs.length === 0) return '';
    var fields = NIGHT_FIELDS.filter(function (f) { return differs.indexOf(f.key) !== -1; });
    var head = '<tr><th>night</th>' + fields.map(function (f) { return '<th>' + escapeHtml(f.label) + '</th>'; }).join('') + '</tr>';
    var rows = item.cards.map(function (c) {
      var night = nightOf(c);
      var values = night && night.values ? night.values : {};
      return '<tr><td>' + escapeHtml(nightLabel(c)) + '</td>' + fields.map(function (f) { return '<td>' + nightCell(f.key, values[f.key]) + '</td>'; }).join('') + '</tr>';
    }).join('');
    return '<details class="night-compare"><summary>compare the ' + item.cards.length + ' nights</summary><div class="night-hint">↔ swipe the table sideways for every column</div><div class="night-table"><table>' + head + rows + '</table></div></details>';
  }
  // The rhythm of the nights ON THIS CARD (the server's own function, so
  // the card and the fix queue say the same thing): "every Wednesday".
  var describeSeriesCadence = ${reviewQueue.describeSeriesCadence.toString()};
  function dayOf(key) { return String(key || '').split('|')[3] || ''; }
  function cadenceText(keys) {
    var cadence = describeSeriesCadence(keys.map(dayOf));
    return cadence ? cadence.text : '';
  }
  // What an item's members are called: nights of one party, or events
  // that carry the same change.
  function unitOf(series, count) {
    return series && series.type === 'change' ? (count === 1 ? 'event' : 'events') : (count === 1 ? 'night' : 'nights');
  }
  var CHANGE_LABELS = { allDay: 'time', url: 'link', ticketUrl: 'ticket link', image: 'image', bar: 'venue', address: 'address', location: 'pin', title: 'title', cover: 'cover', description: 'description' };
  function changeRows(series) {
    return (series.change || []).map(function (row) {
      var isLink = row.field === 'url' || row.field === 'ticketUrl' || row.field === 'image';
      var show = function (value) { return value ? escapeHtml(isLink ? shortLink(value) : value) : '<span class="muted">empty</span>'; };
      return '<div class="change-row"><b>' + escapeHtml(CHANGE_LABELS[row.field] || row.field) + '</b> ' + show(row.from) + ' → ' + show(row.to) + '</div>';
    }).join('');
  }
  function changeStrip(item) {
    return '<div class="series"><b>🔀 ' + item.cards.length + ' events, same change</b> — one swipe decides them all · <button type="button" class="series-split">one at a time</button>'
      + changeRows(item.series)
      + '<div class="series-note">Each event is saved under its own decision. The card below shows the first one.</div><div class="nights">'
      + item.cards.slice().sort(function (a, b) { var x = String(a.proposal && a.proposal.startDate || ''), y = String(b.proposal && b.proposal.startDate || ''); return x < y ? -1 : x > y ? 1 : 0; })
        .map(function (c) { return '<span class="chip">' + escapeHtml(nightLabel(c)) + '</span>'; }).join('') + '</div></div>';
  }
  // A folded item the owner took apart ("one at a time") says so on each of
  // its cards and offers the way back: how many of its members are still
  // on the stack, and "fold back" to decide them with one swipe again.
  function siblingsOnStack(card) {
    if (!card.series) return 0;
    return visible().filter(function (c) { return c.series && c.series.key === card.series.key; }).length;
  }
  function joinStrip(item) {
    var card = item.cards[0];
    if (item.cards.length !== 1 || !card.series || !solo[card.series.key]) return '';
    var count = siblingsOnStack(card);
    if (count < 2) return '';
    var what = card.series.type === 'change' ? 'events with the same change' : 'nights of this party';
    return '<div class="series series-solo">One of <b>' + count + ' ' + what + '</b>, decided one at a time · <button type="button" class="series-join">fold back</button></div>';
  }
  function seriesStrip(item) {
    if (item.cards.length === 1) return joinStrip(item);
    if (!item.series || item.cards.length < 2) return '';
    if (item.series.type === 'change') return changeStrip(item);
    var differs = (item.series.differs || []).filter(function (key) {
      // Judged on the nights still on this card, not the whole party.
      var seen = {}, count = 0;
      item.cards.forEach(function (c) { var n = nightOf(c); var v = n && n.values ? n.values[key] : ''; if (!seen['v' + v]) { seen['v' + v] = true; count++; } });
      return count > 1;
    });
    var labels = NIGHT_FIELDS.filter(function (f) { return differs.indexOf(f.key) !== -1; }).map(function (f) { return f.label; });
    var note = labels.length
      ? 'Each night is saved as its own event. Per night: <b>' + escapeHtml(labels.join(', ')) + '</b> — the card below shows the first night.'
      : 'Each night is saved as its own event. The nights are identical apart from the date.';
    var rhythm = cadenceText(item.cards.map(function (c) { return c.key; }));
    return '<div class="series"><b>🗓 ' + item.cards.length + ' nights' + (rhythm ? ', ' + escapeHtml(rhythm) : '') + '</b> — one swipe decides them all · <button type="button" class="series-split">one at a time</button>'
      + '<div class="series-note">' + note + '</div><div class="nights">'
      + item.cards.map(function (c) { return nightChip(c, differs); }).join('') + '</div>' + seriesCompare(item, differs) + '</div>';
  }
  function bindSplit(el, item) {
    var split = el.querySelector('.series-split');
    if (split) split.onclick = function () { solo[item.series.key] = true; toast('Deciding ' + item.cards.length + ' ' + unitOf(item.series, item.cards.length) + ' one at a time'); render(); };
    var join = el.querySelector('.series-join');
    var series = item.cards[0].series;
    if (join && series) join.onclick = function () { delete solo[series.key]; toast('Folded back — one swipe decides them all'); render(); };
  }
  function counts() {
    var out = { all: 0, new: 0, merge: 0, series: 0, bar: 0, gone: 0, dropped: 0, 'verdict-conflict': 0, undated: 0, maybe: 0, worth: 0, lowrisk: 0 };
    queue.forEach(function (c) {
      if (!matchesCity(c)) return;
      // A parked card is in the Maybes count and no other.
      if (c.parked) { out.maybe++; return; }
      // So is a low-risk card in its own.
      if (isLowRisk(c)) { out.lowrisk++; return; }
      out[tabOf(c.kind)] = (out[tabOf(c.kind)] || 0) + 1;
      if (c.kind !== 'dropped') out.all++;
      else if ((c.worth || []).length > 0) out.worth++;
    });
    return out;
  }
  // ---- the city select: every city on the queue with its pending count,
  // busiest first; the chosen city narrows the stack, the list, the tab
  // counts and the bulk buttons alike. Options are rebuilt only when the
  // set changes, so an open select is never yanked shut by a swipe. ----
  var cityOptionsHtml = '';
  function renderCities() {
    var select = document.getElementById('city');
    if (!select) return;
    var tally = {};
    queue.forEach(function (c) { if (c.kind === 'dropped' || c.parked) return; var key = cityOf(c); tally[key] = (tally[key] || 0) + 1; });
    var names = deck.cityNames || {};
    var keys = Object.keys(tally).sort(function (a, b) { return tally[b] - tally[a] || String(names[a] || a).localeCompare(String(names[b] || b)); });
    var total = keys.reduce(function (sum, key) { return sum + tally[key]; }, 0);
    var html = '<option value="">All cities · ' + total + '</option>';
    keys.forEach(function (key) {
      html += '<option value="' + escapeHtml(key) + '">' + escapeHtml(key ? (names[key] || key) : '(no city)') + ' · ' + tally[key] + '</option>';
    });
    if (cityOnly && !tally[cityOnly]) html += '<option value="' + escapeHtml(cityOnly) + '">' + escapeHtml(names[cityOnly] || cityOnly) + ' · 0</option>';
    if (html !== cityOptionsHtml) { select.innerHTML = html; cityOptionsHtml = html; }
    select.value = cityOnly;
    select.classList.toggle('on', Boolean(cityOnly));
    select.onchange = function () { cityOnly = select.value; render(); window.scrollTo(0, 0); };
  }
  // A verdict-conflict card is a bear verdict either way (see saveOne):
  // right = bear, left = not bear, no sheet, no "later".
  function isConflict(c) { return Boolean(c) && c.kind === 'verdict-conflict'; }
  // A "left out, date not settled" card only informs: either swipe stores
  // the same thing (seen), with no sheet and nothing for the phone.
  function isNotice(c) { return Boolean(c) && c.kind === 'undated'; }
  function isManual(c) { return c && c.kind === 'manual'; }
  function isParty(c) { return isManual(c) && c.proposal && c.proposal.action === 'party'; }
  function isChoose(c) { return isManual(c) && c.proposal && c.proposal.action === 'choose' && Array.isArray(c.proposal.options) && c.proposal.options.length === 2; }
  // A card that proposes taking a saved event off the calendar: gone from
  // its source, an extra copy, or a removal put on the deck by hand. On
  // these LEFT does it and RIGHT keeps the event — the same way round as
  // every other card (left = off, right = stays).
  function isRemoval(c) { return Boolean(c) && (c.kind === 'gone' || (isManual(c) && Boolean(c.proposal) && c.proposal.action === 'remove')); }
  function takeOff(item) { decide(item, 'approve', null, 'gone-left'); }
  function keepInstead(item) { pending = item; openSheet(item); }
  function renderFilters() {
    var c = counts();
    var html = '';
    // The conflicts tab shows only while there is one — most runs have none.
    var tabs = [['all', 'All'], ['new', 'New'], ['merge', 'Updates'], ['series', 'Series'], ['bar', 'Bars'], ['gone', 'Gone'], ['dropped', 'Not bear']];
    // Shown only while they hold something, like the conflicts tab.
    if (lowRiskTabShown(c.lowrisk)) tabs.splice(1, 0, ['lowrisk', '🟢 Low risk']);
    // The assistant's one-offs sit at the end of the stack; their tab comes
    // first so a question waiting on the owner is one tap away.
    if (c.manual > 0 || filter === 'manual') tabs.splice(1, 0, ['manual', '✍️ Manual']);
    if (c.worth > 0 || filter === 'worth') tabs.push(['worth', '👀 Worth a look']);
    if (c.maybe > 0 || filter === 'maybe') tabs.push(['maybe', '🤔 Maybes']);
    if (c['verdict-conflict'] > 0 || filter === 'verdict-conflict') tabs.push(['verdict-conflict', 'Both ways']);
    if (c.undated > 0 || filter === 'undated') tabs.push(['undated', '📅 No date']);
    tabs.forEach(function (pair) {
      html += '<span class="pill' + (filter === pair[0] ? ' on' : '') + '" data-f="' + pair[0] + '">' + pair[1] + ' <b>' + (c[pair[0]] || 0) + '</b></span>';
    });
    var row = document.getElementById('filters');
    row.innerHTML = html;
    Array.prototype.forEach.call(document.querySelectorAll('#filters .pill'), function (el) {
      el.onclick = function () { filter = el.getAttribute('data-f'); render(); };
    });
    // The tab in use is always on screen: the row scrolls sideways (never
    // the page) just far enough to show it whole, past the fade.
    var on = row.querySelector('.pill.on');
    if (on) {
      var edge = 40;
      var left = on.offsetLeft - row.offsetLeft;
      if (left - edge < row.scrollLeft) row.scrollLeft = Math.max(0, left - edge);
      else if (left + on.offsetWidth + edge > row.scrollLeft + row.clientWidth) row.scrollLeft = left + on.offsetWidth + edge - row.clientWidth;
    }
    if (!row.getAttribute('data-fade')) { row.setAttribute('data-fade', '1'); row.addEventListener('scroll', fitFilters, { passive: true }); }
    fitFilters();
  }
  // Which edges of the tab row hide more tabs: those edges fade.
  function fitFilters() {
    var row = document.getElementById('filters');
    if (!row) return;
    row.classList.toggle('cut-l', row.scrollLeft > 2);
    row.classList.toggle('cut-r', row.scrollLeft + row.clientWidth < row.scrollWidth - 2);
  }
  // The stack is KEYED: a card already on the stage keeps its element and
  // only its class changes (behind2 → behind → top), so the promotion is one
  // CSS transition instead of a rebuilt DOM — rebuilding mid-fly-out is what
  // dropped frames. Elements mid-flight (gone-*) are left to finish and
  // removed afterwards.
  function renderStage() {
    var list = items();
    var keep = {};
    list.slice(0, 3).forEach(function (item, i) {
      keep[item.key] = i;
      var el = stage.querySelector('.card[data-key="' + CSS.escape(item.key) + '"]');
      if (!el) {
        el = document.createElement('div');
        el.setAttribute('data-key', item.key);
        el.innerHTML = item.cards[0].html.replace('<h2>', seriesStrip(item) + '<h2>') + (isConflict(item.cards[0])
          ? '<div class="stamp ok">🐻 BEAR</div><div class="stamp no">NOT BEAR</div>'
          : isNotice(item.cards[0])
          ? '<div class="stamp ok">SEEN</div><div class="stamp no">SEEN</div>'
          : isRemoval(item.cards[0])
          ? '<div class="stamp ok">KEEP IT</div><div class="stamp no">TAKE IT OFF</div>'
          : isChoose(item.cards[0])
          ? '<div class="stamp ok">' + escapeHtml(item.cards[0].proposal.options[0]) + '</div><div class="stamp no">' + escapeHtml(item.cards[0].proposal.options[1]) + '</div>'
          : '<div class="stamp ok">APPROVE</div><div class="stamp no">NOT YET</div><div class="stamp ask">🙋 ASK A FRIEND</div>');
        el.className = 'card behind2';
        stage.appendChild(el);
        bindSplit(el, item);
        void el.offsetWidth; // commit the entry state so the promotion animates
      } else if (item.cards.length === 1 && item.cards[0].series && solo[item.cards[0].series.key]) {
        // The count on a split card follows the stack (its siblings get
        // decided one by one); the last one left carries no strip.
        var soloStrip = el.querySelector('.series-solo');
        var fresh = joinStrip(item);
        if (soloStrip && soloStrip.outerHTML !== fresh) { if (fresh) soloStrip.outerHTML = fresh; else soloStrip.remove(); bindSplit(el, item); }
      } else if (item.series) {
        var strip = el.querySelector('.series');
        if (strip && strip.querySelectorAll('.nights .chip').length !== item.cards.length) { strip.outerHTML = seriesStrip(item); bindSplit(el, item); }
        // Nights coming back one by one (an undo): the card was drawn when
        // only the first had returned, so it has no strip yet.
        if (!strip && item.cards.length > 1) {
          var heading = el.querySelector('h2');
          if (heading) { heading.insertAdjacentHTML('beforebegin', seriesStrip(item)); bindSplit(el, item); }
        }
      }
      el.className = 'card' + (i === 1 ? ' behind' : i === 2 ? ' behind2' : '');
      el.style.zIndex = String(3 - i); // the top card paints last
      if (i === 0 && el.getAttribute('data-drag') !== '1') { attachDrag(el, item); el.setAttribute('data-drag', '1'); }
    });
    Array.prototype.forEach.call(stage.querySelectorAll('.card'), function (el) {
      var key = el.getAttribute('data-key');
      if (keep[key] !== undefined || /\bgone-/.test(el.className)) return;
      el.remove();
    });
    var empty = stage.querySelector('.empty');
    if (list.length === 0 && !empty) {
      empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = 'Nothing left to review' + (queue.length ? ' in this filter' : ' in this run') + '. 🐻';
      stage.appendChild(empty);
    } else if (list.length > 0 && empty) {
      empty.remove();
    }
    var nights = list.reduce(function (n, item) { return n + item.cards.length; }, 0);
    document.getElementById('left').textContent = list.length + ' left' + (nights !== list.length ? ' (' + nights + ' nights)' : '');
    var disabled = list.length === 0;
    ['btn-reject', 'btn-skip', 'btn-approve', 'btn-ask'].forEach(function (id) { document.getElementById(id).disabled = disabled; });
    var removalOnTop = list.length > 0 && isRemoval(list[0].cards[0]);
    // A notice card only informs: both buttons say what either swipe does.
    var noticeOnTop = list.length > 0 && isNotice(list[0].cards[0]);
    document.querySelector('#btn-approve .lb').textContent = noticeOnTop ? 'Seen' : removalOnTop ? 'Keep it' : friendMode ? 'Looks right' : 'Approve';
    document.querySelector('#btn-reject .lb').textContent = noticeOnTop ? 'Seen' : removalOnTop ? 'Take it off' : friendMode ? 'Not right' : 'Not yet';
    // Maybe parks a new or a not-bear card; on a parked card the same
    // button takes the maybe back.
    var topCard = list.length > 0 ? list[0].cards[0] : null;
    var maybeBtn = document.getElementById('btn-maybe');
    var parkedTop = Boolean(topCard) && topCard.parked === true;
    maybeBtn.disabled = !parkedTop && !canPark(topCard);
    maybeBtn.querySelector('.ic').textContent = parkedTop ? '↩︎' : '🤔';
    maybeBtn.querySelector('.lb').textContent = parkedTop ? 'Un-park' : 'Maybe';
    document.getElementById('btn-undo').disabled = history.length === 0;
  }
  function renderExecute() {
    var approved = decided.filter(function (d) { return d.verdict === 'approve' && d.kind !== 'bar' && d.kind !== 'dropped' && !isConflict(d) && d.pendingExecute; }).length;
    var bars = decided.filter(function (d) { return d.verdict === 'approve' && d.kind === 'bar'; }).length;
    // Approved and not yet carried out, whenever they were swiped (the
    // ledger is the judge — reviewQueue.buildDeck): removals and edits the
    // phone takes up at the next execute are named here first, so nothing
    // it does arrives unannounced.
    var waitingPhone = decided.filter(function (d) { return d.verdict === 'approve' && d.kind !== 'bar' && d.kind !== 'dropped' && !isConflict(d) && d.pendingExecute; });
    var removals = waitingPhone.filter(isRemoval).length;
    var edits = waitingPhone.filter(function (d) { return isManual(d) && Boolean(d.proposal) && d.proposal.action === 'edit'; }).length;
    var el = document.getElementById('execute');
    var last = deck.lastExecution;
    // The phone's own tally of the approvals it was handed (the run file's
    // executions[].ownerReview): what its checks held back and what it sent
    // back for another look were in the payload and never on the page —
    // 2026-09-27 read "41 written" for 56 approvals, 14 of them withheld.
    var review = last && last.ownerReview && typeof last.ownerReview === 'object' ? last.ownerReview : null;
    var held = review ? [
      Number(review.withheld) > 0 ? review.withheld + ' approved but withheld by the checks on the phone' : '',
      Number(review.awaiting) > 0 ? review.awaiting + ' back for review' : ''
    ].filter(Boolean).join(', ') : '';
    // What the phone itself last reported to this server (POST /review/phone-note):
    // the execute it finished or the alert it showed, readable here at once.
    var phone = deck.phoneNotes && deck.phoneNotes.length ? deck.phoneNotes[0] : null;
    // ...with its account of the decision store it executed on: how many
    // decisions it read and from where, how many approvals it acted on and
    // how many it could do nothing with (each one is a line in its log).
    var phoneTally = phone && phone.summary && phone.summary.decisions && typeof phone.summary.decisions === 'object' && typeof phone.summary.decisions.inStore === 'number' ? phone.summary.decisions : null;
    var phoneTallyText = phoneTally
      ? 'decisions: ' + phoneTally.inStore + ' in the store (' + (phoneTally.source === 'mac' ? 'from the Mac' : 'the iCloud copy on the phone') + '), ' + (Number(phoneTally.actedOn) || 0) + ' acted on' + (Number(phoneTally.refused) > 0 ? ' (' + phoneTally.refused + ' refused by its checks)' : '') + ', ' + (Number(phoneTally.skipped) || 0) + ' skipped'
      : '';
    var phoneSummary = phone && phone.summary && typeof phone.summary === 'object'
      ? ['created', 'updated', 'deleted', 'edited', 'withheld', 'failed'].filter(function (k) { return typeof phone.summary[k] === 'number' && (phone.summary[k] > 0 || (k !== 'deleted' && k !== 'edited')); }).map(function (k) { return phone.summary[k] + ' ' + (k === 'deleted' ? 'removed' : k); }).concat(phoneTallyText ? [phoneTallyText] : []).join(', ')
      : '';
    var phoneLine = phone
      ? '<small>📱 The phone, ' + escapeHtml(String(phone.at || '').replace('T', ' ').slice(0, 16)) + ' UTC' + (phone.runId && phone.runId !== deck.runId ? ' (run ' + escapeHtml(phone.runId) + ')' : '') + ': ' + escapeHtml(phone.title || '') + (phoneSummary ? ' — ' + escapeHtml(phoneSummary) : (phone.message ? ' — ' + escapeHtml(String(phone.message).slice(0, 240)) : '')) + '</small>'
      : '';
    var lastLine = last && last.at
      ? '<small>Last execution ' + escapeHtml(String(last.at).replace('T', ' ').slice(0, 16)) + ' UTC' + (last.runId && last.runId !== deck.runId ? ' (from run ' + escapeHtml(last.runId) + ')' : '') + ': ' + last.processed + ' written' + (last.created !== null ? ' (' + last.created + ' created, ' + last.updated + ' updated)' : '') + (last.failed ? ', ' + last.failed + ' failed' : '') + (held ? ' · ' + escapeHtml(held) : '') + '.</small>'
      : '';
    // Approved cards whose inbox picture is still in the pictures PR: an
    // execute now writes them without the picture.
    var picturesWaiting = decided.filter(function (d) { return d.verdict === 'approve' && d.pendingExecute && d.picture && d.picture.state === 'pr'; });
    var pictureLine = picturesWaiting.length
      ? '<small>🖼️ ' + picturesWaiting.length + ' of these wait' + (picturesWaiting.length === 1 ? 's' : '') + ' for the pictures PR' + (picturesWaiting[0].picture.pr && picturesWaiting[0].picture.pr.url ? ' <a href="' + escapeHtml(picturesWaiting[0].picture.pr.url) + '">#' + escapeHtml(String(picturesWaiting[0].picture.pr.number || '')) + '</a>' : '') + ' — merge it first, or they are written without their flyer.</small>'
      : '';
    if (approved > 0 && deck.executeLink) {
      // The link also names this server's copy of the run (runUrl): when
      // iCloud has not delivered the file to the phone, the phone fetches it
      // from here over the tailnet instead of failing.
      // The server names its own https address (deck.runUrl); the page's
      // origin is only a fallback, and plain http is nothing the phone trusts.
      var runUrl = deck.runUrl || (location.protocol === 'https:' ? location.origin + '/review/run/' + deck.runId + '.json' : '');
      var executeHref = (deck.executeLink.indexOf('&runUrl=') >= 0 ? deck.executeLink : deck.executeLink + (runUrl ? '&runUrl=' + encodeURIComponent(runUrl) : ''))
        // ...and the decision store as this page last heard it from the Mac.
        + decisionStoreQuery();
      var noRoadLine = runUrl ? '' : '<small>⚠️ This server has no https tailnet address, so the phone must wait for iCloud to deliver the run.</small>';
      // Approved before the last execution and still not carried out: that
      // execute never read them (the phone ran on an older copy of the
      // decisions, or on another run). Said in words, not hidden in a count.
      var isEdit = function (d) { return isManual(d) && Boolean(d.proposal) && d.proposal.action === 'edit'; };
      var missed = last && last.at ? waitingPhone.filter(function (d) { return (isRemoval(d) || isEdit(d)) && d.stampedAt && String(d.stampedAt) < String(last.at); }).length : 0;
      var missedLine = missed ? '<small>⏳ ' + missed + ' of these ' + (missed === 1 ? 'is a removal or an edit' : 'are removals or edits') + ' approved before the last execution, which did not carry ' + (missed === 1 ? 'it' : 'them') + ' out — still waiting for the phone.</small>' : '';
      var parts = [removals ? removals + ' removal' + (removals === 1 ? '' : 's') : '', edits ? edits + ' edit' + (edits === 1 ? '' : 's') : ''].filter(Boolean).join(', ');
      el.innerHTML = '<a href="' + executeHref.replace(/&/g, '&amp;') + '">📱 Execute ' + approved + ' approval' + (approved === 1 ? '' : 's') + (parts ? ' (' + parts + ')' : '') + ' on phone</a><small>Opens Scriptable: the phone takes your decisions from this Mac, re-checks the live calendar, writes only these approvals' + (removals ? ', removes only the approved gone cards it can still verify' : '') + ', and records the run.' + (bars ? ' ' + bars + ' approved bar(s) become a PR after the next daily run.' : '') + '</small>' + missedLine + '</small>' + noRoadLine + pictureLine + lastLine + phoneLine;
    } else {
      el.innerHTML = '<span>' + (last && last.at ? 'Nothing new to execute — approve more cards to enable it' : 'Approve something to enable "Execute on phone"') + '</span>' + lastLine + phoneLine + (bars ? '<small>' + bars + ' approved bar(s) become a PR after the next daily run.</small>' : '');
    }
  }
  function renderDecided() {
    var ul = document.getElementById('decided');
    document.getElementById('decided-count').textContent = '(' + decided.length + ')';
    ul.innerHTML = '';
    decided.slice().reverse().forEach(function (d) {
      var li = document.createElement('li');
      var reason = d.reason ? [(d.reason.tags || []).join(', '), d.reason.text].filter(Boolean).join(' — ') : '';
      var executed = d.executed ? '<div class="r ok">📱 written on the phone' + (d.executed.as ? ' (' + escapeHtml(d.executed.as) + ')' : '') + (d.executed.at ? ' · ' + escapeHtml(String(d.executed.at).replace('T', ' ').slice(0, 16)) : '') + '</div>' : '';
      var refusedMark = d.phoneRefused && !d.executed ? '<div class="r">⏸️ refused by the checks on the phone' + (d.phoneRefused.at ? ' · ' + escapeHtml(String(d.phoneRefused.at).replace('T', ' ').slice(0, 16)) : '') + (d.phoneRefused.why ? ' — ' + escapeHtml(String(d.phoneRefused.why).slice(0, 200)) : '') + '</div>' : '';
      var waitingMark2 = d.pendingExecute && d.verdict === 'approve' && !d.executed && (isRemoval(d) || (isManual(d) && Boolean(d.proposal) && d.proposal.action === 'edit')) ? '<div class="r">⏳ waiting for the phone</div>' : '';
      var via = d.via ? '<div class="r">' + (String(d.via).indexOf('series|') === 0 ? '↪ with the series card — you decided the party there' : '↪ with the series — you decided its ' + escapeHtml(String(d.via).split('|')[3] || 'earlier') + ' night') + '</div>' : '';
      var night = d.key && d.key.split('|').length === 4 ? ' · ' + escapeHtml(d.key.split('|')[3]) : '';
      li.innerHTML = '<span class="v">' + (isNotice(d) ? '👁' : isRemoval(d) ? (d.verdict === 'approve' ? '🗑' : '✅') : d.verdict === 'approve' ? '✅' : d.rejectionMode === 'fix' ? '🔧' : d.rejectionMode === 'never' ? '🗑' : '🚫') + '</span><div class="t"><div>' + escapeHtml(d.title || d.key) + ' <span class="r">' + escapeHtml(d.kind) + night + (d.stampedAt ? ' · ' + escapeHtml(String(d.stampedAt).slice(0, 10)) : '') + '</span></div>' + (reason ? '<div class="r">' + escapeHtml(reason) + '</div>' : '') + via + executed + refusedMark + waitingMark2 + '</div>';
      if (d.queued) { var waitingMark = document.createElement('div'); waitingMark.className = 'r'; waitingMark.textContent = '📡 waiting to send to the Mac'; (li.querySelector('.t') || li).appendChild(waitingMark); }
      if (awaitsSeriesSave(d) || (d.seriesSave && d.seriesSave.saved)) {
        var seriesMark = document.createElement('div');
        seriesMark.className = d.seriesSave && d.seriesSave.saved ? 'r ok' : 'r';
        seriesMark.textContent = d.seriesSave && d.seriesSave.saved ? '📅 in the calendar' : '⏳ not in the calendar yet — it waits under "Series waiting to be saved"';
        (li.querySelector('.t') || li).appendChild(seriesMark);
      }
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = d.via ? 'Decide alone' : 'Undo';
      btn.onclick = function () { undoDecision(d); };
      li.appendChild(btn);
      ul.appendChild(li);
    });
  }
  // Approved series the calendar does not hold. The phone writes no
  // repeating event (deck.seriesSaveMode is "report" unless the run says
  // "enforce"), so the approval is carried out by the owner: each row
  // hands over the series as one calendar file (GET /ics/series/<run>/<key>)
  // and stays here until the calendar answers for it.
  function awaitsSeriesSave(d) {
    return d.kind === 'series' && d.verdict === 'approve' && !d.executed && !d.via
      && deck.seriesSaveMode !== 'enforce' && !(d.seriesSave && d.seriesSave.saved);
  }
  function renderSeriesSave() {
    var wrap = document.getElementById('series-save-wrap');
    var ul = document.getElementById('series-save');
    if (!wrap || !ul) return;
    var rows = friendMode ? [] : decided.filter(awaitsSeriesSave);
    wrap.hidden = rows.length === 0;
    document.getElementById('series-save-count').textContent = '(' + rows.length + ')';
    ul.innerHTML = '';
    var nowMs = Date.now();
    rows.forEach(function (d) {
      var p = d.proposal || {};
      var calendar = (deck.calendarNames || {})[p.city] || p.city || '';
      var next = (p.seriesNights || []).filter(function (night) { var ms = Date.parse(night); return isFinite(ms) && ms >= nowMs; })[0] || '';
      var nextText = next ? whenOf({ proposal: { startDate: next, timezone: p.timezone } }) : '';
      var li = document.createElement('li');
      li.innerHTML = '<span class="v">🔁</span><div class="t"><div>' + escapeHtml(d.title || d.key) + ' <span class="r">' + escapeHtml(p.bar || '') + '</span></div>'
        + '<div class="r">' + escapeHtml(p.recurrenceWords || p.recurrence || 'repeats') + (nextText ? ' · next ' + escapeHtml(nextText) : '') + '</div>'
        + '<div class="status">approved' + (d.stampedAt ? ' ' + escapeHtml(String(d.stampedAt).slice(0, 10)) : '') + ' · not in the calendar yet' + (calendar ? ' · goes into ' + escapeHtml(calendar) : '') + '</div></div>';
      if (d.queued) {
        var held = document.createElement('span');
        held.className = 'r'; held.textContent = 'sends first';
        li.appendChild(held);
      } else {
        var link = document.createElement('a');
        link.className = 'save';
        link.href = '/ics/series/' + encodeURIComponent(deck.runId || '') + '/' + encodeURIComponent(d.key);
        link.textContent = 'Save to calendar';
        li.appendChild(link);
      }
      ul.appendChild(li);
    });
  }
  // "Needs a fix" rejections: the ones still covering a card on this run,
  // and the ones this run no longer proposes at all (deck.waitingGone).
  function renderWaiting() {
    var wrap = document.getElementById('waiting-wrap');
    var ul = document.getElementById('waiting');
    var rows = decided.filter(function (d) { return d.rejectionMode === 'fix' && !d.via; });
    var gone = (deck.waitingGone || []).filter(function (g) { return !clearedGone[g.key]; });
    wrap.hidden = rows.length + gone.length === 0;
    ul.innerHTML = '';
    function noteOf(reason) { return reason ? [(reason.tags || []).join(', '), reason.text].filter(Boolean).join(' — ') : ''; }
    // One note swiped onto a folded series is stored once per night and is
    // still one note: NEW nights of one party (same title, place) carrying
    // the same words are one row, and its button acts on every night.
    function foldNotes(list) {
      var out = [], seen = {};
      list.forEach(function (d) {
        var parts = String(d.key || '').split('|');
        var party = d.kind === 'new' && parts.length === 4 && parts[0] === 'event' ? parts.slice(0, 3).join('|') + '|' + (d.title || '') + '|' + noteOf(d.reason) : '';
        if (party && seen[party]) { seen[party].members.push(d); return; }
        var row = { first: d, members: [d] };
        if (party) seen[party] = row;
        out.push(row);
      });
      return out;
    }
    function nightsOf(row) {
      if (row.members.length === 1) {
        var key = row.first.key;
        return key && key.split('|').length === 4 ? ' · ' + escapeHtml(dayOf(key)) : '';
      }
      var days = row.members.map(function (d) { return dayOf(d.key); }).sort();
      var rhythm = cadenceText(row.members.map(function (d) { return d.key; }));
      return ' · ' + row.members.length + ' nights' + (rhythm ? ', ' + escapeHtml(rhythm) : '') + ' · ' + escapeHtml(days[0]) + ' → ' + escapeHtml(days[days.length - 1]);
    }
    // Counted as listed: one note on twelve nights is one row, so the
    // heading said "(26)" over eleven rows. The nights ride along.
    var waitingRows = foldNotes(rows.slice().reverse());
    var goneRows = foldNotes(gone.map(function (g) { return { key: g.key, kind: g.kind || 'new', title: g.title, reason: g.reason, bar: g.bar, seriesPresent: g.seriesPresent }; }));
    var listed = waitingRows.length + goneRows.length;
    var nightsWaiting = rows.length + gone.length;
    document.getElementById('waiting-count').textContent = '(' + listed + (nightsWaiting !== listed ? ' · ' + nightsWaiting + ' nights' : '') + ')';
    waitingRows.forEach(function (row) {
      var d = row.first;
      var li = document.createElement('li');
      li.innerHTML = '<span class="v">🔧</span><div class="t"><div>' + escapeHtml(d.title || d.key) + ' <span class="r">' + escapeHtml(d.kind) + nightsOf(row) + '</span></div>'
        + (noteOf(d.reason) ? '<div class="r">' + escapeHtml(noteOf(d.reason)) + '</div>' : '')
        + '<div class="status">unchanged since you sent it back' + (d.stampedAt ? ' · ' + escapeHtml(String(d.stampedAt).slice(0, 10)) : '') + '</div></div>';
      var btn = document.createElement('button');
      btn.type = 'button'; btn.textContent = row.members.length > 1 ? 'Bring back ' + row.members.length : 'Bring back';
      btn.onclick = function () {
        var chain = Promise.resolve();
        row.members.forEach(function (member) { chain = chain.then(function () { return undoDecision(member); }); });
      };
      li.appendChild(btn);
      ul.appendChild(li);
    });
    goneRows.forEach(function (row) {
      var g = row.first;
      var li = document.createElement('li');
      li.innerHTML = '<span class="v">🔧</span><div class="t"><div>' + escapeHtml(g.title || g.key) + ' <span class="r">' + escapeHtml(g.bar || '') + nightsOf(row) + '</span></div>'
        + (noteOf(g.reason) ? '<div class="r">' + escapeHtml(noteOf(g.reason)) + '</div>' : '')
        + '<div class="status">' + (g.seriesPresent
          ? (row.members.length > 1 ? 'these nights are' : 'this night is') + ' not in this run — other nights of the party are on the deck'
          : 'not in this run under this title, place and day — a fix that changed one of those brings it back as a new card') + '</div></div>';
      var btn = document.createElement('button');
      btn.type = 'button'; btn.textContent = row.members.length > 1 ? 'Drop note (' + row.members.length + ')' : 'Drop note';
      btn.onclick = function () {
        var chain = Promise.resolve();
        row.members.forEach(function (member) {
          chain = chain.then(function () { return post({ key: member.key, verdict: 'clear' }).then(function () { clearedGone[member.key] = true; }); });
        });
        chain.then(function () { toast(row.members.length > 1 ? 'Note dropped from ' + row.members.length + ' nights' : 'Note dropped'); render(); })
          .catch(function (error) { toast('Failed: ' + error.message); render(); });
      };
      li.appendChild(btn);
      ul.appendChild(li);
    });
  }
  // What is left of the screen for the stack: its height minus the header
  // (which wraps to more rows on a narrow phone), the button row and the
  // hint line. Re-measured whenever the screen changes — a rotated phone,
  // Safari's toolbars sliding away, the filter pills wrapping.
  function fitStage() {
    var header = document.querySelector('.top');
    var controls = document.querySelector('.controls');
    var hint = document.querySelector('.meta');
    if (!header || !controls || !hint || !window.innerHeight) return;
    // From where the stack actually starts: whatever sits above it (the
    // word filter; the friend page's intro and send bar) counts too.
    var stageTop = stage.getBoundingClientRect().top + (window.scrollY || 0);
    var above = stageTop > 0 ? stageTop : header.offsetHeight;
    var room = Math.floor(window.innerHeight - above - controls.offsetHeight - hint.offsetHeight - 14);
    document.documentElement.style.setProperty('--stage-h', Math.max(280, Math.min(640, room)) + 'px');
  }
  // iPhone Safari fires resize as its toolbars slide away on scroll, ~60–120px
  // of height with the same width; refitting then made the card change size
  // mid-scroll. A refit is for a new screen: a width change, or a height
  // change bigger than any toolbar (rotation, split view, the keyboard).
  var fitted = { w: window.innerWidth, h: window.innerHeight };
  function refitIfNewScreen() {
    var w = window.innerWidth, h = window.innerHeight;
    if (w === fitted.w && Math.abs(h - fitted.h) < 160) return;
    fitted = { w: w, h: h };
    fitStage();
  }
  window.addEventListener('resize', refitIfNewScreen);
  window.addEventListener('resize', fitFilters);
  window.addEventListener('orientationchange', function () { fitted = { w: 0, h: 0 }; fitStage(); });
  function render() { renderCities(); renderFilters(); renderViews(); renderStage(); renderList(); renderSources(); renderLowRisk(); renderBulk(); renderExecute(); renderOutbox(); renderSeriesSave(); renderWaiting(); renderFriends(); renderDecided(); fitStage(); }

  // ---- views: the stack, the same cards as a list, or the sources ----
  function renderViews() {
    var html = '';
    [['stack', 'Stack'], ['list', 'List'], ['sources', 'Sources']].forEach(function (pair) {
      html += '<span class="pill' + (view === pair[0] ? ' on' : '') + '" data-v="' + pair[0] + '">' + pair[1] + '</span>';
    });
    if (sourceOnly) html += '<span class="pill on" id="source-only" title="showing one source — tap to show all">' + escapeHtml(sourceOnly) + ' ×</span>';
    // Cards on a friend's list: one tap to where they are sent from.
    if (friends.length) html += '<span class="pill" id="friends-pill" title="Cards on a friend’s list — send them a link from here">🙋 Friends ' + friends.length + '</span>';
    document.getElementById('views').innerHTML = html;
    var friendsPill = document.getElementById('friends-pill');
    if (friendsPill) friendsPill.onclick = function () { var wrap = document.getElementById('friends-wrap'); wrap.open = true; wrap.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
    Array.prototype.forEach.call(document.querySelectorAll('#views .pill[data-v]'), function (el) {
      // The Low risk tab has one view, its grid: choosing a view leaves it.
      el.onclick = function () { view = el.getAttribute('data-v'); if (filter === 'lowrisk') filter = 'all'; render(); window.scrollTo(0, 0); };
    });
    var only = document.getElementById('source-only');
    if (only) only.onclick = function () { sourceOnly = ''; render(); };
    var onLowRisk = filter === 'lowrisk';
    var onStack = view === 'stack' && !onLowRisk;
    document.getElementById('stage').classList.toggle('hidden', !onStack);
    document.querySelector('.controls').classList.toggle('hidden', !onStack);
    document.getElementById('list').classList.toggle('hidden', view !== 'list' || onLowRisk);
    document.getElementById('sources').classList.toggle('hidden', view !== 'sources' || onLowRisk);
  }
  // ---- the Low risk tab ----
  function lowRiskLine(c) {
    var p = c.proposal || {};
    if (c.kind === 'new') return placeOf(c);
    var fields = Object.keys(p.changes || {}).map(function (f) { return CHANGE_LABELS[f] || (f === 'startDate' ? 'start' : f === 'endDate' ? 'end' : f); });
    return fields.length ? 'changes: ' + fields.join(', ') : placeOf(c);
  }
  // Pulled out: the card is an ordinary card again, first on the stack, and
  // the Mac remembers it (deck-settings.json) so no switch approves it.
  function pullOut(c) {
    var cls = c.lowRisk;
    c.lowRisk = null; c.lowRiskHeld = cls;
    queue = [c].concat(queue.filter(function (x) { return x !== c; }));
    render();
    sendTo('/review/low-risk', { hold: c.key })
      .then(function () { toast('Pulled out. It is first on the stack now'); })
      .catch(function (error) { toast('Pulled out for this visit only, the Mac did not hear it: ' + error.message); });
  }
  function pulledOut() { return queue.filter(function (c) { return Boolean(c.lowRiskHeld) && !c.lowRisk && !c.parked; }); }
  function putBack() {
    var held = pulledOut();
    if (!held.length) return;
    held.forEach(function (c) { c.lowRisk = c.lowRiskHeld; c.lowRiskHeld = null; });
    render();
    sendTo('/review/low-risk', { release: held.map(function (c) { return c.key; }) }).catch(function (error) { toast('Not saved: ' + error.message); });
  }
  function setLowRiskAuto(cls, on) {
    var label = String(((lowRiskInfo.classes || {})[cls] || {}).label || cls).toLowerCase();
    if (on && !confirm('Approve ' + label + ' for you from now on? Each one is listed here with an undo, and nothing reaches the calendar before you press Execute.')) return;
    var change = {}; change[cls] = on;
    sendTo('/review/low-risk', { auto: change })
      .then(function () { location.reload(); })
      .catch(function (error) { toast('Not saved: ' + error.message); });
  }
  function renderLowRisk() {
    var root = document.getElementById('lowrisk');
    if (!root) return;
    var on = filter === 'lowrisk' && !friendMode;
    root.classList.toggle('hidden', !on);
    if (!on) { root.innerHTML = ''; return; }
    var classes = lowRiskInfo.classes || {}, auto = lowRiskInfo.auto || {};
    var list = visible();
    var html = '<div class="lr-head"><div class="lr-say"><b>' + list.length + ' low-risk card' + (list.length === 1 ? '' : 's') + '</b>'
      + 'Each one passed every shape check, and its flyer text does not disagree with its date. Tap one to pull it out to the stack.</div>'
      + '<button type="button" class="lr-approve" data-act="approve-all"' + (list.length ? '' : ' disabled') + '>✓ Approve all ' + list.length + '</button></div>';
    Object.keys(classes).forEach(function (cls) {
      var mine = list.filter(function (c) { return c.lowRisk === cls; });
      html += '<section class="lr-class"><div class="lr-class-head"><div><h3>' + escapeHtml(classes[cls].label) + '<b>' + mine.length + '</b></h3><p>' + escapeHtml(classes[cls].blurb) + '</p></div>'
        + '<button type="button" class="lr-switch' + (auto[cls] ? ' on' : '') + '" role="switch" aria-checked="' + (auto[cls] ? 'true' : 'false') + '" data-act="toggle" data-cls="' + escapeHtml(cls) + '"><span class="track"></span><span>' + (auto[cls] ? 'Approved for you' : 'Approve for me') + '</span></button></div>';
      if (mine.length) {
        html += '<div class="lr-grid">';
        mine.forEach(function (c) {
          var p = c.proposal || {};
          var src = p.imageView || p.image || '';
          html += '<button type="button" class="lr-tile" data-act="pull" data-key="' + escapeHtml(c.key) + '" title="Pull out to the stack">'
            + (src ? '<img class="pic" src="' + escapeHtml(src) + '" alt="" loading="lazy" referrerpolicy="no-referrer">' : '<span class="pic none">no picture</span>')
            + '<span class="t">' + escapeHtml(titleOf(c)) + '</span>'
            + '<span class="d">' + escapeHtml(whenOf(c)) + '</span>'
            + (lowRiskLine(c) ? '<span class="d">' + escapeHtml(lowRiskLine(c)) + '</span>' : '')
            + '</button>';
        });
        html += '</div>';
      } else {
        html += '<div class="lr-none">' + (auto[cls] ? 'Nothing waiting. New ones are approved as they arrive.' : 'Nothing waiting.') + '</div>';
      }
      html += '</section>';
    });
    var held = pulledOut();
    if (held.length) html += '<div class="lr-held">' + held.length + ' pulled out to the stack.<button type="button" data-act="put-back">Put ' + (held.length === 1 ? 'it' : 'them') + ' back</button></div>';
    var autos = autoDecided();
    if (autos.length) {
      html += '<section class="lr-class"><div class="lr-class-head"><div><h3>Approved for you<b>' + autos.length + '</b></h3><p>Approved under a switch above. Undo sends one back to the stack and keeps it there.</p></div></div><div class="lr-grid">';
      // The same tile as a waiting card: the picture is what he checks.
      autos.slice().reverse().forEach(function (d) {
        var label = String(((classes[d.auto] || {}).label) || d.auto);
        var src = (d.proposal || {}).image || '';
        html += '<div class="lr-tile done">'
          + (src ? '<img class="pic" src="' + escapeHtml(src) + '" alt="" loading="lazy" referrerpolicy="no-referrer">' : '<span class="pic none">no picture</span>')
          + '<span class="t">' + escapeHtml(d.title || d.key) + '</span>'
          + (whenOf(d) ? '<span class="d">' + escapeHtml(whenOf(d)) + '</span>' : '')
          + '<span class="d ok">✓ ' + escapeHtml(label) + '</span>'
          + (d.executed ? '<span class="d">📱 written on the phone</span>' : '<button type="button" class="undo" data-act="undo" data-key="' + escapeHtml(d.key) + '">Undo</button>')
          + '</div>';
      });
      html += '</div></section>';
    }
    root.innerHTML = html;
    root.onclick = function (ev) {
      var target = ev.target;
      while (target && target !== root && !target.getAttribute('data-act')) target = target.parentNode;
      if (!target || target === root) return;
      var act = target.getAttribute('data-act');
      var key = target.getAttribute('data-key');
      if (act === 'approve-all') {
        var all = visible();
        if (all.length && confirm('Approve all ' + all.length + ' low-risk cards?')) decideMany(all.map(function (c) { return { key: c.key, cards: [c] }; }), 'approve', null);
      } else if (act === 'pull') {
        var card = queue.filter(function (c) { return c.key === key; })[0];
        if (card) pullOut(card);
      } else if (act === 'toggle') {
        var cls = target.getAttribute('data-cls');
        setLowRiskAuto(cls, !(auto[cls] === true));
      } else if (act === 'put-back') {
        putBack();
      } else if (act === 'undo') {
        var record = decided.filter(function (d) { return d.key === key; })[0];
        if (record) undoDecision(record);
      }
    };
  }
  var wordInput = document.getElementById('word');
  var wordTimer = null;
  wordInput.oninput = function () {
    clearTimeout(wordTimer);
    wordTimer = setTimeout(function () { words = wordInput.value; render(); }, 120);
  };
  function titleOf(c) { var p = c.proposal || {}; return c.kind === 'bar' ? (p.name || '') : (p.title || ''); }
  function whenOf(c) {
    var p = c.proposal || {};
    if (!p.startDate) return '';
    try {
      var d = new Date(p.startDate);
      var opts = { weekday: 'short', month: 'short', day: 'numeric' };
      if (!p.wholeDay) { opts.hour = 'numeric'; opts.minute = '2-digit'; }
      if (p.timezone) opts.timeZone = p.timezone;
      return d.toLocaleString('en-US', opts);
    } catch (e) { return String(p.startDate).slice(0, 10); }
  }
  function placeOf(c) { var p = c.proposal || {}; return [p.bar, p.city].filter(Boolean).join(' · '); }
  // Jump the stack to THIS POINT of the list (owner: "jump to that part
  // of the list", not one card pulled out of order): the tapped item
  // comes first and the stack carries on down the list from there; the
  // rows above it go to the back, in their own order, so nothing is lost.
  function jumpTo(item) {
    var list = items();
    var at = -1;
    for (var i = 0; i < list.length; i++) if (list[i].key === item.key) { at = i; break; }
    if (at > 0) {
      var ahead = {};
      list.slice(0, at).forEach(function (it) { it.cards.forEach(function (c) { ahead[c.key] = true; }); });
      var moved = queue.filter(function (c) { return ahead[c.key]; });
      queue = queue.filter(function (c) { return !ahead[c.key]; }).concat(moved);
    }
    view = 'stack';
    render();
    window.scrollTo(0, 0);
  }
  function renderList() {
    if (view !== 'list' || filter === 'lowrisk') return;
    var list = items();
    var html = '';
    if (list.length === 0) html = '<div class="empty">Nothing here' + (words || sourceOnly ? ' for this filter' : '') + '. 🐻</div>';
    list.forEach(function (item, i) {
      var c = item.cards[0];
      var p = c.proposal || {};
      var nights = item.cards.length > 1 ? ' · ' + item.cards.length + ' ' + unitOf(item.series, item.cards.length) : '';
      html += '<div class="lrow" data-i="' + i + '">'
        + (p.image ? '<img class="lthumb" data-act="flyer" src="' + escapeHtml(p.image) + '" alt="" loading="lazy" referrerpolicy="no-referrer">' : '<div class="lthumb none" data-act="go">' + (c.kind === 'bar' ? '🍺' : '🐻') + '</div>')
        + '<div class="lbody" data-act="go"><h4>' + escapeHtml(titleOf(c)) + '</h4>'
        + '<div class="lmeta"><span class="lkind">' + escapeHtml(tabOf(c.kind) === 'merge' ? 'update' : tabOf(c.kind) === 'series' ? 'series' : c.kind) + '</span>' + escapeHtml([whenOf(c), placeOf(c)].filter(Boolean).join(' · ') + nights) + '</div>'
        + (p.source ? '<div class="lmeta">' + escapeHtml(p.source) + '</div>' : '') + '</div>'
        + (isRemoval(c)
          ? '<div class="lacts"><button type="button" class="no" data-act="takeoff">Take it off</button><button type="button" class="ok" data-act="reject">Keep it…</button></div>'
          : '<div class="lacts"><button type="button" class="ok" data-act="approve">✓</button><button type="button" class="no" data-act="notbear">Not bear</button><button type="button" data-act="ask">🙋</button><button type="button" data-act="reject">Not yet…</button></div>')
        + '</div>';
    });
    var root = document.getElementById('list');
    root.innerHTML = html;
    root.onclick = function (ev) {
      var target = ev.target;
      while (target && target !== root && !target.getAttribute('data-act')) target = target.parentNode;
      if (!target || target === root) return;
      var row = target; while (row && !row.classList.contains('lrow')) row = row.parentNode;
      if (!row) return;
      var item = items()[Number(row.getAttribute('data-i'))];
      if (!item) return;
      var act = target.getAttribute('data-act');
      if (act === 'flyer') { openFlyer({ querySelector: function () { return target; } }); return; }
      if (act === 'go') { jumpTo(item); return; }
      if (act === 'takeoff') { takeOff(item); return; }
      if (act === 'approve') { decide(item, 'approve', null, 'gone-right'); return; }
      if (act === 'notbear') { notBearItem(item); return; }
      if (act === 'reject') { pending = item; openSheet(item); return; }
      if (act === 'ask') { askItem(item); return; }
    };
  }
  // One card per source, the facts a wrong-for-the-whole-site mistake
  // shows up in: how many cards, which hosts the links point at, which
  // venues and cities — and the decisions that apply to every card at once.
  function hostOf(url) { var m = String(url || '').match(/^https?:[/][/]([^/?#]+)/i); return m ? m[1].replace(/^www[.]/, '') : ''; }
  function renderSources() {
    if (view !== 'sources') return;
    var groups = {}, order = [];
    visible().forEach(function (c) {
      var name = String((c.proposal || {}).source || '') || '(no source)';
      if (!groups[name]) { groups[name] = { name: name, cards: [], kinds: {}, hosts: {}, places: {} }; order.push(name); }
      var g = groups[name];
      g.cards.push(c);
      g.kinds[tabOf(c.kind)] = (g.kinds[tabOf(c.kind)] || 0) + 1;
      var p = c.proposal || {};
      [p.url, p.ticketUrl, p.website].forEach(function (u) { var h = hostOf(u); if (h) g.hosts[h] = (g.hosts[h] || 0) + 1; });
      var place = placeOf(c); if (place) g.places[place] = (g.places[place] || 0) + 1;
    });
    order.sort(function (a, b) { return groups[b].cards.length - groups[a].cards.length; });
    var top = function (counts, n) { return Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; }).slice(0, n).map(function (k) { return '<b>' + escapeHtml(k) + '</b> ×' + counts[k]; }).join(', '); };
    var html = order.length === 0 ? '<div class="empty">Nothing here. 🐻</div>' : '';
    order.forEach(function (name) {
      var g = groups[name];
      var kinds = Object.keys(g.kinds).map(function (k) { return g.kinds[k] + ' ' + (k === 'merge' ? 'update' + (g.kinds[k] === 1 ? '' : 's') : k === 'bar' ? 'bar' + (g.kinds[k] === 1 ? '' : 's') : k === 'series' ? 'series' : k === 'gone' ? 'gone' : k === 'manual' ? 'manual' : k === 'dropped' ? 'not bear' : 'new'); }).join(', ');
      html += '<div class="src" data-s="' + escapeHtml(name) + '"><h4>' + escapeHtml(name) + ' <small>' + g.cards.length + ' card' + (g.cards.length === 1 ? '' : 's') + ' · ' + escapeHtml(kinds) + '</small></h4>'
        + '<div class="facts">' + (Object.keys(g.hosts).length ? 'links: ' + top(g.hosts, 4) + '<br>' : 'links: none<br>') + (Object.keys(g.places).length ? 'where: ' + top(g.places, 4) : 'where: nothing placed') + '</div>'
        + '<div class="sacts"><button type="button" data-act="list">List these</button><button type="button" data-act="stack">Review these</button><button type="button" class="ok" data-act="approve">Approve all ' + g.cards.length + '</button><button type="button" class="no" data-act="reject">Not yet, all ' + g.cards.length + '…</button></div></div>';
    });
    var root = document.getElementById('sources');
    root.innerHTML = html;
    root.onclick = function (ev) {
      var target = ev.target;
      while (target && target !== root && !target.getAttribute('data-act')) target = target.parentNode;
      if (!target || target === root) return;
      var block = target; while (block && !block.classList.contains('src')) block = block.parentNode;
      var name = block.getAttribute('data-s');
      var g = groups[name];
      if (!g) return;
      var act = target.getAttribute('data-act');
      if (act === 'list' || act === 'stack') { sourceOnly = name === '(no source)' ? '' : name; view = act; render(); window.scrollTo(0, 0); return; }
      var group = itemsOf(g.cards);
      if (act === 'approve') { if (confirm('Approve all ' + g.cards.length + ' cards from ' + name + '?' + removalWarning(group))) decideMany(group, 'approve', null); return; }
      if (act === 'reject') { pending = { bulk: group, label: g.cards.length + ' cards from ' + name }; openSheet(pending); return; }
    };
  }
  // The folded items of a set of cards (same folding as the stack).
  function itemsOf(cards) {
    var keys = {}; cards.forEach(function (c) { keys[c.key] = true; });
    return items().filter(function (item) { return item.cards.some(function (c) { return keys[c.key]; }); });
  }
  // Everything the filter shows, decided at once — "remove items by words".
  function renderBulk() {
    var root = document.getElementById('bulk');
    var active = Boolean(words.trim()) || Boolean(sourceOnly);
    root.classList.toggle('hidden', !active);
    if (!active) { root.innerHTML = ''; return; }
    var list = items();
    var n = list.reduce(function (sum, item) { return sum + item.cards.length; }, 0);
    root.innerHTML = '<span class="muted" style="font-size:12px;">' + n + ' card' + (n === 1 ? '' : 's') + ' match</span>'
      + '<button type="button" class="ok" id="bulk-approve"' + (n ? '' : ' disabled') + '>Approve all</button>'
      + '<button type="button" class="no" id="bulk-notbear"' + (n ? '' : ' disabled') + '>Not bear, all</button>'
      + '<button type="button" id="bulk-reject"' + (n ? '' : ' disabled') + '>Not yet, all…</button>';
    document.getElementById('bulk-approve').onclick = function () { if (confirm('Approve all ' + n + ' matching cards?' + removalWarning(items()))) decideMany(items(), 'approve', null); };
    document.getElementById('bulk-notbear').onclick = function () { if (confirm('Mark all ' + n + ' matching cards not bear? Final.')) decideMany(items(), 'reject', { tags: ['not bear'], text: words.trim() ? 'words: ' + words.trim() : '' }); };
    document.getElementById('bulk-reject').onclick = function () { pending = { bulk: items(), label: n + ' matching cards' }; openSheet(pending); };
  }
  // An "approve all" over removal cards approves the removals.
  function removalWarning(list) {
    var n = list.filter(function (item) { return isRemoval(item.cards[0]); }).length;
    return n > 0 ? ' ' + n + ' of them take an event OFF the calendar.' : '';
  }
  function decideMany(list, verdict, reason) {
    list.forEach(function (item) {
      var c = item.cards[0];
      if (verdict === 'reject' && reason && (reason.tags || []).indexOf('not bear') !== -1) { notBearItem(item, true); return; }
      if (c.kind === 'dropped' && verdict === 'reject' && !reason) { decide(item, 'reject', null, 'gone-left'); return; }
      if (isConflict(c) && verdict === 'reject') { decide(item, 'reject', null, 'gone-left'); return; }
      decide(item, verdict, reason, verdict === 'approve' ? 'gone-right' : 'gone-left');
    });
    var n = list.reduce(function (sum, item) { return sum + item.cards.length; }, 0);
    toast((verdict === 'approve' ? 'Approved ' : 'Decided ') + n + ' card' + (n === 1 ? '' : 's'));
  }
  function notBearItem(item, quiet) {
    var c = item.cards[0];
    if (c.kind === 'dropped' || isConflict(c) || isChoose(c) || isNotice(c)) { decide(item, 'reject', null, 'gone-left'); return; }
    // A removal card: "not bear" is the removal. Never as part of a bulk
    // answer — a removal is said card by card.
    if (isRemoval(c)) { if (!quiet) takeOff(item); return; }
    if (c.kind === 'bar' || isManual(c)) { if (!quiet) { pending = item; openSheet(item); } return; }
    decide(item, 'reject', { tags: ['not bear'], text: '' }, 'gone-left');
    if (!quiet) toast('Not bear — final');
  }
  function escapeHtml(text) {
    return String(text == null ? '' : text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  // Friend mode has no server: a decision is kept on the page and becomes
  // part of the reply link (friendReplyLink).
  function friendRecord(path, body) {
    var key = body && body.key;
    if (key) {
      var r = (body && body.reason) || {};
      var tags = (r.tags || []);
      if (body.verdict === 'clear') delete friendAnswers[key];
      else if (path === '/review/bear') friendAnswers[key] = body.verdict === 'bear' ? { v: 'approve', m: '', t: [], x: '' } : { v: 'reject', m: 'not-bear', t: [], x: (friendAnswers[key] || {}).x || '' };
      else if (path === '/review/decide') friendAnswers[key] = { v: body.verdict, m: body.verdict === 'reject' ? (tags.indexOf('not bear') !== -1 ? 'not-bear' : (r.mode || '')) : '', t: tags.filter(function (t) { return t !== 'not bear'; }), x: r.text || '' };
      renderFriendSend();
    }
    return { ok: true };
  }
  function friendReplyLink() {
    var rows = Object.keys(friendAnswers).map(function (key) { var a = friendAnswers[key]; return [Number(key.slice(1)), a.v, a.m, a.t, a.x]; });
    var json = JSON.stringify({ e: deck.exportId, f: deck.friend, a: rows });
    var bytes = new TextEncoder().encode(json), bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    var code = btoa(bin).split('+').join('-').split('/').join('_').replace(/=+$/, '');
    // One tap for the owner: straight to his deck when the link says where it is.
    if (deck.back) return deck.back + '?r=r2.' + code;
    return location.origin + location.pathname + '#r2.' + code;
  }
  function renderFriendSend() {
    if (!friendMode) return;
    var n = Object.keys(friendAnswers).length;
    document.getElementById('friend-send-label').textContent = 'Send back · ' + n + '/' + deck.cards.length;
    document.getElementById('friend-sms').href = 'sms:' + encodeURIComponent(deck.smsTo || '') + '&body=' + encodeURIComponent('My answers 🐻 ' + friendReplyLink());
  }
  function sendTo(path, body) {
    return fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok || !j.ok) throw new Error(j.error || ('HTTP ' + r.status)); noteDecisionStore(j.store); return j; }); });
  }
  // The Mac's decision store after this answer (count + newest stamp): the
  // execute link carries it, so the phone can tell a stale copy from this one.
  function noteDecisionStore(stamp) {
    if (!stamp || typeof stamp.count !== 'number') return;
    deck.decisionStore = { count: stamp.count, newest: String(stamp.newest || '') };
    renderExecute();
  }
  function decisionStoreQuery() {
    var stamp = deck.decisionStore;
    return stamp && typeof stamp.count === 'number' ? '&decisions=' + stamp.count + '&decisionsAt=' + encodeURIComponent(String(stamp.newest || '')) : '';
  }
  function postTo(path, body) {
    if (friendMode) return Promise.resolve(friendRecord(path, body));
    return outbox ? outbox.post(path, body) : sendTo(path, body);
  }
  // The amber line: the Mac out of reach and/or swipes waiting to be sent.
  function renderOutbox() {
    var el = document.getElementById('outbox');
    if (!el) return;
    var n = outbox ? outbox.size() : 0;
    if (!n && !offlineInfo) { el.hidden = true; el.innerHTML = ''; return; }
    el.hidden = false;
    var asOf = offlineInfo && offlineInfo.cachedAt ? ' This is the deck as of ' + escapeHtml(String(offlineInfo.cachedAt).replace('T', ' ').slice(0, 16)) + ' UTC.' : '';
    el.innerHTML = (offlineInfo ? '<b>📡 The Mac is out of reach.</b>' + asOf + ' ' : '') +
      (n ? '<b>' + n + ' swipe' + (n === 1 ? '' : 's') + ' waiting</b> — ' + (offlineInfo ? 'they send by themselves when the Mac is back.' : 'sending.') + '<button type="button" id="outbox-send">Send now</button>' : '');
    var btn = document.getElementById('outbox-send');
    if (btn) btn.onclick = function () { outbox.flush().then(function (r) { toast(r && r.blocked ? 'Still out of reach' : 'Sent'); }); };
  }
  if (outbox) {
    window.addEventListener('offline', function () { offlineInfo = offlineInfo || {}; renderOutbox(); });
    window.addEventListener('online', function () { offlineInfo = null; renderOutbox(); });
    if (navigator.onLine === false) offlineInfo = {};
    if (navigator.serviceWorker) navigator.serviceWorker.addEventListener('message', function (event) {
      var data = event && event.data;
      if (!data || data.type !== 'served-from-cache') return;
      offlineInfo = { cachedAt: data.cachedAt || (offlineInfo && offlineInfo.cachedAt) || '' };
      renderOutbox();
    });
  }
  function post(body) { return postTo('/review/decide', body); }
  function postBear(card, verdict, restore, tags) { return postTo('/review/bear', { verdict: verdict, event: card.bearIdentity || card.proposal, key: card.key, restore: restore || undefined, tags: tags && tags.length ? tags : undefined }); }
  function topItem() { return items()[0] || null; }
  function removeFromQueue(item) {
    var keys = {};
    item.cards.forEach(function (c) { keys[c.key] = true; });
    queue = queue.filter(function (c) { return !keys[c.key]; });
  }

  // Fly-out starts from wherever the finger left the card (the drag's
  // inline transform is folded into the exit, never snapped to centre
  // first), the next card is promoted in the same frame, and the save goes
  // to the server in the background — a slow tailnet round trip used to
  // freeze the stack. A failed save puts the card back on top.
  function flyOut(el, direction) {
    if (!el) return;
    var dx = Number(el.getAttribute('data-dx') || 0);
    var dy = Number(el.getAttribute('data-dy') || 0);
    el.classList.remove('dragging');
    el.style.transition = 'transform .32s cubic-bezier(.2,.7,.2,1), opacity .28s ease-out';
    el.style.zIndex = '9';
    var w = Math.max(window.innerWidth, 420);
    var target = direction === 'gone-right' ? 'translate3d(' + (w + 120) + 'px,' + (dy * 0.3 - 20) + 'px,0) rotate(18deg)'
      : direction === 'gone-left' ? 'translate3d(' + (-w - 120) + 'px,' + (dy * 0.3 - 20) + 'px,0) rotate(-18deg)'
      : 'translate3d(0,60px,0) scale(.88)';
    el.className = 'card ' + direction;
    requestAnimationFrame(function () { el.style.transform = target; el.style.opacity = '0'; });
    setTimeout(function () { if (el.parentNode) el.remove(); }, 360);
  }

  // One card's save — a dropped card's swipe is a bear verdict: right =
  // "that IS bear" (rescued by the next run), left = "not bear, confirmed".
  // "Not bear" as a reject reason on a kept card records the verdict too,
  // so the next run drops the party without asking again.
  // A calendar twin kept with "keep the other one instead": the keep
  // travels with the mirror — the other copy's key and a snapshot built from
  // the card's own twinOf — so the server approves THAT removal. The phone
  // already holds the mirror as a candidate (twinMirror) and runs the same
  // guards on it.
  function withTwinMirror(card, verdict, reason, body) {
    var p = card.proposal || {};
    var tags = (reason && reason.tags) || [];
    if (card.kind !== 'gone' || p.reason !== 'twin' || verdict !== 'reject' || tags.indexOf('keep the other one instead') === -1 || !p.twinOf || !p.twinOf.uid) return body;
    var twin = p.twinOf;
    body.mirror = {
      key: 'gone|' + p.city + '|' + twin.uid,
      snapshot: Object.assign({}, twin, { kind: 'gone', reason: 'twin', twinMirror: true, city: p.city, timezone: p.timezone, key: 'gone|' + p.city + '|' + twin.uid,
        why: p.why || [], extraWhy: [], twinOf: { uid: p.uid, identifier: p.identifier, title: p.title, startDate: p.startDate, endDate: p.endDate, bar: p.bar, address: p.address } })
    };
    return body;
  }
  function saveOne(card, verdict, reason) {
    // An information card has one answer whichever way it left the stack,
    // by a swipe, a button, the sheet or a bulk action: seen. No reason, no
    // bear verdict, nothing under an event's key.
    if (isNotice(card)) { verdict = 'approve'; reason = null; }
    var alsoNotBear = card.kind !== 'dropped' && verdict === 'reject' && reason && (reason.tags || []).indexOf('not bear') !== -1;
    // A not-bear card sent back with a note. "Needs a fix" says the party
    // IS bear (the next run keeps it) and parks the note under the event's
    // own key, so the kept card waits there until it changes. "Not an
    // event" confirms the drop and keeps the note for the fix queue.
    var droppedNote = card.kind === 'dropped' && verdict === 'reject' && reason && (reason.mode === 'fix' || reason.mode === 'never') && card.fixTarget ? reason.mode : '';
    // A not-bear card swiped right says two things at once: the party IS
    // bear (the verdict, so the next run keeps it) and the owner wants it on
    // the calendar (an approval under the event's own key, so that run's
    // card is already decided and Execute writes it). One swipe, not a
    // verdict today, a card tomorrow and a second swipe — 2026-10-30: six
    // Spooky Bear nights swiped as bear at 15:00 were still not on the site
    // at 17:00 because each waited for its second swipe.
    var droppedApprove = card.kind === 'dropped' && verdict === 'approve' && !!card.fixTarget;
    // What this swipe overwrote (the server hands it back): an undo puts
    // it back instead of leaving the key empty — a card on its second look
    // keeps the decision, and the note, it came back with.
    var replaced = { decision: null, bear: null };
    function keepDecision(result) { replaced.decision = result && result.replaced ? result.replaced : null; return result; }
    // A settle on a "you said both" card replaces every stored entry; the
    // undo needs them all back, so the whole set is kept when there is one.
    function keepBear(result) { replaced.bear = result && result.replacedAll && result.replacedAll.length > 1 ? result.replacedAll : (result && result.replaced ? result.replaced : null); return result; }
    // "Keep it, not bear, but…": a tagged verdict with its tags, then the
    // approval — under the dropped card's fix target when it has one.
    var taggedKeep = verdict === 'approve' && reason && reason.mode === 'tagged' && (reason.eventTags || []).length > 0;
    // "Bear, with these tags": a bear verdict carrying exactly the tags left
    // on (the owner's tags win over the machine's), then the same approval.
    var bearTagged = verdict === 'approve' && reason && reason.mode === 'bear-tags';
    // An answer on a PARKED kept card ends the maybe: a verdict (not bear,
    // tagged) replaces it in the store by itself; an approval or a note is
    // only a deck decision, so the maybe is cleared with it — or the next
    // run would still hold the party out. A parked not-bear card's swipe is
    // a verdict already.
    var clearsMaybe = card.parked === true && card.kind !== 'dropped' && !isConflict(card) && !alsoNotBear && !taggedKeep && !bearTagged;
    var request = taggedKeep || bearTagged
      ? postBear(card, bearTagged ? 'bear' : 'tagged', null, reason.eventTags).then(keepBear).then(function () {
          if (isConflict(card)) return null;
          var target = card.fixTarget || null;
          return post({ key: target ? target.key : card.key, kind: target ? 'new' : card.kind, verdict: 'approve', runId: deck.runId, snapshot: target || card.proposal, reason: null }).then(keepDecision);
        })
      : droppedNote
      ? postBear(card, droppedNote === 'fix' ? 'bear' : 'not_bear').then(keepBear).then(function () {
          return post({ key: card.fixTarget.key, kind: 'new', verdict: 'reject', runId: deck.runId, snapshot: card.fixTarget, reason: reason }).then(keepDecision);
        })
      : droppedApprove
      ? postBear(card, 'bear').then(keepBear).then(function () {
          return post({ key: card.fixTarget.key, kind: 'new', verdict: 'approve', runId: deck.runId, snapshot: card.fixTarget, reason: null }).then(keepDecision);
        })
      : isParty(card) && verdict === 'approve'
      // A saved party swiped right: bear, every night of it, then the card's
      // own approval so it leaves the deck (the phone has nothing to run).
      ? postBear(card, 'bear', null, card.proposal.tags || []).then(keepBear).then(function () {
          return post({ key: card.key, kind: card.kind, verdict: 'approve', runId: deck.runId, snapshot: card.proposal, reason: null }).then(keepDecision);
        })
      : card.kind === 'dropped' || isConflict(card)
      ? postBear(card, verdict === 'approve' ? 'bear' : 'not_bear').then(keepBear)
      : post(withTwinMirror(card, verdict, reason, { key: card.key, kind: card.kind, verdict: verdict, runId: deck.runId, snapshot: card.proposal, reason: reason || null })).then(keepDecision)
          .then(function (result) { return alsoNotBear ? postBear(card, 'not_bear').then(keepBear).then(function () { return result; }) : result; });
    return request.then(function (result) {
      return clearsMaybe ? postBear(card, 'clear').then(function () { return result; }) : result;
    }).then(function (result) {
      var record = { parked: card.parked === true, worth: card.worth || [], clearedMaybe: clearsMaybe, queued: !!(result && result.queued), replaced: replaced, id: card.id, kind: card.kind, key: card.key, verdict: verdict, stampedAt: new Date().toISOString(), reason: reason || null, rejectionMode: verdict === 'reject' && reason ? ((reason.tags || []).indexOf('not bear') !== -1 ? 'not-bear' : (reason.mode || '')) : '', title: card.kind === 'bar' ? card.proposal.name : card.proposal.title, proposal: card.proposal, bearIdentity: card.bearIdentity, fixTarget: card.fixTarget || null, noteKey: (droppedNote || droppedApprove) ? card.fixTarget.key : '', notBearVerdict: alsoNotBear, pendingExecute: verdict === 'approve' && !isConflict(card) && !isNotice(card) && !(card.kind === 'series' && deck.seriesSaveMode !== 'enforce'), html: card.html, series: card.series || null };
      decided.push(record);
      return record;
    });
  }
  // The whole item flies at once; its nights save one after another in
  // the background (a slow tailnet round trip used to freeze the stack).
  // A failed save puts the unsaved nights back on top.
  function decide(item, verdict, reason, direction) {
    var el = stage.querySelector('.card[data-key="' + CSS.escape(item.key) + '"]');
    flyOut(el, direction);
    removeFromQueue(item);
    var card = item.cards[0];
    var records = [];
    var entry = { item: item, records: records };
    // Before the render: it is what enables the Undo button (the first
    // decision of a page load used to leave it disabled).
    history.push(entry);
    render();
    var left = item.cards.slice();
    var chain = Promise.resolve();
    item.cards.forEach(function (c) {
      chain = chain.then(function () { return saveOne(c, verdict, reason).then(function (record) { records.push(record); left.shift(); }); });
    });
    chain.then(function () {
      var nights = item.cards.length > 1 ? ' · ' + item.cards.length + ' ' + unitOf(item.series, item.cards.length) : '';
      var alsoNotBear = records.length > 0 && records[0].notBearVerdict;
      var queued = records.some(function (r) { return r.queued; });
      if (friendMode) { toast(verdict === 'approve' ? 'Looks right — got it' : 'Noted'); return; }
      toast((queued ? 'Kept on the phone — it sends when the Mac is back' : isNotice(card) ? 'Seen — nothing was changed' : isConflict(card) ? (verdict === 'approve' ? 'Settled: bear — one verdict now, the next run keeps it' : 'Settled: not bear — one verdict now, the next run drops it') : isChoose(card) ? ('Noted: ' + card.proposal.options[verdict === 'approve' ? 0 : 1]) : isManual(card) ? (verdict === 'approve' ? (card.proposal.action === 'edit' ? 'Edit approved — the phone applies it on the next execute' : 'Taking it off — the phone removes it from the calendar on the next execute') : (isRemoval(card) ? 'Kept on the calendar' : 'Not now')) : card.kind === 'gone' ? (verdict === 'approve' ? (card.proposal && card.proposal.reason === 'twin' ? 'Taking this copy off — it goes on the next execute, its twin stays' : 'Taking it off — the phone removes it from the calendar on the next execute') : (card.proposal && card.proposal.reason === 'twin' && reason && (reason.tags || []).indexOf('keep the other one instead') !== -1 ? 'Keeping this copy — the other one comes off on the next execute' : card.proposal && card.proposal.reason === 'twin' ? 'Both stay on the calendar' : 'Kept on the calendar')) : card.kind === 'dropped' ? (verdict === 'approve' ? 'Marked bear — the next run keeps it' : reason && reason.mode === 'fix' ? 'Bear, needs a fix — the next run keeps it and it waits for the fix' : reason && reason.mode === 'never' ? 'Not an event — stays dropped' : 'Not bear, confirmed') : (verdict === 'approve' ? 'Approved' : (alsoNotBear ? 'Rejected — and marked not bear' : 'Rejected'))) + nights);
      renderDecided(); renderExecute(); renderSeriesSave(); renderWaiting();
    }).catch(function (error) {
      toast('Not saved: ' + error.message + (left.length > 1 ? ' (' + left.length + ' ' + unitOf(item.series, left.length) + ' back on the stack)' : ''));
      if (records.length === 0) history = history.filter(function (h) { return h !== entry; });
      queue = left.concat(queue);
      render(); renderDecided(); renderExecute();
    });
  }
  function approveTop() {
    var c = topItem(); if (!c) return;
    // A removal card: right keeps the event (the sheet asks why, so the
    // read can be fixed), left takes it off.
    if (isRemoval(c.cards[0])) { sheet.classList.remove('fix-first'); keepInstead(c); return; }
    decide(c, 'approve', null, 'gone-right');
  }
  function rejectTop(fixFirst) {
    var c = topItem(); if (!c) return;
    // A "you said both" card has no "not yet": left is not bear, settled.
    // A "your call" manual card: left IS the second option.
    if (isConflict(c.cards[0]) || isChoose(c.cards[0]) || isNotice(c.cards[0])) { decide(c, 'reject', null, 'gone-left'); return; }
    // A removal card has one left answer too: take it off.
    if (isRemoval(c.cards[0])) { takeOff(c); return; }
    // Reached by a down-left swipe: the sheet opens on "needs a fix".
    sheet.classList.toggle('fix-first', fixFirst === true);
    // A not-bear card gets the same three answers: some of them ARE bear
    // and need a fix, which a bare "confirmed" could never say.
    pending = c; openSheet(c);
  }
  function skipTop() {
    var c = topItem(); if (!c) return;
    var el = stage.querySelector('.card[data-key="' + CSS.escape(c.key) + '"]');
    flyOut(el, 'gone-down');
    removeFromQueue(c); queue = queue.concat(c.cards);
    render();
  }
  function requeue(record) {
    decided = decided.filter(function (d) { return d.key !== record.key; });
    queue.unshift({ id: record.id, kind: record.kind, key: record.key, proposal: record.proposal, bearIdentity: record.bearIdentity, fixTarget: record.fixTarget || null, html: record.html, series: record.series || null, parked: record.parked === true, worth: record.worth || [] });
    history.forEach(function (h) { h.records = h.records.filter(function (r) { return r.key !== record.key; }); });
    history = history.filter(function (h) { return h.records.length > 0 || h.parked; });
  }
  // MAYBE: park the top item — one maybe per night's card (the store keys
  // it by party and place, so the nights of one party are one entry). No
  // decision is recorded: nothing for the phone to write, nothing in the
  // rejections. The cards move to the Maybes tab.
  function parkItem(item) {
    var cards = item.cards.filter(canPark);
    if (cards.length === 0) { toast('Maybe is for a new card or a not-bear card'); return; }
    var el = stage.querySelector('.card[data-key="' + CSS.escape(item.key) + '"]');
    flyOut(el, 'gone-down');
    var entry = { item: item, records: [], parked: cards, replaced: null };
    cards.forEach(function (c) { c.parked = true; });
    history.push(entry);
    render();
    var queued = false;
    var chain = Promise.resolve();
    cards.forEach(function (c) {
      chain = chain.then(function () {
        return postBear(c, 'maybe').then(function (result) {
          queued = queued || !!(result && result.queued);
          // The firm verdict a maybe took the place of comes back on undo.
          var was = result && result.replacedAll && result.replacedAll.length > 1 ? result.replacedAll : (result && result.replaced ? result.replaced : null);
          var firm = was && (was.length ? was.some(function (w) { return w.verdict !== 'maybe'; }) : was.verdict !== 'maybe');
          if (!entry.replaced && firm) entry.replaced = was;
        });
      });
    });
    chain.then(function () {
      toast(queued ? 'Kept on the phone — it sends when the Mac is back' : 'Parked as a maybe — every night of this party stays off the calendar until you answer');
    }).catch(function (error) {
      cards.forEach(function (c) { c.parked = false; });
      history = history.filter(function (h) { return h !== entry; });
      toast('Not saved: ' + error.message);
      render();
    });
  }
  // Taking a maybe back: the store entry goes (or the firm verdict it
  // replaced returns) and the cards are ordinary cards again.
  function unparkCards(cards, restore, entry) {
    var chain = Promise.resolve();
    cards.forEach(function (c, i) {
      chain = chain.then(function () {
        if (outbox && parkedWaiting[c.key] && outbox.keys()[c.key]) { outbox.drop(c.key); delete parkedWaiting[c.key]; return null; }
        return postBear(c, 'clear', i === 0 ? restore : null);
      });
    });
    return chain.then(function () {
      cards.forEach(function (c) { c.parked = false; });
      if (entry) history = history.filter(function (h) { return h !== entry; });
      toast('No longer a maybe — back on the stack');
      render();
    }).catch(function (error) { toast('Undo failed: ' + error.message); });
  }
  function maybeTop() {
    if (friendMode) return;
    var item = topItem(); if (!item) return;
    if (item.cards[0].parked) { unparkCards(item.cards.filter(function (c) { return c.parked; }), null, null); return; }
    parkItem(item);
  }
  document.getElementById('btn-maybe').onclick = maybeTop;
  function undoDecision(record) {
    // Never sent: nothing to clear on the Mac — the waiting entry goes and the card comes back.
    if (record.queued && outbox && outbox.keys()[record.key]) {
      outbox.drop(record.key);
      decided = decided.filter(function (d) { return d.key !== record.key; });
      requeue(record); toast('Undone — it had not been sent'); render();
      return Promise.resolve();
    }
    // Covered by another night's decision: nothing stored under this key —
    // the card comes back to be decided alone (that decision then wins).
    if (record.via) { requeue(record); if (record.series) solo[record.series.key] = true; toast('Back on the stack — decide this night alone'); render(); return; }
    var was = record.replaced || {};
    // An approval the deck made under a low-risk switch: the card is held
    // out first, or the next deck build would approve it again.
    var held = record.auto && !friendMode ? sendTo('/review/low-risk', { hold: record.key }) : Promise.resolve();
    var request = held.then(function () {
      return record.kind === 'dropped' || isConflict(record)
        ? postBear(record, 'clear', was.bear).then(function (result) { return record.noteKey ? post({ key: record.noteKey, verdict: 'clear', restore: was.decision || undefined }) : result; })
        : post({ key: record.key, verdict: 'clear', restore: was.decision || undefined })
            .then(function (result) { return record.notBearVerdict ? postBear(record, 'clear', was.bear).then(function () { return result; }) : result; });
    });
    return request.then(function (result) {
      // The decision had ended a maybe: the party is parked again.
      return record.clearedMaybe ? postBear(record, 'maybe').then(function () { return result; }) : result;
    }).then(function (result) {
      requeue(record);
      toast(result && result.restored ? 'Undone — your earlier decision is back' : 'Undone');
      render();
    }).catch(function (error) { toast('Undo failed: ' + error.message); });
  }
  function undoLast() {
    var last = history[history.length - 1];
    if (!last) return;
    if (last.parked) { unparkCards(last.parked, last.replaced, last); return; }
    var chain = Promise.resolve();
    last.records.slice().forEach(function (record) { chain = chain.then(function () { return undoDecision(record); }); });
  }

  // Reject sheet
  var sheet = document.getElementById('sheet');
  var sheetTags = document.getElementById('sheet-tags');
  function openSheet(item) {
    var card = item.bulk ? item.bulk[0].cards[0] : item.cards[0];
    var isDropped = !item.bulk && card.kind === 'dropped';
    var isGone = !item.bulk && card.kind === 'gone';
    var isManualCard = !item.bulk && isManual(card);
    var isPartyCard = !item.bulk && isParty(card);
    sheet.classList.toggle('gone', isGone || (isManualCard && !isPartyCard));
    // "Keep it, not bear, but…" is for event cards only: a bar, a gone
    // record, a manual card or a bulk answer has no tags to give.
    sheet.classList.toggle('no-tags', Boolean(item.bulk) || isGone || (isManualCard && !isPartyCard) || card.kind === 'bar' || isChoose(card));
    sheet.classList.toggle('party', isPartyCard);
    var tagChips = document.getElementById('sheet-event-tags');
    var preset = (card.eventTags || []).concat(card.bearVerdictTags || []).concat(isPartyCard && Array.isArray(card.proposal.tags) ? card.proposal.tags : []);
    tagChips.innerHTML = (deck.eventTagChoices || []).map(function (choice) {
      return '<span class="chip' + (preset.indexOf(choice.tag) !== -1 ? ' on' : '') + '" data-tag="' + choice.tag + '">' + choice.label + '</span>';
    }).join('');
    Array.prototype.forEach.call(tagChips.querySelectorAll('.chip'), function (el) { el.onclick = function () { el.classList.toggle('on'); }; });
    document.getElementById('sheet-fix').querySelector('b').textContent = isManualCard && !isRemoval(card) ? '⏸ Not now' : isGone || isRemoval(card) ? '✅ Keep it on the calendar' : isDropped ? '🔧🐻 Bear, but needs a fix' : '🔧 Needs a fix';
    document.getElementById('sheet-fix').querySelector('span').textContent = isManualCard && isRemoval(card)
      ? 'The saved event stays as it is. Say why, so the card can be fixed or dropped.'
      : isManualCard
      ? 'Nothing changes on the calendar. Say why, so the card can be fixed or dropped.'
      : isGone
      ? 'The saved event stays as it is. Say why, so the read can be fixed if the source is the problem.'
      : isDropped
      ? 'It IS ours, and the card is wrong. The next run keeps it; it waits, and comes back by itself once the card changes.'
      : 'Good event, wrong card. It waits, and comes back by itself once the card changes.';
    document.getElementById('sheet-notbear').querySelector('span').textContent = isPartyCard ? 'Hidden from the site, every night of this party. Nothing is deleted; you can bring it back.' : isDropped ? 'Right call. Final — every night of this party.' : 'Not ours. Final — every night of this party.';
    document.getElementById('sheet-title').textContent = item.bulk
      ? item.label + ' — the same answer for every one'
      : (card.kind === 'bar' ? card.proposal.name : card.proposal.title) + (item.cards.length > 1 ? ' · ' + item.cards.length + ' ' + unitOf(item.series, item.cards.length) : '');
    var isTwin = isGone && card.proposal && card.proposal.reason === 'twin';
    sheetTags.innerHTML = (isManualCard ? (deck.manualTags || []) : isTwin ? (deck.twinTags || []) : isGone ? (deck.goneTags || []) : deck.tags.filter(function (t) { return t !== 'not bear'; })).map(function (t) { return '<span class="chip" data-tag="' + escapeHtml(t) + '">' + escapeHtml(t) + '</span>'; }).join('');
    Array.prototype.forEach.call(sheetTags.querySelectorAll('.chip'), function (el) { el.onclick = function () { el.classList.toggle('on'); }; });
    document.getElementById('sheet-text').value = '';
    document.getElementById('sheet-text').placeholder = 'Anything else (optional)';
    document.getElementById('sheet-heading').textContent = isPartyCard ? 'Bear or not?' : isManualCard && !isRemoval(card) ? 'Not now — why?' : isGone || isRemoval(card) ? 'Keep it — why?' : friendMode ? 'What’s not right?' : 'Not yet — why?';
    if (friendMode) {
      document.getElementById('sheet-fix').querySelector('span').textContent = 'A real bear event, but something on the card is wrong. Tap what, add a note.';
      document.getElementById('sheet-notbear').querySelector('span').textContent = 'Not a bear crowd.';
      document.getElementById('sheet-never').querySelector('span').textContent = 'Not a real event — a duplicate, a fragment, junk.';
    }
    sheet.classList.remove('ask');
    sheet.classList.remove('ask-only');
    sheet.classList.add('open');
    sheet.querySelector('.panel').scrollTop = 0;
    fitSheet();
    setTimeout(function () { document.getElementById('sheet-text').focus(); }, 50);
  }
  // iOS lays a fixed element out against the whole screen and draws the
  // keyboard over its lower half. The visual viewport is the part still
  // showing: the open sheet is pinned to it, and the panel scrolls inside.
  function fitSheet() {
    var view = window.visualViewport;
    if (!view || !sheet.classList.contains('open')) { sheet.style.top = ''; sheet.style.bottom = ''; sheet.style.height = ''; return; }
    sheet.style.top = Math.round(view.offsetTop) + 'px';
    sheet.style.bottom = 'auto';
    sheet.style.height = Math.round(view.height) + 'px';
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', fitSheet);
    window.visualViewport.addEventListener('scroll', fitSheet);
  }
  function closeSheet() { sheet.classList.remove('open'); sheet.classList.remove('fix-first'); sheet.classList.remove('ask'); sheet.classList.remove('ask-only'); fitSheet(); pending = null; render(); }
  // "Ask a friend": the name row opens under the modes; Ask flags every
  // card of the item for that friend and moves it to the Friends section.
  var friendName = document.getElementById('sheet-friend-name');
  function renderFriendChips() {
    var chips = document.getElementById('sheet-friend-chips');
    chips.innerHTML = knownFriends.map(function (name) { return '<span class="chip" data-name="' + escapeHtml(name) + '">' + escapeHtml(name) + '</span>'; }).join('');
    Array.prototype.forEach.call(chips.querySelectorAll('.chip'), function (el) { el.onclick = function () { friendName.value = el.getAttribute('data-name'); friendName.dispatchEvent(new Event('input')); }; });
  }
  document.getElementById('sheet-ask-mode').onclick = function () {
    sheet.classList.add('ask');
    renderFriendChips();
    if (!friendName.value && knownFriends.length) friendName.value = knownFriends[0];
    setTimeout(function () { friendName.focus(); }, 50);
  };
  // 🙋 Ask (owner, 2026-10-03: "I was assuming some button or swipe"):
  // the same sheet with only the friend row — who, and an optional
  // question for them. The card goes on that friend's list.
  function askItem(item) {
    if (!item) return;
    // Both verdicts on a conflict card are the owner's own words; a friend
    // has nothing to add that settles it.
    if (isConflict(item.cards[0])) { toast('Both verdicts are yours — settle it with a swipe'); return; }
    // An information card asks nothing a friend could answer.
    if (isNotice(item.cards[0])) { toast('Nothing to ask — this card only informs'); return; }
    pending = item;
    openSheet(item);
    sheet.classList.add('ask');
    sheet.classList.add('ask-only');
    document.getElementById('sheet-heading').textContent = '🙋 Ask a friend';
    document.getElementById('sheet-text').placeholder = 'Your question for them (optional) — e.g. still at this bar?';
    renderFriendChips();
    if (!friendName.value && knownFriends.length) friendName.value = knownFriends[0];
    friendName.dispatchEvent(new Event('input'));
    setTimeout(function () { friendName.focus(); }, 50);
  }
  function askTop() { if (friendMode) return; askItem(topItem()); }
  document.getElementById('sheet-ask-go').onclick = function () { document.getElementById('sheet-ask').click(); };
  // The big button names the friend as it is typed.
  friendName.addEventListener('input', function () { var n = friendName.value.trim(); document.getElementById('sheet-ask-go').textContent = n ? 'Add to ' + n + '’s list' : 'Add to their list'; });
  document.getElementById('btn-ask').onclick = askTop;
  document.getElementById('sheet-ask').onclick = function () {
    if (!pending) return closeSheet();
    var name = friendName.value.trim();
    if (!name) { toast('Who? Type a name'); friendName.focus(); return; }
    var text = document.getElementById('sheet-text').value.trim();
    var itemsToAsk = pending.bulk ? pending.bulk : [pending];
    var cards = [];
    itemsToAsk.forEach(function (item) { item.cards.forEach(function (c) { cards.push(c); }); });
    sheet.classList.remove('open'); sheet.classList.remove('ask'); fitSheet(); pending = null;
    var chain = Promise.resolve();
    cards.forEach(function (c) {
      chain = chain.then(function () {
        return postTo('/review/ask', { key: c.key, kind: c.kind, friend: name, question: text, snapshot: c.proposal }).then(function (j) {
          if (j.friends) knownFriends = j.friends;
          c.asked = (c.asked || []).filter(function (a) { return a.friend !== name; }).concat([{ friend: name, askedAt: new Date().toISOString(), question: text }]);
          if (awaitingFriend(c)) queue = queue.filter(function (q) { return q.key !== c.key; });
          if (!friends.some(function (f) { return f.key === c.key; })) friends.push(c);
        });
      });
    });
    chain.then(function () { toast('On ' + name + '’s list (' + cards.length + (cards.length === 1 ? ' card' : ' cards') + ') — send it from 🙋 Friends'); render(); })
      .catch(function (e) { toast('Could not save the ask: ' + e.message); render(); });
  };
  function renderFriends() {
    var wrap = document.getElementById('friends-wrap');
    var box = document.getElementById('friends');
    wrap.hidden = friends.length === 0;
    document.getElementById('friends-count').textContent = '(' + friends.length + ')';
    var byFriend = {};
    friends.forEach(function (c) {
      (c.asked || []).forEach(function (a) { (byFriend[a.friend] = byFriend[a.friend] || []).push(c); });
    });
    box.innerHTML = '';
    Object.keys(byFriend).sort().forEach(function (name) {
      var group = document.createElement('div');
      var who = document.createElement('div');
      who.className = 'who';
      who.innerHTML = '<span>' + escapeHtml(name) + ' · ' + byFriend[name].length + '</span>';
      var share = document.createElement('button');
      share.type = 'button'; share.textContent = 'Share link with ' + name;
      var linkLine = document.createElement('div');
      linkLine.className = 'link';
      share.onclick = function () {
        share.disabled = true;
        postTo('/review/friend-link', { friend: name }).then(function (j) {
          share.disabled = false;
          if (!j.count) { toast('Nothing to send — everything is answered'); return; }
          linkLine.innerHTML = 'Link for ' + escapeHtml(name) + ' (' + j.count + ' card' + (j.count === 1 ? '' : 's') + '): <a href="' + escapeHtml(j.url) + '" target="_blank" rel="noopener">open it</a> · long-press to copy';
          // The link goes on the clipboard, then Messages opens with it
          // typed — the owner picks the person there.
          var copied = navigator.clipboard ? navigator.clipboard.writeText(j.url).then(function () { return true; }, function () { return false; }) : Promise.resolve(false);
          copied.then(function (ok) {
            toast((ok ? 'Copied — ' : '') + 'opening Messages for ' + name);
            if (j.smsLink) location.href = j.smsLink;
          });
        }).catch(function (e) { share.disabled = false; toast('Could not build the link: ' + e.message); });
      };
      who.appendChild(share);
      group.appendChild(who);
      var ul = document.createElement('ul');
      byFriend[name].forEach(function (c) {
        var li = document.createElement('li');
        var night = c.key && c.key.split('|').length === 4 ? ' · ' + escapeHtml(dayOf(c.key)) : '';
        var q = (c.asked || []).filter(function (a) { return a.friend === name && a.question; }).map(function (a) { return a.question; })[0] || '';
        li.innerHTML = '<span class="v">🙋</span><div class="t"><div>' + escapeHtml(titleOf(c)) + ' <span class="r">' + escapeHtml(c.kind) + night + '</span></div>' + (q ? '<div class="r">' + escapeHtml(q) + '</div>' : '') + '</div>';
        var back = document.createElement('button');
        back.type = 'button'; back.textContent = 'Bring back';
        back.onclick = function () {
          postTo('/review/ask', { verdict: 'clear', key: c.key, friend: name }).then(function () {
            c.asked = (c.asked || []).filter(function (a) { return a.friend !== name; });
            if (!(c.asked || []).length) friends = friends.filter(function (f) { return f.key !== c.key; });
            if (!awaitingFriend(c) && !queue.some(function (q) { return q.key === c.key; }) && deck.cards.some(function (d) { return d.key === c.key; })) queue.unshift(c);
            render();
          }).catch(function (e) { toast('Could not take it back: ' + e.message); });
        };
        li.appendChild(back);
        ul.appendChild(li);
      });
      group.appendChild(ul);
      group.appendChild(linkLine);
      box.appendChild(group);
    });
    var reply = document.createElement('div');
    reply.className = 'reply';
    reply.innerHTML = '<input type="text" id="friend-reply" placeholder="Paste the link they sent back" autocapitalize="none" autocorrect="off"><button type="button" id="friend-reply-go">Add their answers</button>';
    box.appendChild(reply);
    document.getElementById('friend-reply-go').onclick = function () {
      var text = document.getElementById('friend-reply').value.trim();
      if (!text) return;
      postTo('/review/advice', { text: text }).then(function (j) {
        toast((j.friend || 'Your friend') + ' answered ' + j.recorded.length + (j.recorded.length === 1 ? ' card' : ' cards') + (j.unknown ? ' (' + j.unknown + ' unknown)' : ''));
        setTimeout(function () { location.reload(); }, 900);
      }).catch(function (e) { toast(e.message); });
    };
  }
  document.getElementById('sheet-cancel').onclick = closeSheet;
  function answerSheet(mode) {
    if (!pending) return closeSheet();
    var tags = Array.prototype.map.call(sheetTags.querySelectorAll('.chip.on'), function (el) { return el.getAttribute('data-tag'); });
    var text = document.getElementById('sheet-text').value.trim();
    var card = pending;
    // Kept for what it is: the verdict store gets a tagged verdict + the tags, and
    // the card is approved under its own key so Execute writes it. One
    // gesture, both stores — the same shape as a bear swipe on a dropped card.
    if (mode === 'tagged' || mode === 'bear-tags') {
      var eventTags = Array.prototype.map.call(document.querySelectorAll('#sheet-event-tags .chip.on'), function (el) { return el.getAttribute('data-tag'); });
      if (mode === 'tagged' && eventTags.length === 0) { toast('Tap at least one tag first'); return; }
      sheet.classList.remove('open'); fitSheet(); pending = null;
      decide(card, 'approve', { tags: [], text: text, mode: mode, eventTags: eventTags }, 'gone-right');
      toast(mode === 'bear-tags'
        ? 'Bear' + (eventTags.length ? ' — ' + eventTags.join(', ') : ', no tags of yours') + '. Every night of this party; the next run writes it.'
        : 'Kept — ' + eventTags.join(', ') + '. Final for every night of this party; the next run writes the tags.');
      return;
    }
    sheet.classList.remove('open'); fitSheet(); pending = null;
    // "Not bear" rides as the tag every reader already understands (the
    // phone, older decisions, the bear verdict); the other two as a mode.
    // A removal card's sheet has one answer: "keep" (reached by its right swipe).
    if (!card.bulk && (card.cards[0].kind === 'gone' || (isManual(card.cards[0]) && !(isParty(card.cards[0]) && mode === 'not-bear')))) mode = 'keep';
    var reason = mode === 'not-bear' ? { tags: ['not bear'], text: text } : { tags: tags, text: text, mode: mode };
    // A bulk answer: every item of the set gets this reason.
    if (card.bulk) {
      card.bulk.forEach(function (item) {
        if (item.cards[0].kind === 'dropped' || isConflict(item.cards[0])) { decide(item, 'reject', mode === 'not-bear' || isConflict(item.cards[0]) ? null : reason, 'gone-left'); return; }
        decide(item, 'reject', reason, 'gone-left');
      });
      toast('Decided ' + card.bulk.length + ' — ' + (mode === 'fix' ? 'waiting on a fix' : mode === 'never' ? 'not an event' : 'not bear'));
      return;
    }
    // On a not-bear card, "not bear" is the plain confirmation it always was.
    if (card.cards[0].kind === 'dropped') { decide(card, 'reject', mode === 'not-bear' ? null : reason, 'gone-left'); return; }
    // A conflict card's every left answer is the same one: not bear.
    if (isConflict(card.cards[0])) { decide(card, 'reject', null, 'gone-left'); return; }
    decide(card, 'reject', reason, isRemoval(card.cards[0]) ? 'gone-right' : 'gone-left');
    if (!card.bulk && isParty(card.cards[0]) && mode === 'not-bear') { toast('Not bear — hidden from the site, nothing deleted'); return; }
    toast(mode === 'keep' ? 'Kept on the calendar' : mode === 'fix' ? 'Waiting on a fix — it comes back when the card changes' : mode === 'never' ? 'Not an event — final' : 'Not bear — final');
  }
  document.getElementById('sheet-fix').onclick = function () { answerSheet('fix'); };
  document.getElementById('sheet-notbear').onclick = function () { answerSheet('not-bear'); };
  document.getElementById('sheet-tagged').onclick = function () { answerSheet('tagged'); };
  document.getElementById('sheet-bear-tags').onclick = function () { answerSheet('bear-tags'); };
  document.getElementById('sheet-never').onclick = function () { answerSheet('never'); };
  function notBearTop() {
    var c = topItem(); if (!c) return;
    if (c.cards[0].kind === 'dropped' || isConflict(c.cards[0]) || isChoose(c.cards[0]) || isNotice(c.cards[0])) { decide(c, 'reject', null, 'gone-left'); return; }
    if (isRemoval(c.cards[0])) { takeOff(c); return; }
    if (c.cards[0].kind === 'bar' || isManual(c.cards[0])) { pending = c; openSheet(c); return; }
    decide(c, 'reject', { tags: ['not bear'], text: '' }, 'gone-left');
    toast('Not bear — final');
  }
  document.getElementById('btn-notbear').onclick = notBearTop;

  // Drag — touch + mouse (iOS Safari delivers pointer events but starts
  // its own scroll first, so horizontal swipes died as pointercancel).
  // Vertical intent scrolls the card body natively (touch-action: pan-y);
  // horizontal intent is claimed with preventDefault on a non-passive
  // touchmove. A touch that never moved is a tap: flyer → lightbox,
  // description → expand.
  function attachDrag(el, card) {
    var startX = 0, startY = 0, dx = 0, dy = 0, active = false, moved = false, lockedH = false, lockedV = false;
    // PULL DOWN = ask a friend (owner, 2026-10-03: "one swipe option, get
    // creative, but don't do right"). Only from a card scrolled to its top
    // — there a downward pull has nothing to scroll, so it is free; a card
    // scrolled down scrolls back up as before, and up always scrolls.
    var lockedD = false, atTop = false;
    var conflict = isConflict(card.cards[0]);
    var removal = isRemoval(card.cards[0]);
    var notice = isNotice(card.cards[0]);
    var okStamp = el.querySelector('.stamp.ok'), noStamp = el.querySelector('.stamp.no'), askStamp = el.querySelector('.stamp.ask');
    var frame = null;
    // A left swipe has three directions: UP-left = not bear (done, no
    // sheet), DOWN-left = needs a fix (the sheet opens on that answer), and
    // level = the sheet as before. The angle has to be deliberate — a level
    // swipe always wobbles a little — and the stamp names the answer while
    // the finger is still down, so nothing is a surprise on release.
    function leftZone() {
      if (dx >= 0) return '';
      var reach = Math.abs(dx);
      if (dy < -50 && -dy > reach * 0.35) return 'notbear';
      if (dy > 30 && dy > reach * 0.2) return 'fix';
      return 'ask';
    }
    function paint() {
      frame = null;
      if (lockedD) {
        var pull = Math.max(0, dy);
        el.style.transform = 'translate3d(0,' + Math.min(pull * 0.6, 150) + 'px,0) scale(' + (1 - Math.min(pull, 300) / 2500) + ')';
        if (askStamp) askStamp.style.opacity = Math.max(0, Math.min(1, pull / 120));
        return;
      }
      // Leftwards the card follows the finger's height, so the diagonal reads.
      el.style.transform = 'translate3d(' + dx + 'px,' + (dy * (dx < 0 ? 0.7 : 0.3)) + 'px,0) rotate(' + (dx / 18) + 'deg)';
      if (okStamp) okStamp.style.opacity = Math.max(0, Math.min(1, dx / 90));
      if (noStamp) {
        noStamp.style.opacity = Math.max(0, Math.min(1, -dx / 90));
        var zone = leftZone();
        // A conflict card has one left answer, whatever the angle; a
        // notice card's left is "seen", like its right.
        var label = notice ? 'SEEN' : removal ? 'TAKE IT OFF' : conflict ? 'NOT BEAR' : zone === 'notbear' ? 'NOT BEAR' : zone === 'fix' ? 'NEEDS FIX' : 'NOT YET';
        if (noStamp.textContent !== label) noStamp.textContent = label;
      }
    }
    function reset() {
      if (frame) { cancelAnimationFrame(frame); frame = null; }
      el.style.transform = '';
      el.removeAttribute('data-dx'); el.removeAttribute('data-dy');
      if (okStamp) okStamp.style.opacity = 0;
      if (noStamp) noStamp.style.opacity = 0;
      if (askStamp) askStamp.style.opacity = 0;
    }
    // A FINGER may start a swipe anywhere on the card, links included: the
    // route line, the chips and the change rows are links, and with the
    // card scrolled to its change table 14% of it (up to 24%) was a place
    // where a swipe simply did nothing (2026-09-29, 27 cards). A touch
    // that does not move is still the browser's own tap on that link; one
    // that travels far enough to decide never becomes a click. A MOUSE
    // keeps the old rule — a press on a link is the start of a click or of
    // the browser's link drag, and the card follows the pointer, so the
    // release would land on the same link.
    function begin(x, y, target, finger) {
      var skip = finger ? 'select, textarea, input' : 'a, button, select, textarea, input, summary';
      if (target && target.closest && target.closest(skip)) return false;
      active = true; moved = false; lockedH = false; lockedV = false; lockedD = false;
      var body = el.querySelector('.card-body');
      atTop = !body || body.scrollTop <= 0;
      startX = x; startY = y; dx = 0; dy = 0;
      el.classList.add('dragging');
      return true;
    }
    function move(x, y, e) {
      if (!active) return;
      dx = x - startX; dy = y - startY;
      if (!lockedH && !lockedV && !lockedD && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) {
        if (Math.abs(dx) > Math.abs(dy)) lockedH = true;
        else if (dy > 0 && atTop && Math.abs(dy) > Math.abs(dx) * 1.5) lockedD = true;
        else lockedV = true;
      }
      if (lockedD) {
        moved = true;
        if (e && e.cancelable) e.preventDefault();
        if (!frame) frame = requestAnimationFrame(paint);
        return;
      }
      if (!lockedH) return;
      moved = true;
      if (e && e.cancelable) e.preventDefault();
      el.setAttribute('data-dx', String(dx)); el.setAttribute('data-dy', String(dy));
      if (!frame) frame = requestAnimationFrame(paint);
    }
    function tap(target) {
      if (!target || !target.closest) return;
      if (target.closest('a, button, summary')) return; // the browser's own tap
      if (target.closest('.thumb')) { openFlyer(target.closest('.thumb')); return; }
      var desc = target.closest('.desc, .desc-more');
      if (desc) { toggleDesc(el.querySelector('.desc')); }
    }
    function end(target, cancelled) {
      if (!active) return;
      active = false;
      if (frame) { cancelAnimationFrame(frame); frame = null; paint(); }
      if (lockedD) {
        el.classList.remove('dragging'); reset();
        if (!cancelled && dy > 120) askTop();
        return;
      }
      if (!cancelled && lockedH && dx > 110) { approveTop(); return; }
      if (!cancelled && lockedH && dx < -110 && (conflict || removal)) { notBearTop(); return; }
      if (!cancelled && lockedH && dx < -110) {
        var zone = leftZone();
        if (zone === 'notbear') { notBearTop(); return; }
        el.classList.remove('dragging'); reset(); rejectTop(zone === 'fix'); return;
      }
      el.classList.remove('dragging');
      reset();
      if (!cancelled && !moved && !lockedV) tap(target);
    }
    // The same made-up mouse events (mousedown, mouseup) follow every
    // touch: handled as a second tap they toggled the description open and
    // shut again in one go. A mouse press right after a touch is not a mouse.
    el.addEventListener('touchstart', function (e) {
      var t = e.touches[0]; if (!t) return;
      lastTouchAt = Date.now();
      begin(t.clientX, t.clientY, e.target, true);
    }, { passive: true });
    el.addEventListener('touchmove', function (e) {
      var t = e.touches[0]; if (!t) return;
      move(t.clientX, t.clientY, e);
    }, { passive: false });
    el.addEventListener('touchend', function (e) { lastTouchAt = Date.now(); end(e.target, false); });
    el.addEventListener('touchcancel', function (e) { lastTouchAt = Date.now(); end(e.target, true); });
    el.addEventListener('mousedown', function (e) {
      if (e.button !== 0) return;
      if (Date.now() - lastTouchAt < 800) return;
      if (!begin(e.clientX, e.clientY, e.target, false)) return;
      var onMove = function (ev) { move(ev.clientX, ev.clientY, ev); };
      var onUp = function (ev) {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        end(ev.target, false);
      };
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });
  }

  document.getElementById('btn-approve').onclick = approveTop;
  document.getElementById('btn-reject').onclick = function () { rejectTop(false); };
  document.getElementById('btn-skip').onclick = skipTop;
  document.getElementById('btn-undo').onclick = undoLast;
  document.addEventListener('keydown', function (e) {
    var lightbox = document.getElementById('lightbox');
    if (lightbox.classList.contains('open')) { if (e.key === 'Escape') closeFlyer(); return; }
    if (sheet.classList.contains('open')) { if (e.key === 'Escape') closeSheet(); return; }
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT')) return;
    // The Low risk grid has no top card for a key to act on.
    if (filter === 'lowrisk') return;
    if (e.key === 'ArrowRight') { e.preventDefault(); approveTop(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); rejectTop(false); }
    else if (e.key === ' ' || e.key === 'ArrowDown') { e.preventDefault(); skipTop(); }
    else if (e.key === 'n' || e.key === 'N') { e.preventDefault(); notBearTop(); }
    else if (e.key === 'f' || e.key === 'F') { e.preventDefault(); askTop(); }
    else if (e.key === 'm' || e.key === 'M') { e.preventDefault(); maybeTop(); }
    else if (e.key === 'z' || e.key === 'Z') { undoLast(); }
  });

  window.copyRejections = function () {
    fetch('/review/rejections').then(function (r) { return r.text(); }).then(function (text) {
      if (!text.trim()) { toast('No rejections yet'); return; }
      function done(ok) { toast(ok ? 'Rejections copied' : 'Copy failed'); if (!ok) window.prompt('Copy manually:', text); }
      if (navigator.clipboard && window.isSecureContext) { navigator.clipboard.writeText(text).then(function () { done(true); }, function () { fallback(); }); return; }
      fallback();
      function fallback() {
        try { var area = document.createElement('textarea'); area.value = text; area.style.position = 'fixed'; area.style.left = '-9999px'; document.body.appendChild(area); area.select(); var ok = document.execCommand('copy'); document.body.removeChild(area); done(ok); } catch (error) { done(false); }
      }
    });
  };

  if (friendMode) {
    document.querySelector('#btn-approve .lb').textContent = 'Looks right';
    document.querySelector('#btn-reject .lb').textContent = 'Not right';
    // ONE send button: the phone's share sheet (Messages, WhatsApp,
    // Copy…) where there is one, else straight to Messages.
    document.getElementById('friend-sms').onclick = function (e) {
      if (!Object.keys(friendAnswers).length) { e.preventDefault(); toast('Swipe a card first'); return; }
      if (!navigator.share) return;
      e.preventDefault();
      navigator.share({ text: 'My answers 🐻', url: friendReplyLink() }).catch(function () {});
    };
    renderFriendSend();
  }
  render();
};
if (window.__reviewDeck.friendMode) window.__loadFriendDeck(); else window.__startDeck();
</script>
</body></html>`;
}

// ---------------------------------------------------------------------------
// Server internals (not exercised by unit tests; smoke-tested live)
// ---------------------------------------------------------------------------

// Scriptable global stubs — the same ~25-line harness the adapter unit tests
// use (scripts/adapters/scriptable-adapter.test.js). Installed ONCE in this
// parent process, and ONLY here: the pipeline always runs in a child process
// with clean globals, so the orchestrator's `typeof importModule` environment
// sniffing never sees these.
let scriptableAdapterModule = null;
function requireScriptableAdapterWithStubs() {
    if (scriptableAdapterModule) return scriptableAdapterModule;
    global.importModule = (name) => require(path.join(repoRoot, 'scripts', name));
    global.Calendar = { forEvents: async () => [] };
    global.Device = { isUsingDarkAppearance: () => false };
    const fileManagerStub = {
        documentsDirectory: () => path.join(os.tmpdir(), 'chunky-dad-server-render'),
        joinPath: (a, b) => `${a}/${b}`,
        fileExists: () => false,
        isDirectory: () => false,
        createDirectory: () => {},
        fileName: (filePath) => String(filePath).split('/').pop(),
        readString: () => null,
        writeString: () => {},
        downloadFileFromiCloud: async () => {}
    };
    global.FileManager = {
        iCloud: () => fileManagerStub,
        local: () => fileManagerStub
    };
    scriptableAdapterModule = require(path.join(repoRoot, 'scripts', 'adapters', 'scriptable-adapter'));
    return scriptableAdapterModule;
}

function loadEventSchema() {
    return require(path.join(repoRoot, 'scripts', 'event-schema')).EventSchema;
}

// Fresh parser list straight from the checked-in config (cache-busted so a
// config edit between runs shows up without restarting the server).
function loadParserEntries() {
    const configPath = path.join(repoRoot, 'scripts', 'scraper-input.js');
    delete require.cache[require.resolve(configPath)];
    return listParserNames(require(configPath));
}

function loadLatestRun() {
    try {
        const raw = fs.readFileSync(latestRunPath, 'utf8');
        return JSON.parse(raw);
    } catch (error) {
        return null;
    }
}

function findLatestLogPath() {
    try {
        const files = fs.readdirSync(serverDir)
            .filter((name) => /^run-.*\.log$/.test(name))
            .sort();
        if (files.length === 0) return null;
        return path.join(serverDir, files[files.length - 1]);
    } catch (error) {
        return null;
    }
}

function createServerState(options = {}) {
    return {
        // https origin the phone is told to fetch runs from (resolvePublicOrigin)
        publicOrigin: typeof options.publicOrigin === 'string' ? options.publicOrigin.trim().replace(/\/+$/, '') : '',
        lock: createRunLock(),
        icsRegistry: {}, // id → event, captured from the adapter per render
        icsBatchRegistry: {}, // id → { calendarName, events }, same capture
        lastRenderResults: null
    };
}

// Render the latest run through the real Scriptable results UI, then adapt
// the bridge for browsers. Also refreshes the server-side ICS registry so
// /ics/<id> ids always match the ids embedded in the served page.
async function renderLatestResults(state, saved) {
    const { ScriptableAdapter } = requireScriptableAdapterWithStubs();
    const results = saved.results || {};
    const cities = (results.config && results.config.cities) || {};
    const adapter = new ScriptableAdapter({ cities });
    // target: 'web' — desktop Safari has no WebView.loadHTML size cliff, so
    // this flow renders EVERY event on one page and sheds nothing. Paging and
    // the shed ladder exist only to survive that Scriptable-side limit; on
    // desktop they would just cost the owner review detail he can have free.
    const html = await adapter.generateRichHTML(results, { target: 'web' });
    const registries = {
        mapVerifyUrls: adapter._mapVerifyUrls || {},
        venueSnippets: typeof adapter.collectVenueEntrySnippets === 'function'
            ? adapter.collectVenueEntrySnippets(results)
            : {}
    };
    state.icsRegistry = adapter._icsExportEvents || {};
    state.icsBatchRegistry = adapter._icsBatchExports || {};
    state.lastRenderResults = results;
    let out = rewriteBridgeHtml(html, registries);
    out = injectHeaderBar(out, {
        savedAt: saved.savedAt || '',
        parserFilter: saved.parserFilter || '',
        calendarSnapshots: (saved.results && saved.results.publishedCalendarSnapshots) || null,
        reviewPending: countReviewPending()
    });
    return out;
}

// /ics/<id>: the per-render recurring-export registry first (ids embedded in
// the served page), then analyzedEvents[<id>] as a numeric fallback so every
// event in the latest run is exportable, recurring or not.
function lookupIcsEvent(state, id) {
    if (state.icsRegistry && state.icsRegistry[id]) {
        return state.icsRegistry[id];
    }
    const results = state.lastRenderResults || (loadLatestRun() || {}).results || {};
    const analyzed = Array.isArray(results.analyzedEvents) ? results.analyzedEvents : [];
    const index = /^\d+$/.test(id) ? Number(id) : -1;
    if (index >= 0 && index < analyzed.length) {
        return analyzed[index];
    }
    return null;
}

// Latest shared-dir run, or ?run=<id>. { sharedRoot, runs, run|null }.
function resolveReviewRun(query) {
    const sharedRoot = reviewQueue.resolveSharedRoot();
    const runs = reviewQueue.describeRunFiles(sharedRoot);
    const wanted = query && typeof query.run === 'string' && reviewQueue.RUN_ID_PATTERN.test(query.run.trim())
        ? query.run.trim()
        : null;
    const runId = wanted || reviewQueue.pickLatestRunId(sharedRoot);
    const run = runId ? reviewQueue.loadRun(sharedRoot, runId) : null;
    return { sharedRoot, runs, run };
}

// { deck, ctx } — ctx carries the adapter (maps URL builders, link labels,
// calendar names; the same stubbed adapter the results render uses) and the
// deck's SharedCore (distances, notes parsing) for the card renderers.
function buildReviewDeckForRun(sharedRoot, run, options = {}) {
    const store = reviewQueue.loadDecisions(reviewQueue.getDecisionsPath(sharedRoot));
    const bearVerdicts = reviewQueue.loadBearVerdicts(reviewQueue.getBearVerdictsPath(sharedRoot));
    const curatedBars = reviewQueue.loadCuratedBars(repoRoot);
    const core = reviewQueue.createDeckCore(run.payload, { curatedBars });
    const executions = reviewQueue.collectExecutions(sharedRoot);
    const cities = (run.payload && run.payload.config && run.payload.config.cities) || {};
    const phoneCalendars = reviewQueue.listPhoneCalendars(sharedRoot, cities);
    const writtenLedger = reviewQueue.loadWrittenLedger(sharedRoot);
    const friendAdvice = reviewQueue.loadFriendAdvice(reviewQueue.getFriendAdvicePath(sharedRoot));
    const publishedPictures = reviewQueue.loadPublishedPictures(sharedRoot).pictures;
    const manualCards = reviewQueue.loadManualCards(reviewQueue.getManualCardsPath(sharedRoot)).cards;
    // The shape report's two outside readers (tools/event-shape.js): the
    // flyer text the run already read (storage/ocr) and the owner's
    // low-risk switches and pulled-out cards (deck-settings.json).
    const flyerText = eventShape.getFlyerTextIndex(sharedRoot);
    const deckSettings = eventShape.loadDeckSettings(sharedRoot);
    // ...and a third: the local model's proofread of each undecided card.
    // A card it has not read is queued by the build and read right after,
    // in the background; the answer is on the card at the next view.
    const shapeReader = getShapeReader(run.payload);
    const deckOptions = { runId: run.runId, core, bearVerdicts, executions, writtenLedger, friendAdvice, publishedPictures, manualCards, flyerText, deckSettings, savedSeriesLookup: reviewQueue.createSavedSeriesLookup(sharedRoot, core), ...(shapeReader ? { shapeReader } : {}), ...(phoneCalendars ? { phoneCalendars } : {}) };
    let deck = reviewQueue.buildDeck(run.payload, store, deckOptions);
    if (shapeReader && shapeReader.pending() > 0) shapeReader.drain().catch((error) => console.log(`Shape reader: ${error.message}`));
    // Reading ahead (startServer's timer) stops here: nothing is stored,
    // nothing is published.
    if (options.readAhead) return { deck, ctx: null };
    // The deck closes its own loops (audit 2026-09-22): notes whose fix is
    // saved or whose night has passed are dropped from the store, and a
    // card that came back changed in exactly the fields a note named is
    // approved on the owner's behalf. Both are written here — the Mac is
    // the store's only writer — and the deck is rebuilt on the new store so
    // what renders is what was stored.
    const answered = Array.isArray(deck.answeredNoteKeys) ? deck.answeredNoteKeys : [];
    const autoApprovals = Array.isArray(deck.autoApprovals) ? deck.autoApprovals : [];
    if (answered.length > 0 || autoApprovals.length > 0) {
        let next = store;
        for (const key of answered) next = reviewQueue.clearDecision(next, key).store;
        for (const decision of autoApprovals) {
            // Two kinds of approval the deck makes itself: a fix that arrived
            // exactly as asked, and a low-risk card of a class the owner
            // switched on. The stored words say which.
            const lowRiskClass = decision.autoApproved && decision.autoApproved.lowRisk;
            const text = lowRiskClass
                ? eventShape.lowRiskAutoReasonText(lowRiskClass)
                : `auto: the fix you asked for arrived (${(decision.autoApproved.fields || []).join(', ')})`;
            next = reviewQueue.upsertDecision(next, reviewQueue.buildDecision({ key: decision.key, kind: decision.kind, verdict: 'approve', runId: run.runId, snapshot: decision.snapshot,
                reason: { tags: [], text, mode: '' } }));
        }
        const saved = reviewQueue.saveDecisions(reviewQueue.getDecisionsPath(sharedRoot), next);
        if (answered.length > 0) console.log(`Review: dropped ${answered.length} answered "needs a fix" note(s): ${answered.join(', ')}`);
        const fixArrived = autoApprovals.filter((d) => !(d.autoApproved && d.autoApproved.lowRisk));
        const lowRiskApproved = autoApprovals.filter((d) => d.autoApproved && d.autoApproved.lowRisk);
        if (fixArrived.length > 0) console.log(`Review: auto-approved ${fixArrived.length} card(s) whose fix arrived as asked: ${fixArrived.map((d) => d.key).join(', ')}`);
        if (lowRiskApproved.length > 0) console.log(`Review: approved ${lowRiskApproved.length} low-risk card(s) under the owner's switches: ${lowRiskApproved.map((d) => `${d.key} (${d.autoApproved.lowRisk})`).join(', ')}`);
        deck = reviewQueue.buildDeck(run.payload, saved, deckOptions);
    }
    // Inbox pictures: a push that failed at approve time is tried again
    // here, and a pending picture whose PR was merged gets its website
    // address — each at most once per 10 min.
    try {
        reviewQueue.publishApprovedPictures(reviewQueue.loadDecisions(reviewQueue.getDecisionsPath(sharedRoot)), { sharedRoot, repoRoot });
    } catch (error) {
        console.log(`Review: inbox picture retry failed: ${error.message}`);
    }
    deck.friends = reviewQueue.knownFriends(friendAdvice);
    deck.adviceBase = resolveAdvicePageBase();
    // The phone's road to this run that does not go through iCloud, and
    // what the phone last said (renderExecute shows both).
    deck.runUrl = buildRunUrl(options.publicOrigin, run.runId);
    deck.phoneNotes = readPhoneNotes(5);
    // The store as it is now (after everything this build wrote): the
    // execute link carries its stamp.
    deck.decisionStore = reviewQueue.decisionStoreStamp(reviewQueue.loadDecisions(reviewQueue.getDecisionsPath(sharedRoot)));
    noteSeriesWaiting(run.runId, deck.seriesSave);
    const { ScriptableAdapter } = requireScriptableAdapterWithStubs();
    return { deck, ctx: { adapter: new ScriptableAdapter({ cities }), core, seriesSaveMode: deck.seriesSave ? deck.seriesSave.mode : 'report' } };
}

// One log line when the set of approved series waiting for their Save
// changes (a deck is built on every page view; the list rarely moves).
let lastSeriesWaitingNote = '';
function noteSeriesWaiting(runId, seriesSave) {
    const waiting = seriesSave && Array.isArray(seriesSave.waiting) ? seriesSave.waiting : [];
    const note = `${runId}|${waiting.map((row) => row.key).join(',')}`;
    if (note === lastSeriesWaitingNote) return;
    lastSeriesWaitingNote = note;
    if (waiting.length === 0) return;
    console.log(`💾 SERIES SAVE: ${waiting.length} approved series not in the calendar (seriesWrites is "${seriesSave.mode}") — waiting on the deck with a Save button: ${waiting.map((row) => `"${row.title}" (${row.city}, approved ${String(row.approvedAt || '').slice(0, 10)})`).join(', ')}`);
}

// GET /ics/series/<runId>/<key>: the calendar file of ONE approved series
// card — the deck's Save button. Only a series the owner approved, that
// the run still lists as missing from the calendar, and that the calendar
// is not already seen to hold (a file import is an ADD: a second save is
// a second series). Returns { status, message } or { status: 200, built }.
function resolveSeriesSave(sharedRoot, runId, key, options = {}) {
    if (!reviewQueue.RUN_ID_PATTERN.test(String(runId || ''))) return { status: 404, message: 'No such run.' };
    const run = reviewQueue.loadRun(sharedRoot, runId);
    if (!run || !run.payload) return { status: 404, message: `Run ${runId} is not in the shared folder.` };
    const { SharedCore } = require(path.join(repoRoot, 'scripts', 'shared-core'));
    const core = options.core || reviewQueue.createDeckCore(run.payload, { curatedBars: reviewQueue.loadCuratedBars(repoRoot) });
    const analyzed = Array.isArray(run.payload.analyzedEvents) ? run.payload.analyzedEvents : [];
    let event = null;
    let proposal = null;
    for (const candidate of analyzed) {
        if (!candidate || candidate._seriesWrite !== true) continue;
        const built = core.buildOwnerReviewProposal(candidate);
        if (built && built.kind === 'series' && built.key === key) { event = candidate; proposal = built; break; }
    }
    if (!event) return { status: 404, message: 'That run offers no series card with this key — the next run may already have found the series in the calendar.' };
    const store = options.store || reviewQueue.loadDecisions(reviewQueue.getDecisionsPath(sharedRoot));
    const decision = SharedCore.findOwnerDecision(proposal, core.rekeyOwnerDecisions(Array.isArray(store.decisions) ? store.decisions : []));
    if (!decision || decision.verdict !== 'approve' || decision.key !== proposal.key) {
        return { status: 409, message: 'Approve the series card first — only an approved series is saved to the calendar.' };
    }
    const lookup = options.savedSeriesLookup || reviewQueue.createSavedSeriesLookup(sharedRoot, core);
    const saved = lookup(event, proposal);
    if (saved) {
        return { status: 409, message: `The calendar already holds "${saved.title || proposal.title}" (seen by: ${saved.via}). Saving the file again would add a second series.` };
    }
    const cities = (run.payload.config && run.payload.config.cities) || {};
    const built = reviewQueue.buildSeriesSaveIcs(event, proposal, cities, { now: options.now });
    if (!built) return { status: 500, message: 'The calendar file could not be built for that series.' };
    const calendarName = cities[proposal.city] && cities[proposal.city].calendar ? cities[proposal.city].calendar : proposal.city;
    console.log(`💾 SERIES SAVE: handed over "${proposal.title}" for ${calendarName} — ${proposal.recurrence}, first night ${built.startDate}, uid ${built.uid}`);
    return { status: 200, built, proposal };
}

// The deck's own card HTML for every card a friend has been asked about:
// from the newest run when the card is on it (its full display), else
// from the snapshot the ask kept. A picture still in the inbox is not on
// the website yet — its address is swapped for the published one or
// dropped (the card then shows no picture).
function renderFriendCardHtml(sharedRoot, store, friend) {
    const out = new Map();
    const name = String(friend || '').trim();
    const asks = (store.asks || []).filter((ask) => ask.friend === name);
    if (asks.length === 0) return out;
    let entries = new Map();
    let ctx = {};
    try {
        const { run } = resolveReviewRun({});
        if (run) {
            const built = buildReviewDeckForRun(sharedRoot, run);
            ctx = built.ctx;
            for (const entry of built.deck.cards.concat(built.deck.decided)) entries.set(entry.key, entry);
        }
    } catch (error) {
        console.log(`Review: friend cards from snapshots only (${error.message})`);
    }
    const published = reviewQueue.loadPublishedPictures(sharedRoot).pictures;
    for (const ask of asks) {
        const entry = entries.get(ask.key) || { kind: ask.kind || 'new', key: ask.key, proposal: ask.snapshot || {}, display: {} };
        let html = renderReviewCard({ ...entry, asked: [], advice: [], picture: null }, ctx);
        // The owner's bookkeeping stays home: the calendar-notes table.
        html = html.replace(/<details class="notes">[\s\S]*?<\/details>/g, '');
        html = html.replace(/src="\/inbox\/file\/([^"]+)"/g, (whole, name) => {
            let decoded = '';
            try { decoded = decodeURIComponent(name); } catch (_) { decoded = name; }
            const record = published[`https://inbox.chunky.dad/file/${encodeURIComponent(decoded)}`];
            return record && record.url ? `src="${escapeHtmlText(record.url)}"` : 'src=""';
        });
        out.set(ask.key, html);
    }
    return out;
}

// Where a friend's reply comes back to: this server, by the address the
// owner is using it at (the tailnet name on his phone), or
// CHUNKY_REVIEW_BASE. A localhost address is useless on anyone's phone,
// so then the reply falls back to the website page (paste it on the deck).
function resolveReplyBase(req) {
    const configured = String(process.env.CHUNKY_REVIEW_BASE || '').trim().replace(/[/]+$/, '');
    if (configured) return `${configured}/review/advice`;
    const host = String((req && req.headers && req.headers.host) || '').trim();
    if (!host || /^(localhost|127[.]|0[.]0[.]0[.]0|\[::1\])/i.test(host)) return '';
    return `http://${host}/review/advice`;
}

// The page a friend's reply link opens on the owner's phone: what was
// recorded, then the deck.
function renderAdviceLandingPage(message, ok = false) {
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Review · chunky.dad (on your Mac)</title>${ok ? '<meta http-equiv="refresh" content="2;url=/review">' : ''}
<link rel="icon" type="image/png" sizes="32x32" href="/favicons/favicon-32x32.png">
<link href="https://fonts.googleapis.com/css2?family=Poppins:wght@600;700&display=swap" rel="stylesheet">
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:radial-gradient(circle at top,#1b2033 0%,#0b0d13 45%,#07090f 100%);color:#f6f7ff;font:16px/1.45 -apple-system,system-ui,sans-serif;padding:24px;box-sizing:border-box;text-align:center}
img{width:72px;height:72px}h1{font:700 22px/1.2 Poppins,-apple-system,sans-serif;margin:14px 0 8px}a{display:inline-block;margin-top:8px;padding:10px 16px;border-radius:12px;font:600 14px Poppins,-apple-system,sans-serif;text-decoration:none;color:#1b1308;background:linear-gradient(135deg,#ffa24a,#ff7b2f)}</style></head>
<body><div><img src="/favicons/favicon-96x96.png" alt=""><h1>${ok ? '🙋 Got it' : 'Hmm'}</h1><p>${escapeHtmlText(message)}</p><p><a href="/review">Open the deck</a></p></div></body></html>`;
}

// Where the friend's page lives: the website, or (CHUNKY_ADVICE_BASE) a
// copy for testing — this server serves the same file at /advice/.
function resolveAdvicePageBase() {
    const raw = String(process.env.CHUNKY_ADVICE_BASE || '').trim();
    return raw || reviewQueue.ADVICE_PAGE_DEFAULT_BASE;
}

// Pending-card count for the header bar on /: cheap when the run is cached
// (readRunFile keys on mtime), and never fatal.
// Hosts with open audit findings, for the deck header. Never fails the deck.
function countSourceAuditOpen(sharedRoot) {
    try {
        const sourceAudit = require(path.join(__dirname, 'source-audit'));
        return sourceAudit.findingsQueue(sourceAudit.loadSourceAudit(sourceAudit.getSourceAuditPath(sharedRoot))).length;
    } catch (_) {
        return 0;
    }
}

function countReviewPending() {
    try {
        const { sharedRoot, run } = resolveReviewRun({});
        if (!run) return 0;
        return buildReviewDeckForRun(sharedRoot, run).deck.counts.pending;
    } catch (error) {
        return 0;
    }
}

// Transport compression. The results page of a full run is 23.7 MB of
// HTML and the deck 2.7 MB (run 20260929-091555), read on a phone over the
// tailnet; both are markup that repeats itself, so gzip takes them to
// 0.9 MB and 0.2 MB for ~55 ms of CPU. Only when the client asks for it
// (handleRequest notes the request's Accept-Encoding on the response), and
// never for a body too small to gain.
const GZIP_MIN_BYTES = 1024;
function requestAcceptsGzip(req) {
    const header = req && req.headers ? req.headers['accept-encoding'] : '';
    return /(^|[\s,])gzip(\s*;\s*q=(0\.\d*[1-9]\d*|1(\.0*)?))?\s*(,|$)/i.test(String(header || ''));
}

function sendBody(res, status, contentType, body) {
    const text = String(body == null ? '' : body);
    if (res && res.chunkyAcceptsGzip === true && Buffer.byteLength(text) >= GZIP_MIN_BYTES) {
        const packed = zlib.gzipSync(text);
        res.writeHead(status, { 'Content-Type': contentType, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding', 'Content-Length': packed.length });
        return res.end(packed);
    }
    res.writeHead(status, { 'Content-Type': contentType });
    return res.end(text);
}

function sendJson(res, status, value) {
    return sendBody(res, status, 'application/json; charset=utf-8', JSON.stringify(value));
}

function readRequestBody(req) {
    return new Promise((resolve) => {
        let body = '';
        req.on('data', (chunk) => {
            body += chunk;
            if (body.length > 1024 * 1024) req.destroy();
        });
        req.on('end', () => resolve(body));
        req.on('error', () => resolve(''));
    });
}

function sendHtml(res, status, html) {
    return sendBody(res, status, 'text/html; charset=utf-8', html);
}

function sendText(res, status, text) {
    return sendBody(res, status, 'text/plain; charset=utf-8', text);
}

// Spawn the pipeline child (RUN side of the run/render split). stdout+stderr
// stream into a timestamped log under ~/.chunky-dad-scraper/server/.
function startRun(state, parserName, extraEnv = {}) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const logPath = path.join(serverDir, `run-${stamp}.log`);
    const logStream = fs.createWriteStream(logPath);
    const child = spawn(process.execPath, [path.join(repoRoot, 'tools', 'run-once.js')], {
        cwd: repoRoot,
        env: {
            ...process.env,
            ...extraEnv,
            CHUNKY_RUN_PARSER: parserName || '',
            CHUNKY_RUN_OUT: latestRunPath
        },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    child.stdout.pipe(logStream);
    child.stderr.pipe(logStream, { end: false });
    child.on('close', (code) => {
        logStream.end(`\nrun-once exited with code ${code}\n`);
        console.log(`Run finished (exit ${code}) — log: ${logPath}`);
        state.lock.release();
    });
    child.on('error', (error) => {
        logStream.end(`\nrun-once spawn failed: ${error.message}\n`);
        state.lock.release();
    });
    return { child, logPath };
}

async function handleRequest(state, req, res) {
    const { pathname, query } = parseRequestUrl(req.url);
    res.chunkyAcceptsGzip = requestAcceptsGzip(req);

    if (pathname === '/' && req.method === 'GET') {
        const saved = loadLatestRun();
        if (!saved) {
            return sendHtml(res, 200, renderRunFormPage(loadParserEntries(), {
                hasRun: false,
                notice: state.lock.isActive() ? 'A run is currently in progress — refresh in a bit.' : ''
            }));
        }
        try {
            const html = await renderLatestResults(state, saved);
            return sendHtml(res, 200, html);
        } catch (error) {
            console.error(`Render failed: ${error.stack || error}`);
            return sendText(res, 500, `Render failed: ${error.message}`);
        }
    }

    // Browsers ask for it on every page; a 404 is a console error on each
    // load of the deck and the results page.
    if (pathname === '/favicon.ico') {
        res.writeHead(204, {});
        return res.end();
    }

    if (pathname === '/run-form' && req.method === 'GET') {
        return sendHtml(res, 200, renderRunFormPage(loadParserEntries(), {
            hasRun: Boolean(loadLatestRun()),
            notice: state.lock.isActive() ? 'A run is currently in progress.' : ''
        }));
    }

    if (pathname === '/run') {
        if (req.method === 'GET') {
            // Browser convenience: never trigger on GET, show a confirm form.
            return sendHtml(res, 200, renderConfirmRunPage(query.parser || ''));
        }
        if (req.method === 'POST') {
            const body = await readRequestBody(req);
            const bodyParams = parseRequestUrl(`?${body}`).query;
            const parserName = (query.parser || bodyParams.parser || '').trim();
            const acquired = state.lock.tryAcquire({ parser: parserName || '(all)' });
            if (!acquired) {
                return sendText(res, 409, `A run is already active (started ${state.lock.current().startedAt}). Try again when it finishes — watch /log.`);
            }
            const { logPath } = startRun(state, parserName);
            console.log(`Run started (parser: ${parserName || 'all enabled'}) — log: ${logPath}`);
            return sendHtml(res, 202, `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Run started</title></head>
<body style="font:15px -apple-system, sans-serif; max-width:640px; margin:40px auto; padding:0 16px;">
<h1>Run started</h1>
<p>Parser: ${escapeHtmlText(parserName || 'all enabled parsers')} (report-only).</p>
<p><a href="/log">Watch the log</a> · <a href="/">Results (reload when the run finishes)</a></p>
</body></html>`);
        }
    }

    if (pathname === '/log' && req.method === 'GET') {
        const logPath = findLatestLogPath();
        if (!logPath) {
            return sendText(res, 404, 'No run log yet.');
        }
        try {
            const text = fs.readFileSync(logPath, 'utf8');
            return sendText(res, 200, `# ${logPath} (last ${LOG_TAIL_LINES} lines)\n${tailLines(text)}`);
        } catch (error) {
            return sendText(res, 500, `Could not read log: ${error.message}`);
        }
    }

    if (pathname.startsWith('/ics-batch/') && req.method === 'GET') {
        const id = pathname.slice('/ics-batch/'.length);
        const batch = state.icsBatchRegistry ? state.icsBatchRegistry[id] : null;
        if (!batch) {
            return sendText(res, 404, `No batch with ICS id "${id}" in the latest render.`);
        }
        const results = state.lastRenderResults || (loadLatestRun() || {}).results || {};
        const cities = (results.config && results.config.cities) || {};
        const built = buildBatchIcs(batch, cities, loadEventSchema());
        if (!built) {
            return sendText(res, 500, 'Batch ICS build failed.');
        }
        res.writeHead(200, {
            'Content-Type': 'text/calendar; charset=utf-8',
            'Content-Disposition': `attachment; filename="${built.fileName}"`
        });
        return res.end(built.icsText);
    }

    if (pathname.startsWith('/ics/series/') && req.method === 'GET') {
        const rest = pathname.slice('/ics/series/'.length);
        const slash = rest.indexOf('/');
        let runId = '';
        let key = '';
        try {
            runId = decodeURIComponent(slash === -1 ? rest : rest.slice(0, slash));
            key = slash === -1 ? '' : decodeURIComponent(rest.slice(slash + 1));
        } catch (error) {
            return sendText(res, 400, 'That series address could not be read.');
        }
        const answer = resolveSeriesSave(reviewQueue.resolveSharedRoot(), runId, key);
        if (answer.status !== 200) return sendText(res, answer.status, answer.message);
        res.writeHead(200, {
            'Content-Type': 'text/calendar; charset=utf-8',
            'Content-Disposition': `attachment; filename="${answer.built.fileName}"`,
            'Cache-Control': 'no-store'
        });
        return res.end(answer.built.icsText);
    }

    if (pathname.startsWith('/ics/') && req.method === 'GET') {
        const id = pathname.slice('/ics/'.length);
        const event = lookupIcsEvent(state, id);
        if (!event) {
            return sendText(res, 404, `No event with ICS id "${id}" in the latest render.`);
        }
        const results = state.lastRenderResults || (loadLatestRun() || {}).results || {};
        const cities = (results.config && results.config.cities) || {};
        const built = buildEventIcs(event, cities, loadEventSchema());
        if (!built) {
            return sendText(res, 500, 'ICS build failed for that event.');
        }
        res.writeHead(200, {
            'Content-Type': 'text/calendar; charset=utf-8',
            'Content-Disposition': `attachment; filename="${built.fileName}"`
        });
        return res.end(built.icsText);
    }

    if (pathname === '/review' && req.method === 'GET') {
        const { sharedRoot, runs, run } = resolveReviewRun(query);
        if (!run) {
            return sendHtml(res, 200, renderReviewEmptyPage(
                runs.length === 0
                    ? 'No saved runs in the shared dir yet — the daily Mac run (or a phone run) puts one in runs/.'
                    : 'That run could not be read (still syncing from iCloud, or not a run id).',
                { sharedRoot, runStaleBanner: runStalenessBannerFor(sharedRoot) }
            ));
        }
        try {
            const { deck, ctx } = buildReviewDeckForRun(sharedRoot, run, { publicOrigin: state.publicOrigin });
            return sendHtml(res, 200, renderReviewPage(deck, { runStaleBanner: runStalenessBannerFor(sharedRoot), runs, scriptName: resolveReviewScriptName(), ctx, phoneCalendarListCapturedAt: reviewQueue.getPhoneCalendarListCapturedAt(sharedRoot), sourceAuditOpen: countSourceAuditOpen(sharedRoot) }));
        } catch (error) {
            console.error(`Review render failed: ${error.stack || error}`);
            return sendText(res, 500, `Review render failed: ${error.message}`);
        }
    }

    // The run file itself, for the phone: iCloud delivered the Mac's run to
    // the phone late twice on 2026-10-29 ("Could not load saved run"), so the
    // deck's execute link also names this copy (runUrl) and the phone fetches
    // it over the tailnet when its own iCloud folder lacks the file.
    const runFileMatch = /^\/review\/run\/(\d{8}-\d{6})\.json$/.exec(pathname);
    if (runFileMatch && req.method === 'GET') {
        const runPath = path.join(reviewQueue.resolveSharedRoot(), 'runs', `${runFileMatch[1]}.json`);
        let stat = null;
        try { stat = fs.statSync(runPath); } catch (_) { stat = null; }
        if (!stat || !stat.isFile()) return sendJson(res, 404, { ok: false, error: 'no such run' });
        let body;
        try { body = fs.readFileSync(runPath); } catch (error) { return sendJson(res, 500, { ok: false, error: error.message }); }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
        return res.end(body);
    }

    // The phone reports back (display-saved-run.js postPhoneNote): the
    // execute it finished, the alert it showed. Appended locally, shown on
    // the deck under the execute button.
    if (pathname === '/review/phone-note' && req.method === 'POST') {
        const raw = await readRequestBody(req);
        if (typeof raw === 'string' && Buffer.byteLength(raw) > PHONE_NOTE_MAX_BYTES) return sendJson(res, 413, { ok: false, error: 'note too large' });
        let body;
        try { body = JSON.parse(raw || '{}'); } catch (_) { return sendJson(res, 400, { ok: false, error: 'body must be JSON' }); }
        try {
            const note = appendPhoneNote(body);
            if (!note) return sendJson(res, 400, { ok: false, error: 'a note needs a title or a message' });
            console.log(`Phone: ${note.title}${note.runId ? ` (run ${note.runId})` : ''}${note.summary ? ` ${JSON.stringify(note.summary).slice(0, 200)}` : note.message ? ` — ${note.message.slice(0, 200)}` : ''}`);
            return sendJson(res, 200, { ok: true });
        } catch (error) {
            return sendJson(res, 500, { ok: false, error: error.message });
        }
    }
    if (pathname === '/review/phone-notes.json' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, notes: readPhoneNotes(20) });
    }

    if (pathname === '/review/deck.json' && req.method === 'GET') {
        const { sharedRoot, run } = resolveReviewRun(query);
        if (!run) return sendJson(res, 404, { ok: false, error: 'no run' });
        try {
            const { deck } = buildReviewDeckForRun(sharedRoot, run, { publicOrigin: state.publicOrigin });
            return sendJson(res, 200, { ok: true, ...deck });
        } catch (error) {
            return sendJson(res, 500, { ok: false, error: error.message });
        }
    }

    // The shape report of every card on the deck (tools/event-shape.js):
    // one row per card with its failed checks in words, and the totals.
    if (pathname === '/review/shape.json' && req.method === 'GET') {
        const { sharedRoot, run } = resolveReviewRun(query);
        if (!run) return sendJson(res, 404, { ok: false, error: 'no run' });
        try {
            const { deck } = buildReviewDeckForRun(sharedRoot, run, { publicOrigin: state.publicOrigin });
            return sendJson(res, 200, { ok: true, ...eventShape.buildShapeReport(deck) });
        } catch (error) {
            return sendJson(res, 500, { ok: false, error: error.message });
        }
    }

    // The Low risk tab's three taps: a class switched on or off
    // ({ auto: { <class>: bool } }), a card pulled out to the stack
    // ({ hold: key }) and put back ({ release: key }). Written to
    // <sharedRoot>/deck-settings.json; the next deck build reads it.
    if (pathname === '/review/low-risk' && req.method === 'POST') {
        const raw = await readRequestBody(req);
        let body;
        try {
            body = JSON.parse(raw || '{}');
        } catch (error) {
            return sendJson(res, 400, { ok: false, error: 'body must be JSON' });
        }
        const sharedRoot = reviewQueue.resolveSharedRoot();
        let next;
        try {
            next = eventShape.applyDeckSettingsChange(eventShape.loadDeckSettings(sharedRoot), body);
        } catch (error) {
            return sendJson(res, 400, { ok: false, error: error.message });
        }
        try {
            const saved = eventShape.saveDeckSettings(sharedRoot, next);
            const switchedOn = Object.keys(saved.auto).filter((cls) => saved.auto[cls]);
            console.log(`Review: low-risk settings saved — approved for the owner: ${switchedOn.length ? switchedOn.join(', ') : 'nothing'}; ${Object.keys(saved.held).length} card(s) pulled out`);
            return sendJson(res, 200, { ok: true, auto: saved.auto, held: Object.keys(saved.held).length });
        } catch (error) {
            return sendJson(res, 500, { ok: false, error: error.message });
        }
    }

    if (pathname === '/review/decide' && req.method === 'POST') {
        const raw = await readRequestBody(req);
        let body;
        try {
            body = JSON.parse(raw || '{}');
        } catch (error) {
            return sendJson(res, 400, { ok: false, error: 'body must be JSON' });
        }
        const sharedRoot = reviewQueue.resolveSharedRoot();
        const decisionsPath = reviewQueue.getDecisionsPath(sharedRoot);
        try {
            let store = reviewQueue.loadDecisions(decisionsPath);
            if (body && body.verdict === 'clear') {
                const key = typeof body.key === 'string' ? body.key.trim() : '';
                if (!key) return sendJson(res, 400, { ok: false, error: 'clear needs a key' });
                // The undo of a swipe that overwrote an earlier decision
                // puts that decision back (reviewQueue.restoreDecision).
                const restored = body.restore ? reviewQueue.restoreDecision(store, key, body.restore) : { restored: false };
                if (restored.restored) {
                    store = reviewQueue.saveDecisions(decisionsPath, restored.store);
                    console.log(`Review: undone ${key} — the ${body.restore.verdict} of ${String(body.restore.stampedAt || '').slice(0, 10) || 'earlier'} is back`);
                    return sendJson(res, 200, { ok: true, removed: true, restored: true, decisions: store.decisions.length, store: reviewQueue.decisionStoreStamp(store) });
                }
                const cleared = reviewQueue.clearDecision(store, key);
                store = reviewQueue.saveDecisions(decisionsPath, cleared.store);
                console.log(`Review: cleared decision ${key}${cleared.removed ? '' : ' (was not stored)'}`);
                return sendJson(res, 200, { ok: true, removed: cleared.removed, restored: false, decisions: store.decisions.length, store: reviewQueue.decisionStoreStamp(store) });
            }
            const decision = reviewQueue.buildDecision(body);
            const replaced = store.decisions.find((entry) => entry.key === decision.key) || null;
            let withMirror = reviewQueue.upsertDecision(store, decision);
            // A calendar twin kept with "keep the other one instead": the
            // mirror (the copy the card would have kept) is approved for
            // removal under its own key, so the phone removes THAT one. The
            // deck sends the mirror's key and snapshot with the keep.
            let mirror = null;
            if (decision.kind === 'gone' && decision.verdict === 'reject' && body && body.mirror && typeof body.mirror === 'object'
                && decision.reason && Array.isArray(decision.reason.tags) && decision.reason.tags.includes('keep the other one instead')) {
                mirror = reviewQueue.buildDecision({ key: body.mirror.key, kind: 'gone', verdict: 'approve', snapshot: body.mirror.snapshot || null, reason: null });
                withMirror = reviewQueue.upsertDecision(withMirror, mirror);
                console.log(`Review: approve gone ${mirror.key} — the other copy of a calendar twin, removed instead of ${decision.key}`);
            }
            store = reviewQueue.saveDecisions(decisionsPath, withMirror);
            console.log(`Review: ${decision.verdict} ${decision.kind} ${decision.key}${decision.reason ? ` — ${[decision.reason.tags.join(', '), decision.reason.text].filter(Boolean).join(' / ')}` : ''}`);
            // An approved card whose picture lives in the inbox: push the
            // picture to the pictures PR now; once merged, the phone writes
            // the event with its website address.
            let picture = null;
            if (decision.verdict === 'approve' && decision.snapshot && reviewQueue.isSharedInboxAddress(decision.snapshot.image)) {
                try {
                    picture = reviewQueue.publishSharedPicture({ sharedRoot, repoRoot, address: decision.snapshot.image, title: decision.snapshot.title, startDate: decision.snapshot.startDate });
                    console.log(`Review: inbox picture for ${decision.key} → ${picture.url || (picture.pr && picture.pr.url) || 'pushed'}`);
                } catch (error) {
                    picture = { error: error.message };
                    console.log(`Review: inbox picture for ${decision.key} NOT published (${error.message}) — tried again at the next deck build`);
                }
            }
            return sendJson(res, 200, { ok: true, decision, replaced, decisions: store.decisions.length, store: reviewQueue.decisionStoreStamp(store), ...(mirror ? { mirror } : {}), ...(picture ? { picture } : {}) });
        } catch (error) {
            const status = /must be|needs a/.test(error.message) ? 400 : 500;
            return sendJson(res, status, { ok: false, error: error.message });
        }
    }

    // PHONE A FRIEND — the Mac is friend-advice.json's only writer.
    // Flag a card for a friend (verdict 'clear' takes it back).
    if (pathname === '/review/ask' && req.method === 'POST') {
        const raw = await readRequestBody(req);
        let body;
        try { body = JSON.parse(raw || '{}'); } catch (error) { return sendJson(res, 400, { ok: false, error: 'body must be JSON' }); }
        const sharedRoot = reviewQueue.resolveSharedRoot();
        const file = reviewQueue.getFriendAdvicePath(sharedRoot);
        try {
            let store = reviewQueue.loadFriendAdvice(file);
            if (body && body.verdict === 'clear') {
                const cleared = reviewQueue.clearFriendAsk(store, String(body.key || ''), body.friend);
                store = reviewQueue.saveFriendAdvice(file, cleared.store);
                console.log(`Review: took ${body.key} back from ${body.friend || 'every friend'}`);
                return sendJson(res, 200, { ok: true, removed: cleared.removed });
            }
            store = reviewQueue.saveFriendAdvice(file, reviewQueue.recordFriendAsk(store, body || {}));
            console.log(`Review: asked ${body.friend} about ${body.key}`);
            return sendJson(res, 200, { ok: true, asks: store.asks.length, friends: reviewQueue.knownFriends(store) });
        } catch (error) {
            return sendJson(res, /needs a/.test(error.message) ? 400 : 500, { ok: false, error: error.message });
        }
    }

    // One link for everything a friend was asked and has not answered.
    if (pathname === '/review/friend-link' && req.method === 'POST') {
        const raw = await readRequestBody(req);
        let body;
        try { body = JSON.parse(raw || '{}'); } catch (error) { return sendJson(res, 400, { ok: false, error: 'body must be JSON' }); }
        const sharedRoot = reviewQueue.resolveSharedRoot();
        const file = reviewQueue.getFriendAdvicePath(sharedRoot);
        try {
            const store = reviewQueue.loadFriendAdvice(file);
            const htmlByKey = renderFriendCardHtml(sharedRoot, store, body && body.friend);
            const built = reviewQueue.buildFriendLink(store, { friend: body && body.friend, question: body && body.question, base: resolveAdvicePageBase(), htmlByKey, back: resolveReplyBase(req) });
            if (built.count > 0) reviewQueue.saveFriendAdvice(file, built.store);
            console.log(`Review: link for ${body.friend} — ${built.count} card(s), ${built.url.length} chars${built.left ? `, ${built.left} wait for the next link` : ''}`);
            // Messages opens with the link typed; the owner picks whom it
            // goes to. No numbers are kept anywhere (owner: "too risky").
            const smsLink = `sms:&body=${encodeURIComponent(`A few events to check 🐻 ${built.url}`)}`;
            return sendJson(res, 200, { ok: true, url: built.url, count: built.count, left: built.left, exportId: built.exportId, smsLink });
        } catch (error) {
            return sendJson(res, /needs a/.test(error.message) ? 400 : 500, { ok: false, error: error.message });
        }
    }

    // ONE TAP FROM THE FRIEND'S MESSAGE (owner, 2026-10-03: "something
    // that connects back to my computer with one click"). The friend's
    // "Send back" sends this server's own address with the answers in
    // ?r=r2.<code>; opening it records them (recordFriendReply replaces a
    // friend's row per card, so a second tap changes nothing) and opens
    // the deck.
    if (pathname === '/review/advice' && req.method === 'GET') {
        const reply = reviewQueue.parseFriendReply(String(query.r || ''));
        if (!reply) return sendHtml(res, 400, renderAdviceLandingPage('That link did not carry a reply — ask for it again, or paste it under Friends on the deck.'));
        const sharedRoot = reviewQueue.resolveSharedRoot();
        const file = reviewQueue.getFriendAdvicePath(sharedRoot);
        const result = reviewQueue.recordFriendReply(reviewQueue.loadFriendAdvice(file), reply);
        reviewQueue.saveFriendAdvice(file, result.store);
        console.log(`Review: ${reply.friend || 'a friend'} answered ${result.recorded.length} card(s) by link${result.unknown ? `, ${result.unknown} unknown` : ''}`);
        const who = reply.friend || 'Your friend';
        return sendHtml(res, 200, renderAdviceLandingPage(result.recorded.length
            ? `${who} answered ${result.recorded.length} card${result.recorded.length === 1 ? '' : 's'} — their answers are on the cards.`
            : `${who}'s link had nothing new${result.unknown ? ' (it answers a link the deck no longer knows)' : ''}.`, true));
    }

    // The site's own icons (and the deck's home-screen icon), read-only.
    // The deck's worker and outbox (tools/review-sw.js, tools/review-outbox.js):
    // never cached by the browser, so a change takes on the next load.
    if ((pathname === '/review-sw.js' || pathname === '/review-outbox.js') && req.method === 'GET') {
        const body = fs.readFileSync(path.join(__dirname, pathname.slice(1)));
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-cache' });
        return res.end(body);
    }
    if (pathname.startsWith('/favicons/') && req.method === 'GET') {
        const name = pathname.slice('/favicons/'.length);
        if (!/^[A-Za-z0-9._-]+$/.test(name)) return sendText(res, 404, 'Not found');
        const file = path.join(repoRoot, 'favicons', name);
        if (!fs.existsSync(file)) return sendText(res, 404, 'Not found');
        const types = { png: 'image/png', ico: 'image/x-icon', webmanifest: 'application/manifest+json', svg: 'image/svg+xml' };
        const body = fs.readFileSync(file);
        res.writeHead(200, { 'Content-Type': types[(name.split('.').pop() || '').toLowerCase()] || 'application/octet-stream', 'Content-Length': body.length, 'Cache-Control': 'public, max-age=86400' });
        return res.end(body);
    }

    // Add to Home Screen: the deck opens full-screen under its own icon.
    if (pathname === '/review/manifest.webmanifest' && req.method === 'GET') {
        return sendBody(res, 200, 'application/manifest+json', JSON.stringify({
            name: 'chunky.dad review', short_name: 'Review', start_url: '/review', scope: '/', display: 'standalone',
            background_color: '#151412', theme_color: '#151412',
            icons: [{ src: '/favicons/review-icon-180.png', sizes: '180x180', type: 'image/png' }, { src: '/favicons/review-icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' }]
        }));
    }

    // A friend's reply (the page's link back, or its hash) → advice rows.
    if (pathname === '/review/advice' && req.method === 'POST') {
        const raw = await readRequestBody(req);
        let body;
        try { body = JSON.parse(raw || '{}'); } catch (error) { return sendJson(res, 400, { ok: false, error: 'body must be JSON' }); }
        const reply = reviewQueue.parseFriendReply(body && body.text);
        if (!reply) return sendJson(res, 400, { ok: false, error: 'that is not a reply link from the friend page' });
        const sharedRoot = reviewQueue.resolveSharedRoot();
        const file = reviewQueue.getFriendAdvicePath(sharedRoot);
        try {
            const result = reviewQueue.recordFriendReply(reviewQueue.loadFriendAdvice(file), reply);
            reviewQueue.saveFriendAdvice(file, result.store);
            console.log(`Review: ${reply.friend || 'a friend'} answered ${result.recorded.length} card(s)${result.unknown ? `, ${result.unknown} unknown` : ''}`);
            return sendJson(res, 200, { ok: true, friend: reply.friend, recorded: result.recorded, unknown: result.unknown });
        } catch (error) {
            return sendJson(res, 500, { ok: false, error: error.message });
        }
    }

    // The friend's page itself, for links built against this server
    // (CHUNKY_ADVICE_BASE) — the same file the website serves at /advice/.
    if ((pathname === '/phone-a-friend/' || pathname === '/phone-a-friend' || pathname === '/phone-a-friend/index.html' || pathname === '/advice/' || pathname === '/advice' || pathname === '/advice/index.html') && req.method === 'GET') {
        return sendHtml(res, 200, renderFriendPage());
    }

    // 🐻 / 🚫 from the deck: the phone's own verdict store, same identity
    // and entry shape as a results-sheet tap.
    if (pathname === '/review/bear' && req.method === 'POST') {
        const raw = await readRequestBody(req);
        let body;
        try {
            body = JSON.parse(raw || '{}');
        } catch (error) {
            return sendJson(res, 400, { ok: false, error: 'body must be JSON' });
        }
        const verdict = body && (body.verdict === 'bear' || body.verdict === 'tagged' || body.verdict === 'not_bear' || body.verdict === 'maybe' || body.verdict === 'clear') ? body.verdict : null;
        if (!verdict) return sendJson(res, 400, { ok: false, error: 'verdict must be bear, tagged, not_bear, maybe or clear' });
        const verdictTags = Array.isArray(body.tags) ? body.tags : [];
        if (verdict === 'tagged' && verdictTags.length === 0) return sendJson(res, 400, { ok: false, error: 'a tagged verdict needs at least one tag' });
        const sharedRoot = reviewQueue.resolveSharedRoot();
        const verdictsPath = reviewQueue.getBearVerdictsPath(sharedRoot);
        try {
            const { SharedCore } = require(path.join(repoRoot, 'scripts', 'shared-core'));
            const { EventSchema } = require(path.join(repoRoot, 'scripts', 'event-schema'));
            const latest = resolveReviewRun({}).run;
            const cities = (latest && latest.payload && latest.payload.config && latest.payload.config.cities) || {};
            const core = new SharedCore(cities, { eventSchema: EventSchema });
            const current = reviewQueue.loadBearVerdicts(verdictsPath);
            if (verdict === 'clear') {
                // `restore` is the entry the swipe overwrote, or the whole
                // set a settle on a "you said both" card replaced; the
                // event names the spelling the settle was written under.
                const restored = body.restore ? reviewQueue.restoreBearVerdict(current, core, body.restore, body.event || null) : { restored: false };
                if (restored.restored) {
                    reviewQueue.saveBearVerdicts(verdictsPath, restored.verdicts);
                    const back = (Array.isArray(body.restore) ? body.restore : [body.restore])
                        .map((entry) => `the ${entry.verdict} verdict of ${String(entry.stampedAt || '').slice(0, 10) || 'earlier'} on "${entry.title}"`).join(' and ');
                    console.log(`Review: undone — ${back} ${Array.isArray(body.restore) && body.restore.length > 1 ? 'are' : 'is'} back`);
                    return sendJson(res, 200, { ok: true, removed: true, restored: true, verdicts: restored.verdicts.length });
                }
                const cleared = reviewQueue.clearBearVerdict(current, core, body.event || {});
                reviewQueue.saveBearVerdicts(verdictsPath, cleared.verdicts);
                const clearedTitles = Array.isArray(cleared.removedTitles) ? cleared.removedTitles : [];
                console.log(`Review: cleared bear verdict for "${(body.event && body.event.title) || '?'}"${cleared.removed ? (clearedTitles.length > 0 ? ` — removed ${clearedTitles.map((title) => `"${title}"`).join(', ')}` : '') : ' (none stored)'}`);
                return sendJson(res, 200, { ok: true, removed: cleared.removed, verdicts: cleared.verdicts.length });
            }
            const result = reviewQueue.upsertBearVerdict(current, core, body.event || {}, verdict, { tags: verdictTags });
            reviewQueue.saveBearVerdicts(verdictsPath, result.verdicts);
            const settled = Array.isArray(result.replacedAll) && result.replacedAll.length > 1
                ? ` — settles ${result.replacedAll.length} stored entries (${result.replacedAll.map((entry) => `${entry.verdict} "${entry.title}"`).join(', ')})`
                : '';
            const tagNote = Array.isArray(result.entry.tags) && result.entry.tags.length > 0 ? ` [${result.entry.tags.join(', ')}]` : '';
            console.log(`Review: ${verdict}${tagNote} — "${result.entry.title}" @ "${result.entry.venue || result.entry.city}"${settled}`);
            if (verdict === 'bear' || verdict === 'tagged') {
                const decisionsPath = reviewQueue.getDecisionsPath(sharedRoot);
                const cleared = reviewQueue.clearNotBearRejections(reviewQueue.loadDecisions(decisionsPath), core, body.event || {});
                if (cleared.removed.length > 0) {
                    reviewQueue.saveDecisions(decisionsPath, cleared.store);
                    console.log(`Review: bear verdict also cleared ${cleared.removed.length} "not bear" rejection(s): ${cleared.removed.join(', ')}`);
                }
            }
            return sendJson(res, 200, { ok: true, entry: result.entry, replaced: result.replaced || null, replacedAll: Array.isArray(result.replacedAll) ? result.replacedAll : [], verdicts: result.verdicts.length,
                store: reviewQueue.decisionStoreStamp(reviewQueue.loadDecisions(reviewQueue.getDecisionsPath(sharedRoot))) });
        } catch (error) {
            const status = /must be|no title identity/.test(error.message) ? 400 : 500;
            return sendJson(res, status, { ok: false, error: error.message });
        }
    }

    // Every title the verdict store holds both ways, run or no run (read
    // only; the deck's cards are the subset this run's events touch).
    if (pathname === '/review/verdict-conflicts.json' && req.method === 'GET') {
        const sharedRoot = reviewQueue.resolveSharedRoot();
        try {
            const { SharedCore } = require(path.join(repoRoot, 'scripts', 'shared-core'));
            const { EventSchema } = require(path.join(repoRoot, 'scripts', 'event-schema'));
            const latest = resolveReviewRun({}).run;
            const cities = (latest && latest.payload && latest.payload.config && latest.payload.config.cities) || {};
            const core = new SharedCore(cities, { eventSchema: EventSchema });
            const verdicts = reviewQueue.loadBearVerdicts(reviewQueue.getBearVerdictsPath(sharedRoot));
            const conflicts = reviewQueue.findBearVerdictStoreConflicts(verdicts, core);
            return sendJson(res, 200, { ok: true, entries: verdicts.length, count: conflicts.length, conflicts });
        } catch (error) {
            return sendJson(res, 500, { ok: false, error: error.message });
        }
    }

    // Metrics: the source ledger's verdicts and yield, read only.
    if ((pathname === '/metrics' || pathname === '/metrics.json') && req.method === 'GET') {
        const sharedRoot = reviewQueue.resolveSharedRoot();
        try {
            const loaded = reviewQueue.loadSourceHealth(sharedRoot) || { health: null, records: [] };
            const sortOf = (key, dir) => (query[key] ? { key: String(query[key]), direction: String(query[dir] || '') === 'desc' ? 'desc' : 'asc' } : null);
            if (pathname === '/metrics.json') {
                const MetricsSections = require(path.join(repoRoot, 'scripts', 'metrics-sections'));
                const health = loaded.health;
                return sendJson(res, 200, {
                    ok: true,
                    hosts: health ? health.hosts : 0,
                    troubled: health ? health.troubled : 0,
                    counts: health ? health.counts : {},
                    rows: health ? health.rows.map((row) => ({ host: row.host, verdict: row.verdict, flags: row.flags, since: row.since, sparse: row.sparse, flagged: row.flagged, extracted: row.latest.extracted, bear: row.latest.bear, upcoming: row.latest.upcoming, lostDays: row.lostDays, badges: row.quality && row.quality.badges ? row.quality.badges.map((badge) => badge.chip) : [] })) : [],
                    yield: MetricsSections.buildSourceYieldRows(loaded.records, { runs: 7 })
                });
            }
            let taggedDrops = null;
            try {
                const runId = reviewQueue.pickLatestRunId(sharedRoot);
                if (runId) taggedDrops = reviewQueue.summarizeTaggedDrops(reviewQueue.loadRun(sharedRoot, runId).payload);
            } catch (_) { taggedDrops = null; }
            return sendHtml(res, 200, renderMetricsPage(loaded, { runStaleBanner: runStalenessBannerFor(sharedRoot), sourceSort: sortOf('sort', 'dir'), yieldSort: sortOf('ysort', 'ydir'), taggedDrops }));
        } catch (error) {
            console.error(`Metrics render failed: ${error.stack || error}`);
            return sendText(res, 500, `Metrics render failed: ${error.message}`);
        }
    }

    // Source audit: the Mac's automated findings (read only) and the fix queue.
    if (pathname === '/review/source-audit' && req.method === 'GET') {
        const sourceAudit = require(path.join(__dirname, 'source-audit'));
        const sharedRoot = reviewQueue.resolveSharedRoot();
        try {
            return sendHtml(res, 200, renderSourceAuditPage(sourceAudit.loadSourceAudit(sourceAudit.getSourceAuditPath(sharedRoot))));
        } catch (error) {
            console.error(`Source audit render failed: ${error.stack || error}`);
            return sendText(res, 500, `Source audit render failed: ${error.message}`);
        }
    }

    if (pathname === '/review/source-audit.json' && req.method === 'GET') {
        const sourceAudit = require(path.join(__dirname, 'source-audit'));
        const sharedRoot = reviewQueue.resolveSharedRoot();
        const store = sourceAudit.loadSourceAudit(sourceAudit.getSourceAuditPath(sharedRoot));
        return sendJson(res, 200, { ok: true, updatedAt: store.updatedAt, queue: sourceAudit.findingsQueue(store), hosts: store.hosts, runs: store.runs });
    }

    // The decision store as it is now, read only. The phone takes it from
    // here at "Execute on phone" (ScriptableAdapter.loadOwnerDecisionsForExecute)
    // instead of waiting for iCloud to deliver owner-decisions.json — the
    // 2026-11-18 execute ran on a copy 72 decisions behind this one. Nothing
    // is written on this road: the Mac stays the store's only writer and
    // the phone the calendar's.
    if (pathname === '/review/decisions.json' && req.method === 'GET') {
        const sharedRoot = reviewQueue.resolveSharedRoot();
        return sendJson(res, 200, reviewQueue.loadDecisions(reviewQueue.getDecisionsPath(sharedRoot)));
    }

    if (pathname === '/review/rejections' && req.method === 'GET') {
        const sharedRoot = reviewQueue.resolveSharedRoot();
        const store = reviewQueue.loadDecisions(reviewQueue.getDecisionsPath(sharedRoot));
        return sendText(res, 200, reviewQueue.formatRejectionsText(store));
    }

    // A picture the owner dropped into the shared inbox (a flyer
    // screenshot): the deck shows it from here, since its pipeline address
    // (https://inbox.chunky.dad/file/<name>) resolves nowhere. Read-only;
    // one path segment, inside the inbox folder only.
    if (pathname.startsWith('/inbox/file/') && req.method === 'GET') {
        let name = '';
        try { name = decodeURIComponent(pathname.slice('/inbox/file/'.length)); } catch (_) { name = ''; }
        const found = name ? reviewQueue.readSharedInboxFile(reviewQueue.resolveSharedRoot(), name) : null;
        if (!found) return sendText(res, 404, 'No such file in the inbox');
        const types = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif', avif: 'image/avif', pdf: 'application/pdf', json: 'application/json; charset=utf-8', html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', txt: 'text/plain; charset=utf-8' };
        const extension = (name.match(/\.([a-z0-9]+)$/i) || ['', ''])[1].toLowerCase();
        res.writeHead(200, { 'Content-Type': types[extension] || 'application/octet-stream', 'Content-Length': found.buffer.length, 'Cache-Control': 'private, max-age=3600' });
        return res.end(found.buffer);
    }

    return sendText(res, 404, 'Not found. Endpoints: / /run /run-form /log /ics/<id> /ics/series/<run>/<key> /ics-batch/<id> /review /review/deck.json /review/decide /review/bear /review/verdict-conflicts.json /review/decisions.json /review/rejections /review/source-audit /review/source-audit.json /metrics /metrics.json /review/ask /review/friend-link /review/advice /advice/ /inbox/file/<name>');
}

function parsePortFromArgv(argv) {
    const args = Array.isArray(argv) ? argv : [];
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--port' && args[i + 1]) {
            const parsed = Number(args[i + 1]);
            if (Number.isFinite(parsed) && parsed > 0) return parsed;
        }
        const match = /^--port=(\d+)$/.exec(args[i]);
        if (match) return Number(match[1]);
    }
    return DEFAULT_PORT;
}

// The second reader reads ahead: a few seconds after start and every ten
// minutes, the newest run's undecided cards are looked up (which queues the
// unread ones) so the answers are on the cards when the deck is opened.
// A run already read ahead with nothing left to read costs one directory
// listing.
function readAheadShape() {
    try {
        const sharedRoot = reviewQueue.resolveSharedRoot();
        const runId = reviewQueue.pickLatestRunId(sharedRoot);
        if (!runId) return;
        if (runId === shapeReadAheadRunId && shapeReaderInstance && shapeReaderInstance.pending() === 0) return;
        const run = reviewQueue.loadRun(sharedRoot, runId);
        if (!run) return;
        buildReviewDeckForRun(sharedRoot, run, { readAhead: true });
        shapeReadAheadRunId = runId;
    } catch (error) {
        console.log(`Shape reader: could not read ahead (${error.message})`);
    }
}

function startServer(port = DEFAULT_PORT) {
    fs.mkdirSync(serverDir, { recursive: true });
    shapeReaderEnabled = String(process.env.CHUNKY_SHAPE_READER || '').trim().toLowerCase() !== 'off';
    if (shapeReaderEnabled) {
        setTimeout(readAheadShape, 5000).unref();
        setInterval(readAheadShape, 10 * 60 * 1000).unref();
    }
    const publicOrigin = resolvePublicOrigin();
    const state = createServerState({ publicOrigin });
    const server = http.createServer((req, res) => {
        handleRequest(state, req, res).catch((error) => {
            console.error(`Request failed: ${error.stack || error}`);
            try {
                sendText(res, 500, `Server error: ${error.message}`);
            } catch (ignore) { /* response already gone */ }
        });
    });
    server.listen(port, '0.0.0.0', () => {
        const hostname = os.hostname().replace(/\.local$/, '');
        console.log('chunky.dad scraper server (v1, report-only)');
        console.log(`  Local:    http://localhost:${port}/`);
        console.log(`  Tailnet:  http://${hostname}:${port}/  (MagicDNS name if this Mac is on your tailnet)`);
        console.log('  Clipboard copy buttons need a secure context — for HTTPS on the tailnet run:');
        console.log(`    tailscale serve --bg ${port}`);
        console.log(`  Results dump + run logs: ${serverDir}`);
        console.log(`  Review deck: http://localhost:${port}/review  (shared dir: ${reviewQueue.resolveSharedRoot()})`);
        console.log(publicOrigin
            ? `  Phone fetches runs from: ${publicOrigin}/review/run/<runId>.json`
            : '  ⚠️ No https tailnet address found (tailscale status / CHUNKY_REVIEW_PUBLIC_ORIGIN) — the phone can only take runs from iCloud.');
    });
    return { server, state };
}

module.exports = {
    DEFAULT_PORT,
    BRIDGE_SHIM_MARKER,
    HEADER_BAR_MARKER,
    parseRequestUrl,
    requestAcceptsGzip,
    createRunLock,
    listParserNames,
    escapeHtmlText,
    jsonForInlineScript,
    rewriteBridgeHtml,
    injectHeaderBar,
    formatCalendarSnapshotLabel,
    buildEventIcs,
    buildBatchIcs,
    tailLines,
    renderRunFormPage,
    renderSourceAuditPage,
    renderMetricsPage,
    describeRunStaleness,
    renderRunStalenessBanner,
    readRunFailureReason,
    renderTaggedDropsHtml,
    countSourceAuditOpen,
    renderConfirmRunPage,
    parsePortFromArgv,
    lookupIcsEvent,
    resolveSeriesSave,
    resolveReviewScriptName,
    buildScriptableExecuteLink,
    buildScriptableSnapshotLink,
    parsePublicOriginFromTailscaleStatus,
    resolvePublicOrigin,
    buildRunUrl,
    resolvePhoneNotesPath,
    readPhoneNotes,
    appendPhoneNote,
    formatReviewDateLine,
    formatReviewUtcLine,
    describeReviewTimeDelta,
    renderReviewChangeRows,
    renderReviewRouteLine,
    renderReviewPlaceCheck,
    reviewProseDay,
    renderReviewBarCard,
    renderReviewPriorRow,
    renderReviewTwinCard,
    renderReviewSeriesChangeCard,
    renderReviewBearRow,
    describeBearSource,
    describeEventTags,
    reviewUrlLabel,
    renderReviewCard,
    renderReviewVerdictConflictCard,
    renderReviewPage,
    renderFriendPage,
    resolveReplyBase,
  renderFriendPage,
    renderReviewEmptyPage,
    createServerState,
    handleRequest,
    startServer
};

if (require.main === module) {
    startServer(parsePortFromArgv(process.argv.slice(2)));
}
