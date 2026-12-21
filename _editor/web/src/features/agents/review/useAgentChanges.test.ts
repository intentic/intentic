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
            // What the daemon last answered for agents.diff, or its list of queued fixes, set per case; read at call
            // time, like `cards` below.
            data: options.queryKey.value[0] === `agents.queuedFixes` ? heldFixes : answered,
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
    useAgents: () => ({ archive: jest.fn(), setAutoLand: jest.fn(), agentById: (id: string) => cards.value.get(id) }),
}));

import { effectScope, nextTick, ref, shallowRef } from "vue";
import { forgetOperations } from "../../../workbench/operations/operations";
import { askAgentToResolve, landAgent, type ResolveAsk } from "../../../models/fleet/agentActions";
import type { FleetAgent } from "../../../models/fleet/useAgents-fleet";
import type { AgentChange, AgentChanges } from "@intentic/sandbox-contract/schemas/git/git";
import type { QueuedFix } from "@intentic/sandbox-contract/schemas/queued-fix";
import { SANDBOX_ROUTE_NAMES } from "@intentic/sandbox-contract";
import { setDaemonRoutes } from "../../../client/sandbox/useDaemonRoutes";
import { useAgentChanges } from "./useAgentChanges";
import { startQueuedFixes } from "./queuedFix";

const cards = shallowRef<ReadonlyMap<string, Pick<FleetAgent, "status" | "attention">>>(new Map());
const answered = shallowRef<AgentChanges | undefined>(undefined);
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
    answered.value = undefined;
    heldFixes.value = [];
});

it("isolates viewed files when agent ids name object prototype properties", () => {
    const prototype = useAgentChanges(ref(`__proto__`));
    const constructor = useAgentChanges(ref(`constructor`));

    prototype.setViewed([{ key: `root/src/prototype.ts`, version: `1` }], true);
    expect([...prototype.marks.value.keys()]).toEqual([`root/src/prototype.ts`]);
    expect([...constructor.marks.value.keys()]).toEqual([]);

    constructor.setViewed([{ key: `root/src/constructor.ts`, version: `1` }], true);
    prototype.setViewed([{ key: `root/src/prototype.ts`, version: `1` }], false);

    expect([...prototype.marks.value.keys()]).toEqual([]);
    expect([...constructor.marks.value.keys()]).toEqual([`root/src/constructor.ts`]);
});

// The resumable review (docs/user-stories/04-work/03-review-and-land-an-agents-work.md): a tick holds through leaving the
// review and through the re-reads that arrive about once a second while files land, and goes, said as changed, only when
// the agent changes that file again, even by rewording a line it had already changed, which leaves both counts as they were.
it("keeps a reviewed file ticked until the agent changes that file again", () => {
    const row = (path: string, revision: string, landed = false): AgentChange => ({ path, status: `modified`, additions: 1, deletions: 1, landed, revision });
    const answer = (...changes: AgentChange[]): AgentChanges => ({ repos: [{ repo: `root`, changes, modules: [] }], absorbed: 0 });
    const [a, b] = [JSON.stringify([`root`, `src/a.ts`]), JSON.stringify([`root`, `src/b.ts`])];
    answered.value = answer(row(`src/a.ts`, `a1`), row(`src/b.ts`, `b1`));

    const first = effectScope();
    const opened = first.run(() => useAgentChanges(ref(`marks-1`)))!;
    opened.setViewed(opened.files.value, true);
    first.stop();

    const back = effectScope();
    const changes = back.run(() => useAgentChanges(ref(`marks-1`)))!;
    answered.value = answer(row(`src/a.ts`, `a1`, true), row(`src/b.ts`, `b1`));
    expect([...changes.viewed.value]).toEqual([a, b]);

    answered.value = answer(row(`src/a.ts`, `a2`, true), row(`src/b.ts`, `b1`));
    expect([...changes.viewed.value]).toEqual([b]);
    expect([...changes.changed.value]).toEqual([a]);
    expect(changes.viewedCount.value).toBe(1);

    changes.setViewed(changes.files.value.filter((file) => file.key === a), true);
    expect([...changes.viewed.value]).toEqual([a, b]);
    expect([...changes.changed.value]).toEqual([]);
    back.stop();
});

