const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const iconGuard = require('../tools/icon-guard');
const iconReview = require('../tools/icon-review');
const reviewQueue = require('../tools/review-queue');

// A throwaway repo shape: img/favicons, data/bars, data/icon-decisions.json.
function iconReviewScratch() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'icon-review-'));
    const dir = path.join(root, 'img', 'favicons');
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(path.join(root, 'data', 'bars'), { recursive: true });
    const put = (name, text, meta) => {
        fs.writeFileSync(path.join(dir, name), Buffer.from(text));
        if (meta) fs.writeFileSync(path.join(dir, `${name}.meta`), JSON.stringify(meta, null, 2));
    };
    return { root, dir, put, read: (name) => fs.readFileSync(path.join(dir, name), 'utf8') };
}
const iconReviewQuiet = () => {};

test('icon guard: a saved icon that changed is put back and the new picture is held', async () => {
    const s = iconReviewScratch();
    s.put('favicon-tys.nyc-256px.ico', 'GREEN-LOGO', { originalUrl: 'https://www.google.com/s2/favicons?domain=tys.nyc&sz=256', etag: 'old', downloadedAt: '2026-08-23T00:00:00.000Z' });
    const snapshot = iconGuard.snapshotIcons(s.dir);
    // the job overwrites the slot and its note file
    s.put('favicon-tys.nyc-256px.ico', 'GREY-WAVE', { originalUrl: 'https://www.google.com/s2/favicons?domain=tys.nyc&sz=256', etag: 'new', downloadedAt: '2026-12-25T00:00:00.000Z' });
    const result = await iconGuard.settleIconChanges({ dir: s.dir, snapshot, decisions: { rejected: {} }, now: new Date('2026-12-25T10:00:00Z'), log: iconReviewQuiet });
    assert.equal(result.held.length, 1);
    assert.equal(s.read('favicon-tys.nyc-256px.ico'), 'GREEN-LOGO', 'the saved icon is back');
    const meta = JSON.parse(s.read('favicon-tys.nyc-256px.ico.meta'));
    assert.equal(meta.etag, 'old', 'with its own note file');
    assert.equal(meta.lastCheckedAt, '2026-12-25', 'and the check date moved so the job does not ask again tomorrow');
    assert.equal(fs.readFileSync(path.join(s.dir, 'pending', 'favicon-tys.nyc-256px.ico'), 'utf8'), 'GREY-WAVE');
    const note = JSON.parse(fs.readFileSync(path.join(s.dir, 'pending', 'favicon-tys.nyc.json'), 'utf8'));
    assert.equal(note.sizes['256'].hash, iconGuard.hashOf(Buffer.from('GREY-WAVE')));
    assert.equal(note.sizes['256'].savedHash, iconGuard.hashOf(Buffer.from('GREEN-LOGO')));
});

test('icon guard: a picture the owner turned down is dropped without being held again', async () => {
    const s = iconReviewScratch();
    s.put('favicon-tys.nyc-256px.ico', 'GREEN-LOGO', { originalUrl: 'u' });
    const snapshot = iconGuard.snapshotIcons(s.dir);
    s.put('favicon-tys.nyc-256px.ico', 'GREY-WAVE', { originalUrl: 'u' });
    const decisions = { rejected: { 'favicon-tys.nyc': [iconGuard.hashOf(Buffer.from('GREY-WAVE'))] } };
    const result = await iconGuard.settleIconChanges({ dir: s.dir, snapshot, decisions, log: iconReviewQuiet });
    assert.equal(result.held.length, 0);
    assert.equal(result.dropped.length, 1);
    assert.equal(s.read('favicon-tys.nyc-256px.ico'), 'GREEN-LOGO');
    assert.equal(fs.existsSync(path.join(s.dir, 'pending')), false);
});

test('icon guard: a re-encode of the same picture is not a change', async () => {
    const s = iconReviewScratch();
    s.put('favicon-pony.com-64px.ico', 'BYTES-A', { originalUrl: 'u' });
    const snapshot = iconGuard.snapshotIcons(s.dir);
    s.put('favicon-pony.com-64px.ico', 'BYTES-B', { originalUrl: 'u' });
    const result = await iconGuard.settleIconChanges({ dir: s.dir, snapshot, decisions: { rejected: {} }, samePicture: async () => true, log: iconReviewQuiet });
    assert.equal(result.reencoded, 1);
    assert.equal(result.held.length, 0);
    assert.equal(s.read('favicon-pony.com-64px.ico'), 'BYTES-A', 'the saved bytes stay, so the repo does not churn');
});

