#!/usr/bin/env node
// ============================================================================
// ICON REVIEW — held icon changes → deck cards → a pull request
// (Node-only; runs on the Mac after the daily sweep; never ships to the phone)
// ============================================================================
// The nightly icon job never replaces a saved icon by itself: a different
// picture is held in img/favicons/pending/ (tools/icon-guard.js). This CLI is
// the other half:
//
//   1. every held picture becomes a two-way card on the review deck — the
//      saved icon beside the one offered, "Keep the current icon" on the right
//      swipe and "Use the new icon" on the left. Cards are written to
//      <sharedRoot>/manual-cards.json, the file tools/add-deck-card.js writes.
//   2. every answer becomes a commit: "use" moves the held picture into the
//      icon's slot; "keep" deletes it and records its fingerprint in
//      data/icon-decisions.json so the same picture is never offered again.
//
//   node tools/icon-review.js            # sync the cards, print the plan
//   node tools/icon-review.js --dry-run  # print only, write nothing
//   node tools/icon-review.js --pr       # sync the cards, open/update the PR
//
// --pr is what the daily launchd job runs (through apply-bar-approvals.js, so
// the installed job needs no change). The branch is made in a throwaway
// worktree off origin/main, like the bar approvals. Nothing is merged here.
// ============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const reviewQueue = require('./review-queue');
const iconGuard = require('./icon-guard');

const repoRoot = path.resolve(__dirname, '..');
const SITE = 'https://chunky.dad';
const KEY_PREFIX = 'manual|icon|';
const OPTION_KEEP = 'Keep the current icon';
const OPTION_USE = 'Use the new icon';
const PR_BRANCH = 'icon-approvals';

const faviconsDir = (root) => path.join(root, 'img', 'favicons');
const pendingDirOf = (root) => path.join(faviconsDir(root), iconGuard.PENDING_DIRNAME);
const decisionsFileOf = (root) => path.join(root, 'data', 'icon-decisions.json');
const hostOfGroup = (group) => String(group || '').replace(/^favicon-/, '');

// Every held change in the checkout, one per icon (its sizes together). The
// card shows the largest size held.
function readPending(root) {
    const dir = pendingDirOf(root);
    if (!fs.existsSync(dir)) return [];
    const list = [];
    for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
        const group = name.slice(0, -'.json'.length);
        const note = iconGuard.loadPendingNote(dir, group);
        if (!note) continue;
        const sizes = Object.keys(note.sizes)
            .map((size) => ({ size, ...note.sizes[size] }))
            .filter((entry) => entry.file && entry.hash && fs.existsSync(path.join(dir, entry.file)) && fs.existsSync(path.join(faviconsDir(root), entry.file)));
        if (sizes.length === 0) continue;
        sizes.sort((a, b) => (Number(b.size) || 0) - (Number(a.size) || 0));
        list.push({ group, host: hostOfGroup(group), sizes, shown: sizes[0], key: `${KEY_PREFIX}${group}|${sizes[0].hash}` });
    }
    return list;
}

// Whose icon it is, in the owner's words: the bars whose website is this host.
function barsUsingHost(root, host) {
    const dir = path.join(root, 'data', 'bars');
    const names = [];
    if (!fs.existsSync(dir)) return names;
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
        let bars = [];
        try { bars = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')); } catch (_) { bars = []; }
        for (const bar of Array.isArray(bars) ? bars : []) {
            let barHost = '';
            try { barHost = new URL(String(bar.website || '')).hostname.toLowerCase().replace(/^www\./, ''); } catch (_) { barHost = ''; }
            if (barHost && barHost === host) names.push(`${bar.name} (${file.slice(0, -5)})`);
        }
    }
    return names;
}

function buildCard(root, pending) {
    const shown = pending.shown;
    const users = barsUsingHost(root, pending.host);
    const why = [
        `${pending.host} now serves a different icon.`,
        users.length ? `It is the icon of ${users.slice(0, 3).join(', ')}.` : 'No bar in the list uses this site, so it belongs to a promoter or an event.',
        'Nothing changes until you swipe. If you keep the current one, this picture is not offered again.'
    ].join(' ');
    return reviewQueue.normalizeManualCard({
        key: pending.key,
        action: 'choose',
        title: `Icon for ${pending.host}`,
        why,
        url: `https://${pending.host}`,
        options: [OPTION_KEEP, OPTION_USE],
        optionImages: [
            `${SITE}/img/favicons/${encodeURIComponent(shown.file)}?v=${shown.savedHash || 'saved'}`,
            `${SITE}/img/favicons/${iconGuard.PENDING_DIRNAME}/${encodeURIComponent(shown.file)}?v=${shown.hash}`
        ],
        createdBy: 'icon-review'
    });
}

