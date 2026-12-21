import { resetSandboxScope } from "@intentic/extension-api";
import { waitFor } from "@intentic/testing/bun";
import { fakeSandboxRpc } from "../../testing/sandboxRpcFake";

// canArchive is pure, but the fleet store it lives beside pulls useChat and the app shell at import time. These
// mocks cut the edges that reach `window.env` (analytics, sandbox client) without touching what's tested.
jest.doMock("../../app/analytics", () => ({ track: jest.fn(), replaySessionId: () => undefined, noteTurnCompleted: jest.fn() }));
jest.doMock("../../client/sandbox/useSandbox", () => {
    return { useSandbox: () => ({ activeSandboxId: ref<string | undefined>(undefined), reachable: ref(false) }) };
});
// Pins the scoping rule to a fixed id so assertions below can spell out the whole key.
jest.doMock("../../app/storage/activeSandbox", () => ({ activeSandboxId: ref<string | undefined>(undefined), sandboxKey: (...parts: unknown[]) => [...parts, `sbx-1`] }));
jest.doMock("../../client/sandbox/sandboxClient", () => ({ sandboxJson: jest.fn(), sandboxRequest: jest.fn() }));
// The rail's Attention count asks whether the reader runs the sandbox (useAgents-fleet.ts); an owner hears every card.
jest.doMock("../../client/sandbox/access/useAccess", () => ({
    useAccess: () => ({ known: { value: true }, tier: { value: `owner` }, can: () => true, refusal: () => undefined, holds: () => true }),
}));
// The fleet's daemon calls, one mock per procedure a case can reach. resetDaemon handles them as the one seam they used
// to be: reset together, each answering `answer` until a case queues its own.
const daemon = {
    list: jest.fn(),
    archived: jest.fn(),
    seen: jest.fn(),
    archive: jest.fn(),
    unarchive: jest.fn(),
    approve: jest.fn(),
    reject: jest.fn(),
};
const resetDaemon = (answer?: unknown): void => {
    for (const procedure of Object.values(daemon)) {
        procedure.mockReset();
        if (answer !== undefined) {
            procedure.mockResolvedValue(answer as never);
        }
    }
};
// Which of them anything reached, by name.
const reached = (): string[] => Object.entries(daemon).flatMap(([name, procedure]) => (procedure.mock.calls.length > 0 ? [name] : []));
// The unsent-words report the fleet sends by itself whenever a composer's words come or go. Always answered, and kept
// out of `daemon` so a reset never leaves it answering nothing and `reached()` still counts only what a case asked for.
const reportUnsent = jest.fn().mockResolvedValue(undefined);
// A mark on a card no turn has started, answered as the sandbox would: the caller's one mark, the emoji pressed.
const reactDraft = jest.fn(async ({ emoji, on }: { id: string; emoji: string; on: boolean }) => ({
    reactions: on ? [{ emoji, by: [{ email: `ada@example.com`, at: 1 }] }] : [],
}));
jest.doMock("../../client/sandbox/sandboxRpc", () => ({
    sandboxRpc: fakeSandboxRpc({
        agents: {
            list: daemon.list,
            archived: daemon.archived,
            seen: daemon.seen,
            archive: daemon.archive,
            unarchive: daemon.unarchive,
            unsent: reportUnsent,
            reactDraft,
        },
        automations: { approve: daemon.approve, reject: daemon.reject },
    }),
}));
// And the fourth: auditRoster reports through sandboxTarget, which reads window.env on import.
jest.doMock("../../app/clientDiagnostics", () => ({ reportClient: jest.fn() }));

import { AgentsListSchema } from "@intentic/sandbox-contract/schemas/agents-list";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { AutomationApproval } from "@intentic/sandbox-contract/schemas/automations";
import { nextTick, ref } from "vue";
import { discardDraft, heldDrafts, markDraft, writeDraft } from "../conversations/drafts/composerDrafts";
import type { ChatNote } from "../conversations/run/chatChannel";
import { previewOf } from "../conversations/panel/useChat-strip";
import { Conversation } from "../conversations/session/conversation";
import type { Strip, TabFacts } from "../conversations/tabs/tabFacts";
import { useChat } from "../conversations/run/useChat";
import { useNotifications } from "../../workbench/notifications/notifications";
import { queryClient } from "../../lib/queryPersistence";
import { desyncAgents, useAgents } from "./useAgents";
import {
    canArchive,
    clearable,
    clearableOf,
    doneWith,
    FINISHED_WINDOW,
    type FleetAgent,
    laneGroups,
    TIDY_AFTER_MS,
    tidyDue,
    windowFinished,
    withKeptWords,
} from "./useAgents-fleet";
import { applyRosterChanges, auditRoster, setAgents } from "./useAgents-registry";
import { clockOffset, resetSandboxClock } from "../agent-status/sandboxClock";
import { runningTurn } from "../../testing/runningTurn";
import { IDLE } from "../conversations/session/runPhase";

// The Finished lane's cap, and the one card it may never drop: the board's selection ring points at whatever the
// docked chat shows, so culling that card would leave the ring nowhere.
describe("windowFinished", () => {
    const lane = (count: number): FleetAgent[] =>
        Array.from({ length: count }, (_, at) => ({
            id: `a${at}`,
            status: `landed` as const,
            provider: `claude` as const,
            harness: `native` as const,
            updatedAt: 1_000 - at,
            attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
            open: false,
            unread: false,
            unsent: false,
        }));
    const ids = (agents: readonly FleetAgent[]): string[] => agents.map((agent) => agent.id);
    // The board reads its own id; the chat list reaches through a wrapper, hence a reader function, not a type.
    const byId = (agent: FleetAgent): string => agent.id;

    it("shows a short lane whole, with nothing to collapse", () => {
        expect(windowFinished(lane(3), undefined, byId)).toEqual({ shown: lane(3), hidden: 0 });
    });

    it("caps a long lane at the window and counts out the rest", () => {
        const { shown, hidden } = windowFinished(lane(10), undefined, byId);

        expect(shown).toHaveLength(FINISHED_WINDOW);
        expect(hidden).toBe(3);
    });

    it("keeps the selected receipt at the tail when it would otherwise sit past the fold", () => {
        const { shown, hidden } = windowFinished(lane(10), `a8`, byId);

        expect(ids(shown)).toEqual([`a0`, `a1`, `a2`, `a3`, `a4`, `a5`, `a6`, `a8`]);
        // Eight cards on screen out of ten: the row below may only claim the two it actually hides.
        expect(hidden).toBe(2);
    });

    // The window picks which cards survive the cap and never which order they sit in: the lane already decided that,
    // and a window that re-sorted would hoist a stale press back over the finish that just happened.
    it("keeps a selected actionable card where the lane put it, at neither end", () => {
        const entries = lane(10);
        entries[8] = { ...entries[8]!, status: `ready`, updatedAt: 100 };
        const { shown } = windowFinished(entries, `a8`, byId);

        expect(ids(shown)).toEqual([`a0`, `a1`, `a2`, `a3`, `a4`, `a5`, `a6`, `a8`]);
    });

    // Presses used to widen the window — every card owing one was drawn wherever it sat — so a lane carrying a day of
    // unlanded branches read twice as tall as the board is meant to. The cap is the cap; ranking is what gets a press seen.
    it("holds the cap when more cards owe a press than the window holds", () => {
        const entries = lane(20).map((agent, at) => (at < 12 ? agent : { ...agent, status: `ready` as const }));
        const { shown, hidden } = windowFinished(entries, undefined, byId);

        expect(ids(shown)).toEqual([`a0`, `a1`, `a2`, `a3`, `a4`, `a5`, `a6`]);
        expect(hidden).toBe(13);
    });

    it("leaves the lane alone when the selection is already inside the window: no card is ever shown twice", () => {
        expect(windowFinished(lane(10), `a2`, byId)).toEqual(windowFinished(lane(10), undefined, byId));
    });

    it("leaves it alone for a selection this lane does not hold: an active agent, an archived one, a plain chat", () => {
        expect(windowFinished(lane(10), `nowhere`, byId)).toEqual(windowFinished(lane(10), undefined, byId));
    });

    it("drops the tail row entirely when the pin was the only card behind it", () => {
        // Eight cards, so `a7` is the only one past the window, and it is the pin: nothing is left to claim.
        const { shown, hidden } = windowFinished(lane(8), `a7`, byId);

        expect(ids(shown)).toEqual([`a0`, `a1`, `a2`, `a3`, `a4`, `a5`, `a6`, `a7`]);
        expect(hidden).toBe(0);
    });

    // The id lives one level down, on the wrapped conversation, the case the extractor exists for that a
    // `T extends { id }` constraint could not reach.
    it("windows entries whose id is not their own field: the chat list's wrapped conversations", () => {
        const chats = lane(10).map((agent) => ({ conversation: { conversationId: agent.id } }));
        const { shown, hidden } = windowFinished(chats, `a8`, (entry) => entry.conversation.conversationId);

        expect(shown.map((entry) => entry.conversation.conversationId)).toEqual([`a0`, `a1`, `a2`, `a3`, `a4`, `a5`, `a6`, `a8`]);
        expect(hidden).toBe(2);
    });
});

// When the rail may let a finished chat go: done with, and untouched for twelve hours by the clock of its finish,
// its last read and focus leaving it, whichever came last.
describe("tidyDue", () => {
    const none = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };
    const settled = (over: Partial<FleetAgent> = {}): FleetAgent => ({
        id: `a1`,
        status: `landed`,
        provider: `claude`,
        harness: `native`,
        updatedAt: 1_000,
        seenAt: 2_000,
        attention: none,
        open: true,
        unread: false,
        unsent: false,
        ...over,
    });

    it("keeps a read, finished chat until twelve hours after the reader last touched it", () => {
        expect(tidyDue(settled(), undefined, 2_000 + TIDY_AFTER_MS - 1)).toBe(false);
        expect(tidyDue(settled(), undefined, 2_000 + TIDY_AFTER_MS)).toBe(true);
    });

    it("counts from focus leaving the chat when that came last", () => {
        expect(tidyDue(settled(), 50_000, 2_000 + TIDY_AFTER_MS)).toBe(false);
        expect(tidyDue(settled(), 50_000, 50_000 + TIDY_AFTER_MS)).toBe(true);
    });

    it("never lets go of one the board still has a reason to hold, however old", () => {
        expect(tidyDue(settled({ unread: true }), undefined, Number.MAX_SAFE_INTEGER)).toBe(false);
        expect(tidyDue(settled({ status: `ready` }), undefined, Number.MAX_SAFE_INTEGER)).toBe(false);
    });
});

// What lets a tab leave the rail with no press (useChat-tabs.releaseDone). Stricter than the Finished lane, which
// also holds work still owing a Land and chats that finished while nobody was looking.
describe("doneWith", () => {
    const none = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };
    const settled = (over: Partial<FleetAgent> = {}): FleetAgent => ({
        id: `a1`,
        status: `landed`,
        provider: `claude`,
        harness: `native`,
        updatedAt: 1_000,
        attention: none,
        open: true,
        unread: false,
        unsent: false,
        ...over,
    });

    it("takes a landed chat the reader has already looked at", () => {
        expect(doneWith(settled())).toBe(true);
        expect(doneWith(settled({ status: `idle` }))).toBe(true);
    });

    it("keeps one that worked while the reader was away, which is what unread is for", () => {
        expect(doneWith(settled({ unread: true }))).toBe(false);
    });

    // A step has no row of its own to be read in: the run's row is the record, so it never earns the unread grace.
    it("waives that grace for a workflow step", () => {
        expect(doneWith(settled({ unread: true, workflow: { runId: `run-1`, name: `Nightly`, step: `build`, index: 1, total: 3 } }))).toBe(true);
    });

    it("keeps one still owing a press", () => {
        expect(doneWith(settled({ status: `ready` }))).toBe(false);
        expect(doneWith(settled({ landedPresence: { landed: 4, present: 0 } }))).toBe(false);
        expect(doneWith(settled({ unfinished: { at: 900, steps: { open: 2, total: 5 } } }))).toBe(false);
    });

    it("keeps one with words still unsent in its composer", () => {
        expect(doneWith(settled({ unsent: true }))).toBe(false);
    });

    it("keeps everything the board has outside Finished", () => {
        expect(doneWith(settled({ status: `error` }))).toBe(false);
        expect(doneWith(settled({ status: `running` }))).toBe(false);
        expect(doneWith(settled({ status: `idle`, attention: { ...none, question: true } }))).toBe(false);
        expect(doneWith(settled({ watches: [{ id: `w1`, note: `CI`, intervalSeconds: 60, deadlineAt: 2_000 }], awaitingWake: true }))).toBe(false);
    });

    // No registry entry means no account of whether the work is over, only this browser's guess.
    it("keeps a card the daemon never filed", () => {
        expect(doneWith(settled({ status: `resumed` }))).toBe(false);
    });
});

// Clear on the Finished lane takes a family whole: a child its parent heard stop is history in the parent's tray, and
// filing the parent without it would leave it loose in Attention with nobody under it to have heard it.
describe("clearableOf", () => {
    const none = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };
    const agent = (id: string, over: Partial<FleetAgent> = {}): FleetAgent => ({
        id,
        status: `landed`,
        provider: `claude`,
        harness: `native`,
        updatedAt: 9_000,
        attention: none,
        open: false,
        unread: false,
        unsent: false,
        ...over,
    });
    const child = (id: string, parent: string, over: Partial<FleetAgent> = {}): FleetAgent => agent(id, { startedBy: `agent:${parent}`, ...over });
    const cleared = (...fleet: FleetAgent[]): string[] =>
        clearableOf(laneGroups(fleet))
            .map((entry) => entry.id)
            .toSorted();

    it("takes a landed parent with the children whose stops it moved past", () => {
        expect(
            cleared(
                agent(`p`),
                child(`spent`, `p`, { status: `error`, failureCode: `rate_limit`, updatedAt: 2_000 }),
                child(`done`, `p`, { updatedAt: 3_000 }),
            ),
        ).toEqual([`done`, `p`, `spent`]);
    });

    it("leaves a family alone while a child's stop is news its parent never had", () => {
        expect(cleared(agent(`p`), child(`late`, `p`, { status: `error`, updatedAt: 9_500 }), child(`done`, `p`, { updatedAt: 3_000 }))).toEqual([]);
    });

    it("leaves every generation under a card something live lifted out of Finished", () => {
        expect(
            cleared(
                agent(`root`),
                agent(`busy`, { startedBy: `agent:root`, status: `running` }),
                child(`mid`, `root`, { updatedAt: 3_000 }),
                child(`leaf`, `mid`, { updatedAt: 2_000 }),
                agent(`solo`),
            ),
        ).toEqual([`solo`]);
    });
});

