// A PUSH FOUND AGAIN, as the ledger's look for it after a reload or a closed window, and as the push-verdicts runner
// follows one that starts while the reader is on the sandbox: every push going, from any copy, is followed under its
// copy's key until the daemon's verdict, and nothing else is.
import { resetSandboxScope } from "@intentic/extension-api";
import type { PushRun } from "@intentic/sandbox-contract/schemas/git/git";
import type { GitPushes } from "@intentic/sandbox-contract/schemas/git/git-pushes";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { computed, ref } from "vue";
import { SHARED_SCOPE, type ViewScope } from "../../../app/workspaceScope";
import { heardRuntimeDomains, setPushedDomains } from "../../../client/sandbox/daemon/runtimePushes";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";
import { forgetOperations, operationAt, runOperation } from "../../../workbench/operations/operations";
import { refusalSummary } from "./refusalSummary";
import { findPushes, followPushes, PUSH_RUN, type PushSandbox, sendPush } from "./pushOperation";

const run = (repo: string, status: PushRun[`status`], more: Partial<PushRun> = {}): PushRun => ({ repo, status, command: `git push`, output: ``, ...more });

const COPY: ViewScope = { agent: `c1` };

// What the daemon says each repository's push is in each copy, changed by the test as the push goes.
const states = new Map<string, PushRun>();
const stateKey = (repo: string, view: { readonly agent?: string } | undefined): string => `${view?.agent ?? ``}:${repo}`;
const pushState = jest.fn((input: { repo: string }, options?: { context?: { gitView?: { readonly agent?: string } } }): Promise<PushRun> =>
    Promise.resolve(states.get(stateKey(input.repo, options?.context?.gitView)) ?? run(input.repo, `idle`)),
);
const pushes = (): Promise<GitPushes> =>
    Promise.resolve({
        pushes: [...states].map(([key, held]) => {
            const agent = key.slice(0, key.indexOf(`:`));
            return agent === `` ? { run: held } : { view: { agent }, run: held };
        }),
    });
// A daemon that answers every copy's pushes at once (`lists`), or one from before, asked repository by repository.
const sandboxOf = (lists: boolean): PushSandbox => ({
    rpc: fakeSandboxRpc({ git: { repos: () => Promise.resolve({ repos: [`root`, `web`, `api`] }), pushState, pushes } }),
    onScreen: () => false,
    listsPushes: () => lists,
});

// The ledger's own follow, as it files work found again under the family's key.
const look = (sandbox: PushSandbox, signal = new AbortController().signal): Promise<void> =>
    findPushes(() => sandbox)({ sandboxId: `alpha`, signal, follow: ([repo, view], options) => void runOperation(PUSH_RUN(repo, view), options) });

beforeEach(() => {
    jest.useFakeTimers();
    resetSandboxScope();
});

afterEach(() => {
    jest.useRealTimers();
    forgetOperations();
    states.clear();
    pushState.mockClear();
});

it(`follows each repository still pushing to the push's verdict, and leaves the others alone`, async () => {
    states.set(stateKey(`web`, undefined), run(`web`, `running`));
    await look(sandboxOf(false));
    expect(operationAt(PUSH_RUN(`web`))).toMatchObject({ state: `running`, what: `Pushing web` });
    expect(operationAt(PUSH_RUN(`api`))).toBeUndefined();
    expect(operationAt(PUSH_RUN(`root`))).toBeUndefined();

    const went = run(`web`, `passed`, { exitCode: 0 });
    states.set(stateKey(`web`, undefined), went);
    await advanceTimersByTimeAsync(700);
    expect(operationAt(PUSH_RUN(`web`))).toMatchObject({ state: `done`, value: went });
});

it(`keeps a refused push's reason and its settled run as the run's failure`, async () => {
    states.set(stateKey(`web`, undefined), run(`web`, `running`));
    await look(sandboxOf(false));
    const refused = run(`web`, `failed`, { exitCode: 1, refusedBy: `remote`, reason: `non-fast-forward` });
    states.set(stateKey(`web`, undefined), refused);
    await advanceTimersByTimeAsync(700);
    expect(operationAt(PUSH_RUN(`web`))?.failure).toEqual({ notice: { tone: `danger`, title: `Push failed`, detail: refusalSummary(refused) }, run: refused });
});

