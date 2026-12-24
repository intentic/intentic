// jsdom because the subject is which sentence the column prints. The panel used to decide that from "a read is in
// flight", and a workspace being written to (a test run, a build) makes the daemon re-read this list about once a
// second — so a clean tree blinked between its answer and its waiting line for as long as the writes lasted. Only a
// render can tell those two sentences apart.
import "@intentic/testing/dom";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { BackupStatus } from "@intentic/sandbox-contract/schemas/git/backup";
import type { CommitResult, GitChanges } from "@intentic/sandbox-contract/schemas/git/git";
import type { IndexRun, IndexRunHold, IndexRunStart } from "@intentic/sandbox-contract/schemas/git/index-run";
import type { QueueCommit, QueuedCommit, QueueLandingCommit } from "@intentic/sandbox-contract/schemas/git/queued-commit";
import { SANDBOX_ROUTE_NAMES } from "@intentic/sandbox-contract";
import { resetSandboxScope } from "@intentic/extension-api";
import { IconStub } from "@intentic/ui/testing";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick, ref } from "vue";
import { workspaceView } from "../../../app/workspaceScope";
import { queryClient } from "../../../lib/queryPersistence";
import { rpcKey } from "../../../lib/queryKeys";
import { setDaemonRoutes } from "../../../client/sandbox/useDaemonRoutes";
import { router } from "../../../router";
import { signalConnection } from "../../../client/sandbox/useSandbox";
import { registry } from "../../../models/fleet/useAgents-registry";
import { changesKey, COMMIT_RUN, useChanges } from "../../../models/changes/useChanges";
import { useNotifications } from "../../../workbench/notifications/notifications";
import { forgetOperations, operationAt } from "../../../workbench/operations/operations";
import { followedRuns } from "../../../models/changes/indexRuns";
import { commitMessage, nameCommitAfter, namedAfter } from "./commit/commitMessage";
import { startQueuedCommits } from "./commit/queuedCommit";
import * as actualSandboxRpc from "../../../client/sandbox/sandboxRpc";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";

// Every daemon read in the panel's graph goes through the typed client. `git.changes` is handed out a request at a
// time, so a read can be held open while the assertions run; every other procedure throws naming itself, since no
// other read decides anything here.
const held: ((response: GitChanges) => void)[] = [];
const changes = jest.fn(() => new Promise<GitChanges>((resolve) => held.push(resolve)));
// The index moves a FROM chip makes; answered at once, since what matters is which scope each one names.
const stage = jest.fn(() => Promise.resolve({ ok: true as const }));
const unstage = jest.fn(() => Promise.resolve({ ok: true as const }));
const discard = jest.fn(() => Promise.resolve({ ok: true as const }));
const commit = jest.fn((): Promise<CommitResult> => Promise.resolve({ committed: true }));
// A commit is a run (models/changes/indexRuns.ts): the start says what was asked, and the first state read settles it
// with `commit`'s answer, or with `holds`' next hold, the guardrail stopping it before anything was staged.
const holds: IndexRunHold[] = [];
const indexRunStart = jest.fn(
    async ({ repo, op }: IndexRunStart): Promise<IndexRun> => ({ status: `running`, id: `run`, repo, op, phase: `waiting`, command: `git commit`, output: `` }),
);
const indexRunState = jest.fn(async ({ repo }: { repo: string }): Promise<IndexRun> => {
    const settled = { id: `run`, repo, op: `commit` as const, command: `git commit`, output: `` };
    const hold = holds.shift();
    return hold === undefined ? { ...settled, status: `passed`, result: await commit() } : { ...settled, status: `error`, held: hold };
});
// The commits the sandbox holds for a message still being written (git.queuedCommits), as each press leaves them.
let heldCommits: readonly QueuedCommit[] = [];
const queueCommit = jest.fn(async ({ origin, repos }: QueueCommit): Promise<QueuedCommit> => {
    const queued: QueuedCommit = { id: `queued-${heldCommits.length + 1}`, view: {}, origin, repos, queuedAt: 1, state: `waiting` };
    heldCommits = [...heldCommits.filter((one) => one.state !== `waiting`), queued];
    return queued;
});
const queueLandingCommit = jest.fn(async ({ origin }: QueueLandingCommit): Promise<QueuedCommit> => {
    const queued: QueuedCommit = { id: `queued-${heldCommits.length + 1}`, view: {}, origin, repos: [], landing: true, queuedAt: 1, state: `waiting` };
    heldCommits = [...heldCommits.filter((one) => one.state !== `waiting`), queued];
    return queued;
});
const queuedCommits = jest.fn(async () => ({ commits: [...heldCommits] }));
const dropQueuedCommit = jest.fn(async ({ id }: { id: string }) => {
    heldCommits = heldCommits.filter((one) => one.id !== id);
    return { ok: true as const };
});
// Whether the work is backed up: unknown (the read refused) unless a test answers it. Each press on it is handed out.
let backedUp: BackupStatus | undefined;
const backup = jest.fn(() => (backedUp === undefined ? Promise.reject(new Error(`no such route`)) : Promise.resolve(backedUp)));
const backupsAsked: { readonly repo: string | undefined; readonly refuse: (why: string) => void }[] = [];
const backupNow = ({ repo }: { readonly repo?: string }): Promise<never> =>
    new Promise((_, reject) => backupsAsked.push({ repo, refuse: (why) => reject(new Error(why)) }));
// Snapshotted before the mock replaces the module: a namespace is a live binding, so spreading it afterwards would
// spread the stand-in.
const realSandboxRpc = { ...actualSandboxRpc };
jest.doMock("../../../client/sandbox/sandboxRpc", () => ({
    ...realSandboxRpc,
    sandboxRpc: fakeSandboxRpc({ git: { changes, viewChanges: changes, stage, unstage, discard, indexRunStart, indexRunState, queueCommit, queueLandingCommit, queuedCommits, dropQueuedCommit, backup, backupNow } }),
}));

const { default: ReviewPanel } = await import("./ReviewPanel.vue");

let app: App | undefined;
// The panel mounts behind a v-if in the workspace view; leaving the view takes it away while the app stays.
const panelShown = ref(true);

const mount = async (): Promise<HTMLElement> => {
    // Reads are gated on a live daemon, and the read is the whole subject here, so the connection is stood up for
    // real rather than seeding an answer behind the panel's back.
    signalConnection({ kind: `switched`, lastKnownOnline: true });
    const el = document.createElement(`div`);
    document.body.append(el);
    // The queued commit's runner lives above every route (shell/editorRunners.ts), not in the panel: started here in the
    // root's setup, whose app it takes for the reads it makes later.
    app = createApp({
        setup: () => {
            startQueuedCommits();
            return () => (panelShown.value ? h(ReviewPanel) : null);
        },
    });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.directive(`action`, { mounted: (node: HTMLElement, binding) => node.addEventListener(`click`, () => binding.value()) });
    app.use(router);
    app.use(VueQueryPlugin, { queryClient });
    app.use(PrimeVue);
    app.mount(el);
    await nextTick();
    return el;
};

// Lets the query layer's own promise chain run out before the DOM is read.
const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
};

// Settles the oldest held read, then lets the render catch up.
const answer = async (response: GitChanges): Promise<void> => {
    held.shift()?.(response);
    await settle();
};

afterEach(() => {
    app?.unmount();
    app = undefined;
    // What a press or a commit left at sandbox scope (a move over the review, "Committed" for a moment) is the last test's.
    resetSandboxScope();
    document.body.innerHTML = ``;
    queryClient.clear();
    held.length = 0;
    workspaceView.value = {};
    registry.value = [];
    stage.mockClear();
    unstage.mockClear();
    discard.mockClear();
    commit.mockClear();
    indexRunStart.mockClear();
    queueCommit.mockClear();
    queueLandingCommit.mockClear();
    dropQueuedCommit.mockClear();
    heldCommits = [];
    holds.length = 0;
    followedRuns.value = new Map();
    // A lit chip's ask lives at module scope, so one test's click would light the next test's chip.
    nameCommitAfter(undefined);
    commitMessage.value = ``;
    panelShown.value = true;
});

const buttonNamed = (el: HTMLElement, text: string): HTMLButtonElement | undefined =>
    [...el.querySelectorAll<HTMLButtonElement>(`button`)].find((button) => button.textContent?.includes(text));

// One roster entry, cut to what the landing line reads: a conversation's status and what to call it.
const landing = (title: string): AgentSummary => ({
    id: `a1`,
    status: `landing`,
    title,
    provider: `claude`,
    harness: `native`,
    updatedAt: 0,
    attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
});

// The same entry once its work is in the tree, which is when its commit message is written (the daemon's
// agents-registry.ts `messageDrafts`). Mid-land the review parks its rescan, so a chip's staging would never be read back.
const landed = (title: string): AgentSummary => ({ ...landing(title), status: `landed` });

