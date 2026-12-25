#!/usr/bin/env node
// Compare the curated bars (data/bars/*.json) with the OpenStreetMap place
// records at their pins, and fill blank websites from them.
//
//   node osm-bars.js fetch  <cacheDir>            one slow Overpass request per city, cached
//   node osm-bars.js report <cacheDir>            counts: what OpenStreetMap knows about our bars
//   node osm-bars.js fill   <cacheDir> [--write]  propose (or write) websites for bars that have none
//
// The cache directory holds downloaded data: keep it outside the repo and
// empty of anything else. Nothing here reads Instagram or Facebook.
'use strict';
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const BARS_DIR = path.join(REPO, 'data', 'bars');
const OVERPASS = 'https://overpass-api.de/api/interpreter';
const USER_AGENT = 'bar-data-check/1.0';
const SEARCH_METRES = 60;   // how far around a pin Overpass is asked
const MATCH_METRES = 80;    // how far a matched place may sit from the pin
const REQUEST_GAP_MS = 6000;
// Words that carry no identity in a venue name.
const FILLER = new Set(['the', 'bar', 'club', 'nightclub', 'night', 'pub', 'lounge', 'saloon', 'tavern', 'and', 'of']);
const NAME_TAGS = ['name', 'alt_name', 'old_name', 'short_name', 'official_name', 'name:en', 'loc_name'];
// A profile on one of these is not the venue's own site, and a bar's website
// host tells the scraper "this site belongs to this bar".
const PLATFORM_HOSTS = /(^|\.)(facebook|instagram|fb|twitter|x|tiktok|linktr|youtube|yelp|tripadvisor|foursquare|google|untappd)\.[a-z.]+$/;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const tokens = s => String(s || '').normalize('NFKD').replace(/[^\x00-\x7f]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const nameKey = s => tokens(s).join('');
const coreTokens = s => tokens(s).filter(t => !FILLER.has(t));
const subset = (a, b) => a.every(t => b.includes(t));
const hostOf = url => { try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch (e) { return ''; } };

function metres(lat1, lon1, lat2, lon2) {
    const rad = d => d * Math.PI / 180;
    const x = rad(lon2 - lon1) * Math.cos(rad((lat1 + lat2) / 2));
    return 6371000 * Math.hypot(x, rad(lat2 - lat1));
}

function loadCities() {
    return fs.readdirSync(BARS_DIR).filter(f => f.endsWith('.json')).sort().map(f => {
        const file = path.join(BARS_DIR, f);
        const text = fs.readFileSync(file, 'utf8');
        return { city: f.slice(0, -5), file, text, bars: JSON.parse(text) };
    });
}

function pinOf(bar) {
    const parts = String(bar.coordinates || '').split(',').map(p => parseFloat(p));
    return parts.length === 2 && parts.every(Number.isFinite) ? { lat: parts[0], lon: parts[1] } : null;
}

async function fetchCities(cacheDir) {
    fs.mkdirSync(cacheDir, { recursive: true });
    for (const { city, bars } of loadCities()) {
        const out = path.join(cacheDir, `${city}.json`);
        if (fs.existsSync(out) && fs.statSync(out).size > 50) continue;
        const pins = bars.map(pinOf).filter(Boolean);
        if (!pins.length) continue;
        const query = `[out:json][timeout:60];(${pins.map(p => `nwr(around:${SEARCH_METRES},${p.lat},${p.lon})[name];`).join('')});out tags center;`;
        let saved = false;
        for (let attempt = 1; attempt <= 4 && !saved; attempt++) {
            try {
                const res = await fetch(OVERPASS, { method: 'POST', headers: { 'User-Agent': USER_AGENT, 'Content-Type': 'application/x-www-form-urlencoded' }, body: `data=${encodeURIComponent(query)}`, signal: AbortSignal.timeout(90000) });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const body = await res.text();
                JSON.parse(body);
                fs.writeFileSync(out, body);
                saved = true;
                console.log(`${city}: ${pins.length} pins, saved`);
            } catch (e) {
                console.log(`${city}: attempt ${attempt} failed (${String(e.message).slice(0, 60)})`);
                await sleep(20000);
            }
        }
        await sleep(REQUEST_GAP_MS);
    }
}

// The OpenStreetMap place for one bar: within MATCH_METRES of our pin and
// sharing its name. `exact` = the same letters; otherwise one name's words
// (fillers dropped) all appear in the other's.
function matchBar(bar, elements) {
    const pin = pinOf(bar);
    if (!pin) return null;
    const key = nameKey(bar.name);
    const core = coreTokens(bar.name);
    let best = null;
    for (const el of elements) {
        const tags = el.tags || {};
        const lat = el.lat !== undefined ? el.lat : (el.center || {}).lat;
        const lon = el.lon !== undefined ? el.lon : (el.center || {}).lon;
        if (lat === undefined || lon === undefined) continue;
        const away = metres(pin.lat, pin.lon, lat, lon);
        if (away > MATCH_METRES) continue;
        let score = 0;
        for (const tag of NAME_TAGS) {
            for (const part of String(tags[tag] || '').split(';')) {
                if (!part.trim()) continue;
                const partCore = coreTokens(part);
                if (key && nameKey(part) === key) score = Math.max(score, 2);
                else if (core.length && partCore.length && (subset(core, partCore) || subset(partCore, core))) score = Math.max(score, 1);
            }
        }
        if (score && (!best || score > best.score || (score === best.score && away < best.away))) best = { score, away, tags };
    }
    return best && { exact: best.score === 2, metres: Math.round(best.away), tags: best.tags };
}

function matchAll(cacheDir) {
    const rows = [];
    for (const { city, file, bars } of loadCities()) {
        const cache = path.join(cacheDir, `${city}.json`);
        const elements = fs.existsSync(cache) ? (JSON.parse(fs.readFileSync(cache, 'utf8')).elements || []) : null;
        for (const bar of bars) {
            rows.push({ city, file, bar, fetched: !!elements, match: elements ? matchBar(bar, elements) : null });
        }
    }
    return rows;
}

function report(cacheDir) {
    const rows = matchAll(cacheDir);
    const matched = rows.filter(r => r.match);
    const has = tag => matched.filter(r => r.match.tags[tag] || r.match.tags[`contact:${tag}`]).length;
    console.log(`bars ${rows.length} | not fetched ${rows.filter(r => !r.fetched).length} | found ${matched.length} (exact name ${matched.filter(r => r.match.exact).length}) | not found ${rows.filter(r => r.fetched && !r.match).length}`);
    console.log(`website ${has('website')} | opening_hours ${has('opening_hours')} | phone ${has('phone')} | other names ${matched.filter(r => ['alt_name', 'old_name', 'short_name', 'official_name'].some(t => r.match.tags[t])).length}`);
    console.log('\nNot found in OpenStreetMap:');
    for (const r of rows.filter(x => x.fetched && !x.match)) console.log(`  ${r.city}: ${r.bar.name}`);
    console.log('\nSpelled differently there:');
    for (const r of matched.filter(x => !x.match.exact)) console.log(`  ${r.city}: ${r.bar.name}  ~  ${r.match.tags.name} (${r.match.metres} m)`);
}

// Does the site answer, and is it still the same site? A parked or sold
// domain usually redirects to another host.
async function siteAnswers(url) {
    try {
        const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; bar-data-check/1.0)' }, redirect: 'follow', signal: AbortSignal.timeout(20000) });
        const finalHost = hostOf(res.url);
        if (finalHost !== hostOf(url)) return { ok: false, why: `redirects to ${finalHost}` };
        if (res.status >= 400) return { ok: false, why: `HTTP ${res.status}` };
        return { ok: true, finalUrl: res.url };
    } catch (e) {
        return { ok: false, why: `no answer (${String(e.cause && e.cause.code || e.name || e.message).slice(0, 40)})` };
    }
}

