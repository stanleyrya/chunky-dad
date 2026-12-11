// Replay the two "the owner already decided this night" rules over saved runs. Read-only.
//   node replay-owner-memory.js <repo> [--runs 33] [--root <data root>]
// (a) REMOVED NIGHTS (SharedCore.withholdRemovedNights): per run, with the approved removals the
//     decision store held BEFORE that run started, which NEW proposals are the removed night —
//     held back (only a listing site states it) or proposed and marked (a first-party source).
//     `--what-if-manual` also counts the assistant's manual remove cards as removals, to size
//     the class the rule leaves out (their reason is free text, not a source's statement).
// (b) ONE NIGHT, ONE VERDICT (SharedCore.carryOwnerVerdictsAcrossCopies): per run, every kept
//     record that is the same night as a record the owner's stored verdict dropped (it would
//     leave the plan), and every dropped record that is the same night as one he kept.
// Every hit prints with the record it met and the identity rung, so a wrong pairing is visible.
const fs = require('fs'), path = require('path');
const repo = process.argv[2];
const arg = (name, fallback) => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : fallback; };
const RUN_COUNT = Number(arg('--runs', 33)) || 33;
const ROOT = arg('--root', process.env.HOME + '/Library/Mobile Documents/com~apple~CloudDocs/chunky-dad-data');
const WHAT_IF_MANUAL = process.argv.includes('--what-if-manual');
const { SharedCore } = require(path.join(repo, 'scripts/shared-core'));
const { EventSchema } = require(path.join(repo, 'scripts/event-schema'));
const out = console.log; const quiet = (fn) => { console.log = () => {}; try { return fn(); } finally { console.log = out; } };
const revive = (e) => { for (const k of ['startDate', 'endDate']) if (typeof e[k] === 'string' && e[k]) e[k] = new Date(e[k]); return e; };
const runTime = (f) => Date.parse(`${f.slice(0, 4)}-${f.slice(4, 6)}-${f.slice(6, 8)}T${f.slice(9, 11)}:${f.slice(11, 13)}:${f.slice(13, 15)}`);
const decisions = JSON.parse(fs.readFileSync(path.join(ROOT, 'owner-decisions.json'), 'utf8')).decisions || [];
let ledger = {}; try { ledger = JSON.parse(fs.readFileSync(path.join(ROOT, 'written-ledger.json'), 'utf8')).entries || {}; } catch (_) {}
const files = fs.readdirSync(path.join(ROOT, 'runs')).filter(f => /^\d{8}-\d{6}\.json$/.test(f)).sort().slice(-RUN_COUNT);
const removed = new Map(), stated = new Map(), demoted = new Map(), settled = new Map(), bothWays = [];
const bump = (map, key, value, run) => { if (!map.has(key)) map.set(key, { ...value, runs: [] }); map.get(key).runs.push(run); };
const isCard = (core, e) => quiet(() => core.isOwnerReviewCandidate(e));
let proposals = 0, slotOnly = 0;
for (const f of files) {
    let run; try { run = JSON.parse(fs.readFileSync(path.join(ROOT, 'runs', f), 'utf8')); } catch (_) { continue; }
    const config = run.config || {};
    const core = quiet(() => new SharedCore(config.cities || {}, { eventSchema: EventSchema, bars: config.bars || {}, promoters: config.promoters || [], festivals: Array.isArray(config.festivals) ? config.festivals : [] }));
    const at = runTime(f);
    const analyzed = (run.analyzedEvents || []).filter(e => e && typeof e === 'object').map(e => revive({ ...e }));
    proposals += analyzed.filter(e => isCard(core, e)).length;
    // (a) the store as it stood when the run started
    const known = decisions.filter(d => d && Date.parse(d.stampedAt) < at).map(d => (WHAT_IF_MANUAL && d.kind === 'manual' && d.snapshot && d.snapshot.action === 'remove'
        ? { ...d, kind: 'gone', snapshot: { ...d.snapshot, reason: 'gone', proof: { detail: `manual card: ${String(d.snapshot.why || '').slice(0, 60)}` } } } : d));
    const removals = SharedCore.buildApprovedRemovals(known, ledger, { now: at });
    core.bearVerdicts = [];
    const lines = [];
    const log = console.log; console.log = (line) => { if (/REMOVED NIGHT/.test(String(line))) lines.push(String(line)); };
    let result; try { result = core.withholdRemovedNights(analyzed.slice(), removals, { now: at }); } finally { console.log = log; }
    for (const entry of result.withheld) bump(removed, `${entry.title}|${String(entry.startDate instanceof Date ? entry.startDate.toISOString() : entry.startDate).slice(0, 10)}|${entry.venue}`, { title: entry.title, venue: entry.venue, source: entry.removedNight.source, why: entry.reason, by: entry.removedNight.matchedBy, card: isCard(core, entry.event) }, f);
    for (const line of lines.filter(l => /↩️/.test(l))) bump(stated, line.replace(/^.*REMOVED NIGHT: /, ''), { line }, f);
    // (b)
    const kept = analyzed.slice();
    const dropped = (run.bearDroppedEvents || []).filter(d => d && d.event && typeof d.event === 'object').map(d => ({ ...d, event: revive({ ...d.event }), ownerVerdictVia: undefined }));
    const carried = quiet(() => core.carryOwnerVerdictsAcrossCopies(kept, dropped));
    for (const entry of carried.demoted) {
        const via = entry.ownerVerdictVia;
        bump(demoted, `${entry.title}|${String(entry.event.startDate.toISOString()).slice(0, 10)}|${entry.venue}`, { title: entry.title, venue: entry.venue, source: (entry.event._parserConfig && entry.event._parserConfig.name) || '?', action: entry.event._action || '', card: isCard(core, entry.event), bearSource: entry.event.bearSource || '', via: `${via.verdict} ${via.stampedAt} on "${via.title}" @ ${via.venue}`, signal: `${via.signal}: ${via.fact}` }, f);
    }
    for (const entry of dropped.filter(d => d.ownerVerdictVia)) bump(settled, `${entry.title}|${entry.venue}`, { title: entry.title, venue: entry.venue, reason: String(entry.reason || '').slice(0, 70), via: `${entry.ownerVerdictVia.verdict} on "${entry.ownerVerdictVia.title}"`, signal: `${entry.ownerVerdictVia.signal}: ${entry.ownerVerdictVia.fact}` }, f);
    if (carried.bothWays) bothWays.push(`${f}: ${carried.bothWays}`);
    slotOnly += carried.slotOnly || 0;
}
const span = (runs) => `${runs.length}x (${runs[0].slice(0, 13)}${runs.length > 1 ? ` … ${runs[runs.length - 1].slice(0, 13)}` : ''})`;
out(`runs ${files.length} (${files[0]} … ${files[files.length - 1]}); ${proposals} cards over those runs; ${decisions.filter(d => d.kind === 'gone' && d.verdict === 'approve').length} approved removal card(s) in the store${WHAT_IF_MANUAL ? ' (+ manual remove cards, what-if)' : ''}`);
out('\n== (a) listing-site copies of a removed night, not proposed again ==');
for (const h of removed.values()) out(`${span(h.runs)}\t${h.card ? 'CARD' : 'no card'}\t"${h.title}" @ ${h.venue} [${h.source}] — ${h.by}\n\t${h.why}`);
out(`total: ${removed.size} night(s), ${[...removed.values()].reduce((n, h) => n + h.runs.length, 0)} run-rows`);
out('\n== (a) removed nights a first-party source states again / the owner brought back (proposed, marked) ==');
for (const h of stated.values()) out(`${span(h.runs)}\t${h.line.slice(0, 260)}`);
out('\n== (b) kept copies of a night the stored verdict dropped on another record (leave the plan) ==');
for (const h of [...demoted.values()].sort((x, y) => x.title.localeCompare(y.title))) out(`${span(h.runs)}\t${h.card ? 'CARD' : 'no card'}\t${h.action}\t"${h.title}" @ ${h.venue} [${h.source}; ${h.bearSource}]\n\t← ${h.via} (${h.signal})`);
out(`total: ${demoted.size} record(s), ${[...demoted.values()].filter(h => h.card).length} of them cards`);
out('\n== (b) dropped copies of a night the owner kept on another record (settled, nothing asked) ==');
for (const h of [...settled.values()].sort((x, y) => x.title.localeCompare(y.title))) out(`${span(h.runs)}\t"${h.title}" @ ${h.venue} — ${h.reason}\n\t← ${h.via} (${h.signal})`);
out(`total: ${settled.size}`);
out(`\nfold-only pairings left alone (a shared slot or name, no hard fact): ${slotOnly} over the runs`);
if (bothWays.length) out(`\nheld both ways (nothing changed): ${bothWays.join('; ')}`);
