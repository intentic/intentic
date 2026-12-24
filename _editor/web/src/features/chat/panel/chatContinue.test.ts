// Pins the way back from a turn that stopped, through the real composer and the DOM: the strip and its button,
// Enter-to-continue, and their absence where continuing would be wrong.
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { type App, computed, createApp, h, nextTick, ref } from "vue";
import type { TurnEnding } from "@intentic/sandbox-contract/events/transcript";
import { chatStateOf } from "@intentic/sandbox-contract/models/board/chat-situation";
import type { PickUp, PressedOn } from "../../../models/conversations/endings/pickUp";
import type { Conversation } from "../../../models/conversations/session/conversation";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { providerAccounts, providerRefusals, setAccountUsage } from "../../../models/providers/providerAccounts";
import { SANDBOX_ROUTE_NAMES } from "@intentic/sandbox-contract";
import { setDaemonRoutes } from "../../../client/sandbox/useDaemonRoutes";
import { useChat } from "../../../models/conversations/run/useChat";
import { draftConversation, reveal } from "../../../models/conversations/panel/useChat-reveal";
import { queryClient } from "../../../lib/queryPersistence";
import { SANDBOX_BUSY_AFTER_MS } from "../../sandbox/overview/availability";
import { useLayout } from "../../../workbench/window/useLayout";
import { router } from "../../../router";
import { activeSandboxId as openedLast } from "../../../app/storage/activeSandbox";
import ChatPanel from "./ChatPanel.vue";
import { IconStub } from "@intentic/ui/testing";
import * as limitResetOriginal from "../session/limitReset";
import { forgetOperations } from "../../../workbench/operations/operations";
import * as useSandboxOriginal from "../../../client/sandbox/useSandbox";
import * as useWorkflowRunsOriginal from "../../../models/fleet/useWorkflowRuns";
import * as useSandboxSettingsOriginal from "../../../models/sandbox/useSandboxSettings";

// Import-time globals a mounted chat surface needs.
(() => {
    globalThis.IntersectionObserver ??= class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
    } as unknown as typeof globalThis.IntersectionObserver;
    globalThis.Element.prototype.scrollIntoView = function scrollIntoView(): void {};
})();

// This conversation's own answer for each ending, as the roster carries it, plus the writer the control calls. A ref
// so a test can start from an armed conversation and watch the write go out. Carries the full card shape, not just the
// policies: the tab strip lanes the same entry (agentStatus.laneOf) and reads its attention flags.
const NO_ATTENTION = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };
const rosterEntry = (policies: Record<string, unknown> = {}): Record<string, unknown> => ({
    id: `c1`,
    status: `error`,
    attention: { ...NO_ATTENTION },
    ...policies,
});
// An instant this many milliseconds from now, as the sandbox states one (epoch seconds).
const inSeconds = (ms: number): number => Math.round((Date.now() + ms) / 1_000);
const { agentEntry, elsewhere, setBreakPolicy, sandboxSettings } = await (async () => {
    const { ref: vueRef } = await import(`vue`);
    return {
        // The chat switched to, which has no card of its own yet.
        elsewhere: vueRef<string | undefined>(undefined),
        agentEntry: vueRef<Record<string, unknown> | undefined>(undefined),
        setBreakPolicy: jest.fn(),
        sandboxSettings: vueRef<Record<string, unknown> | undefined>({}),
    };
})();
// Fleet roster and workflow ledger the pane queries on mount; irrelevant here beyond the break policy, so answered empty.
jest.doMock(`../../../models/fleet/useAgents`, () => {
    return {
        useAgents: () => ({
            fleet: computed(() => []),
            agentById: (id: string) => (id === elsewhere.value ? undefined : agentEntry.value),
            archived: ref([]),
            loadArchived: () => {},
            restore: () => {},
            busyIds: ref([]),
            setBreakPolicy,
        }),
    };
});
jest.doMock(`../../../models/sandbox/useSandboxSettings`, () => ({
    ...useSandboxSettingsOriginal,
    useSandboxSettings: () => ({ settings: sandboxSettings, patch: jest.fn() }),
}));
jest.doMock(`../../../models/fleet/useWorkflowRuns`, () => ({
    ...useWorkflowRunsOriginal,
    useWorkflowRuns: () => ({ runs: ref([]), designs: ref([]), start: () => undefined, stop: () => undefined }),
}));
// The composer only renders once the sandbox is reachable; mocked online here, the state this file tests.
const { sandboxReachable, sandboxConnection, ONLINE_CONNECTION } = await (async () => {
    const { ref: vueRef } = await import(`vue`);
    // Steady state for this file: `reachable` alone can't distinguish briefly retrying from down for a while.
    const online = { phase: `online`, failure: undefined, attempt: 0, retryDelayMs: 0, everOnline: true, unavailableSince: undefined, generation: 0 };
    return { sandboxReachable: vueRef(true), sandboxConnection: vueRef({ ...online }), ONLINE_CONNECTION: online };
})();
jest.doMock(`../../../client/sandbox/useSandbox`, () => {
    const activeSandboxId = ref<string | undefined>(`sandbox-1`);
    const sandboxes = ref([{ id: `sandbox-1`, name: `test` }]);
    return {
        ...useSandboxOriginal,
        useSandbox: () => ({
            sandboxes,
            activeSandboxId,
            active: computed(() => sandboxes.value[0]),
            daemonUrl: computed(() => `http://localhost`),
            connection: sandboxConnection,
            reachable: sandboxReachable,
            list: { isPending: ref(false) },
            refresh: () => {},
            select: () => {},
            create: () => {},
            update: () => {},
            attach: () => {},
            remove: () => {},
        }),
    };
});

// Stubbed at the composable, not the transport: whether the offer exists is the provider's judgement, and this file is
// about what the strip does with it.
const { resetOffer, claimReset } = await (async () => {
    const { ref: vueRef } = await import(`vue`);
    // A ref, since a claim retiring the offer must repaint the strip.
    return { resetOffer: vueRef<unknown>(undefined), claimReset: jest.fn() };
})();
jest.doMock(`../session/limitReset`, () => ({
    ...limitResetOriginal,
    askLimitReset: jest.fn().mockResolvedValue(undefined),
    limitResetFor: () => resetOffer.value,
    claimLimitReset: claimReset,
}));

let app: App | undefined;

const settle = async (): Promise<void> => {
    await nextTick();
    await nextTick();
    await nextTick();
};

