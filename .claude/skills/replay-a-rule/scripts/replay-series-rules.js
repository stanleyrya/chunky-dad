// Replay the series rules (fix wave 2026-12-11) over saved runs. Read-only.
//   node replay-series-rules.js <repo> [--runs 12]
// <repo> is the checkout that holds the rules.
// (a) SERIES CHANGE (SharedCore.foldSeriesLevelOverrideChanges): per run, the
//     per-night override cards before and after the fold and the series
//     cards it raises; then every folded series with its fields, and every
//     night that KEEPS its own card (a real one-off must be in that list).
// (b) HOUSE HOURS (SharedCore.markHouseClosingEnds): the sources whose rows
//     all end at one clock across different parties, and the saved ends
//     those runs replaced with that clock (each is an end the rule now
//     leaves alone). Parser rows are read from the run file, where the
//     page a row came from is not kept: rows are grouped by their own
//     link's host, which is the same site for a venue's own list.
const fs = require('fs'), path = require('path');
const repo = process.argv[2];
const runsArg = process.argv.indexOf('--runs'); const RUN_COUNT = runsArg > 0 ? Number(process.argv[runsArg + 1]) || 12 : 12;
const RUNS = process.env.CHUNKY_RUNS_DIR || (process.env.HOME + '/Library/Mobile Documents/com~apple~CloudDocs/chunky-dad-data/runs/');
if (!repo) { console.log('usage: node replay-series-rules.js <repo> [--runs 12]'); process.exit(1); }
const { SharedCore } = require(path.join(repo, 'scripts/shared-core'));
const { EventSchema } = require(path.join(repo, 'scripts/event-schema'));
const out = console.log; const quiet = (fn) => { console.log = () => {}; try { return fn(); } finally { console.log = out; } };
const files = fs.readdirSync(RUNS).filter(f => /^\d{8}-\d{6}\.json$/.test(f)).sort().slice(-RUN_COUNT);
const folded = new Map(), kept = new Map(), houses = new Map(), replaced = new Map();
const bump = (map, key, run) => { if (!map.has(key)) map.set(key, { rows: 0, runs: new Set() }); map.get(key).rows++; map.get(key).runs.add(run); };
for (const f of files) {
    let r; try { r = JSON.parse(fs.readFileSync(RUNS + f, 'utf8')); } catch (_) { continue; }
    if (r.results) r = r.results;
    const core = quiet(() => new SharedCore((r.config && r.config.cities) || {}, { eventSchema: EventSchema }));
    const analyzed = Array.isArray(r.analyzedEvents) ? r.analyzedEvents : [];
    const overrides = analyzed.filter(e => SharedCore.isOverrideCreate(e));
    const cardsBefore = quiet(() => overrides.filter(e => core.isOwnerReviewCandidate(e)).length);
    const nights = quiet(() => core.foldSeriesLevelOverrideChanges(analyzed));
    const cardsAfter = quiet(() => overrides.filter(e => core.isOwnerReviewCandidate(e)).length);
    out(`${f.slice(0, 15)}  override records ${overrides.length}  per-night cards ${cardsBefore} → ${cardsAfter}  series cards ${new Set(nights.map(e => e._seriesLevelChange.uid)).size}  folded nights ${nights.length}`);
    for (const e of nights) bump(folded, `${e.city} | ${e._seriesLevelChange.title} | ${e._seriesLevelChange.fields.join('+')} | ${e._seriesLevelChange.sources.join(', ')}`, f);
    for (const e of overrides) {
        if (e._seriesLevelChange || !quiet(() => core.isOwnerReviewCandidate(e))) continue;
        bump(kept, `${e.city} | ${e._original.calendar.title} → ${e.title}`, f);
    }
    const stampedParsers = new Map();
    for (const pr of r.parserResults || []) {
        const rows = [...(pr.events || []), ...((pr.bearDroppedEvents || []).map(d => d && (d.event || d)))].filter(e => e && typeof e === 'object').map(e => ({ ...e }));
        if (quiet(() => core.markHouseClosingEnds(rows)) === 0) continue;
        const stamp = rows.find(row => row._houseClosingEnd)._houseClosingEnd;
        stampedParsers.set(pr.name, stamp.clock);
        bump(houses, `${pr.name} | ends ${stamp.clock} | ${stamp.rows} rows, ${stamp.titles} parties`, f);
    }
    for (const e of analyzed) {
        const name = e._parserConfig && e._parserConfig.name;
        if (!stampedParsers.has(name)) continue;
        for (const d of Array.isArray(e._mergeDecisions) ? e._mergeDecisions : []) {
            if (d.field !== 'endDate' || String(d.chosenValue) !== String(d.newValue) || String(d.existingValue) === String(d.newValue)) continue;
            bump(replaced, `${name} | ${e.title} | saved ${String(d.existingValue).slice(11, 16)}Z → ${String(d.newValue).slice(11, 16)}Z | ${String(d.reason).slice(0, 60)}`, f);
        }
    }
}
const table = (title, map) => { out(`\n${title}`); if (map.size === 0) out('  (none)'); for (const [key, hit] of [...map].sort((a, b) => b[1].rows - a[1].rows)) out(`  ${hit.rows} row(s) in ${hit.runs.size}/${files.length} runs | ${key}`); };
table('(a) folded into a series card: city | series | fields | sources', folded);
table('(a) nights that keep their own override card: city | series → night', kept);
table('(b) house hours: parser | clock | size', houses);
table('(b) saved ends those runs replaced with the house clock (now left alone)', replaced);