// The board's exit gate is not the Finished lane: gating on it stranded a failed turn with nothing to land, so it
// was neither archivable nor finishable. The line that matters is whether archiving would bury something awaited.
describe("canArchive", () => {
    const none = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };

    it("takes the dead ends: a failed turn and an unlandable conflict are exactly what wants taking off the board", () => {
        expect(canArchive({ status: `error`, attention: none })).toBe(true);
        expect(canArchive({ status: `conflict`, attention: { ...none, conflict: true } })).toBe(true);
        expect(canArchive({ status: `idle`, attention: { ...none, conflict: true } })).toBe(true);
    });

    it("takes the routine case the Finished lane already offered", () => {
        expect(canArchive({ status: `landed`, attention: none })).toBe(true);
        expect(canArchive({ status: `idle`, attention: none })).toBe(true);
    });

    // Filed away by a press on the card itself, the conversation is done with: the sandbox cancels what was booked in it,
    // which the card's hint says first. A press that does not name the card (Clear, a parent's family) leaves it be.
    it("takes an agent holding a message booked for later by hand, and leaves it out of every bulk filing", () => {
        const card = (next: FleetAgent["next"]): Pick<FleetAgent, "status" | "attention" | "next"> => ({ status: `idle`, attention: none, next });
        const until = card({ kind: `send`, at: 90_000, count: 1 });
        const after = card({ kind: `land`, after: `brave-otter-k2`, count: 1 });
        expect(canArchive(until)).toBe(true);
        expect(canArchive(after)).toBe(true);
        expect(clearable(until)).toBe(false);
        expect(clearable(after)).toBe(false);
        // Words held for a press (a stop, a refusal) carry nothing on: they wait for that press, wherever it is filed.
        const held = card(undefined);
        expect(canArchive(held)).toBe(true);
        expect(clearable(held)).toBe(true);
    });

    it("refuses an agent waiting to be told something: archiving would bury the question, not answer it", () => {
        expect(canArchive({ status: `awaiting`, attention: none })).toBe(false);
        expect(canArchive({ status: `running`, attention: { ...none, plan: true } })).toBe(false);
        expect(canArchive({ status: `running`, attention: { ...none, question: true } })).toBe(false);
        expect(canArchive({ status: `running`, attention: { ...none, permission: true } })).toBe(false);
    });

    it("refuses a live turn (the worktree is its working state) and a draft (no registry entry to archive)", () => {
        expect(canArchive({ status: `running`, attention: none })).toBe(false);
        expect(canArchive({ status: `draft`, attention: none })).toBe(false);
        // A refused send is in Attention with no entry to file; its affordance is Close, not Archive.
        expect(canArchive({ status: `failed`, attention: none })).toBe(false);
        // Nor one the sandbox is landing or repairing: nobody ended those, so there is no stop to wait out.
        expect(canArchive({ status: `landing`, attention: none })).toBe(false);
        expect(canArchive({ status: `resuming`, attention: none })).toBe(false);
    });

    // Once stopped it's a dead end like any other: half-written work, nothing outstanding, safe to archive.
    it("takes a turn the user stopped", () => {
        expect(canArchive({ status: `stopped`, attention: none })).toBe(true);
    });

    // A runtime that ignores the stop holds the card at Stopping for its whole grace; the press is taken then, the card
    // leaves at once, and the sandbox files it when the stop has wound down. Clear, which names no card, leaves it.
    it("takes a turn still unwinding from a person's stop, by its own press only", () => {
        expect(canArchive({ status: `stopping`, attention: none })).toBe(true);
        expect(canArchive({ status: `dismissing`, attention: none })).toBe(true);
        expect(clearable({ status: `stopping`, attention: none })).toBe(false);
        expect(clearable({ status: `dismissing`, attention: none })).toBe(false);
    });

    it("refuses one that is already archived, so the card offers Restore instead of a second Archive", () => {
        expect(canArchive({ status: `landed`, attention: none, archivedAt: 1_000 })).toBe(false);
    });
});

// An open tab follows the roster's title: seed-once ownership broke once the daemon could promote a title itself,
// or another device could rename it.
describe("roster titles", () => {
    const registered = (id: string, title?: string): AgentSummary => ({
        id,
        status: `running`,
        provider: `claude`,
        harness: `native`,
        updatedAt: 1_000,
        attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
        ...(title !== undefined ? { title } : {}),
    });

    // Each case installs the one tab it's about; the list is never emptied, since useChat guarantees an active
    // conversation at all times.
    beforeEach(() => {
        resetSandboxScope();
    });

    it("repaints an open tab when the daemon promotes its title", async () => {
        const promoted = `Fix the login submit handler`;
        const conversation = new Conversation(`a1`);
        conversation.title.value = `The login page throws on submit`;
        useChat().conversations.value = [conversation];

        setAgents([registered(`a1`, promoted)], 1);
        await nextTick();

        expect(conversation.title.value).toBe(promoted);
    });

    it("leaves a tab that named itself alone while its entry carries no title", async () => {
        // No title yet means the turn hasn't started; adopting that would blank a tab already titled from the prompt.
        const conversation = new Conversation(`a1`);
        conversation.title.value = `The login page throws on submit`;
        useChat().conversations.value = [conversation];

        setAgents([registered(`a1`)], 1);
        await nextTick();

        expect(conversation.title.value).toBe(`The login page throws on submit`);
    });
});

// AgentsView memoizes each card on the object it's handed (v-memo); a frame that changed nothing about an agent
// must hand back the same object, or every lane re-renders every card each tick.
describe("roster frames the board can skip", () => {
    const summary = (id: string, extra: Partial<AgentSummary> = {}): AgentSummary => ({
        id,
        status: `running`,
        provider: `claude`,
        harness: `native`,
        // seenAt outruns updatedAt so nothing here reads as unread; object identity is what's under test.
        updatedAt: 1_000,
        seenAt: 2_000,
        attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
        ...extra,
    });
    const cardsById = (): Map<string, FleetAgent> => new Map(useAgents().fleet.value.map((card) => [card.id, card]));

    beforeEach(() => {
        resetSandboxScope();
    });

    it("hands back the identical cards when a frame said nothing new", async () => {
        setAgents([summary(`a1`), summary(`a2`)], 1);
        await nextTick();
        const before = useAgents().fleet.value;
        const wasA1 = cardsById().get(`a1`);

        // The same roster again, freshly off the wire: every object is new, nothing it says has changed.
        setAgents([summary(`a1`), summary(`a2`)], 2);
        await nextTick();

        // The array too, not just its entries, so `lanes` never re-groups and the board never re-renders.
        expect(useAgents().fleet.value).toBe(before);
        expect(cardsById().get(`a1`)).toBe(wasA1);
    });
});

// An extension reading the fleet by its contract (the pipelines board's fix agents) shares this box's `agents.list` entry;
// a roster frame lands in it, so the view moves with the stream instead of its own poll.
describe("a roster frame and the agents.list read", () => {
    const summary = (id: string): AgentSummary => ({
        id,
        status: `running`,
        provider: `claude`,
        harness: `native`,
        updatedAt: 1_000,
        seenAt: 2_000,
        attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
    });
    const KEY = [`agents.list`, `sbx-1`];
    type Read = { readonly agents: AgentSummary[]; readonly held?: AutomationApproval[]; readonly rev: number } | undefined;
    const read = (): Read => queryClient.getQueryData<Read>(KEY);

    beforeEach(() => {
        resetSandboxScope();
        queryClient.removeQueries({ queryKey: KEY });
    });

    it("writes the frame's roster into a read already held, keeping the held wakes the frame does not carry", () => {
        const held: AutomationApproval[] = [{ id: `w1`, automationId: `nightly`, createdAt: 1_000 }];
        queryClient.setQueryData(KEY, { agents: [], held, rev: 0 });
        setAgents([summary(`a1`)], 100);
        expect(read()).toEqual({ agents: [summary(`a1`)], held, rev: 100 });
    });

    it("files nothing when no one has read it", () => {
        setAgents([summary(`a1`)], 101);
        expect(read()).toBeUndefined();
    });
});

// A frame restamping a conversation is a reading of the sandbox's clock only as it happens: the first snapshot after a
// reconnect, or a read, compares against a roster that stood still while the stream was gone, and a card restamped
// three minutes before the wake would skew every countdown by three minutes.
describe("the sandbox clock", () => {
    const summary = (id: string, updatedAt: number): AgentSummary => ({
        id,
        status: `running`,
        provider: `claude`,
        harness: `native`,
        updatedAt,
        seenAt: updatedAt + 1,
        attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
    });

    beforeEach(() => {
        resetSandboxScope();
        resetSandboxClock();
    });

    it("reads it off live frames, never off a reconnect's snapshot or a read", () => {
        const now = Date.now();
        setAgents([summary(`a1`, now - 600_000)], 1, true);
        desyncAgents();
        // Restamped three minutes ago, while this page slept: the reconnect's first frame is no reading.
        setAgents([summary(`a1`, now - 180_000)], 2, true);
        expect(clockOffset.value).toBe(0);
        // ...nor is a read.
        setAgents([summary(`a1`, now - 170_000)], 3);
        expect(clockOffset.value).toBe(0);
        // A frame of the stream now following it is: the sandbox's clock runs 96 s behind this one.
        setAgents([summary(`a1`, now - 96_000)], 4, true);
        expect(clockOffset.value).toBeGreaterThanOrEqual(96_000);
        expect(clockOffset.value).toBeLessThan(100_000);
    });
});

describe("the Agents rail count", () => {
    const none = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };
    const summary = (id: string, extra: Partial<AgentSummary> = {}): AgentSummary => ({
        id,
        status: `landed`,
        provider: `claude`,
        harness: `native`,
        updatedAt: 500,
        seenAt: 100,
        attention: none,
        ...extra,
    });

    beforeEach(() => resetSandboxScope());

    it("matches the Attention lane when finished work has unread updates", () => {
        const finished = [summary(`a1`), summary(`a2`)];
        setAgents(finished, 1);

        expect(useAgents().lanes.value.attention).toHaveLength(0);
        expect(useAgents().unread.value).toBe(2);
        expect(useAgents().attention.value).toBe(0);

        // A bare awaiting status belongs in Attention even without a raised attention flag.
        setAgents([...finished, summary(`a3`, { status: `awaiting`, seenAt: 600 })], 2);
        expect(useAgents().lanes.value.attention.map((agent) => agent.id)).toEqual([`a3`]);
        expect(useAgents().attention.value).toBe(1);
    });
});

// A sandbox older than `next` (before 1.343.0), which the hosted editor meets for as long as that sandbox stays off the
// release that dropped the fields it says the same things in: a spent allowance's held turn booked to go again, and the
// bookings in its queue. Its roster is parsed by the schema the wire's answer goes through, so those fields must
// survive it, and the board must read them as the `next` a newer one sends.
describe("a roster from a sandbox older than `next`", () => {
    const none = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };
    const NOW = Date.now();
    const RESET = Math.floor(NOW / 1_000) + 3_600;
    const card = (id: string, extra: Record<string, unknown>) => ({
        id,
        provider: `claude`,
        harness: `native`,
        updatedAt: 500,
        seenAt: 600,
        attention: none,
        ...extra,
    });
    const message = (extra: Record<string, unknown> = {}) => ({
        id: `m1`,
        text: `and then the release notes`,
        voice: `person`,
        queuedAt: 400,
        revision: 1,
        ...extra,
    });
    const limited = { status: `error`, failureCode: `rate_limit`, limitResetsAt: RESET, limitHeld: true };
    // Exactly what such a daemon answers, through the schema the wire's answer is parsed by.
    const roster = (): AgentSummary[] =>
        AgentsListSchema.parse({
            rev: 1,
            agents: [
                card(`resend`, { ...limited, limitScheduled: true, limitNextAt: RESET + 60 }),
                card(`moving`, { ...limited, limitScheduled: true, limitMoving: `acct-2`, limitNextAt: RESET - 7_200 }),
                // Nothing booked: the press is still owed.
                card(`waiting`, limited),
                // A failed turn whose words are booked for later, booked whole as a sandbox older than per-message bookings did.
                card(`failed`, {
                    status: `error`,
                    failureCode: `harness-incomplete`,
                    queue: { items: [message()], revision: 1, paused: `scheduled`, until: NOW + 7_200_000 },
                }),
                // Finished work with a message booked per message, for after another agent lands.
                card(`finished`, { status: `landed`, queue: { items: [message({ after: `brave-otter-k2` })], revision: 1 } }),
            ],
        }).agents;
    const cards = (): Map<string, FleetAgent> => new Map(useAgents().fleet.value.map((agent) => [agent.id, agent]));

    beforeEach(() => resetSandboxScope());

    it("files what goes by itself in Active and leaves only the press still owed in Attention", () => {
        setAgents(roster(), 1);

        expect(useAgents().lanes.value.attention.map((agent) => agent.id)).toEqual([`waiting`]);
        expect(
            useAgents()
                .lanes.value.active.map((agent) => agent.id)
                .toSorted(),
        ).toEqual([`failed`, `finished`, `moving`, `resend`]);
        expect(useAgents().attention.value).toBe(1);
    });

    it("reads each booking as the `next` a newer sandbox derives", () => {
        setAgents(roster(), 1);

        const read = cards();
        expect(read.get(`resend`)?.next).toEqual({ kind: `rerun`, at: (RESET + 60) * 1_000 });
        expect(read.get(`moving`)?.next).toEqual({ kind: `rerun`, at: (RESET - 7_200) * 1_000, onto: `acct-2` });
        expect(read.get(`waiting`)?.next).toBeUndefined();
        expect(read.get(`failed`)?.next).toEqual({ kind: `send`, at: NOW + 7_200_000, count: 1 });
        expect(read.get(`finished`)?.next).toEqual({ kind: `land`, after: `brave-otter-k2`, count: 1 });
    });

    // Clear files away only what nothing carries on: a booked message's cancel is said by a press on its own card.
    it("leaves a finished card with a booked message out of Clear", () => {
        setAgents(roster(), 1);

        const finished = cards().get(`finished`);
        expect(finished === undefined ? undefined : clearable(finished)).toBe(false);
    });

    // A newer sandbox's own word stands, and says nothing carries it on when it sends none.
    it("keeps the `next` a newer sandbox sends, and derives nothing beside it", () => {
        const newer = AgentsListSchema.parse({ rev: 2, agents: [card(`resend`, { ...limited, next: { kind: `rerun`, at: 5_000 } })] }).agents;
        setAgents(newer, 2);

        expect(cards().get(`resend`)?.next).toEqual({ kind: `rerun`, at: 5_000 });
    });
});

