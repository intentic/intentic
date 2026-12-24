import { resetSandboxScope } from "@intentic/extension-api";
import type { PushRun, RepoChanges } from "@intentic/sandbox-contract/schemas/git/git";
import { scopeKey, workspaceView, type ViewScope } from "../../app/workspaceScope";
import { computed, effectScope, ref, type Ref } from "vue";
import { freshImport } from "@intentic/testing/bun";
import { forgetOperations, runOperation } from "../../workbench/operations/operations";
import { PUSH_RUN } from "../workspace/push/pushOperation";
import { refusalSummary } from "../workspace/push/refusalSummary";

// No case here mounts a component: a push must finish, send, and raise its question even after the panel that
// started it is gone. Each mock owns its state and resets it below, and the flow itself is evaluated afresh, so
// every case opens on a clean flow and clean seams. Nothing above imports the flow: a mock that ADDS a name the
// real module does not export only reaches a graph the mocks were registered before.

/* The watcher's count of change batches, which decides whether a verdict is still about the tree in front of the user.
   A count, not a clock: a write in the same millisecond as the verdict is still a write since it. */
jest.doMock(`../workspace/changes/useWorkspaceLive`, () => {
    let changes = 1;
    return {
        workspaceChangeMark: () => changes,
        workspaceChangedSince: (mark: number) => changes === 0 || changes > mark,
        // A file landing in the tree, as the daemon's watcher would report it.
        writeToTree: (): void => void (changes += 1),
        quietTree: (): void => void (changes = 1),
    };
});

jest.doMock(`./useChanges`, () => {
    // One of each, shared like the real module's singletons, and the same whichever copy the flow reads: the flow reads
    // useChanges's module-level halves, each named with the copy it is about, which `sentViews` records for a send.
    const actionBusy = ref(false);
    const failures = ref(new Map<string, { action: string; detail: string; run?: PushRun }>());
    const sentViews: ViewScope[] = [];
    // What a send asked to push, apart from the copy, so a case can say what went without saying where.
    const pushed = jest.fn(async (_targets: readonly unknown[]) => undefined);
    const dismissFailure = (scope: string): void => {
        const next = new Map(failures.value);
        next.delete(scope);
        failures.value = next;
    };
    return {
        COMMIT_SCOPE: `commit`,
        sentViews,
        git: { actionBusy, failures, syncAll: pushed },
        actionBusyIn: () => actionBusy.value,
        actionFailuresIn: () => failures.value,
        dismissFailure,
        syncAll: async (targets: readonly unknown[], view: ViewScope) => {
            sentViews.push(view);
            await pushed(targets);
        },
    };
});

// Push runs live behind useChanges (mocked above); this seam only tracks the terminal a refused push ran in,
// one per repo, like the daemon.
jest.doMock(`../workspace/push/usePushRun`, () => {
    const sessions = new Map<string, string>();
    return {
        usePushRun: (repo: string) => ({ terminal: computed(() => sessions.get(repo)), showTerminal: jest.fn() }),
        clearPushTerminals: () => sessions.clear(),
        // Sets where a repo's push is running, as the daemon would name it.
        pushTerminal: (repo: string, session: string | undefined): void => {
            if (session === undefined) {
                sessions.delete(repo);
            } else {
                sessions.set(repo, session);
            }
        },
    };
});

const PUSH = [{ repo: `intentic`, pull: false, push: true }];

const load = async () => {
    jest.clearAllMocks();
    // The ledger is module state: a run one case settled would be the next one's push.
    forgetOperations();
    workspaceView.value = {};
    // Seams before the flow: each is asked for its state and put back to the start before the flow captures it.
    const changes = await import(`./useChanges`);
    const pushRuns = (await import(`../workspace/push/usePushRun`)) as unknown as {
        pushTerminal: (repo: string, session: string | undefined) => void;
        clearPushTerminals: () => void;
    };
    pushRuns.clearPushTerminals();
    const live = (await import(`../workspace/changes/useWorkspaceLive`)) as unknown as { writeToTree: () => void; quietTree: () => void };
    // As with the seams above: the stamp is the mock's own, so each case opens on a tree nobody has written to.
    live.quietTree();
    const module = await freshImport<typeof import("./usePushFlow")>("./usePushFlow", import.meta.url);
    // Singletons carry over from the last case.
    // SAFETY: the mock above exports these recordings and writable refs beside the real module's names.
    const { sentViews, git } = changes as typeof changes & {
        sentViews: ViewScope[];
        git: {
            actionBusy: Ref<boolean>;
            failures: Ref<ReadonlyMap<string, { action: string; detail: string; run?: PushRun }>>;
            syncAll: ReturnType<typeof jest.fn>;
        };
    };
    sentViews.length = 0;
    git.actionBusy.value = false;
    git.failures.value = new Map();
    return {
        git,
        sentViews,
        writeToTree: live.writeToTree,
        pushTerminal: pushRuns.pushTerminal,
        flow: module.usePushFlow(),
        // The same module a second caller would reach; the flow is module-level, so it hands back one instance.
        usePushFlow: module.usePushFlow,
        settleStandingVerdict: module.settleStandingVerdict,
    };
};

