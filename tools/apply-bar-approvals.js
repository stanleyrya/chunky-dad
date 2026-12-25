#!/usr/bin/env node
// ============================================================================
// PROMOTE APPROVED BARS — owner-decisions.json → data/bars/<city>.json
// (Node-only; never ships to the phone)
// ============================================================================
// The swipe deck (tools/serve-results.js /review) records a bar approval as
// a decision with the full candidate snapshot. Nothing at runtime reads that
// approval: bars data is curated, and the curated file is what the site and
// the scraper (via tools/generate-scraper-bars.js) consume. This CLI is the
// promotion step: every approved bar not yet in its city's file is appended
// with the curated shape, then the generator rewrites scripts/scraper-bars.js
// and data/scraper-bars.json. Idempotent — run it any time; commit the diff
// as a normal PR.
//
//   node tools/apply-bar-approvals.js            # promote + regenerate
//   node tools/apply-bar-approvals.js --dry-run  # print what would change
//   node tools/apply-bar-approvals.js --pr       # …and open a PR with the diff
//
// --pr is what the daily launchd job runs after the sweep (see
// tools/launchd/*.plist.template): approved bars become a PR on their own —
// the owner's only step is the merge. The branch is made in a throwaway
// worktree off origin/main so the primary checkout (the review server's
// working tree) is never switched; an open bar-approvals PR is updated in
// place (same branch), and nothing happens when there is nothing to promote.
//
// Shared dir: CHUNKY_SHARED_STORAGE_DIR, defaulting to the iCloud Scriptable
// tree (same default as the server and the launchd job).
// ============================================================================

'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const repoRoot = path.resolve(__dirname, '..');
const {
    resolveSharedRoot,
    getDecisionsPath,
    loadDecisions,
    loadCuratedBars
} = require('./review-queue');

function normalizeBarNameKey(name) {
    return String(name || '')
        .toLowerCase()
        .replace(/^\s*the\s+/, '')
        .replace(/[^a-z0-9]/g, '');
}

function normalizeCityKey(value) {
    return String(value || '').trim().toLowerCase();
}

// One place under two names is one bar: an approval whose street line or
// pin matches an entry already in data/bars (or another approval in this
// batch) is a rename of a known door, not an addition — "Locker Room",
// Furball's party name at Legacy, 79 Warrenton St (run 20260924-055217),
// must never land beside Legacy in boston.json. Street line = the first
// comma segment, lowercased alphanumerics ("79 WARRENTON ST" and "79
// Warrenton St, Boston, MA 02116" agree); pins agree within ~25 m.
function normalizeStreetLineKey(address) {
    const line = String(address || '').split(',')[0].toLowerCase().replace(/[^a-z0-9]/g, '');
    return /\d/.test(line) ? line : '';
}

function parsePin(value) {
    const match = String(value || '').trim().match(/^(-?\d{1,3}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)$/);
    if (!match) return null;
    const lat = Number(match[1]);
    const lng = Number(match[2]);
    return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

// The runtime's own "same door" radius (shared-core findCuratedBarByPlace).
const { CURATED_BAR_SAME_PLACE_KM: SAME_PLACE_KM } = require('../scripts/shared-core');

function pinsAgree(valueA, valueB) {
    const a = parsePin(valueA);
    const b = parsePin(valueB);
    if (!a || !b) return false;
    const toRadians = (degrees) => degrees * Math.PI / 180;
    const sinHalfLat = Math.sin(toRadians(b.lat - a.lat) / 2);
    const sinHalfLng = Math.sin(toRadians(b.lng - a.lng) / 2);
    const h = sinHalfLat * sinHalfLat
        + Math.cos(toRadians(a.lat)) * Math.cos(toRadians(b.lat)) * sinHalfLng * sinHalfLng;
    return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h))) <= SAME_PLACE_KM;
}

function samePlace(bar, entry) {
    if (!entry || typeof entry !== 'object') return false;
    const streetKey = normalizeStreetLineKey(bar.address);
    if (streetKey && streetKey === normalizeStreetLineKey(entry.address)) return true;
    return pinsAgree(bar.coordinates, entry.coordinates);
}

// Curated bar shape (see data/bars/<city>.json): identity, location, socials.
// Presentation keys (palette, favicon colours) are produced by other tools.
function buildCuratedBar(snapshot) {
    const bar = {
        name: String(snapshot.name || '').trim(),
        city: normalizeCityKey(snapshot.city),
        address: String(snapshot.address || '').trim(),
        coordinates: String(snapshot.coordinates || '').trim()
    };
    if (snapshot.website) bar.website = String(snapshot.website).trim();
    if (snapshot.instagram) bar.instagram = String(snapshot.instagram).trim();
    return bar;
}

