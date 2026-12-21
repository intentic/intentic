// Pins when the tool bump's batch goes. The rule is what keeps the scheduled bump to one pull request a fortnight
// instead of one every few days, and an off-by-one in it is silent either way: a batch a day early reads as a normal
// bump, and one that never comes reads as upstream being quiet.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_BATCH_DAYS, batchOf, behindSinceOf, waitingSentence } from "./tool-batch.mjs";

const DAY_MS = 24 * 60 * 60_000;
const NOW = Date.UTC(2026, 11, 21, 5, 30);
const behind = (id, days) => ({ id, status: "ready", behindSince: NOW - days * DAY_MS });

test("the batch waits while the pin behind longest has been behind for less than the batch's days", () => {
    assert.equal(DEFAULT_BATCH_DAYS, 14);
    assert.equal(batchOf([behind("uv", 13)], NOW).due, false);
    assert.equal(batchOf([{ id: "uv", behindSince: NOW - 14 * DAY_MS + 1 }], NOW).due, false);
});

test("the batch is due at the batch's days exactly, and stays due after", () => {
    assert.equal(batchOf([behind("uv", 14)], NOW).due, true);
    assert.equal(batchOf([behind("uv", 40)], NOW).due, true);
});

test("the pin behind longest decides, wherever it stands in the list", () => {
    const young = [behind("ruff", 4), behind("gh", 9), behind("pnpm", 3)];
    assert.equal(batchOf(young, NOW).due, false);
    assert.equal(batchOf(young, NOW).oldest.id, "gh");

    const withOld = [behind("ruff", 4), behind("uv", 15), behind("pnpm", 3)];
    assert.equal(batchOf(withOld, NOW).due, true);
    assert.equal(batchOf(withOld, NOW).oldest.id, "uv");
});

test("nothing ready is never due, and names no pin and no date", () => {
    assert.deepEqual(batchOf([], NOW), { due: false, oldest: undefined, dueAt: undefined });
});

test("the batch is due the batch's days after the earliest release the oldest pin is behind", () => {
    const ready = [behind("ruff", 4), behind("gh", 9)];
    assert.equal(batchOf(ready, NOW).dueAt, NOW + 5 * DAY_MS);
    assert.equal(batchOf(ready, NOW, 7).dueAt, NOW - 2 * DAY_MS);
    assert.equal(batchOf(ready, NOW, 7).due, true);
    // The moment it names is the moment it turns due.
    const { dueAt } = batchOf(ready, NOW);
    assert.equal(batchOf(ready, dueAt - 1).due, false);
    assert.equal(batchOf(ready, dueAt).due, true);
});

// The bumper lists releases by version, and a backport is a lower version published later.
test("a pin has been behind since the earliest release ahead of it was published, whatever that release's version", () => {
    const at = (days) => NOW - days * DAY_MS;
    assert.equal(behindSinceOf([{ version: "0.14.0", at: at(4) }]), at(4));
    assert.equal(
        behindSinceOf([
            { version: "29.1.5", at: at(5) },
            { version: "29.2.0", at: at(12) },
            { version: "29.2.1", at: at(8) },
        ]),
        at(12),
    );
});

test("a waiting run says how many bumps wait, which pin has been behind longest and for how long, and the day they go", () => {
    const ready = [behind("ruff", 4), behind("gh", 9.5), behind("pnpm", 3)];
    assert.equal(
        waitingSentence(ready.length, batchOf(ready, NOW), NOW),
        "3 bumps wait for the batch: gh has been behind upstream longest, 9 days, and they all go once that is 14 days, on 2026-12-25 (UTC).",
    );
    const one = [behind("uv", 1)];
    assert.equal(
        waitingSentence(one.length, batchOf(one, NOW), NOW),
        "1 bump waits for the batch: uv has been behind upstream 1 day and goes once that is 14 days, on 2027-01-03 (UTC).",
    );
});
