import { resetSandboxScope } from "@intentic/extension-api";
import { waitFor } from "@intentic/testing/bun";
import { fakeSandboxRpc } from "../../testing/sandboxRpcFake";

// The fleet store pulls useChat and the app shell at import time; these cut the edges that reach `window.env` (analytics,
// sandbox client, diagnostics) without touching what's tested.
jest.doMock("../../app/analytics", () => ({ track: jest.fn(), replaySessionId: () => undefined, noteTurnCompleted: jest.fn() }));
jest.doMock("../../client/sandbox/useSandbox", () => ({
    useSandbox: () => ({ activeSandboxId: ref<string | undefined>(undefined), reachable: ref(false) }),
}));
// Pins the scoping rule to a fixed id so assertions below can spell out the whole key.
jest.doMock("../../app/storage/activeSandbox", () => ({ activeSandboxId: ref<string | undefined>(undefined), sandboxKey: (...parts: unknown[]) => [...parts, `sbx-1`] }));
jest.doMock("../../client/sandbox/sandboxClient", () => ({ sandboxJson: jest.fn(), sandboxRequest: jest.fn() }));
jest.doMock("../../app/clientDiagnostics", () => ({ reportClient: jest.fn() }));
// The rail's Attention count asks whether the reader runs the sandbox (useAgents-fleet.ts); an owner hears every card.
jest.doMock("../../client/sandbox/access/useAccess", () => ({
    useAccess: () => ({ known: { value: true }, tier: { value: `owner` }, can: () => true, refusal: () => undefined, holds: () => true }),
}));
const daemon = {
    list: jest.fn(),
    archived: jest.fn(),
    seen: jest.fn(),
    archive: jest.fn(),
    unarchive: jest.fn(),
    approve: jest.fn(),
    reject: jest.fn(),
    setAsideLeftOpen: jest.fn(),
};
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
            // The unsent-words report the fleet sends by itself whenever a composer's words come or go.
            unsent: jest.fn().mockResolvedValue(undefined),
            reactDraft,
            setAsideLeftOpen: daemon.setAsideLeftOpen,
        },
        automations: { approve: daemon.approve, reject: daemon.reject },
    }),
}));

import { type AgentsArchive, AgentsListSchema } from "@intentic/sandbox-contract/schemas/agents-list";
import type { AgentSummary, LeftOpen } from "@intentic/sandbox-contract/schemas/agents";
import type { AutomationApproval } from "@intentic/sandbox-contract/schemas/automations";
import { nextTick, ref } from "vue";
import { NO_ATTENTION } from "../agent-status/agentStatus-lanes";
import { discardDraft, heldDrafts, markDraft, writeDraft } from "../conversations/drafts/composerDrafts";
import { holdInLine, lineAsk, lineDrawn } from "../conversations/drafts/lineDraft";
import { agentTabOf } from "../conversations/panel/useChat-reveal";
import { previewOf } from "../conversations/panel/useChat-strip";
import { Conversation } from "../conversations/session/conversation";
import type { Strip, TabFacts } from "../conversations/tabs/tabFacts";
import { receiveChatNote } from "../conversations/run/chatChannel";
import { useChat } from "../conversations/run/useChat";
import { useNotifications } from "../../workbench/notifications/notifications";
import { receiveFloatingNote } from "../../workbench/window/floating";
import { queryClient } from "../../lib/queryPersistence";
import { rpcKey } from "../../lib/queryKeys";
import { sandboxIs } from "../../testing/sandboxAnswering";
import { desyncAgents, useAgents } from "./useAgents";
import {
    canArchive,
    clearable,
    clearableOf,
    doneWith,
    FINISHED_WINDOW,
    type FleetAgent,
    laneGroups,
    tidyDue,
    windowFinished,
    withKeptWords,
} from "./useAgents-fleet";
import { agentSeed, setAsideLeftOpen } from "./useAgents-actions";
import { applyRosterChanges, auditRoster, setAgents } from "./useAgents-registry";
import { clockOffset, resetSandboxClock } from "../agent-status/sandboxClock";
import { childAgent, fleetAgent, idsOf } from "../../testing/fleetAgent";
import { findingsStanding } from "./board/asksStanding";
import { runningTurn } from "../../testing/runningTurn";
import { IDLE } from "../conversations/session/runPhase";

const { lanes, archived } = useAgents();
const asks = { ...NO_ATTENTION, question: true };
// A card as the roster carries it: landed, unless a case says otherwise.
const card = (id: string, over: Partial<AgentSummary> = {}): AgentSummary => ({
    id,
    status: `landed`,
    provider: `claude`,
    harness: `native`,
    updatedAt: 1_000,
    attention: NO_ATTENTION,
    ...over,
});
const running = (id: string, over: Partial<AgentSummary> = {}): AgentSummary => card(id, { status: `running`, ...over });
const parked = (id: string, over: Partial<AgentSummary> = {}): AgentSummary => card(id, { status: `awaiting`, attention: asks, ...over });
const filed = (id: string): AgentSummary => card(id, { archivedAt: 2_000 });
const asFiled = (id: string): FleetAgent => ({ ...filed(id), open: false, unread: false, unsent: false });

const active = (): string[] => idsOf(lanes.value.active);
const finished = (): string[] => idsOf(lanes.value.finished);
const statusOf = (id: string): string | undefined => useAgents().agentById(id)?.status;
// Which lane holds the card, under what status.
const stands = (id: string): [string, string] | undefined =>
    Object.entries(lanes.value).flatMap(([lane, cards]) => cards.filter((held) => held.id === id).map((held): [string, string] => [lane, held.status]))[0];

const openTabs = (): string[] => idsOf(useChat().conversations.value.map((conversation) => ({ id: conversation.conversationId })));
// Opens a chat beside those already open; `registered` is latched by a roster, and persisted with the tab.
const openTab = (id: string, over: { readonly registered?: boolean; readonly draft?: string; readonly runsSince?: number } = {}): Conversation => {
    const conversation = new Conversation(id);
    conversation.registered.value = over.registered ?? false;
    conversation.draft.value = over.draft ?? ``;
    if (over.runsSince !== undefined) {
        runningTurn(conversation.turn, over.runsSince);
    }
    useChat().conversations.value = [...useChat().conversations.value, conversation];
    return conversation;
};

beforeEach(() => {
    for (const procedure of Object.values(daemon)) {
        procedure.mockReset().mockResolvedValue({} as never);
    }
    daemon.archived.mockResolvedValue(AgentsListSchema.parse({ agents: [], rev: 0 }));
    resetSandboxScope();
    for (const draft of heldDrafts.value) {
        discardDraft(draft.conversationId);
    }
    useNotifications().dismissReceipt();
    // The reader's own chat, focused, keeping useChat's always-one-active invariant without being a draft under test.
    const here = new Conversation(`here`);
    here.registered.value = true;
    here.box.value = `sb-elsewhere`;
    useChat().conversations.value = [here];
    useChat().setActive(`here`);
});