// Pure: { additions: [{city, bar}], skipped: [{city, name, why}] }.
function planBarPromotions(store, curatedBars) {
    const additions = [];
    const skipped = [];
    const pendingByCity = {};
    for (const decision of (store && Array.isArray(store.decisions)) ? store.decisions : []) {
        if (!decision || decision.kind !== 'bar' || decision.verdict !== 'approve') continue;
        const snapshot = decision.snapshot && typeof decision.snapshot === 'object' ? decision.snapshot : null;
        if (!snapshot || !snapshot.name || !snapshot.city) {
            skipped.push({ city: snapshot ? snapshot.city : '', name: snapshot ? snapshot.name : decision.key, why: 'approval carries no name/city snapshot' });
            continue;
        }
        const bar = buildCuratedBar(snapshot);
        // A bar nobody placed is not curated data: "unknown" became
        // data/bars/unknown.json (New Guernica, PR #1836) and broke every
        // bars sync after it ("Unknown city"). Place it first, then approve.
        if (!bar.city || bar.city === 'unknown') {
            skipped.push({ city: bar.city, name: bar.name, why: 'no city — the card must be placed before the bar can be curated' });
            continue;
        }
        if (!bar.coordinates || !bar.address) {
            skipped.push({ city: bar.city, name: bar.name, why: 'candidate has no address or coordinates' });
            continue;
        }
        const existing = (curatedBars && curatedBars[bar.city]) || [];
        const nameKey = normalizeBarNameKey(bar.name);
        const pending = pendingByCity[bar.city] || [];
        const alreadyCurated = existing.some((entry) => normalizeBarNameKey(entry && entry.name) === nameKey)
            || pending.some((entry) => normalizeBarNameKey(entry.name) === nameKey);
        if (alreadyCurated) {
            skipped.push({ city: bar.city, name: bar.name, why: 'already in data/bars' });
            continue;
        }
        const sameDoor = existing.find((entry) => samePlace(bar, entry)) || pending.find((entry) => samePlace(bar, entry));
        if (sameDoor) {
            skipped.push({ city: bar.city, name: bar.name, why: `same address/pin as curated "${sameDoor.name}"` });
            continue;
        }
        pendingByCity[bar.city] = pending.concat(bar);
        additions.push({ city: bar.city, bar });
    }
    return { additions, skipped };
}

function writeAdditions(additions, root = repoRoot) {
    const byCity = {};
    for (const addition of additions) {
        byCity[addition.city] = (byCity[addition.city] || []).concat([addition.bar]);
    }
    const written = [];
    for (const city of Object.keys(byCity)) {
        const filePath = path.join(root, 'data', 'bars', `${city}.json`);
        let current = [];
        if (fs.existsSync(filePath)) {
            current = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            if (!Array.isArray(current)) throw new Error(`${filePath} is not a JSON array`);
        }
        const next = current.concat(byCity[city]);
        fs.writeFileSync(filePath, `${JSON.stringify(next, null, 2)}\n`);
        written.push({ city, filePath, added: byCity[city].length });
    }
    return written;
}

const PR_BRANCH = 'bar-approvals';

function git(args, cwd, opts = {}) {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8', ...opts });
    if (result.status !== 0 && !opts.allowFail) throw new Error(`git ${args.join(' ')} failed: ${(result.stderr || result.stdout || '').trim()}`);
    return (result.stdout || '').trim();
}

