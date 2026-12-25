#!/usr/bin/env node
// ============================================================================
// ICON GUARD — a saved icon never changes without the owner's swipe
// (Node-only; runs inside tools/download-images.js in the nightly action)
// ============================================================================
// The icon job writes straight into img/favicons/. Before 2026-12 a recheck
// that came back with a different picture simply replaced the saved one: the
// green Ty's logo was one recheck away from becoming a grey site-builder
// default. Now the job takes a snapshot of every saved icon before it starts
// and settles the folder when it ends:
//
//   · a saved icon whose bytes changed → the saved one is put back, and the
//     new picture is HELD in img/favicons/pending/ with a small note file.
//     tools/icon-review.js turns each held picture into a deck card.
//   · a held picture the owner already turned down (data/icon-decisions.json)
//     is dropped without a card.
//   · a BRAND-NEW icon that is byte-for-byte the icon of an unrelated site is
//     a platform default (the Squarespace cube, the WordPress logo) and is
//     not saved at all. No list of platforms: the saved icons are the list.
//
// A sweep over the folder, not a hook in the download functions: icons are
// written through five different paths (the size ladder, fallbacks, Linktree
// and Wikipedia logos) and one pass after them covers every one.
// ============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PENDING_DIRNAME = 'pending';
const SLOT_PATTERN = /^(.*)-(\d+)px\.ico$/;

const hashOf = (bytes) => crypto.createHash('sha1').update(bytes).digest('hex').slice(0, 12);

// "favicon-tys.nyc-256px.ico" → { group: "favicon-tys.nyc", size: "256" }.
// A file with no size suffix is its own group.
function slotOf(filename) {
    const match = SLOT_PATTERN.exec(filename);
    return match ? { group: match[1], size: match[2] } : { group: filename.replace(/\.ico$/, ''), size: '' };
}

// The name a site goes by, for "are these two the same owner?": the label
// before the public ending. brand.com and brand.org are one owner; so are
// shop.brand.com and brand.com.
function ownerLabel(group) {
    const host = String(group || '').replace(/^favicon-/, '').toLowerCase();
    const labels = host.split('.').filter(Boolean);
    if (labels.length < 2) return host;
    const twoPartEnding = labels.length >= 3 && labels[labels.length - 1].length === 2 && labels[labels.length - 2].length <= 3;
    return labels[labels.length - (twoPartEnding ? 3 : 2)];
}

function listIcons(dir) {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith('.ico'))
        .map((entry) => entry.name)
        .sort();
}

// Every saved icon and its note file, read into memory before the job writes.
function snapshotIcons(dir) {
    const snapshot = new Map();
    for (const name of listIcons(dir)) {
        const bytes = fs.readFileSync(path.join(dir, name));
        if (bytes.length === 0) continue;
        const metaPath = path.join(dir, `${name}.meta`);
        snapshot.set(name, { bytes, hash: hashOf(bytes), meta: fs.existsSync(metaPath) ? fs.readFileSync(metaPath, 'utf8') : null });
    }
    return snapshot;
}

function loadIconDecisions(filePath) {
    try {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        const rejected = parsed && parsed.rejected && typeof parsed.rejected === 'object' ? parsed.rejected : {};
        return { version: 1, rejected };
    } catch (_) {
        return { version: 1, rejected: {} };
    }
}

function loadPendingNote(pendingDir, group) {
    try {
        const parsed = JSON.parse(fs.readFileSync(path.join(pendingDir, `${group}.json`), 'utf8'));
        return parsed && typeof parsed === 'object' && parsed.sizes && typeof parsed.sizes === 'object' ? parsed : null;
    } catch (_) {
        return null;
    }
}

function readJson(text) {
    try { return JSON.parse(text); } catch (_) { return null; }
}