const mountPanel = async (): Promise<void> => {
    const el = document.createElement(`div`);
    document.body.appendChild(el);
    app = createApp({ render: () => h(ChatPanel) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(router);
    app.use(VueQueryPlugin, { queryClient });
    app.mount(el);
    await settle();
};

// Matches a button by its visible text prefix.
const button = (label: string): HTMLButtonElement | undefined =>
    [...document.querySelectorAll<HTMLButtonElement>(`button`)].find((element) => element.textContent?.trim().startsWith(label));
const continueButton = (): HTMLButtonElement | undefined => button(`Continue`);
// Caret opening the press's variants; absent when the menu would have nothing in it.
const waysButton = (): HTMLButtonElement | undefined => document.querySelector<HTMLButtonElement>(`button[aria-label="Other ways on"]`) ?? undefined;
// jsdom rects are 0x0; AnchoredOverlay treats that as gone and self-closes, so give the anchor a box first.
const ANCHOR_BOX = { x: 0, y: 0, top: 0, left: 0, bottom: 24, right: 160, width: 160, height: 24, toJSON: () => ({}) } as DOMRect;
const openWays = async (): Promise<void> => {
    const caret = waysButton()!;
    caret.parentElement!.getBoundingClientRect = (): DOMRect => ANCHOR_BOX;
    caret.click();
    await settle();
};
// The one question's answers, as the segmented control draws them: role="tab", one selected at a time.
const answerPills = (): HTMLButtonElement[] => [...document.querySelectorAll<HTMLButtonElement>(`.chat-pane button[role="tab"]`)];
const answerPill = (label: string): HTMLButtonElement | undefined => answerPills().find((element) => element.textContent?.trim().startsWith(label));
const armedAnswer = (): string | undefined =>
    answerPills()
        .find((element) => element.getAttribute(`aria-selected`) === `true`)
        ?.textContent?.trim();
// A pill's hover, as its accessible name carries it (SegmentedControl folds the hint in): where what an answer will do,
// and when, is told since the line beside the answers went (2026-11-28, the owner's "details on hover").
const answerHint = (label: string): string => answerPill(label)?.getAttribute(`aria-label`) ?? ``;
const composerText = (): string => document.querySelector(`.chat-pane`)?.textContent ?? ``;
const composer = (): HTMLTextAreaElement => document.querySelector<HTMLTextAreaElement>(`.chat-pane textarea`)!;

// The card says how the last turn ended and that the sandbox takes a Continue for it, `r1` (AgentSummary.chat): the one
// thing the strip and the composer read. `restsUntil` is a turn just refused before it ran.
const ended = (ending: TurnEnding, restsUntil?: number): void => {
    const continues = restsUntil === undefined ? { id: `r1` } : { id: `r1`, restsUntil };
    agentEntry.value = { ...agentEntry.value, status: `error`, chat: chatStateOf({ status: `error`, ending, continues }) };
};

// A chat whose last turn stopped, as a starting position for these tests.
const stoppedChat = (): Conversation => {
    const chat = useChat();
    const conversation = chat.active.value;
    conversation.transcript.restoreMessages([
        { role: `user`, text: `clean the sandbox` },
        { role: `assistant`, text: `starting` },
    ]);
    ended({ reason: `stopped` });
    return conversation;
};

beforeEach(async () => {
    app?.unmount();
    app = undefined;
    // Clears both: tabs live in sessionStorage, seeded from localStorage; else a pick-up leaks into the next test.
    localStorage.clear();
    sessionStorage.clear();
    resetSandboxScope();
    sandboxReachable.value = true;
    sandboxConnection.value = { ...ONLINE_CONNECTION };
    // `connected` is the composer's own gate; with no account the box goes inert.
    providerAccounts.value = { ...providerAccounts.value, claude: [{ id: `acc-1`, email: `a@b.c` }] as never };
    useLayout().setChatWidth(2000);
    // The sandbox a link is made in while no route names one (lib/routes/links.ts `here`).
    openedLast.value = `sandbox-1`;
    // Baseline: no grant offered, the state every test but the reset tests itself runs in.
    resetOffer.value = undefined;
    claimReset.mockReset();
    // Baseline posture: nothing armed anywhere, which is what every ending ships as.
    agentEntry.value = rosterEntry();
    elsewhere.value = undefined;
    sandboxSettings.value = {};
    setBreakPolicy.mockReset();
    // Mirrors the real writer's optimistic echo into the roster (useAgents-actions.setBreakPolicy); without it the
    // control would snap back to the old answer and the test would assert a state the app never shows.
    setBreakPolicy.mockImplementation(async (_id: string, ending: string, policy: string | null) => {
        const field = { limit: `limitPolicy`, outage: `outagePolicy`, memoryKill: `memoryKillPolicy` }[ending] ?? `stopPolicy`;
        agentEntry.value = { ...agentEntry.value, [field]: policy ?? undefined } as Record<string, unknown>;
    });
    await nextTick();
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    providerAccounts.value = { ...providerAccounts.value, claude: [] };
    providerRefusals.value = {};
    // A reset claim's answer is the account's, kept on the operations ledger beyond the strip that pressed it.
    forgetOperations();
});

it(`offers the stopped turn a way on, and carries it on when pressed, saying nothing`, async () => {
    const conversation = stoppedChat();
    const say = jest.spyOn(conversation.turn, `say`).mockResolvedValue(undefined);
    const carry = jest.spyOn(conversation.turn, `continueTurn`).mockResolvedValue(undefined);
    await mountPanel();

    expect(composerText()).toContain(`Turn stopped short · work kept`);
    expect(continueButton()?.textContent?.trim()).toBe(`Continue`);

    continueButton()!.click();
    await settle();

    expect(carry).toHaveBeenCalledTimes(1);
    expect(say).not.toHaveBeenCalled();
});

it(`makes Enter on an empty composer continue, and says so under the box`, async () => {
    const conversation = stoppedChat();
    const say = jest.spyOn(conversation.turn, `say`).mockResolvedValue(undefined);
    const carry = jest.spyOn(conversation.turn, `continueTurn`).mockResolvedValue(undefined);
    await mountPanel();

    expect(composerText()).toContain(`Enter to continue`);
    composer().dispatchEvent(new KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true }));
    await settle();

    expect(carry).toHaveBeenCalledTimes(1);
    expect(say).not.toHaveBeenCalled();
});

it(`shows a pending Continue request and prevents another button press until it settles`, async () => {
    const conversation = stoppedChat();
    const carry = jest.spyOn(conversation.turn, `continueTurn`).mockResolvedValue(undefined);
    await mountPanel();

    conversation.turn.continuing.value = true;
    await settle();
    expect(continueButton()?.disabled).toBe(true);
    expect(continueButton()?.getAttribute(`aria-busy`)).toBe(`true`);
    expect(continueButton()?.getAttribute(`aria-label`)).toBe(`Continue`);
    continueButton()!.click();
    expect(carry).not.toHaveBeenCalled();

    conversation.turn.continuing.value = false;
    await settle();
    expect(continueButton()?.disabled).toBe(false);
    continueButton()!.click();
    await settle();
    expect(carry).toHaveBeenCalledTimes(1);
});

it(`stands down the moment the user types something of their own`, async () => {
    const conversation = stoppedChat();
    const say = jest.spyOn(conversation.turn, `say`).mockResolvedValue(undefined);
    await mountPanel();
    expect(continueButton()).toEqual(expect.any(Object));

    conversation.draft.value = `actually, run the tests first`;
    await settle();

    expect(continueButton()).toBeUndefined();
    expect(composerText()).not.toContain(`stopped`);
    composer().dispatchEvent(new KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true }));
    await settle();
    expect(say).toHaveBeenCalledWith(`actually, run the tests first`, [], undefined);
});

