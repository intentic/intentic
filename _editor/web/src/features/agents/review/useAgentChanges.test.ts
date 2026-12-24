import { STATE_DIR } from "@intentic/constants";
import { mocked } from "@intentic/testing/bun";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";

const stub = {
    // The app's one self-retiring receipt lane, so a test can tell an outcome from a failure by which channel it took.
    said: new Array<string>(),
    // Receipts for work that ended with nobody watching.
    reported: new Array<string>(),
    // The shared sentence both land presses take, held here so a test proves this one passes it through rather than
    // inventing its own wording.
    nothingLanded: `Nothing to land: this conversation's branch holds no work your workspace doesn't already have.`,
    // What the review asked the daemon to commit, in order.
    commits: new Array<unknown>(),
    // What the root repo's index already holds when a press reads it.
    staged: new Array<string>(),
    // The fixes the review asked the sandbox to queue, by conversation, and what it asked to have dropped.
    queuedFixes: new Array<string>(),
    droppedFixes: new Array<unknown>(),
};

jest.doMock("../../../workbench/notifications/notifications", () => ({
    useNotifications: () => ({
        say: (message: string) => stub.said.push(message),
        report: (receipt: { readonly title: string }) => stub.reported.push(receipt.title),
        // The ledger's receipt for a run that ended unwatched waits its turn behind the one showing (operationRun.ts).
        queue: (receipt: { readonly title: string }) => stub.reported.push(receipt.title),
    }),
}));
// The sandbox's list of queued fixes is the one cache entry the review writes: a press amends it as the push would.
jest.doMock("../../../lib/queryPersistence", () => ({
    queryClient: {
        fetchQuery: jest.fn(),
        setQueryData: (_key: unknown, change: (fixes: readonly QueuedFix[]) => readonly QueuedFix[]) => (heldFixes.value = change(heldFixes.value)),
        invalidateQueries: jest.fn(async () => undefined),
    },
    UNPERSISTED: `unpersisted`,
}));
jest.doMock("../../../client/sandbox/sandboxRpc", () => ({
    sandboxRpc: fakeSandboxRpc({
        git: {
            changes: async () => ({
                repos: [
                    {
                        repo: `root`,
                        conflicted: [],
                        staged: stub.staged.map((path) => ({ path, status: `modified` as const, additions: 1, deletions: 0 })),
                        unstaged: [],
                    },
                ],
            }),
            commit: async (input) => {
                stub.commits.push(input);
                return { committed: true };
            },
        },
        agents: {
            queueFix: async ({ id }) => {
                if (id === refusedQueue) {
                    throw new Error(`This conversation no longer works on a branch of its own.`);
                }
                stub.queuedFixes.push(id);
                return { id: `fix-${id}`, agent: id, queuedAt: 1, state: `waiting` };
            },
            queuedFixes: async () => ({ fixes: [...heldFixes.value] }),
            dropQueuedFix: async (input) => {
                stub.droppedFixes.push(input);
                return { ok: true };
            },
        },
    }),
}));
jest.doMock("../../../client/sandbox/useSandboxQuery", () => ({
    useSandboxQuery: (options: { readonly queryKey: { readonly value: readonly unknown[] } }) => ({
        query: {
            // The sandbox's list of queued fixes, set per case; the review's own diff has answered nothing.
            data: options.queryKey.value[0] === `agents.queuedFixes` ? heldFixes : { value: undefined },
            isFetching: { value: false },
            refetch: jest.fn(),
        },
        error: { value: undefined },
    }),
}));
jest.doMock("../../../models/fleet/agentActions", () => ({
    agentWork: (id: string) => `agents/${id}`,
    askAgentToResolve: jest.fn(),
    discardAgent: jest.fn(),
    invalidateAgentAction: jest.fn(async () => undefined),
    landAgent: jest.fn(),
    nothingLanded: () => stub.nothingLanded,
}));
// `agentById` answers from the card each case puts on the board: whether that card is in a turn is what an ask lives as
// long as. Read at call time, so the map below is in place by then.
jest.doMock("../../../models/fleet/useAgents", () => ({
    useAgents: () => ({ archive: jest.fn(), agentById: (id: string) => cards.value.get(id) }),
}));

