import { createDiskLedger } from "../../system/resources/storage/disk-room/disk-ledger.js";
import type { GrowthBook, GrowthKind } from "../../system/resources/storage/disk-room/job-growth.js";
import { holdTurnGrowth, ownSizes } from "./turn-growth.js";

// A turn on a runner holds its checkout's promise until it ends, then keeps what each repo's checkout grew to.

test("each repo's checkout is measured without the repos nested in it", () => {
    const sizes = ownSizes([
        { repo: "root", dir: "/w/c1", bytes: 100 },
        { repo: "intentic", dir: "/w/c1/intentic", bytes: 60 },
        { repo: "nested", dir: "/w/c1/intentic/nested", bytes: 10 },
        { repo: "marketing", dir: "/w/c1/marketing", bytes: undefined },
    ]);
    // root is left out: one folder inside it could not be measured, so its own share is unknown.
    expect([...sizes]).toEqual([
        ["intentic", 50],
        ["nested", 10],
    ]);
});

test("the turn's promises stand until its checkouts are measured, and each repo's size is kept", async () => {
    let now = 1_000;
    const ledger = createDiskLedger(() => now);
    const kept: Array<[GrowthKind, string, number]> = [];
    const growth: GrowthBook = { expected: async () => undefined, record: async (kind, repo, bytes) => void kept.push([kind, repo, bytes]) };
    const sizes = new Map([
        ["/w/c1", 40],
        ["/w/c1/intentic", 30],
    ]);
    const end = holdTurnGrowth(
        {
            growth,
            ledger,
            repos: () => ["root", "intentic"],
            worktreeDir: (id, repo) => (repo === "root" ? `/w/${id}` : `/w/${id}/${repo}`),
            measure: async (dir) => sizes.get(dir),
            logger: { warn: () => undefined },
        },
        "c1",
    );
    ledger.promise(25, "the checkout of c1", "c1")();
    now = 2_000;
    expect(ledger.promised(now)).toBe(25);
    await end();
    expect(kept).toEqual([
        ["checkout", "root", 10],
        ["checkout", "intentic", 30],
    ]);
    expect(ledger.promised(now)).toBe(0);
});
