// A push runs the repository's pre-push hook, which can take minutes, and the sandbox runs it whatever the browser does.
// After a reload the rail's spinner was gone, the Changes panel offered Push again, and when the hook refused nobody was
// told; a refusal the reader had not answered was forgotten with the page. No view is mounted in any case here: the
// runner is all there is.
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import type { PushRun, RepoChanges } from "@intentic/sandbox-contract/schemas/git/git";
import type { GitPushes } from "@intentic/sandbox-contract/schemas/git/git-pushes";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { ref } from "vue";
import { SHARED_SCOPE, type ViewScope } from "../../app/workspaceScope";
import { heardRuntimeDomains, setPushedDomains } from "../../client/sandbox/daemon/runtimePushes";
import { fakeSandboxRpc } from "../../testing/sandboxRpcFake";
import { inSetup } from "../../testing/inSetup";
import { forgetOperations, runOperation } from "../../workbench/operations/operations";
import { findPushes, PUSH_RUN, type PushSandbox } from "../workspace/push/pushOperation";
import { refusalSummary } from "../workspace/push/refusalSummary";
import { actionFailuresIn } from "./useChanges";
import { usePushFlow } from "./usePushFlow";
import { startPushVerdicts } from "./pushVerdicts";

const run = (repo: string, status: PushRun[`status`], more: Partial<PushRun> = {}): PushRun => ({
    repo,
    status,
    command: `git push`,
    output: ``,
    ...more,
});
const refusal = (repo: string): PushRun => run(repo, `failed`, { exitCode: 1, refusedBy: `hook`, reason: `typecheck failed`, finishedAt: 5_000 });

const COPY: ViewScope = { agent: `c1` };

// What the daemon says each repository's push is in each copy (the shared tree's under ``), changed by a case as the
// push goes. It answers every copy's at once (`git.pushes`).
const states = new Map<string, PushRun>();
const at = (repo: string, view: { readonly agent?: string } | undefined = undefined): string => `${view?.agent ?? ``}:${repo}`;
const rpc = fakeSandboxRpc({
    git: {
        pushState: ({ repo }, options) => Promise.resolve(states.get(at(repo, options?.context?.gitView)) ?? run(repo, `idle`)),
        pushes: (): Promise<GitPushes> =>
            Promise.resolve({
                pushes: [...states].map(([key, held]) => {
                    const agent = key.slice(0, key.indexOf(`:`));
                    return agent === `` ? { run: held } : { view: { agent }, run: held };
                }),
            }),
    },
});
const sandbox: PushSandbox = { rpc, onScreen: () => false, listsPushes: () => true };

// The shared tree's repositories as the Changes read has them, which a case moves as the world does.
const repos = ref<readonly RepoChanges[]>([]);
const ahead = (repo: string, commits: number): RepoChanges => ({
    repo,
    branch: `main`,
    conflicted: [],
    staged: [],
    unstaged: [],
    remote: { remote: `origin`, branch: `main`, upstream: `origin/main`, ahead: commits, behind: 0 },
});

let runner: { stop: () => void } | undefined;
const startRunner = (): void => {
    runner = inSetup(() => startPushVerdicts(sandbox, () => ({ repos })));
};
// The ledger's look for pushes after a reload (operations.ts `startOperationReattach`), filing what it finds as runs.
const reattach = (): Promise<void> =>
    findPushes(() => sandbox)({
        sandboxId: `alpha`,
        signal: new AbortController().signal,
        follow: ([repo, view], options) => void runOperation(PUSH_RUN(repo, view), options),
    });

beforeEach(() => {
    jest.useFakeTimers();
    resetSandboxScope();
    setPushedDomains([`git-runs`]);
});
afterEach(() => {
    runner?.stop();
    runner = undefined;
    jest.useRealTimers();
    forgetOperations();
    states.clear();
    repos.value = [];
});

