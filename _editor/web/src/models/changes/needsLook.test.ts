import type { RepoBackup } from "@intentic/sandbox-contract/schemas/git/backup";
import type { RepoChanges } from "@intentic/sandbox-contract/schemas/git/git";
import { type ChangesStanding, LANDED_PATIENCE_MS, notDone, OUTSIDE_PATIENCE_MS, outlasted } from "./needsLook";

const NOW = 10_000_000;
const repo = (fields: Partial<RepoChanges> = {}): RepoChanges => ({ repo: `shop`, branch: `main`, conflicted: [], staged: [], unstaged: [], ...fields });
const standing = (fields: Partial<ChangesStanding>): ChangesStanding => ({
    repos: [],
    originAgents: {},
    landing: [],
    backup: undefined,
    refused: [],
    unread: undefined,
    ...fields,
});
// Whether the panel is offered at NOW, everything having been first seen `ago` before it.
const offered = (fields: Partial<ChangesStanding>, ago = 0): boolean => {
    const entries = notDone(standing(fields));
    const seen = new Map(entries.map(({ key }) => [key, NOW - ago]));
    return entries.some((entry) => outlasted(entry, seen, NOW));
};

const edited = { path: `app.ts`, status: `modified` } as const;
const landed = (landedAt?: number): Partial<ChangesStanding> => ({
    repos: [repo({ unstaged: [edited], origins: { "app.ts": [`a1`] } })],
    originAgents: { a1: { provider: `claude`, ...(landedAt === undefined ? {} : { landedAt }) } },
});

test(`landed work on its way to being saved is not offered, and is once it is stuck`, () => {
    expect(offered(landed(NOW - 20_000))).toBe(false);
    // The land's own time decides, so a page opened on work stuck since yesterday says so at once.
    expect(offered(landed(NOW - LANDED_PATIENCE_MS))).toBe(true);
    // A daemon that does not say when it landed: from when this window first saw it.
    expect(offered(landed(), LANDED_PATIENCE_MS - 1)).toBe(false);
    expect(offered(landed(), LANDED_PATIENCE_MS)).toBe(true);
});

test(`a land that never ends is offered`, () => {
    const landing = [{ id: `a1`, title: `Fix it` }];
    expect(offered({ landing }, 5_000)).toBe(false);
    expect(offered({ landing }, LANDED_PATIENCE_MS)).toBe(true);
});

test(`edits no conversation landed are offered as soon as they are certainly not a land's`, () => {
    const repos = [repo({ unstaged: [edited] })];
    expect(offered({ repos }, OUTSIDE_PATIENCE_MS - 1)).toBe(false);
    expect(offered({ repos }, OUTSIDE_PATIENCE_MS)).toBe(true);
    // Scratch is left out of every save, so it waits on nobody.
    expect(offered({ repos: [repo({ unstaged: [{ path: `build/a.o`, status: `added` }], scratch: [{ path: `build/`, reason: `bulk` }] })] }, 1e6)).toBe(false);
});

test(`what the sandbox cannot clear by itself is offered at once`, () => {
    for (const halted of [{ conflicted: [edited] }, { operation: `merge` }, { error: `not a repository` }, { mainBranch: `main` }] satisfies Partial<RepoChanges>[]) {
        expect(offered({ repos: [repo(halted)] })).toBe(true);
    }
    expect(offered({ refused: [`shop`] })).toBe(true);
});

test(`a refused backup is offered unless an agent is on it; versions waiting to be sent are not`, () => {
    const backup = (fields: Partial<RepoBackup>): Partial<ChangesStanding> => ({
        repos: [repo({ remote: { remote: `origin`, branch: `main`, upstream: `origin/main`, ahead: 2, behind: 0 } })],
        backup: { automatic: true, repos: [{ repo: `shop`, state: `waiting`, ahead: 2, behind: 0, destination: `branch`, ...fields }] },
    });
    const problem = { kind: `hook`, reason: `lint failed`, since: 1, at: 1 } as const;
    expect(offered(backup({}), 1e6)).toBe(false);
    expect(offered(backup({ state: `problem`, problem }))).toBe(true);
    expect(offered(backup({ state: `problem`, problem: { ...problem, fixing: { conversation: `c1`, at: 1 } } }), 1e6)).toBe(false);
});