// One line for a commit however it is known: the daemon's word for it (another tab's, or this one's before its run is
// read) and the run this tab follows say it in the same words, once, in the same place; the run adds only its Stop, and
// only once it looks stuck. The press spins for it, so the line never draws a second spinner beside it.
const occurrences = (text: string, part: string): number => text.split(part).length - 1;
const stopButton = (el: HTMLElement): HTMLButtonElement | null => el.querySelector<HTMLButtonElement>(`button[aria-label="Stop"]`);
const followCommit = (ranMs: number): void => {
    followedRuns.value = new Map([[`root`, {
        run: { status: `running`, id: `run`, repo: `root`, op: `commit`, phase: `committing`, command: `git commit`, output: `` },
        since: Date.now() - ranMs,
        lostContact: false,
    }]]);
};

/** The press of its own that takes a queued commit back, beside the button that says Queued. */
const cancelQueued = (el: HTMLElement): HTMLButtonElement | null => el.querySelector<HTMLButtonElement>(`button[aria-label="Cancel the queued commit"]`);

it(`says a commit once, in the same words, whether the daemon or the run it follows is telling`, async () => {
    const el = await mount();
    await answer({
        repos: [{ repo: `root`, branch: `main`, conflicted: [], staged: [{ path: `main.ts`, status: `modified` }], unstaged: [] }],
        committing: [`root`],
    });
    expect(occurrences(el.textContent ?? ``, `Committing in root…`)).toBe(1);
    expect(stopButton(el)).toBeNull();

    // An ordinary commit, a few seconds in: words only, no Stop crowding the bar.
    followCommit(2_000);
    await settle();
    expect(occurrences(el.textContent ?? ``, `Committing in root…`)).toBe(1);
    expect(stopButton(el)).toBeNull();
    const line = [...el.querySelectorAll(`[aria-live]`)].find((node) => node.textContent?.includes(`Committing in root…`));
    expect(line?.querySelector(`svg`)).toBeNull();

    // One that has gone long enough to look stuck offers the way out.
    followCommit(11_000);
    await settle();
    expect(occurrences(el.textContent ?? ``, `Committing in root…`)).toBe(1);
    expect(stopButton(el)).toBeInstanceOf(HTMLButtonElement);

    followedRuns.value = new Map();
    await settle();
    expect(occurrences(el.textContent ?? ``, `Committing in root…`)).toBe(1);
    expect(stopButton(el)).toBeNull();
});

it(`waits only for the first answer, then keeps it while the daemon is asked again`, async () => {
    const el = await mount();
    expect(el.textContent).toContain(`Loading changes…`);

    await answer({ repos: [] });
    expect(el.textContent).toContain(`No uncommitted changes`);
    expect(el.textContent).not.toContain(`Loading changes…`);

    // Exactly what the file watcher does while a build or a test run writes into the workspace (systemEvents).
    void queryClient.invalidateQueries({ queryKey: changesKey() });
    await settle();

    // A read really is in flight — the point is that the answer on screen survives it.
    expect(held).toHaveLength(1);
    expect(el.textContent).toContain(`No uncommitted changes`);
    expect(el.textContent).not.toContain(`Loading changes…`);

    await answer({ repos: [] });
    expect(el.textContent).toContain(`No uncommitted changes`);
});

// The FROM chip a land under way is shown on, named for a screen reader as the line it replaced was worded.
const arriving = (el: HTMLElement, title: string): Element | null => el.querySelector(`[role="status"][aria-label="Landing ${title}…"]`);

// The complaint this answers: press Land on the board, switch here, and read a flat denial that anything is happening
// for as long as the patch takes. The list is deliberately the tree from before the land — the review doesn't rescan
// mid-land — so the one thing it may not do is keep claiming the tree is clean. The land is said on the FROM chip its
// work will wear, so it heads the list from where whose work is here is read.
it(`says what is being carried in instead of denying there is anything`, async () => {
    const el = await mount();
    await answer({ repos: [] });
    expect(el.textContent).toContain(`No uncommitted changes`);

    registry.value = [landing(`Rewrite the parser`)];
    await nextTick();
    expect(arriving(el, `Rewrite the parser`)?.textContent).toContain(`Rewrite the parser`);
    expect(el.textContent).toContain(`From`);
    expect(el.textContent).not.toContain(`No uncommitted changes`);

    // The roster drops the land once the patch is in, but the list is still the tree from before it until the rescan
    // that drop releases answers: claiming a clean tree in between flashed "No uncommitted changes." between the
    // arriving chip and the files it brought.
    registry.value = [];
    await settle();
    expect(held).toHaveLength(1);
    expect(arriving(el, `Rewrite the parser`)).not.toBeNull();
    expect(el.textContent).not.toContain(`No uncommitted changes`);

    // And gets out of the way the moment the tree can speak for itself.
    await answer({ repos: [] });
    expect(arriving(el, `Rewrite the parser`)).toBeNull();
    expect(el.textContent).not.toContain(`From`);
    expect(el.textContent).toContain(`No uncommitted changes`);
});

// The expensive half of the same thing. Opening this panel is itself a read (nothing is ever fresh here), so pressing
// Land and switching straight to the workspace used to scan every repo against a tree the patch was still being
// written into — an answer thrown away, taking the git subprocesses the land was queued on with it.
it(`asks the daemon nothing while a land is applying, and asks once it settles`, async () => {
    registry.value = [landing(`Rewrite the parser`)];
    const el = await mount();
    await settle();

    expect(held).toHaveLength(0);
    expect(arriving(el, `Rewrite the parser`)).not.toBeNull();

    registry.value = [];
    await settle();
    expect(held).toHaveLength(1);
});

// The bug this closed: with a session's chip lit and the owner's own file staged, Commit records the whole index (git
// has no other commit), but the filter hid the owner's staged row, so the commit took a file nobody could see. Staged
// is what Commit records, so the filter never narrows it.
it(`keeps every staged file on screen under a session's filter, since Commit records them all`, async () => {
    const el = await mount();
    await answer({
        repos: [
            {
                repo: `root`,
                branch: `main`,
                conflicted: [],
                staged: [{ path: `mine.ts`, status: `modified` }],
                unstaged: [
                    { path: `agent.ts`, status: `modified` },
                    { path: `also-mine.ts`, status: `modified` },
                ],
                origins: { "agent.ts": [`a1`] },
            },
        ],
        originAgents: { a1: { title: `Fix sandbox turn cleanup`, provider: `claude` } },
    });
    expect(el.textContent).toContain(`also-mine.ts`);

    [...el.querySelectorAll<HTMLButtonElement>(`button`)].find((button) => button.textContent?.includes(`Fix sandbox turn cleanup`))?.click();
    await settle();

    // The filter hides the owner's unstaged edit, and leaves the staged one Commit would take.
    expect(el.textContent).not.toContain(`also-mine.ts`);
    expect(el.textContent).toContain(`agent.ts`);
    expect(el.textContent).toContain(`mine.ts`);
});

// The complaint this answers: a lit chip only filtered the list, while Commit quietly staged that session's files and
// committed them, files the list still drew under Unstaged. With anything else staged, the chip named the commit after
// the session and the commit took none of its files. A chip is now the "+" on its session's work.
it(`stages a session's work when its chip is lit, and unstages it when the chip is cleared`, async () => {
    const el = await mount();
    const unstagedTree = (staged: boolean): GitChanges => ({
        repos: [
            {
                repo: `root`,
                branch: `main`,
                conflicted: [],
                staged: staged ? [{ path: `agent.ts`, status: `modified` }] : [],
                unstaged: [...(staged ? [] : [{ path: `agent.ts`, status: `modified` as const }]), { path: `mine.ts`, status: `modified` }],
                origins: { "agent.ts": [`a1`] },
            },
        ],
        originAgents: { a1: { title: `Fix sandbox turn cleanup`, provider: `claude` } },
    });
    await answer(unstagedTree(false));
    // Nothing staged and no chip lit: the one-move stage-and-commit, over a list with every file on screen.
    expect(buttonNamed(el, `Commit all`)).toBeInstanceOf(HTMLButtonElement);

    buttonNamed(el, `Fix sandbox turn cleanup`)?.click();
    await settle();
    expect(stage).toHaveBeenCalledWith({ repo: `root`, chip: `a1` }, { context: { gitView: {} } });
    expect(unstage).not.toHaveBeenCalled();
    // Under a lit chip Commit records the index, never a stage-first over rows the filter hides, and says so before the
    // rescan does: it used to stand greyed out on its old face until a scan of every repository came back.
    expect(buttonNamed(el, `Commit all`)).toBeUndefined();
    expect(buttonNamed(el, `Commit`)?.textContent?.replace(/\s+/g, ` `).trim()).toBe(`Commit 1`);

    await answer(unstagedTree(true));
    expect(buttonNamed(el, `Commit all`)).toBeUndefined();
    // The staged count rides on the press itself; there's no "N staged" readout beside it any more.
    expect(buttonNamed(el, `Commit`)?.textContent?.replace(/\s+/g, ` `).trim()).toBe(`Commit 1`);
    expect(el.textContent).not.toMatch(/\d+ staged/);
    buttonNamed(el, `Fix sandbox turn cleanup`)?.click();
    await settle();
    // Cleared by name, not by scope: the daemon writes back what that chip replaced and nothing else, so a file the
    // owner staged by hand before lighting it stays staged (chip-staging.integration.test.ts asserts git's side).
    expect(unstage).toHaveBeenCalledWith({ repo: `root`, chip: `a1` }, { context: { gitView: {} } });
    expect(stage).toHaveBeenCalledTimes(1);
});

