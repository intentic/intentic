import "@intentic/testing/dom";
import { ref } from "vue";

// Needs jsdom: the stream router's import chain reaches the app's environment read at module eval.

jest.doMock("../../../router", () => ({ router: { push: jest.fn() } }));
jest.doMock("../../../app/analytics", () => ({ track: jest.fn(), replaySessionId: () => undefined, noteTurnCompleted: jest.fn() }));
jest.doMock("../../../client/sandbox/useSandbox", () => {
    return {
        useSandbox: () => ({ activeSandboxId: ref<string | undefined>(undefined), reachable: ref(false) }),
        sandboxKey: (...parts: unknown[]) => [...parts, `sbx-1`],
    };
});
// Every name the app's graph imports from the daemon client, since bun links an ESM import against exactly what
// this factory returns; only the two below are ever called here.
jest.doMock("../../../client/sandbox/sandboxClient", () => ({
    sandboxJson: jest.fn(),
    sandboxRequest: jest.fn(),
    sandboxBlob: jest.fn(),
    sandboxUpload: jest.fn(),
    sandboxError: jest.fn(async () => new Error(`unused`)),
}));

import { queryClient } from "../../../lib/queryPersistence";
import { viewsOnScreen } from "../../../testing/viewsOnScreen";
import { onRefsChanged, onReposChanged } from "../../../workbench/workspace-events/repoEvents";
import { derivedEpochOf, workspaceChangeMark } from "../../../models/workspace/changes/useWorkspaceLive";
import { applySystemEvent } from "./systemEvents";

// These views hold no timer of their own, so this frame is their entire live feed; right views refresh, wrong ones are
// left alone, and a reconnect re-asks everything.

const SANDBOX = `sbx-1`;

// Which query keys were asked to refresh, spied rather than driven through a real cache.
let invalidated: unknown[][];
let invalidateSpy: ReturnType<typeof jest.spyOn>;
beforeEach(() => {
    invalidated = [];
    invalidateSpy = jest.spyOn(queryClient, `invalidateQueries`).mockImplementation(async (filters) => {
        const resolved = typeof filters === `function` ? filters() : filters;
        invalidated.push([...(resolved?.queryKey ?? [])]);
    });
});

// Each pushed name reaches what an extension files under it, then the app's own read of the route it stands for.
it(`refreshes the terminal surfaces when the daemon says a session moved`, () => {
    applySystemEvent({ kind: `runtimeChanged`, domains: [`terminals`] }, SANDBOX);
    expect(invalidated).toEqual([[`terminals`], [`system.terminals`]]);
});

it(`refreshes the panels AND the per-repo apps from one dev-server frame`, () => {
    // Both lists are drawn from the same managed process, so one domain name invalidates both keys.
    applySystemEvent({ kind: `runtimeChanged`, domains: [`panels`] }, SANDBOX);
    expect(invalidated).toEqual([[`panels`], [`panels.list`], [`apps`], [`workspace.appsList`]]);
});

// The Projects dashboard lists every repo, not the open project's, so the narrowed panels list cannot tell it.
it(`hands a new repository set to extensions as well as refreshing the panels`, () => {
    const heard: (readonly string[])[] = [];
    const listening = onReposChanged((repos) => heard.push(repos));
    try {
        applySystemEvent({ kind: `reposChanged`, repos: [`root`, `web`, `cloned`] }, SANDBOX);
    } finally {
        listening.dispose();
    }
    expect(invalidated).toEqual([[`panels.list`], [`git.remoteRepos`]]);
    expect(heard).toEqual([[`root`, `web`, `cloned`]]);
});

// A pairing, a socket opening or closing and a sync key all announce `hosts`; the rosters and the sync state read from
// them are cache entries now, so the frame reaches them the way it reaches every other pushed read.
it(`refreshes a device's roster, the fleet and the sync state from one hosts frame`, () => {
    applySystemEvent({ kind: `runtimeChanged`, domains: [`hosts`] }, SANDBOX);
    expect(invalidated).toEqual([[`capabilities`], [`capabilities.list`], [`hub.state`], [`devices`], [`system.devices`], [`hosts`], [`sync-health`]]);
});