it(`holds Push while a push found going after a reload runs, and asks about it when the hook refuses`, async () => {
    states.set(at(`web`), run(`web`, `running`));
    startRunner();
    await reattach();

    const flow = usePushFlow();
    // The rail's spinner and the Changes panel's held Push both read this.
    expect(flow.running.value).toBe(true);
    expect(flow.pending.value?.targets).toEqual([{ repo: `web`, pull: false, push: true }]);

    const refused = refusal(`web`);
    states.set(at(`web`), refused);
    await advanceTimersByTimeAsync(700);

    expect(flow.running.value).toBe(false);
    expect(flow.question.value).toMatchObject({ command: `git push` });
    expect(actionFailuresIn(SHARED_SCOPE).get(`web`)).toMatchObject({ detail: refusalSummary(refused), run: refused });
});

it(`brings back a refusal the sandbox still holds as the standing verdict, not as a new card`, async () => {
    states.set(at(`web`), refusal(`web`));
    startRunner();
    await advanceTimersByTimeAsync(0);

    const flow = usePushFlow();
    expect(flow.question.value).toBeUndefined();
    expect(flow.held.value?.push.targets).toEqual([{ repo: `web`, pull: false, push: true }]);
    expect(actionFailuresIn(SHARED_SCOPE).get(`web`)?.run).toEqual(refusal(`web`));
});

it(`retires the verdict once the repository has nothing left to send, with no panel and no rail`, async () => {
    states.set(at(`web`), refusal(`web`));
    repos.value = [ahead(`web`, 2)];
    startRunner();
    await advanceTimersByTimeAsync(0);
    const flow = usePushFlow();
    expect(flow.held.value).toMatchObject({ runs: [refusal(`web`)] });

    // Pushed from a terminal.
    repos.value = [ahead(`web`, 0)];
    await advanceTimersByTimeAsync(0);
    expect(flow.held.value).toBeUndefined();
    expect(actionFailuresIn(SHARED_SCOPE).has(`web`)).toBe(false);
});

// A push this window did not send names the terminal it runs in; the card and the rail offer it as for a push of its own.
it(`offers the terminal of a push found going, and of its refusal`, async () => {
    states.set(at(`web`), run(`web`, `running`, { session: `job-push` }));
    startRunner();
    await advanceTimersByTimeAsync(0);
    const flow = usePushFlow();
    expect(flow.terminal.value).toBe(`job-push`);

    // The daemon settles the run it named the terminal on.
    states.set(at(`web`), { ...refusal(`web`), session: `job-push` });
    await advanceTimersByTimeAsync(700);
    expect(flow.question.value).toMatchObject({ command: `git push` });
    expect(flow.terminal.value).toBe(`job-push`);
});

// Backing up pushes by itself while the reader is here: Push holds while it goes, but its refusal is the backup status's
// to say (BackupProblemNotices), which a failure filed here would hide.
it(`follows a push backing up starts while the reader is here, and leaves its refusal to the backup status`, async () => {
    startRunner();
    await advanceTimersByTimeAsync(0);
    const flow = usePushFlow();
    expect(flow.running.value).toBe(false);

    states.set(at(`root`), run(`root`, `running`, { sentBy: `backup` }));
    heardRuntimeDomains([`git-runs`]);
    await advanceTimersByTimeAsync(0);
    expect(flow.running.value).toBe(true);

    states.set(at(`root`), run(`root`, `failed`, { exitCode: 1, refusedBy: `remote`, reason: `non-fast-forward`, sentBy: `backup` }));
    await advanceTimersByTimeAsync(700);
    expect(flow.running.value).toBe(false);
    expect(flow.question.value).toBeUndefined();
    expect(actionFailuresIn(SHARED_SCOPE).has(`root`)).toBe(false);
});

it(`brings back no refusal backing up met, and a Push's refusal in a conversation's copy as that copy's verdict`, async () => {
    states.set(at(`root`), { ...refusal(`root`), sentBy: `backup` });
    states.set(at(`web`, COPY), { ...refusal(`web`), sentBy: `push` });
    startRunner();
    await advanceTimersByTimeAsync(0);

    const flow = usePushFlow();
    expect(flow.held.value?.push).toMatchObject({ view: COPY, targets: [{ repo: `web`, pull: false, push: true }] });
    expect(actionFailuresIn(COPY).get(`web`)?.run).toMatchObject({ repo: `web`, sentBy: `push` });
    expect(actionFailuresIn(SHARED_SCOPE).has(`root`)).toBe(false);
});