describe("windowFinished", () => {
    const lane = (count: number): FleetAgent[] => Array.from({ length: count }, (_, at) => fleetAgent(`a${at}`));
    const window = lane(FINISHED_WINDOW).map(({ id }) => id);

    // The selection ring points at whatever the docked chat shows, so culling that card would leave the ring nowhere.
    it.each([
        [`a short lane whole`, 3, undefined, window.slice(0, 3), 0],
        [`a long lane at the cap`, 10, undefined, window, 3],
        [`the selected card past the fold, where the lane put it`, 10, `a8`, [...window, `a8`], 2],
        [`no tail row when the pin was the only card behind it`, 8, `a7`, [...window, `a7`], 0],
        [`the cap for a selection already inside it`, 10, `a2`, window, 3],
        [`the cap for a selection this lane does not hold`, 10, `nowhere`, window, 3],
    ])("shows %s", (_case, count, selected, shown, hidden) => {
        const windowed = windowFinished(lane(count), selected, (agent) => agent.id);
        expect([idsOf(windowed.shown), windowed.hidden]).toEqual([shown, hidden]);
    });
});

// What lets a tab leave the rail with no press: stricter than the Finished lane, which also holds work still owing a Land
// and chats that finished while nobody was looking.
it.each<[string, Partial<FleetAgent>, boolean]>([
    [`a landed chat already read`, {}, true],
    [`an idle one`, { status: `idle` }, true],
    [`one that worked while the reader was away`, { unread: true }, false],
    [`an unread workflow step, read through its run's row`, { unread: true, workflow: { runId: `run-1`, name: `Nightly`, step: `build`, index: 1, total: 3 } }, true],
    [`work ready to land`, { status: `ready` }, false],
    [`landed work that left the workspace`, { landedPresence: { landed: 4, present: 0 } }, false],
    [`an unfinished checklist`, { unfinished: { at: 900, steps: { open: 2, total: 5 } } }, false],
    [`unsent words`, { unsent: true }, false],
    [`a failure`, { status: `error` }, false],
    [`a running turn`, { status: `running` }, false],
    [`a question`, { status: `idle`, attention: asks }, false],
    [`a wake it waits on`, { watches: [{ id: `w1`, note: `CI`, intervalSeconds: 60, deadlineAt: 2_000 }], awaitingWake: true }, false],
    // No registry entry means no account of whether the work is over, only this browser's guess.
    [`a card the daemon never filed`, { status: `resumed` }, false],
])("is done with %s: %p", (_case, over, done) => {
    expect(doneWith(fleetAgent(`a1`, over))).toBe(done);
});

it("lets a chat it is done with leave the rail twelve hours after its finish, its last read or focus leaving it", () => {
    const hours = (count: number): number => count * 60 * 60_000;
    const read = fleetAgent(`a1`, { seenAt: 2_000 });
    expect(tidyDue(read, undefined, 1_000 + hours(12))).toBe(false);
    expect(tidyDue(read, undefined, 2_000 + hours(12))).toBe(true);
    expect(tidyDue(read, 50_000, 2_000 + hours(12))).toBe(false);
    expect(tidyDue({ ...read, unread: true }, undefined, Number.MAX_SAFE_INTEGER)).toBe(false);
});

// Clear takes a family whole or not at all: filing part of it leaves a child loose, or strips the live card's tray.
describe("clearableOf", () => {
    const cleared = (...fleet: FleetAgent[]): string[] => idsOf(clearableOf(laneGroups(fleet))).toSorted();
    const under = (email: string, ...fleet: FleetAgent[]): string[] =>
        idsOf(clearableOf(laneGroups(fleet), (agent) => agent.owner?.email === email)).toSorted();
    const parent = fleetAgent(`p`, { updatedAt: 9_000 });
    const done = childAgent(`done`, `p`, { updatedAt: 3_000 });

    it("takes a parent with the children whose stops it moved past, and leaves it while one is news it never had", () => {
        expect(cleared(parent, childAgent(`spent`, `p`, { status: `error`, updatedAt: 2_000 }), done)).toEqual([`done`, `p`, `spent`]);
        expect(cleared(parent, childAgent(`late`, `p`, { status: `error`, updatedAt: 9_500 }), done)).toEqual([]);
        // A land the parent's checkout refused was the parent's to settle, whenever it was refused.
        const refused = { status: `conflict`, attention: { ...NO_ATTENTION, conflict: true }, updatedAt: 9_500 } as const;
        expect(cleared(parent, childAgent(`refused`, `p`, refused), done)).toEqual([`done`, `p`, `refused`]);
    });

    it("leaves every generation of a family with something still live in it", () => {
        const family = [parent, childAgent(`busy`, `p`, { status: `running` }), done, childAgent(`leaf`, `done`, { updatedAt: 2_000 })];
        expect(cleared(...family, fleetAgent(`solo`))).toEqual([`solo`]);
    });

    // Archiving commits and keeps the branch, so a `ready` card that Clear skipped would sit in Finished for good.
    it("takes what is not landed yet", () => {
        expect(cleared(fleetAgent(`a`), fleetAgent(`b`, { status: `ready` }), fleetAgent(`c`, { status: `running` }))).toEqual([`a`, `b`]);
    });

    it("takes only what the board is narrowed to, a family by the conversation at its head", () => {
        const [mine, adas] = [`me@example.com`, `ada@example.com`].map((email) => ({ owner: { email, since: 1 } }));
        const fleet = [
            fleetAgent(`own`, mine),
            fleetAgent(`theirs`, adas),
            childAgent(`mine-under-theirs`, `theirs`, mine),
            fleetAgent(`lead`, mine),
            childAgent(`nobodys`, `lead`),
            childAgent(`of-a-filed-one`, `filed`, mine),
        ];
        expect(under(`me@example.com`, ...fleet)).toEqual([`lead`, `nobodys`, `of-a-filed-one`, `own`]);
        expect(under(`ada@example.com`, ...fleet)).toEqual([`mine-under-theirs`, `theirs`]);
        expect(cleared(...fleet)).toHaveLength(6);
    });
});

// `[by its own press, by a press that names no card]`. The line that matters is whether archiving would bury something
// awaited, not the Finished lane, which stranded a failed turn with nothing to land.
it.each([
    [`a landed card`, {}, [true, true]],
    [`a failed turn`, { status: `error` }, [true, true]],
    [`an unlandable conflict`, { status: `conflict`, attention: { ...NO_ATTENTION, conflict: true } }, [true, true]],
    [`a stopped turn`, { status: `stopped` }, [true, true]],
    // The sandbox cancels a booked message with the archive, which only that card's own press says first.
    [`a message booked for later`, { status: `idle`, next: { kind: `send`, at: 90_000, count: 1 } }, [true, false]],
    // A runtime that ignores the stop holds the card for its whole grace; the sandbox files it once the stop wound down.
    [`a turn unwinding from a person's stop`, { status: `stopping` }, [true, false]],
    [`a turn parked on the reader`, { status: `awaiting` }, [false, false]],
    [`a running turn's plan`, { status: `running`, attention: { ...NO_ATTENTION, plan: true } }, [false, false]],
    [`a running turn`, { status: `running` }, [false, false]],
    [`a land`, { status: `landing` }, [false, false]],
    [`a draft`, { status: `draft` }, [false, false]],
    [`a refused send`, { status: `failed` }, [false, false]],
    [`one already archived`, { archivedAt: 1_000 }, [false, false]],
] as const)("may archive %s: %p", (_case, over, may) => {
    const agent = fleetAgent(`a1`, over);
    expect([canArchive(agent), clearable(agent)]).toEqual([...may]);
});

it("follows the roster's title in an open tab, and leaves the tab's own while the roster has none", async () => {
    const conversation = openTab(`a1`);
    conversation.title.value = `The login page throws on submit`;
    setAgents([running(`a1`)], 1);
    await nextTick();
    expect(conversation.title.value).toBe(`The login page throws on submit`);
    setAgents([running(`a1`, { title: `Fix the login submit handler` })], 2);
    await nextTick();
    expect(conversation.title.value).toBe(`Fix the login submit handler`);
});