import { effectScope, nextTick, ref, shallowRef } from "vue";
import { forgetOperations } from "../../../workbench/operations/operations";
import { askAgentToResolve, landAgent, type ResolveAsk } from "../../../models/fleet/agentActions";
import type { FleetAgent } from "../../../models/fleet/useAgents-fleet";
import type { LandResult } from "@intentic/sandbox-contract/schemas/agents";
import type { QueuedFix } from "@intentic/sandbox-contract/schemas/queued-fix";
import { SANDBOX_ROUTE_NAMES } from "@intentic/sandbox-contract";
import { setDaemonRoutes } from "../../../client/sandbox/useDaemonRoutes";
import { useAgentChanges } from "./useAgentChanges";
import { startQueuedFixes } from "./queuedFix";

const cards = shallowRef<ReadonlyMap<string, Pick<FleetAgent, "status" | "attention">>>(new Map());
// The queued fixes the sandbox holds, as its pushed list reads.
const heldFixes = shallowRef<readonly QueuedFix[]>([]);
// The one conversation whose queue the sandbox refuses.
const refusedQueue = `held-refused`;
const none = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };

// The queued fix and the ask's mark are finished by a runner above every route (shell/editorRunners.ts), not by the
// review: started here once, in a scope of its own as the registry starts it, for the whole file.
effectScope(true).run(startQueuedFixes);

afterEach(() => {
    forgetOperations();
    stub.said.length = 0;
    stub.reported.length = 0;
    stub.commits.length = 0;
    stub.staged.length = 0;
    stub.queuedFixes.length = 0;
    stub.droppedFixes.length = 0;
    cards.value = new Map();
    heldFixes.value = [];
});

const running = { status: `running`, attention: none } as const;
const conflicted = { status: `conflict`, attention: { ...none, conflict: true } } as const;
// Puts one card on the board and lets everything watching the roster hear it.
const stand = async (id: string, card: typeof running | typeof conflicted): Promise<void> => {
    cards.value = new Map([[id, card]]);
    await nextTick();
    await nextTick();
};
// A review opened and left again, as a reader walking away leaves it.
const opened = <T>(id: string, use: (review: ReturnType<typeof useAgentChanges>) => T): T => {
    const page = effectScope();
    const answer = page.run(() => use(useAgentChanges(ref(id))))!;
    page.stop();
    return answer;
};

beforeEach(() => {
    mocked(landAgent).mockReset().mockResolvedValue({ landed: true, changed: true });
    mocked(askAgentToResolve).mockReset().mockResolvedValue({ kind: `sent` });
});

// The rows are read off the branch and do not move on such a land, so an unsaid one looks exactly like one that worked.
it("says so when a land carried nothing, and stays quiet when it carried work", async () => {
    const changes = useAgentChanges(ref(`c1`));
    await changes.land();
    expect(stub.said).toEqual([]);
    mocked(landAgent).mockResolvedValue({ landed: true, changed: false });
    await changes.land();
    expect(stub.said).toEqual([stub.nothingLanded]);
});

// A refusal held by files a Sandbox page wrote: exactly those are committed, in the same press as the land. The commit
// takes the whole index, so with the owner's own work staged the press stops before committing or landing anything.
it("commits the settings files a refusal held before landing again, and refuses while other work is staged", async () => {
    const changes = useAgentChanges(ref(`c1`));
    const settings = [`${STATE_DIR}/config/roles.json`];

    await changes.land(`check`, undefined, false, settings);
    expect(stub.commits).toEqual([{ repo: `root`, message: `Settings: saved before landing`, stage: { paths: [`.intentic/config/roles.json`] } }]);
    expect(landAgent).toHaveBeenCalledTimes(1);

    await changes.land();
    expect(stub.commits).toHaveLength(1);
    expect(landAgent).toHaveBeenCalledTimes(2);

    stub.staged.push(...settings, `src/app.ts`);
    await changes.land(`check`, undefined, false, settings);
    expect(changes.actionError.value?.detail).toContain(`1 other change staged`);
    expect(stub.commits).toHaveLength(1);
    expect(landAgent).toHaveBeenCalledTimes(2);
});

// Landed work that left the workspace goes back with the next land, unless an agent took it out on purpose: then a plain
// land carries only the new work, and putting the rest back is the explicit Land again (cumulative).
it("re-lands work taken out after landing, but not work an agent took out on purpose", async () => {
    const gone = ref({ landedPresence: { landed: 3, present: 0 } });
    const taken = ref({ landedPresence: { landed: 3, present: 0, removedBy: { kind: `agent` as const, id: `tidy-1` } } });

    await useAgentChanges(ref(`gone`), undefined, gone).land();
    await useAgentChanges(ref(`taken`), undefined, taken).land();
    await useAgentChanges(ref(`taken`), undefined, taken).land(`check`, `cumulative`);
    expect(mocked(landAgent).mock.calls.map((call) => call[2])).toEqual([`cumulative`, `outstanding`, `cumulative`]);
});