// Merged-and-nothing-moved is the one land outcome the review cannot show for itself: its rows are read off the branch
// and do not move, so an unsaid one leaves the press looking exactly like one that worked. It is an outcome, not a
// declined mutation, so it takes the floating receipt rather than the panel's error line.
it("says so when a land carried nothing, and stays quiet when it carried work", async () => {
    const changes = useAgentChanges(ref(`c1`));

    mocked(landAgent).mockResolvedValue({ landed: true, changed: true });
    await changes.land();
    expect(stub.said).toEqual([]);

    mocked(landAgent).mockResolvedValue({ landed: true, changed: false });
    await changes.land();
    expect(stub.said).toEqual([stub.nothingLanded]);
});

// A refusal held by files a Sandbox page wrote (AgentConflictReport's one press): exactly those are committed first, in
// the same press as the land; every other land commits nothing.
it("commits the settings files a refusal held before landing again, and nothing on an ordinary land", async () => {
    const changes = useAgentChanges(ref(`c1`));
    mocked(landAgent).mockClear();
    mocked(landAgent).mockResolvedValue({ landed: true, changed: true });

    await changes.land(`check`, undefined, false, [`${STATE_DIR}/config/roles.json`]);
    expect(stub.commits).toEqual([{ repo: `root`, message: `Settings: saved before landing`, stage: { paths: [`.intentic/config/roles.json`] } }]);
    expect(mocked(landAgent)).toHaveBeenCalledTimes(1);

    await changes.land();
    expect(stub.commits).toHaveLength(1);
    expect(mocked(landAgent)).toHaveBeenCalledTimes(2);
});

// Landed work that left the workspace goes back with the next land, unless an agent took it out on purpose: then a plain
// land carries only the new work, and putting the rest back is the explicit Land again (cumulative).
it("re-lands work taken out after landing, but not work an agent took out on purpose", async () => {
    mocked(landAgent).mockClear();
    mocked(landAgent).mockResolvedValue({ landed: true, changed: true });
    const gone = ref({ landedPresence: { landed: 3, present: 0 } });
    const taken = ref({ landedPresence: { landed: 3, present: 0, removedBy: { kind: `agent` as const, id: `tidy-1` } } });

    await useAgentChanges(ref(`gone`), undefined, gone).land();
    await useAgentChanges(ref(`taken`), undefined, taken).land();
    await useAgentChanges(ref(`taken`), undefined, taken).land(`check`, `cumulative`);
    expect(mocked(landAgent).mock.calls.map((call) => call[2])).toEqual([`cumulative`, `outstanding`, `cumulative`]);
});

// The commit takes the whole index, so the owner's own staged work would ride along under "Settings: saved before
// landing": the press stops before staging anything and says why, and the land does not run.
it("refuses to save the settings files while other work is staged, and lands nothing", async () => {
    const changes = useAgentChanges(ref(`c1`));
    mocked(landAgent).mockClear();
    stub.staged.push(`${STATE_DIR}/config/roles.json`, `src/app.ts`);

    await changes.land(`check`, undefined, false, [`${STATE_DIR}/config/roles.json`]);
    expect(changes.actionError.value?.detail).toContain(`1 other change staged`);
    expect(stub.commits).toEqual([]);
    expect(mocked(landAgent)).not.toHaveBeenCalled();
});

// The ask is the review's "the agent is on it" line, and it has to show on the press: the turn it starts is drawn at
// once (useAgents-provisional), and a panel still offering the ladder beside a card already in Active reads as two
// answers to one question. It lives exactly as long as that turn, however often the report is re-read under it.
it("marks the ask on the press and keeps it for the turn it started, then lets it go with that turn", async () => {
    const changes = useAgentChanges(ref(`asked-1`));
    let answer: (ask: ResolveAsk) => void = () => undefined;
    mocked(askAgentToResolve).mockImplementation(() => new Promise((settle) => (answer = settle)));

    const press = changes.askResolve();
    expect(changes.asked.value).toBe(true);

    cards.value = new Map([[`asked-1`, { status: `running`, attention: none }]]);
    await nextTick();
    answer({ kind: `sent` });
    await press;
    expect(changes.asked.value).toBe(true);

    cards.value = new Map([[`asked-1`, { status: `conflict`, attention: { ...none, conflict: true } }]]);
    await nextTick();
    expect(changes.asked.value).toBe(false);
});

