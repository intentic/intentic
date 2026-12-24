// The composer's row over a real conversation: what puts each control where composerMore.ts's table says, the overflow's
// hand-off to the picker that owns the choice, and what an armed edit or a workflow badge takes back.
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import type { PermissionMode } from "@intentic/sandbox-contract/schemas/agent";
import { type RunnerSummary, RunnerSummarySchema } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { computed, nextTick, ref } from "vue";
import * as useAgentsOriginal from "../../../../../models/fleet/useAgents";
import * as useRunnersOriginal from "../../../../../models/sandbox/devices/useRunners";
import { inSetup } from "../../../../../testing/inSetup";
import type { RunThroughState } from "../../../models/run-settings/useRunThrough";
import type { ChatMessage } from "../../../../../models/conversations/transcript/transcript";

// The runners this sandbox has paired and the roster's entries, as the row reads them.
const runners = ref<RunnerSummary[]>([]);
const rostered = ref<readonly string[]>([]);
// Held before the mocks replace the modules' bindings, which would otherwise answer with the mocks themselves.
const { useAgents } = useAgentsOriginal;
jest.doMock("../../../../../models/fleet/useAgents", () => ({
    ...useAgentsOriginal,
    useAgents: () => ({ ...useAgents(), agentById: (id: string) => (rostered.value.includes(id) ? { id, status: `idle` } : undefined) }),
}));
jest.doMock("../../../../../models/sandbox/devices/useRunners", () => ({ ...useRunnersOriginal, useRunners: () => ({ runners }) }));

const { useComposerControls } = await import("../composerControls");
const { Conversation } = await import("../../../../../models/conversations/session/conversation");
const { startFromFacts } = await import("../../../../../models/fleet/branches/branchStart");

const element = () => ref<HTMLElement>(document.createElement(`button`));
let unmount: () => void;
const rowOf = () => {
    const chat = new Conversation(`c1`);
    // An isolated chat's own untouched posture.
    const mode = ref<PermissionMode>(`bypassPermissions`);
    const runState = ref<RunThroughState>(`idle`);
    const runThrough = { open: ref(false), state: computed(() => runState.value), clear: jest.fn() };
    const steered = ref(false);
    const editing = ref<ChatMessage | undefined>();
    const pills = { mode: element(), placement: element(), role: element(), runThrough: element(), more: element() };
    const startFrom = { open: ref(false), mainLine: computed(() => `main`), situation: computed(() => ({ ...startFromFacts(chat), mainLine: `main` })) };
    const { provider, model } = chat.selection;
    const { result: row, stop } = inSetup(() =>
        useComposerControls({ conversation: () => chat, mode, provider, model, runThrough, steered, editing, pills, plain: ref(false), guest: ref(false), startFrom }),
    );
    unmount = stop;
    /** The controls riding the row, then those waiting in the overflow. */
    const places = (): string[] => [
        Object.entries(row.inRow.value).filter(([, rides]) => rides).map(([control]) => control).join(` `),
        row.moreRows.value.map(({ key }) => key).join(` `),
    ];
    return { chat, mode, runState, runThrough, steered, editing, pills, startFrom, row, places };
};

afterEach(() => {
    unmount();
    runners.value = [];
    rostered.value = [];
    resetSandboxScope();
});

it(`brings a control into the row once this chat sets it, and books no later send into a loop`, () => {
    const { chat, mode, runState, row, places } = rowOf();
    expect(places()).toEqual([``, `mode startFrom role runThrough land`]);
    mode.value = `plan`;
    chat.selection.apply({ kind: `set`, picks: { actsAs: `backend` } });
    chat.autoLandDraft.value = true;
    expect([...places(), row.laterOffered.value]).toEqual([`mode role land`, `startFrom runThrough`, true]);
    runState.value = `loop`;
    expect([...places(), row.laterOffered.value]).toEqual([`mode role runThrough land`, `startFrom`, false]);
});