// The mark shows on the press and lives exactly as long as the turn it started, however often the report is re-read.
it("asks at once when no turn is running, marked from the press until the turn it started is over", async () => {
    await stand(`asked-1`, conflicted);
    const changes = useAgentChanges(ref(`asked-1`));
    const answer = Promise.withResolvers<ResolveAsk>();
    mocked(askAgentToResolve).mockReturnValue(answer.promise);

    const press = changes.fixConflicts();
    expect([changes.asked.value, changes.fixQueued.value]).toEqual([true, false]);
    await stand(`asked-1`, running);
    answer.resolve({ kind: `sent` });
    await press;
    expect(changes.asked.value).toBe(true);
    await stand(`asked-1`, conflicted);
    expect(changes.asked.value).toBe(false);
});

it("drops the ask the moment the press turns out to have started no turn", async () => {
    const refused = useAgentChanges(ref(`asked-2`));
    mocked(askAgentToResolve).mockResolvedValue({ kind: `refused`, why: `A rebase can't reach this.` });
    await refused.fixConflicts();
    expect(refused.actionError.value).toMatchObject({ detail: `A rebase can't reach this.` });
    expect(refused.asked.value).toBe(false);

    // Good news is not an ask either, and takes the floating receipt rather than the panel's error line.
    const repaired = useAgentChanges(ref(`asked-3`));
    mocked(askAgentToResolve).mockResolvedValue({ kind: `settled`, why: `Ready to land.` });
    await repaired.fixConflicts();
    expect(repaired.asked.value).toBe(false);
    expect(repaired.actionError.value).toBeUndefined();
    expect(stub.said).toEqual([`Ready to land.`]);
});

// A sandbox from before it held the queue: this window keeps it, and its runner asks.
// compat(daemon<1.454.0): the agents.queueFix route
describe("in a sandbox that does not hold the queue", () => {
    const holding = new Set([`agents.queueFix`, `agents.queuedFixes`, `agents.dropQueuedFix`]);
    beforeEach(() => setDaemonRoutes(SANDBOX_ROUTE_NAMES.filter((name) => !holding.has(name))));
    afterEach(() => setDaemonRoutes(undefined));

    // The review is a page the reader leaves. A fix queued there used to be asked by a watch inside the page, so it never
    // went once the page closed; and the ask's mark came down only with the page open, so the review came back saying
    // "Fixing…" with Fix and Land hidden until a reload.
    it("asks a fix queued mid-turn once that turn ends, though the review was left, and lets the ask go with its own turn", async () => {
        await stand(`queued-1`, running);
        await opened(`queued-1`, async (review) => {
            await review.fixConflicts();
            expect(review.fixQueued.value).toBe(true);
        });
        expect(askAgentToResolve).not.toHaveBeenCalled();

        await stand(`queued-1`, conflicted);
        expect(mocked(askAgentToResolve).mock.calls).toEqual([[`queued-1`]]);
        await stand(`queued-1`, running);
        expect(opened(`queued-1`, (review) => [review.fixQueued.value, review.asked.value])).toEqual([false, true]);
        await stand(`queued-1`, conflicted);
        expect(opened(`queued-1`, (review) => [review.fixQueued.value, review.asked.value])).toEqual([false, false]);
        expect(askAgentToResolve).toHaveBeenCalledTimes(1);
    });

    // A refusal heard while nobody had the review open is a receipt, and the review opened again shows it.
    it("files a queued fix's refusal where the review reads it, and says it to a reader who left", async () => {
        await stand(`queued-2`, running);
        mocked(askAgentToResolve).mockResolvedValue({ kind: `refused`, why: `A rebase can't reach this.` });
        await opened(`queued-2`, (review) => review.fixConflicts());

        await stand(`queued-2`, conflicted);
        // The ask runs as a ledger run, whose end is several promise hops past the turn ending: a macrotask clears them all.
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(stub.reported).toHaveLength(1);
        expect(opened(`queued-2`, (review) => [review.actionError.value?.detail, review.asked.value])).toEqual([`A rebase can't reach this.`, false]);
    });

    it("drops a queued fix that was cancelled before the turn ended", async () => {
        await stand(`queued-3`, running);
        const changes = useAgentChanges(ref(`queued-3`));
        await changes.fixConflicts();
        changes.cancelFix();
        expect(changes.fixQueued.value).toBe(false);
        await stand(`queued-3`, conflicted);
        expect(askAgentToResolve).not.toHaveBeenCalled();
    });
});