test('icon guard: a brand-new icon that an unrelated site already wears is a platform default', async () => {
    const s = iconReviewScratch();
    s.put('favicon-cuffcomplex.com-256px.ico', 'SQUARESPACE-CUBE', { originalUrl: 'u1' });
    s.put('favicon-brand.com-256px.ico', 'BRAND-LOGO', { originalUrl: 'u2' });
    const snapshot = iconGuard.snapshotIcons(s.dir);
    s.put('favicon-nowherebarnyc.com-256px.ico', 'SQUARESPACE-CUBE', { originalUrl: 'u3' });
    s.put('favicon-brand.org-256px.ico', 'BRAND-LOGO', { originalUrl: 'u4' });
    s.put('favicon-fresh.bar-256px.ico', 'ITS-OWN-LOGO', { originalUrl: 'u5' });
    const result = await iconGuard.settleIconChanges({ dir: s.dir, snapshot, decisions: { rejected: {} }, now: new Date('2026-12-25T10:00:00Z'), log: iconReviewQuiet });
    assert.deepEqual(result.placeholders.map((p) => p.name), ['favicon-nowherebarnyc.com-256px.ico']);
    assert.equal(fs.existsSync(path.join(s.dir, 'favicon-nowherebarnyc.com-256px.ico')), false, 'the default is not saved');
    const failure = JSON.parse(s.read('favicon-nowherebarnyc.com-256px.ico.meta'));
    assert.equal(failure.failureCount, 3, 'and the job backs off for a month before asking again');
    assert.equal(failure.originalUrl, 'u3');
    assert.equal(s.read('favicon-brand.org-256px.ico'), 'BRAND-LOGO', 'one owner on two endings shares its own logo');
    assert.equal(s.read('favicon-fresh.bar-256px.ico'), 'ITS-OWN-LOGO');
});

test('icon guard: owner label reads the name before the ending', () => {
    assert.equal(iconGuard.ownerLabel('favicon-shop.brand.com'), 'brand');
    assert.equal(iconGuard.ownerLabel('favicon-rvt.org.uk'), 'rvt');
    assert.equal(iconGuard.ownerLabel('favicon-arqnightclub.com.au'), 'arqnightclub');
    assert.equal(iconGuard.ownerLabel('favicon-tys.nyc'), 'tys');
});

// One held change, end to end through the review tool.
async function iconReviewHeldTys() {
    const s = iconReviewScratch();
    s.put('favicon-tys.nyc-256px.ico', 'GREEN-LOGO', { originalUrl: 'u', etag: 'old', lastModified: 'then' });
    s.put('favicon-tys.nyc-64px.ico', 'GREEN-SMALL', { originalUrl: 'u' });
    fs.writeFileSync(path.join(s.root, 'data', 'bars', 'nyc.json'), JSON.stringify([{ name: "Ty's", website: 'https://www.tys.nyc' }]));
    const snapshot = iconGuard.snapshotIcons(s.dir);
    s.put('favicon-tys.nyc-256px.ico', 'GREY-WAVE', { originalUrl: 'u' });
    s.put('favicon-tys.nyc-64px.ico', 'GREY-SMALL', { originalUrl: 'u' });
    await iconGuard.settleIconChanges({ dir: s.dir, snapshot, decisions: { rejected: {} }, log: iconReviewQuiet });
    return s;
}