// The seams resolve immediately, so a macrotask boundary drains however many microtasks a path takes, rather
// than counting ticks that shift with the code.
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

// A refused push as the daemon settles it; `refusedBy` is who said no.
const refusedBy = (by: PushRun["refusedBy"], over: Partial<PushRun> = {}): PushRun => ({
    status: `failed`,
    repo: `intentic`,
    command: `git push origin main`,
    exitCode: 1,
    startedAt: 1_000,
    finishedAt: 5_000,
    session: `job-push`,
    output: `verify-push: typecheck failed; the push does not go\nerror: failed to push some refs to 'origin'`,
    reason: `error: failed to push some refs to 'origin'`,
    ...(by === undefined ? {} : { refusedBy: by }),
    ...over,
});

type Loaded = Awaited<ReturnType<typeof load>>;

// Files the run against its repo the way useChanges does after a refused push, then presses Push and lets it settle.
const pushRefused = async ({ flow, git }: Loaded, run: PushRun = refusedBy(`hook`), action = `Push failed`): Promise<void> => {
    git.failures.value = new Map([[run.repo, { action, detail: refusalSummary(run), run }]]);
    flow.askSync(action.split(` `)[0]!, `3 commits`, PUSH);
    await flush();
};

test(`a press sends the push at once, with nobody watching`, async () => {
    const { flow, git } = await load();
    flow.askSync(`Push`, `3 commits`, PUSH);
    expect(flow.running.value).toBe(true);

    await flush();
    expect(git.syncAll).toHaveBeenCalledWith(PUSH);
    expect(flow.question.value).toBeUndefined();
    expect(flow.running.value).toBe(false);
    // The only thing a success says, and it says it where the click was.
    expect(flow.pushed.value?.what).toBe(`3 commits`);
});

// A staged push names commits in one workspace, and offering to send them from another box is the most consequential
// thing a new scope (a switch, or the workspace replaced under the same id) could carry over.
test(`a new sandbox scope leaves nothing of a refused push to send, reprint or answer`, async () => {
    const loaded = await load();
    const { flow } = loaded;
    await pushRefused(loaded);
    const staged = { pending: flow.pending.value?.what, asked: flow.question.value !== undefined };

    resetSandboxScope();

    expect(staged).toEqual({ pending: `3 commits`, asked: true });
    expect({
        pending: flow.pending.value,
        running: flow.running.value,
        question: flow.question.value,
        held: flow.held.value,
    }).toEqual({
        pending: undefined,
        running: false,
        question: undefined,
        held: undefined,
    });
});

// The case the rewrite is for: a verdict lands on a flow whose panel is long gone, and a second caller
// (notice, rail) sees the same question, not a fresh empty one.
test(`a hook's refusal raises a question that outlives the surface that asked`, async () => {
    const loaded = await load();
    const { flow, usePushFlow } = loaded;
    await pushRefused(loaded);

    expect(flow.pushed.value).toBeUndefined();
    expect(flow.question.value).toMatchObject({ title: expect.any(String), detail: expect.any(String) });

    expect(usePushFlow().question.value).toEqual(flow.question.value);
});

/* CLOSING THE CARD ANSWERS NOTHING, which is what these are about. */

