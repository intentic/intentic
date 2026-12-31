// What one press of Send does over a real conversation whose turn is caught at its doors: which door it goes through,
// with what, and whether the box is spent. Which meaning a state has is composerIntent.test.ts's.
import "@intentic/testing/dom";
import { STATE_DIR } from "@intentic/constants";
import { resetSandboxScope } from "@intentic/extension-api";
import { computed, nextTick, reactive, ref, shallowRef } from "vue";
import type { AgentStatus } from "@intentic/sandbox-contract/schemas/agents";
import type { AccountUsage } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { AgentHarness, AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { loopsOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { NO_ATTENTION } from "../../../../../models/agent-status/agentStatus-lanes";
import type { AgentStanding } from "../../../../../models/agent-status/agentStatus-standing";
import { advertisedLoops } from "../../../../../models/providers/offeredLoops";
import { setDaemonRoutes } from "../../../../../client/sandbox/useDaemonRoutes";
import { noteHarnessAccountsRead } from "../../../../../models/providers/computer/computerHarnesses";
import { endpointsLoaded, nativeReady, perProvider } from "../../../../../models/providers/providerCatalog";
import { accountsLoaded, providerAccounts, translatorAccounts, providerRefusals } from "../../../../../models/providers/providerAccounts";
import { inputHistoryFor } from "../../../drafts/inputHistory";
import { openQuestion, releaseQuestion } from "../../../drafts/questionAnswer";
import { type PendingAttachment, stagedFiles } from "../../../drafts/useChatAttachments";
import { Conversation } from "../../../../../models/conversations/session/conversation";
import type { OpeningRead } from "../../../../../models/conversations/session/unsent/takeBack";
import type { ChatMessage } from "../../../../../models/conversations/transcript/transcript";
import { conversationView } from "../../../../../models/conversations/panel/useChat-view";
import { inSetup } from "../../../../../testing/inSetup";
import { runningTurn } from "../../../../../testing/runningTurn";
import { sandboxIs } from "../../../../../testing/sandboxAnswering";
import { awayAt } from "../../../../../client/sandbox/wake/sandboxAway";
import type { SendIntent } from "../../../composer/composerIntent";
import { useDockAnswer } from "../../dock/dockAnswer";
import { createDock, type DockAlong, type DockEntry } from "../../../dock/dockSeats";
import { useComposerSend } from "../composerSend";
import { useSendCaret, useSendsNow } from "../sendCaret";

const CHIP: PendingAttachment = { id: `u1`, name: `shot.png`, path: `${STATE_DIR}/a/shot.png`, status: `done`, progress: 100 };
const SENT_CHIP = { name: CHIP.name, path: CHIP.path };
/** Answers given over the box, which the next message takes along. */
const ALONG: DockAlong = { hint: `With your answers`, uploading: false, store: undefined, carry: (text) => ({ text, files: [] }) };
const HOUR = 3_600_000;
const secondsAhead = (seconds: number): number => Math.floor(Date.now() / 1_000) + seconds;

const allowance = (utilization: number, resetsAt?: number): AccountUsage => ({
    measuredAt: Date.now(),
    groups: [{ id: `plan`, gates: `all`, windows: [{ id: `plan:5h`, periodSeconds: 18_000, gates: `all`, utilization, ...(resetsAt === undefined ? {} : { resetsAt }) }] }],
});
const claudeIs = (state: object): void => {
    providerAccounts.value = { ...providerAccounts.value, claude: [{ id: `a1`, label: `Claude`, connectedAt: 1, ...state }] };
};

type Card = AgentStanding & { readonly run?: string; readonly updatedAt?: number };
const cardOf = (status: AgentStatus): Card => ({ status, attention: NO_ATTENTION, run: `r-elsewhere`, updatedAt: 2_000 });

const none = computed(() => undefined);
let unmount: (() => void) | undefined;
// A pane's composer on one connected Claude account, spent until `spentReopensAt` when given one.
const composerOf = (spentReopensAt?: number, line?: Pick<DockEntry, `reply` | `along`>) => {
    claudeIs(spentReopensAt === undefined ? {} : { usage: allowance(100, spentReopensAt) });
    const chat = new Conversation(`c1`);
    const card = shallowRef<Card>();
    const steers = ref<boolean>();
    // The chat on screen, which the reader may move the pane off.
    const shown = shallowRef(chat);
    const live = conversationView(computed(() => shown.value), () => card.value, () => Promise.resolve());
    const view = { ...live, steerable: computed(() => steers.value ?? live.steerable.value) };
    // Every door of the turn a press can go through; what each does is its own suite's.
    const doors = {
        say: jest.spyOn(chat.turn, `say`).mockResolvedValue(undefined),
        schedule: jest.spyOn(chat.turn, `schedule`).mockResolvedValue(undefined),
        continueTurn: jest.spyOn(chat.turn, `continueTurn`).mockResolvedValue(undefined),
        scheduleContinue: jest.spyOn(chat.turn, `scheduleContinue`).mockResolvedValue(true),
        resume: jest.spyOn(chat.turn, `resume`).mockResolvedValue(undefined),
        reply: jest.spyOn(chat.requests, `reply`).mockResolvedValue(true),
        submitEdit: jest.spyOn(chat.transcript, `submitEdit`).mockResolvedValue(true),
        armLimitResend: jest.fn((_chat: Conversation) => Promise.resolve()),
    };
    const told = jest.spyOn(chat.selection.teller, `tell`).mockImplementation(() => undefined);
    const host = {
        view,
        voiceAgent: ref(false),
        editorContext: { include: ref(true), forSend: () => undefined },
        runThrough: { armed: computed(() => false), clearFailures: jest.fn(), claimSend: jest.fn(() => false) },
        route: {
            beforeSend: jest.fn<(chat: Conversation, text: string, editorContext: boolean) => OpeningRead | undefined>(() => undefined),
            reads: jest.fn(() => false),
        },
        history: shallowRef(inputHistoryFor(`sb-send`)),
        away: computed(() => awayAt(shown.value.box.value)),
        canDrive: ref(true),
        mobile: ref(false),
        words: computed(() => ({ provider: `Claude`, editDropped: 0 })),
        pin: jest.fn(),
        refocus: jest.fn(),
        nudgeConnect: jest.fn(),
        armLimitResend: doors.armLimitResend,
        limitArmed: ref(false),
        laterOffered: ref(true),
        titleOf: (id: string): string | undefined => (id === `brave-otter` ? `Fix the login bug` : undefined),
    };
    // The line over the box, which a chat with one has a dock for.
    const { result: send, stop } = inSetup(() => {
        const dock = createDock(() => shown.value.conversationId);
        dock.stand(() => (line === undefined ? undefined : { seat: `asked`, tone: `ask`, about: [`r1`], icon: `comments`, label: `Drop the column?`, ...line }));
        return useComposerSend({ ...host, dockAnswer: useDockAnswer({ view, dock, asks: { selected: none }, taken: () => host.voiceAgent.value }) });
    });
    unmount = stop;
    /** The doors gone through since the last asking, each with what it was handed. */
    const went = (): Record<string, unknown[][]> => {
        const calls = Object.entries(doors).filter(([, door]) => door.mock.calls.length > 0).map(([name, door]) => [name, [...door.mock.calls]]);
        Object.values(doors).forEach((door) => door.mockClear());
        return Object.fromEntries(calls);
    };
    const box = (): unknown[] => [chat.draft.value, stagedFiles(chat.attachments.value)];
    const editing = (): void => {
        chat.transcript.adopt([{ id: 1, role: `user`, text: `original`, rewindIndex: 0 }, { id: 2, role: `assistant`, text: `answer` }]);
        chat.transcript.beginEdit(chat.transcript.messages.value[0]!);
    };
    return { chat, shown, view, card, steers, host, doors, told, send, went, box, editing };
};

afterEach(() => {
    unmount?.();
    unmount = undefined;
    inputHistoryFor(`sb-send`).reset();
    advertisedLoops.value = undefined;
    sandboxIs(`idle`);
    resetSandboxScope();
});

describe(`a message`, () => {
    it(`goes with its chips, and the box is spent: cleared, recalled, followed, refocused`, async () => {
        const { chat, host, send, went, box } = composerOf();
        chat.draft.value = `  fix the header `;
        chat.attachments.value = [CHIP];
        send.submit();
        expect(went()).toEqual({ say: [[`fix the header`, [SENT_CHIP], undefined]] });
        expect(box()).toEqual([``, []]);
        expect(host.history.value.previous(``)).toBe(`fix the header`);
        await nextTick();
        expect([host.editorContext.include.value, host.pin.mock.calls.length, host.refocus.mock.calls.length]).toEqual([false, 1, 1]);
    });

    it(`waits for a routed chat's one reading, and a stop meanwhile gives the words back and sends nothing`, async () => {
        const { chat, view, host, send, went, box } = composerOf();
        const reading = () => {
            const { promise, resolve } = Promise.withResolvers<void>();
            const drop = jest.fn();
            host.route.beforeSend.mockReturnValueOnce({ done: promise, drop });
            chat.draft.value = `the totals are off`;
            chat.attachments.value = [CHIP];
            send.submit();
            expect([went(), ...box()]).toEqual([{}, ``, []]);
            return { resolve, drop };
        };
        const stopped = reading();
        expect(view.turnStoppable.value).toBe(true);
        view.stop();
        stopped.resolve();
        await Promise.resolve();
        expect(stopped.drop).toHaveBeenCalledTimes(1);
        expect(went()).toEqual({});
        expect(box()).toEqual([`the totals are off`, [SENT_CHIP]]);
        expect(view.turnStoppable.value).toBe(false);

        reading().resolve();
        await Promise.resolve();
        expect(went()).toEqual({ say: [[`the totals are off`, [SENT_CHIP], undefined]] });
    });

    // A key or the voice pause can reach the composer where no box is drawn.
    it(`stays in the box where it cannot go: a reader who cannot drive, a claimed press, no model`, () => {
        const { chat, host, send, went, box } = composerOf();
        chat.draft.value = `ship it`;
        const pressesNothing = (): void => {
            send.submit();
            expect([went(), ...box()]).toEqual([{}, `ship it`, []]);
        };
        host.canDrive.value = false;
        pressesNothing();
        host.canDrive.value = true;
        host.runThrough.claimSend.mockReturnValueOnce(true);
        pressesNothing();
        // Accounts nobody has read yet are no evidence of a missing one; read and found empty, they are.
        providerAccounts.value = { ...providerAccounts.value, claude: [] };
        expect(send.canSend.value).toBe(true);
        accountsLoaded.value = true;
        endpointsLoaded.value = true;
        expect(send.canSend.value).toBe(false);
        pressesNothing();
        expect(host.nudgeConnect).toHaveBeenCalledTimes(1);
    });

    it(`is placed as the agent's when the voice is armed, once each time, and kept when the place is refused`, async () => {
        const { chat, host, send, went, box } = composerOf();
        const place = jest.spyOn(chat.transcript, `placeAsAgent`).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        host.voiceAgent.value = true;
        chat.draft.value = `I checked the tests.`;
        send.submit();
        await nextTick();
        expect([...box(), host.voiceAgent.value]).toEqual([`I checked the tests.`, [], true]);
        send.submit();
        await nextTick();
        expect(place).toHaveBeenCalledTimes(2);
        expect([...box(), host.voiceAgent.value]).toEqual([``, [], false]);
        // Words typed while the place was out are not cleared with the ones placed.
        place.mockImplementationOnce(async () => {
            chat.draft.value = `next thought`;
            return true;
        });
        host.voiceAgent.value = true;
        chat.draft.value = `Done.`;
        send.submit();
        await nextTick();
        expect(box()).toEqual([`next thought`, []]);
        expect(went()).toEqual({});
    });
});

// The board's card says a turn runs in this chat that this window follows no stream of: another window's, a wake, the
// resume pass. Read as idle over it (2026-10-28, snug-condor-4nbi), the person's words went twice.
describe(`a turn only the card says runs`, () => {
    it.each<[AgentStatus, SendIntent, boolean]>([
        [`running`, `steer`, false],
        // A resume runs nothing until its re-run starts: words wait behind it, and a Stop would find no run to end.
        [`resuming`, `queue`, true],
        // Over from a Stop or a dismissal made anywhere: the next words are the next turn's.
        ...([`stopping`, `dismissing`, `idle`, `stopped`, `error`, `landing`, `landed`] as const).map((status): [AgentStatus, SendIntent, boolean] => [status, `idle`, true]),
    ])(`reads %s as %s, Send in the slot: %s`, (status, intent, sendShown) => {
        const { card, steers, send } = composerOf();
        steers.value = true;
        card.value = cardOf(status);
        expect([send.intent.value, send.sendShown.value]).toEqual([intent, sendShown]);
    });

    it(`takes words through the one send path, and never outranks a turn this window follows`, () => {
        const { chat, card, steers, send, went } = composerOf();
        card.value = cardOf(`running`);
        steers.value = false;
        expect(send.intent.value).toBe(`queue`);
        chat.draft.value = `and the footer`;
        expect(send.sendShown.value).toBe(true);
        send.submit();
        expect(went()).toEqual({ say: [[`and the footer`, [], undefined]] });

        steers.value = true;
        runningTurn(chat.turn);
        card.value = cardOf(`idle`);
        expect(send.intent.value).toBe(`steer`);
    });
});

describe(`a time or an agent the reader picked`, () => {
    it.each([
        [`a time, even mid-turn`, { kind: `at`, at: Date.now() + 3 * HOUR }, (at: number) => ({ sendAt: at })],
        [`another agent's land`, { kind: `after`, conversationId: `brave-otter` }, () => ({ sendAfter: `brave-otter` })],
    ] as const)(`books the message for %s, and is spent by it`, (_name, pick, booking) => {
        const { chat, send, went, box } = composerOf();
        runningTurn(chat.turn);
        chat.sendLater.value = pick;
        chat.draft.value = `tag the release`;
        expect(send.scheduledLabel.value).toMatch(pick.kind === `at` ? /^(?:\S+ )?\d{2}:\d{2}$/u : /^Fix the login bug$/u);
        send.submit();
        expect(went()).toEqual({ schedule: [[`tag the release`, booking(pick.kind === `at` ? pick.at : 0), [], undefined]] });
        expect([...box(), chat.sendLater.value]).toEqual([``, [], undefined]);
    });

    // Picked in the menu, a spent allowance's reopen is the wait the solid press books, its answer to a reset named too
    // early included.
    it(`books a picked reopen as the reopen it is`, () => {
        const { chat, send, went } = composerOf();
        const reopens = Math.ceil(Date.now() / 60_000) * 60_000 + HOUR;
        chat.sendLater.value = { kind: `at`, at: reopens + 60_000, reopen: true };
        chat.draft.value = `ship it`;
        send.submit();
        expect(went()).toEqual({ armLimitResend: [[chat]], schedule: [[`ship it`, { sendAt: reopens, sendAtReopen: true }, [], undefined]] });
    });

    // Taken back from the queue, words keep the time somebody picked, and every press on the row booked them again.
    it(`goes now from the caret's menu, but on a spent account, whose press would only wait for the reopen`, () => {
        const caretOf = ({ chat, view, send }: ReturnType<typeof composerOf>) => {
            chat.sendLater.value = { kind: `at`, at: Date.now() + 3 * HOUR };
            chat.draft.value = `ship it`;
            const { result, stop } = inSetup(() =>
                ({ ...useSendCaret({ ...send, conversation: () => chat, open: ref(true), shown: ref(true), staged: view.staged }), sendsNow: useSendsNow({ ...send, staged: view.staged }) }),
            );
            stop();
            return result;
        };
        const open = composerOf();
        const caret = caretOf(open);
        expect(caret.sendsNow.value).toBe(true);
        caret.sendNow();
        expect(open.went()).toEqual({ say: [[`ship it`, [], undefined]] });
        expect([caret.sendsNow.value, open.chat.sendLater.value]).toEqual([false, undefined]);

        unmount?.();
        expect(caretOf(composerOf(secondsAhead(3_600))).sendsNow.value).toBe(false);
    });

    it(`is an ordinary send where this composer cannot book one`, () => {
        const { chat, host, send, went } = composerOf();
        host.laterOffered.value = false;
        chat.sendLater.value = { kind: `after`, conversationId: `brave-otter` };
        chat.draft.value = `now please`;
        send.submit();
        expect(Object.keys(went())).toEqual([`say`]);
    });

    // The greyed Send reads as the picked time, so an empty Enter continuing the turn now, or at a reopen, did the
    // opposite of what the press beside it said. The strip's own Continue is the way on.
    it(`leaves a stopped turn alone on an empty Enter`, () => {
        const { chat, send, went } = composerOf();
        chat.recordedEnding.value = { reason: `stopped`, held: { ran: true } };
        chat.sendLater.value = { kind: `at`, at: Date.now() + 3 * HOUR };
        expect([send.canSend.value, send.continueKeyHint.value, send.pickUpPressable.value]).toEqual([false, undefined, true]);
        send.submit();
        expect(went()).toEqual({});
    });

    it(`books past a blocked account, which only an immediate turn would meet`, () => {
        const { chat, send, went } = composerOf();
        claudeIs({ needsReauth: true });
        chat.draft.value = `send after I reconnect`;
        chat.sendLater.value = { kind: `at`, at: Date.now() + HOUR };
        send.submit();
        expect(Object.keys(went())).toEqual([`schedule`]);
    });
});

describe(`a spent account with a reopen ahead`, () => {
    const booking = (reopens: number) => ({ sendAt: reopens * 1_000, sendAtReopen: true });

    // The limit answer is set too, for a reopen the provider named too early.
    it(`books the words for the reopen, or sends them now on request, naming the account so the daemon tries it`, () => {
        // Half a minute short of the half hour, so the label's round-up lands on 30 whichever way the seconds fell.
        const reopens = secondsAhead(1_770);
        const { chat, told, send, went, box } = composerOf(reopens);
        chat.draft.value = `ship it`;
        expect(send.scheduledLabel.value).toBe(`30m`);
        send.submit();
        expect(went()).toEqual({ armLimitResend: [[chat]], schedule: [[`ship it`, booking(reopens), [], undefined]] });
        expect(box()).toEqual([``, []]);
        expect(told).not.toHaveBeenCalled();

        chat.draft.value = `ship it`;
        send.submit({ now: true });
        expect(went()).toEqual({ say: [[`ship it`, [], undefined]] });
        expect(told).toHaveBeenCalledWith(`a1`);
        expect(chat.selection.state.value).toMatchObject({ pickedAccount: `a1` });
    });

    it(`is a plain send once the named reset has passed: the reading is stale, not the account`, () => {
        const { chat, send, went } = composerOf(secondsAhead(-60));
        chat.draft.value = `ship it`;
        expect(send.scheduledLabel.value).toBeUndefined();
        send.submit();
        expect(Object.keys(went())).toEqual([`say`]);
    });

    // The button reads as a time, and the bare press does what it says (2026-10-12).
    it(`sets a held limit turn to go again at the reopen on an empty press, and has nothing to do once set`, () => {
        const { chat, host, send, went } = composerOf(secondsAhead(1_770));
        chat.recordedEnding.value = { reason: `limit`, readyAt: Date.now() + 60_000, held: { ran: true } };
        expect(send.continueKeyHint.value).toBe(`Enter to send again in 30m`);
        send.submit();
        expect(went()).toEqual({ armLimitResend: [[chat]] });
        host.limitArmed.value = true;
        expect([send.canSend.value, send.continueKeyHint.value]).toEqual([false, undefined]);
    });

    // A continuation, never the word "Continue" as the reader's message (2026-10-18); a caller that just made room (a
    // reset claimed, an account switched) goes ahead of a reading that still says spent.
    it(`books a stopped turn's continuation on an empty press, or continues now where room was just made`, () => {
        const reopens = secondsAhead(1_770);
        const { chat, send, went } = composerOf(reopens);
        chat.recordedEnding.value = { reason: `stopped`, held: { ran: true } };
        send.submit();
        expect(went()).toEqual({ armLimitResend: [[chat]], scheduleContinue: [[booking(reopens)]] });
        send.submit({ now: true });
        expect(Object.keys(went())).toEqual([`continueTurn`]);
    });

    // A watch fired after the limit refused the turn: its report waits with the held turn, so it must not take the strip's
    // place nor give a bare press a queue it cannot send.
    it(`keeps the limit strip and its bare press over a watch's report, and steps aside for a person's words`, () => {
        const { chat, send, went } = composerOf(secondsAhead(1_770));
        chat.recordedEnding.value = { reason: `limit`, readyAt: Date.now() + 60_000, held: { ran: true } };
        const report = { id: `w1`, text: `Watch fired`, voice: `sandbox`, queuedAt: 1, revision: 1 } as const;
        chat.queue.hear({ items: [report], revision: 1 });
        expect(send.continueStrip.value).toBe(true);
        send.submit();
        expect(went()).toEqual({ armLimitResend: [[chat]] });

        chat.queue.hear({ items: [report, { id: `m1`, text: `and the docs`, voice: `person`, queuedAt: 2, revision: 1 }], revision: 2 });
        expect(send.continueStrip.value).toBe(false);
    });

    // An edit used to be refused outright, the draft stuck behind "Edit waits for allowance" (2026-12-07). Its rewind is
    // spent at the press; only the replacement waits.
    it(`books an armed edit for the reset or a picked time, and sends it now on request`, () => {
        const at = secondsAhead(3_600);
        const { chat, send, went, editing } = composerOf(at);
        const press = (options?: { now: boolean }): unknown => {
            editing();
            chat.draft.value = `replacement`;
            send.submit(options);
            return went();
        };
        expect(press()).toEqual({ armLimitResend: [[chat]], submitEdit: [[`replacement`, [], undefined, booking(at)]] });
        chat.sendLater.value = { kind: `at`, at: at * 1_000 + 60_000 };
        expect(press()).toEqual({ submitEdit: [[`replacement`, [], undefined, { sendAt: at * 1_000 + 60_000 }]] });
        expect(chat.sendLater.value).toBeUndefined();
        expect(press({ now: true })).toEqual({ submitEdit: [[`replacement`, [], undefined, undefined]] });
        expect(chat.selection.state.value).toMatchObject({ pickedAccount: `a1` });
    });
});

// Booked as a whole by a sandbox older than per-message bookings (where an ordinary send lets it all go, and says so
// first), or message by message, where each keeps its time through one (2026-10-06).
it.each([
    [`as a whole`, {}, true],
    [`message by message`, { until: Date.now() + 60_000 }, false],
])(`never lets messages booked %s go on an empty press, and promises on Send what it takes along`, (_name, own, goesToo) => {
    const { chat, send, went } = composerOf();
    chat.queue.hear({
        items: [{ id: `m1`, text: `ship it`, voice: `person`, queuedAt: 1, revision: 1, ...own }],
        revision: 1, paused: `scheduled`, until: Date.now() + 60_000,
    });
    expect(send.canSend.value).toBe(false);
    send.submit();
    expect(went()).toEqual({});
    chat.draft.value = `and the docs`;
    expect(send.sendHint.value).toEqual(goesToo ? { title: `Send`, note: `What is scheduled in this chat goes now too.` } : undefined);
});

it(`continues a stopped turn when nothing is typed, leaving the recall ring alone`, () => {
    const { chat, host, send, went } = composerOf();
    chat.recordedEnding.value = { reason: `stopped` };
    const recalled = jest.spyOn(host.history.value, `record`);
    send.submit();
    expect(Object.keys(went())).toEqual([`continueTurn`]);
    expect(recalled).not.toHaveBeenCalled();
    host.canDrive.value = false;
    send.continueTurn();
    expect(went()).toEqual({});
});

const asking = (row: Partial<ChatMessage>) => {
    const composer = composerOf();
    composer.chat.transcript.adopt([{ id: 1, role: `user`, text: `plan it` }, { id: 2, role: `assistant`, text: ``, ...row }]);
    return composer;
};

// Typed replies like "Proceed…" read as approval to the person and as a rejection to the turn, which then sat 16 minutes
// in plan mode: Approve takes the notes with it, and Send keeps planning.
describe(`a plan waiting on an answer`, () => {
    const NOTES = `use the v2 endpoint\n@${CHIP.path}`;
    const plan = () => {
        const composer = asking({ plan: { requestId: `d1`, text: `# Ship the importer`, status: `pending` } });
        composer.chat.draft.value = `use the v2 endpoint`;
        composer.chat.attachments.value = [CHIP];
        return composer;
    };

    it.each([
        [`Send`, false, (send: ReturnType<typeof useComposerSend>) => send.submit()],
        [`Keep planning`, false, (send: ReturnType<typeof useComposerSend>) => send.keepPlanning()],
        [`Approve`, true, (send: ReturnType<typeof useComposerSend>) => send.approvePlan()],
    ])(`takes the notes and files with %s as its answer (approved: %s)`, async (_name, approve, press) => {
        const { send, went, box } = plan();
        await press(send);
        expect(went()).toEqual({ reply: [[`d1`, { kind: `plan`, approve, feedback: NOTES }]] });
        expect(box()).toEqual([``, []]);
    });

    it(`answers alone with an empty box, and gives the notes back when the approval did not land`, async () => {
        const { chat, doors, send, went, box } = plan();
        // Words typed while the answer was out stay, behind the ones given back.
        doors.reply.mockImplementationOnce(async () => {
            chat.draft.value = `and the docs`;
            return false;
        });
        await send.approvePlan();
        expect(box()).toEqual([`use the v2 endpoint\nand the docs`, [SENT_CHIP]]);
        went();
        chat.draft.value = ``;
        chat.attachments.value = [];
        await send.approvePlan();
        send.keepPlanning();
        expect(went()).toEqual({ reply: [[`d1`, { kind: `plan`, approve: true }], [`d1`, { kind: `plan`, approve: false }]] });
    });
});

// Words typed while a question or a page waits answer it now: "neither of these" could once only be said by picking one.
describe(`a question or page waiting on an answer`, () => {
    // a page's stored path as the event carries it
    const page = { id: `p1`, title: `Pick a style`, path: `.intentic/records/artifacts/pages/c/p1.r0.html` };
    const question = { question: `Which style?`, header: `Style`, multiSelect: false, options: [{ label: `A`, description: `a` }] };

    it.each<[string, Partial<ChatMessage>, PendingAttachment[], unknown[]]>([
        [`question`, { question: { requestId: `q1`, questions: [question], status: `pending` } }, [CHIP], [`q1`, { kind: `question`, answers: { "Which style?": [`neither`] }, attachments: { "Which style?": [CHIP.path] } }]],
        [`page`, { pageAsk: { requestId: `p1`, page, status: `pending` } }, [], [`p1`, { kind: `page_ask`, value: `"neither"` }]],
    ])(`answers a %s with the words, never on an empty press, and gives them back when the answer did not land`, async (_kind, row, chips, answer) => {
        const { chat, doors, send, went, box } = asking(row);
        send.submit();
        expect(went()).toEqual({});
        for (const landed of [false, true]) {
            doors.reply.mockResolvedValueOnce(landed);
            chat.draft.value = `neither`;
            chat.attachments.value = chips;
            send.submit();
            await nextTick();
            expect(went()).toEqual({ reply: [answer] });
            expect(box()).toEqual(landed ? [``, []] : [`neither`, chips.map(() => SENT_CHIP)]);
        }
    });
});

// These start at the account stores: stubbing a reset on the view missed the subscription gap.
describe(`availability through the real selection`, () => {
    const on = (provider: AgentProvider, harness: AgentHarness, subscriptions: { name: string; usage?: AccountUsage }[]) => {
        const composer = composerOf();
        advertisedLoops.value = Object.fromEntries([`codex`, `gemini`, `kimi`, `grok`].map((id) => [id, loopsOf(id)]));
        const have = (accounts: typeof subscriptions): void => {
            translatorAccounts.value = { ...translatorAccounts.value, [provider]: accounts.map((account) => ({ label: account.name, ...account })) };
        };
        have(subscriptions);
        composer.chat.selection.apply({ kind: `set`, picks: { provider, harness, model: `test-model` } });
        composer.chat.draft.value = `follow up`;
        return { ...composer, have };
    };

    it.each<[AgentProvider, AgentHarness]>([
        [`codex`, `native`], [`codex`, `claude-code`], [`codex`, `opencode`], [`gemini`, `native`],
        [`kimi`, `native`], [`kimi`, `codex`], [`kimi`, `opencode`], [`grok`, `claude-code`], [`grok`, `codex`],
    ])(`books exhausted %s / %s on its subscription pool, never its native login's`, (provider, harness) => {
        const at = secondsAhead(3_600);
        const { send, went } = on(provider, harness, [{ name: `sub`, usage: allowance(100, at) }]);
        providerAccounts.value = { ...providerAccounts.value, [provider]: [{ id: `native`, label: `Native`, connectedAt: 1, usage: allowance(0) }] };
        send.submit();
        expect(went()).toMatchObject({ schedule: [[`follow up`, { sendAt: at * 1_000, sendAtReopen: true }, [], undefined]] });
    });

    it(`keeps a pool usable with any healthy subscription, and books the earliest reset when all are spent`, () => {
        const at = secondsAhead(3_600);
        const spent = { name: `spent`, usage: allowance(100, at) };
        const { chat, view, have } = on(`codex`, `native`, [spent, { name: `ready`, usage: allowance(20) }]);
        // A leftover native account pick does not pin translator balancing.
        chat.selection.state.value = { ...chat.selection.state.value, pickedAccount: `unrelated-native` };
        expect(view.servingState.value).toEqual({ kind: `ready`, room: 80, spend: `paced` });
        have([spent, { name: `sooner`, usage: allowance(100, at - 900) }]);
        expect(view.spentReopensAt.value).toBe(at - 900);
        have([{ name: `no-clock`, usage: allowance(100) }, spent]);
        expect(view.spentReopensAt.value).toBe(at);
        have([spent, { name: `unmeasured` }]);
        expect(view.servingState.value).toEqual({ kind: `unknown` });
    });

    it(`follows a switch between a healthy subscription's loop and an exhausted native login's`, () => {
        const { chat, send } = on(`kimi`, `codex`, [{ name: `sub`, usage: allowance(10) }]);
        const cli = { id: `cli`, label: `CLI`, connectedAt: 1, variant: `kimi-cli` as const, usage: allowance(100, secondsAhead(3_600)) };
        providerAccounts.value = { ...providerAccounts.value, kimi: [cli] };
        const intents = ([`codex`, `vendor`, `opencode`] as const).map((harness) => {
            chat.selection.apply({ kind: `set`, picks: { harness } });
            return send.intent.value;
        });
        expect(intents).toEqual([`idle`, `scheduled`, `idle`]);
    });

    it(`reads a model's own refusal without blocking another model`, () => {
        const windows = [`test-model`, `other-model`].map((model) => ({ id: `plan:${model}`, gates: { models: [model] }, utilization: 10 }));
        const { chat, send } = on(`codex`, `native`, [{ name: `sub`, usage: { measuredAt: Date.now(), groups: [{ id: `plan`, gates: `all`, windows }] } }]);
        providerRefusals.value = { codex: [{ kind: `limit`, message: `Model pool spent`, account: `sub`, model: `test-model`, at: Date.now(), resetsAt: secondsAhead(3_600) }] };
        expect(send.intent.value).toBe(`scheduled`);
        chat.selection.apply({ kind: `set`, picks: { model: `other-model` } });
        expect(send.intent.value).toBe(`idle`);
    });

    // Regression: in the desktop app's local folder chat, Codex signs in natively into `providerAccounts` with no
    // translator subscription, so asking `translatorAccounts` left Send disabled with "Model not connected".
    it(`sends on a signed-in Codex harness on this computer without a translator subscription`, () => {
        setDaemonRoutes([`agent.run`, `agents.list`, `providers.list`], undefined, `folder`);
        try {
            const { chat, send, went } = composerOf();
            advertisedLoops.value = { claude: [`native`], codex: [`native`] };
            nativeReady.value = [`claude`, `codex`];
            providerAccounts.value = { ...perProvider(() => []), codex: [{ id: `this-computer`, label: `Codex`, connectedAt: 1 }] };
            noteHarnessAccountsRead(`claude`);
            noteHarnessAccountsRead(`codex`);

            chat.selection.apply({ kind: `selectModel`, pick: { provider: `codex`, value: `gpt-5.5` } });
            chat.draft.value = `explain this repo`;
            expect(send.canSend.value).toBe(true);
            expect(send.sendHint.value).toBeUndefined();
            send.submit();
            expect(went()).toEqual({ say: [[`explain this repo`, [], undefined]] });

            // Switching to a signed-out harness disables Send and points to the connected one.
            chat.selection.apply({ kind: `selectModel`, pick: { provider: `claude`, value: `default` } });
            chat.draft.value = `explain this repo`;
            expect(send.canSend.value).toBe(false);
            expect(send.sendHint.value).toEqual({ title: `Model not connected`, note: `Choose a connected one.` });
        } finally {
            setDaemonRoutes(undefined);
        }
    });

    // A reading lags the provider (a seat taken away and given back): words and an armed edit go anyway, the account named
    // so the daemon tries it rather than moving the turn elsewhere. The bare Enter keeps to its stricter offer; the
    // strip's own press goes, since a refused try costs nothing.
    it.each([
        [`spent with no reset`, { usage: allowance(100) }],
        [`signed out`, { needsReauth: true }],
        [`off its seat`, { seatRefusal: `Seat removed` }],
    ])(`sends words and an edit anyway on an account read as %s, but no bare continuation or queue`, (_name, state) => {
        const { chat, told, send, went, editing } = composerOf();
        claudeIs(state);
        chat.draft.value = `keep my words`;
        expect([send.canSend.value, send.anyway.value]).toEqual([true, true]);
        send.submit();
        expect(went()).toEqual({ say: [[`keep my words`, [], undefined]] });
        expect(told).toHaveBeenCalledWith(`a1`);

        chat.recordedEnding.value = { reason: `stopped`, held: { ran: true } };
        send.submit();
        expect(went()).toEqual({});
        send.continueTurn();
        expect(Object.keys(went())).toEqual([`continueTurn`]);
        chat.queue.hear({ revision: 1, paused: `refused`, items: [{ id: `m1`, text: `held`, voice: `person`, queuedAt: 1, revision: 1 }] });
        send.submit();
        expect(went()).toEqual({});

        editing();
        chat.draft.value = `replacement`;
        send.submit();
        expect(went()).toEqual({ submitEdit: [[`replacement`, [], undefined, undefined]] });
    });
});

// The sandbox does not answer: busy, restarting, asleep. No press is refused for it (2026-12-27).
describe(`while the sandbox is away`, () => {
    const answers = async (): Promise<void> => {
        sandboxIs(`online`);
        await nextTick();
    };
    const QUESTION: ChatMessage = {
        id: 1,
        role: `assistant`,
        text: ``,
        question: { requestId: `q1`, status: `pending`, questions: [{ question: `Which?`, header: `Pick`, multiSelect: false, options: [{ label: `A`, description: `a` }] }] },
    };
    const PLAN: ChatMessage = { id: 1, role: `assistant`, text: ``, plan: { requestId: `p1`, status: `pending`, text: `the plan` } };
    const raise = (chat: Conversation, card: ChatMessage): void => {
        chat.transcript.adopt([card]);
        runningTurn(chat.turn);
    };

    it(`takes a message at the press, now or for later, with a booking and files that are up`, () => {
        const { chat, send, went, box } = composerOf();
        sandboxIs(`away`);
        chat.draft.value = `ship it`;
        chat.attachments.value = [CHIP];
        expect([send.canSend.value, send.sendHint.value]).toEqual([true, `Goes when the sandbox answers`]);
        send.submit();
        expect([went(), ...box()]).toEqual([{ say: [[`ship it`, [SENT_CHIP], undefined]] }, ``, []]);

        const at = Date.now() + 3 * HOUR;
        chat.sendLater.value = { kind: `at`, at };
        chat.draft.value = `tag it`;
        send.submit();
        expect([Object.keys(went()), ...box(), send.held.value]).toEqual([[`schedule`], ``, [], false]);
    });

    // Each acts on something only the sandbox has, so the words stay in the box, where a reload keeps them.
    it.each<[string, (at: ReturnType<typeof composerOf>) => void, Record<string, unknown>]>([
        [`an answer to the question above`, ({ chat }) => raise(chat, QUESTION), { reply: [[`q1`, { kind: `question`, answers: { "Which?": [`neither`] } }]] }],
        [`notes on the plan above`, ({ chat }) => raise(chat, PLAN), { reply: [[`p1`, { kind: `plan`, approve: false, feedback: `neither` }]] }],
        [`an armed edit`, ({ editing }) => editing(), { submitEdit: [[`neither`, [], undefined, undefined]] }],
        [`an opening message a model reads first`, ({ host }) => void host.route.reads.mockReturnValue(true), { say: [[`neither`, [], undefined]] }],
    ])(`holds %s with its words in the box, and sends it once the sandbox answers`, async (_name, arrange, sent) => {
        const at = composerOf();
        arrange(at);
        const { chat, host, send, went, box } = at;
        sandboxIs(`away`);
        chat.draft.value = `neither`;
        send.submit();
        expect([went(), ...box(), send.held.value]).toEqual([{}, `neither`, [], true]);
        // Pressed again it is still one press.
        send.submit();
        await answers();
        expect([went(), ...box(), send.held.value]).toEqual([sent, ``, [], false]);
        // The reader may be typing elsewhere by then.
        expect(host.refocus).not.toHaveBeenCalled();
    });

    // 2026-12-28: what was in the box when a question came could only be sent past it, and then stood under two presses to
    // choose between. It is the reply either way.
    it(`sends what is in the box as the reply to what the last reply asked, an ordinary message at the press`, () => {
        const { chat, send, went, box } = composerOf(undefined, { reply: `Or reply` });
        expect([send.composerPlaceholder.value, send.replies.value]).toEqual([`Or reply`, true]);
        chat.draft.value = `only the old one`;
        chat.attachments.value = [CHIP];
        expect([send.intent.value, send.replies.value]).toEqual([`idle`, true]);
        send.submit();
        expect([went(), ...box()]).toEqual([{ say: [[`only the old one`, [SENT_CHIP], undefined]] }, ``, []]);
    });

    it(`answers a card with words that were there before it`, () => {
        const { chat, send, went, box } = composerOf();
        chat.draft.value = `neither`;
        raise(chat, QUESTION);
        expect([send.intent.value, send.replies.value]).toEqual([`answer`, true]);
        send.submit();
        expect([went(), box()]).toEqual([{ reply: [[`q1`, { kind: `question`, answers: { "Which?": [`neither`] } }]] }, [``, []]]);
    });

    // 2026-12-30: the option went alone, and what was typed beside it was lost.
    it(`answers a card with an option pressed on it and what is in the box, given back where the card did not take it`, async () => {
        const { chat, doors, send, went, box } = composerOf();
        raise(chat, QUESTION);
        for (const landed of [false, true]) {
            doors.reply.mockResolvedValueOnce(landed);
            chat.draft.value = `but only here`;
            chat.attachments.value = [CHIP];
            expect(await send.answerWith(`q1`, { answers: { "Which?": [`A`] } })).toBe(landed);
            expect(went()).toEqual({ reply: [[`q1`, { kind: `question`, answers: { "Which?": [`A`, `but only here`] }, attachments: { "Which?": [CHIP.path] } }]] });
            expect(box()).toEqual(landed ? [``, []] : [`but only here`, [SENT_CHIP]]);
        }
    });

    it(`keeps an option pressed on a card with its words until the sandbox answers, and says it has not gone`, async () => {
        const { chat, send, went, box } = composerOf();
        raise(chat, QUESTION);
        sandboxIs(`away`);
        chat.draft.value = `but only here`;
        expect(await send.answerWith(`q1`, { answers: { "Which?": [`A`] } })).toBe(false);
        expect([went(), ...box(), send.held.value]).toEqual([{}, `but only here`, [], true]);
        await answers();
        expect([went(), ...box()]).toEqual([{ reply: [[`q1`, { kind: `question`, answers: { "Which?": [`A`, `but only here`] } }]] }, ``, []]);
    });

    it(`replies with what is picked on the card already, and says so`, () => {
        const { chat, send, went } = composerOf();
        raise(chat, QUESTION);
        chat.draft.value = `but only here`;
        const before = send.sendHint.value;
        openQuestion(`q1`, QUESTION.question!.questions, chat.box.value, undefined).selections.value = { 0: [`A`] };
        expect([before, send.sendHint.value].map((hint) => JSON.stringify(hint)?.includes(`Send with your answers`))).toEqual([false, true]);
        send.submit();
        expect(went()).toEqual({ reply: [[`q1`, { kind: `question`, answers: { "Which?": [`A`, `but only here`] } }]] });
        releaseQuestion(`q1`, chat.box.value, true);
    });

    it(`books the reply for the reopen on a spent account, whose press says when and not what it is`, () => {
        const { chat, send, went } = composerOf(secondsAhead(HOUR / 1_000), { reply: `Or reply` });
        chat.draft.value = `only the old one`;
        expect([send.intent.value, send.replies.value, send.composerPlaceholder.value]).toEqual([`scheduled`, false, expect.any(String)]);
        send.submit();
        expect(Object.keys(went())).toContain(`schedule`);
    });

    it.each<[string, (made: ReturnType<typeof composerOf>) => void]>([
        [`an armed edit`, ({ editing }) => editing()],
        [`the agent's voice`, ({ host }) => void (host.voiceAgent.value = true)],
        [`a plan`, ({ chat }) => raise(chat, PLAN)],
    ])(`has no reply in words that are for %s`, (_what, arm) => {
        const made = composerOf(undefined, { reply: `Or reply` });
        arm(made);
        made.chat.draft.value = `only the old one`;
        expect(made.send.replies.value).toBe(false);
    });

    // Sent past a line with some of its answers given, the message took the turn and those were lost.
    it(`takes the answers given so far with a message, its files and its booked time too, but recalls only its own words`, () => {
        const { chat, host, send, went } = composerOf(undefined, { reply: `Add a note`, along: { ...ALONG, carry: (message) => ({ text: `Q → Yes.\n\n${message}`, files: [] }) } });
        expect(send.composerPlaceholder.value).toBe(`Add a note`);
        chat.draft.value = `do the docs too`;
        chat.attachments.value = [CHIP];
        expect(send.sendHint.value).toBe(`With your answers`);
        send.submit();
        expect(went()).toEqual({ say: [[`Q → Yes.\n\ndo the docs too`, [SENT_CHIP], undefined]] });
        expect(host.history.value.previous(``)).toBe(`do the docs too`);
        const sendAt = Date.now() + HOUR;
        chat.sendLater.value = { kind: `at`, at: sendAt };
        chat.draft.value = `and the tests`;
        send.submit();
        expect(went()).toEqual({ schedule: [[`Q → Yes.\n\nand the tests`, { sendAt }, [], undefined]] });
    });

    it(`sends the files given with those answers too, once they are up`, async () => {
        const uploading = ref(true);
        const given = { ...CHIP, id: `a9`, name: `plan.pdf`, path: `a/plan.pdf` };
        const along = reactive({ ...ALONG, uploading, carry: (text: string) => ({ text, files: [given] }) });
        const { chat, send, went } = composerOf(undefined, { along });
        chat.draft.value = `see both`;
        chat.attachments.value = [CHIP];
        send.submit();
        expect([went(), send.held.value]).toEqual([{}, true]);
        uploading.value = false;
        await nextTick();
        expect(went()).toEqual({ say: [[`see both`, [{ name: `plan.pdf`, path: `a/plan.pdf` }, SENT_CHIP], undefined]] });
    });

    it(`stores the secrets among those answers first, and where one cannot be sends nothing and keeps the words`, async () => {
        const answersIt = ref(false);
        const kept = ref(false);
        const keep = jest.fn(async () => (kept.value = answersIt.value));
        // What is stored is a secret no more.
        const along = reactive({ ...ALONG, store: computed(() => (kept.value ? undefined : keep)), carry: (text: string) => ({ text: `Q → named.\n\n${text}`, files: [] }) });
        const { chat, send, went, box } = composerOf(undefined, { along });
        chat.draft.value = `and the docs`;
        send.submit();
        await answers();
        expect([keep.mock.calls.length, went(), box()]).toEqual([1, {}, [`and the docs`, []]]);
        answersIt.value = true;
        send.submit();
        await answers();
        expect([went(), box()]).toEqual([{ say: [[`Q → named.\n\nand the docs`, [], undefined]] }, [``, []]]);
    });

    it(`leaves a message that was changed while a secret was being stored in the box`, async () => {
        const { chat, send, went } = composerOf(undefined, { along: { ...ALONG, store: async () => true } });
        chat.draft.value = `and the docs`;
        send.submit();
        chat.draft.value = `and the docs, please`;
        await answers();
        expect([went(), chat.draft.value]).toEqual([{}, `and the docs, please`]);
    });

    it(`holds a send for a file that cannot go up yet, and drops it when that file fails`, async () => {
        const { chat, send, went, box } = composerOf();
        sandboxIs(`away`);
        const staged = (): PendingAttachment => {
            chat.draft.value = `see this`;
            chat.attachments.value = [{ ...CHIP, status: `uploading` }];
            return chat.attachments.value[0]!;
        };
        const file = staged();
        send.submit();
        await answers();
        expect([went(), send.held.value, send.refusal.value]).toEqual([{}, true, undefined]);
        file.status = `done`;
        await nextTick();
        expect(went()).toEqual({ say: [[`see this`, [SENT_CHIP], undefined]] });

        sandboxIs(`away`);
        const lost = staged();
        send.submit();
        lost.status = `failed`;
        await answers();
        expect([went(), send.held.value, box()[0]]).toEqual([{}, false, `see this`]);
    });

    it(`holds a Continue as it was pressed, and says so as a press under way`, async () => {
        const { chat, send, went } = composerOf();
        chat.recordedEnding.value = { reason: `stopped`, held: { ran: true } };
        sandboxIs(`away`);
        expect(send.pickUpPressable.value).toBe(true);
        send.submit();
        expect([went(), send.held.value, send.pickUpPressable.value]).toEqual([{}, true, false]);
        await answers();
        expect(went()).toEqual({ continueTurn: [[{}, { pickUp: { reason: `stopped`, held: { ran: true } }, offer: undefined }]] });
    });

    // The person is no longer looking at what they pressed.
    it.each<[string, (at: ReturnType<typeof composerOf>) => void]>([
        [`the words change`, ({ chat }) => void (chat.draft.value = `neither, wait`)],
        [`a file is added`, ({ chat }) => void (chat.attachments.value = [CHIP])],
        [`it is cancelled`, ({ send }) => send.dropHeld()],
    ])(`lets a held press go unmade when %s`, async (_name, change) => {
        const at = composerOf();
        raise(at.chat, QUESTION);
        sandboxIs(`away`);
        at.chat.draft.value = `neither`;
        at.send.submit();
        change(at);
        expect(at.send.held.value).toBe(false);
        await answers();
        expect(at.went()).toEqual({});
        expect(at.chat.draft.value).toMatch(/^neither/u);
    });

    it(`sends a held press for the chat it was made in, after the pane moved to another, whose box it leaves alone`, async () => {
        const { chat, shown, send, went, box } = composerOf();
        raise(chat, QUESTION);
        sandboxIs(`away`);
        chat.draft.value = `neither`;
        send.submit();
        shown.value = new Conversation(`c2`);
        shown.value.draft.value = `something else`;
        await nextTick();
        expect(send.held.value).toBe(false);
        await answers();
        expect([went(), ...box(), shown.value.draft.value]).toEqual([
            { reply: [[`q1`, { kind: `question`, answers: { "Which?": [`neither`] } }]] },
            ``,
            [],
            `something else`,
        ]);
    });

    it(`keeps the words of an answer whose card was answered elsewhere meanwhile`, async () => {
        const { chat, send, went, box } = composerOf();
        raise(chat, QUESTION);
        sandboxIs(`away`);
        chat.draft.value = `neither`;
        send.submit();
        chat.transcript.adopt([{ id: 1, role: `assistant`, text: `Going with A.` }]);
        await answers();
        expect([went(), ...box()]).toEqual([{}, `neither`, []]);
    });

    // An empty Enter after the send reads as "send it", never as a Continue of the turn those words come after.
    it(`offers no Continue beside words that wait to go`, () => {
        const { chat, send } = composerOf();
        chat.recordedEnding.value = { reason: `stopped`, held: { ran: true } };
        expect(send.continueStrip.value).toBe(true);
        chat.turn.outbox.entries.value = [{ messageId: `m1`, text: `ship it`, attachments: [], body: { prompt: `ship it`, isolated: true }, sentAt: 1 }];
        expect(send.continueStrip.value).toBe(false);
        chat.turn.outbox.entries.value = [];
    });
});