// The question the card exists to ask. One answer is selected at all times, so no state of this card can promise two
// automations over the same wall — the defect this shape replaced, where an "Auto-continue is on, continuing in about
// 244 min" strip stacked under a limit strip still offering to send the turn at that very reset.
it(`asks one question with one answer, and arms it for this conversation alone`, async () => {
    const conversation = stoppedChat();
    ended({ reason: `stopped`, held: { ran: true } });
    await mountPanel();

    expect(armedAnswer()).toBe(`Wait for me`);
    answerPill(`Keep trying`)!.click();
    await settle();

    expect(setBreakPolicy).toHaveBeenCalledWith(conversation.conversationId, `stopped`, `retry`);
    expect(armedAnswer()).toBe(`Keep trying`);
});

// A refused write snaps the pill back, which alone is easy to miss: the reader would walk away believing it armed.
it(`keeps the old answer when the write is refused, and says why`, async () => {
    const conversation = stoppedChat();
    ended({ reason: `stopped`, held: { ran: true } });
    setBreakPolicy.mockImplementation(async () => {
        throw new Error(`The conversation record is read-only.`);
    });
    await mountPanel();

    answerPill(`Keep trying`)!.click();
    await settle();

    expect(armedAnswer()).toBe(`Wait for me`);
    expect(composerText()).toContain(`The conversation record is read-only.`);
});

// A chat that answers the way the sandbox already does holds no override, rather than a frozen copy of a default it
// would then quietly stop following.
it(`clears the override when the answer is the sandbox's own`, async () => {
    const conversation = stoppedChat();
    ended({ reason: `stopped`, held: { ran: true } });
    agentEntry.value = { ...agentEntry.value, stopPolicy: `retry` };
    sandboxSettings.value = { stopPolicy: `retry` };
    await mountPanel();

    expect(armedAnswer()).toBe(`Keep trying`);
    answerPill(`Wait for me`)!.click();
    await settle();

    expect(setBreakPolicy).toHaveBeenCalledWith(conversation.conversationId, `stopped`, `wait`);
});

// One clock, in the hover of the answer that would run it. Waiting counts nothing down.
it(`counts down only what the chosen answer will actually do`, async () => {
    const conversation = stoppedChat();
    ended({ reason: `stopped`, held: { ran: true }, nextAt: inSeconds(15_000) });
    await mountPanel();

    expect(answerHint(`Wait for me`)).not.toContain(`Goes by itself`);
    expect(answerHint(`Keep trying`)).toContain(`Goes by itself about 15s`);

    agentEntry.value = { ...agentEntry.value, stopPolicy: `retry` };
    await settle();

    expect(armedAnswer()).toBe(`Keep trying`);
    expect(answerHint(`Keep trying`)).toContain(`Goes by itself about 15s`);
    // Told on hover and nowhere else: the card itself carries no countdown line.
    expect(composerText()).not.toContain(`Goes by itself`);
});

// The answers are the ending's own; a turn nobody can move has no move to offer.
it(`offers only the answers this ending can take`, async () => {
    const conversation = stoppedChat();
    ended({ reason: `stopped`, held: { ran: true } });
    await mountPanel();

    expect(answerPills().map((pill) => pill.textContent?.trim())).toEqual([`Wait for me`, `Keep trying`]);
});

// A stop the sandbox killed because memory ran out is asked the memory kill's question, the one its hold goes by: the
// stop's answers set a ladder it never climbs, so "Keep trying" moved a pill and brought nothing back (2026-11-05). The
// answer is written as the memory kill's, and the line says it goes once memory frees up, with no clock.
it(`asks a stop memory killed the memory kill's question, and writes its answer there`, async () => {
    const conversation = stoppedChat();
    ended({ reason: `stopped`, held: { ran: true, memoryKill: true } });
    await mountPanel();

    expect(answerPills().map((pill) => pill.textContent?.trim())).toEqual([`Wait for me`, `Resume when memory frees`]);
    expect(armedAnswer()).toBe(`Resume when memory frees`);
    // Its line names the kill, not a stop: "stopped short" read as a hung runtime beside a question about memory.
    expect(composerText()).toContain(`Killed for memory · work kept`);
    expect(composerText()).not.toContain(`Turn stopped short`);
    expect(answerHint(`Resume when memory frees`)).toContain(`Goes by itself once memory frees up`);
    expect(answerHint(`Wait for me`)).not.toContain(`Goes by itself`);

    answerPill(`Wait for me`)!.click();
    await settle();

    expect(setBreakPolicy).toHaveBeenCalledWith(conversation.conversationId, `memoryKill`, `wait`);
    expect(armedAnswer()).toBe(`Wait for me`);
    expect(composerText()).not.toContain(`Goes by itself`);
});

// The likely cause of a memory kill (its own process was the one killed, or killed again after its re-runs) is held for a
// press alone, so it is asked nothing, as any stop held for a press is.
it(`asks nothing of a memory kill held for a press alone`, async () => {
    const conversation = stoppedChat();
    ended({ reason: `stopped`, held: { ran: true, memoryKill: true, pressOnly: true } });
    await mountPanel();

    expect(answerPills()).toEqual([]);
    expect(composerText()).toContain(`Killed for memory · work kept · only Continue carries it on`);
});

// An unheld allowance means the daemon has no copy of the refused turn: before its reset a press carries the session on
// into the same wall, which is a try, so the press is a quiet Try now that goes (pressWay.ts: a refused try costs
// nothing), and the bare Enter keeps its stricter offer, saying nothing until the reset.
it(`counts an unheld allowance down instead of going quiet, offering only a quiet try until it resets`, async () => {
    const conversation = stoppedChat();
    const say = jest.spyOn(conversation.turn, `say`).mockResolvedValue(undefined);
    const carry = jest.spyOn(conversation.turn, `continueTurn`).mockResolvedValue(undefined);
    ended({ reason: `limit`, resetsAt: inSeconds(3_600_000) });
    await mountPanel();

    expect(composerText()).toContain(`Limit reached`);
    expect(composerText()).toContain(`about 60 min`);
    expect(continueButton()).toBeUndefined();
    expect(button(`Try now`)?.disabled).toBe(false);
    expect(composerText()).not.toContain(`Enter to continue`);
    composer().dispatchEvent(new KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true }));
    await settle();
    expect(say).not.toHaveBeenCalled();
    expect(carry).not.toHaveBeenCalled();

    button(`Try now`)!.click();
    await settle();
    expect(carry).toHaveBeenCalledTimes(1);
    expect(say).not.toHaveBeenCalled();
});

it(`offers a held allowance the press straight away, and re-runs the turn instead of saying anything`, async () => {
    const conversation = stoppedChat();
    const say = jest.spyOn(conversation.turn, `say`).mockResolvedValue(undefined);
    const rerun = jest.spyOn(conversation.turn, `continueTurn`).mockResolvedValue(undefined);
    ended({ reason: `limit`, resetsAt: inSeconds(8 * 3_600_000), held: { ran: false } });
    await mountPanel();

    expect(composerText()).toContain(`Limit reached · nothing ran · back`);
    expect(composerText()).not.toContain(`work kept`);
    expect(continueButton()?.disabled).toBe(false);
    expect(composerText()).toContain(`Enter to continue`);

    continueButton()!.click();
    await settle();

    expect(rerun).toHaveBeenCalledTimes(1);
    expect(say).not.toHaveBeenCalled();
});