test(`a closed card leaves the verdict standing, with everything the card had`, async () => {
    const loaded = await load();
    const { flow, pushTerminal } = loaded;
    pushTerminal(`intentic`, `job-push`);
    const run = refusedBy(`hook`);
    await pushRefused(loaded, run);
    const asked = flow.question.value;

    flow.dismiss();
    expect(flow.question.value).toBeUndefined();
    expect(flow.held.value).toMatchObject({ question: asked!, runs: [run] });
    // Still true of the tree in front of the user: nothing has been written since it settled.
    expect(flow.heldStale.value).toBe(false);
    // The window it ran in outlives the card too, and is the only place the whole output ever was.
    expect(flow.terminal.value).toBe(`job-push`);
});

test(`reopening puts the same card back, and says it is not news`, async () => {
    const loaded = await load();
    const { flow, git } = loaded;
    await pushRefused(loaded);
    const asked = flow.question.value;
    flow.dismiss();

    flow.reopen();
    expect(flow.question.value).toEqual(asked);
    // The verb the push was asked for is back too, or Try again would have nothing to push.
    expect(flow.pending.value?.verb).toBe(`Push`);
    expect(flow.fromMemory.value).toBe(true);
    // Nothing was sent to get it back.
    expect(flow.running.value).toBe(false);
    expect(git.syncAll).toHaveBeenCalledTimes(1);
});

test(`a file written since demotes the verdict, and the next press pushes again`, async () => {
    const loaded = await load();
    const { flow, git, writeToTree } = loaded;
    await pushRefused(loaded);
    flow.dismiss();

    writeToTree();
    expect(flow.heldStale.value).toBe(true);
    // Still shown (it is what last happened), but no longer what the hook would say.
    expect(flow.held.value).toMatchObject({ question: { title: expect.any(String), detail: expect.any(String) } });

    flow.askSync(`Push`, `3 commits`, PUSH);
    expect(flow.running.value).toBe(true);
    expect(flow.held.value).toBeUndefined();
    await flush();
    expect(git.syncAll).toHaveBeenCalledTimes(2);
});

// A verdict about work that has left the machine would be a warning about a push that already went.
test(`a retry that goes retires the standing verdict`, async () => {
    const loaded = await load();
    const { flow, git } = loaded;
    await pushRefused(loaded);
    flow.dismiss();
    expect(flow.held.value).toMatchObject({ push: { verb: `Push`, what: `3 commits` } });

    flow.reopen();
    git.failures.value = new Map();
    flow.retry();
    await flush();
    expect(flow.pushed.value?.what).toBe(`3 commits`);
    expect(flow.held.value).toBeUndefined();
});

// "Did my push go" is the real question; a refused send must answer it loudly, or work on disk reads as sent.
test(`a refused push asks again instead of reporting success`, async () => {
    const { flow, git } = await load();
    git.failures.value = new Map([[`intentic`, { action: `Push failed`, detail: `rejected: non-fast-forward` }]]);
    flow.askSync(`Push`, `3 commits`, PUSH);
    await flush();

    expect(flow.pushed.value).toBeUndefined();
    expect(flow.question.value?.detail).toContain(`intentic`);
    expect(flow.question.value?.detail).toContain(`non-fast-forward`);
});

// useChanges refuses a second batch while one's in flight, so a push pressed mid-commit must wait, not drop.
test(`a push waits for a git action the user started`, async () => {
    const { flow, git } = await load();
    git.actionBusy.value = true;
    flow.askSync(`Push`, `3 commits`, PUSH);
    await flush();
    expect(git.syncAll).not.toHaveBeenCalled();
    expect(flow.running.value).toBe(true);

    git.actionBusy.value = false;
    await flush();
    expect(git.syncAll).toHaveBeenCalledWith(PUSH);
    expect(flow.pushed.value).toEqual(expect.any(Object));
});

test(`a pull-only sync goes through the same door and reports its outcome`, async () => {
    const { flow, git } = await load();
    flow.askSync(`Sync`, `2 commits`, [{ repo: `intentic`, pull: true, push: false }]);
    await flush();

    expect(flow.running.value).toBe(false);
    expect(git.syncAll).toHaveBeenCalledTimes(1);
    expect(flow.pushed.value?.what).toBe(`2 commits`);
});

