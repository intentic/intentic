// How the daemon's "Needs you" rows (GET /system/needs-you) read on the web: each row's words, the tab it leads to, the
// press beside it, and what badges. Which rows there are is the daemon's to say (the contract's models/needs-you/needs-rule.test.ts);
// a daemon from before that answer is read by the same rule here, below.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { insidePath, page } from "@intentic/sandbox-contract/app-routes";
import type { NeedsYouRow } from "@intentic/sandbox-contract/schemas/needs-you";
import { effectScope, shallowRef } from "vue";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { PUBLISH_ANCHOR } from "../../../models/sandbox/publishAnchor";
import { UPDATE_ACTION_ANCHOR } from "../../../models/sandbox/updateAnchor";
import { namedSandboxRpc } from "../../../testing/sandboxRpcFake";

// What the daemon answers, by procedure; one with no answer here is a route that fails.
let answers: Record<string, unknown> = {};
let asked: string[] = [];
// allow(editor-module-mock): the list is read through the plain client of the sandbox on screen; only the daemon stands in.
jest.doMock(`../../../client/sandbox/sandboxRpc`, () => ({
    sandboxRpc: namedSandboxRpc(async (procedure) => {
        asked.push(procedure);
        if (!(procedure in answers)) {
            throw new Error(`${procedure} was not expected`);
        }
        return answers[procedure];
    }),
}));
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({
    useSandbox: () => ({ active: shallowRef({ id: `sb1`, hosted: { region: `iad`, warm: true } }), reachable: shallowRef(true) }),
}));
const { queryClient } = await import(`../../../lib/queryPersistence`);
const { setDaemonRoutes } = await import(`../../../client/sandbox/useDaemonRoutes`);
const { useSandboxAttention } = await import(`./sandboxAttention`);

// The sandbox the reader is in, whose settings every row opens.
const BOX = `a1b2c3d4e5f6`;
activeSandboxId.value = BOX;
const settingsAt = (tab?: string, hash?: string): string => insidePath(BOX, page.sandboxSettings(tab, { hash }));

beforeEach(() => {
    queryClient.clear();
    answers = {};
    asked = [];
    setDaemonRoutes([`system.needsYou`]);
});

afterEach(() => {
    Reflect.deleteProperty(globalThis.window, `__INTENTIC_DESKTOP__`);
});

// The list as a surface holds it, inside a scope as a component's setup is, once the daemon answered.
const attention = async () => {
    const list = effectScope().run(() => useSandboxAttention())!;
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    return list;
};
const drawn = async (...rows: NeedsYouRow[]) => {
    answers = { "system.needsYou": { rows } };
    return attention();
};

// The computer that runs this sandbox keeps its backups, so the row opens that computer's Backups. No place outside it yet is
// an offer; anything else is something gone wrong.
it(`opens the computer's backups for what is wrong with them`, async () => {
    const list = await drawn(
        { kind: `hostBackup`, owed: true, device: `studio`, trouble: { kind: `damaged`, since: Date.now() } },
        { kind: `hostBackup`, owed: false, device: `studio`, trouble: { kind: `outsideNone`, since: Date.now() } },
    );
    const to = insidePath(BOX, page.devices({ query: { device: `studio` }, hash: `backups` }));
    expect(list.needs.value.map((item) => [item.to, item.tone])).toEqual([[to, `warning`]]);
    expect(list.notes.value.map((item) => [item.to, item.tone])).toEqual([[to, `info`]]);
    expect(list.needs.value[0]?.message).toContain(`studio`);
});

// Git is the way to a second copy that costs no disk, so what it lacks is sent there from the row.
it(`leads from what git does not have to where it is put there`, async () => {
    const lacking = (...notOnGit: string[]): NeedsYouRow => ({ kind: `hostBackup`, owed: false, device: `studio`, trouble: { kind: `outsideNone`, since: 1 }, notOnGit });
    const list = await drawn(lacking(`my-app`), lacking(`root`, `my-app`));
    expect(list.notes.value.map((item) => item.to)).toEqual([
        insidePath(BOX, page.workspace(undefined, { query: { panel: `changes` } })),
        settingsAt(`environment`, PUBLISH_ANCHOR),
    ]);
});