// Settle img/favicons/ after the job. Returns what happened, for the log and
// the tests: { held, dropped, placeholders, unchanged, reencoded }.
async function settleIconChanges(options) {
    const dir = options.dir;
    const pendingDir = path.join(dir, PENDING_DIRNAME);
    const snapshot = options.snapshot instanceof Map ? options.snapshot : new Map();
    const rejected = (options.decisions && options.decisions.rejected) || {};
    const now = options.now instanceof Date ? options.now : new Date();
    const log = options.log || console.log;
    // Optional: (savedBytes, newBytes) → true when the two decode to the same
    // picture. The icon service re-encodes now and then; a re-encode is not a
    // change and must not become a card.
    const samePicture = typeof options.samePicture === 'function' ? options.samePicture : null;
    const result = { held: [], dropped: [], placeholders: [], unchanged: 0, reencoded: 0 };

    // Which saved pictures belong to which owners, for the placeholder check.
    const ownersByHash = new Map();
    for (const [name, saved] of snapshot) {
        const owners = ownersByHash.get(saved.hash) || new Set();
        owners.add(ownerLabel(slotOf(name).group));
        ownersByHash.set(saved.hash, owners);
    }

    for (const name of listIcons(dir)) {
        const filePath = path.join(dir, name);
        const metaPath = `${filePath}.meta`;
        const bytes = fs.readFileSync(filePath);
        if (bytes.length === 0) continue;
        const hash = hashOf(bytes);
        const slot = slotOf(name);
        const saved = snapshot.get(name);

        if (saved) {
            if (saved.hash === hash) { result.unchanged += 1; continue; }
            let same = false;
            if (samePicture) { try { same = await samePicture(saved.bytes, bytes); } catch (_) { same = false; } }
            if (same) {
                // Same picture, new bytes: keep the saved file so the repo does
                // not churn, and let the job's fresh note file stand.
                fs.writeFileSync(filePath, saved.bytes);
                result.reencoded += 1;
                continue;
            }
            // The saved icon goes back, with its own note file. The check date
            // moves forward so the job does not ask again tomorrow.
            const newMeta = fs.existsSync(metaPath) ? readJson(fs.readFileSync(metaPath, 'utf8')) : null;
            fs.writeFileSync(filePath, saved.bytes);
            const oldMeta = saved.meta ? readJson(saved.meta) : null;
            if (oldMeta) {
                oldMeta.lastCheckedAt = now.toISOString().slice(0, 10);
                fs.writeFileSync(metaPath, JSON.stringify(oldMeta, null, 2));
            } else if (saved.meta === null && fs.existsSync(metaPath)) {
                fs.unlinkSync(metaPath);
            }
            const turnedDown = Array.isArray(rejected[slot.group]) && rejected[slot.group].includes(hash);
            if (turnedDown) {
                result.dropped.push({ name, hash });
                log(`🖼️🙅 ICON TURNED DOWN BEFORE: ${name} — the service still offers the picture the owner refused; the saved icon stays`);
                continue;
            }
            fs.mkdirSync(pendingDir, { recursive: true });
            fs.writeFileSync(path.join(pendingDir, name), bytes);
            const note = loadPendingNote(pendingDir, slot.group) || { group: slot.group, sizes: {} };
            note.sizes[slot.size || 'only'] = {
                file: name,
                hash,
                savedHash: saved.hash,
                sourceUrl: (newMeta && (newMeta.fallbackUrl || newMeta.originalUrl)) || '',
                foundAt: now.toISOString()
            };
            fs.writeFileSync(path.join(pendingDir, `${slot.group}.json`), `${JSON.stringify(note, null, 2)}\n`);
            result.held.push({ name, hash, savedHash: saved.hash });
            log(`🖼️⏸️ ICON HELD: ${name} — the service offers a different picture; the saved icon stays until the owner swipes (img/favicons/${PENDING_DIRNAME}/${name})`);
            continue;
        }

        // A brand-new icon. One that an unrelated site already wears is a
        // platform default, not this site's picture.
        const owners = ownersByHash.get(hash);
        const mine = ownerLabel(slot.group);
        const strangers = owners ? [...owners].filter((owner) => owner !== mine) : [];
        if (strangers.length > 0) {
            fs.unlinkSync(filePath);
            const meta = (fs.existsSync(metaPath) ? readJson(fs.readFileSync(metaPath, 'utf8')) : null) || {};
            // The job's own failure backoff (three strikes = 30 days) keeps it
            // from fetching the same default every two hours.
            const failure = {
                originalUrl: meta.originalUrl || '',
                error: `platform default icon (the same picture is saved for ${strangers.slice(0, 3).join(', ')})`,
                type: 'favicon',
                filename: name,
                size: slot.size,
                failedAt: now.toISOString(),
                failureCount: 3
            };
            fs.writeFileSync(metaPath, JSON.stringify(failure, null, 2));
            result.placeholders.push({ name, hash, sameAs: strangers });
            log(`🖼️🚫 PLACEHOLDER ICON: ${name} — byte-for-byte the icon saved for ${strangers.slice(0, 3).join(', ')}; not saved`);
        }
    }
    return result;
}

module.exports = { PENDING_DIRNAME, hashOf, slotOf, ownerLabel, listIcons, snapshotIcons, loadIconDecisions, loadPendingNote, settleIconChanges };
