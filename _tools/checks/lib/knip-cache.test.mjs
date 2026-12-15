// Pins that a base snapshot, lent the checkout's node_modules as verify-turn lends them, keeps knip's cache apart from
// the checkout's: sharing one let the snapshot's run hollow out the checkout's entries (knip-cache.mjs).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { dropSharedCache, knipCacheOf } from "./knip-cache.mjs";

test("a snapshot lent the checkout's node_modules writes knip's cache to a folder of its own", (t) => {
    const at = mkdtempSync(join(tmpdir(), "knip-cache-"));
    t.after(() => rmSync(at, { recursive: true, force: true }));
    const checkout = join(at, "checkout");
    const snapshot = join(at, "snapshot");
    mkdirSync(join(checkout, "node_modules"), { recursive: true });
    mkdirSync(snapshot);
    symlinkSync(join(checkout, "node_modules"), join(snapshot, "node_modules"), "junction");

    // Where each tree's cache lands on disk, the snapshot's followed through the link it was lent.
    const landing = (root) => join(realpathSync(join(root, "node_modules")), relative(join(root, "node_modules"), knipCacheOf(root)));
    assert.notEqual(landing(snapshot), landing(checkout));
});

test("the cache every tree once shared is removed, and each tree's own folder is kept", (t) => {
    const root = mkdtempSync(join(tmpdir(), "knip-cache-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(knipCacheOf(root), { recursive: true });
    writeFileSync(join(knipCacheOf(root), "root--6.43.0"), "kept");
    writeFileSync(join(root, "node_modules/.cache/knip/root--6.43.0"), "shared");
    dropSharedCache(root);
    assert.deepEqual(readdirSync(join(root, "node_modules/.cache/knip")), [relative(join(root, "node_modules/.cache/knip"), knipCacheOf(root))]);
    assert.ok(existsSync(join(knipCacheOf(root), "root--6.43.0")));
    dropSharedCache(join(root, "nowhere"));
});