test(`a push the repository's own hook refused asks with the run, and keeps the terminal it ran in`, async () => {
    const loaded = await load();
    const { flow, pushTerminal } = loaded;
    const run = refusedBy(`hook`);
    pushTerminal(`intentic`, `job-push`);
    await pushRefused(loaded, run);

    expect(flow.pushed.value).toBeUndefined();
    expect(flow.question.value).toEqual({
        title: `Push failed`,
        command: `git push origin main`,
        detail: `was refused by this repository's pre-push hook.`,
    });
    expect(flow.terminal.value).toBe(`job-push`);
});

// A rejected ref or a dead host says nothing about the code; git's own reason is the advice, and the card carries it.
test(`a push the remote rejected asks with git's reason`, async () => {
    const loaded = await load();
    const { flow } = loaded;
    await pushRefused(loaded, refusedBy(`remote`, { reason: `! [rejected] main -> main (fetch first)` }));

    expect(flow.question.value).toEqual({
        title: `Push failed`,
        command: `git push origin main`,
        detail: `was rejected by the remote: ! [rejected] main -> main (fetch first).`,
    });
});

test(`sync and retry pulls and pushes only the rejected repo, not what already went`, async () => {
    const { flow, git } = await load();
    const run = refusedBy(`remote`, { reason: `! [rejected] main -> main (fetch first)`, output: `remote has new commits` });
    git.failures.value = new Map([[run.repo, { action: `Push failed`, detail: refusalSummary(run), run }]]);
    const targets = [...PUSH, { repo: `other`, pull: false, push: true }];
    flow.askSync(`Publish`, `2 branches`, targets);
    await flush();

    expect(flow.canSyncAndRetry.value).toBe(true);
    expect(flow.failureDetails.value).toBe(`Publish failed\n\nwas rejected by the remote: ! [rejected] main -> main (fetch first).\n\nintentic\ngit push origin main\n! [rejected] main -> main (fetch first)\nremote has new commits`);
    flow.syncAndRetry();
    flow.syncAndRetry();
    await flush();

    expect(git.syncAll).toHaveBeenCalledTimes(2);
    expect(git.syncAll).toHaveBeenLastCalledWith([{ repo: `intentic`, pull: true, push: true }]);
    expect(targets).toEqual([...PUSH, { repo: `other`, pull: false, push: true }]);
});

// 2026-12-24: eight repos pushed, one refused, and the retry pushed the seven that had gone again before it.
test(`a push some repos refused is about those alone: its retry, its words and what retires it`, async () => {
    const { flow, git } = await load();
    const run = refusedBy(`hook`);
    git.failures.value = new Map([[run.repo, { action: `Push failed`, detail: refusalSummary(run), run }]]);
    flow.askSync(`Push`, `30 commits across 2 repos`, [{ repo: `other`, pull: false, push: true }, ...PUSH]);
    await flush();

    expect(flow.pending.value).toMatchObject({ what: `intentic`, targets: PUSH });
    flow.dismiss();
    // Commits made in the repo that went are no part of the verdict.
    flow.settle([listed({ ahead: 0 }), listed({ ahead: 2 }, { repo: `other` })], {});
    expect(flow.held.value).toBeUndefined();
});

test(`a retry after a refusal sends only what was refused`, async () => {
    const { flow, git } = await load();
    const run = refusedBy(`hook`);
    git.failures.value = new Map([[run.repo, { action: `Push failed`, detail: refusalSummary(run), run }]]);
    flow.askSync(`Push`, `30 commits across 2 repos`, [{ repo: `other`, pull: false, push: true }, ...PUSH]);
    await flush();
    git.failures.value = new Map();
    flow.retry();
    await flush();
    expect(git.syncAll).toHaveBeenLastCalledWith(PUSH);
    expect(flow.pushed.value?.what).toBe(`intentic`);
});

/* A REMOTE THAT MOVED ON IS NO QUESTION: the sandbox brings its commits in and the push goes again. */

test(`a push that brought the remote's commits in on the way says so where it says it went, and asks nothing`, async () => {
    const { flow, git } = await load();
    git.syncAll.mockImplementationOnce(async () => {
        const run: PushRun = { status: `passed`, repo: `intentic`, command: `git push origin main`, output: ``, exitCode: 0, broughtIn: 4 };
        await runOperation(PUSH_RUN(`intentic`), { what: `Pushing intentic`, failed: () => ({ notice: { tone: `danger`, title: `` } }), quiet: true, task: async () => run });
    });
    flow.askSync(`Push`, `3 commits`, PUSH);
    await flush();
    expect(flow.question.value).toBeUndefined();
    expect(flow.pushed.value).toMatchObject({ what: `3 commits`, pulledIn: 4 });
    expect(flow.pushedLine.value).toBe(`Pushed 3 commits · 4 pulled in`);
});