it(`offers only what where the chat stands allows`, () => {
    const { chat, places } = rowOf();
    // On the roster, the daemon has an entry to place the agent's words into, whatever this tab has latched.
    rostered.value = [`c1`];
    expect(places()[1]).toBe(`mode startFrom role runThrough voice land`);
    // Registered, the start is taken and landing is the card's to answer: with no card, it is not offered.
    rostered.value = [];
    chat.registered.value = true;
    expect(places()[1]).toBe(`mode role runThrough voice`);
    chat.registered.value = false;
    chat.isolated.value = false;
    expect(places()[1]).not.toContain(`startFrom`);
    chat.isolated.value = true;
    chat.box.value = `box-2`;
    expect(places()).toEqual([`placement`, `mode runThrough`]);
});

it(`offers a runner to place it on, and shows on the row a chat placed elsewhere, registered or not`, () => {
    const { chat, pills, row, places } = rowOf();
    runners.value = [RunnerSummarySchema.parse({ id: `r1`, online: true, parity: `unknown` })];
    expect(places()[1]).toContain(`placement`);
    expect(row.placementAnchor.value).toBe(pills.more.value);
    chat.runner.value = `r1`;
    expect([places()[0], row.placementLabel.value]).toEqual([`placement`, `r1`]);
    expect(row.placementAnchor.value).toBe(pills.placement.value);
    chat.registered.value = true;
    expect(places()[0]).toBe(`placement`);
});

it(`rides the row once a new agent starts from a branch or another agent's copy, but not for a check on one`, () => {
    const { chat, places } = rowOf();
    chat.pendingFromBranch.value = { repo: `root`, branch: `feature/login` };
    expect(places()[0]).toBe(`startFrom`);
    chat.pendingFromBranch.value = undefined;
    chat.pendingFreshOf.value = { conversationId: `origin`, kind: `ask` };
    expect(places()[0]).toBe(`startFrom`);
    // A check has a strip of its own.
    chat.pendingFreshOf.value = { conversationId: `origin`, kind: `review` };
    expect(places().join(` `)).not.toContain(`startFrom`);
});

it(`hands an overflow row to the picker that owns it, closing itself first; the voice and landing rows are the press`, () => {
    const { chat, runThrough, startFrom, row } = rowOf();
    const picks = {
        mode: row.modeOpen, placement: row.placementOpen, startFrom: startFrom.open, role: row.roleOpen,
        runThrough: runThrough.open, voice: row.voiceAgent, land: chat.autoLandDraft,
    };
    for (const [control, opened] of Object.entries(picks)) {
        row.moreOpen.value = true;
        row.openFromMore(control as keyof typeof picks);
        expect([control, row.moreOpen.value, opened.value]).toEqual([control, false, true]);
    }
});

it(`drops the agent's voice, the run-through pick and a picked time once an edit is armed`, async () => {
    const { chat, editing, runThrough, row } = rowOf();
    row.voiceAgent.value = true;
    chat.sendLater.value = { kind: `after`, conversationId: `brave-otter` };
    editing.value = { id: 1, role: `user`, text: `first` };
    await nextTick();
    expect(runThrough.clear).toHaveBeenCalledTimes(1);
    expect(row.voiceAgent.value).toBe(false);
    expect(chat.sendLater.value).toBeUndefined();
});

// Where the chat runs is not something a workflow decides.
it(`gives a workflow badge the composer: the voice disarms and every panel but placement's closes`, async () => {
    const { steered, row } = rowOf();
    const taken = [row.voiceAgent, row.modelOpen, row.modeOpen, row.roleOpen, row.laterOpen, row.moreOpen];
    for (const open of [...taken, row.placementOpen]) {
        open.value = true;
    }
    steered.value = true;
    await nextTick();
    expect([...taken, row.placementOpen].map((open) => open.value)).toEqual([...taken.map(() => false), true]);
});
