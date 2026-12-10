// Replay the aggregator rules (fix wave 2026-12-10) over saved runs. Read-only.
//   node replay-aggregator-rules.js <base-repo> <new-repo> [--runs 12]
// <base-repo> is a checkout WITHOUT the change (git worktree add --detach … origin/main).
// (a) closure titles the new parser rule catches and the old did not;
// (b) record pairs (>=1 aggregator copy) the fold now joins and did not;
// (c) aggregator copies the venue-other-night rule would withhold;
// (d) aggregator slot takeovers (now yields).
const fs = require('fs'), path = require('path');
const [baseRepo, newRepo] = [process.argv[2], process.argv[3]];
const runsArg = process.argv.indexOf('--runs'); const RUN_COUNT = runsArg > 0 ? Number(process.argv[runsArg + 1]) || 12 : 12;
const RUNS = process.env.CHUNKY_RUNS_DIR || (process.env.HOME + '/Library/Mobile Documents/com~apple~CloudDocs/chunky-dad-data/runs/');
const load = (repo) => {
    const { SharedCore } = require(path.join(repo, 'scripts/shared-core'));
    const { EventSchema } = require(path.join(repo, 'scripts/event-schema'));
    const { AiWebParser } = require(path.join(repo, 'scripts/parsers/ai-web-parser'));
    const citiesMod = require(path.join(repo, 'scripts/scraper-cities'));
    const log = console.log; console.log = () => {};
    const core = new SharedCore(citiesMod.cities || citiesMod, { eventSchema: EventSchema });
    console.log = log;
    return { core, parser: new AiWebParser({ normalizeUrl: (u, b) => { try { return new URL(u, b).href; } catch { return null; } } }) };
};
const base = load(baseRepo), next = load(newRepo);
const out = console.log; const quiet = (fn) => { console.log = () => {}; try { return fn(); } finally { console.log = out; } };
const files = fs.readdirSync(RUNS).filter(f => /^\d{8}-\d{6}\.json$/.test(f)).sort().slice(-RUN_COUNT);
const closures = new Map(), folds = new Map(), venue = new Map(), slots = new Map();
const bump = (map, key, value, run) => { if (!map.has(key)) map.set(key, { ...value, runs: new Set() }); map.get(key).runs.add(run); };
const revive = (e) => { for (const k of ['startDate', 'endDate']) if (typeof e[k] === 'string' && e[k]) e[k] = new Date(e[k]); return e; };
for (const f of files) {
    let r; try { r = JSON.parse(fs.readFileSync(RUNS + f, 'utf8')); } catch (_) { continue; }
    const records = [];
    for (const pr of r.parserResults || []) {
        for (const e of pr.events || []) { if (!e || typeof e !== 'object') continue; revive(e); e._parserConfig = pr.config || e._parserConfig; records.push(e); }
        for (const d of pr.bearDroppedEvents || []) if (d && d.event) revive(d.event);
    }
    // (a)
    for (const [kind, list] of [['kept', r.analyzedEvents || []], ['dropped', (r.bearDroppedEvents || []).map(d => d && d.event || d)], ['parsed', records]]) for (const e of list) {
        const t = String(e && e.title || ''); if (!t) continue;
        if (next.parser.isVenueClosureNoticeTitle(t) && !base.parser.isVenueClosureNoticeTitle(t)) bump(closures, t, { title: t, kind, bar: e.bar || '', day: String(e.startDate instanceof Date ? e.startDate.toISOString() : e.startDate).slice(0, 10) }, f);
    }
    // (b) pairs within 15 minutes of each other, one of them an aggregator copy
    const byStart = records.filter(e => e.startDate instanceof Date && !isNaN(e.startDate)).sort((a, b) => a.startDate - b.startDate);
    for (let i = 0; i < byStart.length; i++) for (let j = i + 1; j < byStart.length && byStart[j].startDate - byStart[i].startDate <= 15 * 60000; j++) {
        const a = byStart[i], b = byStart[j];
        if (a._parserConfig === b._parserConfig) continue;
        if (!next.core.isAggregatorRecord(a) && !next.core.isAggregatorRecord(b)) continue;
        const was = quiet(() => base.core.getSameEventIdentitySignal(a, b) || base.core.getSameEventIdentitySignal(b, a));
        const now = quiet(() => next.core.getSameEventIdentitySignal(a, b) || next.core.getSameEventIdentitySignal(b, a));
        if (!was && now) bump(folds, [a.title, b.title].sort().join(' || ') + '|' + (a.bar || a.address || b.bar || b.address), { a: `${a.title} [${a._parserConfig && a._parserConfig.name}] @ ${a.bar || a.address}`, b: `${b.title} [${b._parserConfig && b._parserConfig.name}] @ ${b.bar || b.address}`, day: a.startDate.toISOString().slice(0, 16), signal: now }, f);
        if (was && !now) bump(folds, 'LOST ' + a.title + b.title, { a: a.title, b: b.title, day: '', signal: 'LOST ' + was }, f);
    }
    // (c)
    const listings = quiet(() => next.core.buildFirstPartyVenueListings(r.parserResults));
    const firstPartyKeys = new Set(records.filter(e => !next.core.isAggregatorRecord(e)).map(e => `${String(e.title).toLowerCase()}|${e.startDate instanceof Date ? e.startDate.toISOString().slice(0, 10) : ''}`));
    for (const e of records) {
        if (!next.core.isAggregatorRecord(e)) continue;
        const runNow = new Date(f.slice(0,4)+'-'+f.slice(4,6)+'-'+f.slice(6,8)+'T'+f.slice(9,11)+':'+f.slice(11,13)+':00Z');
        const hit = quiet(() => next.core.findVenueOtherNights(e, listings, { now: runNow }));
        if (!hit) continue;
        const day = next.core.normalizeEventDateLocal(e.startDate, e.timezone || null);
        bump(venue, `${e.title}|${day}|${e.bar}`, { title: e.title, day, bar: e.bar || '', agg: e._parserConfig.name, source: hit.source, nights: hit.nights.map(n => `${n.title} ${n.day}`).join('; '), horizon: hit.horizonDay }, f);
    }
    // (d)
    for (const e of r.analyzedEvents || []) if (e && e._slotTakeover && e._parserConfig && String(e._parserConfig.siteRole || '') === 'aggregator') bump(slots, `${e.title}|${String(e.startDate).slice(0, 10)}`, { title: e.title, day: String(e.startDate).slice(0, 10), from: e._slotTakeover.from, agg: e._parserConfig.name }, f);
}
out(`runs ${files.length} (${files[0]} … ${files[files.length - 1]})`);
out('\n== (a) titles newly read as closure notices =='); for (const h of closures.values()) out(`${h.runs.size}x\t${h.kind}\t"${h.title}"\t${h.bar}\t${h.day}`);
out('\n== (b) pairs the fold now joins =='); for (const h of folds.values()) out(`${h.runs.size}x\t${h.signal}\t${h.day}\t${h.a}  <->  ${h.b}`);
out('\n== (c) aggregator copies the venue lists on another night =='); for (const h of [...venue.values()].sort((x, y) => x.day.localeCompare(y.day))) out(`${h.runs.size}x\t${h.agg}\t"${h.title}"\t${h.day}\t${h.bar}\t← ${h.source}: ${h.nights} (through ${h.horizon})`);
out('\n== (d) aggregator slot takeovers (now yield) =='); for (const h of slots.values()) out(`${h.runs.size}x\t${h.agg}\t"${h.title}"\t${h.day}\t← ${h.from}`);
