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
    const changes = ref(1);
    return {
        workspaceChangeMark: () => changes.value,
        workspaceChangedSince: (mark: number) => changes.value > mark,
        // A file landing in the tree, as the daemon's watcher would report it.
        writeToTree: (): void => void (changes.value += 1),
        quietTree: (): void => void (changes.value = 1),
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

// Files the run against its repo the way useChanges does after a refused push.
const fail = ({ git }: Loaded, run: PushRun): void => {
    git.failures.value = new Map([[run.repo, { action: `Push failed`, detail: refusalSummary(run), run }]]);
};
const pushRefused = async (loaded: Loaded, run: PushRun = refusedBy(`hook`)): Promise<void> => {
    fail(loaded, run);
    loaded.flow.askSync(`Push`, `3 commits`, PUSH);
    await flush();
};

test(`a press sends the push at once and says it went`, async () => {
    const { flow, git } = await load();
    flow.askSync(`Push`, `3 commits`, PUSH);
    expect(flow.running.value).toBe(true);

    await flush();
    expect(git.syncAll).toHaveBeenCalledWith(PUSH);
    expect(flow.question.value).toBeUndefined();
    expect(flow.running.value).toBe(false);
    expect(flow.pushed.value?.what).toBe(`3 commits`);
});

// A remote that moved on is no question: the sandbox brings its commits in and the push goes again.
test(`a push that brought the remote's commits in on the way says how many`, async () => {
    const { flow, git } = await load();
    git.syncAll.mockImplementationOnce(async () => {
        const run: PushRun = { status: `passed`, repo: `intentic`, command: `git push origin main`, output: ``, exitCode: 0, broughtIn: 4 };
        await runOperation(PUSH_RUN(`intentic`), {
            what: `Pushing intentic`,
            failed: () => ({ notice: { tone: `danger`, title: `` } }),
            quiet: true,
            task: async () => run,
        });
    });
    flow.askSync(`Push`, `3 commits`, PUSH);
    await flush();
    expect(flow.question.value).toBeUndefined();
    expect(flow.pushed.value).toMatchObject({ what: `3 commits`, pulledIn: 4 });
});

// The sandbox runs no hook a restricted conversation could have written, so what went was not checked by it.
test(`a push whose pre-push hook was skipped says so with its reason`, async () => {
    const { flow, git } = await load();
    git.syncAll.mockImplementationOnce(async () => {
        const run: PushRun = { status: `passed`, repo: `intentic`, command: `git push origin main`, output: ``, exitCode: 0, hooksSkipped: `invitee` };
        await runOperation(PUSH_RUN(`intentic`), {
            what: `Pushing intentic`,
            failed: () => ({ notice: { tone: `danger`, title: `` } }),
            quiet: true,
            task: async () => run,
        });
    });
    flow.askSync(`Push`, `3 commits`, PUSH);
    await flush();
    expect(flow.pushed.value).toMatchObject({ what: `3 commits`, pulledIn: 0, hooksSkipped: `invitee` });
});

// A staged push names commits in one workspace, and offering to send them from another box is the most consequential
// thing a new scope (a switch, or the workspace replaced under the same id) could carry over.
test(`a new sandbox scope leaves nothing of a refused push to send, reprint or answer`, async () => {
    const loaded = await load();
    const { flow } = loaded;
    await pushRefused(loaded);
    const left = () => [flow.pending.value, flow.running.value, flow.question.value, flow.held.value];
    expect(left()).toEqual([expect.objectContaining({ what: `3 commits` }), false, expect.anything(), undefined]);

    resetSandboxScope();
    expect(left()).toEqual([undefined, false, undefined, undefined]);
});

// "Did my push go" is the real question, and closing the card answers nothing.
test(`a refused push asks, stands once its card is closed, comes back whole, and is pushed again by the next press`, async () => {
    const loaded = await load();
    const { flow, git, pushTerminal, writeToTree, usePushFlow } = loaded;
    pushTerminal(`intentic`, `job-push`);
    const run = refusedBy(`hook`, { broughtIn: 2 });
    await pushRefused(loaded, run);
    expect(flow.pushed.value).toBeUndefined();
    expect(flow.question.value).toMatchObject({ command: `git push origin main` });
    expect(flow.pulledIn.value).toBe(2);
    // A second surface sees the same question, not a fresh empty flow.
    const asked = flow.question.value!;
    expect(usePushFlow().question.value).toEqual(asked);

    flow.dismiss();
    expect(flow.question.value).toBeUndefined();
    expect(flow.held.value).toMatchObject({ question: asked, runs: [run] });
    expect(flow.heldStale.value).toBe(false);
    expect(flow.terminal.value).toBe(`job-push`);

    flow.reopen();
    expect(flow.question.value).toEqual(asked);
    expect(flow.pending.value?.verb).toBe(`Push`);
    expect(flow.fromMemory.value).toBe(true);
    expect(git.syncAll).toHaveBeenCalledTimes(1);

    // Written to since: still what last happened, no longer what the hook would say.
    flow.dismiss();
    writeToTree();
    expect(flow.heldStale.value).toBe(true);
    expect(flow.held.value).toMatchObject({ question: asked });

    flow.askSync(`Push`, `3 commits`, PUSH);
    expect(flow.running.value).toBe(true);
    expect(flow.held.value).toBeUndefined();
    await flush();
    expect(git.syncAll).toHaveBeenCalledTimes(2);
});

test(`a pull that failed ahead of the push asks with the repo's own reason`, async () => {
    const { flow, git } = await load();
    git.failures.value = new Map([[`intentic`, { action: `Sync failed`, detail: `CONFLICT in a.ts` }]]);
    flow.askSync(`Sync`, `3 commits`, [{ repo: `intentic`, pull: true, push: true }]);
    await flush();
    expect(flow.pushed.value).toBeUndefined();
    expect(flow.question.value?.detail).toBe(`intentic: CONFLICT in a.ts`);
});

// useChanges refuses a second batch while one's in flight, so a push pressed mid-commit must wait, not drop.
test(`a push waits for a git action the user started, and keeps the checkout it was pressed in`, async () => {
    const { flow, git, sentViews } = await load();
    const view = { repo: `intentic`, branch: `feature` };
    workspaceView.value = view;
    git.actionBusy.value = true;
    flow.askSync(`Push`, `3 commits`, PUSH);
    workspaceView.value = {};
    await flush();
    expect(git.syncAll).not.toHaveBeenCalled();
    expect(flow.running.value).toBe(true);

    git.actionBusy.value = false;
    await flush();
    expect(git.syncAll).toHaveBeenCalledWith(PUSH);
    expect(sentViews).toEqual([view]);
});

// 2026-12-24: eight repos pushed, one refused, and the retry pushed the seven that had gone again before it.
test(`a retry sends only what was refused, from its original checkout, and retires the verdict once it goes`, async () => {
    const loaded = await load();
    const { flow, git, sentViews } = loaded;
    const view = { agent: `review-copy` };
    workspaceView.value = view;
    fail(loaded, refusedBy(`hook`));
    flow.askSync(`Push`, `30 commits across 2 repos`, [{ repo: `other`, pull: false, push: true }, ...PUSH]);
    await flush();
    workspaceView.value = { repo: `intentic`, branch: `another` };
    expect(flow.pending.value).toMatchObject({ what: `intentic`, targets: PUSH });

    flow.dismiss();
    flow.reopen();
    git.failures.value = new Map();
    flow.retry();
    await flush();
    expect(git.syncAll).toHaveBeenLastCalledWith(PUSH);
    expect(sentViews).toEqual([view, view]);
    expect(flow.pushed.value?.what).toBe(`intentic`);
    expect(flow.held.value).toBeUndefined();
});

test(`sync and retry pulls and pushes only the rejected repo, once, and is offered again on reopening`, async () => {
    const loaded = await load();
    const { flow, git } = loaded;
    fail(loaded, refusedBy(`remote`, { reason: `! [rejected] main -> main (fetch first)` }));
    flow.askSync(`Publish`, `2 branches`, [...PUSH, { repo: `other`, pull: false, push: true }]);
    await flush();
    flow.dismiss();
    expect(flow.canSyncAndRetry.value).toBe(false);
    flow.reopen();
    expect(flow.canSyncAndRetry.value).toBe(true);

    flow.syncAndRetry();
    flow.syncAndRetry();
    await flush();
    expect(git.syncAll).toHaveBeenCalledTimes(2);
    expect(git.syncAll).toHaveBeenLastCalledWith([{ repo: `intentic`, pull: true, push: true }]);
});

test(`sync is not offered for a hook's refusal`, async () => {
    const loaded = await load();
    await pushRefused(loaded);
    expect(loaded.flow.canSyncAndRetry.value).toBe(false);
    loaded.flow.syncAndRetry();
    await flush();
    expect(loaded.git.syncAll).toHaveBeenCalledTimes(1);
});

/* THE WORLD ANSWERING IT: a verdict about commits that have since left the machine some other way retires. */

// A repo as the changes read lists it, with the remote state the verdict is judged against.
// SAFETY: the flow reads only `repo`, `error` and `remote` off a listed repo; the file lists stay empty.
const listed = (remote: { ahead?: number; behind?: number; upstream?: string | undefined }, over: Partial<RepoChanges> = {}): RepoChanges =>
    ({
        repo: `intentic`,
        staged: [],
        unstaged: [],
        conflicted: [],
        remote: { remote: `origin`, branch: `main`, upstream: `origin/main`, ...remote },
        ...over,
    }) as RepoChanges;

// The session's runner over a review that lists `repos` in `copy` and nothing elsewhere; `read` moves what it lists.
const settling = (loaded: Loaded, copy: ViewScope, repos: readonly RepoChanges[]) => {
    const list = ref(repos);
    const scope = effectScope();
    scope.run(() => loaded.settleStandingVerdict((view) => ({ repos: computed(() => (scopeKey(view()) === scopeKey(copy) ? list.value : [])) })));
    return { read: (now: readonly RepoChanges[]) => (list.value = now), stop: () => scope.stop() };
};

test.each<[why: string, repos: RepoChanges[], copy?: ViewScope]>([
    [`its commits are still here to send`, [listed({ ahead: 3 })]],
    // A branch never published owes its remote everything, whatever `ahead` says.
    [`its branch was never published`, [listed({ ahead: 0, upstream: undefined })]],
    // A repo the read could not scan, or did not list, says nothing either way.
    [`the read could not scan its repo`, [listed({ ahead: 0 }, { error: `not a git repository` })]],
    [`the read did not list its repo`, []],
    [`the read is of another copy`, [listed({ ahead: 0 })], { agent: `wise-fern-usz1` }],
])(`a verdict stands while %s`, async (_, repos, copy = {}) => {
    const loaded = await load();
    await pushRefused(loaded);
    loaded.flow.dismiss();
    settling(loaded, copy, repos).stop();
    expect(loaded.flow.held.value).toMatchObject({ push: { targets: PUSH } });
    expect(loaded.git.failures.value.has(`intentic`)).toBe(true);
});

// The Changes panel settled a verdict about a conversation's copy only while it showed that copy, and the rail only the
// shared tree's: a refusal from an agent's copy kept its badge after the repo was pushed from a terminal.
test(`a verdict whose commits were pushed some other way retires, card, badge and the repo's failure alike`, async () => {
    const loaded = await load();
    const { flow, git } = loaded;
    const copy = { agent: `wise-fern-usz1` };
    workspaceView.value = copy;
    await pushRefused(loaded);
    workspaceView.value = {};
    const runner = settling(loaded, copy, [listed({ ahead: 2 })]);
    expect(flow.question.value).not.toBeUndefined();

    // Commits made in a repo that was no part of the push are no part of the verdict.
    runner.read([listed({ ahead: 0 }), listed({ ahead: 2 }, { repo: `other` })]);
    await flush();
    expect([flow.question.value, flow.held.value, git.failures.value.get(`intentic`)]).toEqual([undefined, undefined, undefined]);
    runner.stop();
});

test(`settling leaves a later failure in the same repo standing`, async () => {
    const loaded = await load();
    const { flow, git } = loaded;
    await pushRefused(loaded);
    flow.dismiss();
    const later = { action: `Push failed`, detail: `rejected`, run: refusedBy(`remote`) };
    git.failures.value = new Map([[`intentic`, later]]);
    settling(loaded, {}, [listed({ ahead: 0 })]).stop();
    expect(flow.held.value).toBeUndefined();
    expect(git.failures.value.get(`intentic`)).toEqual(later);
});
