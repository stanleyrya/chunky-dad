// Replay the slot rule and the door-price title rule over saved runs, old
// tree against new. Read-only.
//   node replay-slot-rules.js <base-repo> <new-repo> [--runs 12]
// (a) every slot decision a saved run made (a night that yielded its slot,
//     a party that took a saved night's slot), asked again of the new
//     tree's SharedCore.getSlotReplacementEvidence with the run's own
//     records as the batch: "both stand" (no evidence the regular night is
//     off) or the evidence it found. A pair listed as still replaced must
//     be a night the special's own listing skips the regular party on.
// (b) every distinct title in the runs (kept, dropped, saved) that
//     SharedCore.stripCoverPartsFromTitle changes in either tree, with the
//     cover it notes: a party name cut in the "new" column is a loss.
const fs = require('fs'), path = require('path');
const [baseRepo, newRepo] = process.argv.slice(2);
const runsArg = process.argv.indexOf('--runs'); const RUN_COUNT = runsArg > 0 ? Number(process.argv[runsArg + 1]) || 12 : 12;
const RUNS = process.env.CHUNKY_RUNS_DIR || (process.env.HOME + '/Library/Mobile Documents/com~apple~CloudDocs/chunky-dad-data/runs/');
if (!baseRepo || !newRepo) { console.log('usage: node replay-slot-rules.js <base-repo> <new-repo> [--runs 12]'); process.exit(1); }
const out = console.log; const quiet = (fn) => { console.log = () => {}; try { return fn(); } finally { console.log = out; } };
const load = (repo) => {
    const queue = require(path.join(path.resolve(repo), 'tools/review-queue'));
    return { queue, bars: quiet(() => queue.loadCuratedBars(path.resolve(repo))) };
};
const trees = { base: load(baseRepo), next: load(newRepo) };
const files = fs.readdirSync(RUNS).filter(f => /^\d{8}-\d{6}\.json$/.test(f)).sort().slice(-RUN_COUNT);
const decisions = new Map(), titles = new Map();
const day = (value) => String(value || '').slice(0, 10);
const sourceName = (event) => ((event._parserConfig || (event._original && event._original.scraper && event._original.scraper._parserConfig) || {}).name || '');
for (const f of files) {
    let run; try { run = JSON.parse(fs.readFileSync(RUNS + f, 'utf8')); } catch (_) { continue; }
    if (run.results) run = run.results;
    const analyzed = Array.isArray(run.analyzedEvents) ? run.analyzedEvents : [];
    const core = quiet(() => trees.next.queue.createDeckCore(run, { curatedBars: trees.next.bars }));
    const noteTitle = (title, host) => {
        if (typeof title !== 'string' || !title.trim()) return;
        const key = title.trim();
        if (!titles.has(key)) titles.set(key, { runs: new Set(), hosts: new Set() });
        titles.get(key).runs.add(f); if (host) titles.get(key).hosts.add(host);
    };
    for (const event of analyzed) {
        const scraped = (event._original && event._original.scraper) || {};
        [event.title, scraped.title, event._existingEvent && event._existingEvent.title].forEach(title => noteTitle(title, sourceName(event)));
    }
    for (const dropped of run.bearDroppedEvents || []) [dropped.title, dropped.event && dropped.event.title].forEach(title => noteTitle(title, dropped.host));

    for (const event of analyzed) {
        const yielded = event._slotYield, took = event._slotTakeover;
        if (!yielded && !took) continue;
        const otherTitle = yielded ? yielded.to : took.from;
        const startMs = new Date(event.startDate).getTime();
        const counterpart = analyzed.find(other => other !== event && String(other.title || '') === String(otherTitle || '')
            && Math.abs(new Date(other.startDate).getTime() - startMs) <= 60 * 60 * 1000)
            // The saved side of a calendar decision is not a run record:
            // the saved night a party took rides on the merge, and the saved
            // party a night yielded to is rebuilt from the slot it shares.
            || (took && event._existingEvent ? { ...event._existingEvent, city: event.city, timezone: event.timezone, bar: event.bar, address: event.address } : null)
            || (yielded ? { title: String(otherTitle || ''), startDate: event.startDate, endDate: event.endDate, city: event.city, timezone: event.timezone, bar: event.bar, address: event.address, location: event.location } : null);
        let verdict = 'counterpart not in the run file';
        if (took && core.isAggregatorRecord(event)) {
            verdict = 'WITHHELD: an aggregator\'s label never takes a saved night (its own rule, unchanged)';
        } else if (counterpart) {
            const special = yielded ? counterpart : event;
            const regular = yielded ? event : counterpart;
            const evidence = quiet(() => (typeof core.getSlotReplacementEvidence === 'function' ? core.getSlotReplacementEvidence(special, regular, analyzed) : undefined));
            verdict = evidence === undefined ? 'tree has no evidence rule'
                : evidence ? `STILL REPLACED (${evidence.source} lists the regular night on ${evidence.otherNights} other date(s), not this one)`
                    : (yielded && yielded.aggregator ? 'unchanged: an aggregator\'s label never takes a saved night (its own rule)' : 'BOTH STAND');
        }
        const was = yielded
            ? `${yielded.source === 'run' ? 'run pair' : 'vs calendar'}: "${event.title}" (${yielded.cadence}, ${event._action}) yielded to "${yielded.to}" (${yielded.toCadence})`
            : `vs calendar: "${event.title}" (${took.cadence}) took the saved "${took.from}" (${took.fromCadence})`;
        const key = `${event.city} | ${day(event.startDate)} | ${event.bar} | ${sourceName(event)} | ${was} → ${verdict}`;
        if (!decisions.has(key)) decisions.set(key, new Set());
        decisions.get(key).add(f);
    }
}
out(`\n=== (a) slot decisions in ${files.length} saved runs, asked again of the new tree ===`);
for (const [key, runs] of [...decisions].sort()) out(`${runs.size}/${files.length}  ${key}`);
out(`${decisions.size} distinct decision(s); ${[...decisions.keys()].filter(key => / → BOTH STAND$/.test(key)).length} now stand side by side, ${[...decisions.keys()].filter(key => /STILL REPLACED/.test(key)).length} still replaced`);

