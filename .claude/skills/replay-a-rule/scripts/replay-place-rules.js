// Replay the place rules (fix wave 2026-12-11) over saved runs. Read-only.
//   node replay-place-rules.js <base-repo> <new-repo> [--runs 12]
// <base-repo> is a checkout WITHOUT the change (git worktree add --detach … origin/main).
// (a) merge and override proposals whose pin moved by less than the same-pin radius:
//     how many were pin-only (no card any more) and how many keep another change;
// (b) bar names that now answer to a curated bar of their own city and did not
//     (every one is listed: a wrong fold shows here first);
// (c) bar cards per run, old tree against new: cards gone, cards left, and the two
//     report-only weaknesses (name-only map lookup, only finished events);
// (d) the owner's own bar decisions (owner-decisions.json, kind bar): an approved
//     bar whose name would now answer to ANOTHER curated bar of its city is a loss.
const fs = require('fs'), path = require('path');
const [baseRepo, newRepo] = [process.argv[2], process.argv[3]];
const runsArg = process.argv.indexOf('--runs'); const RUN_COUNT = runsArg > 0 ? Number(process.argv[runsArg + 1]) || 12 : 12;
const DATA = process.env.CHUNKY_DATA_DIR || (process.env.HOME + '/Library/Mobile Documents/com~apple~CloudDocs/chunky-dad-data/');
const RUNS = process.env.CHUNKY_RUNS_DIR || (DATA + 'runs/');
const out = console.log; const quiet = (fn) => { console.log = () => {}; console.warn = () => {}; try { return fn(); } finally { console.log = out; console.warn = out; } };
const load = (repo, run) => {
    const { SharedCore } = require(path.join(repo, 'scripts/shared-core'));
    const { EventSchema } = require(path.join(repo, 'scripts/event-schema'));
    return quiet(() => new SharedCore((run.config && run.config.cities) || {}, { eventSchema: EventSchema, bars: (run.config && run.config.bars) || {} }));
};
const revive = (e) => { for (const k of ['startDate', 'endDate']) if (typeof e[k] === 'string' && e[k]) e[k] = new Date(e[k]); return e; };
const files = fs.readdirSync(RUNS).filter(f => /^\d{8}-\d{6}\.json$/.test(f)).sort().slice(-RUN_COUNT);
const pins = [], names = new Map(), cards = [];
let lastRun = null;
for (const f of files) {
    let r; try { r = JSON.parse(fs.readFileSync(RUNS + f, 'utf8')); } catch (_) { continue; }
    lastRun = r;
    const base = load(baseRepo, r), next = load(newRepo, r);
    const kept = (r.analyzedEvents || []).filter(e => e && typeof e === 'object');
    const dropped = (r.bearDroppedEvents || []).map(d => (d && d.event) || d).filter(e => e && typeof e === 'object');
    kept.forEach(revive); dropped.forEach(revive);
    for (const e of kept) if (e._existingEvent && typeof e._existingEvent === 'object') revive(e._existingEvent);
    for (const e of kept) if (e._original && e._original.calendar) revive(e._original.calendar);
    // (a)
    const row = { run: f, proposals: 0, pinOnly: 0, pinPlus: 0, overridesPinOnly: 0, overrides: 0, titles: new Map() };
    for (const e of kept) {
        const was = quiet(() => base.getOwnerReviewChangedFields(e));
        if (was.length === 0) continue;
        row.proposals++;
        const override = e._action !== 'merge';
        if (override) row.overrides++;
        if (!was.includes('location')) continue;
        const now = quiet(() => next.getOwnerReviewChangedFields(e));
        if (now.includes('location')) continue;
        const pinOnly = now.length === 0;
        if (pinOnly) { row.pinOnly++; if (override) row.overridesPinOnly++; } else row.pinPlus++;
        const key = `${e.title} [${(e._parserConfig && e._parserConfig.name) || ''}] ${pinOnly ? 'pin only' : 'pin + ' + now.join(',')}`;
        row.titles.set(key, (row.titles.get(key) || 0) + 1);
    }
    pins.push(row);
    // (b)
    for (const e of kept.concat(dropped)) {
        const bar = typeof e.bar === 'string' ? e.bar.trim() : ''; const city = typeof e.city === 'string' ? e.city.trim().toLowerCase() : '';
        if (!bar || !city) continue;
        const cityBars = next.getCuratedCityBars(city); if (!cityBars) continue;
        const now = quiet(() => next.findCuratedBarByName(cityBars, bar));
        if (!now || quiet(() => base.findCuratedBarByName(base.getCuratedCityBars(city), bar))) continue;
        const key = `${city}|${bar}|${now.name}`;
        if (!names.has(key)) names.set(key, { city, bar, curated: now.name, address: e.address || '', runs: new Set() });
        names.get(key).runs.add(f);
    }
    // (c)
    const runNow = Date.parse(`${f.slice(0, 4)}-${f.slice(4, 6)}-${f.slice(6, 8)}T${f.slice(9, 11)}:${f.slice(11, 13)}:00Z`);
    // The run builds its cards from the events the bear check kept.
    const before = quiet(() => base.buildNewVenueCandidates(kept, { now: runNow }));
    const after = quiet(() => next.buildNewVenueCandidates(kept, { now: runNow }));
    const afterKeys = new Set(after.map(c => c.key));
    const has = (c, text) => Array.isArray(c.evidence) && c.evidence.some(line => String(line).includes(text));
    cards.push({
        run: f, before: before.length, after: after.length,
        gone: before.filter(c => !afterKeys.has(c.key)).map(c => `${c.name} (${c.city})`),
        nameOnly: after.filter(c => has(c, 'name alone')).map(c => `${c.name} (${c.city})`),
        over: after.filter(c => has(c, 'already over')).map(c => `${c.name} (${c.city})`),
        left: after.map(c => `${c.name} (${c.city})`)
    });
}
out(`runs ${files.length} (${files[0]} … ${files[files.length - 1]})`);
out('\n== (a) proposals whose pin moved inside the same-pin radius ==');
for (const row of pins) {
    out(`${row.run}\tproposals ${row.proposals} (overrides ${row.overrides})\tpin only ${row.pinOnly} (overrides ${row.overridesPinOnly})\tpin + another change ${row.pinPlus}`);
}
const lastPins = pins[pins.length - 1];
if (lastPins) for (const [key, count] of [...lastPins.titles].sort((x, y) => y[1] - x[1])) out(`  last run ${count}x\t${key}`);
out('\n== (b) bar names that now answer to a curated bar of their own city ==');
for (const h of [...names.values()].sort((x, y) => x.city.localeCompare(y.city))) out(`${h.runs.size}x\t${h.city}\t"${h.bar}" → curated "${h.curated}"\t${h.address}`);
out('\n== (c) bar cards, old tree → new tree ==');
for (const row of cards) out(`${row.run}\t${row.before} → ${row.after}\tgone: ${row.gone.join('; ') || '—'}`);
const lastCards = cards[cards.length - 1];
if (lastCards) {
    out(`  last run, report only — name-only map lookup (${lastCards.nameOnly.length}): ${lastCards.nameOnly.join('; ') || '—'}`);
    out(`  last run, report only — only finished events (${lastCards.over.length}): ${lastCards.over.join('; ') || '—'}`);
    out(`  last run, cards left (${lastCards.left.length}): ${lastCards.left.join('; ')}`);
}
out('\n== (d) the owner\'s bar decisions against the city-name rule ==');
if (lastRun) {
    const next = load(newRepo, lastRun);
    let decisions = []; try { decisions = JSON.parse(fs.readFileSync(DATA + 'owner-decisions.json', 'utf8')).decisions || []; } catch (_) {}
    const bars = decisions.filter(d => d && d.kind === 'bar' && d.snapshot);
    let approved = 0, lost = 0;
    for (const d of bars) {
        const city = String(d.snapshot.city || '').toLowerCase(); const name = String(d.snapshot.name || '');
        const own = next.normalizeBarNameKey(name);
        // The approved bar is curated by now: leave its own entry out, so only ANOTHER bar can answer.
        const others = (next.getCuratedCityBars(city) || []).filter(bar => bar && next.normalizeBarNameKey(bar.name) !== own);
        const hit = others.length > 0 ? quiet(() => next.findCuratedBarByName(others, name, city)) : null;
        if (d.verdict === 'approve') { approved++; if (hit) lost++; }
        if (hit) out(`${d.verdict}\t${d.key}\t"${name}" would answer to curated "${hit.name}"`);
    }
    out(`approved bars ${approved}; answered by another curated bar (lost) ${lost}`);
}