const TITLE = `Fix sandbox turn cleanup`;
const agentTree = (staged: boolean): GitChanges => ({
    repos: [
        {
            repo: `root`,
            branch: `main`,
            conflicted: [],
            staged: staged ? [{ path: `agent.ts`, status: `modified` }] : [],
            unstaged: staged ? [] : [{ path: `agent.ts`, status: `modified` }],
            origins: { "agent.ts": [`a1`] },
        },
    ],
    originAgents: { a1: { title: TITLE, provider: `claude` } },
});

// From Land to the commit the owner presses the chip and then Commit, and used to wait between the two: 1 to 7 s of the
// presses of 2026-12-22, for git to stage the files and for a scan of every repository to say it had.
it(`takes a Commit pressed while the chip's files are still being staged, and sends it once they are`, async () => {
    const el = await mount();
    await answer(agentTree(false));
    commitMessage.value = `fix: turn cleanup`;
    await settle();
    let staged!: () => void;
    stage.mockImplementationOnce(() => new Promise((resolve) => (staged = () => resolve({ ok: true as const }))));
    chip(TITLE)?.click();
    await settle();
    // A read asked before the press answers in the middle of it, with the index as it was.
    void queryClient.invalidateQueries({ queryKey: changesKey() });
    await settle();
    await answer(agentTree(false));
    const press = buttonNamed(el, `Commit 1`);
    expect(press?.disabled).toBe(false);
    press?.click();
    await settle();
    expect(indexRunStart).not.toHaveBeenCalled();

    staged();
    await settle();
    await settle();
    expect(indexRunStart).toHaveBeenCalledWith({ repo: `root`, op: `commit`, message: `fix: turn cleanup` });
});

it(`commits nothing when git refused to stage the chip's files, and shows them unstaged again beside the reason`, async () => {
    const el = await mount();
    await answer(agentTree(false));
    commitMessage.value = `fix: turn cleanup`;
    await settle();
    let refuse!: (error: Error) => void;
    stage.mockImplementationOnce(() => new Promise((_, reject) => (refuse = reject)));
    chip(TITLE)?.click();
    await settle();
    buttonNamed(el, `Commit 1`)?.click();
    await settle();
    refuse(new Error(`index.lock exists`));
    await settle();
    await settle();
    expect(indexRunStart).not.toHaveBeenCalled();
    expect(el.textContent).toContain(`index.lock exists`);
    expect(el.textContent).not.toContain(`Nothing to commit.`);
    expect(buttonNamed(el, `Commit 1`)).toBeUndefined();
    expect(commitMessage.value).toBe(`fix: turn cleanup`);
});

const buttons = (): HTMLButtonElement[] => [...document.body.querySelectorAll<HTMLButtonElement>(`button`)];
const chip = (text: string): HTMLButtonElement | undefined =>
    buttons().find((button) => button.getAttribute(`aria-pressed`) !== null && (button.textContent ?? ``).toLowerCase().includes(text.toLowerCase()));

// The dashed chip of a land under way was a picture of a chip: the owner had already chosen it and could only wait for it
// to become one (2026-12-22, asked for in those words: let a press on it schedule the staging).
describe(`a chip pressed while its work is still landing`, () => {
    const MINE = { path: `mine.ts`, status: `modified` } as const;
    const mineOnly: GitChanges = { repos: [{ repo: `root`, branch: `main`, conflicted: [], staged: [], unstaged: [MINE] }] };
    const withMine = (tree: GitChanges): GitChanges => ({ ...tree, repos: tree.repos.map((repo) => ({ ...repo, unstaged: [...repo.unstaged, MINE] })) });
    const lit = (title: string): string | null | undefined => chip(title)?.getAttribute(`aria-pressed`);

    it(`stages its files once they are listed, and lights the chip`, async () => {
        const el = await mount();
        await answer(mineOnly);
        registry.value = [landing(TITLE)];
        await settle();
        expect(lit(TITLE)).toBe(`false`);
        // Everything in the tree is not what was chosen, so the press that takes everything steps aside.
        expect(buttonNamed(el, `Commit all`)).toBeInstanceOf(HTMLButtonElement);
        chip(TITLE)?.click();
        await settle();
        expect(lit(TITLE)).toBe(`true`);
        expect(buttonNamed(el, `Commit all`)).toBeUndefined();
        expect(el.textContent).toContain(`mine.ts`);

        registry.value = [landed(TITLE)];
        await settle();
        expect(stage).not.toHaveBeenCalled();
        await answer(withMine(agentTree(false)));
        await settle();
        expect(stage).toHaveBeenCalledTimes(1);
        expect(stage).toHaveBeenCalledWith({ repo: `root`, chip: `a1` }, { context: { gitView: {} } });
        expect(lit(TITLE)).toBe(`true`);
        expect(el.textContent).not.toContain(`mine.ts`);
        expect(buttonNamed(el, `Commit`)?.textContent?.replace(/\s+/g, ` `).trim()).toBe(`Commit 1`);
    });

    it(`waits with a chip that already has files, so what is still landing is staged with them`, async () => {
        await mount();
        await answer(agentTree(false));
        registry.value = [landing(TITLE)];
        await settle();
        chip(TITLE)?.click();
        await settle();
        expect(lit(TITLE)).toBe(`true`);
        expect(stage).not.toHaveBeenCalled();
        registry.value = [landed(TITLE)];
        await settle();
        await answer(agentTree(false));
        await settle();
        expect(stage).toHaveBeenCalledTimes(1);
    });

    it(`is taken back by a second press, and lets go of a land that brought nothing`, async () => {
        await mount();
        await answer(mineOnly);
        registry.value = [landing(TITLE)];
        await settle();
        chip(TITLE)?.click();
        await settle();
        chip(TITLE)?.click();
        await settle();
        expect(lit(TITLE)).toBe(`false`);
        chip(TITLE)?.click();
        registry.value = [landed(TITLE)];
        await settle();
        await answer(mineOnly);
        expect(chip(TITLE)).toBeUndefined();
        // Files of that session's turning up later are not the ones that were asked for.
        void queryClient.invalidateQueries({ queryKey: changesKey() });
        await settle();
        await answer(agentTree(false));
        await settle();
        expect(stage).not.toHaveBeenCalled();
    });

    it(`gives way to another chip pressed meanwhile`, async () => {
        await mount();
        await answer(mineOnly);
        registry.value = [landing(TITLE)];
        await settle();
        chip(TITLE)?.click();
        await settle();
        chip(`You`)?.click();
        await settle();
        expect(lit(TITLE)).toBe(`false`);
        registry.value = [landed(TITLE)];
        await settle();
        await answer(withMine(agentTree(false)));
        await settle();
        expect(stage).toHaveBeenCalledTimes(1);
        expect(stage).toHaveBeenCalledWith({ repo: `root`, chip: `yours` }, { context: { gitView: {} } });
    });

    it(`keeps waiting, chip and all, while another session's land holds back the read of its files`, async () => {
        await mount();
        await answer(mineOnly);
        const other = { ...landing(`Rewrite the parser`), id: `a2` };
        registry.value = [landing(TITLE), other];
        await settle();
        chip(TITLE)?.click();
        registry.value = [landed(TITLE), other];
        await settle();
        expect(lit(TITLE)).toBe(`true`);
        registry.value = [landed(TITLE), { ...other, status: `landed` }];
        await settle();
        await answer(agentTree(false));
        await settle();
        expect(stage).toHaveBeenCalledWith({ repo: `root`, chip: `a1` }, { context: { gitView: {} } });
    });

    it(`lights the chip in a panel opened again after its files came in`, async () => {
        await mount();
        await answer(mineOnly);
        registry.value = [landing(TITLE)];
        await settle();
        chip(TITLE)?.click();
        panelShown.value = false;
        await settle();
        registry.value = [landed(TITLE)];
        await settle();
        panelShown.value = true;
        await settle();
        await answer(agentTree(false));
        await settle();
        expect(stage).toHaveBeenCalledTimes(1);
        expect(lit(TITLE)).toBe(`true`);
    });

    it(`takes over only once the lit chip's commit is done, so that ending clears none of it`, async () => {
        const el = await mount();
        const both = (staged: boolean): GitChanges => {
            const [root] = agentTree(false).repos;
            const theirs = { path: `parser.ts`, status: `modified` } as const;
            return {
                repos: [{ ...root!, staged: staged ? [theirs] : [], unstaged: [...root!.unstaged, ...(staged ? [] : [theirs])], origins: { ...root!.origins, "parser.ts": [`a2`] } }],
                originAgents: { a1: { title: TITLE, provider: `claude` }, a2: { title: `Rewrite the parser`, provider: `claude` } },
            };
        };
        await answer(both(false));
        chip(`Rewrite the parser`)?.click();
        await settle();
        await answer(both(true));
        commitMessage.value = `feat: parser`;
        await settle();
        let done!: () => void;
        commit.mockImplementationOnce(() => new Promise((resolve) => (done = () => resolve({ committed: true, changes: agentTree(false).repos[0] }))));
        buttonNamed(el, `Commit 1`)?.click();
        await settle();
        registry.value = [landing(TITLE)];
        await settle();
        chip(TITLE)?.click();
        registry.value = [landed(TITLE)];
        await settle();
        await answer(both(true));
        await settle();
        expect(stage).toHaveBeenCalledTimes(1);
        done();
        await settle();
        await settle();
        expect(stage).toHaveBeenLastCalledWith({ repo: `root`, chip: `a1` }, { context: { gitView: {} } });
        expect(namedAfter.value).toBe(`a1`);
    });
});

