// Replay the card rules (fix wave 2026-12-11c) over saved runs, old tree
// against new. Read-only.
//   node replay-card-rules.js <base-repo> <new-repo> [--runs 12]
// Per run, each tree builds its own cards from the saved analyzed events
// (SharedCore.isOwnerReviewCandidate + buildOwnerReviewProposal, the series
// fold run first, curated bars from the tree's own data/bars):
// (a) cards the new tree no longer raises, grouped by why: an update whose
//     only row was a bar respelled (SharedCore.areBarValuesOneBar), an
//     override with nothing of its own (no reviewable change,
//     hasOwnerVisibleChange, and no flyer or blurb that is the night's own:
//     withholdOverridesWithNothingOfTheirOwn), with the fields it carried;
//     anything in "other" is a lost proposal and the rule is not ready;
// (b) cards that stay with a different change table (a respelled-bar row
//     dropped beside a real change) and cards only the new tree raises;
// (c) every bar pair the new tree reads as one curated bar, with the saved
//     and scraped spellings, so a wrong fold of two bars shows by name.
const fs = require('fs'), path = require('path');
const [baseRepo, newRepo] = process.argv.slice(2);
const runsArg = process.argv.indexOf('--runs'); const RUN_COUNT = runsArg > 0 ? Number(process.argv[runsArg + 1]) || 12 : 12;
const RUNS = process.env.CHUNKY_RUNS_DIR || (process.env.HOME + '/Library/Mobile Documents/com~apple~CloudDocs/chunky-dad-data/runs/');
if (!baseRepo || !newRepo) { console.log('usage: node replay-card-rules.js <base-repo> <new-repo> [--runs 12]'); process.exit(1); }
const out = console.log; const quiet = (fn) => { console.log = () => {}; try { return fn(); } finally { console.log = out; } };
const load = (repo) => {
    const queue = require(path.join(repo, 'tools/review-queue'));
    return { queue, SharedCore: require(path.join(repo, 'scripts/shared-core')).SharedCore, bars: quiet(() => queue.loadCuratedBars(repo)) };
};
const trees = { base: load(baseRepo), next: load(newRepo) };
const cardsOf = (tree, run) => {
    const analyzed = JSON.parse(JSON.stringify(Array.isArray(run.analyzedEvents) ? run.analyzedEvents : []));
    const core = quiet(() => tree.queue.createDeckCore(run, { curatedBars: tree.bars }));
    const cards = new Map();
    quiet(() => {
        if (typeof core.foldSeriesLevelOverrideChanges === 'function') core.foldSeriesLevelOverrideChanges(analyzed);
        if (typeof core.withholdOverridesWithNothingOfTheirOwn === 'function') core.withholdOverridesWithNothingOfTheirOwn(analyzed);
        const seriesSeen = new Set();
        analyzed.forEach((event, index) => {
            if (event && event._seriesLevelChange && typeof core.buildSeriesChangeProposal === 'function') {
                const proposal = core.buildSeriesChangeProposal(event);
                if (proposal && !seriesSeen.has(proposal.key)) { seriesSeen.add(proposal.key); cards.set(`s|${proposal.key}`, { proposal, event }); }
            }
            if (!core.isOwnerReviewCandidate(event)) return;
            const proposal = core.buildOwnerReviewProposal(event);
            if (proposal) cards.set(`e${index}`, { proposal, event });
        });
    });
    return { cards, core, analyzed };
};
const table = (proposal) => Object.keys(proposal.changes || {}).sort().map(field => `${field}: ${proposal.changes[field].from || '∅'} → ${proposal.changes[field].to || '∅'}`).join('; ');
const files = fs.readdirSync(RUNS).filter(f => /^\d{8}-\d{6}\.json$/.test(f)).sort().slice(-RUN_COUNT);
const gone = new Map(), changed = new Map(), added = new Map(), pairs = new Map();
const bump = (map, key, run) => { if (!map.has(key)) map.set(key, { rows: 0, runs: new Set() }); map.get(key).rows++; map.get(key).runs.add(run); };
for (const f of files) {
    let run; try { run = JSON.parse(fs.readFileSync(RUNS + f, 'utf8')); } catch (_) { continue; }
    if (run.results) run = run.results;
    const before = cardsOf(trees.base, run);
    const after = cardsOf(trees.next, run);
    const kinds = (cards) => { const count = {}; for (const { proposal } of cards.values()) count[proposal.kind] = (count[proposal.kind] || 0) + 1; return ['new', 'merge', 'override', 'series', 'series-change'].map(kind => `${kind} ${count[kind] || 0}`).join(', '); };
    out(`${f.slice(0, 15)}  cards ${before.cards.size} → ${after.cards.size}   before: ${kinds(before.cards)}   after: ${kinds(after.cards)}`);
    for (const [id, { proposal, event }] of before.cards) {
        const now = after.cards.get(id);
        const label = `${proposal.kind} | ${proposal.city} | ${proposal.source} | ${proposal.existingTitle || proposal.title}`;
        if (!now) {
            const fields = Object.keys(proposal.changes || {});
            const barOnly = fields.length > 0 && fields.every(field => field === 'bar' || field === 'url') && fields.includes('bar')
                && quiet(() => typeof after.core.areBarValuesOneBar === 'function' && after.core.areBarValuesOneBar(proposal.changes.bar.from, proposal.changes.bar.to, proposal.city));
            const stamp = /^e\d+$/.test(id) ? (after.analyzed[Number(id.slice(1))] || {})._overrideNothingOwnWithheld : null;
            const why = stamp ? `an override with nothing of its own (${(stamp.fields || []).map(field => field.replace(/\s*\(.*$/, '')).join(', ') || 'bookkeeping'})`
                : barOnly ? 'a bar respelled, nothing else' : 'OTHER (a lost proposal?)';
            bump(gone, `${why} | ${label} | ${table(proposal) || 'empty change table'}`, f);
        } else if (table(now.proposal) !== table(proposal) || now.proposal.kind !== proposal.kind) {
            bump(changed, `${label} | ${table(proposal) || 'empty'}  ⇒  ${table(now.proposal) || 'empty'}`, f);
        }
    }
    for (const [id, { proposal }] of after.cards) {
        if (!before.cards.has(id)) bump(added, `${proposal.kind} | ${proposal.city} | ${proposal.source} | ${proposal.title} | ${table(proposal)}`, f);
    }
    if (typeof after.core.getSharedCuratedBar === 'function') {
        for (const event of Array.isArray(run.analyzedEvents) ? run.analyzedEvents : []) {
            const saved = event && event._original && event._original.calendar && event._original.calendar.bar;
            const scraped = event && event._original && event._original.scraper && event._original.scraper.bar;
            if (typeof saved !== 'string' || typeof scraped !== 'string' || !saved.trim() || !scraped.trim()) continue;
            if (after.core.normalizeBarNameKey(saved) === after.core.normalizeBarNameKey(scraped)) continue;
            const shared = quiet(() => after.core.getSharedCuratedBar(saved, scraped, event.city));
            if (shared) bump(pairs, `${event.city} | saved "${saved.trim()}" / scraped "${scraped.trim()}" = curated "${shared.name}"`, f);
        }
    }
}
const show = (title, map) => { out(`\n${title}`); if (map.size === 0) out('  (none)'); for (const [key, hit] of [...map].sort((a, b) => a[0].localeCompare(b[0]))) out(`  ${hit.rows} row(s) in ${hit.runs.size}/${files.length} runs | ${key}`); };
show('(a) cards the new tree no longer raises: why | kind | city | source | party | change table', gone);
show('(b) cards kept with another change table: kind | city | source | party | before ⇒ after', changed);
show('(b) cards only the new tree raises', added);
show('(c) saved and scraped spellings read as one curated bar', pairs);