it("drops the ask the moment the press turns out to have started no turn", async () => {
    const refused = useAgentChanges(ref(`asked-2`));
    mocked(askAgentToResolve).mockResolvedValue({ kind: `refused`, why: `A rebase can't reach this.` });
    await refused.askResolve();
    expect(refused.actionError.value).toMatchObject({ title: `Couldn't ask the agent to resolve it.`, detail: `A rebase can't reach this.` });
    expect(refused.asked.value).toBe(false);

    // Good news is not an ask either, and takes the floating receipt rather than the panel's error line.
    const repaired = useAgentChanges(ref(`asked-3`));
    mocked(askAgentToResolve).mockResolvedValue({ kind: `settled`, why: `Nothing is blocking this any more: it's ready to land.` });
    await repaired.askResolve();
    expect(repaired.asked.value).toBe(false);
    expect(stub.said).toEqual([`Nothing is blocking this any more: it's ready to land.`]);
});

// A sandbox from before it held the queue: this window keeps it, and its runner asks.
// compat(daemon<1.454.0): the agents.queueFix route
describe("in a sandbox that does not hold the queue", () => {
    const holding = new Set([`agents.queueFix`, `agents.queuedFixes`, `agents.dropQueuedFix`]);
    beforeEach(() => setDaemonRoutes(SANDBOX_ROUTE_NAMES.filter((name) => !holding.has(name))));
    afterEach(() => setDaemonRoutes(undefined));

    // A fix pressed while a turn runs used to be a disabled button with the reason in a tooltip. Now it waits: nothing is
    // said into the running turn, and the ask goes the moment that turn ends, unless it was taken back first.
    it("queues a fix pressed mid-turn and asks once the turn ends", async () => {
        cards.value = new Map([[`queued-1`, { status: `running`, attention: none }]]);
        const changes = useAgentChanges(ref(`queued-1`));
        mocked(askAgentToResolve).mockClear();
        mocked(askAgentToResolve).mockResolvedValue({ kind: `sent` });
        await nextTick();

        await changes.fixConflicts();
        expect(changes.fixQueued.value).toBe(true);
        expect(askAgentToResolve).not.toHaveBeenCalled();

        cards.value = new Map([[`queued-1`, { status: `conflict`, attention: { ...none, conflict: true } }]]);
        await nextTick();
        await nextTick();
        expect(changes.fixQueued.value).toBe(false);
        expect(askAgentToResolve).toHaveBeenCalledTimes(1);
    });

    // The review is a page the reader leaves, for the board or another agent's review. A fix queued there used to be asked by
    // a watch inside the page, so it never went once the page closed; and the ask's mark came down only with the page open,
    // so the review came back saying "Fixing…" with Fix and Land hidden until a reload.
    it("asks a queued fix when its turn ends after the review was left, and lets the ask go with the turn it started", async () => {
        cards.value = new Map([[`queued-4`, { status: `running`, attention: none }]]);
        mocked(askAgentToResolve).mockClear();
        mocked(askAgentToResolve).mockResolvedValue({ kind: `sent` });
        const left = effectScope();
        const review = left.run(() => useAgentChanges(ref(`queued-4`)))!;
        await nextTick();
        await review.fixConflicts();
        left.stop();

        cards.value = new Map([[`queued-4`, { status: `conflict`, attention: { ...none, conflict: true } }]]);
        await nextTick();
        await nextTick();
        expect(askAgentToResolve).toHaveBeenCalledTimes(1);
        expect(askAgentToResolve).toHaveBeenCalledWith(`queued-4`);

        cards.value = new Map([[`queued-4`, { status: `running`, attention: none }]]);
        await nextTick();
        cards.value = new Map([[`queued-4`, { status: `conflict`, attention: { ...none, conflict: true } }]]);
        await nextTick();
        const back = effectScope();
        const again = back.run(() => useAgentChanges(ref(`queued-4`)))!;
        expect(again.fixQueued.value).toBe(false);
        expect(again.asked.value).toBe(false);
        expect(askAgentToResolve).toHaveBeenCalledTimes(1);
        back.stop();
    });

    it("lets an ask go with the turn it started though the review was closed when that turn ended", async () => {
        mocked(askAgentToResolve).mockResolvedValue({ kind: `sent` });
        const left = effectScope();
        await left.run(() => useAgentChanges(ref(`asked-4`)))!.askResolve();
        cards.value = new Map([[`asked-4`, { status: `running`, attention: none }]]);
        await nextTick();
        left.stop();

        cards.value = new Map([[`asked-4`, { status: `conflict`, attention: { ...none, conflict: true } }]]);
        await nextTick();
        const back = effectScope();
        expect(back.run(() => useAgentChanges(ref(`asked-4`)))!.asked.value).toBe(false);
        back.stop();
    });

    // The queued ask is the review's own press, filed under its key: a refusal heard while nobody had the review open is a
    // receipt, and the review opened again shows it on its error line.
    it("files a queued fix's refusal where the review reads it, and says it to a reader who left", async () => {
        cards.value = new Map([[`queued-5`, { status: `running`, attention: none }]]);
        mocked(askAgentToResolve).mockResolvedValue({ kind: `refused`, why: `A rebase can't reach this.` });
        const left = effectScope();
        await left.run(() => useAgentChanges(ref(`queued-5`)))!.fixConflicts();
        left.stop();

        cards.value = new Map([[`queued-5`, { status: `conflict`, attention: { ...none, conflict: true } }]]);
        // The ask runs as a ledger run, whose end is several promise hops past the turn ending: a macrotask clears them all.
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(stub.reported).toEqual([`Couldn't ask the agent to resolve it.`]);
        const back = effectScope();
        const again = back.run(() => useAgentChanges(ref(`queued-5`)))!;
        expect(again.actionError.value).toMatchObject({ detail: `A rebase can't reach this.` });
        expect(again.asked.value).toBe(false);
        back.stop();
    });

    it("drops a queued fix that was cancelled before the turn ended", async () => {
        cards.value = new Map([[`queued-2`, { status: `running`, attention: none }]]);
        const changes = useAgentChanges(ref(`queued-2`));
        mocked(askAgentToResolve).mockClear();
        await nextTick();

        await changes.fixConflicts();
        changes.cancelFix();
        expect(changes.fixQueued.value).toBe(false);

        cards.value = new Map([[`queued-2`, { status: `conflict`, attention: { ...none, conflict: true } }]]);
        await nextTick();
        await nextTick();
        expect(askAgentToResolve).not.toHaveBeenCalled();
    });
});