async function fill(cacheDir, write) {
    const rows = matchAll(cacheDir);
    const applied = [];
    const skipped = [];
    for (const r of rows) {
        if (!r.match || String(r.bar.website || '').trim()) continue;
        const tags = r.match.tags;
        const raw = String(tags.website || tags['contact:website'] || '').split(';')[0].trim();
        if (!raw) continue;
        const url = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
        const host = hostOf(url);
        const skip = why => skipped.push({ city: r.city, bar: r.bar.name, url, why });
        if (!host) { skip('not a web address'); continue; }
        if (PLATFORM_HOSTS.test(host)) { skip('a profile on a platform, not the venue\'s own site'); continue; }
        if (tags.brand || tags['brand:wikidata']) { skip(`a chain's site (${tags.brand || tags['brand:wikidata']})`); continue; }
        // A page two folders deep is a listing on someone else's site
        // (a hotel group, a pub company, a city guide), not the venue's own.
        let depth = 0;
        try { depth = new URL(url).pathname.split('/').filter(Boolean).length; } catch (e) { /* handled above */ }
        if (depth > 1) { skip('a page inside a larger site'); continue; }
        // The host must not already belong to a bar in another city: the
        // scraper reads "one host, two cities" as an ambiguous site.
        const elsewhere = rows.find(o => o.city !== r.city && hostOf(o.bar.website || '') === host);
        if (elsewhere) { skip(`host already belongs to ${elsewhere.bar.name} (${elsewhere.city})`); continue; }
        // One name on two doors in one city is a chain's branches, and a
        // shared site cannot be claimed for one door.
        const pin = pinOf(r.bar);
        const core = coreTokens(r.bar.name);
        const branch = rows.find(o => {
            if (o === r || o.city !== r.city) return false;
            const otherPin = pinOf(o.bar);
            const otherCore = coreTokens(o.bar.name);
            if (!pin || !otherPin || !core.length || !otherCore.length) return false;
            return (subset(core, otherCore) || subset(otherCore, core)) && metres(pin.lat, pin.lon, otherPin.lat, otherPin.lon) > 100;
        });
        if (branch) { skip(`shares its name with another door in this city (${branch.bar.name})`); continue; }
        const alive = await siteAnswers(url);
        if (!alive.ok) { skip(alive.why); continue; }
        const finalUrl = new URL(alive.finalUrl);
        const website = `${finalUrl.protocol}//${finalUrl.host}${depth ? new URL(url).pathname.replace(/\/$/, '') : ''}`;
        applied.push({ city: r.city, file: r.file, bar: r.bar, website, exact: r.match.exact, osmName: tags.name, metres: r.match.metres });
    }
    console.log(`Websites to fill: ${applied.length}`);
    for (const a of applied) console.log(`  ${a.city}: ${a.bar.name} -> ${a.website}${a.exact ? '' : `   [named "${a.osmName}" there, ${a.metres} m]`}`);
    console.log(`\nLeft alone: ${skipped.length}`);
    for (const s of skipped) console.log(`  ${s.city}: ${s.bar} | ${s.url} | ${s.why}`);
    if (!write) { console.log('\nDry run. Add --write to edit data/bars.'); return; }
    const byFile = new Map();
    for (const a of applied) byFile.set(a.file, (byFile.get(a.file) || []).concat(a));
    for (const [file, list] of byFile) {
        const text = fs.readFileSync(file, 'utf8');
        const bars = JSON.parse(text).map(bar => {
            const hit = list.find(a => a.bar.name === bar.name && a.bar.coordinates === bar.coordinates);
            if (!hit) return bar;
            // `website` sits after the last of these that the record has,
            // the order tools/sync-bars.js writes.
            const anchor = ['coordinates', 'address', 'city', 'name'].find(k => k in bar);
            const next = {};
            for (const k of Object.keys(bar)) { next[k] = bar[k]; if (k === anchor) next.website = hit.website; }
            return next;
        });
        fs.writeFileSync(file, JSON.stringify(bars, null, 2) + (text.endsWith('\n') ? '\n' : ''));
    }
    console.log(`\nWrote ${applied.length} websites into ${byFile.size} files. Now run: node tools/generate-scraper-bars.js`);
}

(async () => {
    const [command, cacheDir, flag] = process.argv.slice(2);
    if (!cacheDir || !['fetch', 'report', 'fill'].includes(command)) {
        console.log('usage: osm-bars.js fetch|report|fill <cacheDir> [--write]');
        process.exit(1);
    }
    if (command === 'fetch') await fetchCities(cacheDir);
    if (command === 'report') report(cacheDir);
    if (command === 'fill') await fill(cacheDir, flag === '--write');
})();