// AgentsView memoizes each card on the object it's handed (v-memo), so a frame that changed nothing about an agent must
// hand back the same object, and a frame that changed nothing at all the same array.
it("hands back the identical cards for whatever a frame said nothing new about", () => {
    const { fleet } = useAgents();
    setAgents([card(`a1`), running(`a2`)], 1);
    const before = fleet.value;
    const held = (id: string): FleetAgent | undefined => before.find((agent) => agent.id === id);
    setAgents([card(`a1`), running(`a2`)], 2);
    expect(fleet.value).toBe(before);
    setAgents([card(`a1`), running(`a2`, { updatedAt: 2_000 })], 3);
    expect(useAgents().agentById(`a1`)).toBe(held(`a1`));
    expect(useAgents().agentById(`a2`)).not.toBe(held(`a2`));
});

// An extension reading the fleet by its contract shares this box's `agents.list` entry; only one somebody read is written.
it("writes a frame's roster into a held agents.list read, keeping the wakes the frame does not carry", () => {
    const KEY = [`agents.list`, `sbx-1`];
    queryClient.removeQueries({ queryKey: KEY });
    setAgents([running(`a1`)], 1);
    expect(queryClient.getQueryData(KEY)).toBeUndefined();
    const held: AutomationApproval[] = [{ id: `w1`, automationId: `nightly`, createdAt: 1_000 }];
    queryClient.setQueryData(KEY, { agents: [], held, rev: 0 });
    setAgents([running(`a1`)], 100);
    expect(queryClient.getQueryData(KEY)).toEqual({ agents: [running(`a1`)], held, rev: 100 });
});

// The first snapshot after a reconnect, or a read, compares against a roster that stood still while the stream was gone,
// and a card restamped three minutes before the wake would skew every countdown by three minutes.
it("reads the sandbox's clock off live frames, never off a reconnect's snapshot or a read", () => {
    resetSandboxClock();
    const now = Date.now();
    const restamped = (ago: number): AgentSummary[] => [running(`a1`, { updatedAt: now - ago })];
    setAgents(restamped(600_000), 1, true);
    desyncAgents();
    setAgents(restamped(180_000), 2, true);
    setAgents(restamped(170_000), 3);
    expect(clockOffset.value).toBe(0);
    setAgents(restamped(96_000), 4, true);
    expect(clockOffset.value).toBeGreaterThanOrEqual(96_000);
    expect(clockOffset.value).toBeLessThan(160_000);
});

it("counts the Attention lane on the rail, not unread finishes", () => {
    setAgents([card(`a1`, { seenAt: 1 }), card(`a2`, { seenAt: 1 })], 1);
    expect([useAgents().fleet.value.filter((agent) => agent.unread).length, useAgents().attention.value]).toEqual([2, 0]);
    // A bare awaiting status belongs in Attention even without a raised flag.
    setAgents([card(`a1`), card(`a3`, { status: `awaiting` })], 2);
    expect([idsOf(lanes.value.attention), useAgents().attention.value]).toEqual([[`a3`], 1]);
    // The findings that wait on the reader stand there on one card, however many.
    findingsStanding.value = 3;
    expect(useAgents().attention.value).toBe(2);
    findingsStanding.value = 0;
});

// A roster frame that never applied leaves the board silently frozen until reload. The heartbeat states the daemon's last
// revision, and a frame of changes the one it follows on from, so a mismatch is proof, not a race.
describe("keeping up with the daemon's revisions", () => {
    const answers = (agents: AgentSummary[], rev: number): void => void daemon.list.mockResolvedValue(AgentsListSchema.parse({ agents, rev }));

    it("asks for nothing while the beat agrees with what it holds", () => {
        setAgents([parked(`a1`)], 7);
        auditRoster(7);
        expect(daemon.list).not.toHaveBeenCalled();
    });

    // A line that moved backwards can't be repaired by a plain pull, since the guard would drop the pull's own answer too:
    // the daemon owns its revision line, so it's adopted.
    it.each([
        [`is ahead`, 7, [8, 9, 9], 9],
        [`moved backwards`, 50, [3], 4],
    ])("reads the roster back once when the beat %s", async (_case, held, beats, answered) => {
        setAgents([parked(`a1`)], held);
        answers([running(`a1`)], answered);
        beats.forEach(auditRoster);
        await waitFor(() => expect(statusOf(`a1`)).toBe(`running`));
        expect(daemon.list).toHaveBeenCalledTimes(1);
    });

    it("ignores a snapshot older than the one applied, until the stream drops and a restarted daemon counts from 0", () => {
        setAgents([card(`a`)], 42);
        setAgents([card(`a`), card(`b`)], 41);
        expect(finished()).toEqual([`a`]);
        desyncAgents();
        setAgents([card(`a`), card(`b`)], 0);
        expect(finished()).toEqual([`a`, `b`]);
    });

    it("applies a frame of moved cards in place, frame after frame, and takes nothing from one it already answers for", () => {
        setAgents([parked(`a1`), running(`a2`)], 7);
        applyRosterChanges([running(`a1`), running(`a3`)], 8, 7);
        expect(idsOf(useAgents().fleet.value)).toEqual([`a1`, `a2`, `a3`]);
        expect(statusOf(`a1`)).toBe(`running`);
        applyRosterChanges([parked(`a2`)], 9, 8);
        applyRosterChanges([running(`a2`)], 9, 8);
        applyRosterChanges([running(`a2`)], 8, 7);
        expect(statusOf(`a2`)).toBe(`awaiting`);
        expect(daemon.list).not.toHaveBeenCalled();
    });

    // A read (the hello's, a return to the window) holds everything up to its own revision, and the next frame names every
    // card moved since the one before it, which covers the rest.
    it("applies onto a read that answered between two frames, without reading again", () => {
        setAgents([running(`a1`), running(`a2`)], 7);
        setAgents([running(`a1`), parked(`a2`)], 8);
        applyRosterChanges([parked(`a1`)], 9, 7);
        expect([statusOf(`a1`), statusOf(`a2`)]).toEqual([`awaiting`, `awaiting`]);
        expect(daemon.list).not.toHaveBeenCalled();
    });

    it("reads the whole roster back when a frame in between never landed", async () => {
        setAgents([parked(`a1`)], 7);
        answers([running(`a1`)], 10);
        applyRosterChanges([running(`a2`)], 10, 9);
        await waitFor(() => expect(statusOf(`a1`)).toBe(`running`));
        expect(idsOf(useAgents().fleet.value)).toEqual([`a1`]);
    });
});

// The review is pull-only, so a status transition is the one signal that a land performed elsewhere changed it; an id never
// seen counts, since its land may have happened while no stream was up, and a turn's ticks do not.
it.each([
    [`on a status transition`, [running(`a1`)], [card(`a1`)], true],
    [`for an id never seen`, [], [card(`a1`)], true],
    [`not for a frame that only ticks activity`, [running(`a1`)], [running(`a1`, { updatedAt: 2_000 })], false],
])("re-reads an agent's review %s", (_case, before, after, stale) => {
    setAgents(before, 1);
    const invalidate = jest.spyOn(queryClient, `invalidateQueries`).mockResolvedValue();
    setAgents(after, 2);
    const keys = invalidate.mock.calls.map(([filter]) => (filter as { queryKey: unknown[] }).queryKey);
    invalidate.mockRestore();
    if (!stale) {
        expect(keys).toEqual([]);
        return;
    }
    for (const key of [[`agents.diff`, { id: `a1` }, `sbx-1`], [`agents.fileDiff`, { id: `a1` }, `unpersisted`, `sbx-1`], [`agents.history`, { id: `a1` }, `sbx-1`]]) {
        expect(keys).toContainEqual(key);
    }
});

