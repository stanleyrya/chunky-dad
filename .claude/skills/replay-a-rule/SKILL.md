---
name: replay-a-rule
description: Replay a new or changed drop, skip, dedup or URL-validator rule over the last saved scraper runs to prove it loses no real events before the PR is opened. Use this whenever you add or tighten anything that removes, withholds, folds or refuses an event or a crawl target — title shapes, validator reasons, identity rungs, furniture rules — and whenever the owner asks "are we losing real events?", "is this safe?", or "what would this have dropped?". Run it before opening the PR, not after.
---

# Replay a rule over real runs

A rule that looks right on its fixture can still eat real parties. On 2026-10-20 a street-line shape ("…st 37" = a German street) read **Midwest Bearfest 2026**, **DOGFEST 5** and **Mx. Fist 2026** as addresses; the fixture test was green. Twelve saved runs showed it in a minute. Do this every time, and put the numbers in the PR.

## The data
`~/Library/Mobile Documents/com~apple~CloudDocs/chunky-dad-data/runs/<runId>.json` — one file per run, `analyzedEvents` (kept), `bearDroppedEvents`, and `parserResults[].urlClassifications` (every page the crawl classified). Twelve runs is a good window; the files are large, so read them in a script, never into the conversation.

## The script
`scripts/replay-rules.js <repo-root> [--runs N]` — loads the repo's `AiWebParser` and runs, over every kept and dropped event and every classified page:
- `AiWebParser.furnitureTitleShape(title)` when it exists (title shapes), and
- `parser.validateEventUrl(url)` for the reasons named in `REJECT_REASONS` at the top of the script.

Point it at the worktree that holds the new rule. It prints three tables: title-shape hits, event URLs the crawler would now refuse, classified pages it would now refuse — each with how many runs the record appeared in, so a real event (kept in 12 of 12) stands out from junk (1 of 12, "Events for July 27").

A bear-check rule (keyword tier, poster rule: anything that changes a keep or a drop) has its own script, `scripts/replay-bear-tier.js <base checkout> <branch checkout> <outDir> [N]`: it runs both checkouts' bear check over every kept and dropped record, with the owner's verdict store and the cached AI answers, and writes one row per record whose keyword tier differs, plus every record a saved run kept with a plain "unsure" flag, each with both decisions and both fates (keep, flag, drop, hold). Replay a rule the owner has since answered by hand against a copy of the verdict store from before his answer, or the stored verdict hides the rule.

`scripts/replay-aggregator-rules.js <base-repo> <new-repo> [--runs N]` replays the aggregator rules the same way, old tree against new: titles newly read as closure notices, record pairs the fold now joins (or no longer joins), aggregator copies the venue's own calendar lists on another night, and aggregator slot takeovers.

`scripts/replay-place-rules.js <base-repo> <new-repo> [--runs N]` replays the place rules, old tree against new: proposals whose pin moved inside the same-pin radius (pin-only ones stop being cards), bar names that now answer to a curated bar of their own city (every new fold is listed), bar cards gone and left per run, and the owner's own bar decisions against the name rule (an approved bar answered by another curated bar is a loss).

`scripts/replay-series-rules.js <repo> [--runs N]` replays the two series rules: per run, the per-night override cards before and after the series fold (`foldSeriesLevelOverrideChanges`), every series it folds with its fields, and every night that keeps its own card (a real one-off has to be in that list); then the sources whose rows all end at one clock (`markHouseClosingEnds`) and the saved ends earlier runs replaced with that clock.

`scripts/replay-card-rules.js <base-repo> <new-repo> [--runs N]` replays the card rules, old tree against new: each tree builds its own cards from the saved analyzed events, and the script lists the cards the new tree no longer raises with the reason (an update whose only row was a bar respelled, `SharedCore.areBarValuesOneBar`; an override with nothing of its own, `withholdOverridesWithNothingOfTheirOwn`: check that none of those carried a night's flyer or themed blurb; anything under OTHER is a lost proposal), the cards kept with another change table, the cards only the new tree raises, and every saved/scraped pair of spellings the new tree reads as one curated bar (two different bars in that list is a wrong fold).

`scripts/replay-owner-memory.js <repo> [--runs N] [--what-if-manual]` replays the two rules that carry a decision the owner already made onto another source's copy of the same night: per run, with the decision store as it stood when that run started, the NEW proposals that are a night an approved removal card took off the calendar (held back when only a listing site states it, proposed and marked when a first-party source does), and every kept record that is the same night as one his stored verdict dropped, with the record it met and the identity rung. Read every pairing it prints: two parties in one slot must never be in the list.

`scripts/replay-door-rules.js <repo> [--runs N]` replays the curated-door rules with the tree's own bars: every record that names no venue and would take the name of the one curated bar at its address (read each pair: another business in the same building must not be there), records at a door two curated bars share (none is picked), records whose title carries a curated bar's name while their own address is another street door (no longer named by the title), and the saved nights gaining a bar, split into blank fills at the saved door (no card) and cards.

`scripts/replay-slot-rules.js <base-repo> <new-repo> [--runs N]` replays the slot rule and the door-price title rule: every slot decision the saved runs made (a night that yielded its slot, a party that took a saved night's), asked again of the new tree's `SharedCore.getSlotReplacementEvidence` with the run's own records as the batch ("both stand", or the evidence that the regular night is off: read every pair it still replaces), then every distinct title `stripCoverPartsFromTitle` changes in either tree with the cover it notes (a party name cut in the new column is a loss).

`scripts/replay-city-rules.js <base-repo> <new-repo> [--runs N]` replays the city rules, old tree against new: every kept and dropped record the new tree files in another city than the run did, with the place facts that decided (`SharedCore.settleCityFromPlaceFacts`; a record moved away from the city its venue is in is a wrong move), every record whose facts name two cities (withheld), the venue overlap findings the new tree no longer raises (each must be a pair in two cities, `SharedCore.isSameVenueScope`; `SLOT TAKEN` marks one that also withheld a write), record pairs the two trees fold differently, and records whose stored bear verdict answers differently.

For a rule that is none of those, add a case to the script rather than eyeballing: a dedup rung is replayed by rebuilding the two records from the run file and calling `core.getSameEventIdentitySignal`; a withhold is replayed by counting what `filterEventsForExecution` would now hold back.

## Before and after
When the rule changes what the crawl follows, compare two runs — the last one before and the first one after — per parser: upcoming titles lost and gained. A title that vanishes from every run after the change, while its page still passes the validator, is normal drift; one whose page the rule now refuses is a loss. The 2026-10-20 check of this kind is in the session's memory under `crawl-junk-2026-10-18`.

## What to write in the PR
The hit list after the fix (only furniture left), any real title the first version caught and how the rule changed, and the run window. If a real title still trips the rule, the rule is not ready.