// The other half of the same walk away: Land, the chip and Commit pressed one after another, the sandbox doing the rest.
describe(`a Commit pressed while the chip's work is still landing`, () => {
    const press = (el: HTMLElement): HTMLButtonElement | undefined => buttonNamed(el, `Commit`) ?? buttonNamed(el, `Queued`);
    const scheduled = async (): Promise<HTMLElement> => {
        const el = await mount();
        await answer({ repos: [{ repo: `root`, branch: `main`, conflicted: [], staged: [], unstaged: [{ path: `mine.ts`, status: `modified` }] }] });
        registry.value = [landing(TITLE)];
        await settle();
        chip(TITLE)?.click();
        await settle();
        return el;
    };

    it(`is taken by the sandbox, and the chip lights once its files are here while the commit waits on`, async () => {
        const el = await scheduled();
        expect(press(el)?.disabled).toBe(false);
        press(el)?.click();
        await settle();
        expect(queueLandingCommit).toHaveBeenCalledWith({ origin: `a1` }, { context: { gitView: {} } });
        expect(buttonNamed(el, `Queued`)).toBeInstanceOf(HTMLButtonElement);
        // Said in the empty box, where the message will come.
        expect(el.querySelector(`textarea`)?.placeholder).toBe(`Commits as soon as the work lands`);

        // Landed and staged by the sandbox, its message still being written: the chip is lit, and nothing is taken back.
        heldCommits = heldCommits.map(({ landing: _in, ...one }) => ({ ...one, repos: [`root`] }));
        queryClient.setQueryData(rpcKey(`git.queuedCommits`), heldCommits);
        registry.value = [{ ...landed(TITLE), landedMessageDraft: { startedAt: Date.now(), steps: [] } }];
        await settle();
        await answer(agentTree(true));
        await settle();
        expect(namedAfter.value).toBe(`a1`);
        expect(buttonNamed(el, `Queued`)?.textContent).toContain(`1`);
        expect(el.textContent).toContain(`Commits as soon as the message is written`);
        expect(dropQueuedCommit).not.toHaveBeenCalled();
        expect(indexRunStart).not.toHaveBeenCalled();
    });

    it(`goes with the reader's own message, and is taken back when that is edited`, async () => {
        const el = await scheduled();
        commitMessage.value = `feat: mine`;
        await settle();
        press(el)?.click();
        await settle();
        expect(queueLandingCommit).toHaveBeenCalledWith({ origin: `a1`, message: `feat: mine` }, { context: { gitView: {} } });
        expect(dropQueuedCommit).not.toHaveBeenCalled();
        commitMessage.value = `feat: mine, reworded`;
        await settle();
        expect(dropQueuedCommit).toHaveBeenCalledWith({ id: `queued-1` });
    });

    it(`goes with its chip when the chip is let go of`, async () => {
        const el = await scheduled();
        press(el)?.click();
        await settle();
        chip(TITLE)?.click();
        await settle();
        expect(dropQueuedCommit).toHaveBeenCalledWith({ id: `queued-1` });
        expect(buttonNamed(el, `Queued`)).toBeUndefined();
    });

    it(`says so when the land was refused`, async () => {
        const el = await scheduled();
        press(el)?.click();
        await settle();
        queryClient.setQueryData(rpcKey(`git.queuedCommits`), [{ ...heldCommits[0]!, state: `withdrawn`, why: `not-landed`, settledAt: 2 }]);
        await settle();
        expect(el.textContent).toContain(`The work didn't land, so nothing was committed.`);
    });

    // A clean tree had no Commit at all until the files were in, so the press that follows Land met nothing.
    it(`is there to press in a clean tree from the start of the land, and takes the only session on its way in`, async () => {
        const el = await mount();
        await answer({ repos: [{ repo: `root`, branch: `main`, conflicted: [], staged: [], unstaged: [] }] });
        expect(press(el)).toBeUndefined();
        registry.value = [landing(TITLE)];
        await settle();
        expect(press(el)?.disabled).toBe(false);
        press(el)?.click();
        await settle();
        expect(queueLandingCommit).toHaveBeenCalledWith({ origin: `a1` }, { context: { gitView: {} } });
        expect(buttonNamed(el, `Queued`)?.disabled).toBe(true);
        expect(chip(TITLE)?.getAttribute(`aria-pressed`)).toBe(`true`);
    });

    it(`leaves the choice to the reader where two sessions are landing in a clean tree`, async () => {
        const el = await mount();
        await answer({ repos: [{ repo: `root`, branch: `main`, conflicted: [], staged: [], unstaged: [] }] });
        registry.value = [landing(TITLE), { ...landing(`Rewrite the parser`), id: `a2` }];
        await settle();
        expect(press(el)?.disabled).toBe(true);
    });

    // compat(daemon<1.469.0): the git.queueLandingCommit route
    it(`waits for the land in a sandbox that does not offer it`, async () => {
        setDaemonRoutes(SANDBOX_ROUTE_NAMES.filter((name) => name !== `git.queueLandingCommit`));
        try {
            const el = await scheduled();
            expect(press(el)?.disabled).toBe(true);
        } finally {
            setDaemonRoutes(undefined);
        }
    });
});

// Switching chips swaps one for the other in one move per repo, the clear first, and each by the chip's own name.
it(`moving from one chip to another clears the first by name before lighting the second`, async () => {
    await mount();
    await answer({
        repos: [
            {
                repo: `root`,
                branch: `main`,
                conflicted: [],
                staged: [{ path: `mine.ts`, status: `modified` }],
                unstaged: [
                    { path: `agent.ts`, status: `modified` },
                    { path: `also-mine.ts`, status: `modified` },
                ],
                origins: { "agent.ts": [`a1`] },
            },
        ],
        originAgents: { a1: { title: TITLE, provider: `claude` } },
    });
    chip(`You`)?.click();
    await settle();
    expect(stage).toHaveBeenLastCalledWith({ repo: `root`, chip: `yours` }, { context: { gitView: {} } });
    chip(TITLE)?.click();
    await settle();
    expect(unstage).toHaveBeenCalledWith({ repo: `root`, chip: `yours` }, { context: { gitView: {} } });
    expect(stage).toHaveBeenLastCalledWith({ repo: `root`, chip: `a1` }, { context: { gitView: {} } });
    expect(unstage.mock.invocationCallOrder[0]).toBeLessThan(stage.mock.invocationCallOrder[1]!);
    // No scope that would sweep the owner's hand-staged mine.ts out with the chip's own staging.
    expect(unstage).not.toHaveBeenCalledWith(expect.objectContaining({ scope: expect.anything() }));
});