// Held vs. refused picks the resume note (RESUME_NOTES.refused vs .limit): the wrong one either invents context for the
// model or misinforms the reader.
it(`tells a mid-turn allowance failure apart from one that refused the turn outright`, async () => {
    const conversation = stoppedChat();
    ended({ reason: `limit`, resetsAt: inSeconds(3_600_000), held: { ran: true } });
    await mountPanel();

    expect(composerText()).toContain(`Limit reached · work kept · back`);
    expect(continueButton()?.disabled).toBe(false);
});

it(`hands the press over once the allowance has reset`, async () => {
    const conversation = stoppedChat();
    const carry = jest.spyOn(conversation.turn, `continueTurn`).mockResolvedValue(undefined);
    ended({ reason: `limit`, resetsAt: inSeconds(-1_000) });
    await mountPanel();

    expect(continueButton()?.disabled).toBe(false);
    expect(composerText()).toContain(`Enter to continue`);
    continueButton()!.click();
    await settle();

    expect(carry).toHaveBeenCalledTimes(1);
});

// The outage asks the same question in the same words, in the same card: nothing about it is a second shape.
it(`carries the outage in the same card, counting the retry the answer books`, async () => {
    const conversation = stoppedChat();
    ended({ reason: `outage`, nextAt: inSeconds(120_000) });
    agentEntry.value = { ...agentEntry.value, outagePolicy: `retry` };
    await mountPanel();

    expect(composerText()).toContain(`Provider failed · work kept`);
    expect(armedAnswer()).toBe(`Keep trying`);
    expect(answerHint(`Keep trying`)).toContain(`about 2 min`);
    expect(waysButton()).toBeUndefined();
    expect(continueButton()?.disabled).toBe(false);
});

it(`leaves the outage waiting until somebody answers for it`, async () => {
    const conversation = stoppedChat();
    ended({ reason: `outage` });
    await mountPanel();

    expect(armedAnswer()).toBe(`Wait for me`);
    expect(composerText()).not.toContain(`Next try`);
    expect(continueButton()?.disabled).toBe(false);
});

// The account the chat runs on reads spent until a named reopen (epoch s): the provider refused it, "try again at …",
// and that refusal is on file, as the daemon holds it.
const spentAccount = (reopensInMs: number): number => {
    const reopensAt = Math.round((Date.now() + reopensInMs) / 1_000);
    providerAccounts.value = { ...providerAccounts.value, claude: [{ id: `acc-1`, label: `Claude`, email: `a@b.c`, connectedAt: 1 }] };
    providerRefusals.value = { claude: [{ at: Date.now(), kind: `limit`, message: `usage limit reached`, account: `acc-1`, resetsAt: reopensAt }] };
    return reopensAt;
};

// 2026-10-12: a turn that stopped short while the account it runs on was spent offered Continue and Keep trying, both
// refused before anything ran, while the composer's 02:00 press beside them sat greyed. The wall in the way is the
// allowance, so the card says so, its solid press continues at the reopen (as that 02:00 press and Enter now do too),
// trying now is a quiet press, and no ladder is offered whose every try would be refused.
it(`continues a turn that stopped short at the spent account's reopen, instead of offering tries it would refuse`, async () => {
    const reopensAt = spentAccount(6 * 3_600_000);
    const conversation = stoppedChat();
    ended({ reason: `stopped`, held: { ran: true } });
    const schedule = jest.spyOn(conversation.turn, `schedule`).mockResolvedValue(undefined);
    const scheduleContinue = jest.spyOn(conversation.turn, `scheduleContinue`).mockResolvedValue(true);
    const carry = jest.spyOn(conversation.turn, `continueTurn`).mockResolvedValue(undefined);
    await mountPanel();

    expect(composerText()).toContain(`Turn stopped short · work kept · allowance back`);
    expect(answerPills()).toEqual([]);
    expect(button(`Try now`)).toEqual(expect.any(Object));
    expect(button(`Continue at`)).toEqual(expect.any(Object));
    expect(composerText()).toContain(`Enter to continue at`);

    button(`Continue at`)!.click();
    await settle();

    // A Continue booked for the reopen, which re-runs the held turn then: never the word "Continue" as the reader's
    // message, which stood in the transcript as words nobody wrote and superseded the held turn (2026-10-17).
    expect(scheduleContinue.mock.calls).toEqual([[{ sendAt: reopensAt * 1_000, sendAtReopen: true }]]);
    expect(schedule).not.toHaveBeenCalled();
    // Set for a reopen the provider named too early, as any scheduled send sets it.
    expect(setBreakPolicy).toHaveBeenCalledWith(conversation.conversationId, `limit`, `resend`);
    expect(carry).not.toHaveBeenCalled();

    // Trying now is still one quiet press away: the reopen is only the provider's estimate.
    button(`Try now`)!.click();
    await settle();
    expect(carry).toHaveBeenCalledTimes(1);
});

it(`books the same continuation from Enter on the empty box`, async () => {
    const reopensAt = spentAccount(6 * 3_600_000);
    const conversation = stoppedChat();
    const schedule = jest.spyOn(conversation.turn, `schedule`).mockResolvedValue(undefined);
    const scheduleContinue = jest.spyOn(conversation.turn, `scheduleContinue`).mockResolvedValue(true);
    const carry = jest.spyOn(conversation.turn, `continueTurn`).mockResolvedValue(undefined);
    await mountPanel();

    composer().dispatchEvent(new KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true }));
    await settle();

    expect(scheduleContinue.mock.calls).toEqual([[{ sendAt: reopensAt * 1_000, sendAtReopen: true }]]);
    expect(schedule).not.toHaveBeenCalled();
    expect(carry).not.toHaveBeenCalled();
});

// A held limit turn has an appointment of its own, its answer: the question stays, and Enter sets it rather than trying
// a Continue the spent account would refuse. Set, the bare press has nothing left to do and says nothing.
it(`asks a held limit turn its own question on a spent account, and lets Enter set its resend`, async () => {
    spentAccount(6 * 3_600_000);
    const conversation = stoppedChat();
    ended({ reason: `limit`, resetsAt: inSeconds(6 * 3_600_000), held: { ran: true } });
    const rerun = jest.spyOn(conversation.turn, `continueTurn`).mockResolvedValue(undefined);
    await mountPanel();

    expect(answerPills().map((pill) => pill.textContent?.trim())).toEqual([`Wait for me`, `Send again`]);
    expect(button(`Try now`)).toEqual(expect.any(Object));
    expect(continueButton()).toBeUndefined();
    expect(composerText()).toContain(`Enter to send again at`);

    composer().dispatchEvent(new KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true }));
    await settle();

    expect(setBreakPolicy).toHaveBeenCalledWith(conversation.conversationId, `limit`, `resend`);
    expect(rerun).not.toHaveBeenCalled();
    expect(armedAnswer()).toBe(`Send again`);
    expect(composerText()).not.toContain(`Enter to send again`);
});