// The roster's model is the last turn's, so it cannot outrank a pick made since (a spent Codex limit, switched to Opus).
it("names on a registered card the model its open composer has picked", () => {
    const conversation = openTab(`spent`, { registered: true });
    conversation.selection.apply({ kind: `set`, picks: { provider: `codex`, model: `gpt-6-luna` } });
    setAgents([card(`spent`, { status: `error`, provider: `codex`, model: `gpt-6-luna` })], 1);
    conversation.selection.apply({ kind: `selectModel`, pick: { provider: `claude`, value: `claude-opus-5-5` } });
    expect(useAgents().agentById(`spent`)).toMatchObject({ provider: `claude`, model: `claude-opus-5-5` });
});

// What a person picked for the next turn, as the sandbox holds it (AgentSummary.picked): the login goes with the model it
// pays for. Two scheduled chats on one account read apart, one of them started on Codex and moved to Claude (2026-12-26).
// The answers to what a reply left open go with a message: off the card at the press, as the message is on its way, and
// told to a sandbox that is away once it answers.
it("takes what was answered off the card at the press, and tells a sandbox that is away once it is back", async () => {
    const leftOpen: LeftOpen = { at: 0, run: `r1`, items: [{ id: `q1`, kind: `owner`, asks: `yes-no`, text: `Drop the old column?` }] };
    setAgents([card(`a1`, { leftOpen })], 1);
    daemon.setAsideLeftOpen.mockResolvedValue(card(`a1`));
    sandboxIs(`away`);
    const told = setAsideLeftOpen(`a1`, leftOpen, new Map([[`q1`, { pick: `yes` }]]));
    await nextTick();
    expect(useAgents().agentById(`a1`)?.leftOpen).toBeUndefined();
    expect(daemon.setAsideLeftOpen).not.toHaveBeenCalled();

    sandboxIs(`online`);
    await told;
    sandboxIs(`idle`);
    expect(daemon.setAsideLeftOpen.mock.calls.map(([input]) => input.items)).toEqual([[`q1`]]);
});

describe("a card with a pick standing", () => {
    const PICKED = { agent: `claude`, harness: `native`, model: `claude-opus-5-5`, effort: `high`, account: `acct-picked` } as const;
    const CODEX = { provider: `codex`, model: `gpt-6-luna`, effort: `low`, account: `acct-codex` } as const;
    const ON_PICK = { provider: `claude`, model: `claude-opus-5-5`, effort: `high`, account: `acct-picked` };

    it("names the picked model and login across providers, its chat open or closed", async () => {
        setAgents([card(`moved`, { ...CODEX, picked: PICKED })], 1);
        expect(useAgents().agentById(`moved`)).toMatchObject({ open: false, ...ON_PICK });
        const conversation = openTab(`moved`, { registered: true });
        conversation.selection.apply({ kind: `set`, picks: { provider: `claude`, model: `claude-opus-5-5`, effortPick: `high`, account: `acct-picked` } });
        await nextTick();
        expect(useAgents().agentById(`moved`)).toMatchObject({ open: true, ...ON_PICK });
    });

    it.each([
        [`names no login where the pick crossed providers and left it to the sandbox`, card(`a1`, { ...CODEX, picked: { ...PICKED, account: undefined } }), undefined],
        [`keeps its own login where the pick named none on the same provider`, card(`a1`, { ...CODEX, picked: { agent: `codex`, harness: `native` } }), `acct-codex`],
        [`keeps the login a running turn is on while another of its provider is picked`, running(`a1`, { ...CODEX, picked: { agent: `codex`, harness: `native`, account: `acct-next` } }), `acct-codex`],
        [`goes on the picked login of the same provider once that turn is over`, card(`a1`, { ...CODEX, picked: { agent: `codex`, harness: `native`, account: `acct-next` } }), `acct-next`],
    ])("%s", (_case, agent, account) => {
        setAgents([agent], 1);
        expect(useAgents().agentById(`a1`)?.account).toBe(account);
    });

    it("keeps its own model and effort where the pick names neither on its provider", () => {
        setAgents([card(`a1`, { ...CODEX, picked: { agent: `codex`, harness: `native`, account: `acct-next` } })], 1);
        expect(useAgents().agentById(`a1`)).toMatchObject({ model: `gpt-6-luna`, effort: `low` });
    });

    // The session is still the last run's: opened as the pick's, a Codex session was handed to Claude.
    it("opens its chat on the pick, over the session its last turn left", () => {
        setAgents([card(`moved`, { ...CODEX, sessionId: `sess-codex`, picked: PICKED })], 1);
        expect(agentTabOf(agentSeed(useAgents().agentById(`moved`)!))).toMatchObject({
            provider: `claude`,
            model: `claude-opus-5-5`,
            account: `acct-picked`,
            session: { id: `sess-codex`, provider: `codex`, harness: `native`, account: `acct-codex` },
        });
    });
});

