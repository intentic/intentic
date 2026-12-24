import { STATE_DIR } from "@intentic/constants";
import { barrenChainOf, barrenChildren, barrenRoots, settleBarren, sweepableDirs } from "../emptyDirs";

// Daemon sends every folder holding only empty folders, root-relative, tree order; this file
// decides which the explorer offers.
const chain = (paths: readonly string[]): ReadonlyMap<string, readonly string[]> => barrenChildren(paths);

describe(`sweepableDirs`, () => {
    it(`leaves the daemon's own folders alone: its state dir and the skill projections`, () => {
        // Remade on the daemon's next converge: sweeping one would be a loop.
        const barren = [STATE_DIR, `${STATE_DIR}/local/cache`, `.agents/skills`, `.claude/skills`];
        expect(sweepableDirs(barren)).toEqual([]);
    });

    it(`leaves the folder a fixture sits IN alone: sweeping it would take the fixture with it`, () => {
        // The daemon reports `.claude` as barren too, but deleting it would delete the skills projection it remakes.
        expect(sweepableDirs([`.claude`, `.claude/skills`])).toEqual([]);
    });

    // Rule is root-relative: `app/.claude/skills` isn't the daemon's own folder, so it can still be swept.
    it(`still sweeps a repo's own .claude/skills`, () => {
        const barren = [`app`, `app/.claude`, `app/.claude/skills`];
        expect(sweepableDirs(barren)).toEqual(barren);
    });
});

describe(`barrenRoots`, () => {
    it(`heads a branch at the deepest folder that has settled, not above it`, () => {
        // `a` is still inside its settle window; `a/b` has held long enough to be offered instead.
        const barren = [`a`, `a/b`, `a/b/c`];
        expect(barrenRoots(barren, new Set([`a/b`, `a/b/c`]))).toEqual([`a/b`]);
    });
});

describe(`barrenChainOf`, () => {
    it(`follows the single-child descent to the leaf`, () => {
        const barren = [`public2`, `public2/demo`, `public2/demo/assets`];
        const found = barrenChainOf(`public2`, chain(barren));
        expect(found.names).toEqual([`public2`, `demo`, `assets`]);
        expect(found.tail).toBe(`public2/demo/assets`);
    });

    it(`stops where the branch widens`, () => {
        const barren = [`a`, `a/b`, `a/b/c`, `a/b/d`];
        const found = barrenChainOf(`a`, chain(barren));
        expect(found.names).toEqual([`a`, `b`]);
        expect(found.tail).toBe(`a/b`);
    });
});

describe(`settleBarren`, () => {
    const none = new Set<string>();

    it(`stamps a new path and settles it only after the window`, () => {
        const first = settleBarren([`a`], new Map(), none, 1000, 500);
        expect([...first.settled]).toEqual([]);
        const second = settleBarren([`a`], first.firstSeen, none, 1600, 500);
        expect([...second.settled]).toEqual([`a`]);
    });

    it(`forgets a path that left the set: re-emptying restarts the clock`, () => {
        const first = settleBarren([`a`], new Map(), none, 1000, 500);
        const gone = settleBarren([], first.firstSeen, none, 1200, 500);
        expect(gone.firstSeen.has(`a`)).toBe(false);
        const back = settleBarren([`a`], gone.firstSeen, none, 1300, 500);
        expect([...back.settled]).toEqual([]);
    });
});