// The beat's audit: a roster frame that never applied leaves the board silently frozen until reload. The
// heartbeat states its revision, sent only when the queue is empty, so a mismatch is proof, not a race.
describe("the beat's audit of the roster", () => {
    const summary = (id: string, extra: Partial<AgentSummary> = {}): AgentSummary => ({
        id,
        status: `running`,
        provider: `claude`,
        harness: `native`,
        updatedAt: 1_000,
        seenAt: 2_000,
        attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
        ...extra,
    });
    const asking = (id: string): AgentSummary =>
        summary(id, {
            status: `awaiting`,
            attention: { plan: false, question: true, permission: false, capability: false, credential: false, conflict: false },
        });
    // What the roster says about one agent right now, the whole of what a stale board gets wrong.
    const parked = (id: string): boolean => useAgents().fleet.value.find((card) => card.id === id)?.attention.question === true;
    const answers = (agents: AgentSummary[], rev: number): void => {
        daemon.list.mockResolvedValue(AgentsListSchema.parse({ agents, rev }));
    };

    beforeEach(() => {
        resetSandboxScope();
        resetDaemon();
    });

    it("asks for nothing while the beat agrees with what it holds", async () => {
        setAgents([asking(`a1`)], 7);
        await nextTick();

        auditRoster(7);
        await nextTick();

        expect(reached()).toEqual([]);
    });

    it("reads the roster back when the beat is ahead: the frame in between never landed", async () => {
        setAgents([asking(`a1`)], 7);
        await nextTick();
        expect(parked(`a1`)).toBe(true);
        // The answer the board never heard: the question is settled and the agent is working again.
        answers([summary(`a1`)], 8);

        auditRoster(8);
        await waitFor(() => expect(parked(`a1`)).toBe(false));

        expect(daemon.list).toHaveBeenCalledWith();
    });

    // A revision lower than the one held can't be repaired by a plain pull, since the guard would drop the pull's own
    // answer too. The daemon owns its revision line, so it's adopted instead of defended.
    it("adopts a revision line that moved backwards instead of defending the one it holds", async () => {
        setAgents([asking(`a1`)], 50);
        await nextTick();
        answers([summary(`a1`)], 4);

        auditRoster(3);
        await waitFor(() => expect(parked(`a1`)).toBe(false));
    });

    it("keeps one read in flight, however many beats disagree while it runs", async () => {
        setAgents([asking(`a1`)], 7);
        await nextTick();
        answers([summary(`a1`)], 9);

        auditRoster(8);
        auditRoster(9);
        auditRoster(9);
        await waitFor(() => expect(parked(`a1`)).toBe(false));

        expect(daemon.list).toHaveBeenCalledTimes(1);
    });
});

// A window that asked for changes is sent only the cards running turns moved, each frame naming the revision it follows
// on from; it is applied onto the roster held from there, and a frame that cannot be is read back, never guessed at.
describe("a roster frame carrying only the moved cards", () => {
    const summary = (id: string, extra: Partial<AgentSummary> = {}): AgentSummary => ({
        id,
        status: `running`,
        provider: `claude`,
        harness: `native`,
        updatedAt: 1_000,
        seenAt: 2_000,
        attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
        ...extra,
    });
    const asking = (id: string): AgentSummary =>
        summary(id, {
            status: `awaiting`,
            attention: { plan: false, question: true, permission: false, capability: false, credential: false, conflict: false },
        });
    const parked = (id: string): boolean => useAgents().fleet.value.find((card) => card.id === id)?.attention.question === true;
    const ids = (): string[] => useAgents().fleet.value.map((card) => card.id);

    beforeEach(() => {
        resetSandboxScope();
        resetDaemon();
    });

    it("puts each moved card in its place and leaves every other card the object it was", async () => {
        setAgents([asking(`a1`), summary(`a2`)], 7);
        await nextTick();
        const a2 = useAgents().fleet.value.find((card) => card.id === `a2`);

        applyRosterChanges([summary(`a1`), summary(`a3`)], 8, 7);
        await nextTick();

        expect(parked(`a1`)).toBe(false);
        expect(ids()).toEqual([`a1`, `a2`, `a3`]);
        expect(useAgents().fleet.value.find((card) => card.id === `a2`)).toBe(a2);
        expect(reached()).toEqual([]);
    });

    it("follows on from the frame before it, one after another", async () => {
        setAgents([summary(`a1`), summary(`a2`)], 7);
        applyRosterChanges([asking(`a2`)], 8, 7);
        applyRosterChanges([asking(`a1`)], 9, 8);
        await nextTick();

        expect([parked(`a1`), parked(`a2`)]).toEqual([true, true]);
        expect(reached()).toEqual([]);
    });

    it("takes nothing from a frame the roster it holds already answers for", async () => {
        setAgents([asking(`a1`)], 9);
        await nextTick();

        applyRosterChanges([summary(`a1`)], 9, 8);
        applyRosterChanges([summary(`a1`)], 8, 7);
        await nextTick();

        expect(parked(`a1`)).toBe(true);
        expect(reached()).toEqual([]);
    });

    // The hello's read, or one on returning to the window, can answer between two frames: it holds everything up to
    // its own revision, and the next frame names every card moved since the one before it, which covers the rest.
    it("applies onto a read that answered between two frames, without reading again", async () => {
        setAgents([summary(`a1`), summary(`a2`)], 7);
        setAgents([summary(`a1`), asking(`a2`)], 8);
        applyRosterChanges([asking(`a1`)], 9, 7);
        await nextTick();

        expect([parked(`a1`), parked(`a2`)]).toEqual([true, true]);
        expect(reached()).toEqual([]);
    });

    it("reads the roster back when a frame in between never landed", async () => {
        setAgents([asking(`a1`)], 7);
        await nextTick();
        // What the missed frame said: the question is settled and the agent is working again.
        daemon.list.mockResolvedValue(AgentsListSchema.parse({ agents: [summary(`a1`)], rev: 10 }));

        applyRosterChanges([summary(`a2`)], 10, 9);
        await waitFor(() => expect(parked(`a1`)).toBe(false));

        expect(daemon.list).toHaveBeenCalledTimes(1);
        // Read back whole, not patched: the card the frame carried is not taken on its own word.
        expect(ids()).toEqual([`a1`]);
    });
});

// The diff query is pull-only while the roster is push-fed, so a status transition is the one signal that a land
// performed elsewhere changed what the query holds.
describe("diff invalidation", () => {
    // seenAt outruns updatedAt so nothing here reads unread; this suite is about invalidation, not read markers.
    const summary = (id: string, status: AgentSummary["status"]): AgentSummary => ({
        id,
        status,
        provider: `claude`,
        harness: `native`,
        updatedAt: 1_000,
        seenAt: 2_000,
        attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
    });

    beforeEach(() => {
        resetSandboxScope();
    });

    it("invalidates an agent's diff on a status transition: the auto-land flip this browser never performed", () => {
        setAgents([summary(`a1`, `running`)], 1);
        const invalidate = jest.spyOn(queryClient, `invalidateQueries`).mockResolvedValue();

        setAgents([summary(`a1`, `landed`)], 2);

        // The whole review, the file diffs and history read beside the change list included.
        expect(invalidate).toHaveBeenCalledWith({ queryKey: [`agents.diff`, { id: `a1` }, `sbx-1`] }, { cancelRefetch: false });
        expect(invalidate).toHaveBeenCalledWith({ queryKey: [`agents.fileDiff`, { id: `a1` }, `unpersisted`, `sbx-1`] }, { cancelRefetch: false });
        expect(invalidate).toHaveBeenCalledWith({ queryKey: [`agents.history`, { id: `a1` }, `sbx-1`] }, { cancelRefetch: false });
        invalidate.mockRestore();
    });

    it("stays quiet across frames that only tick activity: a running turn must not hammer the diff", () => {
        setAgents([summary(`a1`, `running`)], 1);
        const invalidate = jest.spyOn(queryClient, `invalidateQueries`).mockResolvedValue();

        setAgents([{ ...summary(`a1`, `running`), updatedAt: 2_000 }], 2);

        expect(invalidate).not.toHaveBeenCalled();
        invalidate.mockRestore();
    });

    it("reuses fleet entries across frames that only tick another agent: the board must not replace every card", () => {
        setAgents([summary(`a1`, `landed`), summary(`a2`, `running`)], 1);
        const { fleet } = useAgents();
        const before = fleet.value;

        setAgents([summary(`a1`, `landed`), { ...summary(`a2`, `running`), updatedAt: 2_000 }], 2);

        expect(fleet.value.find((agent) => agent.id === `a1`)).toBe(before.find((agent) => agent.id === `a1`));
        expect(fleet.value.find((agent) => agent.id === `a2`)).not.toBe(before.find((agent) => agent.id === `a2`));
    });

    it("treats an unseen id as a transition: a reconnect's first snapshot may carry a land that happened offline", () => {
        const invalidate = jest.spyOn(queryClient, `invalidateQueries`).mockResolvedValue();

        setAgents([summary(`a1`, `landed`)], 0);

        expect(invalidate).toHaveBeenCalledWith({ queryKey: [`agents.diff`, { id: `a1` }, `sbx-1`] }, { cancelRefetch: false });
        expect(invalidate).toHaveBeenCalledWith({ queryKey: [`agents.fileDiff`, { id: `a1` }, `unpersisted`, `sbx-1`] }, { cancelRefetch: false });
        expect(invalidate).toHaveBeenCalledWith({ queryKey: [`agents.history`, { id: `a1` }, `sbx-1`] }, { cancelRefetch: false });
        invalidate.mockRestore();
    });
});

// The composer and an open agent's card answer the same question: what the next turn runs on. The roster's model is the
// last turn's, so it cannot outrank a pick made since that turn settled (the reported Codex limit → Opus switch).
describe("registered cards and the composer's model", () => {
    beforeEach(() => {
        resetSandboxScope();
    });

    it("follows a model picked after the last turn, including across providers", () => {
        const conversation = new Conversation(`spent`);
        conversation.registered.value = true;
        conversation.session.value = { id: `session-spent`, provider: `codex`, account: undefined, harness: `native` };
        conversation.selection.apply({ kind: `set`, picks: { provider: `codex`, model: `gpt-6-luna` } });
        useChat().conversations.value = [conversation];
        setAgents([
            {
                id: `spent`,
                status: `error`,
                provider: `codex`,
                harness: `native`,
                model: `gpt-6-luna`,
                updatedAt: 1_000,
                seenAt: 2_000,
                attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
            },
        ], 1);

        expect(useAgents().agentById(`spent`)).toMatchObject({ provider: `codex`, model: `gpt-6-luna` });

        conversation.selection.apply({ kind: `selectModel`, pick: { provider: `claude`, value: `claude-opus-5-5` } });

        expect(useAgents().agentById(`spent`)).toMatchObject({ provider: `claude`, model: `claude-opus-5-5` });
    });
});