// The owner renamed the agent's util.ts to helpers.ts and kept working in it. The row is the agent's (it came from a
// landed path), so the count, the question and the scope the daemon resolves all say so, and the question names
// helpers.ts as the file that leaves the disk.
it(`a repo discard under an agent's chip names every file its scope takes, a rename's new leg among those deleted`, async () => {
    await mount();
    await answer({
        repos: [
            {
                repo: `root`,
                branch: `main`,
                conflicted: [],
                staged: [
                    { path: `helpers.ts`, from: `util.ts`, status: `renamed` },
                    { path: `other.ts`, status: `modified` },
                ],
                unstaged: [{ path: `mine.ts`, status: `modified` }],
                origins: { "util.ts": [`a1`], "other.ts": [`a1`] },
            },
        ],
        originAgents: { a1: { title: TITLE, provider: `claude` } },
    });
    expect(chip(`You`)?.textContent?.replace(/\s+/g, ` `).trim()).toBe(`you1`);
    expect(chip(TITLE)?.textContent).toContain(`2`);

    chip(TITLE)?.click();
    await settle();
    buttons()
        .find((button) => button.getAttribute(`aria-label`) === `Discard all changes in this repo`)
        ?.click();
    await settle();

    const text = document.body.textContent ?? ``;
    // helpers.ts, util.ts and other.ts: what `{ origin: "a1" }` resolves to daemon-side.
    expect(text).toContain(`Discard 3 files from ${TITLE} in root?`);
    expect(text).toContain(`2 files return to their last committed state.`);
    expect(text).toMatch(/1 untracked file[^]*helpers\.ts/);
    expect(text).not.toContain(`mine.ts`);

    buttons()
        .find((button) => button.textContent?.trim() === `Discard`)
        ?.click();
    await settle();
    expect(discard).toHaveBeenCalledWith({ repo: `root`, scope: { origin: `a1` } }, { context: { gitView: {} } });
});

// The chip row used to be drawn only while an agent had files, so a lit "You" outlived its own chip once the last
// agent's work left the tree, and held "Commit all" off until the panel was remounted.
it(`a lit You chip stays on screen after the last agent's work leaves, so clearing it brings Commit all back`, async () => {
    const el = await mount();
    await answer({
        repos: [
            {
                repo: `root`,
                branch: `main`,
                conflicted: [],
                staged: [],
                unstaged: [
                    { path: `agent.ts`, status: `modified` },
                    { path: `mine.ts`, status: `modified` },
                ],
                origins: { "agent.ts": [`a1`] },
            },
        ],
        originAgents: { a1: { title: TITLE, provider: `claude` } },
    });
    chip(`You`)?.click();
    await settle();
    await answer({ repos: [{ repo: `root`, branch: `main`, conflicted: [], staged: [], unstaged: [{ path: `mine.ts`, status: `modified` }] }] });

    expect(chip(`You`)?.getAttribute(`aria-pressed`)).toBe(`true`);
    expect(buttonNamed(el, `Commit all`)).toBeUndefined();
    chip(`You`)?.click();
    await settle();
    expect(unstage).toHaveBeenCalledWith({ repo: `root`, chip: `yours` }, { context: { gitView: {} } });
    // The press says what it records once the rescan after the unstage does.
    await answer({ repos: [{ repo: `root`, branch: `main`, conflicted: [], staged: [], unstaged: [{ path: `mine.ts`, status: `modified` }] }] });
    expect(buttonNamed(el, `Commit all`)).toBeInstanceOf(HTMLButtonElement);
});

// "Commit all" that records nothing (the daemon's own answer, here with scratch beside a change that moved away in the
// meantime); the message the owner typed stays. Scratch alone no longer offers the press at all: it is not counted.
it(`keeps the typed message and says so when a commit recorded nothing`, async () => {
    const el = await mount();
    const scratchOnly = {
        repo: `root`,
        branch: `main`,
        conflicted: [],
        staged: [],
        unstaged: [{ path: `debug.log`, status: `added` as const }],
        scratch: [{ path: `debug.log`, reason: `byproduct` as const }],
    };
    const standing = { ...scratchOnly, unstaged: [...scratchOnly.unstaged, { path: `main.ts`, status: `modified` as const }] };
    await answer({ repos: [standing] });
    commitMessage.value = `chore: keep this`;
    await settle();
    // As the daemon answers it: nothing recorded, and the repo's rows as they still stand.
    commit.mockResolvedValueOnce({ committed: false, changes: standing });
    buttonNamed(el, `Commit all`)?.click();
    await settle();
    expect(indexRunStart).toHaveBeenCalledWith({ repo: `root`, op: `commit`, message: `chore: keep this`, target: {} });
    expect(commitMessage.value).toBe(`chore: keep this`);
    expect(el.textContent).toContain(`Nothing to commit.`);
});

// The 53k-file report: Commit all over a dependency tree swept it into history. The run now stops before staging and the
// panel asks, naming the folders; only the owner's yes starts it again, past the guardrail.
it(`asks before a commit-all that would take thousands of files, and goes ahead only on a yes`, async () => {
    const el = await mount();
    await answer({ repos: [{ repo: `root`, branch: `main`, conflicted: [], staged: [], unstaged: [{ path: `main.py`, status: `added` }] }] });
    commitMessage.value = `feat: everything`;
    await settle();
    holds.push({ files: 53_000, dirs: [{ dir: `venv`, files: 52_990 }, { dir: ``, files: 10 }] });
    buttonNamed(el, `Commit all`)?.click();
    await settle();
    await settle();
    const asked = document.body.textContent ?? ``;
    expect(asked).toContain(`Commit 53,000 files?`);
    expect(asked).toContain(`venv/`);
    expect(asked).toContain(`(top level)`);
    expect(commit).not.toHaveBeenCalled();
    buttons().find((button) => button.textContent?.trim() === `Commit anyway`)?.click();
    await settle();
    await settle();
    expect(indexRunStart).toHaveBeenLastCalledWith({ repo: `root`, op: `commit`, message: `feat: everything`, target: {}, confirmed: true });
    expect(commit).toHaveBeenCalledTimes(1);
});

// sunny-anchor (10-17): the press changed size all through a commit, its count following the review as each repo's
// commit landed. The press reads its face off the commit's own record while it runs, so it says what it said when it
// was pressed, however the review moves under it.
it(`keeps the press as it was pressed while the commit runs, however the review moves under it`, async () => {
    const el = await mount();
    const tree = (staged: number): GitChanges => ({
        repos: [
            {
                repo: `root`,
                branch: `main`,
                conflicted: [],
                staged: Array.from({ length: staged }, (_, index) => ({ path: `f${index}.ts`, status: `modified` as const })),
                unstaged: [{ path: `left.ts`, status: `modified` }],
            },
        ],
    });
    await answer(tree(2));
    commitMessage.value = `fix: both`;
    await settle();
    let finish!: () => void;
    commit.mockImplementationOnce(
        () =>
            new Promise<CommitResult>((resolve) => {
                // As the daemon answers it: the repo's rows as they stand after the commit.
                finish = () => resolve({ committed: true, changes: tree(1).repos[0] });
            }),
    );
    const face = (): string | undefined => buttonNamed(el, `Commit`)?.textContent?.replace(/\s+/g, ` `).trim();
    expect(face()).toBe(`Commit 2`);
    buttonNamed(el, `Commit`)?.click();
    await settle();

    expect(face()).toBe(`Committing 2`);

    queryClient.setQueryData(changesKey(), tree(1));
    await settle();
    expect(face()).toBe(`Committing 2`);

    finish();
    await settle();
    await settle();
    expect(face()).toBe(`Committed`);
    // Said until there is another commit to make.
    commitMessage.value = `fix: the other`;
    await settle();
    expect(face()).toBe(`Commit 1`);
});

// kind-aspen-604 (10-11): a reader who looks away and comes back must still be told the work runs. The commit's record is
// the changes model's, not the panel's: a panel opened again mid-commit draws the press as it was pressed, and its line.
it(`draws a commit still running in a panel opened again, as it was pressed`, async () => {
    const tree = (staged: number): GitChanges => ({
        repos: [
            {
                repo: `root`,
                branch: `main`,
                conflicted: [],
                staged: Array.from({ length: staged }, (_, index) => ({ path: `f${index}.ts`, status: `modified` as const })),
                unstaged: [{ path: `left.ts`, status: `modified` }],
            },
        ],
    });
    const face = (el: HTMLElement): string | undefined => buttonNamed(el, `Commit`)?.textContent?.replace(/\s+/g, ` `).trim();
    const first = await mount();
    await answer(tree(2));
    commitMessage.value = `fix: both`;
    await settle();
    let finish!: () => void;
    commit.mockImplementationOnce(
        () =>
            new Promise<CommitResult>((resolve) => {
                finish = () => resolve({ committed: true, changes: tree(1).repos[0] });
            }),
    );
    buttonNamed(first, `Commit`)?.click();
    await settle();
    // The bar's one line, ahead of the press: where the run is.
    const said = (el: HTMLElement): string | undefined => el.textContent?.match(/^[^…]*…/)?.[0];
    expect(said(first)).toBe(`Waiting for root to be free…`);

    app?.unmount();
    document.body.innerHTML = ``;
    queryClient.setQueryData(changesKey(), tree(1));
    const again = await mount();
    await settle();
    expect(face(again)).toBe(`Committing 2`);
    expect(said(again)).toBe(`Waiting for root to be free…`);

    finish();
    await settle();
    await settle();
    expect(face(again)).toBe(`Committed`);
});