it(`says nothing on a chat whose turn finished`, async () => {
    const chat = useChat();
    chat.active.value.transcript.restoreMessages([
        { role: `user`, text: `clean the sandbox` },
        { role: `assistant`, text: `done` },
    ]);
    await mountPanel();

    expect(continueButton()).toBeUndefined();
    expect(composerText()).not.toContain(`Enter to continue`);
});

const sendButton = (): HTMLButtonElement => document.querySelector<HTMLButtonElement>(`button[aria-label="Send"]`)!;
// State a healthy workspace passes through often: the reconnect ladder's first rung is about a second.
const retrying = (sinceMsAgo: number): void => {
    sandboxReachable.value = false;
    sandboxConnection.value = {
        ...ONLINE_CONNECTION,
        phase: `retrying`,
        failure: { kind: `timeout`, message: `The sandbox stopped responding.` },
        attempt: 1,
        retryDelayMs: 1000,
        unavailableSince: Date.now() - sinceMsAgo,
    } as never;
};

// Send goes inert immediately, since transport truth is instant, but the busy wording waits for SANDBOX_BUSY_AFTER_MS
// so a routine reconnect doesn't read as an outage.
it(`says nothing about a reconnect short enough to heal itself`, async () => {
    useChat().active.value.draft.value = `hello`;
    await mountPanel();

    expect(sendButton().disabled).toBe(false);

    retrying(1_000);
    await settle();

    expect(composerText()).not.toContain(`The sandbox is busy`);
    expect(sendButton().disabled).toBe(true);
});

it(`names a wait that has outlasted the busy threshold`, async () => {
    useChat().active.value.draft.value = `hello`;
    await mountPanel();

    retrying(SANDBOX_BUSY_AFTER_MS + 1_000);
    await settle();

    // No diagnosis has seen this sandbox alive, so the wait is named as one: busy is only for a sandbox seen alive
    // (availability.test.ts tells the two apart).
    expect(sendButton().disabled).toBe(true);
});

// A second connected subscription lets a spent allowance's held turn move there in one press, instead of switching
// accounts and pressing Continue separately.

// Two connections: the first spent, the second with room, the state this offer exists for.
const twoAccounts = (spentPercent: number, roomPercent: number): void => {
    const rows = [
        { id: `acc-1`, email: `first@b.c` },
        { id: `acc-2`, label: `second`, email: `second@b.c` },
    ] as never;
    providerAccounts.value = { ...providerAccounts.value, claude: rows };
    setAccountUsage(`claude`, `acc-1`, {
        groups: [{ id: `plan`, gates: `all`, windows: [{ id: `plan:5h`, periodSeconds: 18_000, utilization: spentPercent, gates: `all` }] }],
        measuredAt: Date.now(),
    });
    setAccountUsage(`claude`, `acc-2`, {
        groups: [{ id: `plan`, gates: `all`, windows: [{ id: `plan:5h`, periodSeconds: 18_000, utilization: roomPercent, gates: `all` }] }],
        measuredAt: Date.now(),
    });
};

// What a press on a spent allowance's turn was made on: how the card says it ended, and the offer it names back.
const pressedOn = (held: PickUp["held"]): PressedOn => ({ pickUp: expect.objectContaining({ reason: `limit`, held }), offer: `r1` });

const limitChat = (): Conversation => {
    const conversation = useChat().active.value;
    conversation.transcript.restoreMessages([{ role: `user`, text: `clean the sandbox` }]);
    conversation.selection.apply({ kind: `set`, picks: { account: `acc-1` } });
    ended({ reason: `limit`, resetsAt: inSeconds(3_600_000), held: { ran: false } });
    return conversation;
};

// A conversation the daemon holds continues in one command, which names the account and re-runs the held turn there.
it(`continues on the other account in one daemon command when the conversation is the daemon's`, async () => {
    twoAccounts(100, 10);
    const conversation = limitChat();
    conversation.registered.value = true;
    const moved = jest.spyOn(conversation.turn, `continueOn`).mockResolvedValue(true);
    const resume = jest.spyOn(conversation.turn, `continueTurn`).mockResolvedValue(undefined);
    await mountPanel();

    await openWays();
    button(`Continue on`)?.click();
    await settle();

    expect(moved.mock.calls).toEqual([[pressedOn({ ran: false }), `acc-2`, false, undefined]]);
    expect(resume).not.toHaveBeenCalled();
});

// The reported bug (2026-12-24): "Move to second" pressed, and for a moment the pill read "Move to third", since the chat
// stood on the second account before its turn was running again. Here on the pick-then-press move, which has to put the
// chat on the account first; a move the press itself carries takes it only as the turn opens (turnClient.test.ts).
it(`names the account a move goes to until the turn runs again`, async () => {
    twoAccounts(100, 10);
    providerAccounts.value = { ...providerAccounts.value, claude: [...(providerAccounts.value[`claude`] ?? []), { id: `acc-3`, email: `third@b.c` }] as never };
    setAccountUsage(`claude`, `acc-3`, {
        groups: [{ id: `plan`, gates: `all`, windows: [{ id: `plan:5h`, periodSeconds: 18_000, utilization: 40, gates: `all` }] }],
        measuredAt: Date.now(),
    });
    const conversation = limitChat();
    jest.spyOn(conversation.turn, `continueOn`).mockResolvedValue(false);
    const press = jest.spyOn(conversation.turn, `continueTurn`).mockImplementation(() => {
        conversation.turn.continuing.value = true;
        return Promise.withResolvers<never>().promise;
    });
    await mountPanel();
    const before = answerPills().map((pill) => pill.textContent?.trim());
    expect(before).toEqual([`Wait for me`, `Send again`, `Move to second`]);

    answerPill(`Move to second`)!.click();
    await settle();

    expect(press).toHaveBeenCalledTimes(1);
    expect(conversation.selection.account.value).toBe(`acc-2`);
    expect(answerPills().map((pill) => pill.textContent?.trim())).toEqual(before);
    expect(waysButton()?.disabled).toBe(true);
});

// The reported bug (2026-12-17): a turn held on a spent Gemini allowance, the composer moved to Claude, offered "Continue
// on" a Claude account, and the one daemon command re-ran it on Gemini with the Claude account pinned, since switchAccount
// keeps the held turn's provider. Across providers the press goes instead, naming Claude and its model, and no row
// promises to keep a session no provider shares.
it(`moves a turn held on another provider by a press naming the pick, and offers no carried session`, async () => {
    twoAccounts(100, 10);
    const conversation = limitChat();
    conversation.registered.value = true;
    conversation.session.value = { id: `s-g`, provider: `gemini`, account: undefined, harness: `native` };
    ended({ reason: `limit`, resetsAt: inSeconds(3_600_000), held: { ran: true } });
    const moved = jest.spyOn(conversation.turn, `continueOn`);
    const resume = jest.spyOn(conversation.turn, `continueTurn`).mockResolvedValue(undefined);
    await mountPanel();

    await openWays();
    expect(button(`Continue on second, keeping`)).toBeUndefined();
    button(`Continue on second`)?.click();
    await settle();

    expect(await moved.mock.results[0]?.value).toBe(true);
    expect(conversation.selection.turnSettings()).toMatchObject({ agent: `claude` });
    expect(resume.mock.calls).toEqual([[{ carry: false }, pressedOn({ ran: true }), `acc-2`]]);
});