it(`refreshes the browser, phone and runner rosters on their own domains`, () => {
    applySystemEvent({ kind: `runtimeChanged`, domains: [`webext`, `phones`, `runners`] }, SANDBOX);
    expect(invalidated).toEqual([
        [`capabilities`],
        [`capabilities.list`],
        [`hub.state`],
        [`webext`],
        [`phones`],
        // A phone's rules, what waits on them and what it reported move with the phone.
        [`phoneRules.list`],
        [`phoneRules.signals`],
        [`runners`],
    ]);
});

it(`asks nothing of a domain this build does not know`, () => {
    // A daemon newer than the browser. Refreshing what we understand beats discarding the frame.
    applySystemEvent({ kind: `runtimeChanged`, domains: [`something-later`] }, SANDBOX);
    expect(invalidated).toEqual([]);
});

it(`leaves the file-backed views alone: a running thing moving is not a file changing`, () => {
    applySystemEvent({ kind: `runtimeChanged`, domains: [`browsers`, `subagents`] }, SANDBOX);
    expect(invalidated).toEqual([[`browsers`], [`system.browsers`], [`subagents`], [`system.subagents`]]);
});

// Driven through the real cache: what matters is how many reads reach the daemon, and a second invalidation of a key
// already refetching cancels that read and starts another, which the daemon answers both of.
it(`re-asks every runtime-bound view on a new connection, once each`, async () => {
    invalidateSpy.mockRestore();
    // Replaces the polls: a frame missed while the stream was down is never resent, so hello re-asks all.
    const keys = [
        `terminals`,
        `panels`,
        `apps`,
        `ports`,
        `browsers`,
        `subagents`,
        `capabilities`,
        // The paired-machine rosters and the sync state, which dialogs and badges read as cache entries.
        `hosts`,
        `webext`,
        `phones`,
        `runners`,
        `sync-health`,
        `system.terminals`,
        `panels.list`,
        `workspace.appsList`,
        `ports.list`,
        `system.browsers`,
        `system.subagents`,
        `capabilities.list`,
        `system.devices`,
    ].map((key) => [key, SANDBOX]);
    const views = viewsOnScreen(queryClient, keys);
    try {
        applySystemEvent({ kind: `hello`, workspaceId: `ws-a`, routes: [], build: `0.0.0:1`, boot: undefined }, SANDBOX);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(keys.map((key) => [key[0], views.reads(key)])).toEqual(keys.map((key) => [key[0], 1]));
    } finally {
        views.unmount();
    }
});


it(`reannounces every push-only channel after a disconnected gap`, () => {
    const refs = jest.fn();
    const repos = jest.fn();
    const stopRefs = onRefsChanged(refs);
    const stopRepos = onReposChanged(repos);
    const before = derivedEpochOf(`rendered.pdf`);
    const mark = workspaceChangeMark();
    try {
        applySystemEvent({ kind: `hello`, workspaceId: `ws-a`, routes: [], build: `0.0.0:1`, boot: undefined }, SANDBOX);
        expect(refs).toHaveBeenCalledWith([]);
        expect(repos).toHaveBeenCalledWith([]);
        expect(derivedEpochOf(`rendered.pdf`)).toBeGreaterThan(before);
        expect(workspaceChangeMark()).toBe(mark + 1);
    } finally {
        stopRefs.dispose();
        stopRepos.dispose();
    }
});

// The "work only here" warning reads the remotes and the starter site's log on this frame and on nothing else: a remote
// added from a terminal arrives as one too, since the daemon's ref watch covers the repository's config.
it(`re-reads the remotes and the commit log when refs move`, () => {
    applySystemEvent({ kind: `refsChanged`, repos: [`root`] }, SANDBOX);
    expect(invalidated).toContainEqual([`git.remoteRepos`]);
    expect(invalidated).toContainEqual([`git.log`]);
});