// The press is a run in the operations ledger, like every press whose work outlives a glance. A second press while one
// runs is refused there: as a module record, the second one's ending cleared the first one's while it still ran.
it(`files a commit as a ledger run, refuses a second while it runs, and puts it away once it ends`, async () => {
    const tree = (staged: number): GitChanges => ({
        repos: [
            {
                repo: `root`,
                branch: `main`,
                conflicted: [],
                staged: Array.from({ length: staged }, (_, index) => ({ path: `f${index}.ts`, status: `modified` as const })),
                unstaged: [],
            },
        ],
    });
    const el = await mount();
    await answer(tree(2));
    commitMessage.value = `fix: both`;
    await settle();
    let finish!: () => void;
    commit.mockImplementationOnce(
        () =>
            new Promise<CommitResult>((resolve) => {
                finish = () => resolve({ committed: true, changes: tree(0).repos[0] });
            }),
    );
    buttonNamed(el, `Commit`)?.click();
    await settle();
    expect(operationAt(COMMIT_RUN)?.state).toBe(`running`);
    expect(useChanges().press.value?.face.count).toBe(2);

    expect(await useChanges().commitRepos([{ repo: `root` }], `again`, false, { label: `Commit`, count: 9 })).toBe(false);
    expect(useChanges().press.value?.face.count).toBe(2);
    expect(useChanges().committing.value).toEqual([`root`]);

    finish();
    await settle();
    await settle();
    expect(operationAt(COMMIT_RUN)).toBeUndefined();
    expect(useChanges().press.value).toBeUndefined();
});

// The box stays editable through a stage-first commit over a large tree, so the reader starts the next message. The panel
// used to clear the box after its own await, whatever it held by then, and not at all once it had closed.
describe(`the message a commit clears`, () => {
    const tree = (staged: number): GitChanges => ({
        repos: [
            {
                repo: `root`,
                branch: `main`,
                conflicted: [],
                staged: Array.from({ length: staged }, (_, index) => ({ path: `f${index}.ts`, status: `modified` as const })),
                unstaged: [],
            },
        ],
    });
    const pressHeld = async (): Promise<() => void> => {
        const el = await mount();
        await answer(tree(2));
        commitMessage.value = `fix: both`;
        await settle();
        let finish!: () => void;
        commit.mockImplementationOnce(
            () =>
                new Promise<CommitResult>((resolve) => {
                    finish = () => resolve({ committed: true, changes: tree(0).repos[0] });
                }),
        );
        buttonNamed(el, `Commit`)?.click();
        await settle();
        return finish;
    };

    it(`keeps a message typed while the commit ran: it is the next commit's`, async () => {
        const finish = await pressHeld();
        commitMessage.value = `feat: the next one`;
        finish();
        await settle();
        await settle();
        expect(commitMessage.value).toBe(`feat: the next one`);
    });

    it(`clears the message it committed with the panel closed before it ended`, async () => {
        const finish = await pressHeld();
        panelShown.value = false;
        await settle();
        finish();
        await settle();
        await settle();
        expect(commitMessage.value).toBe(``);
    });
});


test(`the normal Changes panel stages and commits in its selected branch`, async () => {
    const view = { repo: `app`, branch: `feature` } as const;
    workspaceView.value = view;
    const el = await mount();
    await answer({ repos: [{ repo: `app`, branch: `feature`, conflicted: [], staged: [], unstaged: [{ path: `a.ts`, status: `modified` }] }] });
    commitMessage.value = `feat: branch work`;
    await settle();
    buttonNamed(el, `Commit all`)?.click();
    await settle();
    expect(indexRunStart).toHaveBeenCalledWith({ repo: `app`, op: `commit`, message: `feat: branch work`, target: {}, view });
    expect(useChanges().failures.value.size).toBe(0);
});

// A land once unhid ~5,000 build files. Each was a row of its own, the list stopped at 500, and the one decision the owner
// had (delete the folder) took a scroll through thousands of names.
const BUILD_BYTES = Math.round(1.2 * 1024 ** 3);
const buildTree = (extra: Partial<GitChanges> = {}): GitChanges => ({
    repos: [
        {
            repo: `root`,
            branch: `main`,
            conflicted: [],
            staged: [],
            unstaged: [
                { path: `src/app.ts`, status: `modified` },
                { path: `build/a.wasm`, status: `added` },
                { path: `build/b.br`, status: `added` },
            ],
            // 4,992 files under build/: two listed, the rest cut by the daemon's own budget.
            truncated: { staged: 0, unstaged: 4990 },
            scratch: [{ path: `build/`, reason: `bulk`, files: 4992, bytes: BUILD_BYTES }],
        },
    ],
    ...extra,
});

it(`offers no Commit all over scratch alone, which no save records`, async () => {
    const el = await mount();
    await answer({
        repos: [
            { repo: `root`, branch: `main`, conflicted: [], staged: [], unstaged: [{ path: `debug.log`, status: `added` }], scratch: [{ path: `debug.log`, reason: `byproduct` }] },
        ],
    });
    expect(useChanges().count.value).toBe(0);
    expect(buttonNamed(el, `Commit all`)).toBeUndefined();
});

it(`lists a scratch folder as one row with its size, its reason and a Delete, and counts only what a save records`, async () => {
    const el = await mount();
    await answer(buildTree());
    const text = el.textContent ?? ``;
    expect(text).toContain(`build/`);
    expect(text).toContain(`4,992 files · 1.2 GB`);
    expect(text).toContain(`Too large to save with your changes`);
    // Its files are not rows: neither the listed two nor the cut remainder.
    expect(text).not.toContain(`a.wasm`);
    expect(text).toContain(`app.ts`);
    expect(buttonNamed(el, `Delete`)).toBeInstanceOf(HTMLButtonElement);
    // src/app.ts alone: the folder accounts for every row the daemon cut.
    expect(useChanges().count.value).toBe(1);
});

it(`asks with the folder's count and size, then discards exactly that folder's path`, async () => {
    await mount();
    await answer(buildTree());
    buttons()
        .find((button) => button.getAttribute(`aria-label`) === `Delete build/`)
        ?.click();
    await settle();
    const text = document.body.textContent ?? ``;
    expect(text).toContain(`Delete 4,992 files (1.2 GB) in build/?`);
    expect(text).not.toContain(`a.wasm`);

    buttons()
        .find((button) => button.getAttribute(`aria-label`) === `Delete`)
        ?.click();
    await settle();
    expect(discard).toHaveBeenCalledTimes(1);
    expect(discard).toHaveBeenCalledWith({ repo: `root`, paths: [`build/`] }, { context: { gitView: {} } });
});

it(`a whole-repository discard counts the folder instead of naming its files`, async () => {
    await mount();
    await answer(buildTree());
    buttons()
        .find((button) => button.getAttribute(`aria-label`) === `Discard all changes in this repo`)
        ?.click();
    await settle();
    const text = document.body.textContent ?? ``;
    expect(text).toContain(`It also deletes 1 folder left out of saves (4,992 files · 1.2 GB).`);
    expect(text).toContain(`1 file return`.replace(`return`, `returns`));
    expect(text).not.toContain(`a.wasm`);
});

// The complaint: pressed, nothing for three minutes, pressed again after a reload. The daemon says it is running, so a
// tab that never saw the press shows it, holds the presses and polls until it ends.
it(`shows a discard the daemon reports, holds the presses for that repo, and sends no second request`, async () => {
    const el = await mount();
    await answer(buildTree({ discarding: [`root`] }));
    expect(el.textContent).toContain(`Discarding… (taking a restore point first)`);
    expect(useChanges().discarding.value).toEqual([`root`]);
    const deleteFolder = buttons().find((button) => button.getAttribute(`aria-label`) === `Delete build/`);
    expect(deleteFolder?.disabled).toBe(true);
    deleteFolder?.click();
    await settle();
    expect(document.body.textContent).not.toContain(`Delete 4,992 files`);

    await useChanges().discardGroups([{ repo: `root`, paths: [`build/`] }]);
    expect(discard).not.toHaveBeenCalled();
});

it(`merges this tab's own running discard with the daemon's, and ignores a second press on the same repo`, async () => {
    await mount();
    await answer(buildTree());
    let finish!: () => void;
    discard.mockImplementationOnce(
        () =>
            new Promise<{ ok: true }>((resolve) => {
                finish = () => resolve({ ok: true });
            }),
    );
    const first = useChanges().discardGroups([{ repo: `root`, paths: [`build/`] }]);
    await settle();
    expect(useChanges().discarding.value).toEqual([`root`]);

    await useChanges().discardGroups([{ repo: `root`, paths: [`build/`] }]);
    expect(discard).toHaveBeenCalledTimes(1);

    finish();
    await first;
    await settle();
    expect(useChanges().discarding.value).toEqual([]);
});