// Promote inside a fresh worktree off origin/main, commit, push, and open (or
// update) the bar-approvals PR. Returns the PR URL, or '' when nothing to do.
function promoteAsPullRequest(store) {
    const os = require('os');
    const worktree = fs.mkdtempSync(path.join(os.tmpdir(), 'bar-approvals-'));
    fs.rmdirSync(worktree);
    git(['fetch', '--quiet', 'origin', 'main'], repoRoot);
    const existing = git(['ls-remote', '--heads', 'origin', PR_BRANCH], repoRoot);
    git(['worktree', 'add', '--quiet', '-B', PR_BRANCH, worktree, existing ? `origin/${PR_BRANCH}` : 'origin/main'], repoRoot);
    try {
        if (existing) git(['merge', '--quiet', '--no-edit', 'origin/main'], worktree, { allowFail: true });
        // Re-plan against the worktree's own data: an earlier PR run may have
        // promoted some of these already.
        const { additions: fresh } = planBarPromotions(store, loadCuratedBars(worktree));
        if (fresh.length === 0) return '';
        writeAdditions(fresh, worktree);
        const generated = spawnSync(process.execPath, [path.join(worktree, 'tools', 'generate-scraper-bars.js')], { cwd: worktree, stdio: 'inherit' });
        if (generated.status !== 0) throw new Error('generate-scraper-bars.js failed in the worktree');
        git(['add', '-A'], worktree);
        if (!git(['status', '--porcelain'], worktree)) return '';
        const names = fresh.map((a) => `${a.bar.name} (${a.city})`).join(', ');
        git(['-c', 'user.name=chunky-dad review deck', '-c', 'user.email=review-deck@chunky.dad', 'commit', '--quiet', '-m', `Bars: promote ${fresh.length} approved on the review deck — ${names}`], worktree);
        git(['push', '--quiet', '-u', 'origin', PR_BRANCH], worktree);
        const open = spawnSync('gh', ['pr', 'list', '--head', PR_BRANCH, '--state', 'open', '--json', 'url', '--jq', '.[0].url'], { cwd: worktree, encoding: 'utf8' });
        const openUrl = (open.stdout || '').trim();
        if (openUrl) return openUrl;
        const created = spawnSync('gh', ['pr', 'create', '--head', PR_BRANCH, '--title', `Bars: ${fresh.length} approved on the review deck`, '--body', `Approved by swiping right on bar cards; promoted into data/bars/<city>.json by the daily job (tools/apply-bar-approvals.js --pr).\n\n${fresh.map((a) => `- ${a.bar.name} (${a.city}) — ${a.bar.address}`).join('\n')}\n\nThe Google Sheet sync keeps local additions (tools/sync-bars.js merges both), so the sheet need not change.`], { cwd: worktree, encoding: 'utf8' });
        if (created.status !== 0) throw new Error(`gh pr create failed: ${(created.stderr || '').trim()}`);
        return (created.stdout || '').trim();
    } finally {
        git(['worktree', 'remove', '--force', worktree], repoRoot, { allowFail: true });
    }
}

function main(argv) {
    const dryRun = argv.includes('--dry-run');
    const asPr = argv.includes('--pr');
    const sharedRoot = resolveSharedRoot();
    const decisionsPath = getDecisionsPath(sharedRoot);
    const store = loadDecisions(decisionsPath);
    const curated = loadCuratedBars(repoRoot);
    const { additions, skipped } = planBarPromotions(store, curated);

    console.log(`Owner decisions: ${decisionsPath}`);
    for (const entry of skipped) {
        console.log(`  · skip ${entry.name || '(unnamed)'} (${entry.city || '?'}) — ${entry.why}`);
    }
    if (additions.length === 0) {
        console.log('Nothing to promote.');
        return 0;
    }
    for (const addition of additions) {
        console.log(`  + ${addition.bar.name} (${addition.city}) — ${addition.bar.address} @ ${addition.bar.coordinates}`);
    }
    if (dryRun) {
        console.log(`Dry run: ${additions.length} bar(s) would be appended to data/bars/.`);
        return 0;
    }
    if (asPr) {
        const url = promoteAsPullRequest(store);
        console.log(url ? `Opened/updated PR: ${url}` : 'Nothing new for the PR (already promoted on the branch).');
        return 0;
    }
    const written = writeAdditions(additions, repoRoot);
    for (const entry of written) {
        console.log(`Wrote ${entry.added} bar(s) → ${path.relative(repoRoot, entry.filePath)}`);
    }
    const generated = spawnSync(process.execPath, [path.join(repoRoot, 'tools', 'generate-scraper-bars.js')], {
        cwd: repoRoot,
        stdio: 'inherit'
    });
    if (generated.status !== 0) {
        console.error('generate-scraper-bars.js failed — data/bars is updated, the generated scraper copy is not.');
        return generated.status || 1;
    }
    console.log('Done. Review the diff and open a PR.');
    return 0;
}

module.exports = { planBarPromotions, buildCuratedBar, writeAdditions, normalizeBarNameKey, samePlace };

if (require.main === module) {
    process.exitCode = main(process.argv.slice(2));
    // The daily job's one "deck answers → pull requests" step. Icon answers
    // ride along here so the installed launchd job needs no change: held icon
    // changes become cards, answered ones become their own PR
    // (tools/icon-review.js). A failure there never fails the bars.
    if (process.argv.includes('--pr')) {
        try {
            require('./icon-review').main(['--pr']);
        } catch (error) {
            console.error(`icon-review: failed (${error.message}) — held icons stay held until the next run`);
        }
    }
}