// A draft is the fleet's one client-only card, latched one way (never registered) rather than derived from "absent on the
// live roster", which also matched archived agents and every agent while the stream was down.
describe("draft cards", () => {
    it("cards a conversation the fleet has never seen, isolated or not, and gives way to the roster's own card", () => {
        openTab(`fresh`);
        openTab(`shared`).isolated.value = false;
        expect(active().toSorted()).toEqual([`fresh`, `shared`]);
        setAgents([card(`fresh`)], 1);
        expect([active(), finished()]).toEqual([[`shared`], [`fresh`]]);
    });

    // Carding the blank a close leaves behind put a "New agent" wearing the selection ring the moment the last chat closed.
    it("draws no card for the blank left when the last chat closes, until words land in it", async () => {
        const chat = useChat();
        chat.closeTabs(new Set(openTabs()));
        const blank = chat.active.value;
        expect([chat.conversations.value.length, active()]).toEqual([1, []]);
        blank.draft.value = `fix the login redirect`;
        await nextTick();
        expect(active()).toEqual([blank.conversationId]);
    });

    // Closed with the message still in it, or written on another device: this card is the only way the words stay visible.
    it("cards a draft no chat is open for, under the words and model it holds, and once when its chat opens", () => {
        writeDraft(
            `set-aside`,
            { text: `fix the login redirect`, attachments: [], serves: { agent: `claude`, harness: `native`, model: `claude-opus-5` } },
            { since: 1_700 },
        );
        expect(lanes.value.active).toMatchObject([{ id: `set-aside`, status: `draft`, open: false, unsent: true, draftAt: 1_700, model: `claude-opus-5` }]);
        expect(previewOf(`set-aside`)).toBe(`fix the login redirect`);
        openTab(`set-aside`, { draft: `fix the login redirect` });
        expect(lanes.value.active).toMatchObject([{ id: `set-aside`, open: true }]);
    });

    // A phone's board shows what is unsent in the line over its foot, and the same words stood on a card above it too.
    it("leaves the draft a board's own line shows to the line, while the line is on screen", () => {
        const conversation = openTab(`asked`, { draft: `fix the login redirect` });
        holdInLine(conversation);
        expect(active()).toEqual([`asked`]);
        lineDrawn(true);
        expect([active(), lineAsk.value?.conversationId]).toEqual([[], `asked`]);
        conversation.registered.value = true;
        expect(lineAsk.value).toBeUndefined();
        lineDrawn(false);
    });

    it("puts the reader's marks on a draft's card, open or closed", async () => {
        openTab(`fresh`);
        writeDraft(`set-aside`, { text: `fix the login redirect`, attachments: [] });
        await markDraft(`fresh`, `👍`, true);
        await markDraft(`set-aside`, `🎉`, true);
        const reactions = (id: string) => useAgents().agentById(id)?.reactions?.map((chip) => chip.emoji);
        expect([reactions(`fresh`), reactions(`set-aside`)]).toEqual([[`👍`], [`🎉`]]);
    });

    // Both read the one pick (tabFacts.servingOf): the open card used to lose the account, dropping its chip on a click.
    it("names a draft's own model and account alike with its chat open and closed", async () => {
        const conversation = openTab(`prepared`, { draft: `fix the login redirect` });
        conversation.selection.apply({ kind: `selectModel`, pick: { provider: `claude`, value: `claude-opus-5` } });
        conversation.selection.apply({ kind: `set`, picks: { account: `acct-radarsu` } });
        const spend = { model: `claude-opus-5`, account: `acct-radarsu` };
        expect(useAgents().agentById(`prepared`)).toMatchObject({ open: true, ...spend });
        useChat().closeTabs(new Set([`prepared`]));
        await nextTick();
        expect(useAgents().agentById(`prepared`)).toMatchObject({ open: false, ...spend });
    });

    // Reading a refused send as a draft put an unactionable card above genuinely working agents.
    it("cards a conversation whose send was refused as failed, and as a draft again once the error clears", () => {
        const conversation = openTab(`refused`);
        conversation.error.value = `invalid attachment path: nope.png`;
        expect(stands(`refused`)).toEqual([`attention`, `failed`]);
        conversation.error.value = null;
        expect(stands(`refused`)).toEqual([`active`, `draft`]);
    });

    // Not new work: carding it as a draft put old history at the head of Active.
    it("cards a conversation reopened from History as an earlier chat", () => {
        openTab(`old-chat`).session.value = { id: `sess-1`, provider: `claude`, account: undefined, harness: `native` };
        expect(stands(`old-chat`)).toEqual([`finished`, `resumed`]);
    });

    it("does not turn an open agent's tab into a draft when the roster empties", () => {
        openTab(`a1`);
        setAgents([card(`a1`)], 1);
        resetSandboxScope();
        expect(active()).toEqual([]);
    });
});

// A window not drawing the chat keeps its tabs frozen at whatever they held when the panel left, so the board reads the
// drawing window's own published strip (chatEcho).
describe("the board beside a popped-out chat", () => {
    let revision = 0;
    const WORDS = `fix the login redirect`;
    const tab = (id: string, over: Partial<TabFacts> = {}): TabFacts => ({
        id,
        registered: false,
        standing: `draft`,
        peek: false,
        standIn: false,
        serves: { agent: `claude`, harness: `native`, model: `` },
        unsent: true,
        ...over,
    });
    const publish = (...tabs: TabFacts[]): void => {
        const strip: Strip = { active: tabs[0]?.id, panes: tabs.slice(0, 1).map(({ id }) => id), tabs };
        receiveChatNote({ sandbox: undefined, note: { kind: `strip`, owner: `w1`, revision: (revision += 1), strip } });
    };
    const write = (id: string): void =>
        receiveChatNote({
            sandbox: undefined,
            note: { kind: `drafts`, changed: [{ conversationId: id, text: WORDS, attachments: [], since: 1_700, editedAt: Date.now(), pending: true }], gone: [] },
        });
    const send = (id: string): void =>
        receiveChatNote({ sandbox: undefined, note: { kind: `drafts`, changed: [], gone: [{ id, editedAt: Date.now() + 1 }] } });

    beforeEach(() => {
        receiveFloatingNote({ kind: `here`, panel: `chat`, id: `w1`, since: 1 });
        publish();
    });
    afterEach(() => {
        publish();
        receiveFloatingNote({ kind: `gone`, panel: `chat`, id: `w1` });
    });

    // The card used to drop off the board while its words were handed over, and come back nameless a round trip later.
    it("holds a draft's card in place, named by its words, as its chat opens, closes and sends over there", async () => {
        const shown = () => lanes.value.active.map((held) => ({ id: held.id, open: held.open, unsent: held.unsent, preview: previewOf(held.id) }));
        const closed = { id: `fresh`, open: false, unsent: true, preview: WORDS };
        write(`fresh`);
        expect(shown()).toEqual([closed]);
        useAgents().open(lanes.value.active[0]!, `peek`);
        expect(shown()).toEqual([closed]);
        publish(tab(`fresh`, { draftAt: 1_700 }));
        expect(shown()).toEqual([{ ...closed, open: true }]);
        publish();
        expect(shown()).toEqual([closed]);
        send(`fresh`);
        await nextTick();
        expect(shown()).toEqual([]);
    });

    it("drops the unsent mark when the message goes out over there, whatever this window's frozen tab holds", async () => {
        setAgents([card(`a1`)], 0);
        const frozen = openTab(`a1`, { registered: true, draft: WORDS });
        publish(tab(`a1`, { registered: true, standing: `resumed` }));
        expect(useAgents().agentById(`a1`)?.unsent).toBe(true);
        send(`a1`);
        publish(tab(`a1`, { registered: true, standing: `resumed`, unsent: false }));
        expect(useAgents().agentById(`a1`)?.unsent).toBe(false);
        await nextTick();
        expect(frozen.draft.value).toBe(``);
    });
});

// The send is known here a whole round trip before the frame that would move the card, and a card that stays in Finished
// after the press reads as a press that missed.
describe("a turn this browser sent or ended", () => {
    it("cards a sent turn the fleet has not registered as starting, and keeps it there when it is opened", () => {
        const conversation = openTab(`sent`, { runsSince: 4_000 });
        conversation.selection.apply({ kind: `set`, picks: { model: `claude-opus-5` } });
        expect(lanes.value.active).toMatchObject([{ id: `sent`, status: `starting`, model: `claude-opus-5`, startedAt: 4_000 }]);
        // Opening it latched it as registered once, which vanished the agent from every lane.
        useAgents().open(lanes.value.active[0]!);
        expect(conversation.registered.value).toBe(false);
        expect(active()).toEqual([`sent`]);
        conversation.turn.endedByReader(`stop`);
        expect(stands(`sent`)).toEqual([`attention`, `stopping`]);
    });

    it.each([
        [`moves a finished agent to Active`, card(`a1`), 4_000, [`active`, `running`]],
        // The daemon derives the flag from the status, so a drawing that kept it stranded the card in Attention.
        [`moves a conflicted one, none of its refused land left`, card(`a1`, { status: `conflict`, attention: { ...NO_ATTENTION, conflict: true } }), 4_000, [`active`, `running`]],
        // A strip left behind by a window that died mid-turn can never hold a settled card in Active.
        [`ignores a turn older than the roster's last word`, card(`a1`), 500, [`finished`, `landed`]],
        // A parked turn is streaming too: the card waits inside it.
        [`leaves a card parked on the user`, parked(`a1`), 4_000, [`attention`, `awaiting`]],
    ])("%s on the send, before any frame says so", (_case, held, runsSince, expected) => {
        setAgents([held], 0);
        const conversation = openTab(`a1`, { registered: true, runsSince });
        expect(stands(`a1`)).toEqual(expected as [string, string]);
        // A refused send ends the local turn, and the roster's own status is what the card falls back to.
        conversation.turn.phase.value = IDLE;
        expect(statusOf(`a1`)).toBe(held.status);
    });

    // The card the chat draws its live line from, so the two cannot disagree about one Stop.
    it("files a turn stopped in the chat under Attention from the press, until the chat's stream of it closes", () => {
        setAgents([running(`a1`, { startedAt: 4_000, updatedAt: 4_000 })], 0);
        const conversation = openTab(`a1`, { registered: true, runsSince: 4_000 });
        conversation.turn.endedByReader(`stop`);
        expect(stands(`a1`)).toEqual([`attention`, `stopping`]);
        setAgents([card(`a1`, { status: `stopped`, updatedAt: 5_000 })], 1);
        expect(statusOf(`a1`)).toBe(`stopping`);
        conversation.turn.phase.value = IDLE;
        expect(statusOf(`a1`)).toBe(`stopped`);
    });

    it("files a turn whose question was waved away under Finished, its question gone", () => {
        setAgents([parked(`a1`, { startedAt: 4_000 })], 0);
        openTab(`a1`, { registered: true, runsSince: 4_000 }).turn.endedByReader(`dismiss`);
        expect(stands(`a1`)).toEqual([`finished`, `dismissing`]);
        expect(useAgents().agentById(`a1`)?.attention.question).toBe(false);
    });
});

