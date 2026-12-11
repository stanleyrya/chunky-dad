// Replay a bear-check rule: repo A (base checkout) vs repo B (the branch) over the last N saved runs.
// Stage 1 (no AI): every kept + dropped record; the keyword tier and the poster-at-a-bear-bar rule on both.
// A record the saved run kept with a plain "unsure" flag is a candidate too (the unsure-with-nothing-in-hand rule).
// Stage 2 (AI answer cache, then the live local model): the full decision, with the owner's verdict
// store, for every record stage 1 says differs. Reads the runs; writes only under <outDir>
// (kw-rows.json = one row per distinct record with both decisions and both fates — keep, flag, drop or hold —
// fresh-answers.ndjson = new AI answers).
//   CHUNKY_SHARED_STORAGE_DIR=<data clone> node replay-bear-tier.js <repoA> <repoB> <outDir> [N]
// Run it behind an offline preload (see the skill): only the local AI servers may be reached.
const fs = require('fs'); const path = require('path');
const [repoA, repoB, OUT] = process.argv.slice(2); const N = +process.argv[5] || 12;
const RUNS = process.env.CHUNKY_RUNS_DIR || path.join(process.env.HOME, 'Library/Mobile Documents/com~apple~CloudDocs/chunky-dad-data/runs');
const queue = require(path.join(repoB, 'tools/review-queue'));
const shape = require(path.join(repoB, 'tools/event-shape'));
const SC = { A: require(path.join(repoA, 'scripts/shared-core')).SharedCore, B: require(path.join(repoB, 'scripts/shared-core')).SharedCore };
const ES = { A: require(path.join(repoA, 'scripts/event-schema')).EventSchema, B: require(path.join(repoB, 'scripts/event-schema')).EventSchema };
const { WebAdapter } = require(path.join(repoB, 'scripts/adapters/web-adapter'));
const root = queue.resolveSharedRoot();
const cache = new Map(); const key = (label, prompt) => `${label}\n${prompt}`;
for (const pass of ['bear-check', 'tag-check', 'audience-check']) {
    const dir = path.join(root, 'storage', 'ai-responses', pass); let names = [];
    try { names = fs.readdirSync(dir); } catch (_) {}
    const newest = new Map();
    for (const name of names) { if (!name.endsWith('.json')) continue;
        try { const entry = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
            const prompt = entry.request && entry.request.prompt; const text = entry.response && entry.response.text;
            if (typeof prompt !== 'string' || typeof text !== 'string') continue;
            const k = key(pass, prompt);
            if (!newest.has(k) || String(entry.cachedAt) > newest.get(k)) { newest.set(k, String(entry.cachedAt)); cache.set(k, text); }
        } catch (_) {} }
}
const seeded = cache.size; const freshPath = path.join(OUT, 'fresh-answers.ndjson');
try { for (const line of fs.readFileSync(freshPath, 'utf8').split('\n')) { if (!line.trim()) continue; const row = JSON.parse(line); cache.set(key(row.label, row.prompt), row.text); } } catch (_) {}
const stats = { hit: 0, live: 0 };
const responseCache = {
    read: async (aiConfig, prompt, label) => { const hit = cache.get(key(label, prompt)); if (hit !== undefined) stats.hit += 1; return hit === undefined ? null : hit; },
    write: async (aiConfig, prompt, label, text) => { stats.live += 1; cache.set(key(label, prompt), text); fs.appendFileSync(freshPath, JSON.stringify({ label, prompt, text }) + '\n'); },
    stats: {}
};
const flyers = shape.getFlyerTextIndex(root);
const lookup = (imageUrl) => { const hit = flyers.lookup(imageUrl); return hit && hit.text ? { text: hit.text, classification: hit.classification || '' } : null; };
const log = console.log;
(async () => {
    const web = new WebAdapter({}); const config = await web.loadConfiguration();
    const adapter = { postJson: (...args) => web.postJson(...args) };
    const makeCore = (arm, verdicts) => {
        const core = new SC[arm](config.cities, { eventSchema: ES[arm], bars: config.bars || {}, promoters: config.promoters || [], festivals: Array.isArray(config.festivals) ? config.festivals : [] });
        if (verdicts) core.bearVerdicts = queue.loadBearVerdicts(queue.getBearVerdictsPath(root));
        core.aiResponseCache = responseCache; core.setFlyerEvidenceLookup(lookup); return core;
    };
    const cores = { A: makeCore('A', true), B: makeCore('B', true) };
    const parserConfigs = new Map();
    for (const parser of config.parsers || []) parserConfigs.set(parser.name, cores.A.resolveEffectiveParserConfig(parser, config));
    const hostOf = (u) => { try { return new URL(u).host.replace(/^www\./, ''); } catch (_) { return ''; } };
    const strip = (event) => { const copy = JSON.parse(JSON.stringify(event)); for (const f of ['isBearEvent', 'bearSource', 'bearReview', 'tags', '_bearKeywords', '_pictureScene', '_descriptionChromeSentences', '_bearFlyerEvidence']) delete copy[f]; return copy; };
    const files = fs.readdirSync(RUNS).filter(f => /^\d{8}-\d{6}\.json$/.test(f)).sort().slice(-N);
    const candidates = new Map(); const tally = { runs: 0, records: 0, kept: 0, dropped: 0, stage1Differs: 0 };
    const stage1 = (core, event, matched) => {
        const tier = core.classifyBearKeywordMatch(event, matched); const poster = core.getPosterBearSceneBar(event);
        return `${tier.shortCircuit ? 'settles' : 'defers'}|${poster ? 'poster:' + poster.words.join(',') : ''}`;
    };
    for (const file of files) {
        let run; try { run = JSON.parse(fs.readFileSync(path.join(RUNS, file), 'utf8')); } catch (_) { continue; }
        tally.runs += 1;
        const groups = new Map(); const group = (name) => { if (!groups.has(name)) groups.set(name, []); return groups.get(name); };
        const byHost = new Map();
        for (const result of run.parserResults || []) {
            for (const event of result.events || []) if (parserConfigs.has(result.name)) group(result.name).push({ was: 'kept', wasSource: event.bearSource || (event.bearReview ? `flag: ${event.bearReview}` : ''), unsureFlag: /^unsure — ai:/.test(event.bearReview || ''), event: strip(event) });
            for (const url of (result.config && result.config.urls) || []) { const host = hostOf(typeof url === 'string' ? url : url && url.url); if (!host) continue; if (!byHost.has(host)) byHost.set(host, []); if (!byHost.get(host).includes(result.name)) byHost.get(host).push(result.name); }
        }
        for (const dropped of run.bearDroppedEvents || []) {
            if (!dropped.event) continue;
            const name = (byHost.get(String(dropped.host || '').replace(/^www\./, '')) || []).filter(n => parserConfigs.has(n))[0];
            if (name) group(name).push({ was: 'dropped', wasSource: String(dropped.reason || '').slice(0, 160), event: strip(dropped.event) });
        }
        console.log = () => {};
        for (const [name, members] of groups) {
            const per = {};
            for (const arm of ['A', 'B']) {
                const events = members.map(m => JSON.parse(JSON.stringify(m.event)));
                cores[arm].applyDescriptionChromeFlags(events); await cores[arm].applyFlyerTextEvidence(events, null);
                per[arm] = events;
            }
            members.forEach((member, i) => {
                tally.records += 1; tally[member.was] += 1;
                const text = (e) => `${e.title || ''} ${(e._statedTitles || []).join(' ')} ${e.description || ''} ${e.bar || ''}`;
                const a = stage1(cores.A, per.A[i], cores.A.matchBearKeywords(text(per.A[i])));
                const b = stage1(cores.B, per.B[i], cores.B.matchBearKeywords(text(per.B[i])));
                if (a === b && !member.unsureFlag) return;
                tally.stage1Differs += 1;
                const e = member.event; const k = `${name}|${e.title}|${e.bar}|${e.image || ''}|${String(e.description || '').slice(0, 80)}`;
                if (!candidates.has(k)) candidates.set(k, { parser: name, was: {}, runs: 0, last: file.slice(0, 15), stage1: { A: a, B: b }, flyer: cores.B.getFlyerTextEvidence(per.B[i]), events: {} });
                const c = candidates.get(k); c.runs += 1; c.last = file.slice(0, 15); c.was[`${member.was}:${member.wasSource}`.slice(0, 80)] = 1;
                // keep the flyer evidence with the event for stage 2
                c.events = { A: per.A[i], B: per.B[i] }; c.flyers = { A: cores.A.getFlyerTextEvidence(per.A[i]), B: cores.B.getFlyerTextEvidence(per.B[i]) };
            });
        }
        console.log = log;
        log(`${file}: candidates so far ${candidates.size}`);
    }
    log(JSON.stringify(tally));
    const rows = []; let done = 0;
    for (const [k, c] of candidates) {
        const row = { parser: c.parser, title: c.events.B.title, bar: c.events.B.bar || '', city: c.events.B.city || '', runs: c.runs, last: c.last, was: Object.keys(c.was), stage1: c.stage1, flyer: String(c.flyers.B || '').replace(/\n/g, ' / ').slice(0, 300), description: String(c.events.B.description || '').slice(0, 200) };
        for (const arm of ['A', 'B']) {
            const core = cores[arm]; const event = c.events[arm];
            if (c.flyers[arm]) { if (!core._flyerEvidenceByEvent) core._flyerEvidenceByEvent = new WeakMap(); core._flyerEvidenceByEvent.set(event, c.flyers[arm]); }
            const lines = []; console.log = (...args) => { const line = args.join(' '); if (/NAME, NOT NIGHT|POSTER AT A BEAR BAR|🤝/.test(line)) lines.push(line); };
            let d; try { d = await core.computeBearCheckDecision(event, parserConfigs.get(c.parser), adapter); } catch (error) { d = { result: 'error', provenance: String(error && error.message) }; }
            console.log = log;
            // What filterBearEvents does with the decision (twin rescue aside).
            const config = parserConfigs.get(c.parser); const trusted = core.getEventBearTrust(event, config).trusted;
            const fate = d.result === 'bear' || d.result === 'tagged' ? 'keep' : d.result === 'maybe' ? 'hold'
                : (d.result === 'not_bear' && (!trusted || d.manualStore === true)) || core.isAggregatorShrug(d, trusted, config)
                    || (typeof core.isEmptyHandedUnsure === 'function' && core.isEmptyHandedUnsure(d, event, config)) ? 'drop' : 'flag';
            row[arm] = { fate, result: d.result, provenance: String(d.provenance || '').slice(0, 260), tags: (d.tags || []).join(','), manual: d.manualStore === true || undefined, lines };
        }
        rows.push(row); done += 1;
        if (done % 10 === 0) { log(`${new Date().toISOString().slice(11, 19)} ${done}/${candidates.size} hits ${stats.hit} live ${stats.live}`); fs.writeFileSync(path.join(OUT, 'kw-rows.json'), JSON.stringify({ tally, rows }, null, 1)); }
    }
    fs.writeFileSync(path.join(OUT, 'kw-rows.json'), JSON.stringify({ tally, seeded, stats, rows }, null, 1));
    log(`done: ${rows.length} candidates, seeded ${seeded}, hits ${stats.hit}, live ${stats.live}`);
})().catch(error => { console.error('FAILED', error); process.exit(1); });
