import "@intentic/testing/dom";
import { daemonRebuilt, dropSandboxLocalState, sandboxQueryPredicate, workspaceReplaced } from "./systemEventRouting";

beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
});

// Two guards, two records: what each last saw of a sandbox, and whether this sighting is a change.
it.each([
    { guard: `workspaceReplaced`, changed: workspaceReplaced },
    { guard: `daemonRebuilt`, changed: daemonRebuilt },
])(`$guard reports a change exactly once, per sandbox, and never a first sighting or a reconnect`, ({ changed }) => {
    expect(changed(`sbx-1`, `a`)).toBe(false);
    expect(changed(`sbx-1`, `a`)).toBe(false);
    expect(changed(`sbx-1`, `b`)).toBe(true);
    expect(changed(`sbx-1`, `b`)).toBe(false);
    expect(changed(`sbx-2`, `c`)).toBe(false);
});

it(`keeps a wipe and a rebuild apart, and a daemon too old to name its build from reading as either`, () => {
    workspaceReplaced(`sbx-1`, `ws-a`);
    expect(daemonRebuilt(`sbx-1`, `0.0.0:1000`)).toBe(false);
    expect(daemonRebuilt(`sbx-1`, undefined)).toBe(false);
    expect(daemonRebuilt(`sbx-1`, `0.0.0:2000`)).toBe(true);
});

it(`sweeps every key carrying the sandbox id, the window's own copies too, and nothing else`, () => {
    // windowStore reads sessionStorage first, so a sweep that missed it would restore the swept tabs.
    sessionStorage.setItem(`intentic.workspaceTabs.sbx-1`, `{}`);
    localStorage.setItem(`ui-terminal-meta-sbx-1`, `{}`);
    localStorage.setItem(`intentic.commitMessage.sbx-1`, `wip`);
    localStorage.setItem(`intentic.workspaceTabs.sbx-2`, `{}`);
    localStorage.setItem(`ui-skin`, `silver`);
    dropSandboxLocalState(`sbx-1`);
    expect([Object.keys(sessionStorage), Object.keys(localStorage).toSorted()]).toEqual([[], [`intentic.workspaceTabs.sbx-2`, `ui-skin`]]);
});

// Swept identities would make the next hello read this change as a first-ever contact.
it(`spares the identity records that were just rewritten with the new workspace`, () => {
    workspaceReplaced(`sbx-1`, `ws-b`);
    dropSandboxLocalState(`sbx-1`);
    expect(workspaceReplaced(`sbx-1`, `ws-b`)).toBe(false);
    expect(workspaceReplaced(`sbx-1`, `ws-c`)).toBe(true);
});

describe(`sandboxQueryPredicate`, () => {
    it(`matches only keys ending in that sandbox's id`, () => {
        const matches = sandboxQueryPredicate(`sbx-1`);
        expect(matches({ queryKey: [`workspace`, `tree`, `all`, `sbx-1`] })).toBe(true);
        expect(matches({ queryKey: [`workspace`, `tree`, `all`, `sbx-2`] })).toBe(false);
        // The id is appended by sandboxKey, so an id appearing anywhere else is a different query's data.
        expect(matches({ queryKey: [`sbx-1`, `something`] })).toBe(false);
    });
});