// An agent's copy keeps its own pushes; a daemon that lists every copy's names the copy, and the push is followed there,
// under a key of its own beside the shared tree's push of the same repository.
it(`follows a push going in a conversation's copy under that copy's key, read from that copy, terminal and all`, async () => {
    states.set(stateKey(`web`, COPY), run(`web`, `running`, { session: `job-push` }));
    await look(sandboxOf(true));
    expect(operationAt(PUSH_RUN(`web`))).toBeUndefined();
    expect(operationAt(PUSH_RUN(`web`, COPY))).toMatchObject({ state: `running`, progress: { repo: `web`, view: COPY } });
    await advanceTimersByTimeAsync(0);
    expect(pushState).toHaveBeenCalledWith({ repo: `web` }, { context: { gitView: COPY } });
    expect(operationAt(PUSH_RUN(`web`, COPY))?.progress?.run?.session).toBe(`job-push`);

    const refused = run(`web`, `failed`, { exitCode: 1, refusedBy: `hook`, reason: `tests failed`, session: `job-push` });
    states.set(stateKey(`web`, COPY), refused);
    await advanceTimersByTimeAsync(700);
    expect(operationAt(PUSH_RUN(`web`, COPY))).toMatchObject({ state: `failed`, failure: { run: refused } });
});

// A push this window did not send, started while the reader is on the sandbox (backing up by itself, another computer),
// is followed from the daemon's word that a push moved, not only once a reload looks.
it(`follows a push that starts while the reader is on the sandbox, from the daemon's word that one moved`, async () => {
    setPushedDomains([`git-runs`]);
    const on = new AbortController();
    void followPushes(sandboxOf(true), on.signal);
    await advanceTimersByTimeAsync(0);
    expect(operationAt(PUSH_RUN(`root`))).toBeUndefined();

    states.set(stateKey(`root`, undefined), run(`root`, `running`, { sentBy: `backup` }));
    heardRuntimeDomains([`git-runs`]);
    await advanceTimersByTimeAsync(0);
    expect(operationAt(PUSH_RUN(`root`))).toMatchObject({ state: `running`, progress: { repo: `root`, view: SHARED_SCOPE } });

    on.abort();
    states.set(stateKey(`api`, undefined), run(`api`, `running`));
    heardRuntimeDomains([`git-runs`]);
    await advanceTimersByTimeAsync(0);
    expect(operationAt(PUSH_RUN(`api`))).toBeUndefined();
});

// compat(daemon<1.454.0): git.pushes; such a daemon does not say what sent a push, so none is followed as it starts
it(`follows nothing as it starts on a daemon that cannot list every copy's pushes`, async () => {
    setPushedDomains([`git-runs`]);
    states.set(stateKey(`root`, undefined), run(`root`, `running`));
    await followPushes(sandboxOf(false), new AbortController().signal);
    expect(operationAt(PUSH_RUN(`root`))).toBeUndefined();
});

// The push itself, as usePushRun's watcher runs it: its run as it goes, and its start.
const watcherOf = (start: () => Promise<PushRun>) => {
    const now = ref(run(`web`, `idle`));
    return { now, watcher: { run: computed(() => now.value), start } };
};

// A push pressed here is a run under the same key, so a second window, and this one after a reload, holds Push while it
// goes; a push already followed there is joined, not sent twice.
it(`sends a push as a run under its copy's key, its terminal told as it goes, and joins one already going there`, async () => {
    let answer: (settled: PushRun) => void = () => undefined;
    const start = jest.fn(() => new Promise<PushRun>((resolve) => (answer = resolve)));
    const { now, watcher } = watcherOf(start);
    const sent = sendPush(`web`, COPY, watcher);
    expect(operationAt(PUSH_RUN(`web`, COPY))?.state).toBe(`running`);
    now.value = run(`web`, `running`, { session: `job-push` });
    await advanceTimersByTimeAsync(0);
    expect(operationAt(PUSH_RUN(`web`, COPY))?.progress).toEqual({ repo: `web`, view: COPY, run: now.value });

    const again = sendPush(`web`, COPY, watcher);
    const went = run(`web`, `passed`, { exitCode: 0 });
    answer(went);
    expect(await sent).toEqual(went);
    expect(await again).toEqual(went);
    expect(start).toHaveBeenCalledTimes(1);
    expect(operationAt(PUSH_RUN(`web`))).toBeUndefined();
});

it(`answers a refused send with the run it settled as`, async () => {
    const refused = run(`web`, `failed`, { exitCode: 1, refusedBy: `hook`, reason: `typecheck failed` });
    expect(await sendPush(`web`, SHARED_SCOPE, watcherOf(() => Promise.resolve(refused)).watcher)).toEqual(refused);
    expect(operationAt(PUSH_RUN(`web`))).toMatchObject({ state: `failed`, failure: { run: refused } });
});

it(`follows nothing once the look is called off`, async () => {
    states.set(stateKey(`web`, undefined), run(`web`, `running`));
    const off = new AbortController();
    off.abort();
    await look(sandboxOf(true), off.signal);
    expect(operationAt(PUSH_RUN(`web`))).toBeUndefined();
});