function decisionFor(store, key) {
    const decisions = store && Array.isArray(store.decisions) ? store.decisions : Object.values((store && store.decisions) || {});
    const hits = decisions.filter((d) => d && d.key === key && (d.verdict === 'approve' || d.verdict === 'reject'));
    return hits.length ? hits[hits.length - 1] : null;
}

// Cards for held changes with no answer yet; icon cards whose held picture is
// gone (merged, or replaced by a newer one) come off.
function planCards(root, cardStore, decisionStore) {
    const pending = readPending(root);
    const liveKeys = new Set(pending.map((p) => p.key));
    const add = pending.filter((p) => !decisionFor(decisionStore, p.key)).map((p) => buildCard(root, p));
    const drop = (cardStore.cards || []).filter((card) => String(card.key || '').startsWith(KEY_PREFIX) && !liveKeys.has(card.key)).map((card) => card.key);
    return { add, drop };
}

// approve = the first option (right swipe, keep); reject = the second (use).
function planApprovals(root, decisionStore) {
    const plan = [];
    for (const pending of readPending(root)) {
        const decision = decisionFor(decisionStore, pending.key);
        if (!decision) continue;
        plan.push({ ...pending, action: decision.verdict === 'reject' ? 'use' : 'keep' });
    }
    return plan;
}

function applyPlan(root, plan, now = new Date()) {
    const dir = faviconsDir(root);
    const pendingDir = pendingDirOf(root);
    const decisions = iconGuard.loadIconDecisions(decisionsFileOf(root));
    let decisionsChanged = false;
    for (const item of plan) {
        for (const entry of item.sizes) {
            const held = path.join(pendingDir, entry.file);
            if (item.action === 'use') {
                const bytes = fs.readFileSync(held);
                fs.writeFileSync(path.join(dir, entry.file), bytes);
                const metaPath = path.join(dir, `${entry.file}.meta`);
                let meta = {};
                try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch (_) { meta = {}; }
                // The stored validators describe the old picture.
                delete meta.etag;
                delete meta.lastModified;
                meta.contentLength = String(bytes.length);
                meta.downloadedAt = now.toISOString();
                meta.lastCheckedAt = now.toISOString().slice(0, 10);
                meta.approvedOnDeck = now.toISOString().slice(0, 10);
                fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
            } else {
                const list = Array.isArray(decisions.rejected[item.group]) ? decisions.rejected[item.group] : [];
                if (!list.includes(entry.hash)) { list.push(entry.hash); decisionsChanged = true; }
                decisions.rejected[item.group] = list;
            }
            fs.unlinkSync(held);
        }
        const note = path.join(pendingDir, `${item.group}.json`);
        if (fs.existsSync(note)) fs.unlinkSync(note);
    }
    if (decisionsChanged) {
        const sorted = {};
        Object.keys(decisions.rejected).sort().forEach((group) => { sorted[group] = decisions.rejected[group]; });
        fs.writeFileSync(decisionsFileOf(root), `${JSON.stringify({ version: 1, rejected: sorted }, null, 2)}\n`);
    }
    if (fs.existsSync(pendingDir) && fs.readdirSync(pendingDir).length === 0) fs.rmdirSync(pendingDir);
    return plan.length;
}

function git(args, cwd, opts = {}) {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8', ...opts });
    if (result.status !== 0 && !opts.allowFail) throw new Error(`git ${args.join(' ')} failed: ${(result.stderr || result.stdout || '').trim()}`);
    return (result.stdout || '').trim();
}

function describePlan(plan) {
    return plan.map((item) => `${item.action === 'use' ? 'use the new icon for' : 'keep the current icon for'} ${item.host}`).join('; ');
}

