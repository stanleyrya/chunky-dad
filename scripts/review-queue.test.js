const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// ---------------------------------------------------------------------------
// tools/review-queue.js — the swipe deck's pure core: run listing, the
// decision store, and buildDeck (which proposals become cards, which are
// already decided). Node-only tooling; never ships to the phone.
// ---------------------------------------------------------------------------
const rq = require('../tools/review-queue');

const CITIES = { nyc: { timezone: 'America/New_York', patterns: ['nyc'] } };
const FUTURE = Date.UTC(2030, 9, 4, 2, 0, 0); // 2030-10-03 22:00 New York

function iso(ms) {
  return new Date(ms).toISOString();
}

function newEvent(overrides = {}) {
  return {
    title: 'FURBALL NYC',
    startDate: iso(FUTURE),
    endDate: iso(FUTURE + 4 * 3600 * 1000),
    bar: 'Rockbar',
    address: '185 Christopher St, New York, NY',
    city: 'nyc',
    timezone: 'America/New_York',
    url: 'https://furball.nyc/',
    image: 'https://furball.nyc/flyer.jpg',
    _parserConfig: { name: 'Furball', parser: 'ai-web', dryRun: false },
    _action: 'new',
    _analysis: { action: 'new', reason: 'No existing events found' },
    ...overrides
  };
}

function mergeEvent(overrides = {}) {
  const existing = {
    title: 'BEEFMINCE Brief Encounter',
    identifier: 'ABC',
    startDate: iso(FUTURE),
    endDate: iso(FUTURE + 4 * 3600 * 1000),
    location: '51.4863391, -0.1217784',
    notes: 'bar: Royal Vauxhall Tavern'
  };
  return {
    title: 'BEEFMINCE x RVT',
    startDate: iso(FUTURE),
    endDate: iso(FUTURE + 4 * 3600 * 1000),
    bar: 'Royal Vauxhall Tavern',
    city: 'nyc',
    timezone: 'America/New_York',
    location: '51.4863391, -0.1217784',
    url: 'https://beefmince.co.uk/',
    notes: 'bar: Royal Vauxhall Tavern\nwebsite: https://beefmince.co.uk/',
    _parserConfig: { name: 'The Bear Calendar', parser: 'ai-web', dryRun: false },
    _action: 'merge',
    _existingEvent: existing,
    _original: { scraper: {}, calendar: { ...existing, website: 'https://beefmince.co.uk/' } },
    _changes: ['title', 'notes'],
    _mergeNoOp: false,
    ...overrides
  };
}

function runPayload(overrides = {}) {
  return {
    version: 2,
    summary: { runId: '20300101-051500', timestamp: '2030-01-01T05:15:00.000Z', totals: {} },
    runContext: { environment: 'node', type: 'automated' },
    config: { cities: CITIES, config: { dryRun: true }, parsers: [] },
    analyzedEvents: [],
    bearDroppedEvents: [],
    parserResults: [],
    errors: [],
    calendarHygiene: [],
    ...overrides
  };
}

function deckOf(payload, store = rq.emptyDecisionStore(), options = {}) {
  return rq.buildDeck(payload, store, { now: Date.UTC(2030, 0, 2), curatedBars: {}, ...options });
}

// ---------------------------------------------------------------------------
// buildDeck: what becomes a card
// ---------------------------------------------------------------------------

test('buildDeck: new events and field-changing merges are cards; housekeeping, no-ops, withheld and past ones are not', () => {
  const deck = deckOf(runPayload({
    analyzedEvents: [
      newEvent(),
      mergeEvent(),
      mergeEvent({ title: 'BEEFMINCE Brief Encounter', _changes: ['notes'] }), // notes-only
      mergeEvent({ title: 'BEEFMINCE Brief Encounter', _changes: [], _mergeNoOp: true }),
      newEvent({ title: 'Withheld Party', _pastSpanWithheld: true }),
      newEvent({ title: 'Announcement Only', _announcementOnlyWithheld: true }),
      newEvent({ title: 'Already Happened', startDate: '2020-01-01T02:00:00.000Z', endDate: '2020-01-01T05:00:00.000Z' })
    ]
  }));
  assert.equal(deck.runId, '20300101-051500');
  assert.deepEqual(deck.cards.map((card) => [card.kind, card.proposal.title]), [
    ['new', 'FURBALL NYC'],
    ['merge', 'BEEFMINCE x RVT']
  ]);
  assert.equal(deck.counts.pending, 2);
  assert.equal(deck.counts.new, 1);
  assert.equal(deck.counts.merge, 1);
  assert.equal(deck.counts.pastSkipped, 1, 'the past event is dropped, not offered');
  const merge = deck.cards[1];
  assert.deepEqual(Object.keys(merge.proposal.changes), ['title'], 'only the stored-field change is shown, never notes');
  assert.equal(merge.proposal.changes.title.from, 'BEEFMINCE Brief Encounter');
  assert.equal(merge.proposal.changes.title.to, 'BEEFMINCE x RVT');
  assert.equal(merge.proposal.existingTitle, 'BEEFMINCE Brief Encounter');
  assert.match(deck.cards[0].key, /^event\|furball\|rockbar\|2030-10-03$/, 'key = title tokens | place | LOCAL day');
  assert.equal(deck.cards[0].proposal.source, 'Furball');
});

test('buildDeck: a big-drift merge is always a card and carries its facts for the owner (withheld from every automatic write until decided)', () => {
  const drifted = mergeEvent({
    title: 'TKVR | Nolid',
    _analysis: { action: 'merge', reason: 'Key match found' },
    _bigDriftWithheld: {
      fields: [{ field: 'title', from: 'BEEFMINCE Brief Encounter', to: 'TKVR | Nolid', kind: 'rename' }],
      reason: 'title renamed (no shared word)',
      rename: true,
      matchedBy: 'Key match found',
      agree: ['same night (2030-10-03)', 'same bar (Royal Vauxhall Tavern)'],
      sourcePageUrl: 'https://sickening.events/e/treasure-trail',
      calendarUrl: 'https://beefmince.co.uk/'
    }
  });
  const deck = deckOf(runPayload({ analyzedEvents: [drifted, mergeEvent()] }));
  assert.deepEqual(deck.cards.map((card) => [card.kind, card.proposal.title]), [['merge', 'TKVR | Nolid'], ['merge', 'BEEFMINCE x RVT']]);
  const card = deck.cards[0];
  assert.deepEqual(card.proposal.changes.title, { from: 'BEEFMINCE Brief Encounter', to: 'TKVR | Nolid' }, 'the from → to row is the ordinary merge row');
  assert.deepEqual(card.display.bigDrift, {
    reason: 'title renamed (no shared word)',
    rename: true,
    fields: [{ field: 'title', from: 'BEEFMINCE Brief Encounter', to: 'TKVR | Nolid', kind: 'rename' }],
    matchedBy: 'Key match found',
    agree: ['same night (2030-10-03)', 'same bar (Royal Vauxhall Tavern)'],
    sourcePageUrl: 'https://sickening.events/e/treasure-trail',
    calendarUrl: 'https://beefmince.co.uk/'
  });
  assert.equal(deck.cards[1].display.bigDrift, null, 'an ordinary merge carries no drift block');
  // The same card once the owner approved it: decided, and the phone writes it on the review path.
  const store = rq.emptyDecisionStore();
  store.decisions.push({ key: card.key, kind: 'merge', verdict: 'approve', stampedAt: '2030-01-01T00:00:00.000Z', reason: null, snapshot: card.proposal });
  const after = deckOf(runPayload({ analyzedEvents: [drifted] }), store);
  assert.equal(after.cards.length, 0);
  assert.equal(after.decided.length, 1);
  assert.equal(after.decided[0].pendingExecute, true, 'waiting for "Execute on phone"');
});

test('buildDeck: a record left out because its date could not be settled is an information card; a swipe marks it seen and reaches nothing else', () => {
  const notice = { title: 'DEVIANT', modelDate: '2024-12-28', quote: 'OCR_IMAGE_TEXT: "27 Dec... 19:00 – 23:00"', reason: 'date-unsettled: the date read contradicts the words quoted for it', host: 'venue.example', sourcePageUrl: 'https://venue.example/event-details-2/deviant' };
  const payload = runPayload({
    analyzedEvents: [],
    bearDroppedEvents: [],
    parserResults: [{ name: 'Venue Example', events: [], dateUnsettledNotices: [notice, { ...notice }, { title: '', sourcePageUrl: 'https://venue.example/x' }] }]
  });
  const deck = deckOf(payload, rq.emptyDecisionStore());
  const cards = deck.cards.filter((card) => card.kind === 'undated');
  assert.equal(cards.length, 1, 'one card per title on a page; a notice with no title is none');
  const card = cards[0];
  assert.equal(card.key, 'undated|deviant|https://venue.example/event-details-2/deviant');
  assert.equal(card.proposal.title, 'DEVIANT');
  assert.equal(card.proposal.url, 'https://venue.example/event-details-2/deviant');
  assert.equal(card.proposal.modelDate, '2024-12-28');
  assert.ok(card.proposal.quote.includes('27 Dec'));
  assert.equal(card.proposal.source, 'Venue Example');
  assert.equal(card.proposal.occurrences, 2);
  // Nothing an executor, a rescue or a bear verdict could act on.
  assert.equal(card.proposal.startDate, undefined);
  assert.equal(card.fixTarget, undefined);
  assert.equal(card.display.bearIdentity, undefined);
  assert.equal(deck.counts.undated, 1);
  assert.equal(deck.counts.dropped, 0, 'never in the not-bear pile');
  assert.ok(!deck.cards.some((entry) => entry.kind === 'dropped'));

  // Either swipe stores "seen" under the card's own key through the
  // ordinary decision route (an unknown kind is stored as the default).
  const decision = rq.buildDecision({ key: card.key, kind: card.kind, verdict: 'approve', snapshot: card.proposal });
  const store = rq.upsertDecision(rq.emptyDecisionStore(), decision);
  const after = deckOf(payload, store);
  assert.equal(after.cards.filter((entry) => entry.kind === 'undated').length, 0);
  const seen = after.decided.find((entry) => entry.key === card.key);
  assert.ok(seen, 'listed as decided');
  assert.equal(seen.pendingExecute, false, 'nothing waits for the phone');
  assert.equal(seen.executed, null);
  assert.equal(after.counts.undatedSeen, 1);
  assert.equal(after.counts.approved, 0, 'not counted as an approval');
  // The stored decision covers no event of any run: not by key, series or party.
  const SharedCore = require('./shared-core.js').SharedCore || require('./shared-core.js');
  const eventProposal = { kind: 'new', key: 'event|deviant|venue example|2026-12-27', title: 'DEVIANT', startDate: '2026-12-27T19:00:00.000Z' };
  assert.equal(SharedCore.ownerDecisionCovers(decision, eventProposal), false);
});

test('buildDeck: a stored decision moves the card to decided; a merge proposing a different value comes back', () => {
  const first = deckOf(runPayload({ analyzedEvents: [newEvent(), mergeEvent()] }));
  let store = rq.emptyDecisionStore();
  store = rq.upsertDecision(store, rq.buildDecision({
    key: first.cards[0].key, kind: 'new', verdict: 'approve', snapshot: first.cards[0].proposal
  }));
  store = rq.upsertDecision(store, rq.buildDecision({
    key: first.cards[1].key, kind: 'merge', verdict: 'reject',
    reason: { tags: ['wrong title'], text: 'aggregator renamed it' }, snapshot: first.cards[1].proposal
  }));

  const second = deckOf(runPayload({ analyzedEvents: [newEvent(), mergeEvent()] }), store);
  assert.equal(second.cards.length, 0, 'both decided');
  assert.equal(second.counts.approved, 1);
  assert.equal(second.counts.rejected, 1);
  assert.equal(second.decided[1].decision.reason.text, 'aggregator renamed it');

  // Same event, a different proposed title: the rejection does not cover it.
  const third = deckOf(runPayload({ analyzedEvents: [mergeEvent({ title: 'BEEFMINCE Brief Encounter (Sat)' })] }), store);
  assert.equal(third.cards.length, 1, 'a new value is a new card');
  assert.equal(third.cards[0].proposal.changes.title.to, 'BEEFMINCE Brief Encounter (Sat)');
});

test('buildDeck: new-venue candidates become bar cards unless the city already curates that bar', () => {
  const payload = runPayload({
    newVenueCandidates: [
      { key: 'nyc|rockbar', name: 'Rockbar', city: 'nyc', address: '185 Christopher St', coordinates: '40.7, -74.0', signals: ['venue-site'] },
      { key: 'nyc|thewoods', name: 'The Woods', city: 'nyc', address: '48 S 4th St', coordinates: '40.71, -73.96', signals: ['page-adjacent'],
        sourceEvents: [{ title: 'BEAR NIGHT', date: '2030-02-02T02:00:00.000Z' }] }
    ]
  });
  const deck = deckOf(payload, rq.emptyDecisionStore(), {
    curatedBars: { nyc: [{ name: 'Rockbar', city: 'nyc' }] }
  });
  assert.deepEqual(deck.cards.map((card) => [card.kind, card.proposal.name]), [['bar', 'The Woods']]);
  assert.equal(deck.cards[0].key, 'bar|nyc|thewoods');
  assert.equal(deck.counts.bar, 1);
});

// ---------------------------------------------------------------------------
// Decision store
// ---------------------------------------------------------------------------

test('decision store: atomic save, corrupt file reads as empty, upsert replaces by key, clear removes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chunky-review-'));
  const decisionsPath = rq.getDecisionsPath(dir);
  assert.deepEqual(rq.loadDecisions(decisionsPath), { version: 1, decisions: [] }, 'missing file → empty store');

  const approve = rq.buildDecision({ key: 'event|a|b|2030-01-01', verdict: 'approve', snapshot: { title: 'A' } }, { now: new Date('2030-01-01T00:00:00Z') });
  assert.equal(approve.kind, 'new', 'kind defaults to new');
  assert.equal(approve.stampedAt, '2030-01-01T00:00:00.000Z');
  assert.equal(approve.reason, null);
  rq.saveDecisions(decisionsPath, rq.upsertDecision(rq.emptyDecisionStore(), approve));
  assert.ok(fs.existsSync(decisionsPath));
  assert.ok(!fs.readdirSync(dir).some((name) => name.includes('.tmp-')), 'no temp file left behind');

  const reject = rq.buildDecision({ key: 'event|a|b|2030-01-01', verdict: 'reject', reason: { tags: ['not bear', ''], text: '  no bears  ' } });
  const store = rq.upsertDecision(rq.loadDecisions(decisionsPath), reject);
  assert.equal(store.decisions.length, 1, 'same key replaces');
  assert.equal(store.decisions[0].verdict, 'reject');
  assert.deepEqual(store.decisions[0].reason, { tags: ['not bear'], text: 'no bears' });

  const cleared = rq.clearDecision(store, 'event|a|b|2030-01-01');
  assert.equal(cleared.removed, true);
  assert.equal(cleared.store.decisions.length, 0);
  assert.equal(rq.clearDecision(cleared.store, 'nope').removed, false);

  fs.writeFileSync(decisionsPath, '{not json');
  assert.deepEqual(rq.loadDecisions(decisionsPath), { version: 1, decisions: [] }, 'corrupt file never breaks the deck');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('buildDecision rejects malformed requests', () => {
  assert.throws(() => rq.buildDecision({ verdict: 'approve' }), /needs a key/);
  assert.throws(() => rq.buildDecision({ key: 'k', verdict: 'maybe' }), /approve or reject/);
  assert.throws(() => rq.buildDecision(null), /must be an object/);
});

test('normalizeDecisionStore accepts the wrapper or a bare array and drops junk entries', () => {
  const store = rq.normalizeDecisionStore([
    { key: 'k1', verdict: 'approve' },
    { key: '', verdict: 'approve' },
    { key: 'k2', verdict: 'later' },
    'junk'
  ]);
  assert.deepEqual(store.decisions.map((entry) => entry.key), ['k1']);
});

// ---------------------------------------------------------------------------
// Run files
// ---------------------------------------------------------------------------

