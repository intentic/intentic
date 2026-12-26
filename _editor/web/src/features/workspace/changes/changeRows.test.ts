import { commonestLang, distinctPaths, stopsTracking, workspacePath } from "./changeRows";

// GitHub issue #69: an embedded repository's gitlink row is offered Stop tracking wherever it can still be taken.
it(`offers stopping tracking an embedded repository's gitlink on either side, and nothing else`, () => {
    expect(stopsTracking(`unstaged`, { status: `modified`, repository: `embedded` })).toBe(true);
    expect(stopsTracking(`staged`, { status: `added`, repository: `embedded` })).toBe(true);
    // Already stopped: the staged removal is that move, and Unstage takes it back.
    expect(stopsTracking(`staged`, { status: `deleted`, repository: `embedded` })).toBe(false);
    expect(stopsTracking(`conflicted`, { status: `conflicted`, repository: `embedded` })).toBe(false);
    expect(stopsTracking(`unstaged`, { status: `modified`, repository: `submodule` })).toBe(false);
    expect(stopsTracking(`unstaged`, { status: `modified` })).toBe(false);
});

it(`names a nested repo's row by its workspace path, and a path staged and edited again once`, () => {
    const rows = [
        { repo: `app`, side: `staged`, path: `a.ts` },
        { repo: `app`, side: `unstaged`, path: `a.ts` },
        { repo: `root`, side: `unstaged`, path: `b.md` },
    ] as const;
    expect(distinctPaths(rows, workspacePath)).toEqual([`app/a.ts`, `b.md`]);
});

it(`names the language most of the changes are written in, over every repository, and none where nothing has a grammar`, () => {
    const at = (...paths: string[]) => paths.map((path) => ({ path }));
    expect(
        commonestLang([
            { staged: at(`README.md`), unstaged: at(`a.ts`) },
            { staged: [], unstaged: at(`b.ts`, `logo.png`) },
        ]),
    ).toBe(`typescript`);
    expect(commonestLang([{ staged: [], unstaged: at(`logo.png`) }])).toBeUndefined();
});