test(`a push that brought nothing in says only what went`, async () => {
    const { flow } = await load();
    flow.askSync(`Push`, `3 commits`, PUSH);
    await flush();
    expect(flow.pushedLine.value).toBe(`Pushed 3 commits`);
});

// Syncing again would meet the same clash, so the card leads with the agent that can settle it instead.
test(`a push stopped at a clash names the files and offers no sync`, async () => {
    const loaded = await load();
    const { flow } = loaded;
    const output = `! [rejected] main -> main (fetch first)`;
    await pushRefused(loaded, refusedBy(`remote`, { output, reason: `the remote has changes that clash with yours in a.ts`, stoppedBy: { kind: `clash`, paths: [`a.ts`] } }));
    expect(flow.question.value?.detail).toBe(`couldn't go: the remote's new commits change the same lines as yours in a.ts.`);
    expect(flow.canSyncAndRetry.value).toBe(false);
});

test(`a hook that refuses what came in is asked about with how much came in`, async () => {
    const loaded = await load();
    await pushRefused(loaded, refusedBy(`hook`, { broughtIn: 2 }));
    expect(loaded.flow.pulledIn.value).toBe(2);
});

test(`sync is not offered for hook refusals and becomes available again on reopening a remote refusal`, async () => {
    const loaded = await load();
    const { flow, git } = loaded;
    await pushRefused(loaded);
    expect(flow.canSyncAndRetry.value).toBe(false);
    flow.syncAndRetry();
    await flush();
    expect(git.syncAll).toHaveBeenCalledTimes(1);

    await pushRefused(loaded, refusedBy(`remote`, { reason: `! [rejected] main -> main (non-fast-forward)` }));
    flow.dismiss();
    expect(flow.canSyncAndRetry.value).toBe(false);
    flow.reopen();
    expect(flow.canSyncAndRetry.value).toBe(true);
});

// A refused send is filed and stands, but never reprinted in place of a press: pressing again means ask the hook and
// the remote again.
test(`a refused push stands after the card is closed, and the next press retries rather than reprints`, async () => {
    const loaded = await load();
    const { flow, git } = loaded;
    const run = refusedBy(`remote`, { reason: `! [rejected] main -> main (fetch first)` });
    await pushRefused(loaded, run);
    const asked = flow.question.value;

    flow.dismiss();
    expect(flow.held.value).toMatchObject({ question: asked!, runs: [run] });

    flow.askSync(`Push`, `3 commits`, PUSH);
    expect(flow.running.value).toBe(true);
    await flush();
    expect(git.syncAll).toHaveBeenCalledTimes(2);
});

test(`a push that hit its ceiling is named as timed out, in the verb the user clicked`, async () => {
    const loaded = await load();
    const { flow } = loaded;
    await pushRefused(loaded, refusedBy(undefined, { timedOut: true, reason: undefined, output: `` }), `Publish failed`);

    expect(flow.question.value).toEqual({
        title: `Publish timed out`,
        command: `git push origin main`,
        detail: `never finished: it hit its time limit and was killed.`,
    });
});

test(`a queued push retains its checkout when the Workspace changes`, async () => {
    const { flow, git, sentViews } = await load();
    const view = { repo: `intentic`, branch: `feature` };
    workspaceView.value = view;
    git.actionBusy.value = true;
    flow.askSync(`Push`, `branch commits`, PUSH);
    workspaceView.value = {};
    git.actionBusy.value = false;
    await flush();
    expect(sentViews).toEqual([view]);
});

test(`a refused push retries in its original checkout`, async () => {
    const loaded = await load();
    const view = { agent: `review-copy` };
    workspaceView.value = view;
    await pushRefused(loaded);
    workspaceView.value = { repo: `intentic`, branch: `another` };
    loaded.git.failures.value = new Map();
    loaded.flow.retry();
    await flush();
    expect(loaded.sentViews).toEqual([view, view]);
});