test('run files: newest first, iCloud placeholders listed as unavailable, ids validated', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chunky-review-runs-'));
  const runsDir = rq.getRunsDir(dir);
  fs.mkdirSync(runsDir);
  fs.writeFileSync(path.join(runsDir, '20300101-010000.json'), JSON.stringify(runPayload({ summary: { runId: '20300101-010000' } })));
  fs.writeFileSync(path.join(runsDir, '20300102-010000.json'), JSON.stringify(runPayload({ summary: { runId: '20300102-010000' } })));
  fs.writeFileSync(path.join(runsDir, '.20300103-010000.json.icloud'), '');
  fs.writeFileSync(path.join(runsDir, 'notes.txt'), 'x');

  const runs = rq.listRunFiles(dir);
  assert.deepEqual(runs.map((run) => [run.runId, run.available]), [
    ['20300103-010000', false],
    ['20300102-010000', true],
    ['20300101-010000', true]
  ]);
  assert.equal(rq.pickLatestRunId(dir), '20300102-010000', 'the syncing placeholder is skipped');
  assert.equal(rq.loadRun(dir, '20300101-010000').payload.summary.runId, '20300101-010000');
  assert.equal(rq.loadRun(dir, '../../etc/passwd'), null, 'only run-id shaped names are opened');
  assert.equal(rq.loadRun(dir, '20300109-010000'), null);
  assert.deepEqual(rq.listRunFiles(path.join(dir, 'missing')), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('resolveSharedRoot honours CHUNKY_SHARED_STORAGE_DIR and defaults to the iCloud tree', () => {
  assert.equal(rq.resolveSharedRoot({ CHUNKY_SHARED_STORAGE_DIR: '/tmp/x/../y' }), '/tmp/y');
  assert.equal(rq.resolveSharedRoot({}), rq.DEFAULT_SHARED_ROOT);
  // The default is iCloud Drive/chunky-dad-data once it holds the data (a storage/ subtree), else Scriptable's folder.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'chunky-home-'));
  const legacy = path.join(home, 'Library', 'Mobile Documents', 'iCloud~dk~simonbs~Scriptable', 'Documents', 'chunky-dad-scraper');
  const moved = path.join(home, 'Library', 'Mobile Documents', 'com~apple~CloudDocs', 'chunky-dad-data');
  assert.equal(rq.defaultSharedRoot(home), legacy, 'nothing moved yet');
  fs.mkdirSync(moved, { recursive: true });
  assert.equal(rq.defaultSharedRoot(home), legacy, 'an empty new folder is not the root');
  fs.mkdirSync(path.join(moved, 'storage'));
  assert.equal(rq.defaultSharedRoot(home), moved, 'with the data in it, it is');
  fs.rmSync(home, { recursive: true, force: true });
  assert.ok(rq.DEFAULT_SHARED_ROOT.endsWith(path.join('Documents', 'chunky-dad-scraper')) || rq.DEFAULT_SHARED_ROOT.endsWith('chunky-dad-data'), 'the default is whichever folder holds the data on this Mac');
});

test('formatRejectionsText lists every rejection with its tags, text and the values it refused', () => {
  const store = rq.upsertDecision(rq.emptyDecisionStore(), rq.buildDecision({
    key: 'event|x', kind: 'merge', verdict: 'reject',
    reason: { tags: ['wrong title'], text: 'aggregator renamed it' },
    snapshot: { kind: 'merge', title: 'BEEFMINCE x RVT', startDate: '2030-10-04T02:00:00.000Z', bar: 'RVT', source: 'The Bear Calendar',
      changes: { title: { from: 'BEEFMINCE Brief Encounter', to: 'BEEFMINCE x RVT' } } }
  }));
  const text = rq.formatRejectionsText(store);
  assert.match(text, /^- \[REJECTED\] MERGE BEEFMINCE x RVT — 2030-10-04 @ RVT \[The Bear Calendar\] \{wrong title\} — aggregator renamed it \(title: BEEFMINCE Brief Encounter → BEEFMINCE x RVT\)$/m);
  assert.equal(rq.formatRejectionsText(rq.emptyDecisionStore()), '');
});

// ---------------------------------------------------------------------------
// Bear review: the verdict store the deck writes, and dropped-event cards
// ---------------------------------------------------------------------------

test('bear verdict store: upsert by party identity (last verdict wins), clear, atomic save in the phone\'s shape', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chunky-review-bear-'));
  const verdictsPath = rq.getBearVerdictsPath(dir);
  const core = rq.createDeckCore({ config: { cities: CITIES } }, {});
  assert.deepEqual(rq.loadBearVerdicts(verdictsPath), []);
  const first = rq.upsertBearVerdict([], core, { title: 'MEAT RACK', bar: 'Eagle NYC', city: 'nyc' }, 'not_bear', { now: new Date('2030-01-01T00:00:00Z') });
  assert.deepEqual(first.entry, { verdict: 'not_bear', stampedAt: '2030-01-01T00:00:00.000Z', title: 'MEAT RACK', venue: 'Eagle NYC', address: '', location: '', city: 'nyc' });
  const second = rq.upsertBearVerdict(first.verdicts, core, { title: 'meat rack!', bar: 'The Eagle NYC', city: 'nyc' }, 'bear');
  assert.equal(second.verdicts.length, 1, 'same party at the same venue → one entry');
  assert.equal(second.verdicts[0].verdict, 'bear');
  const other = rq.upsertBearVerdict(second.verdicts, core, { title: 'MEAT RACK INFERNO', bar: 'Eagle NYC', city: 'nyc' }, 'bear');
  assert.equal(other.verdicts.length, 2, 'a different party never inherits');
  rq.saveBearVerdicts(verdictsPath, other.verdicts);
  const saved = JSON.parse(fs.readFileSync(verdictsPath, 'utf8'));
  assert.equal(saved.version, 1);
  assert.equal(saved.verdicts.length, 2);
  assert.ok(!fs.readdirSync(dir).some((name) => name.includes('.tmp-')));
  const cleared = rq.clearBearVerdict(rq.loadBearVerdicts(verdictsPath), core, { title: 'MEAT RACK', bar: 'Eagle NYC', city: 'nyc' });
  assert.equal(cleared.removed, true);
  assert.equal(cleared.verdicts.length, 1);
  assert.throws(() => rq.upsertBearVerdict([], core, { title: '', bar: 'x' }, 'bear'), /no title identity/);
  assert.throws(() => rq.upsertBearVerdict([], core, { title: 'x' }, 'perhaps'), /bear, tagged, not_bear or maybe/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('buildDeck: a not-bear card carries the event\'s own review key, so "bear, but needs a fix" parks its note where the next run\'s kept card looks', () => {
  const event = { title: 'Dolly Parton Tribute', startDate: iso(FUTURE), endDate: iso(FUTURE), bar: '3 Dollar Bill', address: '260 Meserole St', city: 'nyc', timezone: 'America/New_York', source: 'ai-web', image: 'https://x/y.jpg' };
  const payload = runPayload({ analyzedEvents: [], bearDroppedEvents: [{ title: event.title, startDate: event.startDate, venue: event.bar, reason: 'ai: no bear language', host: 'x', event }] });
  const card = deckOf(payload).cards.find((entry) => entry.kind === 'dropped');
  assert.ok(card.fixTarget.key.startsWith('event|dolly parton tribute|'), card.fixTarget.key);
  assert.equal(card.fixTarget.kind, 'new');
  assert.equal(card.fixTarget.image, 'https://x/y.jpg', 'the snapshot is the card as it stands today');

  // The owner answers "bear, but needs a fix": a bear verdict + a fix note under the event key.
  const note = rq.buildDecision({ key: card.fixTarget.key, kind: 'new', verdict: 'reject', snapshot: card.fixTarget, reason: { mode: 'fix', tags: ['bad image'], text: 'wrong flyer' } });
  const store = rq.upsertDecision(rq.emptyDecisionStore(), note);
  const verdicts = [{ verdict: 'bear', stampedAt: '2030-01-01T00:00:00.000Z', title: event.title, venue: event.bar, address: '', location: '', city: 'nyc' }];
  const sameRun = deckOf(payload, store, { bearVerdicts: verdicts });
  const decided = sameRun.decided.find((entry) => entry.kind === 'dropped');
  assert.equal(decided.noteKey, card.fixTarget.key, 'an undo clears the note with the verdict');
  assert.equal(decided.rejectionMode, 'fix');
  assert.equal(decided.decision.reason.text, 'wrong flyer');
  assert.deepEqual(sameRun.waitingGone, [], 'the event is in this run (dropped) — its note is not orphaned');

  // Next run keeps the party: the same card waits; a changed card comes back.
  const kept = (image) => runPayload({ analyzedEvents: [{ ...event, image, _action: 'new', _parserConfig: { name: 'ai-web', parser: 'ai-web', dryRun: false } }] });
  const waiting = deckOf(kept('https://x/y.jpg'), store, { bearVerdicts: verdicts });
  assert.equal(waiting.cards.filter((entry) => entry.kind === 'new').length, 0, 'unchanged: still waiting on the fix');
  assert.equal(waiting.counts.waiting, 1);
  const fixed = deckOf(kept('https://x/fixed.jpg'), store, { bearVerdicts: verdicts });
  // The note said 'bad image' and only the image changed: approved on the owner's behalf, no second swipe.
  assert.equal(fixed.cards.filter((entry) => entry.kind === 'new').length, 0, 'changed as asked: approved, not re-offered');
  assert.equal(fixed.autoApprovals.length, 1);
});

test('buildDeck: a card that comes back changed in exactly the fields a "needs a fix" note named is approved on the owner\'s behalf; answered notes are listed for pruning', () => {
  const day = iso(FUTURE);
  const before = { ...newEvent(), _action: 'new', _existingEvent: undefined, _original: undefined, _changes: undefined, title: 'Bear Tea', bar: 'The Yard', address: '', url: 'https://promoter.example/tea', image: 'https://x/wrong.jpg', startDate: day, endDate: day };
  const sentBack = deckOf(runPayload({ analyzedEvents: [before] })).cards[0];
  const note = rq.buildDecision({ key: sentBack.key, kind: 'new', verdict: 'reject', snapshot: sentBack.proposal, reason: { mode: 'fix', tags: ['bad image'], text: 'wrong flyer' } }, { now: new Date(Date.UTC(2029, 0, 1)) });
  const store = rq.upsertDecision(rq.emptyDecisionStore(), note);

  // Only the image changed → approved, note kept as audit.
  const imageFixed = deckOf(runPayload({ analyzedEvents: [{ ...before, image: 'https://x/right.jpg' }] }), store);
  assert.equal(imageFixed.cards.length, 0, 'no second swipe');
  const auto = imageFixed.decided.find((entry) => entry.autoApproved);
  assert.ok(auto, 'filed as decided');
  assert.equal(auto.decision.verdict, 'approve');
  assert.deepEqual(auto.autoApproved.fields, ['image']);
  assert.equal(imageFixed.autoApprovals.length, 1);
  assert.equal(imageFixed.autoApprovals[0].key, sentBack.key);

  // Image AND time changed → the time was not asked for: back on the stack with the note.
  const moreChanged = deckOf(runPayload({ analyzedEvents: [{ ...before, image: 'https://x/right.jpg', startDate: iso(FUTURE + 3600000), endDate: iso(FUTURE + 3600000) }] }), store);
  assert.equal(moreChanged.cards.length, 1);
  assert.ok(moreChanged.cards[0].prior, 'the note rides along');
  assert.equal(moreChanged.autoApprovals.length, 0);

  // An untagged note never auto-approves.
  const untagged = rq.upsertDecision(rq.emptyDecisionStore(), rq.buildDecision({ key: sentBack.key, kind: 'new', verdict: 'reject', snapshot: sentBack.proposal, reason: { mode: 'fix', tags: [], text: 'something is off' } }, { now: new Date(Date.UTC(2029, 0, 1)) }));
  assert.equal(deckOf(runPayload({ analyzedEvents: [{ ...before, image: 'https://x/right.jpg' }] }), untagged).cards.length, 1);

  // A note whose night has passed is answered: listed for pruning.
  const pastNote = rq.buildDecision({ key: 'event|old party|somewhere|2020-01-01', kind: 'new', verdict: 'reject', snapshot: { title: 'Old Party', startDate: '2020-01-01T02:00:00.000Z' }, reason: { mode: 'fix', tags: [], text: 'x' } });
  const pastDeck = deckOf(runPayload({ analyzedEvents: [] }), rq.upsertDecision(rq.emptyDecisionStore(), pastNote));
  assert.equal(pastDeck.answeredNoteKeys.length, 1);
  assert.ok(pastDeck.answeredNoteKeys[0].startsWith('event|old party|'));
});

test('buildDeck: a "needs a fix" note whose fix RENAMED the card rides on the renamed card; a note for a night already past is not waiting', () => {
  const day = iso(FUTURE);
  const before = { ...newEvent(), _action: 'new', _existingEvent: undefined, _original: undefined, _changes: undefined, title: 'The Bear Party', bar: '', address: '232 W 37th St, New York, NY', url: '', startDate: day, endDate: day };
  const after = { ...before, title: 'Lodge NY: The Bear Party' };
  const sentBack = deckOf(runPayload({ analyzedEvents: [before] })).cards[0];
  const note = rq.buildDecision({ key: sentBack.key, kind: 'new', verdict: 'reject', snapshot: sentBack.proposal, reason: { mode: 'fix', tags: ['wrong title'], text: 'not descriptive enough' } });
  const pastNote = rq.buildDecision({ key: 'event|old party|somewhere|2020-01-01', kind: 'new', verdict: 'reject', snapshot: { title: 'Old Party', startDate: '2020-01-01T02:00:00.000Z' }, reason: { mode: 'fix', tags: [], text: 'x' } });
  const goneNote = rq.buildDecision({ key: 'event|vanished party|elsewhere|2030-12-01', kind: 'new', verdict: 'reject', snapshot: { title: 'Vanished Party', startDate: '2030-12-01T02:00:00.000Z' }, reason: { mode: 'fix', tags: [], text: 'y' } });
  let store = rq.emptyDecisionStore();
  for (const decision of [note, pastNote, goneNote]) store = rq.upsertDecision(store, decision);

  const deck = deckOf(runPayload({ analyzedEvents: [after] }), store);
  const renamed = deck.cards.find((card) => card.proposal.title === 'Lodge NY: The Bear Party');
  assert.ok(renamed, 'the fixed card is back on the stack');
  assert.equal(renamed.prior.verdict, 'reject');
  assert.equal(renamed.prior.reason.text, 'not descriptive enough', 'your note rides on it');
  assert.deepEqual(renamed.prior.drift, ['title (was “The Bear Party”)']);
  assert.deepEqual(deck.waitingGone.map((entry) => entry.title), ['Vanished Party'], 'answered and past notes are not "waiting"; a truly missing future one still is');

  // The fixed night was approved and written: this run only proposes a no-op
  // merge for it, so there is no card — the note is answered all the same,
  // even when the old card had no place of its own (an aggregator's copy).
  const placeless = rq.buildDecision({ key: 'event|bear party|nyc|' + sentBack.key.split('|')[3], kind: 'new', verdict: 'reject', snapshot: { title: 'The Bear Party', city: 'nyc', startDate: day }, reason: { mode: 'fix', tags: [], text: 'merge with lodge?' } });
  const saved = { ...after, _action: 'merge', _mergeNoOp: true, _changes: ['notes'], _existingEvent: { title: after.title }, _original: { scraper: {}, calendar: { title: after.title } } };
  const settled = deckOf(runPayload({ analyzedEvents: [saved] }), rq.upsertDecision(store, placeless));
  assert.deepEqual(settled.waitingGone.map((entry) => entry.title), ['Vanished Party']);
});

test('buildDeck: dropped-as-not-bear events become one card per party (future only), decided once a verdict is stored', () => {
  const dropped = (title, start, reason = 'ai: no bear language') => ({
    title, startDate: start, venue: '3 Dollar Bill', reason, host: 'www.3dollarbillbk.com',
    event: { title, startDate: start, endDate: start, bar: '3 Dollar Bill', address: '260 Meserole St', city: 'nyc', timezone: 'America/New_York', source: 'ai-web', image: 'https://x/y.jpg' }
  });
  const payload = runPayload({
    analyzedEvents: [newEvent()],
    bearDroppedEvents: [
      dropped('Dolly Parton Tribute', iso(FUTURE)),
      dropped('Dolly Parton Tribute', iso(FUTURE + 7 * 86400000)),
      dropped('Charli Party', iso(FUTURE)),
      dropped('Ancient Party', '2020-01-01T02:00:00.000Z')
    ]
  });
  const deck = deckOf(payload);
  const droppedCards = deck.cards.filter((card) => card.kind === 'dropped');
  assert.deepEqual(droppedCards.map((card) => [card.proposal.title, card.proposal.occurrences]), [['Dolly Parton Tribute', 2], ['Charli Party', 1]]);
  assert.equal(droppedCards[0].key, 'dropped|dolly parton tribute|3dollarbill', 'dateless key: the verdict is about the party');
  assert.equal(droppedCards[0].proposal.dropReason, 'ai: no bear language');
  assert.deepEqual(droppedCards[0].display.bearIdentity, { title: 'Dolly Parton Tribute', bar: '3 Dollar Bill', address: '260 Meserole St', location: '', city: 'nyc' });
  assert.equal(deck.counts.dropped, 2);
  assert.equal(deck.counts.pending, 1, 'dropped cards do not count as pending proposals');

  const verdicts = [{ verdict: 'bear', stampedAt: '2030-01-01T00:00:00.000Z', title: 'Dolly Parton Tribute', venue: '3 Dollar Bill', address: '', location: '', city: 'nyc' }];
  const judged = deckOf(payload, rq.emptyDecisionStore(), { bearVerdicts: verdicts });
  assert.deepEqual(judged.cards.filter((card) => card.kind === 'dropped').map((card) => card.proposal.title), ['Charli Party']);
  const decided = judged.decided.find((entry) => entry.kind === 'dropped');
  assert.equal(decided.decision.verdict, 'approve');
  assert.equal(decided.decision.bearVerdict, 'bear');
  assert.equal(judged.counts.droppedDecided, 1);
  // The kept event card knows the store too.
  const keptWithVerdict = deckOf(runPayload({ analyzedEvents: [newEvent()] }), rq.emptyDecisionStore(), {
    bearVerdicts: [{ verdict: 'not_bear', stampedAt: '2030-01-01T00:00:00.000Z', title: 'FURBALL NYC', venue: 'Rockbar', city: 'nyc' }]
  });
  assert.equal(keptWithVerdict.cards[0].display.bearVerdict, 'not_bear');
});

test('buildDeck: a decided card the phone already wrote is marked with when and how', () => {
  const approved = newEvent({ _ownerReviewApproved: { key: 'event|furball|rockbar|2030-10-03', stampedAt: '2030-01-01T00:00:00.000Z' }, _action: 'merge', _existingEvent: { title: 'FURBALL', startDate: iso(FUTURE), endDate: iso(FUTURE + 4 * 3600 * 1000) }, _original: { scraper: {}, calendar: { title: 'FURBALL', startDate: iso(FUTURE), endDate: iso(FUTURE + 4 * 3600 * 1000), website: 'https://furball.nyc/' } }, _changes: ['title'], _mergeNoOp: false });
  const payload = runPayload({ analyzedEvents: [approved], executions: [{ executedAt: '2030-01-02T03:04:05.000Z', via: 'owner-review', processed: 1 }] });
  const store = rq.upsertDecision(rq.emptyDecisionStore(), rq.buildDecision({ key: 'event|furball|rockbar|2030-10-03', kind: 'merge', verdict: 'approve', snapshot: { changes: { title: { from: 'FURBALL NYC', to: 'FURBALL NYC' } } } }));
  const deck = deckOf(payload, store);
  assert.equal(deck.decided.length, 1);
  assert.deepEqual(deck.decided[0].executed, { at: '2030-01-02T03:04:05.000Z', as: 'updated' });
  assert.equal(deck.decided[0].pendingExecute, false, 'written → nothing left to execute');
  assert.equal(deck.lastExecution.processed, 1);
  assert.equal(deck.lastExecution.via, 'owner-review');
  const untouched = deckOf(runPayload({ analyzedEvents: [newEvent()] }), rq.upsertDecision(rq.emptyDecisionStore(), rq.buildDecision({ key: 'event|furball|rockbar|2030-10-03', verdict: 'approve' })));
  assert.equal(untouched.decided[0].executed, null, 'approved but not yet written → no mark');
  assert.equal(untouched.decided[0].pendingExecute, true, 'and still waiting for Execute on phone');
  assert.equal(untouched.lastExecution, null);
  // An approval OLDER than the run's last execution was already handed to
  // the phone (written or withheld there): not pending, even without a mark.
  const handed = deckOf(
    runPayload({ analyzedEvents: [newEvent()], executions: [{ executedAt: '2030-01-05T00:00:00.000Z', via: 'owner-review', processed: 0 }] }),
    rq.upsertDecision(rq.emptyDecisionStore(), rq.buildDecision({ key: 'event|furball|rockbar|2030-10-03', verdict: 'approve' }, { now: new Date('2030-01-04T00:00:00Z') }))
  );
  assert.equal(handed.decided[0].pendingExecute, false);
  const newer = deckOf(
    runPayload({ analyzedEvents: [newEvent()], executions: [{ executedAt: '2030-01-05T00:00:00.000Z', via: 'owner-review', processed: 0 }] }),
    rq.upsertDecision(rq.emptyDecisionStore(), rq.buildDecision({ key: 'event|furball|rockbar|2030-10-03', verdict: 'approve' }, { now: new Date('2030-01-06T00:00:00Z') }))
  );
  assert.equal(newer.decided[0].pendingExecute, true, 'approved after the last execution → pending');
});

test('buildDeck: a row the phone already wrote stays decided even when the fresh analysis changed its shape', () => {
  // Approved on the deck as NEW; the phone found it in the calendar and wrote
  // it as a merge with a title change. The approval's snapshot no longer
  // "covers" that proposal — but the write happened, so no new card.
  const written = newEvent({
    _ownerReviewApproved: { key: 'event|furball|rockbar|2030-10-03', stampedAt: '2030-01-01T00:00:00.000Z' },
    _action: 'merge',
    _existingEvent: { title: 'FURBALL', startDate: iso(FUTURE), endDate: iso(FUTURE + 4 * 3600 * 1000) },
    _original: { scraper: {}, calendar: { title: 'FURBALL', startDate: iso(FUTURE), endDate: iso(FUTURE + 4 * 3600 * 1000), website: 'https://furball.nyc/' } },
    _changes: ['title'],
    _mergeNoOp: false
  });
  const payload = runPayload({ analyzedEvents: [written], executions: [{ executedAt: '2030-01-02T03:04:05.000Z', via: 'owner-review' }] });
  const store = rq.upsertDecision(rq.emptyDecisionStore(), rq.buildDecision({ key: 'event|furball|rockbar|2030-10-03', kind: 'new', verdict: 'approve', snapshot: { kind: 'new', changes: {} } }));
  const deck = deckOf(payload, store);
  assert.equal(deck.cards.length, 0, 'not re-offered');
  assert.equal(deck.decided.length, 1);
  assert.equal(deck.decided[0].decision.verdict, 'approve');
  assert.deepEqual(deck.decided[0].executed, { at: '2030-01-02T03:04:05.000Z', as: 'updated' });
  // Even with the decision store cleared, the written row stays decided.
  const cleared = deckOf(payload, rq.emptyDecisionStore());
  assert.equal(cleared.cards.length, 0);
  assert.equal(cleared.decided[0].decision.stampedAt, '2030-01-01T00:00:00.000Z');
});

test('buildDeck: an execution recorded on an earlier run keeps the approval executed on a later run\'s deck', () => {
  const store = rq.upsertDecision(rq.emptyDecisionStore(), rq.buildDecision({ key: 'event|furball|rockbar|2030-10-03', verdict: 'approve' }, { now: new Date('2030-01-04T00:00:00Z') }));
  const later = runPayload({ analyzedEvents: [newEvent()] });
  const prior = [{ runId: '20300103-050000', executedAt: '2030-01-05T00:00:00.000Z', via: 'owner-review', processed: 6, failed: 0, actionCounts: { create: 1, update: 5 } }];
  const deck = rq.buildDeck(later, store, { runId: '20300106-050000', executions: prior });
  assert.equal(deck.decided[0].pendingExecute, false, 'handed to the phone from the earlier run → not pending again');
  assert.equal(deck.decided[0].executed, null, 'no written row on THIS run, so no mark');
  assert.equal(deck.lastExecution.runId, '20300103-050000');
  assert.equal(deck.lastExecution.at, '2030-01-05T00:00:00.000Z');
  assert.equal(deck.lastExecution.processed, 6);
  // An approval newer than every execution anywhere is still pending.
  const fresh = rq.upsertDecision(rq.emptyDecisionStore(), rq.buildDecision({ key: 'event|furball|rockbar|2030-10-03', verdict: 'approve' }, { now: new Date('2030-01-07T00:00:00Z') }));
  assert.equal(rq.buildDeck(later, fresh, { runId: '20300106-050000', executions: prior }).decided[0].pendingExecute, true);
  // The displayed run's own, newer execution wins the summary line.
  const own = runPayload({ analyzedEvents: [newEvent()], executions: [{ executedAt: '2030-01-08T00:00:00.000Z', via: 'owner-review', processed: 2 }] });
  const ownDeck = rq.buildDeck(own, fresh, { runId: '20300106-050000', executions: prior });
  assert.equal(ownDeck.lastExecution.runId, ownDeck.runId, 'tagged with the displayed run (its payload names the run)');
  assert.equal(ownDeck.decided[0].pendingExecute, false);
});

test('collectExecutions gathers every run file\'s executions newest-last, tagged with the run id, and caches by mtime', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chunky-review-exec-'));
  const runsDir = path.join(dir, 'runs');
  fs.mkdirSync(runsDir);
  const write = (runId, executions) => fs.writeFileSync(path.join(runsDir, `${runId}.json`), JSON.stringify({ summary: { runId }, analyzedEvents: [], executions }));
  write('20300101-050000', [{ executedAt: '2030-01-01T10:00:00.000Z', via: 'owner-review', processed: 1 }]);
  write('20300102-050000', []);
  write('20300103-050000', [{ executedAt: '2030-01-03T10:00:00.000Z', via: 'owner-review', processed: 2 }, { executedAt: '2030-01-02T23:00:00.000Z', via: 'owner-review', processed: 3 }]);
  fs.writeFileSync(path.join(runsDir, '.20300104-050000.json.icloud'), '');
  const all = rq.collectExecutions(dir);
  assert.deepEqual(all.map((entry) => [entry.runId, entry.executedAt, entry.processed]), [
    ['20300101-050000', '2030-01-01T10:00:00.000Z', 1],
    ['20300103-050000', '2030-01-02T23:00:00.000Z', 3],
    ['20300103-050000', '2030-01-03T10:00:00.000Z', 2]
  ]);
  assert.deepEqual(rq.collectExecutions(dir), all, 'stable on a second read');
  assert.deepEqual(rq.collectExecutions(path.join(dir, 'missing')), []);
});

// ---------------------------------------------------------------------------
// Rejections come back when the scraper changes what it shows (round 2,
// 2026-09-16): the card carries `prior`, "not bear" holds, and a 🐻 on the
// party reverses a "not bear" rejection.
// ---------------------------------------------------------------------------
const { SharedCore: ReviewSharedCore } = require('../scripts/shared-core');
const { EventSchema: ReviewEventSchema } = require('../scripts/event-schema');

test('buildDeck: a rejected new card returns with `prior` once its image (or any shown field) changes; "not bear" keeps it decided', () => {
  const first = deckOf(runPayload({ analyzedEvents: [newEvent()] }));
  assert.equal(first.cards.length, 1);
  let store = rq.upsertDecision(rq.emptyDecisionStore(), rq.buildDecision({
    key: first.cards[0].key, kind: 'new', verdict: 'reject', reason: { tags: [], text: 'Image seems wrong?' }, snapshot: first.cards[0].proposal
  }));

  const unchanged = deckOf(runPayload({ analyzedEvents: [newEvent()] }), store);
  assert.equal(unchanged.cards.length, 0, 'the same proposal stays decided');
  assert.equal(unchanged.counts.rejected, 1);

  const fixed = deckOf(runPayload({ analyzedEvents: [newEvent({ image: 'https://furball.nyc/flyer-2027.jpg' })] }), store);
  assert.equal(fixed.cards.length, 1, 'a changed card is back');
  assert.equal(fixed.decided.length, 0);
  assert.equal(fixed.cards[0].prior.verdict, 'reject');
  assert.equal(fixed.cards[0].prior.reason.text, 'Image seems wrong?');
  assert.deepEqual(fixed.cards[0].prior.drift, ['image']);
  assert.equal(first.cards[0].prior, undefined, 'a first-time card carries no prior');

  store = rq.upsertDecision(rq.emptyDecisionStore(), rq.buildDecision({
    key: first.cards[0].key, kind: 'new', verdict: 'reject', reason: { tags: ['not bear'], text: '' }, snapshot: first.cards[0].proposal
  }));
  const stillOut = deckOf(runPayload({ analyzedEvents: [newEvent({ image: 'https://furball.nyc/flyer-2027.jpg' })] }), store);
  assert.equal(stillOut.cards.length, 0, '"not bear" is about the party, whatever the card shows');
});

test('clearNotBearRejections: a 🐻 on the party removes its "not bear" rejections (any night), nothing else', () => {
  const core = new ReviewSharedCore(CITIES, { eventSchema: ReviewEventSchema });
  const first = deckOf(runPayload({ analyzedEvents: [newEvent()] }));
  const key = first.cards[0].key;
  const otherNight = key.replace(/\d{4}-\d{2}-\d{2}$/, '2030-10-10');
  let store = rq.emptyDecisionStore();
  store = rq.upsertDecision(store, rq.buildDecision({ key, kind: 'new', verdict: 'reject', reason: { tags: ['not bear'], text: '' }, snapshot: first.cards[0].proposal }));
  store = rq.upsertDecision(store, rq.buildDecision({ key: otherNight, kind: 'new', verdict: 'reject', reason: { tags: ['not bear'], text: '' }, snapshot: null }));
  store = rq.upsertDecision(store, rq.buildDecision({ key: 'event|other party|rockbar|2030-10-03', kind: 'new', verdict: 'reject', reason: { tags: ['not bear'], text: '' }, snapshot: null }));
  store = rq.upsertDecision(store, rq.buildDecision({ key: key.replace('2030-10-03', '2030-10-17'), kind: 'new', verdict: 'reject', reason: { tags: ['bad image'], text: '' }, snapshot: null }));

  const cleared = rq.clearNotBearRejections(store, core, { title: 'FURBALL NYC', bar: 'Rockbar', address: '185 Christopher St, New York, NY', city: 'nyc' });
  assert.deepEqual(cleared.removed.sort(), [key, otherNight].sort());
  assert.equal(cleared.store.decisions.length, 2, 'another party and a non-bear reason stay');
  assert.deepEqual(rq.clearNotBearRejections(store, core, { title: '' }).removed, [], 'no title identity: nothing removed');
});

test('buildDeck: pending nights of one party are one series card; a night decided covers its siblings (with `via`); a night that differs is back with the sibling as prior', () => {
  const nights = [0, 7, 14].map((days) => newEvent({
    title: 'DADDY POP', bar: 'Eagle Wilton Manors', city: 'fort-lauderdale', timezone: 'America/New_York',
    startDate: iso(FUTURE + days * 86400000), endDate: iso(FUTURE + days * 86400000 + 4 * 3600000),
    url: 'https://eaglebarwm.com/event/daddy-pop/' + days + '/', image: 'https://eaglebarwm.com/daddy-pop-1.png'
  }));
  const first = deckOf(runPayload({ analyzedEvents: nights }));
  assert.equal(first.cards.length, 3);
  assert.equal(first.cards[0].series.size, 3);
  assert.deepEqual(first.cards.map((c) => c.series.key), Array(3).fill(first.cards[0].series.key));
  assert.equal(first.cards[0].series.nights.length, 3);
  assert.match(first.cards[0].series.nights[0].label, /^[A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}$/, 'nights are labelled in the event zone');
  assert.equal(deckOf(runPayload({ analyzedEvents: [nights[0]] })).cards[0].series, undefined, 'a lone night is no series');

  const store = rq.upsertDecision(rq.emptyDecisionStore(), rq.buildDecision({ key: first.cards[0].key, kind: 'new', verdict: 'approve', snapshot: first.cards[0].proposal }));
  const later = deckOf(runPayload({ analyzedEvents: nights }), store);
  assert.equal(later.cards.length, 0, 'the other nights inherit the decision');
  assert.equal(later.decided.length, 3);
  assert.deepEqual(later.decided.map((d) => d.via || null), [null, first.cards[0].key, first.cards[0].key]);
  assert.ok(later.decided.every((d) => d.pendingExecute), 'inherited approvals still wait for the phone');

  const newFlyer = nights.map((night, i) => (i === 2 ? { ...night, image: 'https://eaglebarwm.com/daddy-pop-halloween.png' } : night));
  const differs = deckOf(runPayload({ analyzedEvents: newFlyer }), store);
  assert.equal(differs.cards.length, 1);
  assert.equal(differs.cards[0].prior.verdict, 'approve');
  assert.equal(differs.cards[0].prior.night, first.cards[0].key.split('|')[3]);
  assert.deepEqual(differs.cards[0].prior.drift, ['image']);
});

// ---------------------------------------------------------------------------
// One party, many nights (owner note 2026-09-27 on "Jockstrap Wednesday",
// thirteen Wednesdays from one source): the series card says its rhythm, the
// decision store keeps one decision per night, and one note on N nights
// reads as one note.
// ---------------------------------------------------------------------------

test('describeSeriesCadence: three or more nights a week apart are "every <weekday>"; anything else lists its dates', () => {
  const weekly = rq.describeSeriesCadence(['2026-10-14', '2026-09-30', '2026-10-07']);
  assert.deepEqual(weekly, { text: 'every Wednesday', stepDays: 7, weekday: 'Wednesday', from: '2026-09-30', to: '2026-10-14', nights: 3 });
  assert.equal(rq.describeSeriesCadence(['2026-09-30', '2026-10-14', '2026-10-28']).text, 'every other Wednesday');
  // Across the end of daylight saving (2026-11-01) the local days are still 7 apart.
  assert.equal(rq.describeSeriesCadence(['2026-10-24', '2026-10-31', '2026-11-07', '2026-11-14']).text, 'every Saturday');
  assert.equal(rq.describeSeriesCadence(['2026-09-30', '2026-10-07']), null, 'two nights are not a rhythm');
  assert.equal(rq.describeSeriesCadence(['2026-09-30', '2026-10-07', '2026-10-21']), null, 'a skipped week: the dates are listed');
  assert.equal(rq.describeSeriesCadence(['2026-10-02', '2026-11-06', '2026-12-04']), null, 'first Fridays are not a fixed step');
  assert.equal(rq.describeSeriesCadence(['2026-09-30', '2026-09-30', '2026-10-07', 'junk', '']), null, 'repeats and junk are not nights');
  assert.equal(rq.describeSeriesCadence(null), null);
});

test('buildDeck: a series card says its rhythm; another party and a merge never join it; a night decided alone leaves the group; one swipe stores one decision per night', () => {
  const night = (days) => newEvent({
    title: 'Jockstrap Wednesday', bar: 'Eagle NYC', address: '554 W 28th St, New York, NY 10001', source: 'ai-web',
    startDate: iso(FUTURE + days * 86400000), endDate: iso(FUTURE + days * 86400000 + 4 * 3600000),
    url: '', image: 'https://cdn.example/jockstrap-' + days + '.jpg', _parserConfig: { name: 'Thotyssey', parser: 'ai-web', dryRun: false }
  });
  const nights = [0, 7, 14, 21].map(night);
  const other = newEvent({ title: 'Bear Happy Hour', bar: 'Eagle NYC', address: '554 W 28th St, New York, NY 10001' });
  const merge = mergeEvent({ title: 'Jockstrap Wednesday: Finals', bar: 'Eagle NYC',
    _existingEvent: { title: 'Jockstrap Wednesday', identifier: 'J', startDate: iso(FUTURE), endDate: iso(FUTURE + 4 * 3600000), location: '40.75, -74.0', notes: 'bar: Eagle NYC' },
    _original: { scraper: {}, calendar: { title: 'Jockstrap Wednesday', startDate: iso(FUTURE), notes: 'bar: Eagle NYC' } } });
  const payload = runPayload({ analyzedEvents: nights.concat([other, merge]) });
  const deck = deckOf(payload);
  const series = deck.cards.filter((card) => card.series);
  assert.equal(series.length, 4, 'the four nights, nothing else');
  assert.ok(series.every((card) => card.kind === 'new' && card.proposal.title === 'Jockstrap Wednesday'));
  assert.equal(series[0].series.size, 4);
  assert.deepEqual(series[0].series.cadence, { text: 'every Thursday', stepDays: 7, weekday: 'Thursday', from: '2030-10-03', to: '2030-10-24', nights: 4 });
  assert.deepEqual(series[0].series.nights.map((entry) => entry.day), ['2030-10-03', '2030-10-10', '2030-10-17', '2030-10-24']);
  assert.deepEqual(series[0].series.differs, ['image'], 'each night has its own flyer here, so a decision does not carry over by itself');
  assert.equal(deck.cards.find((card) => card.proposal.title === 'Bear Happy Hour').series, undefined, 'another party at the same venue is its own card');
  assert.equal(deck.cards.find((card) => card.kind === 'merge').series, undefined, 'a merge keeps its own card and its own diff');

  // The owner unfolds the card ("one at a time") and decides the second night alone.
  const alone = rq.upsertDecision(rq.emptyDecisionStore(), rq.buildDecision({ key: series[1].key, kind: 'new', verdict: 'approve', runId: deck.runId, snapshot: series[1].proposal }));
  // Low risk (2026-11-11): the other nights of a party he just approved
  // differ only in their flyer, so each waits as a tile on the Low risk tab.
  const tiles = deckOf(payload, alone).cards.filter((card) => card.kind === 'new' && card.proposal.title === 'Jockstrap Wednesday');
  assert.deepEqual(tiles.map((card) => [card.key.split('|')[3], card.lowRisk, card.series]), ['2030-10-03', '2030-10-17', '2030-10-24'].map((day) => [day, 'repeat', undefined]));
  // Pulled out to the stack, they are one group of three again.
  const held = Object.fromEntries(tiles.map((card) => [card.key, '2030-01-01T00:00:00.000Z']));
  const rest = deckOf(payload, alone, { deckSettings: { held } }).cards.filter((card) => card.series);
  assert.deepEqual(rest.map((card) => card.key.split('|')[3]), ['2030-10-03', '2030-10-17', '2030-10-24'], 'the decided night left the group');
  assert.equal(rest[0].series.size, 3);
  assert.equal(rest[0].series.cadence, null, 'no longer a week apart — the nights are listed');

  // One swipe on the folded card = what the page does: one POST per night,
  // each under that night's own key, the note on every one of them.
  const reason = { mode: 'fix', tags: [], text: 'same for every night' };
  let store = alone;
  for (const card of rest) store = rq.upsertDecision(store, rq.buildDecision({ key: card.key, kind: card.kind, verdict: 'reject', runId: deck.runId, snapshot: card.proposal, reason }));
  assert.deepEqual(store.decisions.map((decision) => decision.key).sort(), series.map((card) => card.key).sort(), 'one decision per night, keyed as ever');
  for (const decision of store.decisions) {
    assert.deepEqual(Object.keys(decision).sort(), ['key', 'kind', 'reason', 'runId', 'snapshot', 'stampedAt', 'verdict'], 'the store shape the phone reads is unchanged');
  }
  assert.deepEqual(store.decisions.filter((decision) => decision.verdict === 'reject').map((decision) => decision.reason.text), Array(3).fill('same for every night'));
  const after = deckOf(payload, store);
  assert.equal(after.cards.filter((card) => card.proposal.title === 'Jockstrap Wednesday').length, 0);
  const decided = after.decided.filter((entry) => entry.proposal.title === 'Jockstrap Wednesday');
  assert.equal(decided.length, 4);
  assert.ok(decided.every((entry) => !entry.via && entry.decision.key === entry.key), 'every night stands on its own decision');
});

test('formatRejectionsText: one note on the nights of one party is one line naming the nights; a different note or a lone night keeps its own line; the same update with the same note is one line', () => {
  const snapshot = (day, overrides = {}) => ({ kind: 'new', title: 'Jockstrap Wednesday', startDate: `${day}T02:00:00.000Z`, bar: 'Eagle NYC', city: 'nyc', source: 'Thotyssey', ...overrides });
  const note = { mode: 'fix', tags: [], text: 'Should we just create a recurring event?' };
  let store = rq.emptyDecisionStore();
  for (const day of ['2026-09-30', '2026-10-07', '2026-10-14']) {
    const next = new Date(Date.parse(`${day}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
    store = rq.upsertDecision(store, rq.buildDecision({ key: `event|jockstrap|eaglenyc|${day}`, kind: 'new', verdict: 'reject', snapshot: snapshot(next), reason: note }));
  }
  store = rq.upsertDecision(store, rq.buildDecision({ key: 'event|jockstrap|eaglenyc|2026-10-21', kind: 'new', verdict: 'reject', snapshot: snapshot('2026-10-22'), reason: { mode: 'fix', tags: ['bad image'], text: '' } }));
  for (const day of ['2026-10-03', '2026-11-07']) {
    store = rq.upsertDecision(store, rq.buildDecision({ key: `event|woof|sfeagle|${day}`, kind: 'new', verdict: 'reject', snapshot: snapshot(day, { title: 'WOOF!', bar: 'SF Eagle', source: 'SF Eagle' }), reason: { tags: ['not bear'] } }));
  }
  for (const day of ['2026-10-02', '2026-10-09']) {
    store = rq.upsertDecision(store, rq.buildDecision({ key: `event|fuzzy|nowhere|${day}`, kind: 'merge', verdict: 'reject', snapshot: snapshot(day, { kind: 'merge', title: 'Fuzzy', bar: 'Nowhere', changes: { title: { from: 'Fuzzy at Nowhere', to: 'Fuzzy' } } }), reason: { tags: ['wrong title'] } }));
  }
  const lines = rq.formatRejectionsText(store).split('\n');
  assert.deepEqual(lines, [
    '- [NEEDS FIX] NEW Jockstrap Wednesday — 3 nights (every Wednesday, 2026-09-30 … 2026-10-14) @ Eagle NYC [Thotyssey] — Should we just create a recurring event?',
    '- [NEEDS FIX] NEW Jockstrap Wednesday — 2026-10-22 @ Eagle NYC [Thotyssey] {bad image}',
    '- [REJECTED] MERGE Fuzzy — 2026-10-02 + 1 more with the same change (Fuzzy 2026-10-09) @ Nowhere [Thotyssey] {wrong title} (title: Fuzzy at Nowhere → Fuzzy)',
    '- [NOT BEAR] NEW WOOF! — 2 nights (2026-10-03, 2026-11-07) @ SF Eagle [SF Eagle] {not bear}'
  ]);
});

test('bear verdicts on the deck: a dropped twin is decided by the verdict on the decorated title and names it; an undo clears what covers it, an exact verdict first', () => {
  const place = { address: '554 W 28th St, New York, NY 10001, USA', location: '40.751694, -74.004306', city: 'nyc' };
  const decorated = ['🩲 JOCKSTRAP WEDNESDAY | 🎧 DJ MITCH FERRINO | $20 CASH COVER', '🩲 JOCKSTRAP WEDNESDAY | 🎧 DJ SAM GEE | $20 CASH COVER', '🩲 JOCKSTRAP WEDNESDAY 🎧 IPOK 💰 20 CASH COVER'];
  const verdicts = decorated.map((title, index) => ({ verdict: 'not_bear', stampedAt: `2026-09-2${index}T14:44:19.000Z`, title, venue: 'Eagle NYC', ...place }))
    .concat([{ verdict: 'not_bear', stampedAt: '2026-09-20T17:57:59.000Z', title: 'JOCKSTRAP HAPPY HOUR 💰10 DONATION', venue: 'Eagle NYC', ...place }]);
  const event = { title: 'Jockstrap Wednesday', startDate: iso(FUTURE), endDate: iso(FUTURE + 4 * 3600000), bar: 'Eagle NYC', timezone: 'America/New_York', source: 'ai-web', ...place };
  const payload = runPayload({ bearDroppedEvents: [{ title: event.title, startDate: event.startDate, venue: event.bar, reason: 'manual store: not_bear (verdict stamped 2026-09-22) — same party as "🩲 JOCKSTRAP WEDNESDAY 🎧 IPOK 💰 20 CASH COVER"', host: 'tockify.com', event }] });
  assert.equal(deckOf(payload).cards.filter((card) => card.kind === 'dropped').length, 1, 'without the store it is a card');
  const deck = deckOf(payload, rq.emptyDecisionStore(), { bearVerdicts: verdicts });
  assert.equal(deck.cards.length, 0);
  const decided = deck.decided.find((entry) => entry.kind === 'dropped');
  assert.equal(decided.display.bearVerdict, 'not_bear');
  assert.equal(decided.display.bearVerdictOn, decorated[2], 'the newest verdict on the party, by the title it was given on');

  const core = rq.createDeckCore({ config: { cities: CITIES } }, {});
  const undone = rq.clearBearVerdict(verdicts, core, rq.buildBearIdentity(event));
  assert.equal(undone.removed, true);
  assert.deepEqual(undone.removedTitles, decorated);
  assert.deepEqual(undone.verdicts.map((entry) => entry.title), ['JOCKSTRAP HAPPY HOUR 💰10 DONATION'], 'another party at the venue keeps its verdict');
  assert.equal(deckOf(payload, rq.emptyDecisionStore(), { bearVerdicts: undone.verdicts }).cards.length, 1, 'the card is back, and stays back');

  // A 🐻 tapped on the plain title is its own entry; undoing it removes that entry only.
  const tapped = rq.upsertBearVerdict(verdicts, core, rq.buildBearIdentity(event), 'bear');
  assert.equal(tapped.verdicts.length, 5);
  const overruled = deckOf(payload, rq.emptyDecisionStore(), { bearVerdicts: tapped.verdicts }).decided.find((entry) => entry.kind === 'dropped');
  assert.equal(overruled.display.bearVerdict, 'bear', 'the exact title speaks first');
  assert.equal(overruled.display.bearVerdictOn, '');
  const back = rq.clearBearVerdict(tapped.verdicts, core, rq.buildBearIdentity(event));
  assert.deepEqual(back.removedTitles, ['Jockstrap Wednesday']);
  assert.equal(back.verdicts.length, 4);
});

test('buildDeck: merges saying the same thing about sibling nights fold into one series card; a different change stays apart', () => {
  const night = (days, title) => mergeEvent({
    title, bar: 'Nowhere', startDate: iso(FUTURE + days * 86400000), endDate: iso(FUTURE + days * 86400000 + 4 * 3600000),
    _existingEvent: { title: 'Fuzzy at Nowhere', identifier: 'F' + days, startDate: iso(FUTURE + days * 86400000), endDate: iso(FUTURE + days * 86400000 + 4 * 3600000), location: '40.7, -74.0', notes: 'bar: Nowhere' },
    _original: { scraper: {}, calendar: { title: 'Fuzzy at Nowhere', startDate: iso(FUTURE + days * 86400000), notes: 'bar: Nowhere' } },
    _changes: ['title', 'notes']
  });
  const deck = deckOf(runPayload({ analyzedEvents: [night(0, 'Fuzzy'), night(7, 'Fuzzy'), night(14, 'FUZZY!')] }));
  assert.equal(deck.cards.length, 3);
  assert.equal(deck.cards[0].series.size, 2, 'the two identical renames fold');
  assert.equal(deck.cards[1].series.key, deck.cards[0].series.key);
  assert.equal(deck.cards[2].series, undefined, 'the odd rename is its own card');
});

test('run picker: the deck defaults to the newest FULL run; a newer hand-run single parser is labelled and stays selectable', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chunky-review-shape-'));
  const runsDir = rq.getRunsDir(dir);
  fs.mkdirSync(runsDir);
  const parsers = Array.from({ length: 29 }, (_, i) => ({ name: 'Parser ' + i }));
  const full = runPayload({ summary: { runId: '20300101-051500' }, config: { cities: CITIES, config: { dryRun: true }, parsers }, parserResults: parsers.slice(0, 25).map((p) => ({ name: p.name })), runContext: { environment: 'node', type: 'automated', trigger: 'scheduled' } });
  const single = runPayload({ summary: { runId: '20300101-100554' }, config: { cities: CITIES, config: { dryRun: true }, parsers }, parserResults: [{ name: 'The Bear Calendar' }], runContext: { environment: 'scriptable', type: 'manual', trigger: 'app' } });
  fs.writeFileSync(path.join(runsDir, '20300101-051500.json'), JSON.stringify(full));
  fs.writeFileSync(path.join(runsDir, '20300101-100554.json'), JSON.stringify(single));
  try {
    assert.equal(rq.pickLatestRunId(dir), '20300101-051500', 'the full run, not the newer single-parser one');
    const described = rq.describeRunFiles(dir);
    assert.deepEqual(described.map((r) => [r.runId, rq.describeRunShapeLabel(r.shape)]), [['20300101-100554', 'The Bear Calendar only'], ['20300101-051500', '']]);
    assert.equal(rq.isCompleteRunShape(rq.describeRunShape(runPayload())), true, 'a run with no parser list is never excluded');
    assert.equal(rq.describeRunShapeLabel({ configured: 29, ran: ['A', 'B', 'C'] }), '3 of 29 parsers');
    fs.rmSync(path.join(runsDir, '20300101-051500.json'));
    assert.equal(rq.pickLatestRunId(dir), '20300101-100554', 'with no full run, the newest run');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildDeck: cards for a city whose calendar the phone lacks are listed with the exact calendar name to create', () => {
  const payload = runPayload({ analyzedEvents: [newEvent(), newEvent({ title: 'BEAR NIGHT BERLIN', city: 'berlin', bar: 'Woof', address: 'Fuggerstr 37', timezone: 'Europe/Berlin' })], config: { cities: { ...CITIES, berlin: { ...(CITIES.berlin || {}), name: 'Berlin', timezone: 'Europe/Berlin', calendar: 'chunky-dad-berlin', patterns: ['berlin'] } }, config: { dryRun: true }, parsers: [] } });
  const withPhone = deckOf(payload, rq.emptyDecisionStore(), { phoneCalendars: new Set(['nyc']) });
  assert.deepEqual(withPhone.missingCalendars, [{ city: 'berlin', calendarName: 'chunky-dad-berlin', events: 1 }]);
  assert.deepEqual(deckOf(payload).missingCalendars, [], 'no phone calendar list → nothing claimed');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chunky-review-cal-'));
  try {
    const cities = { nyc: { calendar: 'chunky-dad-nyc' }, berlin: { calendar: 'chunky-dad-berlin' }, nola: { calendar: 'chunky-dad-new-orleans' } };
    assert.equal(rq.listPhoneCalendars(dir, cities), null, 'the phone has not listed its calendars → nothing is claimed');
    fs.mkdirSync(path.join(dir, 'calendar-snapshot'));
    fs.writeFileSync(path.join(dir, 'calendar-snapshot', 'berlin.json'), '{}');
    assert.equal(rq.listPhoneCalendars(dir, cities), null, 'per-city snapshots prove nothing about the phone\'s calendar list');
    fs.writeFileSync(path.join(dir, 'calendar-snapshot', 'calendars.json'), JSON.stringify({ version: 1, calendars: ['chunky-dad-nyc', 'chunky-dad-new-orleans', 'Holidays in United States'] }));
    assert.deepEqual([...rq.listPhoneCalendars(dir, cities)].sort(), ['nola', 'nyc'], 'calendar titles mapped to city keys');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('buildDeck: the phone\'s written ledger marks an approval written on any run, and a re-approval since the write is pending again', () => {
  const first = deckOf(runPayload({ analyzedEvents: [newEvent()] }));
  const key = first.cards[0].key;
  const store = rq.upsertDecision(rq.emptyDecisionStore(), { key, kind: 'new', verdict: 'approve', stampedAt: '2030-01-01T00:00:00.000Z', snapshot: first.cards[0].proposal, runId: null, reason: null });
  const ledger = { [key]: { executedAt: '2030-01-01T12:00:00.000Z', action: 'created', title: 'FURBALL NYC' } };
  const written = deckOf(runPayload({ analyzedEvents: [newEvent()] }), store, { writtenLedger: ledger });
  assert.equal(written.decided.length, 1);
  assert.deepEqual(written.decided[0].executed, { at: '2030-01-01T12:00:00.000Z', as: 'created' });
  assert.equal(written.decided[0].pendingExecute, false, 'written → nothing to execute');
  const reapproved = rq.upsertDecision(rq.emptyDecisionStore(), { key, kind: 'new', verdict: 'approve', stampedAt: '2030-01-02T00:00:00.000Z', snapshot: first.cards[0].proposal, runId: null, reason: null });
  const again = deckOf(runPayload({ analyzedEvents: [newEvent()] }), reapproved, { writtenLedger: ledger });
  assert.equal(again.decided[0].executed, null);
  assert.equal(again.decided[0].pendingExecute, true, 'approved after the write → pending');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chunky-ledger-'));
  try {
    assert.deepEqual(rq.loadWrittenLedger(dir), {});
    fs.writeFileSync(path.join(dir, 'written-ledger.json'), JSON.stringify({ version: 1, entries: ledger }));
    assert.deepEqual(rq.loadWrittenLedger(dir), ledger);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the left swipe\'s answers: "needs a fix" is counted as waiting and returns when the card changes; an orphaned note is named', () => {
  const payloadWith = (event) => runPayload({ analyzedEvents: event ? [event] : [] });
  const first = deckOf(payloadWith(newEvent()));
  const card = first.cards.find((entry) => entry.kind === 'new');
  assert.ok(card, 'the fixture has a new card');
  const decision = rq.buildDecision({ key: card.key, kind: 'new', verdict: 'reject', snapshot: card.proposal, reason: { tags: ['bad image'], text: 'wrong flyer', mode: 'fix' } });
  assert.deepEqual(decision.reason, { tags: ['bad image'], text: 'wrong flyer', mode: 'fix' }, 'the mode is stored');
  assert.equal(rq.buildDecision({ key: 'k', verdict: 'reject', reason: { mode: 'banana', tags: ['x'] } }).reason.mode, undefined, 'an unknown mode is dropped');
  const store = rq.upsertDecision(rq.emptyDecisionStore(), decision);

  const waiting = deckOf(payloadWith(newEvent()), store);
  assert.equal(waiting.counts.waiting, 1);
  assert.equal(waiting.decided.find((entry) => entry.key === card.key).rejectionMode, 'fix');
  assert.deepEqual(waiting.waitingGone, []);

  // The scraper now shows another image AND another title for the same card → the
  // title was not asked for, so it is back on the stack (only-the-image would be
  // approved on the owner's behalf — see the auto-approve test).
  const returned = deckOf(payloadWith(newEvent({ image: 'https://cdn.example/the-right-flyer.jpg', title: 'BEEFMINCE x RVT (new name)' })), store);
  assert.ok(returned.cards.some((entry) => entry.prior && entry.prior.reason && entry.prior.reason.text === 'wrong flyer'), 'the fixed card is pending again, carrying the note');
  assert.equal(returned.counts.waiting, 0);

  // The run no longer proposes that card at all → the note is named, not lost.
  const orphaned = deckOf(payloadWith(null), store);
  assert.deepEqual(orphaned.waitingGone.map((entry) => entry.key), [card.key]);
  assert.equal(orphaned.waitingGone[0].reason.text, 'wrong flyer');

  const text = rq.formatRejectionsText(rq.upsertDecision(store, rq.buildDecision({ key: 'event|junk|x|2030-01-01', verdict: 'reject', snapshot: { title: 'Junk' }, reason: { tags: ['fragment'], mode: 'never' } })));
  const lines = text.split('\n');
  assert.ok(lines[0].startsWith('- [NEEDS FIX]'), text);
  assert.ok(lines[1].startsWith('- [NOT AN EVENT]'), text);
});

// ---------------------------------------------------------------------------
// tools/apply-bar-approvals.js — planBarPromotions dedupes by DOOR, not only
// by name: "Locker Room" (Furball's party name, run 20260924-055217) was
// approved at Legacy's own pin and street line.
// ---------------------------------------------------------------------------
test('planBarPromotions: an approval at a curated bar\'s address or pin is a rename, not an addition', () => {
  const { planBarPromotions } = require('../tools/apply-bar-approvals');
  const legacy = { name: 'Legacy', city: 'boston', address: '79 Warrenton St, Boston, MA 02116', coordinates: '42.3499063, -71.0658453' };
  const approval = (snapshot) => ({ kind: 'bar', verdict: 'approve', key: `${snapshot.city}|${snapshot.name}`, snapshot });
  const plan = planBarPromotions({ decisions: [
    approval({ name: 'Locker Room', city: 'boston', address: '79 WARRENTON ST', coordinates: '42.3499063, -71.0658453' }),
    approval({ name: 'Club Cafe', city: 'boston', address: '209 Columbus Ave, Boston, MA 02116', coordinates: '42.3480, -71.0740' }),
    approval({ name: 'Club Café Boston', city: 'boston', address: '209 Columbus Avenue', coordinates: '42.3480100, -71.0740100' })
  ] }, { boston: [legacy] });
  assert.deepEqual(plan.additions.map((entry) => entry.bar.name), ['Club Cafe'], 'one new door; the pin twin in the same batch folds into it');
  assert.deepEqual(plan.skipped.map((entry) => `${entry.name}: ${entry.why}`), [
    'Locker Room: same address/pin as curated "Legacy"',
    'Club Café Boston: same address/pin as curated "Club Cafe"'
  ]);
  // A pin-only approval (no comparable street line) still folds on the pin alone.
  const pinOnly = planBarPromotions({ decisions: [
    approval({ name: 'The Locker Room', city: 'boston', address: 'Boston, MA', coordinates: '42.3499100, -71.0658500' })
  ] }, { boston: [legacy] });
  assert.deepEqual(pinOnly.additions, []);
  assert.equal(pinOnly.skipped[0].why, 'same address/pin as curated "Legacy"');
  // A bar nobody placed is not curated data: "unknown" became
  // data/bars/unknown.json and broke every bars sync after it (2026-10-03).
  const unplaced = planBarPromotions({ decisions: [
    approval({ name: 'New Guernica', city: 'unknown', address: '64-68 Smith Street, Melbourne', coordinates: '-37.8062453, 144.9833075' })
  ] }, {});
  assert.deepEqual(unplaced.additions, []);
  assert.match(unplaced.skipped[0].why, /^no city — /);
});

// ---------------------------------------------------------------------------
// UI review 2026-09-29: the card must be able to tell a stated end from the
// one default the pipeline writes (SPRING at Camp Out read "12:00 AM –
// 3:00 AM" off a page that names no hours).
// ---------------------------------------------------------------------------
test('buildDeck: a stated series the calendar holds nothing of is ONE series card, keyed by its rule, current by its next night, decided once', () => {
  const series = (startMs) => newEvent({ title: 'BEEF', bar: 'Albatross', startDate: iso(startMs), endDate: iso(startMs + 4 * 3600 * 1000), recurrenceRule: 'FREQ=MONTHLY;BYDAY=3TH', _recurring: true, _recurringExport: true, _seriesWrite: true });
  const payload = {
    summary: { runId: '20300101-051500' }, config: { cities: CITIES }, parserResults: [], bearDroppedEvents: [],
    analyzedEvents: [
      // Three rows of one series (one per page it appeared on); the first starts in the past.
      series(FUTURE - 40 * 86400000), series(FUTURE), series(FUTURE + 35 * 86400000),
      newEvent({ title: 'FURBALL NYC' })
    ]
  };
  const deck = rq.buildDeck(payload, rq.emptyDecisionStore(), { now: FUTURE - 10 * 86400000, curatedBars: {} });
  const seriesCards = deck.cards.filter((card) => card.kind === 'series');
  assert.equal(seriesCards.length, 1, 'one card for the series, not one per row');
  assert.equal(deck.counts.series, 1);
  assert.equal(deck.counts.new, 1);
  const card = seriesCards[0];
  assert.equal(card.key, 'series|beef|albatross|FREQ=MONTHLY;BYDAY=3TH');
  assert.equal(card.proposal.recurrenceWords, 'the third Thursday of the month');
  assert.ok(card.proposal.seriesNights.length >= 2, 'the nights it would put on the calendar');
  assert.ok(new Date(card.proposal.startDate).getTime() < FUTURE - 10 * 86400000, 'its first night is past, and it is still current — a series is as current as its next night');
  // A decision on the key covers every row of it.
  const decided = rq.buildDeck(payload, { version: 1, decisions: [rq.buildDecision({ key: card.key, kind: 'series', verdict: 'approve', snapshot: card.proposal })] }, { now: FUTURE - 10 * 86400000, curatedBars: {} });
  assert.equal(decided.cards.filter((c) => c.kind === 'series').length, 0);
  assert.equal(decided.decided.filter((d) => d.kind === 'series').length, 1);
  assert.equal(rq.buildDecision({ key: card.key, kind: 'series', verdict: 'approve' }).kind, 'series');
});

test('buildDeck: a defaulted end rides on the card as display.endDefaulted; a stated end does not', () => {
  const payload = {
    summary: { runId: '20300101-051500' }, config: { cities: CITIES }, parserResults: [], bearDroppedEvents: [],
    analyzedEvents: [
      newEvent({ title: 'SPRING', endDate: iso(FUTURE + 3 * 3600 * 1000), _endDateDefaulted: true }),
      newEvent({ title: 'FURBALL NYC' }),
      // A record read back from the calendar: the notes carry the flag.
      newEvent({ title: 'SAVED DEFAULT', endDate: iso(FUTURE + 3 * 3600 * 1000), endUnknown: 'true' })
    ]
  };
  const deck = rq.buildDeck(payload, rq.emptyDecisionStore(), { now: 0, curatedBars: {} });
  const byTitle = Object.fromEntries(deck.cards.map((card) => [card.proposal.title, card]));
  assert.equal(byTitle.SPRING.display.endDefaulted, true);
  assert.equal(byTitle['FURBALL NYC'].display.endDefaulted, false);
  assert.equal(byTitle['SAVED DEFAULT'].display.endDefaulted, true, 'the notes flag reads the same as the create stamp');
  assert.ok(!('endDefaulted' in byTitle.SPRING.proposal), 'display only — the decision snapshot is unchanged, so no stored decision stops covering its card');
});

test('an undo restores the decision the swipe replaced — the note a card came back with is not thrown away', () => {
  // HYDRATE POOL PARTY (2026-09-29): sent back on 09-27 with a note, back on the deck with a new flyer.
  const note = rq.buildDecision({ key: 'event|hydrate pool party|hoteldelfin|2027-01-31', kind: 'new', verdict: 'reject', runId: '20260927-155245',
    snapshot: { title: 'HYDRATE POOL PARTY' }, reason: { mode: 'fix', tags: [], text: 'The image seems to be “wet and wild” not hydrate' } }, { now: new Date('2026-09-27T21:40:00.000Z') });
  let store = rq.upsertDecision(rq.emptyDecisionStore(), note);
  // A slip of the thumb: approved…
  const slip = rq.buildDecision({ key: note.key, kind: 'new', verdict: 'approve', runId: '20260929-091555', snapshot: { title: 'HYDRATE POOL PARTY' } }, { now: new Date('2026-09-29T15:00:00.000Z') });
  store = rq.upsertDecision(store, slip);
  assert.equal(store.decisions.length, 1);
  assert.equal(store.decisions[0].verdict, 'approve', 'one decision per key: the note is overwritten');
  // …and undone.
  const undone = rq.restoreDecision(store, note.key, note);
  assert.equal(undone.restored, true);
  assert.deepEqual(undone.store.decisions, [note], 'the note is back as it was stored, stamp and all');
  assert.ok(rq.formatRejectionsText(undone.store).includes('[NEEDS FIX] NEW HYDRATE POOL PARTY'), 'and back in the fix queue');

  // Refused: another key's decision, or something that is not a decision.
  assert.equal(rq.restoreDecision(store, note.key, { ...note, key: 'event|other|bar|2027-01-31' }).restored, false);
  assert.equal(rq.restoreDecision(store, note.key, { key: note.key, verdict: 'maybe' }).restored, false);
  assert.equal(rq.restoreDecision(store, note.key, null).restored, false);
  assert.deepEqual(rq.restoreDecision(store, note.key, null).store.decisions, store.decisions, 'a refusal leaves the store as it is');
});

test('bear verdicts: the upsert hands back the verdict it overwrote, and an undo restores it verbatim', () => {
  const core = rq.createDeckCore({ config: { cities: CITIES } }, {});
  const party = { title: 'FURBALL NYC', bar: 'Rockbar', address: '185 Christopher St', location: '', city: 'nyc' };
  const first = rq.upsertBearVerdict([], core, party, 'bear', { now: new Date('2026-09-20T14:00:00.000Z') });
  assert.equal(first.replaced, null, 'nothing to overwrite');
  const slip = rq.upsertBearVerdict(first.verdicts, core, party, 'not_bear', { now: new Date('2026-09-29T15:00:00.000Z') });
  assert.deepEqual(slip.replaced, first.entry);
  assert.equal(slip.verdicts.length, 1);
  const undone = rq.restoreBearVerdict(slip.verdicts, core, slip.replaced);
  assert.equal(undone.restored, true);
  assert.deepEqual(undone.verdicts, [first.entry], 'the 🐻 of 09-20 is back, with its own stamp');
  assert.equal(rq.restoreBearVerdict(slip.verdicts, core, { verdict: 'perhaps', title: 'FURBALL NYC' }).restored, false);
  assert.equal(rq.restoreBearVerdict(slip.verdicts, core, { verdict: 'bear', title: '' }).restored, false, 'no title identity, nothing to restore');
});

// ---------------------------------------------------------------------------
// The same change on different events is one card (owner, 2026-09-29: six
// BeefDip parties each carried "beefdip.com/tags/ → beefdip.com"). Since
// 2026-11-11 a link-only change is not a card at all (the merge rules
// decide links), so the fold is shown on a pin every party shares.
// ---------------------------------------------------------------------------
function beefDipLinkFix(title, days, overrides = {}) {
  const start = iso(FUTURE + days * 86400000);
  const end = iso(FUTURE + days * 86400000 + 4 * 3600000);
  return mergeEvent({
    title, bar: 'Hotel Delfin', startDate: start, endDate: end, location: '20.6, -105.2',
    url: 'https://beefdip.com', website: 'https://beefdip.com',
    notes: 'bar: Hotel Delfin\nwebsite: https://beefdip.com',
    _parserConfig: { name: 'BeefDip', parser: 'ai-web', dryRun: false },
    _existingEvent: { title, identifier: `B${days}`, startDate: start, endDate: end, location: '20.6, -105.2', notes: 'bar: Hotel Delfin\nwebsite: https://beefdip.com/tags/' },
    _original: { scraper: {}, calendar: { title, startDate: start, endDate: end, url: 'https://beefdip.com/tags/', website: 'https://beefdip.com/tags/', notes: 'bar: Hotel Delfin' } },
    _changes: ['url', 'notes'],
    ...overrides
  });
}

function beefDipPinFix(title, days, overrides = {}) {
  const event = beefDipLinkFix(title, days);
  event._existingEvent.notes = 'bar: Hotel Delfin\nwebsite: https://beefdip.com';
  event._existingEvent.location = '20.61, -105.21';
  event._original.calendar.url = 'https://beefdip.com';
  event._original.calendar.website = 'https://beefdip.com';
  event._original.calendar.location = '20.61, -105.21';
  event._changes = ['location', 'notes'];
  return Object.assign(event, overrides);
}

test('buildDeck: a merge whose only stored change is the link is not a card; with another field the link rides on that card', () => {
  const renamed = beefDipLinkFix('PRE WELCOME PARTY', 3);
  renamed._existingEvent.title = 'PRE-WELCOME';
  renamed._original.calendar.title = 'PRE-WELCOME';
  const deck = deckOf(runPayload({ analyzedEvents: [beefDipLinkFix('WELCOME PARTY', 0), beefDipLinkFix('TIDAL WAVE', 1), renamed] }));
  assert.deepEqual(deck.cards.map((card) => card.proposal.title), ['PRE WELCOME PARTY'], 'the two link-only merges are housekeeping');
  assert.deepEqual(Object.keys(deck.cards[0].proposal.changes).sort(), ['title', 'url'], 'the link change is still on the card that another field raised');
});

test('buildDeck: the same change on different events of one source folds into one item; another change, another source or a date change stays apart', () => {
  const beefDipLinkFix = beefDipPinFix;
  const renamed = beefDipLinkFix('PRE WELCOME PARTY', 3);
  renamed._existingEvent.title = 'PRE-WELCOME';
  renamed._original.calendar.title = 'PRE-WELCOME';
  const otherSource = beefDipLinkFix('SOMEONE ELSE', 4, { _parserConfig: { name: 'Bearracuda Events', parser: 'ai-web', dryRun: false } });
  const moved = beefDipLinkFix('MOVED PARTY', 5);
  moved._existingEvent.startDate = iso(FUTURE + 5 * 86400000 - 3600000);
  moved._original.calendar.startDate = moved._existingEvent.startDate;
  const deck = deckOf(runPayload({ analyzedEvents: [
    beefDipLinkFix('WELCOME PARTY', 0), beefDipLinkFix('TIDAL WAVE', 1), beefDipLinkFix('THE BLACK BALL', 2), renamed, otherSource, moved
  ] }));
  assert.equal(deck.cards.length, 6);
  const byTitle = (title) => deck.cards.find((card) => card.proposal.title === title);
  const folded = ['WELCOME PARTY', 'TIDAL WAVE', 'THE BLACK BALL'].map(byTitle);
  assert.deepEqual(folded.map((card) => card.series && card.series.type), ['change', 'change', 'change']);
  assert.equal(new Set(folded.map((card) => card.series.key)).size, 1, 'one item');
  assert.equal(folded[0].series.size, 3);
  assert.deepEqual(folded[0].series.change, [{ field: 'location', from: '20.61, -105.21', to: '20.6, -105.2' }]);
  assert.deepEqual(folded[0].series.nights.map((night) => night.key), folded.map((card) => card.key), 'each event keeps its own key');
  assert.ok(folded[0].series.nights[1].label.startsWith('TIDAL WAVE · '), 'a member is named by its title and its day');
  assert.equal(new Set(folded.map((card) => card.key)).size, 3);
  assert.equal(byTitle('PRE WELCOME PARTY').series, undefined, 'it also renames the event: another change');
  assert.equal(byTitle('SOMEONE ELSE').series, undefined, 'another source');
  assert.equal(byTitle('MOVED PARTY').series, undefined, 'a date is a fact about one event');
});

test('formatRejectionsText: one note on a folded same-change card is one line naming the events', () => {
  const snapshot = (title, day) => ({ kind: 'merge', title, startDate: `${day}T02:00:00.000Z`, bar: 'Hotel Delfin', source: 'BeefDip', changes: { url: { from: 'https://beefdip.com/', to: 'https://beefdip.com/tags/' } } });
  const note = { mode: 'fix', tags: ['wrong link'], text: 'Weird website link change' };
  let store = rq.emptyDecisionStore();
  [['MAD.BEAR RED BALL', '2027-01-27'], ['WELCOME PARTY', '2027-01-25'], ['TIDAL WAVE', '2027-01-29']].forEach(([title, day], index) => {
    store = rq.upsertDecision(store, rq.buildDecision({ key: `event|party${index}|hoteldelfin|${day}`, kind: 'merge', verdict: 'reject', snapshot: snapshot(title, day), reason: note }));
  });
  store = rq.upsertDecision(store, rq.buildDecision({ key: 'event|sweat|hoteldelfin|2027-01-30', kind: 'merge', verdict: 'reject', snapshot: snapshot('SWEAT', '2027-01-30'), reason: { mode: 'fix', tags: ['wrong link'], text: 'a different note' } }));
  assert.deepEqual(rq.formatRejectionsText(store).split('\n'), [
    '- [NEEDS FIX] MERGE MAD.BEAR RED BALL — 2027-01-27 + 2 more with the same change (WELCOME PARTY 2027-01-25, TIDAL WAVE 2027-01-29) @ Hotel Delfin [BeefDip] {wrong link} — Weird website link change (url: https://beefdip.com/ → https://beefdip.com/tags/)',
    '- [NEEDS FIX] MERGE SWEAT — 2027-01-30 @ Hotel Delfin [BeefDip] {wrong link} — a different note (url: https://beefdip.com/ → https://beefdip.com/tags/)'
  ]);
});

test('reject chips: the owner\'s own vocabulary, and a field chip lets a fixed card come back by itself', () => {
  assert.deepEqual(rq.REVIEW_REASON_TAGS, ['wrong link', 'wrong image', 'wrong title', 'wrong venue', 'should merge', 'recurring', 'wrong date or time', 'not bear', 'other']);
  const covered = (tags, drift) => rq.driftCoveredByNoteTags({ reason: { tags }, drift }, {});
  assert.deepEqual(covered(['wrong link'], ['url']), { tags: ['wrong link'], fields: ['url'] });
  assert.deepEqual(covered(['wrong image'], ['image']), { tags: ['wrong image'], fields: ['image'] });
  assert.deepEqual(covered(['bad image'], ['image']), { tags: ['bad image'], fields: ['image'] }, 'a decision stored with the older chip keeps its meaning');
  assert.equal(covered(['wrong link'], ['title']), null, 'a change outside the named field is not the fix');
  assert.equal(covered(['should merge'], ['title']), null, 'a chip that names no field never approves');
  assert.equal(covered(['wrong link', 'recurring'], ['url']), null);
});

test('run picker: a run that could not read the saved calendars is never the default and says so', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chunky-review-degraded-'));
  const runsDir = rq.getRunsDir(dir);
  fs.mkdirSync(runsDir);
  const parsers = Array.from({ length: 10 }, (_, i) => ({ name: 'Parser ' + i }));
  const base = { config: { cities: CITIES, config: { dryRun: true }, parsers }, parserResults: parsers.map((p) => ({ name: p.name })) };
  const good = runPayload({ ...base, summary: { runId: '20300101-194629' }, publishedCalendarSnapshots: { nyc: { status: 'ok' }, sydney: { status: 'unavailable', reason: 'missing' } } });
  const outage = runPayload({ ...base, summary: { runId: '20300102-043418' }, publishedCalendarSnapshots: { nyc: { status: 'unavailable' }, la: { status: 'unavailable' }, sf: { status: 'unavailable' }, chicago: { status: 'ok' } } });
  fs.writeFileSync(path.join(runsDir, '20300101-194629.json'), JSON.stringify(good));
  fs.writeFileSync(path.join(runsDir, '20300102-043418.json'), JSON.stringify(outage));
  try {
    assert.equal(rq.pickLatestRunId(dir), '20300101-194629', 'the last run that read the calendars, not the newer one that could not');
    const labels = rq.describeRunFiles(dir).map((r) => [r.runId, rq.describeRunShapeLabel(r.shape)]);
    assert.deepEqual(labels, [['20300102-043418', 'calendars unread (3) — saved events show as new'], ['20300101-194629', '']]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// All-day conversions on the deck: an event that becomes all-day says the
// same thing on every event it applies to, and folds.
// ---------------------------------------------------------------------------
test('same-change fold: events that become a whole day fold under their kind; a moved start never folds', () => {
  const allDay = (end) => ({ wholeDay: 'time-unknown', source: 'Eagle LA', changes: { endDate: { from: '2037-10-01T10:00:00.000Z', to: end } } });
  const first = rq.getSameChangeSignature(allDay('2037-10-02T06:59:59.000Z'));
  assert.equal(first, 'wholeDay=→time-unknown');
  assert.equal(rq.getSameChangeSignature(allDay('2037-10-09T06:59:59.000Z')), first, 'each night\'s own end instant does not split the fold');
  assert.equal(rq.getSameChangeSignature({ wholeDay: 'time-unknown', changes: { endDate: { from: 'a', to: 'b' }, url: { from: 'https://x.example/a', to: 'https://x.example/b' } } }),
    'wholeDay=→time-unknown;url=https://x.example/a→https://x.example/b', 'another change rides along in the signature');
  assert.equal(rq.getSameChangeSignature({ wholeDay: 'time-unknown', changes: { startDate: { from: 'a', to: 'b' }, endDate: { from: 'c', to: 'd' } } }), '', 'a start that moves is one event\'s own fact');
  // The two kinds never share a card: a festival becoming all-day is not a
  // bar night whose time is unknown.
  const festival = rq.getSameChangeSignature({ wholeDay: 'all-day', changes: { endDate: { from: 'a', to: 'b' } } });
  assert.equal(festival, 'wholeDay=→all-day');
  assert.notEqual(festival, first);
  assert.deepEqual(rq.describeChangeRows({ wholeDay: 'time-unknown', changes: { endDate: { from: 'a', to: 'b' } } }),
    [{ field: 'allDay', from: 'a time the page never stated', to: 'time not listed (saved as all-day)' }]);
  assert.deepEqual(rq.describeChangeRows({ wholeDay: 'all-day', changes: { endDate: { from: 'a', to: 'b' } } }),
    [{ field: 'allDay', from: 'a time the page never stated', to: 'all day' }]);
  assert.equal(rq.getSameChangeSignature({ changes: { endDate: { from: 'a', to: 'b' } } }), '', 'a timed end change still never folds');
});


// ---------------------------------------------------------------------------
// Source audit helpers (tools/source-audit.js uses them) and the audit itself.
// ---------------------------------------------------------------------------

function ledgerLineForAudit(host, extra = {}) {
  return Object.assign({
    v: 1, run_id: '20261008-052207', finished_at: '2026-10-08T09:22:07.543Z', environment: 'node', trigger: 'scheduled', host, parsers: [host],
    pages: 1, outbound_pages: 0, page_errors: 0, errors: [], extracted: 40, events: 8, bear: 8, upcoming: 6, proposals: { new: 0, merge: 2 }, duration_ms: 100,
    status: 'ok', vanished: [], aggregator: false, url: `https://${host}/events/`, lost: [], suspected: 0, listing_gone: false,
    quality: { n: 8, time: 100, place: 100, coords: 100, url: 100, image: 100, desc: 100, flags: {}, bear: { extracted: 40, kept: 8, ai_dropped: 0, manual_dropped: 0, top_reason: '' }, dedup: { removed: 0, pct: 0 }, stability: 100, horizon_days: 30, runs_since_new: 1, errors: {}, churn: { merges: 2, changed: 0, fields: {} } }
  }, extra);
}

function auditHealth(lines) {
  const MetricsSections = require('../scripts/metrics-sections');
  return MetricsSections.assessSourceHealth(lines, { now: new Date('2026-10-08T12:00:00.000Z') });
}

test('readableTextFromHtml strips scripts, styles, head and markup, keeps block breaks, decodes entities, caps', () => {
  const html = '<html><head><title>T</title><style>.a{}</style></head><body><nav><a href="/">Home</a></nav><h1>Eagle &amp; Friends</h1><script>var x = "<p>no</p>";</script><div class="card"><p>Fri, Oct 10 &middot; 9&nbsp;PM</p><p>Bear Night &#8211; Beer Bust</p></div><!-- hidden --><ul><li>one</li><li>two</li></ul></body></html>';
  const out = rq.readableTextFromHtml(html);
  assert.equal(out.text, 'Home\nEagle & Friends\nFri, Oct 10 &middot; 9 PM\nBear Night – Beer Bust\none\ntwo');
  assert.equal(out.truncated, false);
  const capped = rq.readableTextFromHtml(html, 12);
  assert.equal(capped.text, 'Home\nEagle &…');
  assert.equal(capped.truncated, true);
  assert.equal(capped.chars, out.chars);
  assert.deepEqual(rq.readableTextFromHtml(''), { text: '', chars: 0, truncated: false });
});

test('findCachedListingPage: the configured listing url wins, else the shortest path; sniffed from the file head, read in full only once', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chunky-deep-pages-'));
  const pages = path.join(dir, 'storage', 'pages', 'eaglela.com');
  fs.mkdirSync(pages, { recursive: true });
  const write = (name, url, fetchedAt, html) => fs.writeFileSync(path.join(pages, name), JSON.stringify({ url, fetchedAt, statusCode: 200, headers: {}, html }, null, 2));
  write('events__bluf.json', 'https://eaglela.com/events/bluf/', '2026-10-08T01:00:00.000Z', '<p>BLUF</p>');
  write('calendar.json', 'https://eaglela.com/calendar/', '2026-10-06T01:00:00.000Z', '<p>calendar</p>');
  write('events.json', 'https://eaglela.com/events/', '2026-10-07T01:00:00.000Z', '<p>events</p>');
  fs.writeFileSync(path.join(pages, 'junk.json'), '{not json');
  const preferred = rq.findCachedListingPage(dir, 'www.eaglela.com', ['https://www.eaglela.com/calendar']);
  assert.equal(preferred.url, 'https://eaglela.com/calendar/');
  assert.equal(preferred.preferred, true);
  assert.equal(preferred.html, '<p>calendar</p>');
  const shortest = rq.findCachedListingPage(dir, 'eaglela.com', ['https://eaglela.com/nowhere/']);
  assert.equal(shortest.url, 'https://eaglela.com/events/', 'one segment, newest among equals is the listing-ish page');
  assert.equal(shortest.preferred, false);
  assert.equal(rq.findCachedListingPage(dir, 'nothing.example', []), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('eventsForHost: the latest run’s events for one host (attributed like the ledger), sorted by day, with local time and place', () => {
  const payload = {
    parserResults: [
      { name: 'Eagle LA', config: { urls: ['https://eaglela.com/events/'] }, events: [
        { title: 'Beer Bust', startDate: '2026-10-11T22:00:00.000Z', timezone: 'America/Los_Angeles', bar: 'Eagle LA', website: 'https://eaglela.com/events/bust/', isBearEvent: true },
        { title: 'BLUF', startDate: '2026-10-10T04:00:00.000Z', timezone: 'America/Los_Angeles', bar: 'Eagle LA', website: 'https://www.eventbrite.com/e/1', isBearEvent: true },
        { title: 'Brunch', startDate: '2026-10-12T17:00:00.000Z', timezone: 'America/Los_Angeles', website: 'https://eaglela.com/brunch', isBearEvent: false, timeUnknown: true, city: 'la' }
      ] },
      { name: 'Other', config: { urls: ['https://other.example/'] }, events: [{ title: 'Nope', startDate: '2026-10-11T22:00:00.000Z', website: 'https://other.example/x' }] }
    ]
  };
  const rows = rq.eventsForHost(payload, 'eaglela.com');
  assert.deepEqual(rows.map(row => [row.title, row.day, row.time, row.place, row.bear]), [
    ['BLUF', '2026-10-09', '9:00 PM', 'Eagle LA', true],
    ['Beer Bust', '2026-10-11', '3:00 PM', 'Eagle LA', true],
    ['Brunch', '2026-10-12', '', 'la', false]
  ]);
  assert.equal(rows[0].url, 'https://www.eventbrite.com/e/1', 'an outbound page stays the parser’s event');
  assert.deepEqual(rq.eventsForHost(payload, 'nowhere.example'), []);
});


const sourceAudit = require('../tools/source-audit');

test('pickAuditHosts: troubled/lost first, then two-plus quality badges, then the host audited longest ago (never first); cap per run; a host audited today waits; companions skipped; forced hosts win', () => {
  const health = auditHealth([
    ledgerLineForAudit('a.example'),
    ledgerLineForAudit('b.example'),
    ledgerLineForAudit('lost.example', { lost: [{ title: 'Bear Night', bear: true, since: '20261007-052319', seen: 5, days: ['2026-10-18'], new: 0 }] }),
    ledgerLineForAudit('dead.example', { status: 'dead', extracted: 0, events: 0, bear: 0, upcoming: 0, page_errors: 1, errors: ['HTTP 403'] }),
    ledgerLineForAudit('messy.example', { quality: Object.assign(ledgerLineForAudit('x').quality, { image: 10, desc: 0 }) }),
    ledgerLineForAudit('thin.example', { quality: Object.assign(ledgerLineForAudit('x').quality, { time: 10 }) }),
    ledgerLineForAudit('feed.example', { parsers: ['Club'] }),
    ledgerLineForAudit('site.example', { parsers: ['Club'], extracted: 0, events: 0, bear: 0, upcoming: 0, status: 'empty' })
  ]);
  const empty = sourceAudit.emptySourceAuditStore();
  const picks = sourceAudit.pickAuditHosts(health, empty, { today: '2026-10-08', cap: 3 });
  assert.deepEqual(picks.map(pick => pick.host), ['dead.example', 'lost.example', 'thin.example'], 'a sparse host (time on 10% of its kept events) is trouble: front of the line with the dead and the lost');
  assert.match(picks[0].reason, /^dead since/);
  assert.match(picks[2].reason, /^sparse since/);
  assert.equal(sourceAudit.pickAuditHosts(health, empty, { today: '2026-10-08', cap: 4 })[3].reason, '2 quality signals off', 'soft fields off (image, description) are the second band');
  const audited = { ...empty, hosts: { 'dead.example': { date: '2026-10-08' }, 'thin.example': { date: '2026-10-08' }, 'lost.example': { date: '2026-10-07' }, 'messy.example': { date: '2026-10-01' }, 'a.example': { date: '2026-10-02' } } };
  const next = sourceAudit.pickAuditHosts(health, audited, { today: '2026-10-08', cap: 3 });
  assert.deepEqual(next.map(pick => pick.host), ['lost.example', 'messy.example', 'b.example'], 'today’s hosts wait; within the rest, never audited beats audited a week ago');
  assert.equal(next[2].reason, 'never audited');
  assert.ok(!sourceAudit.pickAuditHosts(health, empty, { today: '2026-10-08', cap: 10 }).some(pick => pick.host === 'site.example'), 'a companion is never picked');
  assert.equal(sourceAudit.pickAuditHosts(health, empty, { today: '2026-10-08', cap: 1 }).length, 1);
  assert.deepEqual(sourceAudit.pickAuditHosts(health, empty, { today: '2026-10-08', hosts: ['B.EXAMPLE', 'nowhere'] }).map(pick => pick.host), ['b.example']);
  assert.deepEqual(sourceAudit.pickAuditHosts({ rows: [] }, empty, { today: '2026-10-08' }), []);
});

test('stillOnSite: the series title against the page text line by line — found, not found, one-token titles, accents and case, nothing to compare', () => {
  const page = 'Upcoming\nSat, Oct 11 · 9PM\nBEARDED PIG DISCO\nat Precinct DTLA\nSunday Beer Bust 3pm\nThe Hunt — Gear House Events\nÉvènement: La Cabane à sucre des OURS\n';
  assert.equal(sourceAudit.stillOnSite('Bearded Pig Disco', page).verdict, 'still-listed');
  assert.equal(sourceAudit.stillOnSite('Bearded Pig Disco', page).line, 'bearded pig disco');
  assert.equal(sourceAudit.stillOnSite('Bearded Pig Disco at Precinct', page).verdict, 'still-listed', 'two adjacent lines together');
  assert.equal(sourceAudit.stillOnSite('la cabane a sucre des ours', page).verdict, 'still-listed', 'accents folded');
  // 2026-11-09: words missing from the text are no longer "removed by the
  // site" on their own — that needs the listing shown to cover the lost day
  // (tests at the end of source-audit.test.js).
  assert.equal(sourceAudit.stillOnSite('ONYX', page).verdict, 'unknown');
  assert.equal(sourceAudit.stillOnSite('Beer', page).verdict, 'still-listed', 'a one-token title needs its token on a line');
  assert.equal(sourceAudit.stillOnSite('Furry Friday Underwear Party', page).verdict, 'unknown', 'a stray shared word is not a match');
  assert.equal(sourceAudit.stillOnSite('Bearded Pig Disco', '').verdict, 'unknown');
  assert.equal(sourceAudit.stillOnSite('', page).verdict, 'unknown');
});

test('parseAuditAnswer: JSON inside chatter, strings as items, junk dropped, caps; buildAuditPrompt names the host, the page and every extracted event', () => {
  const parsed = sourceAudit.parseAuditAnswer('Here you go:\n{"missing":[{"title":"Sunday Beer Bust","date":"Sun Oct 11"},"Pup Night", {"nope": 1}],"fake":[{"title":"View Event →","reason":"a button"}],"note":"Mostly matches."} thanks');
  assert.deepEqual(parsed, { missing: [{ title: 'Sunday Beer Bust', date: 'Sun Oct 11' }, { title: 'Pup Night', date: '' }], fake: [{ title: 'View Event →', kind: 'button', reason: 'a button' }], wrong: [], unverified: 0, note: 'Mostly matches.' });
  const kinds = sourceAudit.parseAuditAnswer('{"missing":[],"fake":[{"title":"Book →","kind":"button","reason":"link label"},{"title":"Happening Now","kind":"label","reason":"status"},{"title":"Final Girl","kind":"other","reason":"generic title"},{"title":"Dark Matter","reason":"not an event title — promotional phrasing, not a named event"},{"title":"Select a reservation slot above","reason":"UI prompt/instruction"},{"title":"FALLEN ANGELS: A NIGHT OF PLEASURE, DANCE & VENGEANCE","kind":"heading","reason":"generic"},{"title":"Réserver mon hotel (Disponible BIENTÔT)","kind":"booking","reason":"hotel link"}],"wrong":[],"note":""}');
  assert.deepEqual(kinds.fake.map(item => [item.title, item.kind]), [['Book →', 'button'], ['Happening Now', 'label'], ['Select a reservation slot above', 'prompt'], ['Réserver mon hotel (Disponible BIENTÔT)', 'booking']], 'opinions about naming are not findings; a long title is a heading only in the model\u2019s eyes');
  const narrated = sourceAudit.parseAuditAnswer('{"missing":[],"fake":[],"wrong":[{"title":"The Hunt","issue":"page says Bar Le Diamant"}],"note":""}');
  assert.deepEqual([narrated.wrong, narrated.unverified], [[], 1], 'a narrated issue names no field: counted, never a finding');
  // Checked against what we extracted: a "missing" we have is not missing, a "fake"/"wrong" we never extracted is about nothing, an empty issue is nothing, duplicates collapse.
  const checked = sourceAudit.parseAuditAnswer('{"missing":[{"title":"KYLE HOUSE – Atlanta Pride 2026: Louder & Prouder","date":"Oct 10"},{"title":"Decade Dance","date":"Oct 24"},{"title":"Decade Dance","date":"Oct 24"}],"fake":[{"title":"Book →","kind":"button","reason":"link"},{"title":"Pride Friday","kind":"label","reason":"a day label"},{"title":"Book →","kind":"button","reason":"again"}],"wrong":[{"title":"Latin Night","issue":"page says 9 pm – 3 am"},{"title":"Pride Saturday","issue":""},{"title":"Nowhere Night","issue":"page says 8 pm"}],"note":"n"}', { extracted: ['Decade Dance', 'Book →', 'Latin Night', 'Beer Bust'] });
  assert.deepEqual(checked.missing, [{ title: 'KYLE HOUSE – Atlanta Pride 2026: Louder & Prouder', date: 'Oct 10' }], 'Decade Dance was extracted: not missing');
  assert.deepEqual(checked.fake.map(item => item.title), ['Book →'], 'a label we never extracted is not our fake; once only');
  const dated = sourceAudit.parseAuditAnswer('{"missing":[{"title":"Pride Passes","date":"Oct 08"},{"title":"Show Tables","date":"October 8, 2026"},{"title":"Latin Night","date":"2026-10-17"},{"title":"Trivia","date":"every Thursday"}],"fake":[{"title":"Pride Saturday","kind":"label","reason":"a day label"}],"wrong":[],"note":""}', { extracted: ['Pride 2026 Saturday Afternoon Show'], today: '2026-10-10' });
  assert.deepEqual(dated.missing.map(item => item.title), ['Latin Night', 'Trivia'], 'a printed date before today is not a miss; no date stays');
  assert.deepEqual(dated.fake, [], 'a fake must name an extracted title, not overlap one');
  assert.equal(sourceAudit.auditDateKey('Sat, Oct 11 · 9PM', '2026'), '2026-10-11');
  assert.equal(sourceAudit.auditDateKey('Vendredi 10 Avril 2026', '2026'), '', 'unknown wording is no date');
  assert.deepEqual(checked.wrong, [], 'without the record to compare against, nothing is "wrong"');
  assert.equal(sourceAudit.parseAuditAnswer('no json here'), null);
  assert.equal(sourceAudit.parseAuditAnswer('[1,2]'), null);
  const prompt = sourceAudit.buildAuditPrompt('eaglela.com', 'PAGE TEXT HERE', [{ title: 'Beer Bust', day: '2026-10-11', time: '3:00 PM', place: 'Eagle LA' }, { title: 'Drag Night', day: '2026-10-12', time: '', place: 'Eagle LA', dropped: true }], { today: '2026-10-09' });
  assert.match(prompt, /2\. 2026-10-12 — Drag Night @ Eagle LA\n/, 'a dropped event is listed like any other — the bear verdict is not the audit\u2019s business');
  assert.match(prompt, /events from eaglela\.com for a gay bear community calendar\. Today is 2026-10-09\./);
  assert.match(prompt, /anything dated before 2026-10-09/);
  assert.match(prompt, /PAGE TEXT HERE/);
  assert.match(prompt, /1\. 2026-10-11 3:00 PM — Beer Bust @ Eagle LA/);
  assert.match(prompt, /"missing":\[\{"title":"","date":""\}\].*"wrong":\[\{"title":"","field":"","page":"","extracted":""\}\]/);
});

test('audit "wrong" is decided by the record: the model names the field and quotes the page, clocks compare in minutes, dates by month and day unless the page prints a year, places by shared words; agreement is dropped, the incomparable is only counted', () => {
  // BeefDip's first audit: 15 "wrong" rows, most of them the model talking
  // itself into "so this is not an error".
  const events = [
    { title: 'PRE WELCOME PARTY', day: '2027-01-23', time: '9:00 PM', place: 'The Tryst Hotel RoofTop' },
    { title: 'APÉRO OURS', day: '2026-10-15', time: '6:00 PM', place: 'Bar Le Diamant Rouge' },
    { title: 'NOCTURNA "Pirates" Circuit Party', day: '2026-10-12', time: '11:00 PM', place: '3 Dollar Bill' },
    { title: 'TIDAL WAVE', day: '2027-01-28', time: '12:00 PM', place: 'Delfin Beach Resort' },
    { title: 'TIDAL WAVE', day: '2027-01-31', time: '12:00 PM', place: 'Delfin Beach Resort' },
    { title: 'Welcome T-Dance', day: '2027-01-23', time: '', place: '' }
  ];
  const answer = JSON.stringify({ missing: [], fake: [], note: '', wrong: [
    { title: 'PRE WELCOME PARTY', field: 'time', page: 'Saturday, Jan 23 • 9PM – Midnight', extracted: '9:00 PM' },
    { title: 'APÉRO OURS', field: 'time', page: '18:00–21:00', extracted: '6:00 PM' },
    { title: 'APÉRO OURS', field: 'place', page: 'Diamant Rouge', extracted: 'Bar Le Diamant Rouge' },
    { title: 'NOCTURNA "Pirates" Circuit Party', field: 'date', page: 'Sun, Oct 11 · 10:30 PM', extracted: '2026-10-12' },
    { title: 'NOCTURNA "Pirates" Circuit Party', field: 'time', page: 'Sun, Oct 11 · 10:30 PM', extracted: '11:00 PM' },
    { title: 'NOCTURNA "Pirates" Circuit Party', field: 'time', page: '10:30 PM', extracted: '11:00 PM' },
    { title: 'TIDAL WAVE', field: 'date', page: 'Sun Jan 31', extracted: '2027-01-28' },
    { title: 'TIDAL WAVE', field: 'place', page: 'Mantamar Beach Club', extracted: 'Delfin Beach Resort' },
    { title: 'Welcome T-Dance', field: 'time', page: '3PM', extracted: '' },
    { title: 'PRE WELCOME PARTY', field: 'vibe', page: 'sneak preview', extracted: '' },
    { title: 'Never Extracted', field: 'date', page: 'Oct 20', extracted: '' },
    { title: 'PRE WELCOME PARTY', issue: 'time is acceptable as shorthand, but date is correct; however…' }
  ] });
  const parsed = sourceAudit.parseAuditAnswer(answer, { extracted: events.map(e => e.title), events, today: '2026-10-10' });
  assert.deepEqual(parsed.wrong.map(item => [item.title, item.field, item.page, item.extracted]), [
    ['NOCTURNA "Pirates" Circuit Party', 'date', 'Sun, Oct 11 · 10:30 PM', '2026-10-12'],
    ['NOCTURNA "Pirates" Circuit Party', 'time', 'Sun, Oct 11 · 10:30 PM', '11:00 PM'],
    ['TIDAL WAVE', 'place', 'Mantamar Beach Club', 'Delfin Beach Resort']
  ], '9PM is 9:00 PM, 18:00 is 6:00 PM, "Diamant Rouge" is the bar, Jan 31 is one of the two Tidal Waves; one row per title and field');
  assert.match(parsed.wrong[0].issue, /^date: the page says “Sun, Oct 11 · 10:30 PM”, the record has “2026-10-12”$/);
  assert.equal(parsed.unverified, 4, 'no clock on the record, an unknown field, a title we never extracted, a narrated issue');
  assert.equal(sourceAudit.auditClockMinutes('Noon–6PM'), 720);
  assert.equal(sourceAudit.auditClockMinutes('doors 21:30'), 1290);
  assert.equal(sourceAudit.auditClockMinutes('midnight'), 0);
  assert.equal(sourceAudit.auditClockMinutes('tonight'), null);
  assert.equal(sourceAudit.auditFieldDiffers('date', 'Thursday January 28, 2027', { day: '2026-01-28' }, '2026'), true, 'a printed year is compared');
  assert.equal(sourceAudit.auditFieldDiffers('date', 'Thu Jan 28', { day: '2027-01-28' }, '2026'), false, 'no printed year: month and day decide');
  // The store keeps only rows that name their field: the first audits' narrated rows fall out on load.
  const store = sourceAudit.normalizeSourceAuditStore({ hosts: { 'a.example': { date: '2026-10-10', wrong: [{ title: 'Old', issue: 'narrated' }, { title: 'New', field: 'time', page: '9PM', extracted: '10:00 PM', issue: 'time: …' }], unverified: 3, still: [{ title: 'NEON', verdict: 'set-aside', how: 'bear-dropped', twin: 'NEON – TEA DANCE' }] } } });
  assert.deepEqual(store.hosts['a.example'].wrong.map(item => item.title), ['New']);
  assert.equal(store.hosts['a.example'].unverified, 3);
  assert.deepEqual(store.hosts['a.example'].still[0], { title: 'NEON', verdict: 'set-aside', checked_at: '', line: '', how: 'bear-dropped', twin: 'NEON – TEA DANCE' });
  assert.equal(sourceAudit.hostHasOpenFindings({ still: [{ title: 'NEON', verdict: 'set-aside' }] }), false, 'held by the run is not an open finding');
  // Day-first dates, and a year is never read as a day.
  assert.equal(sourceAudit.auditDateKey('10 October 2026', '2026'), '2026-10-10');
  assert.equal(sourceAudit.auditDateKey('30 octobre', '2026'), '2026-10-30');
  assert.equal(sourceAudit.auditDateKey('October 2026', '2026'), '', 'a month and a year name no day');
  assert.equal(sourceAudit.auditDateKey('Thursday January 28, 2027', '2026'), '2027-01-28');
  assert.equal(sourceAudit.auditFieldDiffers('date', '10 October 2026', { day: '2026-10-10' }, '2026'), false, 'Eagle LA MEAT RACK: the first smoke called this wrong');
});

test('with the page in hand a "fake" has to be shown: page furniture repeats on the page, a duplicate is two records of one title on one day; "no such event on the page" proves nothing', () => {
  const pageText = ['FULL SCHEDULE', 'PRE WELCOME PARTY', 'En vedette Récurrent', 'Get Your Dog Tag', 'APÉRO OURS', 'En vedette Récurrent', 'Get Your Dog Tag', 'Final Girl', 'X'].join('\n');
  const events = [
    { title: 'Final Girl', day: '2026-10-17' }, { title: 'FUTCH', day: '2026-10-18' }, { title: 'En vedette Récurrent', day: '2026-10-15' },
    { title: 'Get Your Dog Tag', day: '2027-01-23' }, { title: 'View Event →', day: '2026-10-20' }, { title: 'X', day: '2026-10-21' },
    { title: 'URGE Miami Festival', day: '2026-11-27' }, { title: 'URGE Miami Festival', day: '2026-11-27' }, { title: '2025 Parade of Titleholders', day: '2026-11-01' },
    { title: 'Réserver mon hotel (Disponible BIENTÔT)', day: '2026-09-20' }
  ];
  const answer = JSON.stringify({ missing: [], wrong: [], note: '', fake: [
    { title: 'Final Girl', kind: 'heading', reason: 'no such event appears on the provided page text' },
    { title: 'FUTCH', kind: 'heading', reason: 'no such event appears on the provided page text' },
    { title: 'En vedette Récurrent', kind: 'heading', reason: 'a generic heading' },
    { title: 'Get Your Dog Tag', kind: 'button', reason: 'a call to action' },
    { title: 'View Event →', kind: 'button', reason: 'a link label' },
    { title: 'X', kind: 'button', reason: 'social icon label' },
    { title: 'URGE Miami Festival', kind: 'duplicate', reason: 'listed twice' },
    { title: '2025 Parade of Titleholders', kind: 'duplicate', reason: 'only in a photo caption' },
    { title: 'Réserver mon hotel (Disponible BIENTÔT)', kind: 'booking', reason: 'a hotel booking link' }
  ] });
  const parsed = sourceAudit.parseAuditAnswer(answer, { extracted: events.map(e => e.title), events, today: '2026-10-10', pageText });
  assert.deepEqual(parsed.fake.map(item => item.title), ['En vedette Récurrent', 'Get Your Dog Tag', 'View Event →', 'URGE Miami Festival', 'Réserver mon hotel (Disponible BIENTÔT)'],
    'two real parties, a one-off line and a caption opinion are not findings; repeated furniture, the junk rule, a true duplicate and a booking link are');
});

test('"still listed" is our miss only when the run does not hold the event: a twin on the lost day (same title, or a word distinctive on this host) is set aside or renamed; the same title on another day stays a miss and says which day', () => {
  const found = { verdict: 'still-listed', line: 'neon the glowgobear atlanta pride 2026 louder prouder' };
  // Atlanta Eagle, run 20261010-171250: the lost series, and what the run held that day.
  const atlanta = [
    { title: 'NEON – TEA DANCE', day: '2026-10-11', dropped: true },
    { title: 'Pride Day Play – Atlanta Pride 2026: Louder & Prouder', day: '2026-10-10', dropped: true },
    { title: 'BRADY PRINCE – Atlanta Pride 2026: Louder & Prouder', day: '2026-10-11', dropped: true },
    { title: 'JAMES ANTHONY – Atlanta Pride 2026: Louder & Prouder', day: '2026-10-12', dropped: true },
    { title: 'Gaymer Night', day: '2026-10-12', dropped: false }
  ];
  const neon = { title: 'NEON THE GLOWGOBEAR – Atlanta Pride 2026: Louder & Prouder', days: ['2026-10-11'] };
  // "atlanta/pride/2026/louder/prouder" sit in three titles: not distinctive, so BRADY PRINCE the same
  // night is not its twin. "neon" is in one title: NEON – TEA DANCE is.
  assert.deepEqual(sourceAudit.refineStillVerdict(neon, found, atlanta), { verdict: 'set-aside', line: found.line, how: 'bear-dropped', twin: 'NEON – TEA DANCE' });
  // A shared festival suffix pairs nothing: KYLE HOUSE is absent from the run, and stays our miss.
  assert.deepEqual(sourceAudit.refineStillVerdict({ title: 'KYLE HOUSE – Atlanta Pride 2026: Louder & Prouder', days: ['2026-10-11'] }, { verdict: 'still-listed', line: 'kyle house' }, atlanta),
    { verdict: 'still-listed', line: 'kyle house' });
  assert.equal(sourceAudit.refineStillVerdict({ title: 'NEON THE GLOWGOBEAR', days: ['2026-10-11'] }, found, [{ title: 'NEON – TEA DANCE', day: '2026-10-11', dropped: false }]).how, 'renamed');
  // BeefDip: the run held the title a year off — a real miss, and the day is the lead.
  const beefdip = [{ title: 'BEEFDIP ON ALL 4’s – ATV ADVENTURE', day: '2026-01-26', dropped: false }, { title: 'WHITE PARTY', day: '2027-01-28', dropped: false }];
  assert.deepEqual(sourceAudit.refineStillVerdict({ title: 'BEEFDIP ON ALL 4’s – ATV ADVENTURE', days: ['2027-01-28'] }, { verdict: 'still-listed', line: 'x' }, beefdip),
    { verdict: 'still-listed', line: 'x', extracted_on: '2026-01-26' });
  // Nothing of it in the run: plainly our miss. Other verdicts pass through untouched.
  assert.deepEqual(sourceAudit.refineStillVerdict({ title: 'ONYX', days: ['2026-10-17'] }, { verdict: 'still-listed', line: 'onyx' }, beefdip), { verdict: 'still-listed', line: 'onyx' });
  assert.deepEqual(sourceAudit.refineStillVerdict(neon, { verdict: 'site-removed', line: '' }, atlanta), { verdict: 'site-removed', line: '' });
  assert.deepEqual(sourceAudit.refineStillVerdict(neon, found, []), found);
});

test('source-audit store: normalize, save atomically, load; the queue is every host with open findings, newest first', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chunky-audit-store-'));
  const file = sourceAudit.getSourceAuditPath(dir);
  assert.equal(path.basename(file), 'source-audit.json');
  const store = sourceAudit.emptySourceAuditStore();
  store.hosts['a.example'] = { date: '2026-10-08', run_id: 'r1', verdict: 'lost', badges: ['flags 2'], page: { url: 'https://a.example/', fetchedAt: '2026-10-08T01:00:00Z', chars: 100 }, still: [{ title: 'ONYX', verdict: 'still-listed', checked_at: 'x', line: 'onyx' }, { title: 'Junk', verdict: 'nope' }], missing: [{ title: 'Beer Bust', date: 'Sun' }], fake: [], note: 'n', ai: 'ok' };
  store.hosts['b.example'] = { date: '2026-10-09', run_id: 'r2', verdict: 'ok', badges: [], page: null, still: [{ title: 'X', verdict: 'site-removed' }], missing: [], fake: [], note: '', ai: 'ok' };
  store.hosts['c.example'] = { date: '2026-10-09', run_id: 'r2', verdict: 'ok', badges: [], page: null, still: [], missing: [], fake: [{ title: 'Menu', reason: 'a heading' }], note: '', ai: 'ok' };
  store.runs.push({ run_id: 'r2', date: '2026-10-09', audited: ['b.example', 'c.example'], losses: [], ms: 1200 });
  const saved = sourceAudit.saveSourceAudit(file, store);
  assert.equal(saved.hosts['a.example'].still.length, 1, 'a verdict outside the three is dropped');
  assert.ok(saved.updatedAt);
  assert.deepEqual(sourceAudit.loadSourceAudit(file), saved);
  assert.ok(!fs.readdirSync(dir).some(name => name.includes('.tmp-')));
  assert.deepEqual(sourceAudit.findingsQueue(saved).map(entry => entry.host), ['c.example', 'a.example'], 'b has only a site-removed series: nothing open');
  assert.equal(sourceAudit.hostHasOpenFindings(saved.hosts['b.example']), false);
  fs.writeFileSync(file, '{broken');
  assert.deepEqual(sourceAudit.loadSourceAudit(file).hosts, {});
  fs.rmSync(dir, { recursive: true, force: true });
});

test('runSourceAudit: fetches each host’s listing page through the adapter, checks every lost series, asks the mocked AI for the rotation only, stamps the verdicts into the loss state so the next ledger line carries lost[].still, writes the store, never throws', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chunky-audit-run-'));
  fs.mkdirSync(path.join(dir, 'metrics'), { recursive: true });
  const SharedCore = require('../scripts/shared-core').SharedCore;
  const payloadAt = (runId, day, titles) => ({
    summary: { runId, timestamp: `${day}T09:00:00.000Z` }, runContext: { environment: 'node' },
    parserResults: [{ name: 'Eagle LA', totalEvents: titles.length, config: { urls: ['https://eaglela.com/events/'] }, urlClassifications: {}, events: titles.map(title => ({ title, startDate: '2026-11-20T22:00:00.000Z', bar: 'Eagle LA', timezone: 'America/Los_Angeles', website: `https://eaglela.com/events/${title.toLowerCase()}/`, isBearEvent: true })) },
      { name: 'Quiet', totalEvents: 2, config: { urls: ['https://quiet.example/'] }, urlClassifications: {}, events: [{ title: 'Trivia', startDate: '2026-11-21T22:00:00.000Z', bar: 'Quiet', timezone: 'America/Los_Angeles', website: 'https://quiet.example/trivia', isBearEvent: true }] }],
    analyzedEvents: [], bearDroppedEvents: [], errors: []
  });
  let upcoming = null; let lines = [];
  [['20261001-050000', '2026-10-01', ['ONYX', 'JUNGLE']], ['20261002-050000', '2026-10-02', ['ONYX', 'JUNGLE']], ['20261003-050000', '2026-10-03', ['JUNGLE']], ['20261004-050000', '2026-10-04', ['JUNGLE']]].forEach(([runId, day, titles]) => {
    const built = SharedCore.buildSourceLedger(payloadAt(runId, day, titles), { runId, previousUpcoming: upcoming, now: new Date(`${day}T12:00:00Z`) });
    upcoming = built.upcoming; lines = lines.concat(built.records);
  });
  assert.equal(lines[lines.length - 2].lost.length, 1, 'ONYX confirmed lost on the fourth run');
  fs.writeFileSync(path.join(dir, 'metrics', 'sources.ndjson'), lines.map(line => JSON.stringify(line)).join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'metrics', 'source-upcoming.json'), JSON.stringify(upcoming));
  const fetched = [];
  const adapter = { fetchData: async (url, options) => { fetched.push([url, options && options.fresh === true]); if (url.includes('quiet')) throw new Error('HTTP request failed for https://quiet.example/: HTTP 403: '); return { url, fetchedAt: '2026-10-04T01:00:00.000Z', statusCode: 200, html: '<h1>Eagle LA</h1><div><p>Fri Nov 20 · ONYX · 9PM</p><p>Sat Nov 21 · JUNGLE</p><p>Sun Nov 22 · Beer Bust 3PM</p></div>' }; } };
  const prompts = [];
  const ai = { generate: async (prompt) => { prompts.push(prompt); return '{"missing":[{"title":"Beer Bust","date":"Sun Nov 22"}],"fake":[],"note":"ONYX is still on the page."}'; } };
  const logs = [];
  const summary = await sourceAudit.runSourceAudit({ sharedRoot: dir, results: payloadAt('20261004-050000', '2026-10-04', ['JUNGLE']), runId: '20261004-050000', adapter, ai, today: '2026-10-04', now: new Date('2026-10-04T12:00:00Z'), cap: 1, hosts: ['eaglela.com'], log: line => logs.push(line) });
  assert.deepEqual(summary.audited, ['eaglela.com']);
  assert.deepEqual(summary.errors, []);
  assert.equal(prompts.length, 1, 'the AI is asked once, for the rotation host');
  assert.match(prompts[0], /Fri Nov 20 · ONYX/);
  assert.match(prompts[0], /2026-11-20 .*JUNGLE/);
  assert.deepEqual(fetched.map(f => f[0]), ['https://eaglela.com/events/']);
  const store = sourceAudit.loadSourceAudit(sourceAudit.getSourceAuditPath(dir));
  const eagle = store.hosts['eaglela.com'];
  assert.equal(eagle.ai, 'ok');
  assert.deepEqual(eagle.missing, [{ title: 'Beer Bust', date: 'Sun Nov 22' }]);
  assert.equal(eagle.still[0].title, 'ONYX');
  assert.equal(eagle.still[0].verdict, 'still-listed', 'the page still lists ONYX: our miss');
  assert.equal(eagle.page.url, 'https://eaglela.com/events/');
  assert.equal(store.runs.length, 1);
  assert.deepEqual(sourceAudit.findingsQueue(store).map(entry => entry.host), ['eaglela.com']);
  const state = JSON.parse(fs.readFileSync(path.join(dir, 'metrics', 'source-upcoming.json'), 'utf8'));
  assert.equal(state.hosts['eaglela.com'].lost.onyx.still.verdict, 'still-listed');
  const next = SharedCore.buildSourceLedger(payloadAt('20261005-050000', '2026-10-05', ['JUNGLE']), { runId: '20261005-050000', previousUpcoming: state, now: new Date('2026-10-05T12:00:00Z') });
  const line = next.records.find(record => record.host === 'eaglela.com');
  assert.equal(line.lost[0].still, 'still-listed');
  assert.ok(line.lost[0].still_at);
  const quiet = await sourceAudit.runSourceAudit({ sharedRoot: dir, results: payloadAt('20261004-050000', '2026-10-04', []), runId: '20261004-050000', adapter, ai, today: '2026-10-04', hosts: ['quiet.example'], log: () => {} });
  assert.deepEqual(quiet.audited, ['quiet.example']);
  assert.equal(sourceAudit.loadSourceAudit(sourceAudit.getSourceAuditPath(dir)).hosts['quiet.example'].ai, 'no-page');
  // As the runner calls it: in-memory results carry no run id (it is
  // minted at save). The ledger's newest run id is this run's — every
  // production audit until 2026-10-10 stored run_id "" and so never
  // re-audited an open finding nor recorded a run.
  const auditFile = sourceAudit.getSourceAuditPath(dir);
  const seeded = sourceAudit.loadSourceAudit(auditFile);
  seeded.hosts['eaglela.com'].run_id = '20261003-050000';
  seeded.hosts['eaglela.com'].date = '2026-10-04';
  seeded.runs = [];
  sourceAudit.saveSourceAudit(auditFile, seeded);
  const bare = payloadAt('20261004-050000', '2026-10-04', ['JUNGLE']);
  delete bare.summary;
  const runnerLogs = [];
  const asRunner = await sourceAudit.runSourceAudit({ sharedRoot: dir, results: bare, adapter, ai, today: '2026-10-04', log: line => runnerLogs.push(line) });
  assert.ok(asRunner.audited.includes('eaglela.com'), 'audited again although the rotation had it today: its findings were open');
  assert.ok(runnerLogs.some(line => /1 with open findings re-audited \(eaglela\.com\)/.test(line)), runnerLogs.join('\n'));
  const after = sourceAudit.loadSourceAudit(auditFile);
  assert.equal(after.hosts['eaglela.com'].run_id, '20261004-050000', 'the ledger named the run');
  assert.deepEqual(after.runs.map(run => run.run_id), ['20261004-050000'], 'and the audit run is on record');
  const sameRun = await sourceAudit.runSourceAudit({ sharedRoot: dir, results: bare, adapter, ai, today: '2026-10-04', log: () => {} });
  assert.ok(!sameRun.audited.includes('eaglela.com'), 'not twice for one run');
  const off = await sourceAudit.runSourceAudit({ sharedRoot: dir, env: { CHUNKY_SOURCE_AUDIT: '0' }, log: () => {} });
  assert.equal(off.enabled, false);
  const none = await sourceAudit.runSourceAudit({ sharedRoot: fs.mkdtempSync(path.join(os.tmpdir(), 'chunky-audit-none-')), log: () => {} });
  assert.deepEqual(none.skipped, ['no source ledger']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('buildDeck: an aggregator\'s copy the pointed-at site does not list is a card carrying both sides\' facts (withheld from every automatic write until decided)', () => {
  const copy = newEvent({
    title: 'CHUNK',
    bar: "C'mon Everybody",
    url: 'https://www.chunk-party.com/',
    image: '',
    _aggregatorUnbackedWithheld: {
      aggregator: 'Gathr', site: 'chunk-party.com', source: 'CHUNK', link: 'https://www.chunk-party.com/', siteEvents: 13, day: '2030-10-03',
      claim: { title: 'CHUNK', startDate: iso(FUTURE), bar: "C'mon Everybody" },
      nearest: { title: 'CHUNK Brooklyn', startDate: iso(FUTURE + 10 * 86400000), day: '2030-10-13', bar: "C'mon Everybody", url: 'https://www.chunk-party.com/event-details/chunk-brooklyn' },
      reason: 'Gathr points at chunk-party.com, which CHUNK read this run (13 events) and lists no event that night'
    },
    _imageReusedFrom: { image: 'https://static.wixstatic.com/media/x~mv2.jpg', title: 'CHUNK Brooklyn 7/4', startDate: '2026-07-05T02:00:00.000Z', day: '2026-07-04', source: 'CHUNK', url: 'https://www.chunk-party.com/event-details/chunk-brooklyn-7-4' }
  });
  const deck = deckOf(runPayload({ analyzedEvents: [copy, newEvent()] }));
  assert.deepEqual(deck.cards.map((card) => [card.kind, card.proposal.title]), [['new', 'CHUNK'], ['new', 'FURBALL NYC']]);
  assert.deepEqual(deck.cards[0].display.aggregatorUnbacked, {
    aggregator: 'Gathr', site: 'chunk-party.com', source: 'CHUNK', link: 'https://www.chunk-party.com/', siteEvents: 13, day: '2030-10-03',
    reason: 'Gathr points at chunk-party.com, which CHUNK read this run (13 events) and lists no event that night',
    sameNight: [],
    claimClock: '',
    kind: '',
    otherNights: [],
    nearest: { title: 'CHUNK Brooklyn', day: '2030-10-13', bar: "C'mon Everybody", url: 'https://www.chunk-party.com/event-details/chunk-brooklyn' }
  });
  assert.deepEqual(deck.cards[0].display.imageReusedFrom, { image: 'https://static.wixstatic.com/media/x~mv2.jpg', title: 'CHUNK Brooklyn 7/4', day: '2026-07-04', source: 'CHUNK', url: 'https://www.chunk-party.com/event-details/chunk-brooklyn-7-4' });
  assert.equal(deck.cards[1].display.aggregatorUnbacked, null);
  assert.equal(deck.cards[1].display.imageReusedFrom, null);
});

// ---------------------------------------------------------------------------
// "Gone from its source" cards (SharedCore.buildGoneFromSourceCandidates):
// kind 'gone', exact key, a right swipe the phone executes as a removal, a
// left swipe that keeps the saved event (mode 'keep', never a fix note).
// ---------------------------------------------------------------------------

test('buildDeck: a gone-from-source candidate is a card of kind gone under its own key; an approval waits for the phone until the ledger says deleted; a keep is a decided card, not a fix note', () => {
  const candidate = {
    key: 'gone|nyc|UID1', kind: 'gone', city: 'nyc', uid: 'UID1', identifier: 'UID1', title: 'Gone Party',
    startDate: iso(FUTURE), endDate: iso(FUTURE + 3 * 3600 * 1000), timezone: 'America/New_York', bar: 'Rockbar',
    host: 'furball.nyc', source: 'Furball', siteEvents: 7, horizonDay: '2030-12-01', reason: 'gone', misses: 2,
    instead: { sameNight: [{ title: 'Other Night', startDate: iso(FUTURE), day: '2030-10-03', bar: 'Rockbar', samePlace: true, similar: false, titleOverlap: 0 }], sameTitle: [] }
  };
  const past = { ...candidate, key: 'gone|nyc|OLD', uid: 'OLD', startDate: '2020-01-01T02:00:00.000Z', endDate: '2020-01-01T05:00:00.000Z' };
  const payload = runPayload({ goneFromSource: { candidates: [candidate, past], state: {}, summary: {} } });
  const deck = deckOf(payload);
  assert.equal(deck.counts.gone, 1);
  assert.equal(deck.counts.pastSkipped, 1, 'a night that has passed is no longer a card');
  assert.equal(deck.cards.length, 1);
  assert.equal(deck.cards[0].kind, 'gone');
  assert.equal(deck.cards[0].key, 'gone|nyc|UID1');
  assert.equal(deck.cards[0].proposal.reason, 'gone');
  assert.equal(deck.cards[0].proposal.misses, 2);

  const now = new Date(Date.UTC(2030, 0, 2));
  const approved = rq.upsertDecision(rq.emptyDecisionStore(), rq.buildDecision({ key: 'gone|nyc|UID1', kind: 'gone', verdict: 'approve', snapshot: candidate }, { now }));
  assert.equal(approved.decisions[0].kind, 'gone', 'the kind survives the store');
  const pending = deckOf(payload, approved);
  assert.equal(pending.cards.length, 0);
  assert.equal(pending.decided[0].kind, 'gone');
  assert.equal(pending.decided[0].pendingExecute, true, 'handed to the phone on the next execute');
  assert.equal(pending.decided[0].executed, null);
  const done = deckOf(payload, approved, { writtenLedger: { 'gone|nyc|UID1': { executedAt: '2030-01-03T00:00:00.000Z', action: 'deleted', title: 'Gone Party' } } });
  assert.deepEqual(done.decided[0].executed, { at: '2030-01-03T00:00:00.000Z', as: 'deleted' });
  assert.equal(done.decided[0].pendingExecute, false);

  const kept = rq.upsertDecision(rq.emptyDecisionStore(), rq.buildDecision({ key: 'gone|nyc|UID1', kind: 'gone', verdict: 'reject', snapshot: candidate, reason: { tags: ['still happening'], text: 'saw the flyer', mode: 'keep' } }, { now }));
  const keptDeck = deckOf(payload, kept);
  assert.equal(keptDeck.cards.length, 0);
  assert.equal(keptDeck.decided[0].decision.reason.mode, 'keep');
  assert.equal(keptDeck.counts.waiting, 0, 'a keep is not a "needs a fix" note');
  assert.ok(rq.GONE_REASON_TAGS.includes('still happening'));
  const text = rq.formatRejectionsText(kept);
  assert.ok(text.includes('[KEPT] GONE Gone Party — 2030-10-04 @ Rockbar [Furball] kept on the calendar (furball.nyc has not listed it for 2 runs) {still happening} — saw the flyer'), text);
});

// ---------------------------------------------------------------------------
// A party the verdict store holds both ways (owner ruling 2026-10-18: "show
// the conflict on the deck") — one card, one settle, nothing automatic.
// ---------------------------------------------------------------------------

const DALLAS_EAGLE = { bar: 'Dallas Eagle', address: '525 S Riverfront Blvd, Dallas, TX 75207', location: '32.7693483, -96.8112576', city: 'dallas' };
function dallasVerdict(title, verdict, stampedAt) {
  return { verdict, stampedAt, title, venue: DALLAS_EAGLE.bar, address: DALLAS_EAGLE.address, location: DALLAS_EAGLE.location, city: DALLAS_EAGLE.city };
}

test('bear verdicts: a settle replaces EVERY entry it covers — the title stored twice, and a year spelling held the other way — and the undo puts them all back; agreeing spellings are left alone', () => {
  const core = rq.createDeckCore({ config: { cities: CITIES } }, {});
  const store = [
    dallasVerdict('Underwear Night and Contest with DJ Michael Jon', 'not_bear', '2026-09-21T04:15:45.423Z'),
    dallasVerdict('Leather Night', 'bear', '2026-09-25T00:00:00.000Z'),
    dallasVerdict('Underwear Night and Contest 2026', 'bear', '2026-10-06T23:03:19.733Z'),
    dallasVerdict('UNDERWEAR NIGHT AND CONTEST', 'not_bear', '2026-10-07T00:00:00.000Z')
  ];
  assert.equal(rq.findBearVerdictStoreConflicts(store, core).length, 1, 'the store holds one title both ways');
  assert.deepEqual(rq.findBearVerdictStoreConflicts(store, core)[0].hits.map((hit) => hit.stampedAt.slice(0, 10)), ['2026-10-07', '2026-10-06', '2026-09-21'], 'newest first');
  const identity = { title: 'Underwear Night and Contest', ...DALLAS_EAGLE };
  const settled = rq.upsertBearVerdict(store, core, identity, 'bear', { now: new Date('2026-10-18T12:00:00.000Z') });
  assert.deepEqual(settled.verdicts.map((entry) => [entry.title, entry.verdict]), [['Underwear Night and Contest', 'bear'], ['Leather Night', 'bear']], 'one entry where three stood, in the first slot they held');
  assert.deepEqual(settled.replacedAll, [store[0], store[2], store[3]]);
  assert.equal(settled.replaced, store[0], 'the single-entry shape older callers read');
  assert.equal(rq.findBearVerdictStoreConflicts(settled.verdicts, core).length, 0);
  core.bearVerdicts = settled.verdicts;
  assert.equal(core.findStoredBearVerdict(identity).verdict, 'bear', 'the next run reads one verdict');
  core.bearVerdicts = [];

  const undone = rq.restoreBearVerdict(settled.verdicts, core, settled.replacedAll, identity);
  assert.equal(undone.restored, true);
  assert.deepEqual(undone.verdicts, [store[0], store[2], store[3], store[1]], 'every earlier entry back verbatim, the settle gone');
  assert.equal(rq.findBearVerdictStoreConflicts(undone.verdicts, core).length, 1, 'and the conflict is back for the deck');
  assert.equal(rq.restoreBearVerdict(settled.verdicts, core, [], identity).restored, false);
  assert.equal(rq.restoreBearVerdict(settled.verdicts, core, [{ verdict: 'maybe', title: 'x' }], identity).restored, false);

  // Agreeing entries under another spelling are not touched: a tap on the
  // plain name beside a bear "… 2026" adds its own entry, as before.
  const agreeing = [dallasVerdict('Underwear Night and Contest 2026', 'bear', '2026-10-06T23:03:19.733Z')];
  const tap = rq.upsertBearVerdict(agreeing, core, identity, 'bear');
  assert.equal(tap.verdicts.length, 2);
  assert.equal(tap.replaced, null);
  assert.deepEqual(tap.replacedAll, []);
});

test('buildDeck: a party the store holds both ways is ONE verdict-conflict card from whichever list the run put it in, carrying every entry and the run\'s own row; the dropped card yields to it; the store-wide count rides in counts; a settled store builds no card', () => {
  const start = FUTURE + 7 * 24 * 3600 * 1000;
  const night = (title, at) => ({ title, startDate: iso(at), endDate: iso(at + 3 * 3600 * 1000), ...DALLAS_EAGLE, timezone: 'America/Chicago', source: 'ai-web', url: 'https://dallaseagle.com/events', image: 'https://x/underwear.jpg', description: 'Underwear night with a contest.' });
  const drop = (event) => ({ title: event.title, startDate: event.startDate, venue: event.bar, reason: 'manual store: not_bear (verdict stamped 2026-09-21)', host: 'dallaseagle.com', event });
  const payload = runPayload({
    analyzedEvents: [],
    parserResults: [{ name: 'Dallas Eagle', events: [night('Underwear Night and Contest', start), night('Underwear Night and Contest', start + 7 * 24 * 3600 * 1000)] }],
    bearDroppedEvents: [drop(night('Underwear Night and Contest', start)), drop(night('Underwear Night and Contest', start + 7 * 24 * 3600 * 1000)), drop(night('Underwear Night and Contest', Date.UTC(2020, 0, 1)))]
  });
  const verdicts = [
    dallasVerdict('Underwear Night and Contest with DJ Michael Jon', 'not_bear', '2026-09-21T04:15:45.423Z'),
    dallasVerdict('Underwear Night and Contest 2026', 'bear', '2026-10-06T23:03:19.733Z')
  ];
  const deck = deckOf(payload, rq.emptyDecisionStore(), { bearVerdicts: verdicts });
  const cards = deck.cards.filter((card) => card.kind === 'verdict-conflict');
  assert.equal(cards.length, 1, 'one card per party, not per row');
  const card = cards[0];
  assert.ok(card.key.startsWith('verdict-conflict|underwear night contest|'), card.key);
  assert.equal(card.proposal.title, 'Underwear Night and Contest');
  assert.equal(card.proposal.occurrences, 4, 'the two dropped future nights and the two parser rows; the past night is not counted');
  assert.equal(card.proposal.runSaid, 'dropped — manual store: not_bear (verdict stamped 2026-09-21)');
  assert.equal(card.proposal.matchedBy, 'title');
  assert.deepEqual(card.proposal.hits.map((hit) => [hit.verdict, hit.stampedAt.slice(0, 10), hit.title]), [
    ['bear', '2026-10-06', 'Underwear Night and Contest 2026'],
    ['not_bear', '2026-09-21', 'Underwear Night and Contest with DJ Michael Jon']
  ], 'every entry, newest first, with the spelling it was given on');
  assert.equal(card.proposal.image, 'https://x/underwear.jpg');
  assert.equal(card.display.image, 'https://x/underwear.jpg');
  assert.equal(card.display.bearIdentity.title, 'Underwear Night and Contest');
  assert.equal(card.display.bearVerdict, null, 'no stored verdict applies while the store is split');
  assert.equal(deck.cards.filter((entry) => entry.kind === 'dropped').length, 0, 'the dropped card yields to the conflict card');
  assert.equal(deck.counts['verdict-conflict'], 1);
  assert.equal(deck.counts.verdictConflictsInStore, 1);
  assert.equal(deck.counts.pending, 1);
  assert.equal(deck.decided.length, 0, 'a conflict has no decided state');

  // Settled: the store is of one mind, the card is gone, the dropped rows
  // are decided by the one verdict like any stored one.
  const core = rq.createDeckCore({ config: { cities: CITIES } }, {});
  const settled = rq.upsertBearVerdict(verdicts, core, card.display.bearIdentity, 'bear', { now: new Date('2026-10-18T12:00:00.000Z') });
  const after = deckOf(payload, rq.emptyDecisionStore(), { bearVerdicts: settled.verdicts });
  assert.equal(after.cards.filter((entry) => entry.kind === 'verdict-conflict').length, 0);
  assert.equal(after.counts.verdictConflictsInStore, 0);
  const decidedDrop = after.decided.find((entry) => entry.kind === 'dropped');
  assert.equal(decidedDrop.decision.bearVerdict, 'bear');

  // A store with no conflict and a run that never lists the split party:
  // no card, but the store-wide count still says so.
  const unrelated = deckOf(runPayload({ analyzedEvents: [newEvent()] }), rq.emptyDecisionStore(), { bearVerdicts: verdicts });
  assert.equal(unrelated.cards.filter((entry) => entry.kind === 'verdict-conflict').length, 0);
  assert.equal(unrelated.counts.verdictConflictsInStore, 1);
});

test('buildDeck: the only event read off a crawled page is a card carrying the page and the lines around its name (withheld from every automatic write until decided)', () => {
  const lone = newEvent({
    title: 'Events for September 25, 2026',
    _loneCrawlWithheld: { page: 'https://www.bearsevents.com/contact-us-2/', day: '2030-10-03', reason: 'the only event read from a page the crawl reached, and no date is stated within six lines of its name', near: ['Contact Us', 'Events for September 25, 2026', 'Bear Village'] }
  });
  const deck = deckOf(runPayload({ analyzedEvents: [lone, newEvent()] }));
  assert.deepEqual(deck.cards.map((card) => [card.kind, card.proposal.title]), [['new', 'Events for September 25, 2026'], ['new', 'FURBALL NYC']]);
  assert.deepEqual(deck.cards[0].display.loneCrawl, {
    page: 'https://www.bearsevents.com/contact-us-2/', day: '2030-10-03',
    reason: 'the only event read from a page the crawl reached, and no date is stated within six lines of its name',
    near: ['Contact Us', 'Events for September 25, 2026', 'Bear Village']
  });
  assert.equal(deck.cards[1].display.loneCrawl, null);
});

test('buildDeck: a calendar twin is a gone card with reason twin under the extra copy\'s key; its mirror is no card until "keep the other one instead" approved it, then it is the removal the phone executes', () => {
  const base = { kind: 'gone', reason: 'twin', city: 'london', timezone: 'Europe/London', startDate: iso(FUTURE), endDate: iso(FUTURE + 3 * 3600 * 1000), host: '', source: 'calendar twins', siteEvents: 0, horizonDay: '', misses: 0, deepCheck: null, instead: { sameNight: [], sameTitle: [] }, why: ['one name inside the other, same bar'] };
  const card = { ...base, key: 'gone|london|RVT2', uid: 'RVT2', identifier: 'RVT2', title: 'TURKEYMINCE', bar: 'Royal Vauxhall Tavern', extraWhy: ['the shorter name'], twinOf: { uid: 'RVT1', identifier: 'RVT1', title: 'BEEFMINCE: TURKEYMINCE', bar: 'Royal Vauxhall Tavern' } };
  const mirror = { ...base, key: 'gone|london|RVT1', uid: 'RVT1', identifier: 'RVT1', title: 'BEEFMINCE: TURKEYMINCE', bar: 'Royal Vauxhall Tavern', twinMirror: true, extraWhy: [], twinOf: { uid: 'RVT2', identifier: 'RVT2', title: 'TURKEYMINCE' } };
  const payload = runPayload({ goneFromSource: { candidates: [card, mirror], state: {}, summary: {} } });
  const deck = deckOf(payload);
  assert.equal(deck.cards.length, 1, 'the mirror is not a card');
  assert.equal(deck.cards[0].key, 'gone|london|RVT2');
  assert.equal(deck.cards[0].proposal.reason, 'twin');
  assert.equal(deck.cards[0].proposal.twinOf.uid, 'RVT1');
  assert.ok(rq.TWIN_REASON_TAGS.includes('keep the other one instead'));

  const now = new Date(Date.UTC(2030, 0, 2));
  let store = rq.upsertDecision(rq.emptyDecisionStore(), rq.buildDecision({ key: 'gone|london|RVT2', kind: 'gone', verdict: 'reject', snapshot: card, reason: { tags: ['keep the other one instead'], text: '' } }, { now }));
  store = rq.upsertDecision(store, rq.buildDecision({ key: 'gone|london|RVT1', kind: 'gone', verdict: 'approve', snapshot: mirror }, { now }));
  const swapped = deckOf(payload, store);
  assert.equal(swapped.cards.length, 0);
  const pending = swapped.decided.find((d) => d.key === 'gone|london|RVT1');
  assert.ok(pending, 'the approved mirror shows in the decided list');
  assert.equal(pending.pendingExecute, true, 'and is what the phone removes next');
});

// ---------------------------------------------------------------------------
// Manual cards: the assistant's one-offs (remove / edit / choose) in
// <sharedRoot>/manual-cards.json, filed on the deck under their own key.
test('manual cards: normalise (actions, required fields, edit changes, two options), store round-trip, expiry, deck filing, and a remove/edit approval that waits for the phone until the ledger says so', () => {
  assert.throws(() => rq.normalizeManualCard({ action: 'nuke', title: 'x', why: 'y' }), /action must be one of/);
  assert.throws(() => rq.normalizeManualCard({ action: 'remove', title: 'x', why: 'y', city: 'nyc' }), /needs the saved event's uid/);
  assert.throws(() => rq.normalizeManualCard({ action: 'edit', title: 'x', why: 'y', city: 'nyc', uid: 'U', startDate: iso(FUTURE), changes: { cover: { from: '', to: '$5' } } }), /cannot edit "cover"/);
  assert.throws(() => rq.normalizeManualCard({ action: 'choose', title: 'x', why: 'y', options: ['only one'] }), /exactly two options/);
  assert.throws(() => rq.normalizeManualCard({ action: 'choose', title: 'x', why: '' }), /needs a why/);
  const edit = rq.normalizeManualCard({ action: 'edit', title: 'Furry Friday', why: 'end runs to Sunday', city: 'sydney', uid: 'U1', startDate: iso(FUTURE), endDate: iso(FUTURE + 2 * 86400000), changes: { endDate: { from: iso(FUTURE + 2 * 86400000), to: iso(FUTURE + 3 * 3600000) } } }, { now: new Date(FUTURE - 86400000) });
  assert.equal(edit.key, `manual|edit-sydney-furry-friday-${iso(FUTURE).slice(0, 10)}`);
  assert.equal(edit.kind, 'manual');
  assert.equal(edit.identifier, 'U1');
  const choose = rq.normalizeManualCard({ action: 'choose', title: 'A or B?', why: 'both saved', options: ['Keep A', 'Keep B'] });
  assert.deepEqual(choose.options, ['Keep A', 'Keep B']);
  assert.equal(choose.startDate, null);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chunky-manual-'));
  const cardsPath = rq.getManualCardsPath(dir);
  assert.deepEqual(rq.loadManualCards(cardsPath), { version: 1, cards: [] }, 'no file yet is an empty store');
  let store = rq.upsertManualCard(rq.emptyManualCardStore(), edit);
  store = rq.upsertManualCard(store, choose);
  store = rq.upsertManualCard(store, { ...edit, why: 'updated why' });
  rq.saveManualCards(cardsPath, store);
  const loaded = rq.loadManualCards(cardsPath);
  assert.equal(loaded.cards.length, 2, 'an upsert by key replaces');
  assert.equal(loaded.cards.find((c) => c.key === edit.key).why, 'updated why');
  assert.equal(rq.dropManualCard(loaded, choose.key).store.cards.length, 1);
  assert.equal(rq.dropManualCard(loaded, 'manual|nope').removed, false);

  assert.equal(rq.manualCardExpired(edit, FUTURE + 5 * 86400000), true, 'a day after its night');
  assert.equal(rq.manualCardExpired(edit, FUTURE), false);
  assert.equal(rq.manualCardExpired(choose, FUTURE + 999 * 86400000), false, 'no night, no expiry');
  assert.equal(rq.manualCardExpired({ ...choose, expiresAt: iso(FUTURE) }, FUTURE + 1), true);

  const payload = runPayload({});
  const deck = deckOf(payload, rq.emptyDecisionStore(), { manualCards: [edit, choose, { ...edit, key: 'manual|old', startDate: '2020-01-01T10:00:00.000Z', endDate: null }] });
  assert.equal(deck.cards.filter((c) => c.kind === 'manual').length, 2, 'the past card is skipped');
  const filed = deck.cards.find((c) => c.key === edit.key);
  assert.equal(filed.proposal.action, 'edit');
  assert.equal(filed.proposal.changes.endDate.to, iso(FUTURE + 3 * 3600000));
  assert.deepEqual(deck.cards.filter((c) => c.kind === 'manual').map((c) => c.proposal.action), ['choose', 'edit'], 'a question is filed before a remove or an edit');
  // The page and the flyer ride on the card when they are web addresses.
  const shown = rq.normalizeManualCard({ action: 'choose', title: 'Beer Bust', why: 'bear or not?', options: ['Keep it', 'Not bear'], url: ' https://eagle.example/beer-bust ', image: 'https://eagle.example/flyer.jpg' });
  assert.equal(shown.url, 'https://eagle.example/beer-bust');
  assert.equal(shown.image, 'https://eagle.example/flyer.jpg');
  const bare = rq.normalizeManualCard({ action: 'choose', title: 'Beer Bust', why: 'bear or not?', options: ['Keep it', 'Not bear'], url: 'javascript:alert(1)', image: 'flyer.jpg' });
  assert.equal('url' in bare, false, 'not a web address: left out');
  assert.equal('image' in bare, false);

  const now = new Date(Date.UTC(2030, 0, 2));
  const approved = rq.upsertDecision(rq.emptyDecisionStore(), rq.buildDecision({ key: edit.key, kind: 'manual', verdict: 'approve', snapshot: edit }, { now }));
  assert.equal(approved.decisions[0].kind, 'manual', 'the kind survives the store');
  const pending = deckOf(payload, approved, { manualCards: [edit, choose] });
  const row = pending.decided.find((d) => d.key === edit.key);
  assert.equal(row.pendingExecute, true, 'handed to the phone on the next execute');
  const done = deckOf(payload, approved, { manualCards: [edit, choose], writtenLedger: { [edit.key]: { executedAt: '2030-01-03T00:00:00.000Z', action: 'edited', title: 'Furry Friday' } } });
  assert.deepEqual(done.decided.find((d) => d.key === edit.key).executed, { at: '2030-01-03T00:00:00.000Z', as: 'edited' });

  const chosen = rq.upsertDecision(rq.emptyDecisionStore(), rq.buildDecision({ key: choose.key, kind: 'manual', verdict: 'reject', snapshot: choose, reason: { mode: 'keep', tags: [], text: '' } }, { now }));
  const chosenDeck = deckOf(payload, chosen, { manualCards: [edit, choose] });
  const chosenRow = chosenDeck.decided.find((d) => d.key === choose.key);
  assert.equal(chosenRow.pendingExecute, false, 'a choice executes nothing');
  assert.equal(chosenDeck.counts.waiting, 0, 'and is not a fix note');
  assert.ok(rq.formatRejectionsText(chosen).includes('[CHOSE B] MANUAL CHOOSE A or B?'), rq.formatRejectionsText(chosen));
  assert.ok(rq.MANUAL_REASON_TAGS.includes('already done by hand'));
});

test('bear verdict store: tagged verdicts carry their tags; not_bear never does; a tagged verdict without tags is refused', () => {
  const core = rq.createDeckCore({ config: { cities: CITIES } }, {});
  const tagged = rq.upsertBearVerdict([], core, { title: 'Beer Bust', bar: 'Eagle NYC', city: 'nyc' }, 'tagged', { tags: ['Bear crowd', 'leather', 'bear-run'], now: new Date('2030-01-01T00:00:00Z') });
  assert.deepEqual(tagged.entry.tags, ['bear-crowd', 'leather'], 'canonical, and never the derived bear-run');
  assert.throws(() => rq.upsertBearVerdict([], core, { title: 'Beer Bust', bar: 'Eagle NYC', city: 'nyc' }, 'tagged'), /needs at least one tag/);
  const notBear = rq.upsertBearVerdict(tagged.verdicts, core, { title: 'Beer Bust', bar: 'Eagle NYC', city: 'nyc' }, 'not_bear', { tags: ['leather'] });
  assert.equal(notBear.verdicts.length, 1, 'the tagged entry is replaced');
  assert.equal(notBear.entry.tags, undefined);
  assert.deepEqual(
    rq.normalizeBearVerdicts({ verdicts: [{ verdict: 'tagged', tags: 'leather, bear-run', title: 'x', venue: 'y' }, { verdict: 'not_bear', tags: ['leather'], title: 'z', venue: 'y' }, { verdict: 'perhaps', title: 'q' }] }),
    [{ verdict: 'tagged', tags: ['leather'], title: 'x', venue: 'y' }, { verdict: 'not_bear', title: 'z', venue: 'y' }]);
});

// ---------------------------------------------------------------------------
// MAYBE (owner 2026-11-10: "mark some events as maybes to revisit later… for
// now we don't show") and the notices that say what speaks for a dropped
// event ("keep some type of bear bar and fat picture notices").
// ---------------------------------------------------------------------------
const THREE_DOLLAR = { title: 'Dolly Parton Tribute', bar: '3 Dollar Bill', address: '260 Meserole St', city: 'nyc' };
function droppedRow(title, start, extra = {}) {
  return {
    title, startDate: start, venue: '3 Dollar Bill', reason: 'ai: no bear language', host: 'www.3dollarbillbk.com', ...extra,
    event: { title, startDate: start, endDate: start, bar: '3 Dollar Bill', address: '260 Meserole St', city: 'nyc', timezone: 'America/New_York', source: 'ai-web', image: 'https://x/y.jpg' }
  };
}

test('maybe in the verdict store: kept by a save, never tagged, replaced by a firm verdict and replacing one, and an undo hands back what it replaced', () => {
  const core = rq.createDeckCore({ config: { cities: CITIES } }, {});
  const at = (day) => ({ now: new Date(`2030-01-0${day}T00:00:00Z`) });
  const parked = rq.upsertBearVerdict([], core, THREE_DOLLAR, 'maybe', { ...at(1), tags: ['leather'] });
  assert.equal(parked.entry.verdict, 'maybe');
  assert.equal(parked.entry.tags, undefined, 'a maybe says nothing about what the party is');
  assert.deepEqual(rq.normalizeBearVerdicts({ verdicts: parked.verdicts }).map((entry) => entry.verdict), ['maybe'], 'a Mac save must not drop the maybe');
  assert.throws(() => rq.upsertBearVerdict([], core, THREE_DOLLAR, 'perhaps'), /bear, tagged, not_bear or maybe/);

  // A firm answer on the party, under a decorated title, removes the maybe.
  const settled = rq.upsertBearVerdict(parked.verdicts, core, { ...THREE_DOLLAR, title: 'Dolly Parton Tribute 2030' }, 'not_bear', at(2));
  assert.deepEqual(settled.verdicts.map((entry) => [entry.verdict, entry.title]), [['not_bear', 'Dolly Parton Tribute 2030']]);
  assert.equal(settled.replaced.verdict, 'maybe', 'the undo can put the maybe back');

  // A maybe on a party with a firm verdict parks it: the firm one goes, and comes back on undo.
  const reparked = rq.upsertBearVerdict(settled.verdicts, core, THREE_DOLLAR, 'maybe', at(3));
  assert.deepEqual(reparked.verdicts.map((entry) => entry.verdict), ['maybe']);
  assert.equal(reparked.replaced.verdict, 'not_bear');
  const undone = rq.restoreBearVerdict(rq.clearBearVerdict(reparked.verdicts, core, THREE_DOLLAR).verdicts, core, reparked.replaced);
  assert.deepEqual(undone.verdicts.map((entry) => entry.verdict), ['not_bear']);

  // Another party at the same bar is not covered.
  const other = rq.upsertBearVerdict(parked.verdicts, core, { ...THREE_DOLLAR, title: 'Charli Party' }, 'bear', at(2));
  assert.deepEqual(other.verdicts.map((entry) => entry.verdict).sort(), ['bear', 'maybe']);
  assert.deepEqual(rq.findBearVerdictStoreConflicts(other.verdicts, core), [], 'a maybe beside a firm verdict is never "both ways"');
});

test('buildDeck: a parked party leaves the stack and every count — the dropped card and each kept night wait as `parked`; a firm verdict ends it', () => {
  const payload = runPayload({
    analyzedEvents: [newEvent(), newEvent({ startDate: iso(FUTURE + 7 * 86400000), endDate: iso(FUTURE + 7 * 86400000 + 3600000) }), newEvent({ title: 'Bearracuda', url: 'https://bearracuda.com/' })],
    bearDroppedEvents: [droppedRow('Dolly Parton Tribute', iso(FUTURE)), droppedRow('Charli Party', iso(FUTURE))]
  });
  const maybes = [
    { verdict: 'maybe', stampedAt: '2030-01-01T00:00:00.000Z', title: 'Dolly Parton Tribute', venue: '3 Dollar Bill', city: 'nyc' },
    { verdict: 'maybe', stampedAt: '2030-01-01T00:00:00.000Z', title: 'FURBALL NYC', venue: 'Rockbar', city: 'nyc' }
  ];
  const deck = deckOf(payload, rq.emptyDecisionStore(), { bearVerdicts: maybes });
  assert.deepEqual(deck.cards.filter((card) => card.parked).map((card) => [card.kind, card.proposal.title]).sort(),
    [['dropped', 'Dolly Parton Tribute'], ['new', 'FURBALL NYC'], ['new', 'FURBALL NYC']]);
  assert.deepEqual(deck.cards.filter((card) => !card.parked).map((card) => [card.kind, card.proposal.title]).sort(), [['dropped', 'Charli Party'], ['new', 'Bearracuda']]);
  assert.deepEqual([deck.counts.maybe, deck.counts.pending, deck.counts.new, deck.counts.dropped, deck.counts.decided], [3, 1, 1, 1, 0], 'parked cards are in no other count, and are not decisions');
  const parkedDrop = deck.cards.find((card) => card.parked && card.kind === 'dropped');
  assert.equal(parkedDrop.display.maybe.stampedAt, '2030-01-01T00:00:00.000Z');
  assert.equal(parkedDrop.display.bearVerdict, null, 'a maybe is not a verdict');

  // Held by the next run: the row's reason is the store's, the card is still parked.
  const held = deckOf(runPayload({ bearDroppedEvents: [droppedRow('Dolly Parton Tribute', iso(FUTURE), { reason: 'manual store: maybe (parked 2030-01-01)', manualStore: true })] }), rq.emptyDecisionStore(), { bearVerdicts: maybes });
  assert.equal(held.cards[0].parked, true);

  // Answered: a firm verdict on the party outranks the maybe that is still stored.
  const answered = deckOf(payload, rq.emptyDecisionStore(), { bearVerdicts: maybes.concat([{ verdict: 'not_bear', stampedAt: '2030-01-02T00:00:00.000Z', title: 'Dolly Parton Tribute', venue: '3 Dollar Bill', city: 'nyc' }]) });
  assert.equal(answered.cards.some((card) => card.parked && card.kind === 'dropped'), false);
  assert.equal(answered.decided.find((entry) => entry.kind === 'dropped').decision.bearVerdict, 'not_bear');
});

test('buildDeck: a dropped card says what speaks for it — the listed bar, the owner\'s mark on it and its record this run, the flyer look when it saw a big man — and a bar he marked or a big man makes it worth a look, nothing more', () => {
  const curatedBars = { nyc: [
    { name: '3 Dollar Bill', address: '260 Meserole St, Brooklyn, NY', website: 'https://www.3dollarbillbk.com/', scene: 'bear' },
    { name: 'Rockbar', address: '185 Christopher St, New York, NY' },
    { name: 'Eagle NYC', address: '554 W 28th St, New York, NY', website: 'https://www.eagle-ny.com/', scene: 'leather' },
    { name: 'Pieces', address: '8 Christopher St, New York, NY', website: 'https://www.piecesbar.com/' },
    { name: 'Nowhere Bar', address: '322 E 14th St, New York, NY', scene: 'adjacent' },
    { name: 'The Cock', address: '25 Avenue B, New York, NY', scene: 'twink' }
  ] };
  const elsewhereRow = (title, bar, address, host) => ({ title, startDate: iso(FUTURE), venue: bar, reason: 'ai: no bear language', host,
    event: { title, startDate: iso(FUTURE), endDate: iso(FUTURE), bar, address, city: 'nyc' } });
  const kept = (title) => newEvent({ title, bar: '3 Dollar Bill', address: '260 Meserole St', isBearEvent: true, url: `https://www.3dollarbillbk.com/${title}` });
  const payload = runPayload({
    analyzedEvents: [kept('Bear Night'), kept('Bear Night'), kept('Cubhouse'), newEvent({ isBearEvent: true })],
    bearDroppedEvents: [
      droppedRow('Dolly Parton Tribute', iso(FUTURE)),
      droppedRow('Dolly Parton Tribute', iso(FUTURE + 7 * 86400000), { flyerLook: { image: 'https://x/y2.jpg', people: true, heavyset: true, bigBearded: false, description: 'A heavyset shirtless man in a cowboy hat.' } }),
      droppedRow('Charli Party', iso(FUTURE), { flyerLook: { image: 'https://x/y.jpg', people: true, heavyset: false, bigBearded: false, description: 'Two slim dancers.' } }),
      // The same bar, read off an aggregator: not its own site, still his bear bar.
      droppedRow('Drag Brunch', iso(FUTURE), { host: 'aggregator.example' }),
      // A leather bar and an adjacent bar are worth a look too, each under
      // its own reason; an unmarked bar on its own site is a notice, not a maybe.
      elsewhereRow('Jock Night', 'Eagle NYC', '554 W 28th St', 'www.eagle-ny.com'),
      elsewhereRow('Trivia', 'Nowhere Bar', '322 E 14th St', 'aggregator.example'),
      elsewhereRow('Karaoke', 'Pieces', '8 Christopher St', 'www.piecesbar.com'),
      // A mark the deck does not know is no mark.
      elsewhereRow('Foam Party', 'The Cock', '25 Avenue B', 'aggregator.example'),
      // Parked by the owner: neither kept nor turned away in the bar's record.
      droppedRow('Maybe Night', iso(FUTURE), { reason: 'manual store: maybe (parked 2030-01-01)' }),
      { title: 'Elsewhere', startDate: iso(FUTURE), venue: 'Some Club', reason: 'ai: no bear language', host: 'someclub.example', flyerLook: { heavyset: false, bigBearded: true, description: 'A big bearded man.' },
        event: { title: 'Elsewhere', startDate: iso(FUTURE), endDate: iso(FUTURE), bar: 'Some Club', address: '1 Nowhere Rd', city: 'nyc' } }
    ]
  });
  const deck = deckOf(payload, rq.emptyDecisionStore(), { curatedBars });
  const card = (title) => deck.cards.find((entry) => entry.kind === 'dropped' && entry.proposal.title === title);
  assert.deepEqual(card('Dolly Parton Tribute').display.barNotice, { bar: '3 Dollar Bill', scene: 'bear', ownSite: true, host: 'www.3dollarbillbk.com', kept: 2, dropped: 3 }, 'distinct parties, never rows');
  assert.deepEqual(card('Dolly Parton Tribute').display.flyerNotice, { heavyset: true, bigBearded: false, description: 'A heavyset shirtless man in a cowboy hat.' }, 'a later night\'s flyer speaks for the party');
  assert.deepEqual(card('Dolly Parton Tribute').worth, ['flyer', 'bear-bar']);
  assert.equal(card('Charli Party').display.flyerNotice, undefined, 'a look that saw no big man says nothing');
  assert.deepEqual(card('Charli Party').worth, ['bear-bar']);
  assert.deepEqual([card('Drag Brunch').display.barNotice.ownSite, card('Drag Brunch').display.barNotice.host, card('Drag Brunch').worth], [false, '', ['bear-bar']], 'his bear bar, whoever listed the party');
  assert.deepEqual([card('Jock Night').display.barNotice.scene, card('Jock Night').display.barNotice.ownSite, card('Jock Night').worth], ['leather', true, ['leather-bar']]);
  assert.deepEqual([card('Trivia').display.barNotice.scene, card('Trivia').worth], ['adjacent', ['adjacent-bar']]);
  assert.deepEqual([card('Karaoke').display.barNotice.scene, card('Karaoke').display.barNotice.ownSite, card('Karaoke').worth], ['', true, []], 'an unmarked bar\'s own site is not a maybe');
  assert.deepEqual([card('Foam Party').display.barNotice.scene, card('Foam Party').worth], ['', []]);
  assert.equal(card('Elsewhere').display.barNotice, undefined, 'not on the bars list: no bar notice');
  assert.deepEqual(card('Elsewhere').worth, ['flyer']);
  assert.equal(deck.counts.worth, 7, 'the four cards at his bear bar, one at his leather bar, one at his adjacent bar and the big man elsewhere');
  assert.equal(deck.counts.dropped, 9, 'worth a look sorts the pile; every dropped card is still in it');
});

// ---------------------------------------------------------------------------
// Low risk (owner 2026-11-11: "we need to start automating. Just add checks
// wherever possible ... Consider using text from flyer as a signal"): every
// event card carries a shape report (tools/event-shape.js); a clean card of
// one of three classes waits on its own tab instead of the stack, and a
// class he switched on is approved for him. Every switch is off to start.
// ---------------------------------------------------------------------------
function furballNight(days, overrides = {}) {
  return newEvent({
    startDate: iso(FUTURE + days * 86400000), endDate: iso(FUTURE + days * 86400000 + 4 * 3600000),
    ...(days ? { image: `https://furball.nyc/week-${days}.jpg` } : {}),
    ...overrides
  });
}

function approvedFirstNight() {
  const first = deckOf(runPayload({ analyzedEvents: [furballNight(0)] }));
  return rq.upsertDecision(rq.emptyDecisionStore(), rq.buildDecision({ key: first.cards[0].key, kind: 'new', verdict: 'approve', snapshot: first.cards[0].proposal }));
}

function quietMerge(days = 0, overrides = {}) {
  const start = iso(FUTURE + days * 86400000);
  const existing = { title: 'BEEFMINCE x RVT', identifier: `ABC${days}`, startDate: start, endDate: iso(FUTURE + days * 86400000 + 4 * 3600000), location: '51.4863391, -0.1217784', notes: 'bar: Royal Vauxhall Tavern\nwebsite: https://beefmince.co.uk/' };
  return mergeEvent({
    startDate: start, endDate: iso(FUTURE + days * 86400000 + 5 * 3600000),
    _existingEvent: existing, _original: { scraper: {}, calendar: { ...existing, website: 'https://beefmince.co.uk/' } },
    _changes: ['endDate'],
    ...overrides
  });
}

test('low risk: a first night of a party is an ordinary card with a clean shape report; a later night of a party he approved is a repeat and leaves the stack\'s count', () => {
  const first = deckOf(runPayload({ analyzedEvents: [furballNight(0)] }));
  assert.equal(first.cards[0].lowRisk, undefined, 'nothing approved yet: his to look at');
  assert.equal(first.cards[0].shape.ok, true);
  assert.equal(first.counts.lowRisk, 0);
  assert.deepEqual(first.lowRisk.auto, { repeat: false, 'series-night': false, 'quiet-merge': false }, 'every switch is off to start');
  assert.deepEqual(Object.keys(first.lowRisk.classes), ['repeat', 'series-night', 'quiet-merge']);

  const later = deckOf(runPayload({ analyzedEvents: [furballNight(0), furballNight(7), furballNight(14)] }), approvedFirstNight());
  assert.deepEqual(later.cards.map((card) => card.lowRisk), ['repeat', 'repeat'], 'a new flyer on an approved party, nothing else different');
  assert.deepEqual(later.cards.map((card) => card.prior.night), ['2030-10-03', '2030-10-03']);
  assert.equal(later.counts.lowRisk, 2);
  assert.equal(later.counts.shapeFlagged, 0);
  assert.ok(later.cards.every((card) => card.series === undefined), 'a low-risk card is one tile, never folded into a series card');
  assert.deepEqual(later.autoApprovals || [], [], 'nothing is approved for him while the switch is off');
});

test('low risk: a failed check keeps the card in the stack — a flyer that prints another date, a night unlike the approved ones, a clash at the venue, a second look', () => {
  const store = approvedFirstNight();
  const flyerText = { lookup: (url) => (/week-7/.test(url) ? { text: 'FURBALL NYC\nSATURDAY NOVEMBER 27' } : null) };
  const deck = deckOf(runPayload({ analyzedEvents: [
    furballNight(7),
    furballNight(14, { url: 'https://tickets.example.com/furball' }),
    furballNight(21, { _venueOverlap: [{ withTitle: 'B BAR' }] }),
    furballNight(28)
  ] }), store, { flyerText });
  const [wrongFlyer, otherLink, clash, clean] = deck.cards;
  assert.deepEqual(wrongFlyer.shape.failed, ['flyer-date', 'flyer-weekday']);
  assert.equal(wrongFlyer.lowRisk, undefined);
  assert.deepEqual(otherLink.shape.failed, ['usual-link']);
  assert.equal(otherLink.lowRisk, undefined);
  assert.deepEqual(clash.shape.failed, ['slot-clash']);
  assert.equal(clash.lowRisk, undefined);
  assert.equal(clean.lowRisk, 'repeat');
  assert.equal(deck.counts.lowRisk, 1);
  assert.equal(deck.counts.shapeFlagged, 3);
  assert.ok(deck.cards.slice(0, 3).some((card) => card.series), 'the cards that stay in the stack still fold as one party');

  // His own "no" on this very card, then the card changed: a second look is always his.
  const decidedThenChanged = rq.upsertDecision(store, rq.buildDecision({ key: clean.key, kind: 'new', verdict: 'reject', snapshot: clean.proposal, reason: { tags: ['other'], text: 'wrong picture' } }));
  const again = deckOf(runPayload({ analyzedEvents: [furballNight(28, { image: 'https://furball.nyc/another.jpg' })] }), decidedThenChanged);
  assert.equal(again.cards[0].prior.verdict, 'reject');
  assert.equal(again.cards[0].prior.night, undefined);
  assert.equal(again.cards[0].shape.ok, true);
  assert.equal(again.cards[0].lowRisk, undefined);
});

test('low risk: the second reader — a card it flagged stays in the stack with its words; a card it has not read is shown but never approved under a switch; a decided card is not read', () => {
  const store = approvedFirstNight();
  const events = [furballNight(7), furballNight(14), furballNight(21)];
  const asked = [];
  // Week 7: flagged. Week 14: not read yet. Week 21: read, nothing found.
  const shapeReader = { lookup: (proposal) => {
    asked.push(proposal.key);
    if (/week-7/.test(proposal.image)) return { problems: [{ field: 'time', problem: 'The flyer says doors at 9pm.', quote: 'DOORS 9PM' }] };
    if (/week-14/.test(proposal.image)) return null;
    return { problems: [] };
  } };
  const off = deckOf(runPayload({ analyzedEvents: events }), store, { shapeReader });
  const [flagged, unread, clean] = off.cards;
  assert.deepEqual(flagged.shape.failed, ['reader-time']);
  assert.equal(flagged.shape.checks.find((check) => check.code === 'reader-time').detail, 'The flyer says doors at 9pm. — "DOORS 9PM"');
  assert.equal(flagged.lowRisk, undefined);
  assert.equal(unread.lowRisk, 'repeat', 'unread is not a failure: the card is still on the Low risk tab');
  assert.equal(clean.lowRisk, 'repeat');
  assert.equal(off.counts.shapeFlagged, 1);

  const on = deckOf(runPayload({ analyzedEvents: events }), store, { shapeReader, deckSettings: { auto: { repeat: true } } });
  assert.deepEqual(on.autoApprovals.map((decision) => decision.key), [clean.key], 'only the card the reader has read and passed');
  assert.deepEqual(on.cards.map((card) => [card.key, card.lowRisk || null]), [[flagged.key, null], [unread.key, 'repeat']]);

  // His own decision closes the card: nobody reads it again.
  asked.length = 0;
  const decided = rq.upsertDecision(store, rq.buildDecision({ key: clean.key, kind: 'new', verdict: 'approve', snapshot: clean.proposal }));
  deckOf(runPayload({ analyzedEvents: events }), decided, { shapeReader });
  assert.ok(!asked.includes(clean.key));
  assert.ok(asked.includes(flagged.key) && asked.includes(unread.key));

  // No reader handed in: the report carries no reader check at all.
  const without = deckOf(runPayload({ analyzedEvents: events }), store);
  assert.ok(without.cards.every((card) => !card.shape.checks.some((check) => String(check.code).startsWith('reader'))));
});

test('low risk: a switch turned on approves the class for him (and only that class); a card he pulled out stays in the stack; an inbox picture is never approved for him', () => {
  const store = approvedFirstNight();
  const events = [furballNight(7), furballNight(14), quietMerge()];
  const off = deckOf(runPayload({ analyzedEvents: events }), store);
  assert.deepEqual(off.cards.map((card) => card.lowRisk), ['repeat', 'repeat', 'quiet-merge']);

  const held = { [off.cards[1].key]: '2030-01-01T00:00:00.000Z' };
  const on = deckOf(runPayload({ analyzedEvents: events }), store, { deckSettings: { auto: { repeat: true }, held } });
  assert.deepEqual(on.cards.map((card) => [card.key, card.lowRisk || null, card.lowRiskHeld || null]), [
    [off.cards[1].key, null, 'repeat'],
    [off.cards[2].key, 'quiet-merge', null]
  ], 'the pulled-out night waits in the stack and says what it was; the other class is untouched');
  assert.equal(on.lowRisk.held, 1);
  assert.equal(on.counts.lowRisk, 1);
  assert.equal(on.autoApprovals.length, 1);
  assert.equal(on.autoApprovals[0].key, off.cards[0].key);
  assert.equal(on.autoApprovals[0].verdict, 'approve');
  assert.deepEqual(on.autoApprovals[0].autoApproved, { lowRisk: 'repeat' });
  assert.equal(on.autoApprovals[0].snapshot.image, 'https://furball.nyc/week-7.jpg', 'the approval stores what was approved');
  const filed = on.decided.find((entry) => entry.key === off.cards[0].key);
  assert.deepEqual(filed.autoApproved, { lowRisk: 'repeat' });
  assert.equal(filed.pendingExecute, true, 'nothing reaches the calendar until the phone executes');

  // Approving an inbox picture pushes it to the site: his tap only.
  const inboxPicture = ReviewSharedCore.sharedInboxUrl('file', 'abc123.jpg');
  assert.equal(ReviewSharedCore.isSharedInboxUrl(inboxPicture), true);
  const inbox = deckOf(runPayload({ analyzedEvents: [furballNight(7, { image: inboxPicture })] }), store, { deckSettings: { auto: { repeat: true } } });
  assert.equal(inbox.autoApprovals.length, 0);
  assert.equal(inbox.cards[0].lowRisk, 'repeat', 'it waits on the tab for his tap');
});

test('low risk: an approval the deck made never becomes "the usual" — the next night is still compared with what HE approved', () => {
  const eventShape = require('../tools/event-shape');
  const store = approvedFirstNight();
  const on = deckOf(runPayload({ analyzedEvents: [furballNight(7, { url: 'https://furball.nyc/tickets' })] }), store, { deckSettings: { auto: { repeat: true } } });
  // The server stores it with the class in its words.
  const withAuto = rq.upsertDecision(store, { ...on.autoApprovals[0], reason: { tags: [], text: eventShape.lowRiskAutoReasonText('repeat') } });
  // A night whose picture is gone: the approved night had one, the deck-approved night is not asked.
  const next = deckOf(runPayload({ analyzedEvents: [furballNight(14, { image: '' })] }), withAuto, { deckSettings: { auto: { repeat: true } } });
  assert.equal(next.autoApprovals.length, 0);
  assert.deepEqual(next.cards[0].shape.failed, ['usual-picture']);
});

test('low risk: an update that changes neither the name nor the link is a quiet update; a rename, a new link or a start moved by hours is not', () => {
  const deck = deckOf(runPayload({ analyzedEvents: [
    quietMerge(0),
    mergeEvent({ startDate: iso(FUTURE + 86400000), endDate: iso(FUTURE + 86400000 + 4 * 3600000) }),
    quietMerge(2, { _venueOverlap: [{ withTitle: 'SUNDAY BEER BUST' }] })
  ] }));
  const [quiet, renamed, clash] = deck.cards;
  assert.equal(quiet.kind, 'merge');
  assert.deepEqual(Object.keys(quiet.proposal.changes), ['endDate']);
  assert.equal(quiet.lowRisk, 'quiet-merge');
  assert.ok(Object.keys(renamed.proposal.changes).includes('title'));
  assert.equal(renamed.lowRisk, undefined);
  assert.deepEqual(clash.shape.failed, ['slot-clash']);
  assert.equal(clash.lowRisk, undefined);
});

// ---------------------------------------------------------------------------
// 2026-11-12: a card inside a bear run says so, and a not-bear swiped on it
// is remembered as "not even during the run"; the picture notice.
// ---------------------------------------------------------------------------

test('buildDeck: a card on a night inside a bear run carries the run, and a not-bear given on it keeps the mark through later not-bears', () => {
  const cities = { ...CITIES, ptown: { timezone: 'America/New_York', patterns: ['provincetown'], destination: true } };
  const festivals = [{ key: 'spooky-bear', name: 'Spooky Bear', category: 'bear-run', cityKey: 'ptown', nextDates: { start: '2030-10-02', end: '2030-10-05' } }];
  const tea = (overrides = {}) => newEvent({ title: 'Tea Dance', bar: 'Boatslip', address: '161 Commercial St, Provincetown, MA', city: 'ptown', url: 'https://boatslip.example/tea', ...overrides });
  const config = { cities, festivals, config: { dryRun: true }, parsers: [] };
  const deck = deckOf(runPayload({ config, analyzedEvents: [tea(), newEvent()] }));
  const inRun = deck.cards.find((card) => card.proposal.title === 'Tea Dance');
  assert.equal(inRun.display.bearIdentity.bearRun, 'spooky-bear');
  const elsewhere = deck.cards.find((card) => card.proposal.title === 'FURBALL NYC');
  assert.equal('bearRun' in elsewhere.display.bearIdentity, false, 'another town on the same night is inside no run');
  // The same party a month later: an ordinary night.
  const later = deckOf(runPayload({ config, analyzedEvents: [tea({ startDate: iso(FUTURE + 30 * 86400000), endDate: iso(FUTURE + 30 * 86400000 + 4 * 3600000) })] }));
  const ordinary = later.cards[0].display.bearIdentity;
  assert.equal('bearRun' in ordinary, false);
  // Without the run's festivals the deck knows of no run at all.
  const blind = deckOf(runPayload({ config: { cities, config: { dryRun: true }, parsers: [] }, analyzedEvents: [tea()] }));
  assert.equal('bearRun' in blind.cards[0].display.bearIdentity, false);

  const core = rq.createDeckCore({ config }, {});
  const during = rq.upsertBearVerdict([], core, inRun.display.bearIdentity, 'not_bear', { now: new Date('2030-01-02T12:00:00.000Z') });
  assert.deepEqual(during.verdicts[0].bearRuns, ['spooky-bear']);
  const again = rq.upsertBearVerdict(during.verdicts, core, ordinary, 'not_bear', { now: new Date('2030-01-03T12:00:00.000Z') });
  assert.equal(again.verdicts.length, 1);
  assert.deepEqual(again.verdicts[0].bearRuns, ['spooky-bear'], 'a later not-bear on an ordinary night does not forget the run');
  const plain = rq.upsertBearVerdict([], core, ordinary, 'not_bear', { now: new Date('2030-01-03T12:00:00.000Z') });
  assert.equal('bearRuns' in plain.verdicts[0], false, 'a not-bear given on an ordinary night says nothing about a run');
  const reversed = rq.upsertBearVerdict(during.verdicts, core, inRun.display.bearIdentity, 'bear', { now: new Date('2030-01-04T12:00:00.000Z') });
  assert.equal('bearRuns' in reversed.verdicts[0], false, 'a bear verdict carries no run mark');
});

test('buildDeck: the picture notice rides on a card kept on a shared word alone, and only while that word is what keeps it', () => {
  const scene = { key: 'furry-fandom', words: ['furry'], shows: 'fursuit characters', seen: 'Two cartoon wolves in rave gear', image: 'https://furball.nyc/flyer.jpg' };
  const deck = deckOf(runPayload({ analyzedEvents: [
    newEvent({ title: 'FURRY TAKEOVER', bearSource: 'keyword', _pictureScene: scene }),
    newEvent({ title: 'FURRY NIGHT', url: 'https://furball.nyc/night', bearSource: 'manual-bear (verdict store 2030-01-01)', _pictureScene: scene }),
    newEvent({ title: 'BEAR NIGHT', url: 'https://furball.nyc/bear', bearSource: 'keyword' })
  ] }));
  const byTitle = (title) => deck.cards.find((card) => card.proposal.title === title);
  assert.deepEqual(byTitle('FURRY TAKEOVER').display.pictureNotice, { words: ['furry'], shows: 'fursuit characters', seen: 'Two cartoon wolves in rave gear' });
  assert.equal(byTitle('FURRY NIGHT').display.pictureNotice, null, 'his own verdict outranks the machine look');
  assert.equal(byTitle('BEAR NIGHT').display.pictureNotice, null);
});

test('buildDeck: a pin that disagrees with the same bar\'s other saved nights rides on the card as both points', () => {
  const elsewhere = { bar: 'Icon DC', pin: '38.927797825297, -77.027214107334', count: 2,
    others: [{ title: 'Icon DC Saturdays', day: '2030-01-04', pin: '38.9171577, -77.0268211', km: 1.2 }, { title: 'Icon DC Fridays', day: '2030-01-10', pin: '38.9171577, -77.0268211', km: 1.2 }] };
  const deck = deckOf(runPayload({ analyzedEvents: [
    newEvent({ title: 'MEGAWOOF AMERICA', _pinElsewhere: elsewhere }),
    newEvent({ title: 'BEAR NIGHT', url: 'https://furball.nyc/bear' })
  ] }));
  const byTitle = (title) => deck.cards.find((card) => card.proposal.title === title);
  assert.deepEqual(byTitle('MEGAWOOF AMERICA').display.pinNotice, elsewhere);
  assert.equal(byTitle('BEAR NIGHT').display.pinNotice, null);
});

test('buildDeck: bear wording found only on the poster rides on the card while the AI verdict is what keeps it', () => {
  const deck = deckOf(runPayload({ analyzedEvents: [
    newEvent({ title: 'SATURDAY DANCE PARTY', bearSource: 'ai', _bearFlyerEvidence: ['BEARS CUBS OTTERS\nand OTHER FURRY CRITTERS!', ''] }),
    newEvent({ title: 'SUNDAY DANCE PARTY', url: 'https://furball.nyc/sunday', bearSource: 'manual-bear (verdict store 2030-01-01)', _bearFlyerEvidence: ['BEARS'] }),
    newEvent({ title: 'BEAR NIGHT', url: 'https://furball.nyc/bear', bearSource: 'keyword' })
  ] }));
  const byTitle = (title) => deck.cards.find((card) => card.proposal.title === title);
  assert.deepEqual(byTitle('SATURDAY DANCE PARTY').display.flyerWordsNotice, ['BEARS CUBS OTTERS and OTHER FURRY CRITTERS!']);
  assert.deepEqual(byTitle('SUNDAY DANCE PARTY').display.flyerWordsNotice, [], 'his own verdict keeps it now');
  assert.deepEqual(byTitle('BEAR NIGHT').display.flyerWordsNotice, []);
});

test('summarizeTaggedDrops: upcoming dropped events with tags, one row per party, grouped by tag', () => {
  const now = Date.parse('2026-11-14T00:00:00Z');
  const payload = { bearDroppedEvents: [
    { title: 'Gear Night', event: { title: 'Gear Night', bar: 'Dallas Eagle', city: 'dallas', startDate: '2026-12-08T03:00:00Z', tags: 'kink' } },
    { title: 'Gear Night', event: { title: 'Gear Night', bar: 'Dallas Eagle', city: 'dallas', startDate: '2026-12-01T03:00:00Z', tags: 'kink, rubber' } },
    { title: 'LateXXX', event: { title: 'LateXXX', bar: 'Oasis', city: 'sf', startDate: '2026-11-20T03:00:00Z', tags: 'rubber' } },
    { title: 'Past', event: { title: 'Past', startDate: '2026-11-01T03:00:00Z', tags: 'kink' } },
    { title: 'Untagged', event: { title: 'Untagged', startDate: '2026-12-01T03:00:00Z' } },
    { title: 'No event', startDate: '2026-12-01T03:00:00Z' }
  ] };
  const groups = rq.summarizeTaggedDrops(payload, now);
  assert.deepEqual(groups.map((group) => [group.tag, group.label, group.rows.map((row) => row.title)]), [
    ['rubber', 'Rubber', ['LateXXX', 'Gear Night']],
    ['kink', 'Kink', ['Gear Night']]
  ]);
  const gear = groups[1].rows[0];
  assert.equal(gear.nights, 2);
  assert.equal(gear.next, '2026-12-01T03:00:00.000Z');
  assert.deepEqual(gear.tags, ['kink', 'rubber']);
  assert.deepEqual(rq.summarizeTaggedDrops({}, now), []);
});

// A party card is written once and asked days later (owner, 2026-11-18:
// cards showed "leather, rubber" after he had fixed the tags by hand, and
// asked about parties whose own flyer says "bear").
test('buildDeck: a party card shows the tags and reason this run would save; a party the machine calls bear by itself is not dealt', () => {
  const party = (uid, title) => rq.normalizeManualCard({ action: 'party', title, why: 'You said bear on Oct 1.', city: 'nyc', uid, startDate: iso(FUTURE), bar: 'Rockbar',
    tags: ['leather', 'rubber'], bearSource: 'manual-bear (verdict store 2029-10-01)', nights: 1 });
  const saved = (uid, overrides) => mergeEvent({ _changes: ['notes'], _existingEvent: { title: 'x', identifier: `CAL-1:${uid}`, startDate: iso(FUTURE), endDate: null, location: '', url: '' }, ...overrides });
  const gear = party('GEAR-1', 'Gear Night');
  const bearNight = party('BEAR-1', 'Bear Naked Sunday');
  const flagged = party('FLAG-1', 'Maybe Night');
  const unseen = party('GONE-1', 'Not Read This Run');
  const payload = runPayload({ analyzedEvents: [
    saved('GEAR-1', { title: 'Gear Night', tags: 'kink, leather', bearSource: 'manual-bear (verdict store 2029-10-01)' }),
    saved('BEAR-1', { title: 'Bear Naked Sunday', tags: '', bearSource: 'poster' }),
    saved('FLAG-1', { title: 'Maybe Night', tags: '', bearSource: 'ai', bearReview: 'unsure: thin' })
  ] });
  const deck = deckOf(payload, rq.emptyDecisionStore(), { manualCards: [gear, bearNight, flagged, unseen] });
  const manual = deck.cards.filter((card) => card.kind === 'manual');
  assert.deepEqual(manual.map((card) => card.proposal.title), ['Gear Night', 'Maybe Night', 'Not Read This Run'], 'the poster-bear party is settled, no card');
  assert.equal(deck.counts.machineSettled, 1);
  assert.deepEqual(manual[0].proposal.tags, ['kink', 'leather'], 'the tags this run would save, not the ones on the card file');
  assert.equal(manual[0].proposal.factsFromRun, true);
  assert.equal(manual[1].proposal.bearSource, 'ai', 'a flagged machine reading is still a question');
  assert.deepEqual(manual[2].proposal.tags, ['leather', 'rubber'], 'not read this run: the card as written');
  assert.equal(manual[2].proposal.factsFromRun, undefined);

  // One he already answered stays in the decided pile.
  const answered = rq.upsertDecision(rq.emptyDecisionStore(), rq.buildDecision({ key: bearNight.key, kind: 'manual', verdict: 'approve', snapshot: null }));
  const after = deckOf(payload, answered, { manualCards: [bearNight] });
  assert.equal(after.counts.machineSettled, 0);
  assert.equal(after.cards.filter((card) => card.kind === 'manual').length, 0);
  assert.equal(after.counts.decided >= 1 || after.counts.waiting >= 1, true, 'answered, not dropped');
});

// ---------------------------------------------------------------------------
// Approved and not yet carried out (2026-11-18: 79 removals approved four
// minutes before an execute that ran on an older copy of the store, and the
// deck then stopped counting them).
// ---------------------------------------------------------------------------

test('decisionStoreStamp: the count and the newest stamp the execute link carries', () => {
  assert.deepEqual(rq.decisionStoreStamp(rq.emptyDecisionStore()), { count: 0, newest: '' });
  assert.deepEqual(rq.decisionStoreStamp({ version: 1, decisions: [
    { key: 'event|a', verdict: 'approve', stampedAt: '2030-01-02T00:00:00.000Z' },
    { key: 'event|b', verdict: 'reject', stampedAt: '2030-01-03T00:00:00.000Z' },
    { key: 'event|c', verdict: 'later', stampedAt: '2030-01-09T00:00:00.000Z' },
    'junk'
  ] }), { count: 2, newest: '2030-01-03T00:00:00.000Z' }, 'only what the phone would read counts');
});

test('an approved removal or edit waits for the phone until the ledger says it was carried out, whenever it was swiped; a refusal the phone reported is shown, not counted', () => {
  const remove = rq.normalizeManualCard({ action: 'remove', title: 'Tea Dance', why: 'not a bear event', city: 'ptown', uid: 'U9', startDate: iso(FUTURE), endDate: iso(FUTURE + 3600000) });
  const approved = rq.upsertDecision(rq.emptyDecisionStore(), rq.buildDecision({ key: remove.key, kind: 'manual', verdict: 'approve', snapshot: remove }, { now: new Date('2030-01-01T03:51:00Z') }));
  // The execute four minutes later ran on an older copy of the store.
  const stale = [{ executedAt: '2030-01-01T03:55:55.000Z', via: 'owner-review', processed: 2, runId: '20291231-053419' }];
  const waiting = deckOf(runPayload({}), approved, { manualCards: [remove], executions: stale });
  const row = waiting.decided.find((d) => d.key === remove.key);
  assert.equal(row.executed, null);
  assert.equal(row.pendingExecute, true, 'approved before the last execution and never removed → still waiting');

  const done = deckOf(runPayload({}), approved, { manualCards: [remove], executions: stale, writtenLedger: { [remove.key]: { executedAt: '2030-01-01T04:10:00.000Z', action: 'deleted', title: 'Tea Dance' } } });
  assert.equal(done.decided.find((d) => d.key === remove.key).pendingExecute, false, 'the ledger is the judge');

  // The phone took it up and its checks refused it: said on the row, out of the count.
  const refusedBy = [{ executedAt: '2030-01-01T05:00:00.000Z', via: 'owner-review', runId: '20291231-053419', decisions: { inStore: 1, newest: approved.decisions[0].stampedAt, source: 'mac', skipped: [], notDone: [{ key: remove.key, kind: 'manual', title: 'Tea Dance', why: 'the saved record is a recurring event' }] } }];
  const refused = deckOf(runPayload({}), approved, { manualCards: [remove], executions: refusedBy }).decided.find((d) => d.key === remove.key);
  assert.equal(refused.pendingExecute, false);
  assert.deepEqual(refused.phoneRefused, { at: '2030-01-01T05:00:00.000Z', why: 'the saved record is a recurring event' });
  // Approved again after that refusal: waiting again.
  const again = rq.upsertDecision(approved, rq.buildDecision({ key: remove.key, kind: 'manual', verdict: 'approve', snapshot: remove }, { now: new Date('2030-01-01T06:00:00Z') }));
  assert.equal(deckOf(runPayload({}), again, { manualCards: [remove], executions: refusedBy }).decided.find((d) => d.key === remove.key).pendingExecute, true);

  // Past its night: no longer a card — but an approved removal the phone
  // still owes stays in the pile and in the count (the phone takes every
  // approved one from the store).
  const past = { ...remove, key: 'manual|past', startDate: '2029-12-20T10:00:00.000Z', endDate: null };
  const pastApproved = rq.upsertDecision(rq.emptyDecisionStore(), rq.buildDecision({ key: past.key, kind: 'manual', verdict: 'approve', snapshot: past }, { now: new Date('2029-12-19T00:00:00Z') }));
  const owed = deckOf(runPayload({}), pastApproved, { manualCards: [past] });
  assert.equal(owed.decided.find((d) => d.key === past.key).pendingExecute, true, 'owed → still announced');
  const settled = deckOf(runPayload({}), pastApproved, { manualCards: [past], writtenLedger: { [past.key]: { executedAt: '2029-12-19T01:00:00.000Z', action: 'deleted', title: 'Tea Dance' } } });
  assert.equal(settled.decided.some((d) => d.key === past.key), false, 'carried out and past → gone from the deck');
  assert.equal(deckOf(runPayload({}), rq.emptyDecisionStore(), { manualCards: [past] }).cards.some((c) => c.key === past.key), false, 'undecided and past → not dealt');
});

test('a calendar-write approval is handed to the phone only by an execution that read it: the store stamp the phone states, and never one it lists as skipped', () => {
  const key = 'event|furball|rockbar|2030-10-03';
  const store = rq.upsertDecision(rq.emptyDecisionStore(), rq.buildDecision({ key, verdict: 'approve' }, { now: new Date('2030-01-04T00:00:00Z') }));
  const stamp = store.decisions[0].stampedAt;
  const deckWith = (decisions) => deckOf(
    runPayload({ analyzedEvents: [newEvent()], executions: [{ executedAt: '2030-01-05T00:00:00.000Z', via: 'owner-review', processed: 0, ...(decisions ? { decisions } : {}) }] }), store);
  assert.equal(deckWith(null).decided[0].pendingExecute, false, 'a record from before the phone stated its store keeps its own time');
  assert.equal(deckWith({ inStore: 9, newest: '2030-01-03T00:00:00.000Z', skipped: [], notDone: [] }).decided[0].pendingExecute, true, 'the phone read a copy older than this approval → never handed over');
  assert.equal(deckWith({ inStore: 10, newest: stamp, skipped: [], notDone: [] }).decided[0].pendingExecute, false, 'the phone read it');
  assert.equal(deckWith({ inStore: 10, newest: stamp, skipped: [{ key, kind: 'new', why: 'no row for it' }], notDone: [] }).decided[0].pendingExecute, true, 'read but skipped → still waiting');
});

// ---------------------------------------------------------------------------
// 2026-12-11: one card for a correction to a saved series
// (SharedCore.foldSeriesLevelOverrideChanges). The nights below are the
// shape the analysis leaves: override creates stamped _seriesLevelChange.
// ---------------------------------------------------------------------------
function seriesChangeNight(days, overrides = {}) {
  const start = FUTURE + days * 86400000;
  const uid = '96d0b400rgfpagk14sc2bd1aks@google.com';
  const day = (offset) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(FUTURE + offset * 86400000));
  return {
    title: 'Beer Blast', startDate: iso(start), endDate: iso(start + 5 * 3600000), bar: 'Eagle NYC', address: '554 W 28th St, New York, NY 10001',
    city: 'nyc', timezone: 'America/New_York', location: '40.7515, -74.0045', url: 'https://eagle-ny.com/', overrideUid: uid, overrideRecurrenceId: iso(start),
    notes: 'bar: Eagle NYC\nwebsite: https://eagle-ny.com/',
    _parserConfig: { name: 'Eagle NYC', parser: 'ai-web', dryRun: false },
    _action: 'new',
    _analysis: { action: 'new', reason: 'Recurring source match found - creating override', sourceEvent: true },
    _original: { calendar: { title: 'Beer Blast', uid, startDate: iso(start), endDate: iso(start + 11 * 3600000), location: '40.7515, -74.0045', notes: 'bar: Eagle NYC\nwebsite: https://eagle-ny.com/' } },
    _mergeNoOp: false,
    _seriesLevelChange: { uid, title: 'Beer Blast', fields: ['endDate'], changes: { endDate: { from: '04:00', to: '22:00' } }, sources: ['Eagle NYC'], nights: [day(0), day(7), day(14)] },
    ...overrides
  };
}

test('buildDeck: the folded nights of a saved series are ONE series-change card, never per-night override cards; its decision is remembered against the change and never waits on the phone', () => {
  const nights = [seriesChangeNight(0), seriesChangeNight(7), seriesChangeNight(14)];
  // The same nights without the fold are three override cards (yesterday's deck).
  const before = rq.buildDeck(runPayload({ analyzedEvents: nights.map((night) => ({ ...night, _seriesLevelChange: undefined })) }), rq.emptyDecisionStore ? rq.emptyDecisionStore() : { decisions: [] }, { now: FUTURE - 86400000 });
  assert.equal(before.counts.override, 3);

  const payload = runPayload({ analyzedEvents: nights });
  const deck = rq.buildDeck(payload, { decisions: [] }, { now: FUTURE - 86400000 });
  assert.equal(deck.counts.override, 0);
  assert.equal(deck.counts['series-change'], 1);
  assert.equal(deck.cards.length, 1);
  const card = deck.cards[0];
  assert.equal(card.kind, 'series-change');
  assert.equal(card.id, 's0');
  assert.equal(card.key, 'series-change|beer blast|eaglenyc|96d0b400rgfpagk14sc2bd1aks@google.com');
  assert.deepEqual(card.proposal.changes, { endDate: { from: '04:00', to: '22:00' } });
  assert.equal(card.proposal.seriesNights.length, 3);

  // The first night past: the next one carries the card.
  const later = rq.buildDeck(payload, { decisions: [] }, { now: FUTURE + 2 * 86400000 });
  assert.equal(later.cards.length, 1);
  assert.equal(later.cards[0].id, 's1');
  // Every night past: no card.
  assert.equal(rq.buildDeck(payload, { decisions: [] }, { now: FUTURE + 30 * 86400000 }).cards.length, 0);

  // A swipe keeps its kind in the store…
  const rejected = rq.buildDecision({ key: card.key, kind: 'series-change', verdict: 'reject', snapshot: card.proposal, reason: { tags: [], text: 'the party really runs late', mode: 'never' } });
  assert.equal(rejected.kind, 'series-change');
  // …and silences the same change on the next run, whichever night carries it; the nights stay off the deck.
  const next = rq.buildDeck(runPayload({ analyzedEvents: [seriesChangeNight(7), seriesChangeNight(14), seriesChangeNight(21)] }), { decisions: [rejected] }, { now: FUTURE - 86400000 });
  assert.equal(next.cards.length, 0);
  assert.equal(next.decided.length, 1);
  assert.equal(next.decided[0].decision.verdict, 'reject');
  // A different change for the same series is a new card.
  const changed = [0, 7].map((days) => seriesChangeNight(days, { _seriesLevelChange: { ...seriesChangeNight(days)._seriesLevelChange, changes: { endDate: { from: '04:00', to: '23:00' } } } }));
  const other = rq.buildDeck(runPayload({ analyzedEvents: changed }), { decisions: [rejected] }, { now: FUTURE - 86400000 });
  assert.equal(other.cards.length, 1);
  assert.equal(other.cards[0].prior.verdict, 'reject', 'with the earlier no pinned on it');

  // An approval is an answer, not a write: it never waits for "Execute on phone".
  const approved = rq.buildDecision({ key: card.key, kind: 'series-change', verdict: 'approve', snapshot: card.proposal });
  const done = rq.buildDeck(payload, { decisions: [approved] }, { now: FUTURE - 86400000 });
  assert.equal(done.cards.length, 0);
  assert.equal(done.decided[0].pendingExecute, false);
  assert.equal(done.decided[0].executed, null);
});

// ---------------------------------------------------------------------------
// The owner already decided this night (2026-12-11)
// ---------------------------------------------------------------------------

test('buildDeck: another source\'s copy of a night the owner judged is a decided not-bear row that names the record he judged — never a card to swipe again', () => {
  const event = { title: 'Bear It: Go Deeper', startDate: iso(FUTURE), endDate: iso(FUTURE + 4 * 3600 * 1000), bar: 'Red Eye NY', address: '355 W 41st St, New York, NY 10036, USA', city: 'nyc', timezone: 'America/New_York', source: 'ai-web' };
  const via = { verdict: 'not_bear', stampedAt: '2029-12-30', title: 'Bear It Zine – GO DEEPER Magazine Tour', venue: 'Red Eye NY', source: 'Red Eye NY', signal: 'place-exact-start', fact: 'one curated door (Red Eye NY), the identical start and end' };
  const entry = { title: event.title, startDate: event.startDate, venue: event.bar, reason: 'manual store: not_bear (verdict stamped 2029-12-30) — the same night as "Bear It Zine – GO DEEPER Magazine Tour" (Red Eye NY), by place-exact-start', host: 'tockify.com', event, demoted: true, ownerVerdictVia: via };
  const deck = deckOf(runPayload({ bearDroppedEvents: [entry] }));
  assert.equal(deck.cards.filter((card) => card.kind === 'dropped').length, 0);
  const decided = deck.decided.find((card) => card.kind === 'dropped');
  assert.equal(decided.decision.verdict, 'reject');
  assert.equal(decided.decision.bearVerdict, 'not_bear');
  assert.equal(decided.display.bearVerdictStampedAt, '2029-12-30');
  assert.deepEqual(decided.display.bearVerdictVia, { title: 'Bear It Zine – GO DEEPER Magazine Tour', source: 'Red Eye NY', signal: 'place-exact-start', fact: 'one curated door (Red Eye NY), the identical start and end' });
  assert.match(decided.proposal.dropReason, /the same night as/);
  assert.equal(deck.counts.dropped, 0);
  assert.equal(deck.counts.droppedDecided, 1);

  // The kept side: a machine-dropped copy of a night he kept asks nothing either.
  const settled = deckOf(runPayload({ bearDroppedEvents: [{ ...entry, reason: 'ai: nothing bear in the text', demoted: undefined, ownerVerdictVia: { ...via, verdict: 'bear' } }] }));
  assert.equal(settled.cards.filter((card) => card.kind === 'dropped').length, 0);
  assert.equal(settled.decided.find((card) => card.kind === 'dropped').decision.verdict, 'approve');
  // Without the stamp the row is a card, as before.
  assert.equal(deckOf(runPayload({ bearDroppedEvents: [{ ...entry, ownerVerdictVia: undefined }] })).cards.filter((card) => card.kind === 'dropped').length, 1);
});

test('buildDeck: a removed night waits in the dropped pile with the removal as its reason, whatever an older verdict says; the venue stating it again is a card that says it was removed', () => {
  const event = newEvent({ title: 'Underbear Party', _parserConfig: { name: 'Thotyssey', parser: 'ai-web', siteRole: 'aggregator' } });
  const removedNight = { key: 'gone|nyc|UID', removedAt: '2029-12-30T17:42:39.961Z', reason: 'date-moved', proof: 'Furball\'s own calendar lists it on another night', title: 'Underbear Party', source: 'Thotyssey', matchedBy: 'Similar event found' };
  const entry = { title: event.title, startDate: event.startDate, venue: event.bar, reason: 'removed night: you removed "Underbear Party" on 2029-12-30 (Furball\'s own calendar lists it on another night); only Thotyssey lists this night, so it is not proposed again', host: 'tockify.com', event, removedNight };
  const verdicts = [{ verdict: 'bear', stampedAt: '2029-11-01T00:00:00.000Z', title: event.title, venue: event.bar, address: event.address, location: '', city: 'nyc' }];
  const deck = deckOf(runPayload({ bearDroppedEvents: [entry] }), rq.emptyDecisionStore(), { bearVerdicts: verdicts });
  const card = deck.cards.find((candidate) => candidate.kind === 'dropped');
  assert.ok(card, 'an older bear verdict does not file the row as already answered: his swipe is what brings the night back');
  assert.deepEqual(card.proposal.removedNight, { removedAt: '2029-12-30T17:42:39.961Z', title: 'Underbear Party', reason: 'date-moved', source: 'Thotyssey' });
  assert.match(card.proposal.dropReason, /^removed night: you removed "Underbear Party" on 2029-12-30/);
  assert.equal(card.display.bearVerdict, null);
  assert.equal(deck.cards.filter((candidate) => candidate.kind === 'new').length, 0, 'not a proposal');

  const stated = deckOf(runPayload({ analyzedEvents: [newEvent({ title: 'UNDERBEAR PARTY', _removedNight: { ...removedNight, statedBy: 'Furball' } })] }));
  const proposed = stated.cards.find((candidate) => candidate.kind === 'new');
  assert.deepEqual(proposed.display.removedNight, { removedAt: '2029-12-30T17:42:39.961Z', title: 'Underbear Party', reason: 'date-moved', proof: 'Furball\'s own calendar lists it on another night', statedBy: 'Furball', broughtBackAt: '' });
  assert.equal(deckOf(runPayload({ analyzedEvents: [newEvent()] })).cards[0].display.removedNight, null);
});

// ---------------------------------------------------------------------------
// AN APPROVED SERIES REACHES THE CALENDAR BY A FILE (2026-12-11). BEEF at
// Albatross was approved as a series card on 2026-10-02; the phone's series
// mode is "report", so it wrote nothing, the card sat under Decided with no
// mark and the party's nights stayed withheld as rows of the series. The
// deck now keeps such a series waiting with a Save file until the calendar
// holds it, and the file it hands over is recognised by the next run.
// ---------------------------------------------------------------------------
const W1211D_SERIES_CITIES = { nyc: { calendar: 'chunky-dad-nyc', timezone: 'America/New_York', patterns: ['nyc'] } };

// The next `count` third Thursdays, 10 PM New York, as epoch ms.
function w1211dSeriesThirdThursdays(count) {
  const out = [];
  const now = new Date();
  for (let month = 0; out.length < count && month < count + 3; month++) {
    const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + month, 1, 12));
    const third = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), 1 + ((4 - first.getUTCDay() + 7) % 7) + 14, 22));
    const offsetName = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'longOffset' }).formatToParts(third).find((part) => part.type === 'timeZoneName').value;
    const offsetHours = Number(offsetName.replace('GMT', '').split(':')[0]) || -5;
    const start = third.getTime() - offsetHours * 3600000;
    if (start > Date.now() + 2 * 86400000) out.push(start);
  }
  return out;
}