// A sandbox from before it held the queue: this window keeps it, and its runner commits.
// compat(daemon<1.454.0): the git.queueCommit route
describe(`in a sandbox that does not hold the queue`, () => {
    const holding = new Set([`git.queueCommit`, `git.queuedCommits`, `git.dropQueuedCommit`]);
    beforeEach(() => setDaemonRoutes(SANDBOX_ROUTE_NAMES.filter((name) => !holding.has(name))));
    afterEach(() => setDaemonRoutes(undefined));

    // The complaint this answers: under a lit chip Commit sat greyed out for as long as a model took to write the message,
    // though the reader had already decided to commit whatever it wrote. The press now queues, and the commit goes once the
    // message lands in the box; the cross beside it, before then, takes it back.
    it(`queues a Commit pressed while the lit chip's message is written, and commits with it once it lands`, async () => {
        const el = await mount();
        const tree = (staged: boolean): GitChanges => ({
            repos: [
                {
                    repo: `root`,
                    branch: `main`,
                    conflicted: [],
                    staged: staged ? [{ path: `agent.ts`, status: `modified` }] : [],
                    unstaged: staged ? [] : [{ path: `agent.ts`, status: `modified` }],
                    origins: { "agent.ts": [`a1`] },
                },
            ],
            originAgents: { a1: { title: TITLE, provider: `claude` } },
        });
        const writing = { startedAt: Date.now(), steps: [] };
        registry.value = [{ ...landed(TITLE), landedMessageDraft: writing }];
        await answer(tree(false));
        chip(TITLE)?.click();
        await settle();
        await answer(tree(true));

        const press = (): HTMLButtonElement | undefined => buttonNamed(el, `Commit 1`) ?? buttonNamed(el, `Queued`);
        expect(commitMessage.value).toBe(``);
        expect(press()?.disabled).toBe(false);
        press()?.click();
        await settle();
        expect(press()?.textContent).toContain(`Queued`);
        expect(press()?.disabled).toBe(true);
        expect(el.textContent).toContain(`Commits as soon as the message is written`);
        expect(indexRunStart).not.toHaveBeenCalled();

        // Pressed again it stays queued; the cross beside it takes it back, and another press queues again.
        press()?.click();
        await settle();
        expect(press()?.textContent).toContain(`Queued`);
        cancelQueued(el)?.click();
        await settle();
        expect(press()?.textContent).toContain(`Commit`);
        expect(el.textContent).not.toContain(`Commits as soon as the message is written`);
        press()?.click();
        await settle();

        registry.value = [{ ...landed(TITLE), landedMessageDraft: { ...writing, outcome: `written` }, landedMessage: { subject: `fix: turn cleanup` } }];
        await settle();
        expect(indexRunStart).toHaveBeenCalledWith(expect.objectContaining({ repo: `root`, op: `commit`, message: `fix: turn cleanup` }));
    });

    // The complaint this answers: queued, then off to the board, and the commit never went: the watch that fired it lived in
    // the panel and went with it, so the rail kept counting the files until the reader came back to the view.
    it(`commits a queued Commit once its message lands, with the Changes panel no longer open`, async () => {
        const el = await mount();
        const staged: GitChanges = {
            repos: [{ repo: `root`, branch: `main`, conflicted: [], staged: [{ path: `agent.ts`, status: `modified` }], unstaged: [], origins: { "agent.ts": [`a1`] } }],
            originAgents: { a1: { title: TITLE, provider: `claude` } },
        };
        const writing = { startedAt: Date.now(), steps: [] };
        registry.value = [{ ...landed(TITLE), landedMessageDraft: writing }];
        await answer(staged);
        chip(TITLE)?.click();
        await settle();
        await answer(staged);
        buttonNamed(el, `Commit 1`)?.click();
        await settle();
        expect(buttonNamed(el, `Queued`)?.textContent).toContain(`Queued`);

        panelShown.value = false;
        await settle();
        expect(el.textContent).not.toContain(`Queued`);

        registry.value = [{ ...landed(TITLE), landedMessageDraft: { ...writing, outcome: `written` }, landedMessage: { subject: `fix: turn cleanup` } }];
        await settle();
        expect(indexRunStart).toHaveBeenCalledWith(expect.objectContaining({ repo: `root`, op: `commit`, message: `fix: turn cleanup` }));
    });

    it(`drops a queued Commit when the reader types their own message, and says so when the draft ends with none`, async () => {
        const el = await mount();
        const staged: GitChanges = {
            repos: [{ repo: `root`, branch: `main`, conflicted: [], staged: [{ path: `agent.ts`, status: `modified` }], unstaged: [], origins: { "agent.ts": [`a1`] } }],
            originAgents: { a1: { title: TITLE, provider: `claude` } },
        };
        const writing = { startedAt: Date.now(), steps: [] };
        registry.value = [{ ...landed(TITLE), landedMessageDraft: writing }];
        await answer(staged);
        chip(TITLE)?.click();
        await settle();
        await answer(staged);
        buttonNamed(el, `Commit 1`)?.click();
        await settle();

        commitMessage.value = `my own words`;
        await settle();
        expect(buttonNamed(el, `Queued`)).toBeUndefined();
        expect(indexRunStart).not.toHaveBeenCalled();

        commitMessage.value = ``;
        await settle();
        buttonNamed(el, `Commit 1`)?.click();
        await settle();
        registry.value = [{ ...landed(TITLE), landedMessageDraft: { ...writing, outcome: `failed` } }];
        await settle();
        expect(buttonNamed(el, `Queued`)).toBeUndefined();
        expect(el.textContent).toContain(`No message was written, so nothing was committed.`);
        expect(indexRunStart).not.toHaveBeenCalled();
    });
});

// The queue used to be this window's: a reload, a second window or another device never saw it, and it went with the
// window. The sandbox keeps it now and commits when the message lands, whoever is looking: the press records it there,
// and "Queued" and its Cancel read the sandbox's list.
it(`queues a Commit pressed while the lit chip's message is written with the sandbox, which commits it`, async () => {
    const el = await mount();
    const staged: GitChanges = {
        repos: [{ repo: `root`, branch: `main`, conflicted: [], staged: [{ path: `agent.ts`, status: `modified` }], unstaged: [], origins: { "agent.ts": [`a1`] } }],
        originAgents: { a1: { title: TITLE, provider: `claude` } },
    };
    const writing = { startedAt: Date.now(), steps: [] };
    registry.value = [{ ...landed(TITLE), landedMessageDraft: writing }];
    await answer(staged);
    chip(TITLE)?.click();
    await settle();
    await answer(staged);

    const press = (): HTMLButtonElement | undefined => buttonNamed(el, `Commit 1`) ?? buttonNamed(el, `Queued`);
    press()?.click();
    await settle();
    expect(queueCommit).toHaveBeenCalledWith({ origin: `a1`, repos: [`root`] }, { context: { gitView: {} } });
    expect(press()?.textContent).toContain(`Queued`);
    expect(press()?.disabled).toBe(true);
    expect(el.textContent).toContain(`Commits as soon as the message is written`);

    // Pressed again nothing more is queued; the cross takes it back in the sandbox, and another press queues there again.
    press()?.click();
    await settle();
    expect(queueCommit).toHaveBeenCalledTimes(1);
    expect(dropQueuedCommit).not.toHaveBeenCalled();
    cancelQueued(el)?.click();
    await settle();
    expect(dropQueuedCommit).toHaveBeenCalledWith({ id: `queued-1` });
    expect(press()?.textContent).toContain(`Commit`);
    press()?.click();
    await settle();
    expect(buttonNamed(el, `Queued`)?.textContent).toContain(`Queued`);

    // The message lands: the sandbox commits, not this window.
    registry.value = [{ ...landed(TITLE), landedMessageDraft: { ...writing, outcome: `written` }, landedMessage: { subject: `fix: turn cleanup` } }];
    await settle();
    expect(indexRunStart).not.toHaveBeenCalled();
});

// How a commit the sandbox held ended is said in the window of whoever pressed it, even one opened after it ended: a
// commit leaves the box as the panel's own commit does, and a refusal says why on the panel's line, then is put away.
it(`clears the box after a commit the sandbox made, and says on the panel's line why it refused one`, async () => {
    const el = await mount();
    await answer({ repos: [{ repo: `root`, branch: `main`, conflicted: [], staged: [{ path: `a.ts`, status: `modified` }], unstaged: [] }] });
    commitMessage.value = `fix: turn cleanup`;
    const ended = { view: {}, origin: `a1`, repos: [`root`], queuedAt: 1, settledAt: 2 };

    queryClient.setQueryData(rpcKey(`git.queuedCommits`), [{ ...ended, id: `queued-1`, state: `committed`, message: `fix: turn cleanup` }]);
    await settle();
    expect(commitMessage.value).toBe(``);
    expect(dropQueuedCommit).not.toHaveBeenCalled();

    queryClient.setQueryData(rpcKey(`git.queuedCommits`), [{ ...ended, id: `queued-2`, state: `refused`, why: `conflicts` }]);
    await settle();
    expect(el.textContent).toContain(`Resolve the conflicts first: git cannot commit while a path is unmerged.`);
    expect(dropQueuedCommit).toHaveBeenCalledWith({ id: `queued-2` });
});