/* THE WORLD ANSWERING IT: a verdict about commits that have since left the machine some other way retires. */

// A repo as the changes read lists it, with the remote state the verdict is judged against.
// SAFETY: the flow reads only `repo`, `error` and `remote` off a listed repo; the file lists stay empty.
const listed = (remote: { ahead?: number; behind?: number; upstream?: string }, over: Partial<RepoChanges> = {}): RepoChanges =>
    ({ repo: `intentic`, staged: [], unstaged: [], conflicted: [], remote: { remote: `origin`, branch: `main`, upstream: `origin/main`, ...remote }, ...over }) as RepoChanges;

test(`a verdict whose commits were pushed some other way retires, card, badge and the repo's failure alike`, async () => {
    const loaded = await load();
    const { flow, git } = loaded;
    await pushRefused(loaded);
    flow.dismiss();
    flow.reopen();

    flow.settle([listed({ ahead: 0 })], {});

    expect({ question: flow.question.value, held: flow.held.value, failure: git.failures.value.get(`intentic`) }).toEqual({
        question: undefined,
        held: undefined,
        failure: undefined,
    });
});

test(`a verdict stands while the commits it was about are still here to send`, async () => {
    const loaded = await load();
    const { flow, git } = loaded;
    await pushRefused(loaded);
    flow.dismiss();

    flow.settle([listed({ ahead: 3 })], {});
    // A branch never published owes its remote everything, whatever `ahead` says.
    flow.settle([listed({ ahead: 0, upstream: undefined })], {});
    // A repo the read could not scan, or did not list, says nothing either way.
    flow.settle([listed({ ahead: 0 }, { error: `not a git repository` })], {});
    flow.settle([], {});

    expect(flow.held.value).toMatchObject({ push: { targets: PUSH } });
    expect(git.failures.value.has(`intentic`)).toBe(true);
});

test(`a verdict is settled only by a read of the copy it was sent from`, async () => {
    const loaded = await load();
    const { flow } = loaded;
    await pushRefused(loaded);
    flow.dismiss();

    flow.settle([listed({ ahead: 0 })], { agent: `wise-fern-usz1` });

    expect(flow.held.value).toMatchObject({ push: { targets: PUSH } });
});

test(`settling leaves a later failure in the same repo standing`, async () => {
    const loaded = await load();
    const { flow, git } = loaded;
    await pushRefused(loaded);
    flow.dismiss();
    const later = { action: `Push failed`, detail: `rejected`, run: refusedBy(`remote`) };
    git.failures.value = new Map([[`intentic`, later]]);

    flow.settle([listed({ ahead: 0 })], {});

    expect(flow.held.value).toBeUndefined();
    expect(git.failures.value.get(`intentic`)).toEqual(later);
});

// The Changes panel settled a verdict about a conversation's copy only while it showed that copy, and the rail only the
// shared tree's: a refusal from an agent's copy kept its badge and the chat strip's held verdict after the repo was pushed
// from a terminal, once the reader had left the panel. The session's runner reads the copy the verdict is about.
test(`a verdict about an agent's copy is settled by a read of that copy, with no panel on it`, async () => {
    const loaded = await load();
    const { flow } = loaded;
    const copy = { agent: `wise-fern-usz1` };
    workspaceView.value = copy;
    await pushRefused(loaded);
    flow.dismiss();
    // The reader left for the shared tree.
    workspaceView.value = {};

    const reads = new Map<string, Ref<readonly RepoChanges[]>>([
        [scopeKey({}), ref([listed({ ahead: 0 })])],
        [scopeKey(copy), ref([listed({ ahead: 2 })])],
    ]);
    const asked: ViewScope[] = [];
    const scope = effectScope();
    scope.run(() =>
        loaded.settleStandingVerdict((view) => ({
            repos: computed(() => {
                asked.push(view());
                return reads.get(scopeKey(view()))?.value ?? [];
            }),
        })),
    );
    // The shared tree's repo has nothing to send; the verdict is not about it.
    expect(flow.held.value).toMatchObject({ push: { view: copy } });
    expect(asked.at(-1)).toEqual(copy);

    // Pushed from a terminal in the agent's copy.
    reads.get(scopeKey(copy))!.value = [listed({ ahead: 0 })];
    await flush();
    expect(flow.held.value).toBeUndefined();
    scope.stop();
});