it(`offers the other account by name on a spent allowance, and re-runs the held turn on it`, async () => {
    twoAccounts(99, 10);
    const conversation = limitChat();
    const resume = jest.spyOn(conversation.turn, `continueTurn`).mockResolvedValue(undefined);
    await mountPanel();

    await openWays();
    const offer = button(`Continue on`);
    expect(offer?.textContent).toContain(`Continue on second`);

    offer?.click();
    await settle();

    // Named by the press; the chat stands on it once the turn opens there.
    expect(resume.mock.calls).toEqual([[{ carry: false }, pressedOn({ ran: false }), `acc-2`]]);
    expect(conversation.selection.account.value).toBe(`acc-1`);
});

// A sandbox too old for switchAccount can't move the conversation: nothing is offered to move to, not even the pick and
// press an older editor fell back on, and the card says the sandbox needs an update and how.
it(`offers no other account on a sandbox too old to move a conversation, and says it needs an update`, async () => {
    setDaemonRoutes(SANDBOX_ROUTE_NAMES.filter((name) => name !== `agent.switchAccount`));
    twoAccounts(99, 10);
    const conversation = limitChat();
    conversation.registered.value = true;
    const moved = jest.spyOn(conversation.turn, `continueOn`);
    await mountPanel();

    expect(document.querySelector(`[data-outdated]`)?.textContent).toContain(`can't move to another of your accounts`);
    expect(waysButton()).toBeUndefined();
    expect(answerPill(`Move to`)).toBeUndefined();
    expect(moved).not.toHaveBeenCalled();
});

// On a current sandbox the card says nothing about updating.
it(`says nothing about updating on a sandbox that serves switchAccount`, async () => {
    setDaemonRoutes([...SANDBOX_ROUTE_NAMES]);
    twoAccounts(99, 10);
    limitChat();
    await mountPanel();

    expect(document.querySelector(`[data-outdated]`)).toBeNull();
    expect(waysButton()).toEqual(expect.any(Object));
});

// The common case: one subscription, no second pool to move to.
it(`offers no second account when the only other connection is spent too`, async () => {
    // Spent is the contract's one line: 99% would still be room to move to.
    twoAccounts(100, 100);
    limitChat();
    await mountPanel();

    // The wait and the resend are always askable; the move is not, with nowhere to move to.
    expect(answerPills().map((pill) => pill.textContent?.trim())).toEqual([`Wait for me`, `Send again`]);
    expect(button(`Continue on`)).toBeUndefined();
});

// The caret holds press VARIANTS only. An automation behind it would be a second place to arm the same thing, which
// is exactly how the old surfaces drifted into saying different things about one conversation.
it(`keeps the press's variants behind the caret, and every automation on the question`, async () => {
    twoAccounts(99, 10);
    limitChat();
    await mountPanel();

    expect(answerPill(`Move to`)).toEqual(expect.any(Object));
    expect(continueButton()).toEqual(expect.any(Object));
    expect(button(`Continue on`)).toBeUndefined();

    await openWays();

    expect(button(`Continue on`)).toEqual(expect.any(Object));
    // The overlay carries no answers: it is two prices for one press.
    expect([...document.querySelectorAll(`button[role="tab"]`)].length).toBe(answerPills().length);
});

// Anthropic can reopen a spent 5-hour session on demand, once a week, leaving the weekly pool untouched. The offer must
// reflect the provider's own say-so, not a client-side read of the meters.

it(`shows one copy of a checklist restored by failed retries in an older transcript`, async () => {
    const conversation = limitChat();
    const todos = [{ content: `Build the picker`, status: `pending` as const }];
    conversation.transcript.restoreMessages([
        { role: `user`, text: `fix the picker` },
        { role: `assistant`, text: ``, todos },
        { role: `notice`, text: `Claude usage limit reached.` },
        { role: `notice`, text: `Sent again after the allowance ran out.` },
        { role: `assistant`, text: ``, todos },
        { role: `notice`, text: `Claude usage limit reached.` },
    ]);
    await mountPanel();
    expect(document.body.textContent?.match(/Build the picker/g)).toHaveLength(1);
    // Both refusals are kept. Where they are drawn is the notice layout's call (noticeLayout.ts: the column or the turn's
    // receipt), so they are counted on the transcript rather than in the column's text.
    expect(conversation.transcript.messages.value.filter((row) => row.text === `Claude usage limit reached.`)).toHaveLength(2);
    expect(conversation.transcript.messages.value).toHaveLength(6);
});

it(`offers the reset in the row when the provider is granting one, and re-runs the held turn on it`, async () => {
    resetOffer.value = { available: true };
    claimReset.mockResolvedValue({ result: `reset` });
    twoAccounts(99, 10);
    const conversation = limitChat();
    const resume = jest.spyOn(conversation.turn, `continueTurn`).mockResolvedValue(undefined);
    await mountPanel();

    const reset = button(`Reset limit now`);
    expect(reset).toEqual(expect.any(Object));

    reset?.click();
    await settle();

    expect(claimReset).toHaveBeenCalledTimes(1);
    expect(claimReset.mock.calls[0]?.[0]).toBe(`acc-1`);
    expect(resume).toHaveBeenCalledTimes(1);
});

// The claim is a round trip to the provider, and the reader may switch chats while it is out, which unmounts this
// pane (panes are keyed by conversation). The continue used to be the strip's emit after the claim, dropped with the
// strip: the week's one reset spent, and the turn it was claimed for still stopped.
it(`continues the turn it reset for even when the chat was switched away while the claim was out`, async () => {
    resetOffer.value = { available: true };
    let answer: (claim: unknown) => void = () => undefined;
    claimReset.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    twoAccounts(99, 10);
    const conversation = limitChat();
    const resume = jest.spyOn(conversation.turn, `continueTurn`).mockResolvedValue(undefined);
    await mountPanel();

    button(`Reset limit now`)?.click();
    await settle();
    expect(claimReset).toHaveBeenCalledTimes(1);

    const other = draftConversation();
    elsewhere.value = other.conversationId;
    reveal({ verb: `show`, entries: [other], focus: other.conversationId, caret: false });
    await settle();
    expect(button(`Reset limit now`)).toBeUndefined();

    answer({ result: `reset` });
    await settle();
    expect(resume).toHaveBeenCalledTimes(1);
    expect(resume.mock.calls[0]?.[1]).toEqual(pressedOn({ ran: false }));
});

// The answer's write is a round trip too, and what a Move promises (the held turn moved at once) was the control's emit
// once it landed, dropped with the strip when the chat was switched meanwhile: the pill said Move, the turn waited.
it(`moves the held turn on a Move picked just before the chat was switched away`, async () => {
    twoAccounts(100, 10);
    const conversation = limitChat();
    conversation.registered.value = true;
    const moved = jest.spyOn(conversation.turn, `continueOn`).mockResolvedValue(true);
    let saved: () => void = () => undefined;
    setBreakPolicy.mockImplementation(() => new Promise<void>((resolve) => (saved = resolve)));
    await mountPanel();

    answerPill(`Move to`)!.click();
    await settle();
    const other = draftConversation();
    elsewhere.value = other.conversationId;
    reveal({ verb: `show`, entries: [other], focus: other.conversationId, caret: false });
    await settle();
    expect(answerPill(`Move to`)).toBeUndefined();

    saved();
    await settle();
    expect(moved.mock.calls).toEqual([[pressedOn({ ran: false }), `acc-2`, false, undefined]]);
});