// The queue used to be this window's, gone with a reload and unseen by any other window. The sandbox keeps it now and
// asks at the turn's end itself: the review records the press there and draws "Queued", then "Fixing…", from its list.
it("queues a fix pressed mid-turn with the sandbox, which asks it, and draws the review from its list", async () => {
    cards.value = new Map([[`held-1`, { status: `running`, attention: none }]]);
    mocked(askAgentToResolve).mockClear();
    const changes = useAgentChanges(ref(`held-1`));

    await changes.fixConflicts();
    expect(stub.queuedFixes).toEqual([`held-1`]);
    expect(changes.fixQueued.value).toBe(true);

    // The turn ends: the sandbox asks, not this window.
    cards.value = new Map([[`held-1`, { status: `conflict`, attention: { ...none, conflict: true } }]]);
    await nextTick();
    await nextTick();
    expect(askAgentToResolve).not.toHaveBeenCalled();

    heldFixes.value = [{ id: `fix-held-1`, agent: `held-1`, queuedAt: 1, state: `asked`, settledAt: 2 }];
    expect(changes.fixQueued.value).toBe(false);
    expect(changes.asked.value).toBe(true);
    // The turn it started is over.
    heldFixes.value = [];
    expect(changes.asked.value).toBe(false);
});

it("takes a queued fix back from the sandbox, naming the one it queued", async () => {
    cards.value = new Map([[`held-2`, { status: `running`, attention: none }]]);
    const changes = useAgentChanges(ref(`held-2`));
    await changes.fixConflicts();

    changes.cancelFix();
    expect(changes.fixQueued.value).toBe(false);
    expect(stub.droppedFixes).toEqual([{ id: `held-2`, fix: `fix-held-2` }]);
});

it("keeps the sandbox's refusal of the queue on the review's error line", async () => {
    cards.value = new Map([[refusedQueue, { status: `running`, attention: none }]]);
    const changes = useAgentChanges(ref(refusedQueue));

    await changes.fixConflicts();
    expect(changes.fixQueued.value).toBe(false);
    expect(changes.actionError.value).toMatchObject({
        title: `Couldn't ask the agent to resolve it.`,
        detail: `This conversation no longer works on a branch of its own.`,
    });
});

