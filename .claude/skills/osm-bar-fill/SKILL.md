---
name: osm-bar-fill
description: Compare the curated bars in data/bars with the OpenStreetMap place records at their pins, and fill blank websites from them after checking each site answers. Use this when the owner asks to fill in missing bar websites, asks "what does OpenStreetMap know about our bars", wants the bar data checked against a map, mentions the Cartes or OpenStreetMap lookup, or says "run the bar fill again"; also after a wave of new bars lands in data/bars with no websites.
---

# Bars against OpenStreetMap

OpenStreetMap holds a record for most of our bars at the pin we already store. Measured on 2026-12-24 over 167 bars: 138 found, 80 with a website, 54 with opening hours, 5 with another name. Websites agreed with ours on 26 of 28 where both had one, so they are worth taking. Hours are too sparse and too old to drive a rule, and the 29 missing bars included Rockbar, Lodge NY and Animal, so this is never the only source for anything.

## Run it
The cache directory holds downloaded data. Keep it in the scratchpad, in a folder with nothing else in it.
```
cd <worktree from origin/main>
node .claude/skills/osm-bar-fill/scripts/osm-bars.js fetch  <cacheDir>
node .claude/skills/osm-bar-fill/scripts/osm-bars.js report <cacheDir>
node .claude/skills/osm-bar-fill/scripts/osm-bars.js fill   <cacheDir>          # dry run
node .claude/skills/osm-bar-fill/scripts/osm-bars.js fill   <cacheDir> --write
node tools/generate-scraper-bars.js
```
`fetch` sends one request per city to the public Overpass server, six seconds apart, and skips cities already cached. The server is often busy: 502 and 504 answers are normal, the script retries, and a full pass took about 25 minutes. Run it in the background. Delete a city's cache file to look it up again.

## What the fill refuses, and why
A bar's `website` is not decoration. The scraper reads its host as "this site belongs to this bar" (`getCuratedBarsClaimingWebsiteHost`), so a wrong website mislabels events. The fill only touches bars whose website is blank, and leaves a candidate alone when:
- it is a profile on a platform, or a page two folders deep inside a larger site (a hotel group, a city guide);
- OpenStreetMap marks the place as a chain (`brand`);
- another bar in the same city carries the same name at a different door, which means branches sharing one site;
- the host already belongs to a bar in another city;
- the site does not answer, or redirects to a different host (a parked or sold domain).

Every refusal is printed with its reason. Read the list: a site that answered 429 or dropped the connection is often fine and can be retried another day.

## Before the PR
- Read the lines marked `[named "…" there]`. Those matched on a looser name and are the ones to eyeball.
- Run the test files. `scripts/generated-bars.test.js` checks the regenerated file, and the "bars sync keeps every field" test guards the keep-list in `tools/sync-bars.js`. Any NEW field this skill ever writes must be named there first, or the nightly sheet sync deletes it.
- After merge the nightly image job fetches an icon for each new website, so those bars gain icons and colours on the site.

## Not built
`report` prints the bars OpenStreetMap spells differently ("Eagle Wilton Manors" for our "Eagle"). That is independent evidence that two spellings are one bar, and nothing uses it yet.
