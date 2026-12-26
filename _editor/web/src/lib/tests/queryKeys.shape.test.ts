import { partialMatchKey } from "@tanstack/vue-query";

// `of()` and `ofSandbox()` must produce the same key shape, since sandboxQueryPredicate finds a box's entries by
// reading the id off the last position. The scoping rule is mocked to a fixed id so keys can be spelled out in full.
jest.doMock("../../app/storage/activeSandbox", () => ({ sandboxKey: (...parts: unknown[]) => [...parts, `sbx-here`] }));

const { agentReviewPrefixes, AGENTS, APPS, pushedKeys, rpcKey, rpcKeyAt } = await import("../queryKeys");
const { sandboxQueryPredicate } = await import("../../features/sandbox/live/systemEventRouting");

// A wiped or recreated sandbox drops everything this browser remembered about it, or the ledger keeps painting a
// workspace that's gone: every shape of key is found by the box it names, and only by that one.
it("sweeps one sandbox's entries, whichever way their keys were made, and names the active box the same both ways", () => {
    const laptop = sandboxQueryPredicate(`sbx-laptop`);
    const input = { id: `a1` };
    const theirs = [rpcKeyAt(`sbx-laptop`, `agents.diff`, input), AGENTS.ofSandbox(`sbx-laptop`, `a1`, `transcript`)];
    const here = [rpcKey(`agents.diff`, input), AGENTS.of(`a1`, `transcript`)];
    expect([...theirs, ...here].map((queryKey) => laptop({ queryKey }))).toEqual([true, true, false, false]);
    expect([rpcKeyAt(`sbx-here`, `agents.diff`, input), AGENTS.ofSandbox(`sbx-here`, `a1`, `transcript`)]).toEqual(here);
});

// The daemon's tables name cache entries (`settings`, `ports`); a push must reach what an extension files under that name
// and the app's own read of the route the name stands for.
it.each([
    [[`settings`], rpcKey(`settings.get`)],
    [[`git`, `changes`], rpcKey(`git.fileDiff`, { repo: `root` })],
    [[`apps`], APPS.of([`web`, `docs`])],
    [[`apps`], rpcKeyAt(`sbx-laptop`, `workspace.appsList`, { repo: `web` })],
    [[`environment`], [`environment`, `sbx-here`]],
])("a push of %j refreshes %j", (name, key) => {
    expect(pushedKeys(name).some((path) => partialMatchKey(key, [...path]))).toBe(true);
});

// The preview list's key once equalled a pack's one-repo read whenever there was exactly one monorepo, two shapes under
// one entry.
it("never lets the preview list's apps equal a pack's read of one repo", () => {
    expect(APPS.of([`web`])).not.toEqual([`apps`, `web`, `sbx-here`]);
});

// An agent's review is made stale by the workspace's own writes; the transcript, the expensive read, never is.
it("reaches any agent's review in any box, and leaves its transcript alone", () => {
    const reached = (key: readonly unknown[]): boolean => agentReviewPrefixes.some((prefix) => partialMatchKey([...key], [...prefix]));
    expect(reached(rpcKeyAt(`sbx-laptop`, `agents.fileDiff`, { id: `a2`, repo: `root`, path: `src/app.ts` }, `unpersisted`))).toBe(true);
    expect(reached(AGENTS.of(`a1`, `transcript`))).toBe(false);
});