function w1211dSeriesRows(nights) {
  return nights.map((start) => ({
    title: 'BEEF', city: 'nyc', timezone: 'America/New_York', bar: 'Albatross', address: '36-19 24th Ave, Astoria, NY',
    location: '40.7701915, -73.9121803', description: 'A bear underwear party at Albatross.', cover: '$5',
    startDate: new Date(start), endDate: new Date(start + 4 * 3600000),
    recurrenceRule: 'FREQ=MONTHLY;BYDAY=3TH', _recurring: true, source: 'ai-web', website: 'https://gathr.example/',
    _parserConfig: { name: 'Gathr', parser: 'ai-web', dryRun: false }
  }));
}

// The published city file as the next run reads it: the real WebAdapter,
// its real fetch → parse → expand path, answered with `icsText`.
async function w1211dSeriesAnalyze(rows, icsText) {
  const { WebAdapter } = require('./adapters/web-adapter');
  const originalFetch = global.fetch;
  const originalLog = console.log;
  const originalWarn = console.warn;
  global.fetch = async () => ({ ok: true, status: 200, headers: new Map(), text: async () => icsText });
  console.log = () => {};
  console.warn = () => {};
  try {
    const core = new ReviewSharedCore(W1211D_SERIES_CITIES, { eventSchema: ReviewEventSchema });
    return await core.prepareEventsForCalendar(rows, new WebAdapter({ cities: W1211D_SERIES_CITIES }), {});
  } finally {
    global.fetch = originalFetch;
    console.log = originalLog;
    console.warn = originalWarn;
  }
}