it(`offers no reset when the provider is not granting one, whatever the meters say`, async () => {
    resetOffer.value = { available: false, reason: `already_used` };
    twoAccounts(100, 100);
    limitChat();
    await mountPanel();

    expect(button(`Reset limit now`)).toBeUndefined();
    // The question still stands; only the grant that would remove the wall is missing.
    expect(answerPill(`Send again`)).toEqual(expect.any(Object));
});

it(`says why nothing happened when a claim changes nothing, and does not re-run the turn`, async () => {
    resetOffer.value = { available: true };
    // Models limitReset.ts's own rule: an answer about the account retires the offer.
    claimReset.mockImplementation(async () => {
        resetOffer.value = undefined;
        return { result: `already_used` };
    });
    twoAccounts(99, 10);
    const conversation = limitChat();
    const resume = jest.spyOn(conversation.turn, `continueTurn`).mockResolvedValue(undefined);
    await mountPanel();

    button(`Reset limit now`)?.click();
    await settle();

    expect(button(`Reset limit now`)).toBeUndefined();
    expect(document.querySelector(`.chat-pane`)?.textContent).toContain(`already spent`);
    expect(resume).not.toHaveBeenCalled();
});

it(`keeps the press when the claim never landed, since nothing was spent and nothing was proved`, async () => {
    resetOffer.value = { available: true };
    // Survives an error response too: limitReset.ts keeps the offer when the claim got no real answer.
    claimReset.mockResolvedValue({ result: `error`, detail: `The provider answered 503.` });
    twoAccounts(99, 10);
    limitChat();
    await mountPanel();

    button(`Reset limit now`)?.click();
    await settle();

    expect(button(`Reset limit now`)).toEqual(expect.any(Object));
    expect(document.querySelector(`.chat-pane`)?.textContent).toContain(`503`);
});

// Keeping the session re-reads the whole context on the new account's allowance; a fresh one pays only the hand-off.
it(`offers the other account twice when the session is worth carrying, each with its price, and carries on request`, async () => {
    twoAccounts(99, 10);
    const conversation = limitChat();
    ended({
        reason: `limit`,
        resetsAt: inSeconds(3_600_000),
        held: { ran: true, contextTokens: 85_000, handoffTokens: 6_000 },
    });
    const resume = jest.spyOn(conversation.turn, `continueTurn`).mockResolvedValue(undefined);
    await mountPanel();

    await openWays();
    const rows = [...document.querySelectorAll<HTMLButtonElement>(`button`)].filter((element) => element.textContent?.includes(`Continue on second`));
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain(`keeping this session`);
    expect(rows[0]?.textContent).toContain(`85K`);
    expect(rows[1]?.textContent).toContain(`in a fresh session`);
    expect(rows[1]?.textContent).toContain(`6K`);

    rows[0]?.click();
    await settle();
    // On the pick-up the strip shows, which a reloaded window has only from the card.
    expect(resume).toHaveBeenCalledWith({ carry: true }, pressedOn(expect.objectContaining({ ran: true })), `acc-2`);
});

it(`offers only the fresh session when nothing ran`, async () => {
    twoAccounts(99, 10);
    const conversation = limitChat();
    ended({ reason: `limit`, resetsAt: inSeconds(3_600_000), held: { ran: false, handoffTokens: 6_000 } });
    const resume = jest.spyOn(conversation.turn, `continueTurn`).mockResolvedValue(undefined);
    await mountPanel();

    await openWays();
    const rows = [...document.querySelectorAll<HTMLButtonElement>(`button`)].filter((element) => element.textContent?.includes(`Continue on second`));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).not.toContain(`keeping this session`);
    rows[0]?.click();
    await settle();
    expect(resume).toHaveBeenCalledWith({ carry: false }, pressedOn({ ran: false, handoffTokens: 6_000 }), `acc-2`);
});

// A move the owner's policy already booked fires on the next pass, so it names its destination rather than an hour —
// and says so even on `wait`, because it is a fact about the turn, not a plan for it.
it(`reports a booked move by name instead of a countdown`, async () => {
    twoAccounts(99, 10);
    const conversation = limitChat();
    ended({
        reason: `limit`,
        resetsAt: inSeconds(3_600_000),
        held: { ran: true, contextTokens: 85_000, moving: `acc-2` },
    });
    await mountPanel();

    // On every answer's hover, since it is a fact about the turn rather than about the answer.
    expect(answerHint(`Wait for me`)).toContain(`Moving to second now`);
    expect(composerText()).not.toContain(`Goes by itself`);
});

// A person is truly needed (accessWall.ts): the provider refused the conversation's account outright and no other account
// of it can serve. The fix is the card's one bright press, and trying the account again is a quiet one, since the daemon
// only re-tests its access and holds the message again. THE FAILURE THIS PREVENTS: a bright Continue sent the message
// back into the same refusal (2026-10-28).
describe(`a conversation no account of its provider can serve`, () => {
    const SEAT_OFF = `Your organization has disabled Claude subscription access for Claude Code`;
    const refusedChat = (accounts: readonly OauthAccount[]): Conversation => {
        providerAccounts.value = { ...providerAccounts.value, claude: accounts };
        agentEntry.value = rosterEntry({ failureCode: `claude-not-entitled`, failure: SEAT_OFF });
        const conversation = useChat().active.value;
        conversation.transcript.restoreMessages([{ role: `user`, text: `investigate the 502s` }]);
        conversation.selection.apply({ kind: `set`, picks: { account: `acc-1` } });
        return conversation;
    };
    const work: OauthAccount = { id: `acc-1`, email: `ada@work.example`, label: `Work`, seatRefusal: SEAT_OFF, connectedAt: 1 };
    const link = (label: string): HTMLAnchorElement | undefined =>
        [...document.querySelectorAll<HTMLAnchorElement>(`a`)].find((element) => element.textContent?.trim().startsWith(label));

    it(`makes connecting another account the bright press, and the re-test of this one a quiet press`, async () => {
        const conversation = refusedChat([work]);
        const carry = jest.spyOn(conversation.turn, `continueTurn`).mockResolvedValue(undefined);
        await mountPanel();

        const card = document.querySelector(`[data-access-wall]`);
        expect(card?.textContent).toContain(`Work can't run this conversation: its plan or organization does not allow Claude, and no other Claude account here can take it.`);
        expect(continueButton()).toBeUndefined();
        const connect = link(`Connect another Claude account`);
        expect(connect?.getAttribute(`href`)).toContain(`/s/sandbox-1/settings/models?open=claude`);
        expect(connect?.classList.contains(`p-button-secondary`)).toBe(false);
        const retry = button(`Try Work again`)!;
        expect(retry.classList.contains(`p-button-text`)).toBe(true);

        retry.click();
        await settle();
        expect(carry).toHaveBeenCalledTimes(1);
    });

    // Where another account can serve, the sandbox moves the conversation by itself on the next press: nothing to fix.
    it(`stands down where another account of the provider can serve`, async () => {
        refusedChat([work, { id: `acc-2`, email: `radarsu@gmail.com`, label: `radarsu@gmail.com`, connectedAt: 2 }]);
        await mountPanel();

        expect(document.querySelector(`[data-access-wall]`)).toBeNull();
        expect(button(`Try Work again`)).toBeUndefined();
    });

    // A person who picked another account in the composer has found the way on already.
    it(`stands down once the conversation is pointed at an account that can serve`, async () => {
        const conversation = refusedChat([work, { id: `acc-2`, email: `x@y.z`, label: `Home`, seatRefusal: SEAT_OFF, connectedAt: 2 }]);
        await mountPanel();
        expect(document.querySelector(`[data-access-wall]`)).not.toBeNull();

        providerAccounts.value = { ...providerAccounts.value, claude: [work, { id: `acc-2`, email: `x@y.z`, label: `Home`, connectedAt: 2 }] };
        conversation.selection.apply({ kind: `set`, picks: { account: `acc-2` } });
        await settle();
        expect(document.querySelector(`[data-access-wall]`)).toBeNull();
    });
});

