// Replay the curated-door rules (fix wave 2026-12-11d) over saved runs. Read-only.
//   node replay-door-rules.js <repo> [--runs 12]
// With the tree's own data/bars, over every kept and dropped record:
// (a) records that name NO venue whose address is the door of exactly one
//     curated bar of their city (SharedCore.findCuratedBarsAtDoor): the
//     name each would now take — read every pair, a party at another
//     business of the same building must not be in the list;
// (b) records at a door two curated bars share (none is picked);
// (c) records whose bar is a curated bar their TITLE carries while their own
//     address is another street door (BarDataNormalizer.isAnotherStreetDoor):
//     the title rung no longer names them — each must be a host's brand over
//     another place, never a party at the bar itself;
// (d) saved nights (merges) that gain a bar: how many are a blank filled at
//     the saved record's own door (SharedCore.isBarNameForSavedDoor, no
//     card) and how many stay cards.
const fs = require('fs'), path = require('path');
const repo = process.argv[2];
const runsArg = process.argv.indexOf('--runs'); const RUN_COUNT = runsArg > 0 ? Number(process.argv[runsArg + 1]) || 12 : 12;
const RUNS = process.env.CHUNKY_RUNS_DIR || (process.env.HOME + '/Library/Mobile Documents/com~apple~CloudDocs/chunky-dad-data/runs/');
if (!repo) { console.log('usage: node replay-door-rules.js <repo> [--runs 12]'); process.exit(1); }
const out = console.log; const quiet = (fn) => { console.log = () => {}; try { return fn(); } finally { console.log = out; } };
const queue = require(path.join(repo, 'tools/review-queue'));
const { BarDataNormalizer } = require(path.join(repo, 'scripts/normalizers'));
const bars = quiet(() => queue.loadCuratedBars(repo));
const files = fs.readdirSync(RUNS).filter(f => /^\d{8}-\d{6}\.json$/.test(f)).sort().slice(-RUN_COUNT);
const fills = new Map(), shared = new Map(), unnamed = new Map(); const merges = { noCard: 0, card: 0 }; const cardPairs = new Map();
const note = (map, key, run) => { if (!map.has(key)) map.set(key, new Set()); map.get(key).add(run); };
const letters = (value) => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
for (const file of files) {
    const raw = JSON.parse(fs.readFileSync(path.join(RUNS, file), 'utf8')); const run = raw.results || raw;
    const core = quiet(() => queue.createDeckCore(run, { curatedBars: bars }));
    const normalizer = new BarDataNormalizer(core);
    const records = [...(run.analyzedEvents || []), ...(run.bearDroppedEvents || [])];
    quiet(() => {
        for (const event of records) {
            if (!event || typeof event !== 'object') continue;
            const cityBars = core.getCuratedCityBars(event.city);
            if (!cityBars) continue;
            const bar = typeof event.bar === 'string' ? event.bar.trim() : '';
            const address = typeof event.address === 'string' ? event.address.trim() : '';
            if (!bar && address) {
                const atDoor = core.findCuratedBarsAtDoor(cityBars, address, event.location);
                if (atDoor.length === 1) note(fills, `${event.city} | ${atDoor[0].name} ← "${event.title}" @ ${address}  (curated: ${atDoor[0].address})`, file);
                if (atDoor.length > 1) note(shared, `${event.city} | ${atDoor.map(b => b.name).join(' + ')} ← "${event.title}" @ ${address}`, file);
            }
            if (bar && address && typeof event.title === 'string' && event.title.length <= 50) {
                const named = core.findCuratedBarByExactName(cityBars, bar);
                if (named && letters(named.name).length > 3 && letters(event.title).includes(letters(named.name)) && normalizer.isAnotherStreetDoor(address, named.address)) {
                    note(unnamed, `${event.city} | ${named.name} ✗ "${event.title}" @ ${address}  (curated: ${named.address})`, file);
                }
            }
            if (event._action === 'merge' && event._mergeDiff && Array.isArray(event._mergeDiff.added) && event._mergeDiff.added.some(entry => entry && entry.key === 'bar')) {
                const change = core.getOwnerReviewBarChange(event);
                if (change) { merges.card++; note(cardPairs, `${event.city} | "${event.title}" ∅ → ${change.to}`, file); } else merges.noCard++;
            }
        }
    });
}
const print = (title, map) => { out(`\n${title}: ${map.size}`); for (const [key, runs] of [...map].sort((a, b) => b[1].size - a[1].size)) out(`  ${String(runs.size).padStart(2)}/${files.length}  ${key}`); };
out(`runs: ${files[0]} … ${files[files.length - 1]} (${files.length})`);
print('(a) no venue named, at the door of exactly one curated bar — would take its name', fills);
print('(b) no venue named, at a door two curated bars share — none picked', shared);
print('(c) bar from the title, own address is another street door — no longer named', unnamed);
out(`\n(d) saved nights gaining a bar: ${merges.noCard} a blank filled at the saved door (no card), ${merges.card} still a card`);
print('    still a card', cardPairs);