// A draft is the fleet's one client-only card, latched as a one-way rule (never registered) rather than derived
// from "absent on the live roster", which also matched archived agents and every agent while the stream was down.
describe("draft cards", () => {
    const registered = (id: string): AgentSummary => ({
        id,
        status: `landed`,
        provider: `claude`,
        harness: `native`,
        updatedAt: 1_000,
        attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
    });

    // The lane the phantom card landed in, by id, so a case can say which agent rather than merely how many.
    const activeIds = (): string[] => useAgents().lanes.value.active.map((entry) => entry.id);

    // One tab of a popped-out chat's strip, as the drawing window would publish it (tabFacts). The words themselves
    // are the conversation's draft, which that window's store tells this one of (`drafts`), so a case wanting them
    // posts both.
    const draftTab = (id: string, words?: string, at?: number): TabFacts => ({
        id,
        registered: false,
        standing: `draft`,
        peek: false,
        // A user-requested draft; the panel-only blank (`standIn`) is the case below, drawing no card at all.
        standIn: false,
        serves: { agent: `claude`, harness: `native`, model: `` },
        unsent: words !== undefined,
        ...(at === undefined ? {} : { draftAt: at }),
    });
    let stripRevision = 0;
    type DraftsNote = Extract<ChatNote, { kind: `drafts` }>;
    const strip = (...tabs: TabFacts[]): Strip => ({ active: tabs[0]?.id, panes: tabs.slice(0, 1).map((tab) => tab.id), tabs });
    // A draft as another window of this browser writes it, heard over the chat channel.
    const draftNote = (id: string, text: string): DraftsNote => ({
        kind: `drafts`,
        changed: [{ conversationId: id, text, attachments: [], since: 1_700, editedAt: Date.now(), pending: true }],
        gone: [],
    });
    // The same window letting it go: sent there, or closed for good.
    const goneNote = (id: string): DraftsNote => ({
        kind: `drafts`,
        changed: [],
        gone: [{ id, editedAt: Date.now() + 1 }],
    });

    beforeEach(() => {
        // These cases drive the real open path, firing the daemon's best-effort side calls (the read marker among them),
        // stubbed to resolve, since an undefined return isn't something they know how to survive.
        resetDaemon({});
        resetSandboxScope();
        for (const draft of heldDrafts.value) {
            discardDraft(draft.conversationId);
        }
        useAgents().archived.value = [];
        // One open tab per case, installed by the case itself; this registered placeholder keeps useChat's
        // always-one-active-conversation invariant without acting as another draft under test.
        const other = new Conversation();
        other.isolated.value = false;
        other.registered.value = true;
        useChat().conversations.value = [other];
    });

    it("cards an isolated conversation the fleet has never seen, so New agent lands on the board at once", () => {
        useChat().conversations.value = [...useChat().conversations.value, new Conversation(`fresh`)];

        expect(activeIds()).toEqual([`fresh`]);
    });

    // Draws nothing for the blank a close leaves behind (Conversation.standIn), a different thing from a real draft:
    // carding it put a "New agent" wearing the selection ring the moment the last chat closed.
    it("draws no card for the blank left standing when the last chat closes", () => {
        const chat = useChat();

        chat.closeTabs(new Set(chat.conversations.value.map((conversation) => conversation.conversationId)));

        // The panel kept its one conversation, and the board is empty: nothing started, nothing carded.
        expect(chat.conversations.value).toHaveLength(1);
        expect(activeIds()).toEqual([]);
    });

    // It becomes a card again the instant it stands for something the user did; nothing else marks the promotion
    // (tabFacts.unasked).
    it("cards that blank once words land in it", async () => {
        const chat = useChat();
        chat.closeTabs(new Set(chat.conversations.value.map((conversation) => conversation.conversationId)));
        const blank = chat.active.value;

        blank.draft.value = `fix the login redirect`;
        await nextTick();

        expect(activeIds()).toEqual([blank.conversationId]);
    });

    // A draft with no chat open for it (closed with the message still in it, or written on another device) has no tab
    // and no roster row, so this card is the only way the words stay visible, named by the message.
    it("cards a draft no chat is open for", () => {
        writeDraft(
            `set-aside`,
            { text: `fix the login redirect`, attachments: [], serves: { agent: `claude`, harness: `native`, model: `claude-opus-5` } },
            { since: 1_700 },
        );

        expect(
            useAgents().lanes.value.active.map((card) => ({
                id: card.id,
                status: card.status,
                open: card.open,
                unsent: card.unsent,
                preview: previewOf(card.id),
                draftAt: card.draftAt,
                model: card.model,
                updatedAt: card.updatedAt,
            })),
        ).toEqual([
            {
                id: `set-aside`,
                status: `draft`,
                // No tab holds it, which is what the card is for; its × discards it rather than closing a chat.
                open: false,
                unsent: true,
                preview: `fix the login redirect`,
                draftAt: 1_700,
                model: `claude-opus-5`,
                // Undated like every card the daemon has no row for: the mark ages the message, not activity.
                updatedAt: 0,
            },
        ]);
    });

    // A card no turn has started wears the reader's marks the same way a registered card wears the roster's, whether an
    // open chat draws it (an empty new chat has no draft at all) or only its draft does.
    it("puts the reader's marks on a draft's card, open or closed", async () => {
        useChat().conversations.value = [...useChat().conversations.value, new Conversation(`fresh`)];
        writeDraft(`set-aside`, { text: `fix the login redirect`, attachments: [] });

        await markDraft(`fresh`, `👍`, true);
        await markDraft(`set-aside`, `🎉`, true);

        const reactions = (id: string) => useAgents().lanes.value.active.find((card) => card.id === id)?.reactions?.map((chip) => chip.emoji);
        expect([reactions(`fresh`), reactions(`set-aside`)]).toEqual([[`👍`], [`🎉`]]);
        await markDraft(`fresh`, `👍`, false);
        expect(useAgents().lanes.value.active.find((card) => card.id === `fresh`)).not.toHaveProperty(`reactions`);
    });

    // It gives way to the tab the instant one exists; drawing both would show the same message twice.
    it("draws one card, not two, when the chat is open again", () => {
        writeDraft(`set-aside`, { text: `fix the login redirect`, attachments: [] });
        useChat().conversations.value = [...useChat().conversations.value, new Conversation(`set-aside`)];

        expect(activeIds()).toEqual([`set-aside`]);
        expect(useChat().conversations.value.find((conversation) => conversation.conversationId === `set-aside`)?.draft.value).toBe(
            `fix the login redirect`,
        );
    });

    // A draft's card says the same spend whether a tab holds it or only the draft does: both read the one pick
    // (tabFacts.servingOf). The open card used to lose the account, so selecting a closed draft dropped its chip.
    it("names a draft's account alike with its chat open and closed", async () => {
        const chat = useChat();
        const conversation = new Conversation(`prepared`);
        conversation.draft.value = `fix the login redirect`;
        conversation.selection.apply({ kind: `set`, picks: { account: `acct-radarsu` } });
        chat.conversations.value = [...chat.conversations.value, conversation];
        const card = () => useAgents().lanes.value.active.find((entry) => entry.id === `prepared`);

        expect({ open: card()?.open, account: card()?.account }).toEqual({ open: true, account: `acct-radarsu` });

        chat.closeTabs(new Set([`prepared`]));
        await nextTick();

        expect({ open: card()?.open, account: card()?.account }).toEqual({ open: false, account: `acct-radarsu` });
    });

    it("cards a workspace conversation by the same rule", () => {
        const conversation = new Conversation(`workspace-fresh`);
        conversation.isolated.value = false;
        useChat().conversations.value = [...useChat().conversations.value, conversation];

        expect(activeIds()).toEqual([`workspace-fresh`]);
    });

    // An unnamed card is called by the opening words waiting in it, since a title is minted only by the first turn.
    it("names a draft card after the words waiting in its composer", () => {
        const conversation = new Conversation(`fresh`);
        conversation.draft.value = `fix the login redirect`;
        useChat().conversations.value = [...useChat().conversations.value, conversation];

        expect(useAgents().lanes.value.active.map((card) => ({ id: card.id, preview: previewOf(card.id), unsent: card.unsent }))).toEqual([
            { id: `fresh`, preview: `fix the login redirect`, unsent: true },
        ]);
    });

    // A prepared draft's model shows on its card immediately, following its own conversation, so picking a model in
    // one draft moves only that card.
    it("names the model a prepared draft will run on, and moves only that card when it is picked", () => {
        const first = new Conversation(`prepared`);
        first.draft.value = `fix the login redirect`;
        first.selection.apply({ kind: `selectModel`, pick: { provider: `cursor`, value: `composer-2.5` } });
        const second = new Conversation(`beside`);
        second.draft.value = `write the release notes`;
        second.selection.apply({ kind: `selectModel`, pick: { provider: `claude`, value: `claude-opus-5` } });
        useChat().conversations.value = [...useChat().conversations.value, first, second];

        const shown = (): { id: string; provider: string; model: string | undefined }[] =>
            useAgents()
                .lanes.value.active.map((card) => ({ id: card.id, provider: card.provider, model: card.model }))
                .toSorted((a, b) => a.id.localeCompare(b.id));

        expect(shown()).toEqual([
            { id: `beside`, provider: `claude`, model: `claude-opus-5` },
            { id: `prepared`, provider: `cursor`, model: `composer-2.5` },
        ]);

        // One draft re-pointed at another provider's model: its card follows at once, the other holds still.
        first.selection.apply({ kind: `selectModel`, pick: { provider: `claude`, value: `claude-sonnet-4-5-20250929` } });

        expect(shown()).toEqual([
            { id: `beside`, provider: `claude`, model: `claude-opus-5` },
            { id: `prepared`, provider: `claude`, model: `claude-sonnet-4-5-20250929` },
        ]);
    });

    // An untouched tab names no model, since nothing has been decided about it yet.
    it("leaves an untouched New agent card unpriced", () => {
        useChat().conversations.value = [...useChat().conversations.value, new Conversation(`fresh`)];

        expect(useAgents().lanes.value.active.map((card) => card.model)).toEqual([undefined]);
    });

    // A draft typed in the popped-out chat looks untouched over here, so clicking another card used to sweep it away;
    // the board reads the drawing window's own published strip (chatEcho) instead.
    it("draws a draft, named and marked, from the popped-out chat's strip, whatever this window holds", async () => {
        const { receiveChatNote } = await import("../conversations/run/chatChannel");
        const { receiveFloatingNote } = await import("../../workbench/window/floating");
        receiveFloatingNote({ kind: `here`, panel: `chat`, id: `w1`, since: 1 });
        // This window's own strip is empty of it; the card is drawn from the other window's note anyway.
        receiveChatNote({
            sandbox: undefined,
            note: { kind: `strip`, owner: `w1`, revision: ++stripRevision, strip: strip(draftTab(`fresh`, `fix the login redirect`, 1_700)) },
        });
        receiveChatNote({ sandbox: undefined, note: draftNote(`fresh`, `fix the login redirect`) });

        // The age is the draft's; guessing here would report this window's own boot time instead.
        expect(
            useAgents().lanes.value.active.map((card) => ({
                id: card.id,
                preview: previewOf(card.id),
                unsent: card.unsent,
                draftAt: card.draftAt,
                open: card.open,
            })),
        ).toEqual([{ id: `fresh`, preview: `fix the login redirect`, unsent: true, draftAt: 1_700, open: true }]);

        receiveChatNote({ sandbox: undefined, note: { kind: `strip`, owner: `w1`, revision: ++stripRevision, strip: strip() } });
        receiveFloatingNote({ kind: `gone`, panel: `chat`, id: `w1` });
    });

    // A window not drawing the chat keeps its tab frozen at whatever was in the composer when the panel left; this
    // window can't clear a mark for a composer it never sees, so it must trust the drawing window's own strip.
    it("drops the mark when the popped-out chat says the message went, whatever this window's frozen tab holds", async () => {
        const { receiveChatNote } = await import("../conversations/run/chatChannel");
        const { receiveFloatingNote } = await import("../../workbench/window/floating");
        setAgents([registered(`a1`)], 0);
        const conversation = new Conversation(`a1`);
        conversation.registered.value = true;
        conversation.draft.value = `fix the login redirect`;
        useChat().conversations.value = [...useChat().conversations.value, conversation];
        receiveFloatingNote({ kind: `here`, panel: `chat`, id: `w1`, since: 1 });
        receiveChatNote({
            sandbox: undefined,
            note: {
                kind: `strip`,
                owner: `w1`,
                revision: ++stripRevision,
                strip: strip({ ...draftTab(`a1`, `fix the login redirect`), registered: true, standing: `resumed` }),
            },
        });
        expect(useAgents().lanes.value.finished.map((card) => card.unsent)).toEqual([true]);

        // Sent out there: the draft goes, and the holder's next strip carries the tab without words.
        receiveChatNote({ sandbox: undefined, note: goneNote(`a1`) });
        receiveChatNote({
            sandbox: undefined,
            note: {
                kind: `strip`,
                owner: `w1`,
                revision: ++stripRevision,
                strip: strip({ ...draftTab(`a1`), registered: true, standing: `resumed` }),
            },
        });

        expect(useAgents().lanes.value.finished.map((card) => ({ id: card.id, unsent: card.unsent }))).toEqual([{ id: `a1`, unsent: false }]);
        await nextTick();
        // And this window's frozen composer, which held the same words, lets them go with it rather than writing them back.
        expect(conversation.draft.value).toBe(``);

        receiveFloatingNote({ kind: `gone`, panel: `chat`, id: `w1` });
    });

    // The rail's × removes the chat from that surface only, and moves nothing: the words were the draft before the close
    // and are after it, so the card is one continuous card that only stops being open.
    it("keeps a draft card in place when the popped-out chat closes its tab", async () => {
        const { receiveChatNote } = await import("../conversations/run/chatChannel");
        const { receiveFloatingNote } = await import("../../workbench/window/floating");
        receiveFloatingNote({ kind: `here`, panel: `chat`, id: `w1`, since: 1 });
        receiveChatNote({
            sandbox: undefined,
            note: { kind: `strip`, owner: `w1`, revision: ++stripRevision, strip: strip(draftTab(`fresh`, `fix the login redirect`, 1_700)) },
        });
        receiveChatNote({ sandbox: undefined, note: draftNote(`fresh`, `fix the login redirect`) });
        const card = (): { id: string; open: boolean; unsent: boolean; preview: string | undefined; updatedAt: number }[] =>
            useAgents().lanes.value.active.map((entry) => ({
                id: entry.id,
                open: entry.open,
                unsent: entry.unsent,
                preview: previewOf(entry.id),
                updatedAt: entry.updatedAt,
            }));
        expect(card()).toEqual([{ id: `fresh`, open: true, unsent: true, preview: `fix the login redirect`, updatedAt: 0 }]);

        receiveChatNote({ sandbox: undefined, note: { kind: `strip`, owner: `w1`, revision: ++stripRevision, strip: strip() } });

        expect(card()).toEqual([{ id: `fresh`, open: false, unsent: true, preview: `fix the login redirect`, updatedAt: 0 }]);
        receiveFloatingNote({ kind: `gone`, panel: `chat`, id: `w1` });
    });

    // The opposite trip, and the one a reader clicks. The card used to drop off the board while its words were handed to
    // the popped-out chat and come back nameless a round trip later; nothing is handed now, so it never moves.
    it("holds a draft card in place while a click opens its chat in the popped-out window", async () => {
        const { receiveChatNote } = await import("../conversations/run/chatChannel");
        const { receiveFloatingNote } = await import("../../workbench/window/floating");
        const { open } = await import("./useAgents-actions");
        receiveFloatingNote({ kind: `here`, panel: `chat`, id: `w1`, since: 1 });
        receiveChatNote({ sandbox: undefined, note: { kind: `strip`, owner: `w1`, revision: ++stripRevision, strip: strip() } });
        receiveChatNote({ sandbox: undefined, note: draftNote(`fresh`, `fix the login redirect`) });
        const card = (): { id: string; open: boolean; unsent: boolean; preview: string | undefined }[] =>
            useAgents().lanes.value.active.map((entry) => ({ id: entry.id, open: entry.open, unsent: entry.unsent, preview: previewOf(entry.id) }));
        expect(card()).toEqual([{ id: `fresh`, open: false, unsent: true, preview: `fix the login redirect` }]);

        open(useAgents().lanes.value.active[0]!, `peek`);
        expect(card()).toEqual([{ id: `fresh`, open: false, unsent: true, preview: `fix the login redirect` }]);

        receiveChatNote({
            sandbox: undefined,
            note: { kind: `strip`, owner: `w1`, revision: ++stripRevision, strip: strip(draftTab(`fresh`, `fix the login redirect`, 1_700)) },
        });
        expect(card()).toEqual([{ id: `fresh`, open: true, unsent: true, preview: `fix the login redirect` }]);

        // Sent out there, and the tab closed: nothing is left to card.
        receiveChatNote({ sandbox: undefined, note: goneNote(`fresh`) });
        receiveChatNote({ sandbox: undefined, note: { kind: `strip`, owner: `w1`, revision: ++stripRevision, strip: strip() } });
        await nextTick();
        expect(activeIds()).toEqual([]);

        receiveFloatingNote({ kind: `gone`, panel: `chat`, id: `w1` });
    });

    // The words and `draftAt` are not confined to nameless cards: a titled agent's half-written follow-up needs the
    // same mark (UnsentMark), carrying which message and how old for screen readers.
    it("carries the message's words and its age on a card that has a title of its own", () => {
        setAgents([registered(`a1`)], 0);
        const conversation = new Conversation(`a1`);
        conversation.registered.value = true;
        conversation.draft.value = `and one more thing`;
        conversation.draftAt.value = 1_700;
        useChat().conversations.value = [...useChat().conversations.value, conversation];

        expect(useAgents().lanes.value.finished.map((card) => ({ preview: previewOf(card.id), draftAt: card.draftAt }))).toEqual([
            { preview: `and one more thing`, draftAt: 1_700 },
        ]);
    });

    // A conversation whose send was refused has no registry entry, but reading that as a draft put an unactionable
    // card above genuinely working agents; it belongs in Attention as `failed`, closable.
    it("cards a conversation whose send was refused as failed, in Attention rather than among the working", () => {
        const conversation = new Conversation(`refused`);
        conversation.error.value = `invalid attachment path: nope.png`;
        useChat().conversations.value = [...useChat().conversations.value, conversation];

        expect(activeIds()).toEqual([]);
        expect(useAgents().lanes.value.attention.map((entry) => ({ id: entry.id, status: entry.status }))).toEqual([
            { id: `refused`, status: `failed` },
        ]);
    });

    // The error is about the last send, not the conversation; a successful turn clears it.
    it("cards it as a draft again once a turn is under way", () => {
        const conversation = new Conversation(`refused`);
        conversation.error.value = `invalid attachment path: nope.png`;
        useChat().conversations.value = [...useChat().conversations.value, conversation];
        conversation.error.value = null;

        expect(activeIds()).toEqual([`refused`]);
    });

    // A sent turn the daemon hasn't filed yet is `starting`, carrying what the browser itself knows (model, elapsed)
    // instead of the bare wire fields a spinner used to show alone.
    it("cards a sent turn the fleet has not registered as starting, with the settings and elapsed it knows", () => {
        const conversation = new Conversation(`sent`);
        conversation.selection.apply({ kind: `set`, picks: { model: `claude-opus-5` } });
        runningTurn(conversation.turn, 4_000);
        useChat().conversations.value = [...useChat().conversations.value, conversation];

        expect(
            useAgents().lanes.value.active.map((card) => ({ id: card.id, status: card.status, model: card.model, startedAt: card.startedAt })),
        ).toEqual([{ id: `sent`, status: `starting`, model: `claude-opus-5`, startedAt: 4_000 }]);
    });

    // The registered sibling of the case above: the roster is authoritative about a filed agent, but it cannot be
    // first. The send is known here a whole round trip before the frame that would move the card, and a card that
    // stays in Finished after the press reads as a press that missed.
    it("moves a finished agent to Active on the send, before any roster frame says so", () => {
        setAgents([registered(`a1`)], 0);
        const conversation = new Conversation(`a1`);
        conversation.registered.value = true;
        runningTurn(conversation.turn, 4_000);
        useChat().conversations.value = [...useChat().conversations.value, conversation];

        expect(useAgents().lanes.value.finished).toEqual([]);
        // `running`, not `starting`: the agent IS registered, and the turn's own start rides with it so the card's
        // elapsed clock doesn't count from the previous turn.
        expect(
            useAgents().lanes.value.active.map((card) => ({ id: card.id, status: card.status, startedAt: card.startedAt, unread: card.unread })),
        ).toEqual([{ id: `a1`, status: `running`, startedAt: 4_000, unread: false }]);
    });

    // The case that stranded "Have the agent resolve it": the daemon derives a refused land's conflict flag from the
    // `conflict` status, so a running turn never carries one, and a drawing of the turn that kept the flag kept the card
    // in Attention until the roster said otherwise itself.
    it("moves a conflicted agent to Active on the send, with none of its refused land left on the card", () => {
        const refused = registered(`a1`);
        setAgents([{ ...refused, status: `conflict`, attention: { ...refused.attention, conflict: true }, conflictCauses: [`diverged`] }], 0);
        const conversation = new Conversation(`a1`);
        conversation.registered.value = true;
        runningTurn(conversation.turn, 4_000);
        useChat().conversations.value = [...useChat().conversations.value, conversation];

        expect(useAgents().lanes.value.attention).toEqual([]);
        expect(
            useAgents().lanes.value.active.map((card) => ({
                id: card.id,
                status: card.status,
                conflict: card.attention.conflict,
                causes: card.conflictCauses,
            })),
        ).toEqual([{ id: `a1`, status: `running`, conflict: false, causes: undefined }]);
    });

    // The rollback, and it needs no rollback code: a refused send ends the local turn, and the roster's own status is
    // what the card was always falling back to.
    it("drops the card back to the roster's own lane the moment the local turn ends", () => {
        setAgents([registered(`a1`)], 0);
        const conversation = new Conversation(`a1`);
        conversation.registered.value = true;
        runningTurn(conversation.turn, 4_000);
        useChat().conversations.value = [...useChat().conversations.value, conversation];
        expect(activeIds()).toEqual([`a1`]);

        conversation.turn.phase.value = IDLE;

        expect(activeIds()).toEqual([]);
        expect(useAgents().lanes.value.finished.map((card) => ({ id: card.id, status: card.status }))).toEqual([{ id: `a1`, status: `landed` }]);
    });

    // The bound on the whole claim: a strip left behind by a window that died mid-turn is older than the last word the
    // daemon wrote about the agent, so it can never hold a settled card in Active.
    it("ignores a turn older than the roster's own last word about the agent", () => {
        setAgents([registered(`a1`)], 0);
        const conversation = new Conversation(`a1`);
        conversation.registered.value = true;
        // `registered()` stamps updatedAt at 1_000: the daemon has already spoken about this agent since.
        runningTurn(conversation.turn, 500);
        useChat().conversations.value = [...useChat().conversations.value, conversation];

        expect(activeIds()).toEqual([]);
        expect(useAgents().lanes.value.finished.map((card) => card.id)).toEqual([`a1`]);
    });

    // A parked turn is streaming too (the card waits inside the turn), so this claim must not drag one out of the lane
    // where its question is answered.
    it("leaves a card parked on the user in Attention, whatever this window is streaming", () => {
        const parked = registered(`a1`);
        setAgents([{ ...parked, status: `awaiting`, attention: { ...parked.attention, question: true } }], 0);
        const conversation = new Conversation(`a1`);
        conversation.registered.value = true;
        runningTurn(conversation.turn, 4_000);
        useChat().conversations.value = [...useChat().conversations.value, conversation];

        expect(activeIds()).toEqual([]);
        expect(useAgents().lanes.value.attention.map((card) => ({ id: card.id, status: card.status }))).toEqual([{ id: `a1`, status: `awaiting` }]);
    });

    // A person ending the turn in the chat moves the card in the press's own frame: the daemon's `stopping` is a round
    // trip away and the turn's stream seconds behind that. This is also the card the chat draws its live line from, so
    // the two cannot disagree about one Stop, and the draw lasts exactly as long as the chat's stream of that turn.
    it("files a turn stopped in the chat under Attention from the press, until the chat's stream of it closes", () => {
        const running = registered(`a1`);
        setAgents([{ ...running, status: `running`, startedAt: 4_000, updatedAt: 4_000 }], 0);
        const conversation = new Conversation(`a1`);
        conversation.registered.value = true;
        runningTurn(conversation.turn, 4_000);
        useChat().conversations.value = [...useChat().conversations.value, conversation];
        expect(activeIds()).toEqual([`a1`]);

        conversation.turn.endedByReader(`stop`);

        expect(activeIds()).toEqual([]);
        expect(useAgents().lanes.value.attention.map((card) => ({ id: card.id, status: card.status }))).toEqual([{ id: `a1`, status: `stopping` }]);

        // The daemon settles the turn first, its stream still closing here: the card keeps the one word until it has.
        setAgents([{ ...running, status: `stopped`, updatedAt: 5_000 }], 1);
        expect(useAgents().agentById(`a1`)?.status).toBe(`stopping`);
        conversation.turn.phase.value = IDLE;
        expect(useAgents().agentById(`a1`)?.status).toBe(`stopped`);
    });

    // A 401 armed "continues automatically" and a stop came a second later, while the roster went on reading `resuming`
    // (the sandbox keeps that flag once a stop replaces the hold): the sidebar said working for 41 minutes beside the
    // chat's "stopped short". The card wears the stop the chat saw, until the roster says anything but `resuming`.
    it("files a resume a later stop took back, as the chat saw it, under Attention with the stop's words", () => {
        const held = registered(`a1`);
        setAgents([{ ...held, status: `resuming`, updatedAt: 4_000 }], 0);
        const conversation = new Conversation(`a1`);
        conversation.registered.value = true;
        useChat().conversations.value = [...useChat().conversations.value, conversation];
        expect(activeIds()).toEqual([`a1`]);

        conversation.failures.apply({ kind: `error`, code: `claude-token-refused`, message: `401 revoked`, autoResume: `scheduled` });
        expect(activeIds()).toEqual([`a1`]);
        conversation.failures.apply({ kind: `error`, message: `Claude Code returned an error result: 401` });

        expect(activeIds()).toEqual([]);
        const card = useAgents().agentById(`a1`);
        expect({ status: card?.status, failure: card?.failure }).toEqual({ status: `error`, failure: `Claude Code returned an error result: 401` });
        // The roster moving on is newer than anything this chat saw.
        setAgents([{ ...held, status: `running`, startedAt: 6_000, updatedAt: 6_000 }], 1);
        expect(useAgents().agentById(`a1`)?.status).toBe(`running`);
    });

    // Waving a parked card away ends the turn too, but owes nothing after: Finished from the press, the question gone
    // with the turn that asked it, as the daemon will say it.
    it("files a turn whose question was waved away in the chat under Finished, its question gone", () => {
        const parked = registered(`a1`);
        setAgents([{ ...parked, status: `awaiting`, startedAt: 4_000, attention: { ...parked.attention, question: true } }], 0);
        const conversation = new Conversation(`a1`);
        conversation.registered.value = true;
        runningTurn(conversation.turn, 4_000);
        useChat().conversations.value = [...useChat().conversations.value, conversation];

        conversation.turn.endedByReader(`dismiss`);

        expect(useAgents().lanes.value.finished.map((card) => ({ id: card.id, status: card.status, question: card.attention.question }))).toEqual([
            { id: `a1`, status: `dismissing`, question: false },
        ]);
    });

    // A first turn stopped before the daemon has filed it has no roster entry to draw over, only the tab's own card.
    it("draws a first turn stopped before the daemon filed it as stopping too", () => {
        const conversation = new Conversation(`sent`);
        runningTurn(conversation.turn, 4_000);
        useChat().conversations.value = [...useChat().conversations.value, conversation];

        conversation.turn.endedByReader(`stop`);

        expect(useAgents().lanes.value.attention.map((card) => ({ id: card.id, status: card.status }))).toEqual([{ id: `sent`, status: `stopping` }]);
    });

    // Opening a `starting` card latches it as registered, which used to make the drafts half skip it while the
    // registry had no entry yet, vanishing the agent from every lane.
    it("keeps a starting card on the board when it is opened, and leaves its placement alone", () => {
        const conversation = new Conversation(`sent`);
        runningTurn(conversation.turn);
        useChat().conversations.value = [...useChat().conversations.value, conversation];
        const card = useAgents().lanes.value.active[0]!;

        useAgents().open(card);

        expect(conversation.registered.value).toBe(false);
        expect(conversation.isolated.value).toBe(true);
        expect(activeIds()).toEqual([`sent`]);
    });

    it("stops carding a conversation once the roster registers it: one card, from the registry", () => {
        const conversation = new Conversation(`a1`);
        useChat().conversations.value = [...useChat().conversations.value, conversation];

        setAgents([registered(`a1`)], 1);

        expect(conversation.registered.value).toBe(true);
        expect(activeIds()).toEqual([]);
        expect(useAgents().lanes.value.finished.map((entry) => entry.id)).toEqual([`a1`]);
    });

    // Edit on the message a scheduled conversation was opened by: the sandbox empties the queue (an idle row), forgets the
    // conversation seconds later once its records are gone, and only then answers. Read alone, those frames drew the
    // card in Finished, then nowhere, then a draft again. From the press the card is the composer's draft, in Active,
    // through every one of them.
    it("keeps a conversation leaving with its taken-back message as the composer's draft, in Active, throughout", () => {
        const conversation = new Conversation(`booked`);
        useChat().conversations.value = [...useChat().conversations.value, conversation];
        const waiting = { id: `m-1`, text: `write the release notes`, voice: `person`, queuedAt: 1_000, revision: 1, until: 90_000 } as const;
        setAgents([{ ...registered(`booked`), status: `idle`, queue: { items: [waiting], revision: 1, paused: `scheduled`, until: 90_000 }, next: { kind: `send`, at: 90_000, count: 1 } }], 1);
        expect(activeIds()).toEqual([`booked`]);
        const standing = (): unknown => useAgents().lanes.value.active.map((card) => ({ id: card.id, status: card.status, unsent: card.unsent }));
        const asDraft = [{ id: `booked`, status: `draft`, unsent: true }];

        // The press: the words are in the composer and the message is on its way out.
        conversation.turn.takingBack.value = `m-1`;
        conversation.draft.value = waiting.text;
        expect(standing()).toEqual(asDraft);
        // The sandbox's queue emptied: an idle row that has never run.
        setAgents([{ ...registered(`booked`), status: `idle` }], 2);
        expect(standing()).toEqual(asDraft);
        expect(useAgents().lanes.value.finished).toEqual([]);
        // Forgotten, before the answer reaches this window. An id leaving the roster re-reads the archive list.
        daemon.archived.mockResolvedValueOnce(AgentsListSchema.parse({ agents: [], rev: 3 }));
        setAgents([], 3);
        expect(standing()).toEqual(asDraft);
        // The answer: the conversation went with the message, and this chat is a new one again.
        conversation.registered.value = false;
        expect(standing()).toEqual(asDraft);
    });

    // The answer can beat the roster's own news of the forget: a frame still listing the old row neither files the chat
    // back under it nor draws it, and the first frame without it ends the take-back.
    it("neither re-files nor draws the row a frame still lists after the conversation went with its message", () => {
        const conversation = new Conversation(`booked`);
        useChat().conversations.value = [...useChat().conversations.value, conversation];
        setAgents([{ ...registered(`booked`), status: `idle`, queue: { items: [], revision: 2 } }], 1);
        conversation.turn.takingBack.value = `m-1`;
        conversation.draft.value = `write the release notes`;
        conversation.registered.value = false;

        setAgents([{ ...registered(`booked`), status: `idle`, queue: { items: [], revision: 2 } }], 2);
        expect(conversation.registered.value).toBe(false);
        expect(activeIds()).toEqual([`booked`]);
        expect(useAgents().lanes.value.finished).toEqual([]);

        daemon.archived.mockResolvedValueOnce(AgentsListSchema.parse({ agents: [], rev: 3 }));
        setAgents([], 3);
        expect(conversation.turn.takingBack.value).toBeUndefined();
        expect(activeIds()).toEqual([`booked`]);
    });

    // A conversation that has run is more than its waiting message: its row stays the card, wherever the row stands.
    it("leaves a conversation that has run to its own row when its waiting message is taken back", () => {
        const conversation = new Conversation(`ran`);
        conversation.session.value = { id: `sess-1`, provider: `claude`, account: undefined, harness: `native` };
        useChat().conversations.value = [...useChat().conversations.value, conversation];
        setAgents([{ ...registered(`ran`), status: `idle`, turns: 2, sessionId: `sess-1` }], 1);

        conversation.turn.takingBack.value = `m-1`;
        conversation.draft.value = `and the changelog`;

        expect(activeIds()).toEqual([]);
        expect(useAgents().lanes.value.finished.map((card) => ({ id: card.id, unsent: card.unsent }))).toEqual([{ id: `ran`, unsent: true }]);
    });

    // Archiving from the board while its chat is open must close both views, not leave a phantom draft behind.
    it("takes the chat tab with the card, leaving nothing behind in either view", async () => {
        useChat().conversations.value = [...useChat().conversations.value, new Conversation(`a1`)];
        setAgents([registered(`a1`)], 1);
        daemon.archive.mockResolvedValueOnce({ moved: [{ ...registered(`a1`), archivedAt: 2_000 }], failed: [], rev: 2 } as never);

        await useAgents().archive([`a1`]);

        expect(useChat().conversations.value.some((conversation) => conversation.conversationId === `a1`)).toBe(false);
        expect(activeIds()).toEqual([]);
        expect(useAgents().lanes.value.finished).toEqual([]);
        expect(useAgents().archived.value.map((entry) => entry.id)).toEqual([`a1`]);
    });

    // An archived agent keeps its branch/diff/transcript; opening it from the archive must not re-board it.
    it("leaves it off the board when its tab is opened from the archive", () => {
        const { archived, open } = useAgents();
        const entry = { ...registered(`a1`), archivedAt: 2_000 };
        archived.value = [{ ...entry, open: false, unread: false, unsent: false }];

        open(entry);

        expect(activeIds()).toEqual([]);
        expect(useChat().conversations.value.some((conversation) => conversation.conversationId === `a1`)).toBe(true);
    });

    // A dropped stream empties the roster wholesale; that must not turn every open tab into a fresh draft.
    it("does not turn every open agent tab into a draft when the stream drops", () => {
        useChat().conversations.value = [...useChat().conversations.value, new Conversation(`a1`)];
        setAgents([registered(`a1`)], 1);

        resetSandboxScope();

        expect(activeIds()).toEqual([]);
    });

    // A conversation reopened from History has no registry entry either, but it isn't new work: carding it as a draft
    // put old history at the head of Active. Nothing is running or owed, so it's `finished`.
    it("cards a conversation reopened from History as an earlier chat, not as a fresh draft", () => {
        const conversation = new Conversation(`old-chat`);
        conversation.session.value = { id: `sess-1`, provider: `claude`, account: undefined, harness: `native` };
        useChat().conversations.value = [...useChat().conversations.value, conversation];

        expect(activeIds()).toEqual([]);
        expect(useAgents().lanes.value.finished.map((entry) => ({ id: entry.id, status: entry.status }))).toEqual([
            { id: `old-chat`, status: `resumed` },
        ]);
    });

    // Archived means off the board: words left in its composer wait with the archived card, which wears the mark,
    // rather than lifting it back where Clear can no longer take it.
    it("keeps an archived session in the archive while its closed chat holds an unsent message, marked on its card", () => {
        const { archived, open } = useAgents();
        const entry = { ...registered(`a1`), archivedAt: 2_000 };
        archived.value = [{ ...entry, open: false, unread: false, unsent: false }];
        open(entry);
        const conversation = useChat().conversations.value.find((candidate) => candidate.conversationId === `a1`)!;
        conversation.draft.value = `and one more thing —`;

        useChat().closeTabs(new Set([`a1`]));

        expect(useAgents().lanes.value.finished.map((card) => card.id)).toEqual([]);
        expect(withKeptWords(archived.value[0]!)).toMatchObject({ id: `a1`, unsent: true, archivedAt: 2_000 });
    });

    // Whitespace isn't a message, matching send()'s own rule; either way the card stays filed.
    it("keeps it in the archive whether the message is typed or cleared", () => {
        const { archived, open } = useAgents();
        const entry = { ...registered(`a1`), archivedAt: 2_000 };
        archived.value = [{ ...entry, open: false, unread: false, unsent: false }];
        open(entry);
        const conversation = useChat().conversations.value.find((candidate) => candidate.conversationId === `a1`)!;
        conversation.draft.value = `and one more thing —`;

        conversation.draft.value = `   `;

        expect(useAgents().lanes.value.finished).toEqual([]);
    });
});