const W1211D_SERIES_EMPTY_ICS = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'END:VCALENDAR'].join('\r\n');
const w1211dSeriesPayload = (analyzedEvents, mode) => ({
  summary: { runId: '20300101-051500' }, parserResults: [], bearDroppedEvents: [], analyzedEvents,
  config: { cities: W1211D_SERIES_CITIES, config: mode ? { seriesWrites: { mode } } : {} }
});

test('series save: an approved series the phone does not write waits on the deck with its file — never under Decided with no mark', async () => {
  const analyzed = await w1211dSeriesAnalyze(w1211dSeriesRows(w1211dSeriesThirdThursdays(3)), W1211D_SERIES_EMPTY_ICS);
  assert.equal(analyzed.filter((event) => event._seriesWrite === true).length, 1, 'the calendar holds nothing of it: one series card');
  assert.equal(analyzed.filter((event) => event._seriesWriteDuplicateOf).length, 2, 'its other nights are rows of that card');
  const options = { curatedBars: {} };
  const pending = rq.buildDeck(w1211dSeriesPayload(analyzed), rq.emptyDecisionStore(), options);
  const card = pending.cards.find((candidate) => candidate.kind === 'series');
  assert.ok(card, 'pending: the card is on the stack');
  assert.equal(pending.cards.filter((candidate) => candidate.kind === 'new').length, 0, 'and its nights are not cards of their own');
  assert.deepEqual(pending.seriesSave, { mode: 'report', waiting: [] }, 'nothing waits for a save before the approval');
  const store = { version: 1, decisions: [rq.buildDecision({ key: card.key, kind: 'series', verdict: 'approve', snapshot: card.proposal })] };
  // seriesWrites "report" (the default, stated or not): the approval waits for the owner's save.
  for (const mode of ['report', '']) {
    const deck = rq.buildDeck(w1211dSeriesPayload(analyzed, mode), store, options);
    const row = deck.decided.find((entry) => entry.kind === 'series');
    assert.equal(deck.cards.filter((candidate) => candidate.kind === 'series').length, 0);
    assert.equal(row.pendingExecute, false, 'the phone will not write it: it is not counted as waiting for the phone');
    assert.equal(row.seriesSave.uid, rq.seriesIcsUid(card.key, 'BEEF'));
    assert.equal(row.seriesSave.saved, undefined);
    assert.deepEqual(deck.seriesSave.waiting.map((entry) => [entry.key, entry.title, entry.city]), [[card.key, 'BEEF', 'nyc']], 'it waits, by name');
  }
  // "enforce": the phone writes it, so it waits for the phone as before.
  const enforced = rq.buildDeck(w1211dSeriesPayload(analyzed, 'enforce'), store, options);
  assert.equal(enforced.decided.find((entry) => entry.kind === 'series').seriesSave, undefined);
  assert.equal(enforced.decided.find((entry) => entry.kind === 'series').pendingExecute, true);
  assert.deepEqual(enforced.seriesSave, { mode: 'enforce', waiting: [] });
  // The calendar answers for it: the row is marked saved and leaves the waiting list.
  const held = rq.buildDeck(w1211dSeriesPayload(analyzed), store, { ...options, savedSeriesLookup: () => ({ via: 'notes key', identifier: 'CAL:x', title: 'BEEF' }) });
  assert.deepEqual(held.decided.find((entry) => entry.kind === 'series').seriesSave.saved, { via: 'notes key', identifier: 'CAL:x', title: 'BEEF' });
  assert.deepEqual(held.seriesSave.waiting, []);
});