// The sandbox keeps the queue and asks at the turn's end itself, so a reload or another window reads the same promise.
it("queues a fix pressed mid-turn with the sandbox, which asks it, and draws the review from its list", async () => {
    await stand(`held-1`, running);
    const changes = useAgentChanges(ref(`held-1`));
    await changes.fixConflicts();
    expect(stub.queuedFixes).toEqual([`held-1`]);
    expect(changes.fixQueued.value).toBe(true);

    changes.cancelFix();
    expect(changes.fixQueued.value).toBe(false);
    expect(stub.droppedFixes).toEqual([{ id: `held-1`, fix: `fix-held-1` }]);

    await changes.fixConflicts();
    await stand(`held-1`, conflicted);
    expect(askAgentToResolve).not.toHaveBeenCalled();
    heldFixes.value = [{ id: `fix-held-1`, agent: `held-1`, queuedAt: 1, state: `asked`, settledAt: 2 }];
    expect([changes.fixQueued.value, changes.asked.value]).toEqual([false, true]);
    heldFixes.value = [];
    expect(changes.asked.value).toBe(false);
});

it("keeps the sandbox's refusal of the queue on the review's error line", async () => {
    await stand(refusedQueue, running);
    const changes = useAgentChanges(ref(refusedQueue));
    await changes.fixConflicts();
    expect(changes.fixQueued.value).toBe(false);
    expect(changes.actionError.value).toMatchObject({ detail: `This conversation no longer works on a branch of its own.` });
});

// A fix the sandbox would not ask at the turn's end is the review's own press refused: a receipt to the reader wherever
// they are, the review's error line when opened, and then put away so the next window to connect does not say it again.
// A clash that went meanwhile is good news, said once. Somebody else's is left for their window.
it("says how a fix the sandbox held ended without asking, once, to whoever pressed it, and puts it away", async () => {
    const end = async (fix: Omit<QueuedFix, `queuedAt` | `settledAt`>): Promise<void> => {
        heldFixes.value = [{ queuedAt: 1, settledAt: 2, ...fix }];
        // Its outcome is a ledger run, whose start and end settle over several promises: a macrotask lets all of them run.
        await new Promise((resolve) => setTimeout(resolve, 0));
    };
    await end({ id: `fix-3`, agent: `held-3`, state: `refused`, why: `workspace`, files: 2 });
    expect(stub.reported).toHaveLength(1);
    expect(useAgentChanges(ref(`held-3`)).actionError.value?.detail).toContain(`all 2 blocked files are held by your own uncommitted edits`);
    expect(stub.droppedFixes).toEqual([{ id: `held-3`, fix: `fix-3` }]);
    expect(heldFixes.value).toEqual([]);

    await end({ id: `fix-4`, agent: `held-4`, state: `withdrawn`, why: `resolved` });
    expect(stub.said).toHaveLength(1);

    await end({ id: `fix-5`, agent: `held-5`, by: `someone@example.com`, state: `failed`, reason: `Archived.` });
    expect([stub.reported.length, stub.said.length, stub.droppedFixes.length]).toEqual([1, 1, 2]);
});

// A land runs to the end of the daemon's apply, minutes on a large branch. The press is the card's, not the page's: the
// review opened again finds it still landing and refuses a second press, and one that ended while nobody watched leaves
// the files it marked for the review to show.
it("keeps a land through the review that pressed it closing, and refuses a second press meanwhile", async () => {
    const answer = Promise.withResolvers<LandResult>();
    mocked(landAgent).mockReturnValue(answer.promise);
    const pressed = opened(`long`, (review) => review.land(`merge`));

    const busy = await opened(`long`, async (review) => {
        const held = review.actionBusy.value;
        await review.land();
        return held;
    });
    expect(busy).toBe(true);
    expect(landAgent).toHaveBeenCalledTimes(1);

    const resolving = [{ repo: `root`, paths: [`src/app.ts`] }];
    answer.resolve({ landed: true, changed: true, resolving });
    await pressed;
    expect(stub.reported).toHaveLength(1);
    expect(opened(`long`, (review) => [review.actionBusy.value, review.resolving.value])).toEqual([false, resolving]);
});

// A land pressed anywhere else (the board, another window) draws the card `landing`; the review holds its presses on that too.
it("holds the review's presses while the card reads landing", async () => {
    const changes = useAgentChanges(ref(`elsewhere`), undefined, ref({ landedPresence: undefined, status: `landing` }));
    expect(changes.actionBusy.value).toBe(true);
    await changes.land();
    expect(landAgent).not.toHaveBeenCalled();
});
