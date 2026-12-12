// Replay the city rules (fix wave 2026-12-11d) over saved runs. Read-only.
//   node replay-city-rules.js <base-repo> <new-repo> [--runs 12]
// <base-repo> is a checkout WITHOUT the change (git worktree add --detach … origin/main).
// (a) every kept and dropped record the new tree files in another city than the run did
//     (SharedCore.settleCityFromPlaceFacts), with the place facts that decided, and every
//     record whose facts name two cities (withheld). Read each row: a record moved AWAY
//     from the city its venue is in is a wrong move.
// (b) venue overlap findings (⚔️ OVERLAP) per run, old tree against new: every finding the
//     new tree no longer raises must be a pair in two cities; the ones that also took a
//     slot (🪑 SLOT, a withheld write) are marked.
// (c) record pairs of one night the two trees fold differently (getSameEventIdentitySignal):
//     a fold the new tree refuses must be two cities; a new fold is a bug.
// (d) records whose stored bear verdict (bear-verdicts.json) answers differently: the store
//     matches by title and PLACE, so a verdict that stops answering is a record the AI
//     judges again. Each one is listed with the entry it lost or gained.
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
const sourceOf = (e, host) => (e._parserConfig && e._parserConfig.name) || host || '?';
const dayOf = (e) => { const t = e.startDate instanceof Date ? e.startDate.getTime() : NaN; return Number.isFinite(t) ? Math.floor(t / 86400000) : null; };
const files = fs.readdirSync(RUNS).filter(f => /^\d{8}-\d{6}\.json$/.test(f)).sort().slice(-RUN_COUNT);
const moves = new Map(), conflicts = new Map(), perRun = [], lostOverlaps = new Map(), foldDiffs = new Map(), verdictDiffs = new Map();
let verdicts = null; try { const raw = JSON.parse(fs.readFileSync(DATA + 'bear-verdicts.json', 'utf8')); verdicts = Array.isArray(raw) ? raw : raw.verdicts; } catch (_) {}
for (const f of files) {
    let r; try { r = JSON.parse(fs.readFileSync(RUNS + f, 'utf8')); } catch (_) { continue; }
    const base = load(baseRepo, r), next = load(newRepo, r);
    if (Array.isArray(verdicts)) { base.bearVerdicts = verdicts; next.bearVerdicts = verdicts; }
    const kept = (r.analyzedEvents || []).filter(e => e && typeof e === 'object').map(e => ({ e: revive(e), pile: 'kept', src: sourceOf(e) }));
    const dropped = (r.bearDroppedEvents || []).filter(d => d && d.event && typeof d.event === 'object').map(d => ({ e: revive(d.event), pile: 'dropped', src: sourceOf(d.event, d.host) }));
    const row = { run: f, records: kept.length + dropped.length, moved: 0, movedKept: 0, conflicts: 0, overlapsBase: 0, overlapsNew: 0, overlapsLost: 0, slotsLost: 0, foldsLost: 0, foldsNew: 0 };
    // (a)
    for (const { e, pile, src } of kept.concat(dropped)) {
        const copy = { ...e };
        const lines = []; const log = console.log; console.log = (line) => lines.push(String(line)); console.warn = () => {};
        let outcome = ''; try { outcome = next.settleCityFromPlaceFacts(copy); } finally { console.log = log; console.warn = log; }
        if (Array.isArray(verdicts)) {
            const was = quiet(() => base.findStoredBearVerdictMatch(e)); const now = quiet(() => next.findStoredBearVerdictMatch(copy));
            const say = (m) => m ? `${m.entry.verdict} "${m.entry.title}" @ ${m.entry.venue} (${m.entry.city})` : 'none';
            if (say(was) !== say(now)) { const key = `[${src}] "${e.title}" (${e.city}${copy.city !== e.city ? ` → ${copy.city}` : ''}, ${e.bar || 'no bar'}, ${pile}): ${say(was)} → ${say(now)}`; if (!verdictDiffs.has(key)) verdictDiffs.set(key, { runs: new Set(), n: 0 }); verdictDiffs.get(key).runs.add(f); verdictDiffs.get(key).n++; }
        }
        if (!outcome) continue;
        const facts = quiet(() => next.readCityPlaceFacts(e));
        const key = `${src}|${e.title}|${e.city || 'unknown'}|${outcome === 'moved' ? copy.city : facts.map(x => x.city).join('+')}|${e.bar || ''}`;
        const table = outcome === 'moved' ? moves : conflicts;
        if (!table.has(key)) table.set(key, { src, title: e.title, from: e.city || 'unknown', to: copy.city, citySource: e._citySource || '', bar: e.bar || '', address: e.address || '', pin: e.location || '', pinSource: e.pinSource || '', facts: facts.map(x => `${x.kind}→${x.city}`).join(', '), piles: new Set(), actions: new Set(), runs: new Set(), n: 0 });
        const hit = table.get(key); hit.piles.add(pile); hit.runs.add(f); hit.n++; if (e._action) hit.actions.add(e._action);
        if (outcome === 'moved') { row.moved++; if (pile === 'kept') row.movedKept++; } else row.conflicts++;
    }
    // (b) + (c): pairs of one night (UTC day and its neighbour)
    const byDay = new Map();
    for (const item of kept) { const d = dayOf(item.e); if (d === null) continue; if (!byDay.has(d)) byDay.set(d, []); byDay.get(d).push(item); }
    for (const [d, items] of byDay) {
        const pool = items.concat(byDay.get(d + 1) || []);
        for (let i = 0; i < items.length; i++) for (let j = i + 1; j < pool.length; j++) {
            const a = items[i].e, b = pool[j].e; if (a === b) continue;
            const was = quiet(() => base.getVenueOverlapFinding(a, b));
            const now = quiet(() => next.getVenueOverlapFinding(a, b));
            if (was) row.overlapsBase++; if (now) row.overlapsNew++;
            if (was && !now) {
                row.overlapsLost++;
                const slot = quiet(() => base.areDatesEqual(a.startDate, b.startDate, 60) && base.getSlotPrecedence(a, b) && base.holdsClockSlot(a, b) && base.holdsClockSlot(b, a));
                const yielded = [a, b].some(x => x._slotYield && x._slotYield.source === 'run' && [a, b].some(y => y !== x && String(y.title || '') === String(x._slotYield.to || '')));
                if (yielded) row.slotsLost++;
                const key = `${a.title} (${a.city}, ${a.bar}) × ${b.title} (${b.city}, ${b.bar}) at "${was.venue}"`;
                if (!lostOverlaps.has(key)) lostOverlaps.set(key, { sameCity: a.city === b.city, slotRule: Boolean(slot), yielded, runs: new Set(), n: 0 });
                const hit = lostOverlaps.get(key); hit.runs.add(f); hit.n++; if (yielded) hit.yielded = true;
            }
            if (!was && now) { const key = `NEW OVERLAP ${a.title} (${a.city}) × ${b.title} (${b.city})`; if (!lostOverlaps.has(key)) lostOverlaps.set(key, { sameCity: a.city === b.city, slotRule: false, yielded: false, runs: new Set(), n: 0 }); lostOverlaps.get(key).runs.add(f); lostOverlaps.get(key).n++; }
            const foldWas = quiet(() => base.getSameEventIdentitySignal(a, b) || base.getSameEventIdentitySignal(b, a));
            const foldNow = quiet(() => next.getSameEventIdentitySignal(a, b) || next.getSameEventIdentitySignal(b, a));
            if (Boolean(foldWas) !== Boolean(foldNow)) {
                if (foldWas) row.foldsLost++; else row.foldsNew++;
                const key = `${foldWas ? 'NO LONGER ONE EVENT' : 'NEWLY ONE EVENT'} (${foldWas || foldNow}): ${a.title} [${items[i].src}] (${a.city}, ${a.bar}, ${a.location || 'no pin'}) × ${b.title} [${pool[j].src}] (${b.city}, ${b.bar}, ${b.location || 'no pin'})`;
                if (!foldDiffs.has(key)) foldDiffs.set(key, { runs: new Set(), n: 0 });
                foldDiffs.get(key).runs.add(f); foldDiffs.get(key).n++;
            }
        }
    }
    perRun.push(row);
}
out('== per run =='); out('run | records | moved (kept) | conflicts | overlaps old→new (lost, of which a slot was taken) | folds lost/new');
for (const r of perRun) out(`${r.run} | ${r.records} | ${r.moved} (${r.movedKept}) | ${r.conflicts} | ${r.overlapsBase}→${r.overlapsNew} (${r.overlapsLost}, ${r.slotsLost}) | ${r.foldsLost}/${r.foldsNew}`);
const bySource = {}; for (const m of moves.values()) bySource[m.src] = (bySource[m.src] || 0) + 1;
out(`\n== (a) city moves: ${moves.size} distinct records, by source: ${JSON.stringify(bySource)} ==`);
for (const m of [...moves.values()].sort((x, y) => y.runs.size - x.runs.size)) out(`${m.runs.size} runs ×${m.n} [${m.src}] "${m.title}" ${m.from}${m.citySource ? ` (${m.citySource})` : ''} → ${m.to} | ${m.facts} | bar "${m.bar}" | ${m.address} | pin ${m.pin} (${m.pinSource}) | ${[...m.piles].join('+')} ${[...m.actions].join('+')}`);
out(`\n== (a) place facts name two cities (withheld): ${conflicts.size} ==`);
for (const m of conflicts.values()) out(`${m.runs.size} runs ×${m.n} [${m.src}] "${m.title}" filed ${m.from} | ${m.facts} | bar "${m.bar}" | ${m.address} | pin ${m.pin} (${m.pinSource}) | ${[...m.piles].join('+')} ${[...m.actions].join('+')}`);
out(`\n== (b) overlap findings the new tree does not raise: ${lostOverlaps.size} distinct pairs (same city = a LOSS) ==`);
for (const [k, v] of lostOverlaps) out(`${v.runs.size} runs ×${v.n} ${v.sameCity ? 'SAME CITY ' : ''}${v.yielded ? 'SLOT TAKEN ' : v.slotRule ? 'slot rule would apply ' : ''}${k}`);
out(`\n== (c) pairs folded differently: ${foldDiffs.size} ==`);
for (const [k, v] of foldDiffs) out(`${v.runs.size} runs ×${v.n} ${k}`);
out(`\n== (d) stored verdicts answering differently: ${verdictDiffs.size} ==`);
for (const [k, v] of verdictDiffs) out(`${v.runs.size} runs ×${v.n} ${k}`);