// The Finished lane windows to FINISHED_WINDOW cards, so an old session sits behind the fold until its chat gets
// unsent words, which move it ahead regardless of age.
describe("the finished fold", () => {
    // Unread is derived, not declared: no `seenAt` against a positive `updatedAt` is what makes it true.
    const landed = (id: string, updatedAt: number): AgentSummary => ({
        id,
        status: `landed`,
        provider: `claude`,
        harness: `native`,
        updatedAt,
        attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
    });
    const shownIds = (): string[] => windowFinished(useAgents().lanes.value.finished, undefined, (entry) => entry.id).shown.map((entry) => entry.id);

    beforeEach(() => {
        resetSandboxScope();
        useAgents().archived.value = [];
        const other = new Conversation();
        other.registered.value = true;
        useChat().conversations.value = [other];
    });

    // The reported case: the searched-up session is the oldest in the lane and folded away, until writing in it moves
    // it to the front.
    it("holds the oldest finished card in front of the fold when its chat has a message waiting", () => {
        const oldest = `a${FINISHED_WINDOW + 1}`;
        const conversation = new Conversation(oldest);
        conversation.registered.value = true;
        useChat().conversations.value = [...useChat().conversations.value, conversation];
        setAgents(
            Array.from({ length: FINISHED_WINDOW + 2 }, (_, at) => landed(`a${at}`, 1_000 - at)),
            1,
        );
        expect(shownIds()).not.toContain(oldest);

        conversation.draft.value = `picking this back up:`;

        expect(useAgents().lanes.value.finished[0]?.id).toBe(oldest);
        expect(shownIds()).toContain(oldest);
    });

    // Ordering, not pinning: unsent cards lead by recency among themselves, and past a window's worth the fold still
    // applies.
    it("orders every unsent card ahead of the sent ones", () => {
        const held = [`a6`, `a7`, `a8`].map((id, at) => {
            const conversation = new Conversation(id);
            conversation.registered.value = true;
            // Draft time participates in recency: never rely on these writes sharing a wall-clock millisecond.
            conversation.draftAt.value = 3_000 - at;
            conversation.draft.value = `later`;
            return conversation;
        });
        useChat().conversations.value = [...useChat().conversations.value, ...held];

        setAgents(
            Array.from({ length: 9 }, (_, at) => landed(`a${at}`, 1_000 - at)),
            1,
        );

        expect(
            useAgents()
                .lanes.value.finished.slice(0, 3)
                .map((entry) => entry.id),
        ).toEqual([`a6`, `a7`, `a8`]);
    });

    // Below the unsent card the lane is a plain timeline: what each card still owes is drawn on it and never moves it,
    // so an unfinished checklist (`a3`, oldest) sorts under a press (`a2`) that sorts under a receipt (`a0`) that is
    // newer than both.
    it("orders everything but the unsent card by time, whatever it still owes", () => {
        const writing = new Conversation(`a1`);
        writing.registered.value = true;
        writing.draft.value = `picking this back up:`;
        useChat().conversations.value = [...useChat().conversations.value, writing];

        setAgents(
            [
                landed(`a0`, 3_000),
                landed(`a1`, 1_000),
                { ...landed(`a2`, 2_000), status: `ready` },
                { ...landed(`a3`, 1_500), unfinished: { at: 900, steps: { open: 2, total: 5, next: `Cover it with tests` } } },
            ],
            1,
        );

        expect(useAgents().lanes.value.finished.map((entry) => entry.id)).toEqual([`a1`, `a0`, `a2`, `a3`]);
    });

    // The reported case: a lane led by two-hour-old branches while the session that had just ended sat fifth, because
    // owing a press outranked time for four hours after it. Nothing a card owes outranks time now.
    it("puts the session that just ended at the head, over every older card owing a press", () => {
        const hour = 3_600_000;
        const now = 100_000_000;
        setAgents(
            [
                // Steps it never completed: the one thing a turn is still recorded as leaving open, now that no check
                // runs inside it to be left failing.
                {
                    ...landed(`unfinished-2h`, now - 2 * hour),
                    unfinished: { at: now - 2 * hour, steps: { open: 1, total: 4, next: `Run it against staging` } },
                },
                { ...landed(`ready-3h`, now - 3 * hour), status: `ready` },
                landed(`just-finished`, now),
                { ...landed(`reland-15h`, now - 15 * hour), landedPresence: { landed: 2, present: 1 } },
                landed(`receipt-22h`, now - 22 * hour),
            ],
            1,
        );

        expect(useAgents().lanes.value.finished.map((entry) => entry.id)).toEqual([
            `just-finished`,
            `unfinished-2h`,
            `ready-3h`,
            `reland-15h`,
            `receipt-22h`,
        ]);
    });

    // The one exception to the timeline: unsent words live only in this browser, so a fold really does lose them, and
    // age is what makes that likely rather than what makes it acceptable.
    it("keeps a day-old unsent card above everything, presses and fresh finishes alike", () => {
        const hour = 3_600_000;
        const now = 100_000_000;
        const writing = new Conversation(`stale-unsent`);
        writing.registered.value = true;
        writing.draft.value = `picking this back up:`;
        useChat().conversations.value = [...useChat().conversations.value, writing];

        setAgents(
            [landed(`receipt-now`, now), { ...landed(`ready-9h`, now - 9 * hour), status: `ready` }, landed(`stale-unsent`, now - 26 * hour)],
            1,
        );

        // The press sorts on its own time, under the fresh receipt; the unsent card leads though it is the oldest of the three.
        expect(useAgents().lanes.value.finished.map((entry) => entry.id)).toEqual([`stale-unsent`, `receipt-now`, `ready-9h`]);
    });

    // End to end, the sort and the window have to agree, or one buries what the other surfaced: a day's worth of
    // unlanded branches used to fill the window by itself, leaving no room for the session that had just ended.
    it("puts a session that just finished at the head of the window with a day of unlanded branches behind it", () => {
        const hour = 3_600_000;
        const now = 100_000_000;
        setAgents(
            [
                landed(`just-finished`, now),
                ...Array.from({ length: 8 }, (_, at) => ({ ...landed(`stale-ready-${at}`, now - (6 + at) * hour), status: `ready` as const })),
            ],
            1,
        );
        const { shown, hidden } = windowFinished(useAgents().lanes.value.finished, undefined, (entry) => entry.id);

        expect(shown[0]?.id).toBe(`just-finished`);
        // Seven cards, not nine: the stale presses sit under the timeline and the last of them fold, reachable behind the row.
        expect(shown.map((entry) => entry.id)).toEqual([`just-finished`, ...Array.from({ length: 6 }, (_, at) => `stale-ready-${at}`)]);
        expect(hidden).toBe(2);
    });
});