// Edit on the message a scheduled conversation was opened by: the sandbox empties the queue (an idle row), forgets the
// conversation seconds later, and only then answers. Read alone, those frames drew the card in Finished, then nowhere.
describe("a message taken back into the composer", () => {
    const idle = (items: readonly unknown[] = []): AgentSummary => card(`booked`, { status: `idle`, queue: { items, revision: 1 } as AgentSummary["queue"] });
    const waiting = { id: `m-1`, text: `write the release notes`, voice: `person`, queuedAt: 1_000, revision: 1, until: 90_000 };
    const asDraft = [`active`, `draft`];

    it("keeps a conversation leaving with it as the composer's draft, in Active, through every frame", () => {
        const conversation = openTab(`booked`);
        setAgents([idle([waiting])], 1);
        conversation.turn.back.takingBack.value = `m-1`;
        conversation.draft.value = waiting.text;
        expect(stands(`booked`)).toEqual(asDraft as [string, string]);
        setAgents([idle()], 2);
        expect(stands(`booked`)).toEqual(asDraft as [string, string]);
        // The answer: this chat is a new one again. It can beat the roster's news of the forget, and a frame still listing
        // the old row neither re-files the chat under it nor draws it; the first without it ends the take-back.
        conversation.registered.value = false;
        setAgents([idle()], 3);
        expect([conversation.registered.value, stands(`booked`)]).toEqual([false, asDraft as [string, string]]);
        setAgents([], 4);
        expect(conversation.turn.back.takingBack.value).toBeUndefined();
        expect(stands(`booked`)).toEqual(asDraft as [string, string]);
    });

    it("leaves a conversation that has run to its own row", () => {
        const conversation = openTab(`ran`);
        setAgents([card(`ran`, { status: `idle`, turns: 2, sessionId: `sess-1` })], 1);
        conversation.turn.back.takingBack.value = `m-1`;
        conversation.draft.value = `and the changelog`;
        expect(lanes.value.finished).toMatchObject([{ id: `ran`, unsent: true }]);
    });
});

describe("the order of a lane", () => {
    // A lane led by two-hour-old branches while the session that had just ended sat fifth: what a card owes is drawn on it
    // and never moves it. Unsent words are the one exception, since a fold really does lose them.
    it("puts Finished newest first whatever a card owes, with unsent words ahead of everything", () => {
        openTab(`day-old`, { registered: true, draft: `picking this back up:` });
        setAgents(
            [
                card(`day-old`, { updatedAt: 1_000 }),
                card(`unfinished`, { updatedAt: 3_000, unfinished: { at: 3_000, steps: { open: 1, total: 4 } } }),
                card(`ready`, { updatedAt: 2_000, status: `ready` }),
                card(`just-finished`, { updatedAt: 9_000 }),
            ],
            1,
        );
        expect(finished()).toEqual([`day-old`, `just-finished`, `unfinished`, `ready`]);
    });

    // Agents resumed at once share an instant and tick independently; the roster's order is not a promise either.
    it("holds tied cards in place as their activity ticks", () => {
        const batch = [`c`, `a`, `d`, `b`];
        const frame = (live?: string): AgentSummary[] => batch.map((id) => running(id, { startedAt: 5_000, updatedAt: id === live ? 6_000 : 5_000 }));
        setAgents([...frame(), parked(`y`), parked(`x`)], 1);
        const settled = [active(), idsOf(lanes.value.attention)];
        batch.forEach((live, at) => {
            setAgents([parked(`x`), parked(`y`), ...frame(live)], at + 2);
            expect([active(), idsOf(lanes.value.attention)]).toEqual(settled);
        });
    });
});