// A fix the sandbox would not ask at the turn's end (only the person's own edits block it) is the review's own press
// refused: a receipt to the reader wherever they are, the review's error line when opened, and then put away so the
// next window to connect does not say it again. A clash that went meanwhile is good news, said once.
it("says how a fix the sandbox held ended without asking, where the review reads it, and puts it away", async () => {
    heldFixes.value = [{ id: `fix-held-3`, agent: `held-3`, queuedAt: 1, state: `refused`, why: `workspace`, files: 2, settledAt: 2 }];
    // Its outcome is a ledger run, whose start and end settle over several promises: a macrotask lets all of them run.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stub.reported).toEqual([`Couldn't ask the agent to resolve it.`]);
    expect(useAgentChanges(ref(`held-3`)).actionError.value).toMatchObject({
        detail: `A rebase can't reach this: all 2 blocked files are held by your own uncommitted edits. Commit them, then land again.`,
    });
    expect(stub.droppedFixes).toEqual([{ id: `held-3`, fix: `fix-held-3` }]);
    expect(heldFixes.value).toEqual([]);

    heldFixes.value = [{ id: `fix-held-4`, agent: `held-4`, queuedAt: 1, state: `withdrawn`, why: `resolved`, settledAt: 2 }];
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stub.said).toEqual([`Nothing is blocking this any more: it's ready to land.`]);
    expect(stub.reported).toHaveLength(1);
});

// Whoever pressed it hears how it went; another person's window leaves it for theirs.
it("leaves an ending pressed by somebody else for their window", async () => {
    heldFixes.value = [{ id: `fix-held-5`, agent: `held-5`, queuedAt: 1, by: `someone@example.com`, state: `failed`, reason: `Archived.`, settledAt: 2 }];
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stub.reported).toEqual([]);
    expect(stub.droppedFixes).toEqual([]);
});

// With no turn running there is nothing to wait for: the press is the ask.
it("asks at once when no turn is running", async () => {
    cards.value = new Map([[`queued-3`, { status: `conflict`, attention: { ...none, conflict: true } }]]);
    const changes = useAgentChanges(ref(`queued-3`));
    mocked(askAgentToResolve).mockClear();
    mocked(askAgentToResolve).mockResolvedValue({ kind: `sent` });
    await nextTick();

    await changes.fixConflicts();
    expect(changes.fixQueued.value).toBe(false);
    expect(askAgentToResolve).toHaveBeenCalledTimes(1);
});

// A land runs to the end of the daemon's apply, minutes on a large branch, and the review that pressed it is a page the
// reader leaves. The press is the card's, not the page's: the review opened again finds it still landing and refuses a
// second press, and a land that ended while nobody watched leaves the files it marked for the review to show.
it("keeps a land through the review that pressed it closing, and refuses a second press meanwhile", async () => {
    mocked(landAgent).mockClear();
    let answer: (result: { landed: boolean; changed: boolean; resolving?: { repo: string; paths: string[] }[] }) => void = () => undefined;
    mocked(landAgent).mockImplementation(() => new Promise((settle) => (answer = settle)));

    const first = effectScope();
    const pressed = first.run(() => useAgentChanges(ref(`long`)))!.land(`merge`);
    first.stop();

    const back = effectScope();
    const changes = back.run(() => useAgentChanges(ref(`long`)))!;
    expect(changes.actionBusy.value).toBe(true);
    await changes.land();
    expect(mocked(landAgent)).toHaveBeenCalledTimes(1);
    back.stop();

    answer({ landed: true, changed: true, resolving: [{ repo: `root`, paths: [`src/app.ts`] }] });
    await pressed;
    expect(stub.reported).toEqual([`Landed Untitled agent in your workspace`]);
    const later = effectScope();
    const review = later.run(() => useAgentChanges(ref(`long`)))!;
    expect(review.actionBusy.value).toBe(false);
    expect(review.resolving.value).toEqual([{ repo: `root`, paths: [`src/app.ts`] }]);
    later.stop();
});

// The board's provisional claim draws a land pressed anywhere (the board, another window) as `landing` on the card;
// the review holds its presses on that too.
it("holds the review's presses while the card reads landing", async () => {
    mocked(landAgent).mockClear();
    const changes = useAgentChanges(ref(`elsewhere`), undefined, ref({ landedPresence: undefined, status: `landing` }));
    expect(changes.actionBusy.value).toBe(true);
    await changes.land();
    expect(mocked(landAgent)).not.toHaveBeenCalled();
});