// Apply the answers inside a fresh worktree off origin/main, commit, push,
// and open (or update) the icon-approvals PR. Returns the PR URL or ''.
function applyAsPullRequest(decisionStore) {
    const os = require('os');
    const worktree = fs.mkdtempSync(path.join(os.tmpdir(), 'icon-approvals-'));
    fs.rmdirSync(worktree);
    git(['fetch', '--quiet', 'origin', 'main'], repoRoot);
    const existing = git(['ls-remote', '--heads', 'origin', PR_BRANCH], repoRoot);
    git(['worktree', 'add', '--quiet', '-B', PR_BRANCH, worktree, existing ? `origin/${PR_BRANCH}` : 'origin/main'], repoRoot);
    try {
        if (existing) git(['merge', '--quiet', '--no-edit', 'origin/main'], worktree, { allowFail: true });
        // Re-plan against the worktree: an earlier run may have applied some.
        const fresh = planApprovals(worktree, decisionStore);
        if (fresh.length === 0) return '';
        applyPlan(worktree, fresh);
        git(['add', '-A', 'img/favicons', 'data/icon-decisions.json'], worktree);
        if (!git(['status', '--porcelain'], worktree)) return '';
        git(['-c', 'user.name=chunky-dad review deck', '-c', 'user.email=review-deck@chunky.dad', 'commit', '--quiet', '-m', `Icons: ${fresh.length} answered on the review deck\n\n${describePlan(fresh)}`], worktree);
        git(['push', '--quiet', '-u', 'origin', PR_BRANCH], worktree);
        const open = spawnSync('gh', ['pr', 'list', '--head', PR_BRANCH, '--state', 'open', '--json', 'url', '--jq', '.[0].url'], { cwd: worktree, encoding: 'utf8' });
        const openUrl = (open.stdout || '').trim();
        if (openUrl) return openUrl;
        const body = `Answered by swiping on the review deck.\n\n${fresh.map((item) => `- ${item.host}: ${item.action === 'use' ? 'use the new icon' : 'keep the current icon, and never offer that picture again'}`).join('\n')}\n\nOpened by \`tools/icon-review.js --pr\`.`;
        const created = spawnSync('gh', ['pr', 'create', '--head', PR_BRANCH, '--title', `Icons: ${fresh.length} answered on the review deck`, '--body', body], { cwd: worktree, encoding: 'utf8' });
        if (created.status !== 0) throw new Error(`gh pr create failed: ${(created.stderr || '').trim()}`);
        return (created.stdout || '').trim();
    } finally {
        git(['worktree', 'remove', '--force', worktree], repoRoot, { allowFail: true });
    }
}

function main(argv, options = {}) {
    const dryRun = argv.includes('--dry-run');
    const asPr = argv.includes('--pr');
    const root = options.repoRoot || repoRoot;
    const log = options.log || console.log;
    const sharedRoot = options.sharedRoot || reviewQueue.resolveSharedRoot();
    const cardsPath = reviewQueue.getManualCardsPath(sharedRoot);
    const decisionStore = reviewQueue.loadDecisions(reviewQueue.getDecisionsPath(sharedRoot));
    let cardStore = reviewQueue.loadManualCards(cardsPath);

    const cards = planCards(root, cardStore, decisionStore);
    cards.add.forEach((card) => log(`  + card: ${card.title}`));
    cards.drop.forEach((key) => log(`  - card off the deck: ${key}`));
    if (!dryRun && (cards.add.length > 0 || cards.drop.length > 0)) {
        cards.drop.forEach((key) => { cardStore = reviewQueue.dropManualCard(cardStore, key).store; });
        cards.add.forEach((card) => { cardStore = reviewQueue.upsertManualCard(cardStore, card); });
        reviewQueue.saveManualCards(cardsPath, cardStore);
    }

    const plan = planApprovals(root, decisionStore);
    if (plan.length === 0) {
        log(`Icon review: ${cards.add.length} card(s) waiting, nothing answered.`);
        return 0;
    }
    plan.forEach((item) => log(`  · ${item.host}: ${item.action === 'use' ? OPTION_USE : OPTION_KEEP}`));
    if (dryRun) { log(`Dry run: ${plan.length} answer(s) would be applied.`); return 0; }
    if (asPr) {
        const url = applyAsPullRequest(decisionStore);
        log(url ? `Opened/updated PR: ${url}` : 'Nothing new for the PR (already applied on the branch).');
        return 0;
    }
    log(`${plan.length} answer(s) ready. Run with --pr to open the pull request.`);
    return 0;
}

module.exports = { KEY_PREFIX, OPTION_KEEP, OPTION_USE, readPending, buildCard, planCards, planApprovals, applyPlan, main };

if (require.main === module) {
    try {
        process.exitCode = main(process.argv.slice(2));
    } catch (error) {
        console.error(`icon-review: ${error.message}`);
        process.exitCode = 1;
    }
}