// Badged with the update's arrow only once taking it is a restart. The switcher's update row clicked five times while
// already on the sandbox's settings, going nowhere: both update notes point at the update card's own button, which the
// switcher scrolls to and focuses once the page is there.
it(`points both update notes at the update's own button rather than at the page`, async () => {
    const offered = await drawn({ kind: `update`, owed: false, staged: false });
    expect(offered.notes.value.map((item) => [item.to, item.badges])).toEqual([[settingsAt(undefined, UPDATE_ACTION_ANCHOR), undefined]]);
    expect(offered.badge.value).toBeUndefined();
    queryClient.clear();
    const both = await drawn({ kind: `update`, owed: true, staged: true, environment: true });
    // It stands for the rebuild an approved environment would have asked for beside it, so it is owed as that was.
    expect(both.needs.value.map(({ to, tone, action }) => ({ to, tone, action }))).toEqual([
        { to: settingsAt(undefined, `sandbox-update-action`), tone: `warning`, action: `update` },
    ]);
    queryClient.clear();
    const staged = await drawn({ kind: `update`, owed: false, staged: true });
    expect(staged.notes.value.map((item) => item.to)).toEqual([settingsAt(undefined, `sandbox-update-action`)]);
    expect(staged.badge.value?.mark).toBe(`arrow-circle-up`);
});

// "Rebuild needed" for an hour, its reader clicking the Environment card's tabs and refresh without finding the rebuild:
// the row points at the rebuild step itself, and carries the press a surface may offer beside it. Where the change can go
// into the running sandbox the card's step is "Apply now", so the row names it with no rebuild press; under way, a note.
it(`points an environment's row at the card's step, with the press beside a rebuild alone`, async () => {
    const step = settingsAt(`environment`, `sandbox-rebuild`);
    const { needs, notes } = await drawn({ kind: `rebuild`, owed: true }, { kind: `apply`, owed: true }, { kind: `building`, owed: false });
    expect(needs.value.map((item) => [item.message, item.to, item.action])).toEqual([
        [`Rebuild needed to finish setting up your new connections`, step, `rebuild`],
        [`Approved environment changes are ready to apply`, step, undefined],
    ]);
    expect(notes.value.map((item) => [item.message, item.to])).toEqual([[`Your sandbox's new environment is building`, step]]);
});

// In a browser tab it would be telling somebody about a sync they cannot start.
it(`says the files have no copy only in an app that could hold one`, async () => {
    expect((await drawn({ kind: `noCopy`, owed: true })).needs.value).toEqual([]);
    globalThis.window.__INTENTIC_DESKTOP__ = { version: `1.0.0`, installId: `i`, update: null };
    queryClient.clear();
    expect((await drawn({ kind: `noCopy`, owed: true })).needs.value.map((item) => item.message)).toEqual([`Its files are only on the cloud machine, no copy on this computer`]);
});

// The head of the daemon's order is what the chip is about, every row in its tooltip.
it(`badges the first row owed and leaves out what it has no words for`, async () => {
    const newer = { kind: `fromTheFuture`, owed: true } as unknown as NeedsYouRow;
    const { needs, badge } = await drawn(newer, { kind: `access`, owed: true, count: 2 }, { kind: `gpu`, owed: true }, { kind: `noAccount`, owed: true });
    expect(needs.value.map((item) => item.icon)).toEqual([`exclamation-triangle`, `sparkles`]);
    expect(badge.value).toEqual({
        mark: `exclamation-circle`,
        tone: `warning`,
        tooltip: `GPU work is paused after your computer reported a GPU reset · No AI account connected, the agent can't run a turn`,
    });
});

// compat(daemon<1.470.0): the daemon has no such answer, so its own reads are judged here by the same rule.
describe(`a daemon that does not judge the list itself`, () => {
    beforeEach(() => setDaemonRoutes([`system.info`, `git.remoteRepos`, `workspace.tree`, `providers.list`]));

    it(`reads its routes instead, and asks for none it does not serve`, async () => {
        answers = {
            "system.info": { updateAvailable: true, latest: `1.470.0` },
            "git.remoteRepos": { repos: [] },
            "workspace.tree": { root: WORKSPACE_ROOT, tree: [{ path: `shop`, name: `shop`, type: `dir` }], hidden: 0, barren: [] },
            "providers.list": { native: [], agents: [], endpoints: [], loops: {} },
        };
        const { needs, notes } = await attention();
        expect(needs.value.map((item) => item.message)).toEqual([`No AI account connected, the agent can't run a turn`, `No repository to push this work to`]);
        expect(notes.value.map((item) => item.message)).toEqual([`A new sandbox version is available`]);
        expect(asked).not.toContain(`system.needsYou`);
        expect(asked).not.toContain(`git.backup`);
    });

    // The commit that builds on the starter site is what makes it somebody's work (made-work.ts).
    it(`stays quiet over a starter site nobody built on`, async () => {
        answers = {
            "git.remoteRepos": { repos: [] },
            "workspace.tree": { root: WORKSPACE_ROOT, tree: [{ path: `site`, name: `site`, type: `dir` }], hidden: 0, barren: [] },
            "git.log": { commits: [{ hash: `a`, subject: `Add starter site` }], hasMore: false },
            "git.changes": { repos: [] },
        };
        expect((await attention()).needs.value).toEqual([]);
    });
});