test('icon review: a held change becomes one two-way card with both pictures', async () => {
    const s = await iconReviewHeldTys();
    const pending = iconReview.readPending(s.root);
    assert.equal(pending.length, 1, 'both sizes are one card');
    assert.equal(pending[0].shown.size, '256', 'the largest size is the one shown');
    const plan = iconReview.planCards(s.root, { cards: [] }, { decisions: [] });
    assert.equal(plan.add.length, 1);
    const card = plan.add[0];
    assert.equal(card.action, 'choose');
    assert.deepEqual(card.options, [iconReview.OPTION_KEEP, iconReview.OPTION_USE], 'keeping is the right swipe');
    assert.match(card.optionImages[0], /^https:\/\/chunky\.dad\/img\/favicons\/favicon-tys\.nyc-256px\.ico\?v=/);
    assert.match(card.optionImages[1], /\/img\/favicons\/pending\/favicon-tys\.nyc-256px\.ico\?v=/);
    assert.match(card.why, /Ty's \(nyc\)/, 'the card says whose icon it is');
    assert.ok(card.key.startsWith(iconReview.KEY_PREFIX));

    const { renderReviewCard } = require('../tools/serve-results');
    const html = renderReviewCard({ id: 'm0', kind: 'manual', key: card.key, proposal: card }, {});
    assert.match(html, /Icon change/);
    assert.equal((html.match(/class="opt-img"/g) || []).length, 2, 'each option shows its picture');
});

test('icon review: an answered card is not re-added, and a card whose picture is gone comes off', async () => {
    const s = await iconReviewHeldTys();
    const key = iconReview.readPending(s.root)[0].key;
    const answered = { decisions: [{ key, kind: 'manual', verdict: 'approve' }] };
    assert.equal(iconReview.planCards(s.root, { cards: [] }, answered).add.length, 0);
    const stale = { cards: [{ key: `${iconReview.KEY_PREFIX}favicon-gone.com|abc` }, { key: 'manual|choose-something-else' }] };
    assert.deepEqual(iconReview.planCards(s.root, stale, answered).drop, [`${iconReview.KEY_PREFIX}favicon-gone.com|abc`], 'only icon cards are dropped');
});

test('icon review: "keep" deletes the held picture and remembers its fingerprint', async () => {
    const s = await iconReviewHeldTys();
    const key = iconReview.readPending(s.root)[0].key;
    const plan = iconReview.planApprovals(s.root, { decisions: [{ key, verdict: 'approve' }] });
    assert.equal(plan[0].action, 'keep');
    iconReview.applyPlan(s.root, plan);
    assert.equal(s.read('favicon-tys.nyc-256px.ico'), 'GREEN-LOGO');
    assert.equal(fs.existsSync(path.join(s.dir, 'pending')), false, 'nothing is left held');
    const decisions = iconGuard.loadIconDecisions(path.join(s.root, 'data', 'icon-decisions.json'));
    assert.deepEqual(decisions.rejected['favicon-tys.nyc'].sort(), [iconGuard.hashOf(Buffer.from('GREY-WAVE')), iconGuard.hashOf(Buffer.from('GREY-SMALL'))].sort());
    // the next night the service offers the same picture again: no new card
    const snapshot = iconGuard.snapshotIcons(s.dir);
    s.put('favicon-tys.nyc-256px.ico', 'GREY-WAVE', { originalUrl: 'u' });
    const again = await iconGuard.settleIconChanges({ dir: s.dir, snapshot, decisions, log: iconReviewQuiet });
    assert.equal(again.held.length, 0);
    assert.equal(again.dropped.length, 1);
});

test('icon review: "use" moves every held size into its slot', async () => {
    const s = await iconReviewHeldTys();
    const key = iconReview.readPending(s.root)[0].key;
    const plan = iconReview.planApprovals(s.root, { decisions: [{ key, verdict: 'reject' }] });
    assert.equal(plan[0].action, 'use', 'the left swipe is the second option');
    iconReview.applyPlan(s.root, plan, new Date('2026-12-26T09:00:00Z'));
    assert.equal(s.read('favicon-tys.nyc-256px.ico'), 'GREY-WAVE');
    assert.equal(s.read('favicon-tys.nyc-64px.ico'), 'GREY-SMALL');
    const meta = JSON.parse(s.read('favicon-tys.nyc-256px.ico.meta'));
    assert.equal(meta.etag, undefined, 'the old picture\'s validators are gone');
    assert.equal(meta.approvedOnDeck, '2026-12-26');
    assert.equal(fs.existsSync(path.join(s.dir, 'pending')), false);
    assert.equal(fs.existsSync(path.join(s.root, 'data', 'icon-decisions.json')), false, 'nothing was turned down');
});

test('icon review: the whole tool writes cards into the shared folder and reports answers', async () => {
    const s = await iconReviewHeldTys();
    const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'icon-review-shared-'));
    const lines = [];
    iconReview.main([], { repoRoot: s.root, sharedRoot: shared, log: (line) => lines.push(line) });
    const cards = reviewQueue.loadManualCards(reviewQueue.getManualCardsPath(shared)).cards;
    assert.equal(cards.length, 1);
    assert.equal(cards[0].title, 'Icon for tys.nyc');
    iconReview.main(['--dry-run'], { repoRoot: s.root, sharedRoot: shared, log: (line) => lines.push(line) });
    assert.equal(reviewQueue.loadManualCards(reviewQueue.getManualCardsPath(shared)).cards.length, 1, 'a second pass adds no duplicate');
});

test('manual cards: option pictures need two web addresses', () => {
    const base = { action: 'choose', title: 'Icon for x', why: 'y', options: ['A', 'B'] };
    assert.equal(reviewQueue.normalizeManualCard({ ...base, optionImages: ['https://a/1.ico'] }).optionImages, undefined);
    assert.equal(reviewQueue.normalizeManualCard({ ...base, optionImages: ['https://a/1.ico', 'javascript:alert(1)'] }).optionImages, undefined);
    assert.equal(reviewQueue.normalizeManualCard({ ...base, optionImages: ['https://a/1.ico', 'https://a/2.ico'] }).optionImages.length, 2);
});