// An unresolved tie falls to `fleet`'s own order, sorted by updatedAt; since that ticks per agent independently,
// tied cards reshuffled every frame. Ties are ordinary: a resumed batch shares one `startedAt`.
describe("lane order holds still", () => {
    const running = (id: string, startedAt: number, updatedAt: number): AgentSummary => ({
        id,
        status: `running`,
        provider: `claude`,
        harness: `native`,
        startedAt,
        updatedAt,
        attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
    });
    const activeIds = (): string[] => useAgents().lanes.value.active.map((entry) => entry.id);

    beforeEach(() => {
        resetSandboxScope();
        useAgents().archived.value = [];
        const other = new Conversation();
        other.registered.value = true;
        useChat().conversations.value = [other];
    });

    // Four agents resumed at once, each reporting its own activity, used to trade places every second; the lane must
    // settle on one order and hold it.
    it("holds agents that started in the same millisecond in place as their activity ticks", () => {
        const batch = [`c`, `a`, `d`, `b`];
        setAgents(
            batch.map((id) => running(id, 5_000, 5_000)),
            1,
        );
        const settled = activeIds();

        expect(settled).toHaveLength(4);
        // Each in turn becomes most recently active: the frames that used to re-deal the lane.
        for (const [at, live] of batch.entries()) {
            setAgents(
                batch.map((id) => running(id, 5_000, id === live ? 6_000 + at : 5_000)),
                at + 2,
            );

            expect(activeIds()).toEqual(settled);
        }
    });

    // Attention orders on updatedAt alone, so two agents asking at once tie outright too.
    it("holds the attention lane still when two cards share an updatedAt", () => {
        const asking = (id: string): AgentSummary => ({
            ...running(id, 5_000, 7_000),
            status: `awaiting`,
            attention: { plan: false, question: true, permission: false, capability: false, credential: false, conflict: false },
        });
        setAgents([asking(`b`), asking(`a`)], 1);
        const settled = useAgents().lanes.value.attention.map((entry) => entry.id);

        // The daemon's roster order is not a promise; the lane must not move just because it changed.
        setAgents([asking(`a`), asking(`b`)], 2);

        expect(useAgents().lanes.value.attention.map((entry) => entry.id)).toEqual(settled);
    });
});