// A turn that reached its own ceiling or ended incomplete is held for a press alone: no answer to the stop's question
// would ever send it, so the question is not asked, the line says the press is the way on, and the press is there.
it(`asks no question of a stop held for a press alone, and offers the press`, async () => {
    const conversation = stoppedChat();
    ended({ reason: `stopped`, held: { ran: true, pressOnly: true } });
    const carry = jest.spyOn(conversation.turn, `continueTurn`).mockResolvedValue(undefined);
    await mountPanel();

    expect(answerPills()).toEqual([]);
    expect(composerText()).toContain(`Turn stopped short · work kept · only Continue carries it on`);
    expect(composerText()).not.toContain(`Goes by itself`);
    expect(continueButton()?.disabled).toBe(false);
    continueButton()!.click();
    await settle();
    expect(carry).toHaveBeenCalledTimes(1);
});

/* THE SAME SPENT ALLOWANCE WITH NO KNOWN RESET (Cursor, Grok and Devin publish none) used to get three answers: a greyed
   Continue under "awaiting reset" here, Send again on the board card, and Send anyway for typed words. The strip's press
   now goes, a quiet Try now that names the reading (pressWay.ts); the bare Enter keeps its stricter offer. */
describe(`a press on an account whose reading says it cannot serve`, () => {
    const spentNoReset = (): void => {
        providerAccounts.value = { ...providerAccounts.value, claude: [{ id: `acc-1`, label: `Claude`, email: `a@b.c`, connectedAt: 1 }] };
        providerRefusals.value = { claude: [{ at: Date.now(), kind: `limit`, message: `usage limit reached`, account: `acc-1` }] };
    };
    const signedOut = (): void => {
        providerAccounts.value = { ...providerAccounts.value, claude: [{ id: `acc-1`, label: `Claude`, email: `a@b.c`, connectedAt: 1, needsReauth: true }] };
    };

    it.each([
        [`spent with no reset`, spentNoReset, { reason: `limit`, held: { ran: true } }],
        [`spent with no reset, the turn not held`, spentNoReset, { reason: `limit` }],
        [`spent with no reset, a stopped turn`, spentNoReset, { reason: `stopped`, held: { ran: true } }],
        [`signed out`, signedOut, { reason: `stopped`, held: { ran: true } }],
    ] as const)(`tries the account now when it reads %s, quietly, and only from the strip`, async (_name, reading, ending) => {
        reading();
        const conversation = stoppedChat();
        ended(ending);
        const carry = jest.spyOn(conversation.turn, `continueTurn`).mockResolvedValue(undefined);
        await mountPanel();

        const tryNow = button(`Try now`);
        expect(tryNow?.disabled).toBe(false);
        expect(tryNow?.classList.contains(`p-button-text`)).toBe(true);
        expect(continueButton()).toBeUndefined();
        expect(composerText()).not.toContain(`Enter to continue`);
        composer().dispatchEvent(new KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true }));
        await settle();
        expect(carry).not.toHaveBeenCalled();

        tryNow!.click();
        await settle();
        expect(carry).toHaveBeenCalledTimes(1);
    });

    // The one rest the press keeps: right after a refusal where nothing ran, pressing again is refused the same way.
    it(`rests a minute after a refusal where nothing ran, and says so`, async () => {
        spentNoReset();
        const conversation = stoppedChat();
        ended({ reason: `limit`, held: { ran: false } }, Date.now() + 60_000);
        await mountPanel();

        expect(button(`Try now`)?.disabled).toBe(true);
    });
});

/* THE CARD IS THE WORD ON WHAT A PRESS DOES (AgentSummary.chat), whatever this window read before. */
describe(`a strip read off the board's card`, () => {
    const RESET = Math.floor(Date.now() / 1_000) + 8 * 3_600;
    const spent = { reason: `limit`, resetsAt: RESET, held: { ran: true } } as const satisfies TurnEnding;

    // 2026-11-01, true-pine-bgzz: the card in Finished, the composer still saying "Limit reached, work kept".
    it(`says nothing where the card says nothing is to press, whatever this window read of the record`, async () => {
        const conversation = stoppedChat();
        conversation.recordedEnding.value = { reason: `limit`, readyAt: RESET * 1_000, held: { ran: true } };
        agentEntry.value = rosterEntry({ status: `idle`, chat: chatStateOf({ status: `idle`, ending: spent, continues: { id: `r1` } }) });
        await mountPanel();

        expect(composerText()).not.toContain(`Limit reached`);
        expect(continueButton()).toBeUndefined();
        expect(button(`Try now`)).toBeUndefined();
    });

    // A window reloaded after the refusal never saw its frame: the card's held turn is the strip, from a sandbox that
    // states its chat and from one older than that, and the press goes on from it.
    it.each([
        [`the chat`, { chat: chatStateOf({ status: `error`, ending: spent, continues: { id: `r7` } }) }, `r7`],
        [`the press alone`, { press: { kind: `continue`, ending: spent } }, undefined],
    ] as const)(`offers a reloaded window the held turn of a card that states %s, and goes on from it`, async (_name, stated, offer) => {
        const conversation = stoppedChat();
        agentEntry.value = rosterEntry({ failureCode: `rate_limit`, limitResetsAt: RESET, limitHeld: true, ...stated });
        const carry = jest.spyOn(conversation.turn, `continueTurn`).mockResolvedValue(undefined);
        await mountPanel();

        expect(composerText()).toContain(`Limit reached · work kept · back`);
        expect(continueButton()?.disabled).toBe(false);
        continueButton()!.click();
        await settle();
        expect(carry).toHaveBeenCalledWith({}, { pickUp: { reason: `limit`, readyAt: RESET * 1_000, held: { ran: true } }, offer });
    });
});