// Only this window knows the reader typed over the box since the press: it takes the sandbox's queue back, and a queue the
// sandbox withdrew because the drafting ended with no message is said on the panel's line, as the window's own queue was.
it(`takes a queue back from the sandbox when the reader types their own message, and says so when it was withdrawn unwritten`, async () => {
    const el = await mount();
    const staged: GitChanges = {
        repos: [{ repo: `root`, branch: `main`, conflicted: [], staged: [{ path: `agent.ts`, status: `modified` }], unstaged: [], origins: { "agent.ts": [`a1`] } }],
        originAgents: { a1: { title: TITLE, provider: `claude` } },
    };
    registry.value = [{ ...landed(TITLE), landedMessageDraft: { startedAt: Date.now(), steps: [] } }];
    await answer(staged);
    chip(TITLE)?.click();
    await settle();
    await answer(staged);
    buttonNamed(el, `Commit 1`)?.click();
    await settle();

    commitMessage.value = `my own words`;
    await settle();
    expect(dropQueuedCommit).toHaveBeenCalledWith({ id: `queued-1` });
    expect(buttonNamed(el, `Queued`)).toBeUndefined();

    commitMessage.value = ``;
    await settle();
    buttonNamed(el, `Commit 1`)?.click();
    await settle();
    expect(buttonNamed(el, `Queued`)?.textContent).toContain(`Queued`);
    queryClient.setQueryData(rpcKey(`git.queuedCommits`), [{ id: `queued-1`, view: {}, origin: `a1`, repos: [`root`], queuedAt: 1, state: `withdrawn`, why: `unwritten`, settledAt: 2 }]);
    await settle();
    expect(buttonNamed(el, `Queued`)).toBeUndefined();
    expect(el.textContent).toContain(`No message was written, so nothing was committed.`);
});

// From the click to the end of the commit, one button in one place says where it is, and nothing on it can be pressed
// but the cross that takes a queue back. The owner's report (12-22): it went on reading "Commit" until the sandbox had
// answered, so it was pressed again, and "Queued" was a live button whose press cancelled.
describe(`the press, from the click to the commit's end`, () => {
    const staged: GitChanges = {
        repos: [
            {
                repo: `root`,
                branch: `main`,
                conflicted: [],
                staged: [{ path: `agent.ts`, status: `modified` }],
                unstaged: [{ path: `mine.ts`, status: `modified` }],
                origins: { "agent.ts": [`a1`] },
            },
        ],
        originAgents: { a1: { title: TITLE, provider: `claude` } },
    };
    const face = (el: HTMLElement): HTMLButtonElement | undefined => buttonNamed(el, `Commit`) ?? buttonNamed(el, `Queued`);
    const said = (el: HTMLElement): string | undefined => face(el)?.textContent?.replace(/\s+/g, ` `).trim();
    /** The chip lit and staged, its message still being written. */
    const writing = async (): Promise<HTMLElement> => {
        const el = await mount();
        registry.value = [{ ...landed(TITLE), landedMessageDraft: { startedAt: Date.now(), steps: [] } }];
        await answer(staged);
        chip(TITLE)?.click();
        await settle();
        await answer(staged);
        return el;
    };
    const sandboxSays = async (state: Partial<QueuedCommit>): Promise<void> => {
        heldCommits = heldCommits.map((one) => ({ ...one, ...state }));
        queryClient.setQueryData(rpcKey(`git.queuedCommits`), heldCommits);
        await settle();
    };

    it(`reads Queued from the click on, ahead of the sandbox's answer, and queues once however often it is pressed`, async () => {
        const el = await writing();
        let accept!: () => void;
        const queueNow = queueCommit.getMockImplementation()!;
        queueCommit.mockImplementationOnce(async (input) => {
            await new Promise<void>((resolve) => (accept = resolve));
            return queueNow(input);
        });
        expect(said(el)).toBe(`Commit 1`);
        face(el)?.click();
        await nextTick();
        expect(said(el)).toBe(`Queued 1`);
        expect(face(el)?.disabled).toBe(true);
        face(el)?.click();
        await settle();
        accept();
        await settle();
        await settle();
        expect(said(el)).toBe(`Queued 1`);
        expect(queueCommit).toHaveBeenCalledTimes(1);
    });

    it(`is taken back by its cross before the sandbox has answered, whose queue goes as it arrives`, async () => {
        const el = await writing();
        let accept!: () => void;
        const queueNow = queueCommit.getMockImplementation()!;
        queueCommit.mockImplementationOnce(async (input) => {
            await new Promise<void>((resolve) => (accept = resolve));
            return queueNow(input);
        });
        face(el)?.click();
        await settle();
        cancelQueued(el)?.click();
        await settle();
        expect(said(el)).toBe(`Commit 1`);
        accept();
        await settle();
        await settle();
        expect(dropQueuedCommit).toHaveBeenCalledWith({ id: `queued-1` });
        expect(said(el)).toBe(`Commit 1`);
    });

    it(`goes Queued, Committing, Committed as the sandbox makes it, the files leaving as it ends`, async () => {
        const el = await writing();
        face(el)?.click();
        await settle();
        registry.value = [{ ...landed(TITLE), landedMessage: { subject: `fix: turn cleanup` } }];
        await sandboxSays({ state: `committing`, message: `fix: turn cleanup` });
        // The review has not heard of the commit yet.
        expect(said(el)).toBe(`Committing 1`);
        expect(face(el)?.disabled).toBe(true);
        expect(cancelQueued(el)).toBeNull();

        await sandboxSays({ state: `committed`, settledAt: 2 });
        expect(said(el)).toBe(`Committed`);
        expect(commitMessage.value).toBe(``);
        expect(el.textContent).not.toContain(`agent.ts`);
        expect(el.textContent).toContain(`mine.ts`);
        expect(chip(TITLE)).toBeUndefined();
        expect(el.querySelector(`.opacity-50`)).toBeNull();
        expect(indexRunStart).not.toHaveBeenCalled();
    });

    it(`says on the panel why git refused one the sandbox made, with its message still in the box, and is live again`, async () => {
        const el = await writing();
        face(el)?.click();
        await settle();
        registry.value = [{ ...landed(TITLE), landedMessage: { subject: `fix: turn cleanup` } }];
        await sandboxSays({ state: `committing`, message: `fix: turn cleanup` });
        await sandboxSays({ state: `failed`, reason: `pre-commit: lint failed`, settledAt: 2 });
        expect(el.textContent).toContain(`pre-commit: lint failed`);
        expect(el.textContent).toContain(`agent.ts`);
        expect(commitMessage.value).toBe(`fix: turn cleanup`);
        expect(said(el)).toBe(`Commit 1`);
        expect(face(el)?.disabled).toBe(false);
    });
});

describe(`the press a backup's problem asks for`, () => {
    const tryAgain = (el: HTMLElement): HTMLButtonElement | undefined =>
        [...el.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === `Try again`);

    // Pressed, then the panel left while the sandbox has not answered.
    const pressedAndLeft = async (): Promise<HTMLElement> => {
        backedUp = {
            automatic: true,
            repos: [
                {
                    repo: `web`,
                    ahead: 2,
                    behind: 0,
                    destination: `branch`,
                    state: `problem`,
                    problem: { kind: `unreachable`, reason: `Could not resolve host`, since: 1, at: 2 },
                },
            ],
        };
        const el = await mount();
        await answer({ repos: [] });
        await settle();
        tryAgain(el)?.click();
        await settle();
        panelShown.value = false;
        await settle();
        return el;
    };

    afterEach(() => {
        panelShown.value = true;
        backedUp = undefined;
        backupsAsked.length = 0;
        forgetOperations();
        useNotifications().dismissReceipt();
    });

    it(`is held in the panel opened again until it is answered, and its refusal said beside it`, async () => {
        const el = await pressedAndLeft();
        panelShown.value = true;
        await settle();
        tryAgain(el)?.click();
        await settle();
        expect(backupsAsked.map(({ repo }) => repo)).toEqual([`web`]);

        backupsAsked[0]?.refuse(`The sandbox is updating`);
        await settle();
        expect(el.textContent).toContain(`The sandbox is updating`);
        expect(useNotifications().receipt.value).toBeUndefined();
    });

    it(`says a refusal nobody was at the panel for as a receipt`, async () => {
        await pressedAndLeft();
        backupsAsked[0]?.refuse(`The sandbox is updating`);
        await settle();
        expect(useNotifications().receipt.value).toMatchObject({ title: `Backup failed in web`, detail: `The sandbox is updating` });
    });
});