// Archiving is the routine way an agent leaves the fleet: it never asks first, never interrupts, and always keeps
// a way back.
describe("archive", () => {
    const agent = (id: string): AgentSummary => ({
        id,
        status: `landed`,
        provider: `claude`,
        harness: `native`,
        updatedAt: 1_000,
        attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
    });
    const archivedAgent = (id: string): AgentSummary => ({ ...agent(id), archivedAt: 2_000 });
    // This suite's own agent tabs; reset also installs a main-tree chat no archive case is about.
    const openTabs = (): string[] =>
        useChat()
            .conversations.value.map((conversation) => conversation.conversationId)
            .filter((id) => [`a`, `b`].includes(id));

    // The store is a module singleton, so each case resets the roster, undo set and reports (promises about one
    // daemon) plus the tab strip, since archiving now writes to it.
    beforeEach(() => {
        // Stubbed to resolve by default: an archive fires the daemon's best-effort side calls, and undefined isn't
        // something they survive. Per-case mocks still take precedence.
        resetDaemon({});
        resetSandboxScope();
        // The receipt is the app's shared channel; a desync must not wipe what else is on screen.
        useNotifications().dismissReceipt();
        useAgents().archived.value = [];
        const other = new Conversation();
        other.isolated.value = false;
        useChat().conversations.value = [other];
    });

    it("moves what the daemon says moved, and keeps a way back without saying a word", async () => {
        const { archive, notice, undoable, archivedFlash, lanes, archived } = useAgents();
        const { receipt } = useNotifications();
        setAgents([agent(`a`), agent(`b`)], 1);
        const flashes = archivedFlash.value;
        daemon.archive.mockResolvedValueOnce({ moved: [archivedAgent(`a`)], failed: [], rev: 2 } as never);

        await archive([`a`]);

        expect(daemon.archive).toHaveBeenCalledWith({ ids: [`a`] });
        expect(lanes.value.finished.map((entry) => entry.id)).toEqual([`b`]);
        // Archive half fills from the same response, no second round-trip, so a cross-half lookup resolves at once.
        expect(archived.value.map((entry) => entry.id)).toEqual([`a`]);
        // The whole point of the rework: the routine single-card case interrupts nobody.
        expect(receipt.value).toBeUndefined();
        expect(notice.value).toBeUndefined();
        // Quiet isn't unrecoverable: the undo is held and the counter still pulses.
        expect(undoable.value).toEqual([`a`]);
        expect(archivedFlash.value).toBe(flashes + 1);
    });

    // Behind one press sit a commit, checkout teardown and ref park per repo, so the old code held the card still for
    // as long as git took. The card now leaves on the press; the daemon's answer only ever corrects it.
    describe("before the daemon has answered", () => {
        // A request left open on purpose, so assertions land in the frame the user actually sees.
        const held = <T>(): { answer: Promise<T>; give: (value: T) => void; refuse: (error: Error) => void } => {
            let give!: (value: T) => void;
            let refuse!: (error: Error) => void;
            const answer = new Promise<T>((resolve, reject) => {
                give = resolve;
                refuse = reject;
            });
            return { answer, give, refuse };
        };

        it("takes the card off the board on the press, and leaves it off when the archive lands", async () => {
            const { archive, lanes } = useAgents();
            setAgents([agent(`a`), agent(`b`)], 1);
            const request = held<{ moved: AgentSummary[]; failed: never[]; rev: number }>();
            daemon.archive.mockReturnValueOnce(request.answer as never);

            const press = archive([`a`]);

            // Not awaited: the daemon has said nothing yet, which is the whole point of the change.
            expect(lanes.value.finished.map((entry) => entry.id)).toEqual([`b`]);
            request.give({ moved: [archivedAgent(`a`)], failed: [], rev: 2 });
            await press;
            expect(lanes.value.finished.map((entry) => entry.id)).toEqual([`b`]);
        });

        it("slides the card back when the press fails, under the notice that says why", async () => {
            const { archive, lanes, notice } = useAgents();
            setAgents([agent(`a`), agent(`b`)], 1);
            daemon.archive.mockRejectedValueOnce(new Error(`the agent's turn is running`));

            await archive([`a`]);

            expect(lanes.value.finished.map((entry) => entry.id).toSorted()).toEqual([`a`, `b`]);
            expect(notice.value).toContain(`the agent's turn is running`);
        });

        // The removal is only a guess: an agent the daemon declines (a turn that started under the press) must come
        // back,
        // while the rest stay gone.
        it("hands back exactly what the daemon declined", async () => {
            const { archive, lanes, archived, undoable } = useAgents();
            setAgents([agent(`a`), agent(`b`)], 1);
            daemon.archive.mockResolvedValueOnce({ moved: [archivedAgent(`a`)], failed: [], rev: 2 } as never);

            await archive([`a`, `b`]);

            expect(lanes.value.finished.map((entry) => entry.id)).toEqual([`b`]);
            expect(archived.value.map((entry) => entry.id)).toEqual([`a`]);
            expect(undoable.value).toEqual([`a`]);
        });

        // "Nothing moved" is the case the optimistic removal got entirely wrong, so the board goes back whole.
        it("puts the whole lane back when nothing moved", async () => {
            const { archive, lanes } = useAgents();
            const { receipt } = useNotifications();
            setAgents([agent(`a`), agent(`b`)], 1);
            daemon.archive.mockResolvedValueOnce({ moved: [], failed: [], rev: 2 } as never);

            await archive();

            expect(lanes.value.finished.map((entry) => entry.id).toSorted()).toEqual([`a`, `b`]);
            expect(receipt.value?.title).toContain(`Nothing to archive`);
        });

        // A refusal (deleted repo, locked checkout) answers 200 with nothing moved; the daemon now names what and why,
        // on
        // the persistent strip rather than as a false "nothing to archive".
        it("says why the daemon refused, instead of claiming there was nothing to archive", async () => {
            const { archive, lanes, notice } = useAgents();
            const { receipt } = useNotifications();
            setAgents([agent(`a`)], 1);
            daemon.archive.mockResolvedValueOnce({
                moved: [],
                failed: [{ id: `a`, reason: `fatal: not a git repository` }],
                rev: 2,
            } as never);

            await archive([`a`]);

            expect(lanes.value.finished.map((entry) => entry.id)).toEqual([`a`]);
            expect(notice.value).toContain(`git repository`);
            expect(receipt.value).toBeUndefined();
        });

        // A mixed answer keeps the refused card's explanation instead of wiping it as "archive worked".
        it("keeps the refusal on screen when the rest of the press succeeded", async () => {
            const { archive, lanes, notice } = useAgents();
            setAgents([agent(`a`), agent(`b`)], 1);
            daemon.archive.mockResolvedValueOnce({
                moved: [archivedAgent(`b`)],
                failed: [{ id: `a`, reason: `worktree busy` }],
                rev: 2,
            } as never);

            await archive([`a`, `b`]);

            expect(lanes.value.finished.map((entry) => entry.id)).toEqual([`a`]);
            expect(notice.value).toContain(`worktree busy`);
        });

        // The rollback withdraws only its own unanswered intent: if two presses are open on one card and the failing
        // one
        // answers last, dropping the successful one's hold would put an archived card back for good.
        it("leaves a card another press did archive off the board when it rolls back", async () => {
            const { archive, lanes } = useAgents();
            setAgents([agent(`a`), agent(`b`)], 1);
            const first = held<{ moved: AgentSummary[]; failed: never[]; rev: number }>();
            daemon.archive.mockReturnValueOnce(first.answer as never);
            const failing = archive([`a`]);
            // The second press, made while the first is still open, is the one that lands.
            daemon.archive.mockResolvedValueOnce({ moved: [archivedAgent(`a`)], failed: [], rev: 2 } as never);
            await archive([`a`]);

            first.refuse(new Error(`daemon went away`));
            await failing;

            expect(lanes.value.finished.map((entry) => entry.id)).toEqual([`b`]);
        });

        // The same promise the other way: the card is back on the board in the frame of the press, and out of the
        // archive with it, as the live card it will be rather than an archived one wearing the board.
        it("puts a restored card back on the board on the press, and keeps it there when the restore lands", async () => {
            const { restore, lanes, archived } = useAgents();
            setAgents([agent(`b`)], 1);
            archived.value = [{ ...archivedAgent(`a`), open: false, unread: false, unsent: false }];
            const request = held<{ moved: AgentSummary[]; rev: number }>();
            daemon.unarchive.mockReturnValueOnce(request.answer as never);

            const press = restore([`a`]);

            expect(lanes.value.finished.map((entry) => entry.id).toSorted()).toEqual([`a`, `b`]);
            expect(lanes.value.finished.find((entry) => entry.id === `a`)?.archivedAt).toBeUndefined();
            expect(archived.value).toEqual([]);
            request.give({ moved: [agent(`a`)], rev: 2 });
            await press;
            expect(lanes.value.finished.map((entry) => entry.id).toSorted()).toEqual([`a`, `b`]);
        });

        it("sends a card whose restore failed back to its own place in the archive, under the notice that says why", async () => {
            const { restore, lanes, archived, notice } = useAgents();
            setAgents([], 1);
            archived.value = [`x`, `a`, `y`].map((id) => ({ ...archivedAgent(id), open: false, unread: false, unsent: false }));
            daemon.unarchive.mockRejectedValueOnce(new Error(`daemon went away`));

            await restore([`a`]);

            expect(lanes.value.finished).toEqual([]);
            expect(archived.value.map((entry) => entry.id)).toEqual([`x`, `a`, `y`]);
            expect(notice.value).toContain(`daemon went away`);
        });

        it("takes back exactly the cards the daemon didn't restore", async () => {
            const { restore, lanes, archived } = useAgents();
            setAgents([], 1);
            archived.value = [`a`, `b`].map((id) => ({ ...archivedAgent(id), open: false, unread: false, unsent: false }));
            daemon.unarchive.mockResolvedValueOnce({ moved: [agent(`a`)], rev: 2 } as never);

            await restore([`a`, `b`]);

            expect(lanes.value.finished.map((entry) => entry.id)).toEqual([`a`]);
            expect(archived.value.map((entry) => entry.id)).toEqual([`b`]);
        });
    });

    // Clear names what it takes, unlanded work included: archiving commits and keeps the branch, so a `ready` card that
    // Clear skipped would sit in Finished for good. A card mid-turn is not in Finished and is not named.
    it("with no ids names every Finished card the board may archive, ready ones included, and a sweep reports", async () => {
        const { archive } = useAgents();
        const { receipt } = useNotifications();
        setAgents([agent(`a`), { ...agent(`b`), status: `ready` }, { ...agent(`c`), status: `running` }], 1);
        daemon.archive.mockResolvedValueOnce({ moved: [archivedAgent(`a`), archivedAgent(`b`)], failed: [], rev: 3 } as never);

        await archive();

        expect(daemon.archive).toHaveBeenCalledWith({ ids: [`a`, `b`] });
        expect(receipt.value?.title).toContain(`2 agents archived`);
        expect(receipt.value?.actions?.[0]?.run).toBeTypeOf(`function`);
    });

    it("undo restores exactly what was archived, and reports that it did", async () => {
        const { archive, undoable, lanes, archived } = useAgents();
        const { receipt } = useNotifications();
        setAgents([agent(`a`), agent(`b`)], 1);
        daemon.archive.mockResolvedValueOnce({ moved: [archivedAgent(`a`), archivedAgent(`b`)], failed: [], rev: 4 } as never);
        await archive();

        daemon.unarchive.mockResolvedValueOnce({ moved: [agent(`a`), agent(`b`)], failed: [], rev: 5 } as never);
        await receipt.value?.actions?.[0]?.run();

        expect(daemon.unarchive).toHaveBeenLastCalledWith({ ids: [`a`, `b`] });
        expect(lanes.value.finished.map((entry) => entry.id).toSorted()).toEqual([`a`, `b`]);
        expect(archived.value).toEqual([]);
        expect(receipt.value?.title).toContain(`2`);
        expect(receipt.value?.title).toContain(`board`);
        expect(undoable.value).toEqual([]);
    });

    // Mod+Z reaches the last archive whether or not a receipt was raised, since the single-card case never raises
    // one; without this a quiet archive would be unrecoverable.
    it("undoes a silent single archive from the keyboard", async () => {
        const { archive, undoArchive, undoable, lanes } = useAgents();
        setAgents([agent(`a`)], 1);
        daemon.archive.mockResolvedValueOnce({ moved: [archivedAgent(`a`)], failed: [], rev: 6 } as never);
        await archive([`a`]);

        daemon.unarchive.mockResolvedValueOnce({ moved: [agent(`a`)], failed: [], rev: 7 } as never);
        await undoArchive();

        expect(daemon.unarchive).toHaveBeenLastCalledWith({ ids: [`a`] });
        expect(lanes.value.finished.map((entry) => entry.id)).toEqual([`a`]);
        expect(undoable.value).toEqual([]);
    });

    // The gate keeping the chord out of everything else Mod+Z means: nothing to put back is not a failed undo, it's
    // not an undo at all.
    it("undoes nothing, and asks the daemon nothing, when there is nothing to put back", async () => {
        const { undoArchive } = useAgents();

        await undoArchive();

        expect(reached()).toEqual([]);
    });

    // A card restored individually from the archive view leaves the undo set, or undo would try to unarchive an
    // already-restored agent.
    it("drops individually restored agents from the undo set", async () => {
        const { archive, restore, undoable } = useAgents();
        setAgents([agent(`a`), agent(`b`)], 1);
        daemon.archive.mockResolvedValueOnce({ moved: [archivedAgent(`a`), archivedAgent(`b`)], failed: [], rev: 8 } as never);
        await archive();

        daemon.unarchive.mockResolvedValueOnce({ moved: [agent(`a`)], failed: [], rev: 9 } as never);
        await restore([`a`]);

        expect(undoable.value).toEqual([`b`]);
    });

    // One agent is a card and a tab, so a bulk archive closes exactly the tabs whose cards moved.
    it("closes the chat tabs of the cards that moved, and only those", async () => {
        const { archive } = useAgents();
        setAgents([agent(`a`), agent(`b`)], 1);
        useChat().conversations.value = [...useChat().conversations.value, new Conversation(`a`), new Conversation(`b`)];
        daemon.archive.mockResolvedValueOnce({ moved: [archivedAgent(`a`)], failed: [], rev: 11 } as never);

        await archive();

        expect(openTabs()).toEqual([`b`]);
    });

    // A refused press leaves the tab open: closing follows the card leaving, not the press itself.
    it("leaves the chat tab open when the archive failed", async () => {
        const { archive } = useAgents();
        setAgents([agent(`a`)], 1);
        useChat().conversations.value = [...useChat().conversations.value, new Conversation(`a`)];
        daemon.archive.mockRejectedValueOnce(new Error(`the agent's turn is running`));

        await archive([`a`]);

        expect(openTabs()).toEqual([`a`]);
    });

    it("says so plainly when there was nothing to archive, with nothing to undo", async () => {
        const { archive } = useAgents();
        const { receipt } = useNotifications();
        daemon.archive.mockResolvedValueOnce({ moved: [], failed: [], rev: 10 } as never);

        await archive();

        expect(receipt.value?.title).toContain(`Nothing to archive`);
        expect(receipt.value?.actions).toBeUndefined();
    });

    // A failure must be read, so it lands on the timerless strip, never the self-retiring receipt.
    it("reports a failure on the persistent strip, without dropping any cards off the board", async () => {
        const { archive, notice, lanes } = useAgents();
        const { receipt } = useNotifications();
        setAgents([agent(`a`)], 1);
        daemon.archive.mockRejectedValueOnce(new Error(`the agent's turn is running`));

        await archive([`a`]);

        expect(notice.value).toContain(`turn is running`);
        expect(receipt.value).toBeUndefined();
        expect(lanes.value.finished.map((entry) => entry.id)).toEqual([`a`]);
    });

    // Clicking card after card makes overlapping archive calls the normal case, not an edge one; each case here pins
    // something that broke when two requests shared state.
    describe("overlapping archives", () => {
        // Resolves on command, so two archives can be held open at once.
        const deferred = <T>(): { promise: Promise<T>; resolve: (value: T) => void } => {
            let resolve!: (value: T) => void;
            const promise = new Promise<T>((settle) => (resolve = settle));
            return { promise, resolve };
        };

        it("keeps each card busy until ITS OWN request lands", async () => {
            const { archive, busyIds } = useAgents();
            setAgents([agent(`a`), agent(`b`)], 1);
            const first = deferred<unknown>();
            const second = deferred<unknown>();
            daemon.archive.mockReturnValueOnce(first.promise as never).mockReturnValueOnce(second.promise as never);

            const archiveA = archive([`a`]);
            const archiveB = archive([`b`]);
            expect(busyIds.value.toSorted()).toEqual([`a`, `b`]);

            first.resolve({ moved: [archivedAgent(`a`)], failed: [], rev: 7 });
            await archiveA;
            // The bug: one call's cleanup used to clear the shared in-flight list, silencing the other card's request.
            expect(busyIds.value).toEqual([`b`]);

            second.resolve({ moved: [archivedAgent(`b`)], failed: [], rev: 8 });
            await archiveB;
            expect(busyIds.value).toEqual([]);
        });

        it("treats object prototype names as ordinary ids across overlapping claims", async () => {
            const { archive, busyIds } = useAgents();
            setAgents([agent(`__proto__`), agent(`constructor`)], 1);
            const first = deferred<unknown>();
            const second = deferred<unknown>();
            daemon.archive.mockReturnValueOnce(first.promise as never).mockReturnValueOnce(second.promise as never);

            const both = archive([`__proto__`, `constructor`]);
            const constructorAgain = archive([`constructor`]);
            expect(busyIds.value.toSorted()).toEqual([`__proto__`, `constructor`]);

            first.resolve({ moved: [], failed: [], rev: 7 });
            await both;
            expect(busyIds.value).toEqual([`constructor`]);

            second.resolve({ moved: [], failed: [], rev: 8 });
            await constructorAgain;
            expect(busyIds.value).toEqual([]);
        });

        it("never lets the slower response put the faster one's card back", async () => {
            const { archive, lanes, archived } = useAgents();
            setAgents([agent(`a`), agent(`b`)], 1);
            const first = deferred<unknown>();
            const second = deferred<unknown>();
            daemon.archive.mockReturnValueOnce(first.promise as never).mockReturnValueOnce(second.promise as never);

            const archiveA = archive([`a`]);
            const archiveB = archive([`b`]);
            // b finishes first; a's response was composed while b was still on the board.
            second.resolve({ moved: [archivedAgent(`b`)], failed: [], rev: 9 });
            await archiveB;
            first.resolve({ moved: [archivedAgent(`a`)], failed: [], rev: 10 });
            await archiveA;

            expect(lanes.value.finished).toEqual([]);
            expect(archived.value.map((entry) => entry.id).toSorted()).toEqual([`a`, `b`]);
        });

        it("merges consecutive archives into one undo that puts all of them back", async () => {
            const { archive, undoArchive, undoable } = useAgents();
            setAgents([agent(`a`), agent(`b`)], 1);
            daemon.archive.mockResolvedValueOnce({ moved: [archivedAgent(`a`)], failed: [], rev: 11 } as never);
            await archive([`a`]);
            daemon.archive.mockResolvedValueOnce({ moved: [archivedAgent(`b`)], failed: [], rev: 12 } as never);
            await archive([`b`]);

            // Clicking down the lane is one intent, so undoing `b` must not drop the way back to `a`.
            expect(undoable.value).toEqual([`b`, `a`]);
            daemon.unarchive.mockResolvedValueOnce({ moved: [agent(`a`), agent(`b`)], failed: [], rev: 13 } as never);
            await undoArchive();
            expect(daemon.unarchive).toHaveBeenLastCalledWith({ ids: [`b`, `a`] });
        });

        // The roster arrives as full snapshots from three racing sources, so newest is not "whichever landed last";
        // these
        // pin the ordering rules that replaced that, each one a way an archived card came back.
        it("ignores a roster snapshot older than the one already applied", () => {
            const { lanes } = useAgents();
            setAgents([agent(`a`), agent(`b`)], 5);
            // A slow GET /agents read at revision 3, delivered after the revision-5 frame.
            setAgents([agent(`a`), agent(`b`), agent(`c`)], 3);
            expect(lanes.value.finished.map((entry) => entry.id).toSorted()).toEqual([`a`, `b`]);
        });

        it("keeps an archived card off the board across a NEWER snapshot that predates the archive", async () => {
            const { archive, lanes } = useAgents();
            setAgents([agent(`a`), agent(`b`)], 1);
            daemon.archive.mockResolvedValueOnce({ moved: [archivedAgent(`a`)], failed: [], rev: 9 } as never);
            await archive([`a`]);

            // A newer roster can still predate the archive; the pending move holds the card off until revision 9.
            setAgents([agent(`a`), agent(`b`)], 8);
            expect(lanes.value.finished.map((entry) => entry.id)).toEqual([`b`]);
        });

        it("hands the board back to the daemon once it publishes the archive", async () => {
            const { archive, lanes } = useAgents();
            setAgents([agent(`a`), agent(`b`)], 1);
            daemon.archive.mockResolvedValueOnce({ moved: [archivedAgent(`a`)], failed: [], rev: 9 } as never);
            await archive([`a`]);

            // The roster reflecting the archive retires the intent, so a since-restored agent reappears, not stuck.
            setAgents([agent(`a`), agent(`b`)], 9);
            expect(lanes.value.finished.map((entry) => entry.id).toSorted()).toEqual([`a`, `b`]);
        });

        it("forgets the revision line when the stream drops, so a restarted daemon is not rejected", () => {
            const { lanes } = useAgents();
            setAgents([agent(`a`)], 42);
            desyncAgents();
            // A restarted daemon counts from 0 again; holding onto 42 would reject every frame it sends.
            setAgents([agent(`a`), agent(`b`)], 0);
            expect(lanes.value.finished.map((entry) => entry.id).toSorted()).toEqual([`a`, `b`]);
        });

        // The undo no longer hangs off the message offering it, letting the message expire on a timer or the
        // single-card
        // case have none at all.
        it("keeps the undo after the receipt that announced it is gone", async () => {
            const { archive, undoable } = useAgents();
            const { receipt, dismissReceipt } = useNotifications();
            setAgents([agent(`a`), agent(`b`)], 1);
            daemon.archive.mockResolvedValueOnce({ moved: [archivedAgent(`a`), archivedAgent(`b`)], failed: [], rev: 14 } as never);
            await archive();

            dismissReceipt();

            expect(receipt.value).toBeUndefined();
            expect(undoable.value).toEqual([`a`, `b`]);
        });
    });
});