test('series save: the file is one recurring event with a UID of its own, starting on the next night', async () => {
  const nights = w1211dSeriesThirdThursdays(3);
  const analyzed = await w1211dSeriesAnalyze(w1211dSeriesRows(nights), W1211D_SERIES_EMPTY_ICS);
  const core = rq.createDeckCore(w1211dSeriesPayload(analyzed), {});
  const event = analyzed.find((row) => row._seriesWrite === true);
  const proposal = core.buildOwnerReviewProposal(event);
  const built = rq.buildSeriesSaveIcs(event, proposal, W1211D_SERIES_CITIES, { now: new Date(nights[0] - 86400000) });
  const lines = built.icsText.replace(/\r\n /g, '').split('\r\n');
  assert.equal(lines.filter((line) => line === 'BEGIN:VEVENT').length, 1, 'one event');
  assert.ok(lines.includes('RRULE:FREQ=MONTHLY;BYDAY=3TH'));
  assert.ok(lines.includes(`UID:${built.uid}`));
  assert.match(built.uid, /^beef-series-[0-9a-f]{12}@chunky\.dad$/);
  assert.ok(lines.some((line) => /^DTSTART;TZID=America\/New_York:\d{8}T220000$/.test(line)), '10 PM in the city\'s own zone');
  assert.ok(lines.some((line) => /^DESCRIPTION:.*recurrence: FREQ=MONTHLY.;BYDAY=3TH$/.test(line)), 'the notes key the next run reads');
  assert.equal(built.fileName, 'beef-series.ics');
  assert.ok(lines.includes('X-WR-CALNAME:chunky-dad-nyc'), 'the file names the calendar it is for');
  assert.equal(built.startDate, new Date(nights[0]).toISOString());
  // Saved a day after the first night: the file starts on the second, same clock, same length.
  const later = rq.buildSeriesSaveIcs(event, proposal, W1211D_SERIES_CITIES, { now: new Date(nights[0] + 86400000) });
  assert.equal(later.startDate, new Date(nights[1]).toISOString(), 'never a night already past');
  assert.equal(later.uid, built.uid, 'the same series is the same UID on every download');
  assert.notEqual(rq.seriesIcsUid(proposal.key.replace('3TH', '2TH'), 'BEEF'), built.uid, 'another rule is another series');
  assert.equal(rq.buildSeriesSaveIcs(event, { ...proposal, kind: 'new' }, W1211D_SERIES_CITIES), null, 'only a series card has a series file');
});