// Archiving is the routine way an agent leaves the fleet: it never asks first, never interrupts, and always keeps a way
// back. The card leaves on the press; the daemon's answer only ever corrects it.
describe("archive", () => {
    const { archive, restore, undoArchive, undoable, notice, busyIds } = useAgents();
    const { receipt } = useNotifications();
    const moves = (...ids: string[]) => ({ moved: ids.map(filed), failed: [], rev: 2 }) as never;
    const returns = (...ids: string[]) => ({ moved: ids.map((id) => card(id)), failed: [], rev: 9 }) as never;
    const pendingOn = (procedure: ReturnType<typeof jest.fn>) => {
        const request = Promise.withResolvers<never>();
        procedure.mockReturnValueOnce(request.promise);
        return request;
    };

    beforeEach(() => setAgents([card(`a`), card(`b`)], 1));

    it("takes the card off on the press, files it with its chat tab on the answer, and says nothing", async () => {
        openTab(`a`, { registered: true });
        openTab(`b`, { registered: true });
        const request = pendingOn(daemon.archive);
        const press = archive([`a`]);
        expect(finished()).toEqual([`b`]);
        request.resolve(moves(`a`));
        await press;
        expect([finished(), active(), idsOf(archived.value), undoable.value]).toEqual([[`b`], [], [`a`], [`a`]]);
        expect(openTabs()).toEqual([`here`, `b`]);
        expect([receipt.value, notice.value]).toEqual([undefined, undefined]);
    });

    it("slides the card back when the press fails, its tab open, under the notice that says why", async () => {
        openTab(`a`);
        daemon.archive.mockRejectedValueOnce(new Error(`the agent's turn is running`));
        await archive([`a`]);
        expect(finished().toSorted()).toEqual([`a`, `b`]);
        expect(openTabs()).toContain(`a`);
        expect(notice.value).toContain(`the agent's turn is running`);
        expect(receipt.value).toBeUndefined();
    });

    // A refusal (a deleted repository, a locked checkout) answers with what stayed and why, never as "nothing to archive".
    it("hands back exactly what the daemon declined, keeping its reason on screen", async () => {
        daemon.archive.mockResolvedValueOnce({ ...(moves(`a`) as object), failed: [{ id: `b`, reason: `worktree busy` }] } as never);
        await archive([`a`, `b`]);
        expect([finished(), idsOf(archived.value), undoable.value]).toEqual([[`b`], [`a`], [`a`]]);
        expect(notice.value).toContain(`worktree busy`);
        daemon.archive.mockResolvedValueOnce({ moved: [], failed: [{ id: `b`, reason: `fatal: not a git repository` }], rev: 3 } as never);
        await archive([`b`]);
        expect(finished()).toEqual([`b`]);
        expect(notice.value).toContain(`git repository`);
    });

    it("puts the whole lane back, and says so, when nothing moved", async () => {
        daemon.archive.mockResolvedValueOnce(moves());
        await archive([`a`, `b`]);
        expect(finished().toSorted()).toEqual([`a`, `b`]);
        expect(receipt.value?.title).toContain(`Nothing to archive`);
        expect(receipt.value?.actions).toBeUndefined();
    });

    // The rollback withdraws only its own intent, or a press that failed last would put an archived card back for good.
    it("leaves a card another press did archive off the board when it rolls back", async () => {
        const first = pendingOn(daemon.archive);
        const failing = archive([`a`]);
        daemon.archive.mockResolvedValueOnce(moves(`a`));
        await archive([`a`]);
        first.reject(new Error(`daemon went away`));
        await failing;
        expect(finished()).toEqual([`b`]);
    });

    it("keeps each card busy until its own request lands, and gone whichever answers first", async () => {
        const [first, second] = [pendingOn(daemon.archive), pendingOn(daemon.archive)];
        const presses = [archive([`a`]), archive([`b`])];
        expect(busyIds.value.toSorted()).toEqual([`a`, `b`]);
        second.resolve(moves(`b`));
        await presses[1];
        expect(busyIds.value).toEqual([`a`]);
        first.resolve(moves(`a`));
        await presses[0];
        expect([busyIds.value, finished(), idsOf(archived.value).toSorted()]).toEqual([[], [], [`a`, `b`]]);
    });

    // A newer roster can still predate the archive; the one reflecting it hands the board back to the daemon.
    it("holds an archived card off across a newer snapshot that predates the archive, and no longer", async () => {
        daemon.archive.mockResolvedValueOnce({ ...(moves(`a`) as object), rev: 9 } as never);
        await archive([`a`]);
        setAgents([card(`a`), card(`b`)], 8);
        expect(finished()).toEqual([`b`]);
        setAgents([card(`a`), card(`b`)], 9);
        expect(finished().toSorted()).toEqual([`a`, `b`]);
    });

    it("offers the undo of a sweep on its receipt", async () => {
        setAgents([card(`a`), card(`b`), running(`c`)], 2);
        daemon.archive.mockResolvedValueOnce({ ...(moves(`a`, `b`) as object), rev: 3 } as never);
        await archive([`a`, `b`]);
        expect(daemon.archive).toHaveBeenCalledWith({ ids: [`a`, `b`] });
        daemon.unarchive.mockResolvedValueOnce(returns(`a`, `b`));
        await receipt.value?.actions?.[0]?.run();
        expect(daemon.unarchive).toHaveBeenLastCalledWith({ ids: [`a`, `b`] });
        expect([finished().toSorted(), archived.value, undoable.value]).toEqual([[`a`, `b`], [], []]);
    });

    // Clicking down the lane is one intent, so undoing `b` must not drop the way back to `a`.
    it("undoes consecutive silent archives as one, less what was restored by itself", async () => {
        await undoArchive();
        expect(daemon.unarchive).not.toHaveBeenCalled();
        setAgents([card(`a`), card(`b`), card(`c`)], 1);
        for (const id of [`a`, `b`, `c`]) {
            daemon.archive.mockResolvedValueOnce(moves(id));
            await archive([id]);
        }
        daemon.unarchive.mockResolvedValueOnce(returns(`c`));
        await restore([`c`]);
        daemon.unarchive.mockResolvedValueOnce(returns(`a`, `b`));
        await undoArchive();
        expect(daemon.unarchive).toHaveBeenLastCalledWith({ ids: [`b`, `a`] });
    });

    it("puts a restored card back on the press, as the live card it will be", async () => {
        archived.value = [asFiled(`x`)];
        const request = pendingOn(daemon.unarchive);
        const press = restore([`x`]);
        expect(useAgents().fleet.value.find(({ id }) => id === `x`)?.archivedAt).toBeUndefined();
        expect([finished(), archived.value]).toEqual([[`a`, `b`, `x`], []]);
        request.resolve(returns(`x`));
        await press;
        expect(finished()).toEqual([`a`, `b`, `x`]);
    });

    it.each([
        [`a restore that failed`, () => Promise.reject(new Error(`daemon went away`)), [`a`, `b`], [`x`, `y`, `z`]],
        [`the cards the daemon didn't restore`, () => Promise.resolve(returns(`x`)), [`a`, `b`, `x`], [`y`, `z`]],
    ])("sends %s back to their own place in the archive", async (_case, answer, onBoard, away) => {
        archived.value = [`x`, `y`, `z`].map(asFiled);
        daemon.unarchive.mockImplementationOnce(answer);
        await restore([`x`, `y`]);
        expect([finished(), idsOf(archived.value)]).toEqual([onBoard, away]);
    });
});

