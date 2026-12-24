// Pins when the tool bump's batch goes. The rule is what keeps the scheduled bump to one pull request a fortnight
// instead of one every few days, and an off-by-one in it is silent either way: a batch a day early reads as a normal
// bump, and one that never comes reads as upstream being quiet.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_BATCH_DAYS, batchOf, behindSinceOf } from "./tool-batch.mjs";

const DAY_MS = 24 * 60 * 60_000;
const NOW = Date.UTC(2026, 11, 21, 5, 30);
const behind = (id, days) => ({ id, status: "ready", behindSince: NOW - days * DAY_MS });

test("the batch is due once the pin behind longest, wherever it stands, has been behind for the batch's days exactly", () => {
    const ready = [behind("ruff", 4), behind("gh", 9), behind("pnpm", 3)];
    const { due, oldest, dueAt } = batchOf(ready, NOW);
    assert.deepEqual([due, oldest.id, dueAt], [false, "gh", NOW + (DEFAULT_BATCH_DAYS - 9) * DAY_MS]);
    assert.equal(batchOf(ready, dueAt - 1).due, false);
    assert.equal(batchOf(ready, dueAt).due, true);
    assert.equal(batchOf(ready, NOW, 7).due, true);
    assert.equal(batchOf([behind("uv", 40)], NOW).due, true);
    assert.equal(batchOf([], NOW).due, false);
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