// The archive list is pull-only; its one invalidation signal is an id leaving the roster by another hand (daemon
// sweep, another device). Without it the Finished header's count froze at the last visit's reading.
describe("the archive list", () => {
    const agent = (id: string): AgentSummary => ({
        id,
        status: `landed`,
        provider: `claude`,
        harness: `native`,
        updatedAt: 1_000,
        seenAt: 2_000,
        attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
    });
    const archivedAgent = (id: string): AgentSummary => ({ ...agent(id), archivedAt: 2_000 });
    const archivedReads = (): number => daemon.archived.mock.calls.length;

    beforeEach(() => {
        resetDaemon({});
        resetSandboxScope();
        const other = new Conversation();
        other.isolated.value = false;
        useChat().conversations.value = [other];
    });

    it("re-reads itself when an id leaves the roster by another hand: the daemon's sweep, another device", async () => {
        const { archived } = useAgents();
        setAgents([agent(`a`), agent(`b`)], 1);
        daemon.archived.mockResolvedValueOnce(AgentsListSchema.parse({ agents: [archivedAgent(`b`)], rev: 2 }));

        // The retention sweep archived `b`: the next roster frame simply arrives without it.
        setAgents([agent(`a`)], 2);
        await waitFor(() => expect(archived.value.map((entry) => entry.id)).toEqual([`b`]));

        expect(archivedReads()).toBe(1);
    });

    it("stays quiet when the departure is this browser's own archive: both halves are already written", async () => {
        const { archive } = useAgents();
        setAgents([agent(`a`), agent(`b`)], 1);
        daemon.archive.mockResolvedValueOnce({ moved: [archivedAgent(`a`)], failed: [], rev: 2 } as never);
        await archive([`a`]);

        // The daemon's own archive account, and a later unrelated frame, are neither news to the list.
        setAgents([agent(`b`)], 2);
        setAgents([agent(`b`)], 3);

        expect(archivedReads()).toBe(0);
    });

    it("stays quiet across a reconnect's first snapshot: a reset board has no ids to depart", () => {
        setAgents([agent(`a`)], 42);
        desyncAgents();

        setAgents([agent(`a`)], 0);

        expect(archivedReads()).toBe(0);
    });

    it("is cleared by a switch alone: a stream failure must not blank the archive door", async () => {
        const { archived } = useAgents();
        archived.value = [Object.assign(archivedAgent(`a`), { open: false, unread: false, unsent: false })];

        // The liveness loop's failure path: the roster desyncs, the archive list keeps its last reading.
        desyncAgents();
        expect(archived.value.map((entry) => entry.id)).toEqual([`a`]);

        // The sandbox switch: another daemon's archive must not be offered on this board.
        resetSandboxScope();
        expect(archived.value).toEqual([]);
    });

    it("says why a read failed, keeping what it listed, and clears that once a read lands", async () => {
        const { archived, archiveFailure, archiveLoading, loadArchived } = useAgents();
        daemon.archived.mockResolvedValueOnce(AgentsListSchema.parse({ agents: [archivedAgent(`a`)], rev: 1 }));
        await loadArchived();
        expect([archived.value.map((entry) => entry.id), archiveFailure.value]).toEqual([[`a`], undefined]);

        daemon.archived.mockRejectedValueOnce(new Error(`The archive index is unreadable.`));
        await loadArchived();
        expect([archived.value.map((entry) => entry.id), archiveFailure.value, archiveLoading.value]).toEqual([
            [`a`],
            `The archive index is unreadable.`,
            false,
        ]);

        daemon.archived.mockResolvedValueOnce(AgentsListSchema.parse({ agents: [], rev: 2 }));
        await loadArchived();
        expect([archived.value, archiveFailure.value]).toEqual([[], undefined]);
    });
});

// The daemon's own retention sweep used to take only the card and leave the tab, growing the chat list's Finished
// lane unbounded. Same departure signal as the archive list, applied to the strip.
describe("tabs the daemon retired", () => {
    const agent = (id: string): AgentSummary => ({
        id,
        status: `landed`,
        provider: `claude`,
        harness: `native`,
        updatedAt: 1_000,
        attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
    });
    const openTabs = (): string[] => useChat().conversations.value.map((conversation) => conversation.conversationId);
    // A tab latched as registered by the roster; an untouched draft would be swept by the tab list's own rules
    // regardless.
    const openAgentTab = (id: string): Conversation => {
        const conversation = new Conversation(id);
        useChat().conversations.value = [...useChat().conversations.value, conversation];
        return conversation;
    };

    beforeEach(() => {
        resetDaemon({});
        // A departure re-reads the archive, whose answer must be one the contract allows.
        daemon.archived.mockResolvedValue(AgentsListSchema.parse({ agents: [], rev: 0 }));
        resetSandboxScope();
        // The user's own chat; focused, so the strip's one-untouched-draft rule keeps it through the writes below.
        useChat().conversations.value = [new Conversation(`here`)];
        useChat().setActive(`here`);
    });

    it("closes the chat of an agent the sweep filed away", () => {
        openAgentTab(`a`);
        setAgents([agent(`a`), agent(`b`)], 1);

        // The retention sweep archived `a`: the next roster frame simply arrives without it.
        setAgents([agent(`b`)], 2);

        expect(openTabs()).toEqual([`here`]);
    });

    // The sweep runs on a clock the user can't see, so it must never empty the panel being read; the tab just marks
    // itself archived and closes once the user moves on.
    it("spares the chat the user is looking at", () => {
        openAgentTab(`a`);
        setAgents([agent(`a`)], 1);
        useChat().setActive(`a`);

        setAgents([], 2);

        expect(openTabs()).toContain(`a`);
    });

    // Everything else a chat holds survives a close (transcript in History, turn detached, branch on the daemon); a
    // half-typed message does not, so it's spared.
    it("spares one holding unsent input", () => {
        const drafted = openAgentTab(`a`);
        openAgentTab(`b`);
        setAgents([agent(`a`), agent(`b`)], 1);
        drafted.draft.value = `and one more thing —`;

        setAgents([], 2);

        expect(openTabs()).toEqual([`here`, `a`]);
    });

    // The departure signal is "left by another hand"; a reconnect resets the board, so its first snapshot has nothing
    // to compare against and must not read as the whole fleet being swept.
    it("keeps every tab across a reconnect's first snapshot", () => {
        openAgentTab(`a`);
        setAgents([agent(`a`)], 7);
        desyncAgents();

        setAgents([agent(`a`)], 0);

        expect(openTabs()).toEqual([`here`, `a`]);
    });

    // A window that was shut or reloading when the board archived a chat never held a roster with it in, so no frame
    // ever "departs" it: its tab came back from the snapshot and sat in the lane its card had when it opened. The first
    // roster the window hears answers for the tabs it opened on.
    const restoredTab = (id: string): Conversation => {
        const conversation = openAgentTab(id);
        // Latched by a roster this window heard before the reload, and persisted with the tab.
        conversation.registered.value = true;
        return conversation;
    };

    it("closes a chat archived while this window was shut, on the first roster it hears", () => {
        restoredTab(`a`);
        restoredTab(`b`);

        setAgents([agent(`b`)], 5);

        expect(openTabs()).toEqual([`here`, `b`]);
    });

    // Absence answers only for what this box's roster would list: a chat the roster never filed, and another box's
    // chat, are not its to retire.
    it("leaves a chat the roster never filed, and another box's, to their own rules", () => {
        const unfiled = openAgentTab(`draft`);
        unfiled.title.value = `a chat with words in it`;
        restoredTab(`elsewhere`).box.value = `sb-2`;

        setAgents([], 5);

        expect(openTabs()).toEqual([`here`, `draft`, `elsewhere`]);
    });

    // Later rosters compare against what this window held, as before: a chat absent from every roster it heard is the
    // first roster's to retire, not each frame's.
    it("answers for the restored tabs once, not on every frame", () => {
        setAgents([], 5);
        const reopened = restoredTab(`a`);

        setAgents([], 6);

        expect(openTabs()).toContain(reopened.conversationId);
    });
});

// A held wake leaves the board on its own press. The approvals queue reaches the browser only through a roster read, so
// a read already on its way can still list the row after the press: it must not put it back, and the first read that
// no longer lists it is the daemon's own word that the release took.
describe("held wakes", () => {
    const wake = (id: string): AutomationApproval => ({ id, automationId: `nightly`, createdAt: 1_000 });
    // What the next roster read will say is held, and the one release the daemon has not answered yet.
    let listed: AutomationApproval[] = [];
    let release: { give: () => void; refuse: (error: Error) => void } | undefined;

    beforeEach(() => {
        resetSandboxScope();
        listed = [wake(`w1`), wake(`w2`)];
        release = undefined;
        resetDaemon();
        daemon.list.mockImplementation(async () => ({ agents: [], rev: 1, held: listed }));
        for (const verb of [daemon.approve, daemon.reject]) {
            verb.mockImplementation(
                () =>
                    new Promise((give, refuse) => {
                        release = { give: () => give({ ok: true }), refuse };
                    }),
            );
        }
    });

    const shown = (): string[] => useAgents().heldWakes.value.map((entry) => entry.id);

    it("takes the row off the board on the press, before the daemon has answered", async () => {
        await useAgents().refresh();
        expect(shown()).toEqual([`w1`, `w2`]);

        const press = useAgents().releaseHeld(`w1`, `approve`);

        expect(shown()).toEqual([`w2`]);
        expect(daemon.approve).toHaveBeenCalledWith({ id: `w1` });
        release?.give();
        await press;
        expect(shown()).toEqual([`w2`]);
    });

    it("keeps it off through a read that still lists it, and lets go on the read that doesn't", async () => {
        await useAgents().refresh();
        const press = useAgents().releaseHeld(`w1`, `reject`);
        expect(daemon.reject).toHaveBeenCalledWith({ id: `w1` });

        // A read the daemon answered before it heard the release.
        await useAgents().refresh();
        expect(shown()).toEqual([`w2`]);

        release?.give();
        await press;
        listed = [wake(`w2`)];
        await useAgents().refresh();
        expect(shown()).toEqual([`w2`]);
        // Retired, not merely hidden: a hold the daemon lists again later is a new fact, and is drawn.
        listed = [wake(`w1`), wake(`w2`)];
        await useAgents().refresh();
        expect(shown()).toEqual([`w1`, `w2`]);
    });

    it("puts the row back when the press fails", async () => {
        await useAgents().refresh();
        const press = useAgents().releaseHeld(`w1`, `approve`);

        release?.refuse(new Error(`already released by its countdown`));

        await expect(press).rejects.toThrow(`already released by its countdown`);
        expect(shown()).toEqual([`w1`, `w2`]);
    });
});
