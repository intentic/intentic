// How the daemon's "Needs you" rows (GET /system/needs-you) read on the web: each row's words, the tab it leads to, the
// press beside it, and what badges. Which rows there are is the daemon's to say (the contract's models/needs-you/needs-rule.test.ts);
// a daemon from before that answer is read by the same rule here, below.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { insidePath, page } from "@intentic/sandbox-contract/app-routes";
import type { RepoBackup } from "@intentic/sandbox-contract/schemas/git/backup";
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

// "No repository to push this work to" landed on Environment with nothing saying where the fix was, and its reader
// clicked it twice: it points at the Publish row, which says what it needs and links to connecting it.
it(`points the missing repository at the Publish row, not at the page`, async () => {
    const { needs } = await drawn({ kind: `noRemote`, owed: true });
    expect(needs.value.map((item) => [item.message, item.to])).toEqual([[`No repository to push this work to`, settingsAt(`environment`, PUBLISH_ANCHOR)]]);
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

// 2026-11-02: shinobi's disk reached 0 MB free and the only word was Claude Code's own banner. The row says what is left,
// what the sandbox already removed and what holds the most, and carries the clean press.
it(`says what went and what holds the most of a nearly full disk`, async () => {
    const GB = 1_000_000_000;
    const { needs } = await drawn({
        kind: `disk`,
        owed: true,
        pressure: {
            level: `low`,
            freeBytes: 80 * GB,
            totalBytes: 1000 * GB,
            measuredAt: 1,
            reaped: { bytes: 12 * GB, checkouts: 3, at: 1 },
            using: [{ id: `buildOutputs`, bytes: 400 * GB }],
        },
    });
    expect(needs.value[0]).toMatchObject({ to: settingsAt(undefined, `sandbox-storage`), action: `clean`, kind: `needs`, tone: `warning` });
    expect(needs.value[0]?.message).toMatch(
        /^The disk is nearly full: .+ free \(8%\); removed .+ of build output from 3 finished checkouts; Build output in checkouts holds the most \(.+\)$/,
    );
});

// 2026-11-23: e-urzad and prawo left the image for their own repositories. A sandbox that used one is told where its
// install waits, on the Extension tile, rather than finding the tool gone.
it(`points an extension that moved out at the Extension tile's prefilled install`, async () => {
    const { needs } = await drawn({ kind: `movedExtension`, owed: true, reason: `e-Urząd moved to its own repository` });
    expect(needs.value.map((item) => [item.message, item.to])).toEqual([
        [`e-Urząd moved to its own repository: install it from there to keep using it`, insidePath(BOX, page.capabilities(`extension`))],
    ]);
});

// What other sandboxes sent waits on the Messages tab: unread threads counted by thread, and contact requests.
it(`counts unread threads and contact requests, both on the Messages tab`, async () => {
    const { needs } = await drawn({ kind: `unread`, owed: true, count: 2 }, { kind: `contacts`, owed: true, count: 1 });
    expect(needs.value.map((item) => [item.count, item.to, item.message])).toEqual([
        [2, insidePath(BOX, page.messages()), `2 unread message threads`],
        [1, insidePath(BOX, page.messages()), `1 sandbox asks to be a contact`],
    ]);
});

// A computer gone is owed something: what was booked on it waits. Said with what it said as it went, else since when it
// has been away. omen's runners stood still for a full drive that nothing on screen had said was filling.
it(`names each computer that is gone, and each whose CI disk is not kept`, async () => {
    const hour = 3_600_000;
    const drive = { drive: `C:`, freeBytes: 48_000_000_000, totalBytes: 952_000_000_000 };
    const { needs } = await drawn(
        { kind: `away`, owed: true, device: `jurek`, since: Date.now() - 2 * hour, left: { removing: `agent`, reason: `ic uninstall (Remove everything)` } },
        { kind: `away`, owed: true, device: `omen`, since: Date.now() - 20 * hour },
        { kind: `ciDisk`, owed: true, device: `omen`, trouble: { kind: `stopped`, since: Date.now() - 49 * hour, ...drive } },
        { kind: `ciDisk`, owed: true, device: `radarsu-server`, trouble: { kind: `unkept`, since: Date.now(), ...drive, drive: `/` } },
    );
    expect(new Set(needs.value.map((item) => item.to))).toEqual(new Set([insidePath(BOX, page.devices())]));
    const said = needs.value.map((item) => item.message);
    expect(said.slice(0, 2)).toEqual([`jurek was uninstalled 2h ago: ic uninstall (Remove everything)`, `omen has been away, last connected 20h ago`]);
    expect(said[2]).toMatch(/^CI disk upkeep on omen stopped, last report 2d ago, \S+ \S+ free on C:$/u);
    expect(said[3]).toMatch(/^Nothing keeps the CI disk of radarsu-server, /u);
});

// A push that something stopped is work held here alone, already met: one row a repository, leading to the Changes panel
// where its one press is, and naming the repository only when there are several.
it(`says each repository's problem, by name only when there are several`, async () => {
    const stopped = (name: string, kind: `remote-clash` | `unreachable`): NeedsYouRow => {
        const repo: RepoBackup = { repo: name, state: `problem`, ahead: 1, behind: 0, destination: `branch`, problem: { kind, reason: `refused`, since: 1, at: 2 } };
        return { kind: `backup`, owed: true, repo };
    };
    const one = await drawn(stopped(`shop`, `unreachable`));
    expect(one.needs.value.map((item) => [item.message, item.to])).toEqual([
        [`Not backed up: Couldn't reach the remote`, insidePath(BOX, page.workspace(undefined, { query: { panel: `changes` } }))],
    ]);
    queryClient.clear();
    const two = await drawn(stopped(`shop`, `unreachable`), stopped(`site`, `remote-clash`));
    expect(two.needs.value.map((item) => item.message.split(`:`)[0])).toEqual([`shop not backed up`, `site not backed up`]);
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