// The archive list is pull-only; its one signal is an id leaving the roster by another hand (the daemon's sweep, another
// device).
describe("the archive list", () => {
    const { archiveFailure, archiveLoading, loadArchived } = useAgents();
    const lists = (...ids: string[]) => AgentsListSchema.parse({ agents: ids.map(filed), rev: 1 });

    it("re-reads itself when an id leaves by another hand, and for no departure of this browser's own", async () => {
        setAgents([card(`a`), card(`b`), card(`c`)], 1);
        daemon.archive.mockResolvedValueOnce({ moved: [filed(`a`)], failed: [], rev: 2 } as never);
        await useAgents().archive([`a`]);
        setAgents([card(`b`), card(`c`)], 2);
        setAgents([card(`b`), card(`c`)], 3);
        // A reconnect's first snapshot has no ids to depart.
        desyncAgents();
        setAgents([card(`b`), card(`c`)], 0);
        expect(daemon.archived).not.toHaveBeenCalled();
        daemon.archived.mockResolvedValueOnce(lists(`c`));
        setAgents([card(`b`)], 1);
        await waitFor(() => expect(idsOf(archived.value)).toEqual([`c`]));
    });

    it("keeps its last reading through a dropped stream, and none of it through a sandbox switch", () => {
        archived.value = [asFiled(`a`)];
        desyncAgents();
        expect(idsOf(archived.value)).toEqual([`a`]);
        resetSandboxScope();
        expect(archived.value).toEqual([]);
    });

    // A message sent to an archived chat brings it back with no restore pressed: the roster listing it is the only word.
    it("lets go of a card the roster brings back, even when an older archive read answers after it", async () => {
        daemon.archived.mockResolvedValue(lists(`a`, `b`));
        await loadArchived();
        setAgents([running(`a`)], 2);
        expect([idsOf(archived.value), active()]).toEqual([[`b`], [`a`]]);
        await loadArchived();
        expect(idsOf(archived.value)).toEqual([`b`]);
    });

    it("says why a read failed, keeping what it listed, and clears that once a read lands", async () => {
        const reading = () => [idsOf(archived.value), archiveFailure.value, archiveLoading.value];
        daemon.archived.mockResolvedValueOnce(lists(`a`));
        await loadArchived();
        daemon.archived.mockRejectedValueOnce(new Error(`The archive index is unreadable.`));
        await loadArchived();
        expect(reading()).toEqual([[`a`], `The archive index is unreadable.`, false]);
        await loadArchived();
        expect(reading()).toEqual([[], undefined, false]);
    });

    // The archive is thousands of cards, asked for at every load and reconnect: what is held is named, and only what moved
    // in it comes back.
    it("names the copy it holds, and lays only what moved over it", async () => {
        const answers = (over: Partial<AgentsArchive>) => daemon.archived.mockResolvedValueOnce({ agents: [], rev: 1, held: [], ...over });
        const titled = (id: string, title: string): AgentSummary => ({ ...filed(id), title });
        answers({ tag: `t1`, agents: [filed(`a`), filed(`b`), filed(`c`)] });
        await loadArchived();
        const [a, b] = archived.value;

        answers({ tag: `t1`, since: `t1`, gone: [] });
        const listed = archived.value;
        await loadArchived();
        expect(archived.value).toBe(listed);

        answers({ tag: `t2`, since: `t1`, agents: [titled(`b`, `Renamed`), filed(`d`)], gone: [`c`] });
        await loadArchived();
        expect(archived.value.map(({ id, title }) => [id, title])).toEqual([[`a`, a?.title], [`b`, `Renamed`], [`d`, filed(`d`).title]]);
        // One that did not move is the same card to everything drawn from it.
        expect(archived.value[0]).toBe(a);
        expect(archived.value[1]).toMatchObject({ open: false, unread: false, unsent: false });
        expect(archived.value[1]).not.toBe(b);

        // A read that broke off changes nothing of what is held, and the next one asks from the same copy.
        daemon.archived.mockRejectedValueOnce(new Error(`cut off`));
        await loadArchived();
        // A sandbox that no longer knows the copy answers whole, and one older than tags names none.
        answers({ agents: [filed(`e`)] });
        await loadArchived();
        expect(idsOf(archived.value)).toEqual([`e`]);
        answers({ agents: [filed(`e`)] });
        await loadArchived();
        expect(daemon.archived.mock.calls.map(([asked]) => asked?.since)).toEqual([undefined, `t1`, `t1`, `t2`, `t2`, undefined]);
    });

    it("puts right what a press here moved and the daemon did not, though nothing moved in the copy", async () => {
        daemon.archived.mockResolvedValueOnce({ agents: [filed(`a`), filed(`b`)], rev: 1, held: [], tag: `t1` });
        await loadArchived();
        archived.value = [asFiled(`a`)];
        daemon.archived.mockResolvedValueOnce({ agents: [], rev: 1, held: [], tag: `t1`, since: `t1`, gone: [] });
        await loadArchived();
        expect(idsOf(archived.value)).toEqual([`a`, `b`]);
    });

    it("never names one sandbox's copy to another", async () => {
        daemon.archived.mockResolvedValue({ agents: [filed(`a`)], rev: 1, held: [], tag: `t1` });
        await loadArchived();
        resetSandboxScope();
        await loadArchived();
        expect(daemon.archived.mock.calls.map(([asked]) => asked?.since)).toEqual([undefined, undefined]);
    });

    // Its words wait with the archived card, which wears the mark, rather than lifting it back where Clear can't take it.
    it("keeps an archived card off the board while its chat is open, or closed holding an unsent message", () => {
        archived.value = [asFiled(`a1`)];
        useAgents().open(filed(`a1`));
        expect(openTabs()).toContain(`a1`);
        useChat().conversations.value.find((conversation) => conversation.conversationId === `a1`)!.draft.value = `and one more thing`;
        expect(stands(`a1`)).toBeUndefined();
        useChat().closeTabs(new Set([`a1`]));
        expect(stands(`a1`)).toBeUndefined();
        expect(withKeptWords(archived.value[0]!)).toMatchObject({ id: `a1`, unsent: true, archivedAt: 2_000 });
    });
});

// The daemon's sweep runs on a clock the user can't see, so it takes the tab with the card, but never the chat being read
// nor a half-typed message.
describe("tabs the daemon retired", () => {
    it("closes the chat of an agent filed away by another hand, sparing the one in view and one holding words", () => {
        openTab(`swept`);
        openTab(`words`);
        openTab(`looked-at`);
        setAgents([card(`swept`), card(`words`), card(`looked-at`), card(`b`)], 1);
        useChat().conversations.value.find((conversation) => conversation.conversationId === `words`)!.draft.value = `and one more thing`;
        useChat().setActive(`looked-at`);
        setAgents([card(`b`)], 2);
        expect(openTabs()).toEqual([`here`, `words`, `looked-at`]);
    });

    it("keeps every tab across a reconnect's first snapshot", () => {
        openTab(`a`);
        setAgents([card(`a`)], 7);
        desyncAgents();
        setAgents([card(`a`)], 0);
        expect(openTabs()).toEqual([`here`, `a`]);
    });

    // A window shut while the board archived a chat never held a roster with it in, so no frame departs it. The first
    // roster answers once, only for chats this box's roster would list.
    it("closes a chat archived while this window was shut, on the first roster it hears", () => {
        openTab(`a`, { registered: true });
        openTab(`b`, { registered: true });
        openTab(`draft`).title.value = `a chat with words in it`;
        openTab(`elsewhere`, { registered: true }).box.value = `sb-2`;
        setAgents([card(`b`)], 5);
        expect(openTabs()).toEqual([`here`, `b`, `draft`, `elsewhere`]);
        openTab(`reopened`, { registered: true });
        setAgents([card(`b`)], 6);
        expect(openTabs()).toContain(`reopened`);
    });
});

// The board asks on every hello, and the pipelines' badge by the contract's own key: the second is answered by the first.
it("keeps the list it read as the contract's own answer, for whoever asks by that", async () => {
    const read = { agents: [], rev: 1, held: [] };
    daemon.list.mockResolvedValue(read as never);
    await useAgents().refresh();
    expect(queryClient.getQueryData<unknown>(rpcKey(`agents.list`))).toEqual(read);
});

// The approvals queue reaches the browser only through a roster read, so a read already on its way can still list the row
// after the press; the first read that no longer lists it is the daemon's own word that the release took.
describe("held wakes", () => {
    const wake = (id: string): AutomationApproval => ({ id, automationId: `nightly`, createdAt: 1_000 });
    const shown = (): string[] => idsOf(useAgents().heldWakes.value);
    const reads = async (...ids: string[]): Promise<void> => {
        daemon.list.mockResolvedValue({ agents: [], rev: 1, held: ids.map(wake) } as never);
        await useAgents().refresh();
    };

    it("takes a released row off on the press, through a read that still lists it, until one doesn't", async () => {
        await reads(`w1`, `w2`);
        const answer = Promise.withResolvers<never>();
        daemon.reject.mockReturnValue(answer.promise);
        const press = useAgents().releaseHeld(`w1`, `reject`);
        expect(shown()).toEqual([`w2`]);
        await reads(`w1`, `w2`);
        expect(shown()).toEqual([`w2`]);
        answer.resolve({ ok: true } as never);
        await press;
        await reads(`w2`);
        // Retired, not merely hidden: a hold listed again later is a new fact.
        await reads(`w1`, `w2`);
        expect(shown()).toEqual([`w1`, `w2`]);
    });

    it("puts the row back when the press fails", async () => {
        await reads(`w1`, `w2`);
        daemon.approve.mockRejectedValue(new Error(`already released by its countdown`));
        await expect(useAgents().releaseHeld(`w1`, `approve`)).rejects.toThrow(`already released by its countdown`);
        expect(shown()).toEqual([`w1`, `w2`]);
    });
});