test('series save: the exact file the deck hands over, read back as the published city calendar, resolves the card — nights fold in, no second series, nothing waits', async () => {
  const nights = w1211dSeriesThirdThursdays(3);
  const before = await w1211dSeriesAnalyze(w1211dSeriesRows(nights), W1211D_SERIES_EMPTY_ICS);
  const payload = w1211dSeriesPayload(before);
  const card = rq.buildDeck(payload, rq.emptyDecisionStore(), { curatedBars: {} }).cards.find((candidate) => candidate.kind === 'series');
  const store = { version: 1, decisions: [rq.buildDecision({ key: card.key, kind: 'series', verdict: 'approve', snapshot: card.proposal })] };
  const built = rq.buildSeriesSaveIcs(before.find((row) => row._seriesWrite === true), card.proposal, W1211D_SERIES_CITIES, {});
  // The owner adds the file; the city's published calendar now carries that VEVENT.
  const after = await w1211dSeriesAnalyze(w1211dSeriesRows(nights), built.icsText);
  assert.equal(after.length, 3);
  assert.equal(after.filter((event) => event._seriesWrite === true).length, 0, 'no second series is offered');
  assert.equal(after.filter((event) => event._seriesWriteDuplicateOf || event._seriesWriteBlockedBy).length, 0, 'no night is parked behind a card that is not there');
  for (const event of after) {
    const matched = (event._existingEvent && event._existingEvent.identifier) || (event._seriesMatch && event._seriesMatch.identifier) || '';
    assert.equal(matched, built.uid, `the night of ${new Date(event.startDate).toISOString().slice(0, 10)} is matched to the saved series by its own UID`);
  }
  assert.deepEqual(ReviewSharedCore.filterEventsForExecution(after), [], 'and none of them is written as a single');
  const deck = rq.buildDeck(w1211dSeriesPayload(after), store, { curatedBars: {} });
  assert.equal(deck.cards.filter((candidate) => candidate.kind === 'series' || candidate.kind === 'new').length, 0, 'no card, series or night');
  assert.deepEqual(deck.seriesSave.waiting, [], 'the waiting entry is gone');
  assert.equal(deck.decided.filter((entry) => entry.kind === 'series').length, 0);

  // Before that next run, the deck itself sees it: the published file in the checkout, then the phone's snapshot.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chunky-series-save-'));
  try {
    const core = rq.createDeckCore(payload, {});
    const event = before.find((row) => row._seriesWrite === true);
    const calendarsDir = path.join(root, 'calendars');
    fs.mkdirSync(calendarsDir);
    assert.equal(rq.createSavedSeriesLookup(root, core, { calendarsDir })(event, card.proposal), null, 'not seen anywhere: it waits');
    fs.writeFileSync(path.join(calendarsDir, 'nyc.ics'), built.icsText);
    assert.equal(rq.createSavedSeriesLookup(root, core, { calendarsDir })(event, card.proposal).via, 'published calendar (its own UID)');
    fs.unlinkSync(path.join(calendarsDir, 'nyc.ics'));
    // The phone's snapshot lists the imported series as occurrences: `<calendar id>:<the file's UID>`, the notes as imported.
    const records = ReviewSharedCore.parsePublishedCalendarIcs(built.icsText);
    const occurrence = (start) => ({ identifier: `CAL-1:${built.uid}`, title: 'BEEF', startDate: new Date(start).toISOString(), endDate: new Date(start + 4 * 3600000).toISOString(), location: records[0].location, notes: records[0].description, url: '', isAllDay: false });
    fs.mkdirSync(path.join(root, 'calendar-snapshot'));
    fs.writeFileSync(path.join(root, 'calendar-snapshot', 'nyc.json'), JSON.stringify({ version: 1, cityKey: 'nyc', capturedAt: new Date().toISOString(), events: nights.map(occurrence) }));
    assert.equal(rq.createSavedSeriesLookup(root, core, { calendarsDir })(event, card.proposal).via, 'notes key');
    // The notes were edited away on the phone: the identifier still says so.
    fs.writeFileSync(path.join(root, 'calendar-snapshot', 'nyc.json'), JSON.stringify({ version: 1, cityKey: 'nyc', capturedAt: new Date().toISOString(), events: [{ ...occurrence(nights[0]), title: 'Renamed', notes: '' }] }));
    assert.equal(rq.createSavedSeriesLookup(root, core, { calendarsDir })(event, card.proposal).via, 'identifier (its own UID)');
    // A single night of another party at the same bar is not the series.
    fs.writeFileSync(path.join(root, 'calendar-snapshot', 'nyc.json'), JSON.stringify({ version: 1, cityKey: 'nyc', capturedAt: new Date().toISOString(), events: [{ ...occurrence(nights[0]), identifier: 'CAL-1:OTHER', title: 'Drag Bingo', notes: 'bar: Albatross' }] }));
    assert.equal(rq.createSavedSeriesLookup(root, core, { calendarsDir })(event, card.proposal), null);
    const held = rq.buildDeck(payload, store, { curatedBars: {}, savedSeriesLookup: () => ({ via: 'notes key', identifier: `CAL-1:${built.uid}`, title: 'BEEF' }) });
    assert.deepEqual(held.seriesSave.waiting, []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// buildPlaceCheck: what a card says about where — the pin against the listed
// bar, the venue name against the door, the pin against the city.
// ---------------------------------------------------------------------------
const PLACE_CITIES = { nyc: { timezone: 'America/New_York', patterns: ['new york', 'nyc'], coordinates: { lat: 40.7831, lng: -73.9712 } } };
const PLACE_BARS = { nyc: [
  { name: 'Rockbar', city: 'nyc', address: '185 Christopher St, New York, NY 10014', coordinates: '40.7326534, -74.0096996' },
  { name: 'The Lumber Yard Bar', city: 'nyc', address: '9630 16th Ave SW, New York, NY', coordinates: '40.7400000, -73.9900000' }
] };
function placeCore() {
  return rq.createDeckCore({ config: { cities: PLACE_CITIES } }, { curatedBars: PLACE_BARS });
}

test('buildPlaceCheck: a pin on the listed bar is an all-clear; a pin away from it is flagged by distance', () => {
  const core = placeCore();
  const on = rq.buildPlaceCheck({ bar: 'Rockbar NYC', address: '185 Christopher Street', city: 'nyc', location: '40.7326600, -74.0097000', pinSource: 'curated' }, core);
  assert.equal(on.level, 'ok');
  assert.match(on.text, /^Pin is on your listed bar \(\d+ m off\)$/);
  const near = rq.buildPlaceCheck({ bar: 'Rockbar', city: 'nyc', location: '40.7366534, -74.0096996' }, core);
  assert.equal(near.level, 'check');
  assert.match(near.text, /^Pin is 4\d\d m from your listed bar Rockbar$/);
  const far = rq.buildPlaceCheck({ bar: 'Rockbar', city: 'nyc', location: '40.7726534, -74.0096996' }, core);
  assert.equal(far.level, 'warn');
  assert.match(far.text, /^Pin is 4\.\d km from your listed bar Rockbar$/);
});

test('buildPlaceCheck: the street on the card against the listed door; a curated street is never compared with itself', () => {
  const core = placeCore();
  const other = rq.buildPlaceCheck({ bar: 'Rockbar', address: '43 W Washington St, New York', addressSource: 'page', city: 'nyc', location: '40.7326534, -74.0096996' }, core);
  assert.equal(other.level, 'check');
  assert.equal(other.text, 'The street on the card (43 W Washington St) is not the listed door of Rockbar (185 Christopher St)');
  assert.equal(rq.buildPlaceCheck({ bar: 'Rockbar', address: 'New York, NY', city: 'nyc', location: '40.7326534, -74.0096996' }, core).level, 'ok', 'an address with no door number says nothing');
  assert.equal(rq.buildPlaceCheck({ bar: 'Rockbar', address: 'Christopher St 185, 10014 New York', city: 'nyc', location: '40.7326534, -74.0096996' }, core).level, 'ok', 'the number after the street is the same door');
});

test('buildPlaceCheck: a pin at a listed door under another name is flagged; a spelling of the same name is not', () => {
  const core = placeCore();
  const spelling = rq.buildPlaceCheck({ bar: 'Lumberyard', city: 'nyc', location: '40.7400100, -73.9900000' }, core);
  assert.equal(spelling.level, 'ok');
  assert.match(spelling.text, /^Pin is on your listed bar The Lumber Yard Bar/);
  const stranger = rq.buildPlaceCheck({ bar: '3 Dollar Bill', city: 'nyc', location: '40.7400100, -73.9900000', pinSource: 'geocoded-exact' }, core);
  assert.equal(stranger.level, 'check');
  assert.equal(stranger.text, 'Pin is at the door of your listed bar The Lumber Yard Bar, but the card names “3 Dollar Bill”');
  assert.equal(rq.isSamePlaceName('Club Cafe', 'Club Café', core, 'nyc'), true, 'a name of filler words alone is still compared');
  assert.equal(rq.isSamePlaceName('Wilde Playhouse at the Gifford House', 'Purgatory Gifford House', core, 'nyc'), true);
  assert.equal(rq.isSamePlaceName('Radisson Hotel St. Louis Downtown', 'Washington University in St. Louis', core, ''), false);
});

test('buildPlaceCheck: off the list it says where the pin came from, and flags an approximate pin, a map name that differs, a city-centre pin, a pin outside the city and a missing pin', () => {
  const core = placeCore();
  const page = rq.buildPlaceCheck({ bar: 'Some Hall', address: '1 Main St', city: 'nyc', location: '40.7500000, -73.9800000', pinSource: 'page', gmaps: 'https://www.google.com/maps/search/?api=1&query=Some%20Hall%2C%201%20Main%20St' }, core);
  assert.equal(page.level, 'note');
  assert.equal(page.text, 'Not a bar on your list; pin stated by the page');
  assert.ok(page.lines.some((line) => line.text === 'The maps link is a search for the words, not this pin'));
  assert.equal(rq.buildPlaceCheck({ bar: 'Some Beach', city: 'nyc', location: '40.7500000, -73.9800000', pinSource: 'geocoded-approx' }, core).level, 'check');
  const poi = rq.buildPlaceCheck({ bar: 'Club Sauna', city: 'nyc', location: '40.7500000, -73.9800000', pinSource: 'geocoded-exact', _geoPoiName: 'From Here with Love', _geoPoiBarMatch: false }, core);
  assert.equal(poi.text, 'The map names that spot “From Here with Love”, the card says “Club Sauna”');
  const samePoi = rq.buildPlaceCheck({ bar: 'Club Cafe', city: 'nyc', location: '40.7500000, -73.9800000', pinSource: 'geocoded-exact', _geoPoiName: 'Club Café', _geoPoiBarMatch: false }, core);
  assert.equal(samePoi.level, 'note', 'an accent is not another place');
  const centre = rq.buildPlaceCheck({ address: 'Venue TBA, New York', city: 'nyc', location: '40.7831, -73.9712', pinSource: 'page' }, core);
  assert.equal(centre.text, 'Pin is the centre point of nyc, not a venue');
  const away = rq.buildPlaceCheck({ bar: 'Some Hall', city: 'nyc', location: '34.0522, -118.2437', pinSource: 'page' }, core);
  assert.equal(away.level, 'warn');
  assert.match(away.text, /^Pin is \d+\.\d km from the centre of nyc$/);
  const none = rq.buildPlaceCheck({ bar: 'Some Hall', address: '1 Main St', city: 'nyc' }, core);
  assert.equal(none.level, 'check');
  assert.match(none.text, /^No map pin/);
  assert.equal(rq.buildPlaceCheck({ title: 'x', city: 'nyc' }, core), null, 'no place stated: the route line already says so');
});

test('classifyMapsLink: the listed place, the pin, a word search, a short link', () => {
  const core = placeCore();
  assert.equal(rq.classifyMapsLink('https://www.google.com/maps/place/?q=place_id:ChIJdaGX6E9ZwokRrcrhq8cMM-8', core), 'place');
  assert.equal(rq.classifyMapsLink('https://www.google.com/maps/search/?api=1&query=40.7326534%2C%20-74.0096996', core), 'pin');
  assert.equal(rq.classifyMapsLink('https://www.google.com/maps/search/?api=1&query=Rockbar%2C%20185%20Christopher%20St', core), 'search');
  assert.equal(rq.classifyMapsLink('https://maps.app.goo.gl/Z2uEKG9jLScvRete8', core), 'short');
  assert.equal(rq.classifyMapsLink('', core), '');
});

test('buildDeck: an event card carries its place check', () => {
  const deck = deckOf(runPayload({ analyzedEvents: [newEvent({ location: '40.7326534, -74.0096996', pinSource: 'curated' })] }), rq.emptyDecisionStore(), { curatedBars: { nyc: PLACE_BARS.nyc } });
  const card = deck.cards.find((entry) => entry.kind === 'new');
  assert.ok(card, 'the event is a card');
  assert.equal(card.display.placeCheck.level, 'ok');
  assert.match(card.display.placeCheck.text, /^Pin is on your listed bar/);
});

test('low risk: a card in the slot of a saved event the run matched nothing to stays in the stack and names that event', () => {
  const store = approvedFirstNight();
  const slot = { uid: 'U1', identifier: 'cal:U1', title: 'FURBALL: OLD NAME', startDate: '2030-11-01T02:00:00.000Z', endDate: '2030-11-01T06:00:00.000Z', bar: 'Rockbar', place: 'the same place', hours: 'overlapping hours', sameName: false };
  const refusal = { identifier: 'cal:U2', uid: 'U2', title: 'FURBALL', startDate: '2030-11-01T02:00:00.000Z', endDate: '2030-11-01T06:00:00.000Z', rung: 'place-exact-start', contradiction: 'destinations (a vs b)' };
  const deck = deckOf(runPayload({ analyzedEvents: [
    furballNight(21, { _sameSlotAsSaved: [slot], _refusedFolds: [refusal] }),
    furballNight(28)
  ] }), store);
  const [taken, clean] = deck.cards;
  assert.deepEqual(taken.display.sameSlotAsSaved, [{ title: 'FURBALL: OLD NAME', startDate: slot.startDate, endDate: slot.endDate, bar: 'Rockbar', place: 'the same place', hours: 'overlapping hours', sameName: false }]);
  assert.deepEqual(taken.display.refusedFolds, [{ title: 'FURBALL', startDate: refusal.startDate, contradiction: 'destinations (a vs b)' }]);
  assert.deepEqual(taken.shape.failed, ['slot-clash']);
  assert.equal(taken.lowRisk, undefined);
  assert.deepEqual(clean.display.sameSlotAsSaved, []);
  assert.deepEqual(clean.display.refusedFolds, []);
  assert.equal(clean.lowRisk, 'repeat');
});