const strip = (tree) => { const core = quiet(() => tree.queue.createDeckCore({ analyzedEvents: [] }, { curatedBars: tree.bars })); return (title) => quiet(() => core.stripCoverPartsFromTitle(title)); };
const before = strip(trees.base), after = strip(trees.next);
out(`\n=== (b) titles the door-price rule changes (${titles.size} distinct titles) ===`);
const rows = { same: [], fixed: [], restored: [], added: [] };
for (const [title, seen] of [...titles].sort()) {
    const was = before(title), now = after(title);
    if (was.title === title && now.title === title) continue;
    const line = `${seen.runs.size}/${files.length} [${[...seen.hosts].slice(0, 2).join(', ')}] "${title}"`;
    if (was.title === now.title && was.cover === now.cover) rows.same.push(`${line} → "${now.title}" (cover: ${now.cover || 'none noted'})`);
    else if (now.title === title) rows.restored.push(`${line} — base cut it to "${was.title}", the new tree leaves it as typed`);
    else if (was.title === title) rows.added.push(`${line} → "${now.title}" (cover: ${now.cover || 'none noted'})`);
    else rows.fixed.push(`${line} → "${now.title}" (cover: ${now.cover || 'none noted'}); base: "${was.title}" (cover: ${was.cover || 'none noted'})`);
}
out(`\n-- changed by both trees alike (${rows.same.length}) --`); rows.same.forEach(row => out(row));
out(`\n-- left as typed by the new tree, cut by base (${rows.restored.length}) --`); rows.restored.forEach(row => out(row));
out(`\n-- changed only by the new tree (${rows.added.length}) --`); rows.added.forEach(row => out(row));
out(`\n-- changed differently (${rows.fixed.length}) --`); rows.fixed.forEach(row => out(row));
