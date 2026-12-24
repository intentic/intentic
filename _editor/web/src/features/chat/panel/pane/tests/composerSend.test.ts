import "@intentic/testing/dom";
import { STATE_DIR } from "@intentic/constants";
import { resetSandboxScope } from "@intentic/extension-api";
import { useT } from "@intentic/ui/i18n";
import { computed, createApp, h, nextTick, ref, shallowRef } from "vue";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import type { AccountUsage } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { AgentHarness, AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { loopsOf } from "@intentic/sandbox-contract/models/agent-catalog";
import { advertisedLoops } from "../../../../../models/providers/offeredLoops";
import { providerAccounts, translatorAccounts, providerRefusals } from "../../../../../models/providers/providerAccounts";
import { inputHistoryFor } from "../../../drafts/inputHistory";
import type { PendingAttachment } from "../../../drafts/useChatAttachments";
import { Conversation } from "../../../../../models/conversations/session/conversation";
import type { OpeningRead } from "../../../../../models/conversations/session/unsent/takeBack";
import type { ChatMessage } from "../../../../../models/conversations/transcript/transcript";
import { conversationView } from "../../../../../models/conversations/panel/useChat-view";
import { useComposerSend } from "../composerSend";
import { runningTurn } from "../../../../../testing/runningTurn";

// Pins what one press of Send does, in the order the intents are named: speak as the agent, spend an armed edit, the
// run-through badge, Continue, a plan's rejection, a message; and what the composer says about it on the way.

const CHIP: PendingAttachment = { id: `u1`, name: `shot.png`, path: `${STATE_DIR}/a/shot.png`, status: `done`, progress: 100 };
const t = useT();

const allowance = (utilization: number, resetsAt?: number): AccountUsage => {
    const window: AccountUsage["groups"][number]["windows"][number] = { id: `plan:5h`, periodSeconds: 18_000, gates: `all`, utilization };
    if (resetsAt !== undefined) {
        window.resetsAt = resetsAt;
    }
    return { measuredAt: Date.now(), groups: [{ id: `plan`, gates: `all`, windows: [window] }] };
};

let unmount: (() => void) | undefined;
// A pane's composer over a real conversation whose sends are caught at the turn; Claude connected, so it can send.
const composerOf = (spentReopensAt?: number) => {
    const account: OauthAccount = { id: `a1`, label: `Claude`, connectedAt: 1 };
    if (spentReopensAt !== undefined) {
        account.usage = allowance(100, spentReopensAt);
    }
    providerAccounts.value = { ...providerAccounts.value, claude: [account] };
    const chat = new Conversation(`c1`);
    // No card says how its last turn ended, so its record does (Conversation.recordedEnding).
    const view = conversationView(computed(() => chat));
    const say = jest.spyOn(chat.turn, `say`).mockResolvedValue(undefined);
    const host = {
        view,
        voiceAgent: ref(false),
        staging: { snapshot: () => view.attachments.value.map(({ name, path }) => ({ name, path })) },
        editorContext: { include: ref(true), forSend: () => undefined },
        runThrough: { clearFailures: jest.fn(), claimSend: jest.fn(() => false) },
        route: { beforeSend: jest.fn<(text: string, editorContext: boolean) => OpeningRead | undefined>(() => undefined) },
        history: shallowRef(inputHistoryFor(`sb-send`)),
        reachable: ref(true),
        canDrive: ref(true),
        mobile: ref(false),
        words: computed(() => ({ provider: `Claude`, editDropped: 0 })),
        pin: jest.fn(),
        refocus: jest.fn(),
        nudgeConnect: jest.fn(),
        armLimitResend: jest.fn(() => Promise.resolve()),
        limitArmed: ref(false),
        laterOffered: ref(true),
        titleOf: (id: string): string | undefined => (id === `brave-otter` ? `Fix the login bug` : undefined),
    };
    let send: ReturnType<typeof useComposerSend> | undefined;
    const app = createApp({
        setup: () => {
            send = useComposerSend(host);
            return () => h(`div`);
        },
    });
    app.mount(document.createElement(`div`));
    unmount = () => app.unmount();
    return { chat, view, host, say, send: send! };
};

afterEach(() => {
    unmount?.();
    unmount = undefined;
    inputHistoryFor(`sb-send`).reset();
    resetSandboxScope();
});

// A time or an agent the reader picked: the press books the message for it whatever the chat is doing, spends the pick,
// and never touches the limit answer, which is about a spent allowance and not about a moment somebody chose.
describe(`a message sent later`, () => {
    it(`is booked for the picked time, even mid-turn, and the pick is spent by it`, () => {
        const { chat, host, say, send } = composerOf();
        const schedule = jest.spyOn(chat.turn, `schedule`).mockResolvedValue(undefined);
        const at = Date.now() + 3 * 60 * 60 * 1_000;
        runningTurn(chat.turn);
        chat.sendLater.value = { kind: `at`, at };
        chat.draft.value = `tag the release`;

        expect(send.intent.value).toBe(`later`);
        // The press says when it goes, as a spent allowance's reopen does: no pill beside it repeats the time.
        // The press names the clock it was booked for, the hour the send menu marks; a later day adds its weekday.
        expect(send.scheduledLabel.value).toMatch(/^(?:\S+ )?\d{2}:\d{2}$/u);
        expect(send.scheduledIcon.value).toBe(`clock`);
        send.submit();

        expect(schedule.mock.calls).toEqual([[`tag the release`, { sendAt: at }, [], undefined]]);
        expect(say).not.toHaveBeenCalled();
        expect(host.armLimitResend).not.toHaveBeenCalled();
        expect(chat.sendLater.value).toBeUndefined();
        expect(chat.draft.value).toBe(``);
    });

    it(`waits for another agent's land, named on the press by that agent`, () => {
        const { chat, send } = composerOf();
        const schedule = jest.spyOn(chat.turn, `schedule`).mockResolvedValue(undefined);
        chat.sendLater.value = { kind: `after`, conversationId: `brave-otter` };
        chat.draft.value = `update the docs for it`;

        expect(send.scheduledLabel.value).toBe(`Fix the login bug`);
        expect(send.scheduledIcon.value).toBe(`link`);
        expect(send.scheduledWhen.value).toBe(`After Fix the login bug lands`);
        expect(send.sendHint.value).toEqual({
            title: `Schedule`,
            rows: [{ label: `Sends`, value: `After Fix the login bug lands` }],
            note: `It waits in this chat, where you can send it sooner, change when, or take it back.`,
        });
        send.submit();

        expect(schedule.mock.calls).toEqual([[`update the docs for it`, { sendAfter: `brave-otter` }, [], undefined]]);
    });

    it(`is an ordinary send where this composer cannot book one`, () => {
        const { chat, host, say, send } = composerOf();
        host.laterOffered.value = false;
        chat.sendLater.value = { kind: `after`, conversationId: `brave-otter` };
        chat.draft.value = `now please`;

        expect(send.intent.value).toBe(`idle`);
        send.submit();
        expect(say).toHaveBeenCalledTimes(1);
    });

    // A pick left standing once its words were cleared, over a turn that stopped short: the greyed Send reads as the picked
    // time (composerIntent.ts sendable), so an empty Enter continuing the turn now, or booking it at a reopen, did the
    // opposite of what the press beside it said, and its hint taught it. The strip's own Continue is the way on.
    it(`leaves a stopped turn alone on an empty Enter while a picked time stands`, () => {
        const { chat, send } = composerOf();
        const continued = jest.spyOn(chat.turn, `continueTurn`).mockResolvedValue(undefined);
        chat.recordedEnding.value = { reason: `stopped`, held: { ran: true } };
        chat.sendLater.value = { kind: `at`, at: Date.now() + 3 * 60 * 60 * 1_000 };

        expect(send.intent.value).toBe(`later`);
        expect(send.canSend.value).toBe(false);
        expect(send.continueKeyHint.value).toBeUndefined();
        send.submit();

        expect(continued).not.toHaveBeenCalled();
        // The strip's press still goes.
        expect(send.continueStrip.value).toBe(true);
        expect(send.pickUpPressable.value).toBe(true);
    });
});

describe(`a scheduled send`, () => {
    // Half a minute short of the half hour, so the label's round-up lands on 30 whichever way the seconds fell.
    const inHalfAnHour = (): number => Math.round(Date.now() / 1_000) + 1_770;

    it(`is booked for the reopen rather than tried now, with the limit answer set for a reopen named too early`, () => {
        const reopens = inHalfAnHour();
        const { chat, host, say, send } = composerOf(reopens);
        const schedule = jest.spyOn(chat.turn, `schedule`).mockResolvedValue(undefined);
        chat.draft.value = `ship it`;

        expect(send.intent.value).toBe(`scheduled`);
        expect(send.scheduledLabel.value).toBe(`30m`);
        send.submit();

        expect(host.armLimitResend).toHaveBeenCalledTimes(1);
        expect(schedule.mock.calls).toEqual([[`ship it`, { sendAt: reopens * 1_000, sendAtReopen: true }, [], undefined]]);
        expect(say).not.toHaveBeenCalled();
        // The box is spent as for any send: the words now wait in the queue.
        expect(chat.draft.value).toBe(``);
    });

    // A queue booked as a whole, as a sandbox older than per-message bookings holds it.
    it(`does not let a scheduled queue go on an empty press: the button reads as a time, not as now`, () => {
        const { chat, say, send } = composerOf(inHalfAnHour());
        chat.queue.value = {
            items: [{ id: `m1`, text: `ship it`, voice: `person`, queuedAt: 1, revision: 1 }],
            revision: 1,
            paused: `scheduled`,
            until: Date.now() + 60_000,
        };

        expect(send.canSend.value).toBe(false);
        send.submit();
        expect(say).not.toHaveBeenCalled();
    });

    // A sandbox that books each message keeps every booking on its time through an ordinary send (2026-10-06), so Send
    // promises nothing about them; an empty press still has nothing it may send now.
    it(`keeps quiet about a message booked on its own, which an ordinary send leaves on its time`, () => {
        const { chat, say, send } = composerOf();
        const until = Date.now() + 60_000;
        chat.queue.value = {
            items: [{ id: `m1`, text: `ship it`, voice: `person`, queuedAt: 1, revision: 1, until }],
            revision: 1,
            paused: `scheduled`,
            until,
        };

        expect(send.canSend.value).toBe(false);
        send.submit();
        expect(say).not.toHaveBeenCalled();
        chat.draft.value = `and the docs`;
        expect(send.intent.value).toBe(`idle`);
        expect(send.sendHint.value).toBe(`Send`);

        // From a sandbox that books the whole queue, the same send lets the booking go too, and says so first.
        chat.queue.value = {
            items: [{ id: `m1`, text: `ship it`, voice: `person`, queuedAt: 1, revision: 1 }],
            revision: 1,
            paused: `scheduled`,
            until,
        };
        expect(send.sendHint.value).toEqual({ title: `Send`, note: `What is scheduled in this chat goes now too.` });
    });

    // The button reads as a time, and the bare press does what it says (2026-10-12): a held limit turn's own answer is
    // set to send it again at the reopen, rather than a Continue now that the spent account refuses before anything runs.
    it(`sets a held limit turn to go again at the reopen on an empty press, rather than continuing it now`, () => {
        const { chat, host, say, send } = composerOf(inHalfAnHour());
        const continued = jest.spyOn(chat.turn, `continueTurn`).mockResolvedValue(undefined);
        chat.recordedEnding.value = { reason: `limit`, readyAt: Date.now() + 60_000, held: { ran: true } };

        expect(send.intent.value).toBe(`scheduled`);
        expect(send.continueOffer.value).toBe(false);
        expect(send.canSend.value).toBe(true);
        expect(send.continueKeyHint.value).toBe(`Enter to send again in 30m`);
        expect(send.sendHint.value).toMatchObject({ title: `Send again at reset` });
        send.submit();

        expect(host.armLimitResend).toHaveBeenCalledTimes(1);
        expect(continued).not.toHaveBeenCalled();
        expect(say).not.toHaveBeenCalled();

        // Once that answer is set the press has nothing left to do: shut, saying the turn already goes then.
        host.limitArmed.value = true;
        expect(send.canSend.value).toBe(false);
        expect(send.continueKeyHint.value).toBeUndefined();
        expect(send.sendHint.value).toMatchObject({ title: `Goes by itself at reset` });
    });

    // A turn that stopped short on a spent account has no appointment of its own: the bare press books its continuation
    // for the reopen, where it waits drawn as scheduled, and sets the limit answer for a reopen named too early. A
    // continuation, never the word "Continue" as the reader's message (2026-10-18).
    it(`books a stopped turn's continuation for the reopen on an empty press`, () => {
        const reopens = inHalfAnHour();
        const { chat, host, say, send } = composerOf(reopens);
        const schedule = jest.spyOn(chat.turn, `schedule`).mockResolvedValue(undefined);
        const scheduleContinue = jest.spyOn(chat.turn, `scheduleContinue`).mockResolvedValue(true);
        const continued = jest.spyOn(chat.turn, `continueTurn`).mockResolvedValue(undefined);
        chat.recordedEnding.value = { reason: `stopped`, held: { ran: true } };

        expect(send.canSend.value).toBe(true);
        expect(send.continueKeyHint.value).toBe(`Enter to continue in 30m`);
        expect(send.sendHint.value).toMatchObject({ title: `Continue at reset` });
        send.submit();

        expect(scheduleContinue.mock.calls).toEqual([[{ sendAt: reopens * 1_000, sendAtReopen: true }]]);
        expect(schedule).not.toHaveBeenCalled();
        expect(host.armLimitResend).toHaveBeenCalledTimes(1);
        expect(continued).not.toHaveBeenCalled();
        expect(say).not.toHaveBeenCalled();
    });

    // A caller that just made room (a reset claimed, an account switched) continues now, ahead of a usage reading that
    // still says spent.
    it(`continues now when the caller has just made room, whatever the reading still says`, () => {
        const { chat, host, send } = composerOf(inHalfAnHour());
        const schedule = jest.spyOn(chat.turn, `schedule`).mockResolvedValue(undefined);
        const continued = jest.spyOn(chat.turn, `continueTurn`).mockResolvedValue(undefined);
        chat.recordedEnding.value = { reason: `stopped`, held: { ran: true } };

        send.submit({ now: true });

        expect(continued).toHaveBeenCalledTimes(1);
        expect(schedule).not.toHaveBeenCalled();
        expect(host.armLimitResend).not.toHaveBeenCalled();
    });

    // A watch fired after the limit refused the turn: its report waits with the held turn, so it must not take the strip's
    // place (the one card that says the limit and when it reopens) nor give a bare press a queue it cannot send.
    it(`keeps the limit strip and its bare press over a watch's report the limit holds`, () => {
        const { chat, host, send } = composerOf(inHalfAnHour());
        const resumed = jest.spyOn(chat.turn, `resume`).mockResolvedValue(undefined);
        const continued = jest.spyOn(chat.turn, `continueTurn`).mockResolvedValue(undefined);
        chat.recordedEnding.value = { reason: `limit`, readyAt: Date.now() + 60_000, held: { ran: true } };
        chat.queue.value = { items: [{ id: `w1`, text: `Watch fired`, voice: `sandbox`, queuedAt: 1, revision: 1 }], revision: 1 };

        expect(send.continueStrip.value).toBe(true);
        expect(send.canSend.value).toBe(true);
        send.submit();
        expect(host.armLimitResend).toHaveBeenCalledTimes(1);
        expect(continued).not.toHaveBeenCalled();
        expect(resumed).not.toHaveBeenCalled();

        // A person's words beside it go the ordinary way, and the strip steps aside for them as before.
        chat.queue.value = {
            items: [
                { id: `w1`, text: `Watch fired`, voice: `sandbox`, queuedAt: 1, revision: 1 },
                { id: `m1`, text: `and the docs`, voice: `person`, queuedAt: 2, revision: 1 },
            ],
            revision: 2,
        };
        expect(send.continueStrip.value).toBe(false);
    });

    // The caret's Send now anyway, and a caller that just made room: a reopen is the provider's estimate, so the words go
    // now on request, the account named so the daemon tries it rather than holding the turn or moving it elsewhere.
    it(`sends now on request, arming nothing and naming the spent account so the daemon tries it`, () => {
        const { chat, host, say, send } = composerOf(inHalfAnHour());
        const told = jest.spyOn(chat.selection.teller, `tell`).mockImplementation(() => undefined);
        const schedule = jest.spyOn(chat.turn, `schedule`).mockResolvedValue(undefined);
        chat.draft.value = `ship it`;
        expect(send.waits.value).toBe(true);

        send.submit({ now: true });

        expect(host.armLimitResend).not.toHaveBeenCalled();
        expect(schedule).not.toHaveBeenCalled();
        expect(say.mock.calls.map(([text]) => text)).toEqual([`ship it`]);
        expect(chat.selection.state.value).toMatchObject({ pickedAccount: `a1` });
        expect(told).toHaveBeenCalledWith(`a1`);
    });

    it(`is a plain send once the named reset has passed: the reading is stale, not the account`, () => {
        const { chat, host, send } = composerOf(Math.round(Date.now() / 1_000) - 60);
        chat.draft.value = `ship it`;

        expect(send.intent.value).toBe(`idle`);
        expect(send.scheduledLabel.value).toBeUndefined();
        send.submit();
        expect(host.armLimitResend).not.toHaveBeenCalled();
    });
});

describe(`a message`, () => {
    it(`goes with its chips, and the box is spent: cleared, recalled, followed, refocused`, async () => {
        const { chat, host, say, send } = composerOf();
        chat.draft.value = `  fix the header `;
        chat.attachments.value = [CHIP];

        send.submit();

        expect(say.mock.calls).toEqual([[`fix the header`, [{ name: `shot.png`, path: `${STATE_DIR}/a/shot.png` }], undefined]]);
        expect(chat.draft.value).toBe(``);
        expect(chat.attachments.value).toEqual([]);
        expect(host.editorContext.include.value).toBe(false);
        expect(host.history.value.previous(``)).toBe(`fix the header`);
        expect(host.pin).toHaveBeenCalledTimes(1);
        await nextTick();
        expect(host.refocus).toHaveBeenCalledTimes(1);
    });

    it(`waits for a routed chat's one reading before it goes`, async () => {
        const { chat, host, say, send } = composerOf();
        let read = (): void => undefined;
        const done = new Promise<void>((resolve) => {
            read = resolve;
        });
        host.route.beforeSend.mockReturnValueOnce({ done, drop: jest.fn() });
        chat.draft.value = `the invoice totals are off`;

        send.submit();
        expect(say).not.toHaveBeenCalled();
        expect(host.route.beforeSend.mock.calls).toEqual([[`the invoice totals are off`, true]]);

        read();
        await Promise.resolve();
        expect(say.mock.calls).toEqual([[`the invoice totals are off`, [], undefined]]);
    });

    it(`gives the words back when a stop lands while they are still being read, and sends nothing`, async () => {
        const { chat, view, host, say, send } = composerOf();
        const drop = jest.fn();
        let read = (): void => undefined;
        const done = new Promise<void>((resolve) => {
            read = resolve;
        });
        host.route.beforeSend.mockReturnValueOnce({ done, drop });
        chat.draft.value = `the invoice totals are off`;
        chat.attachments.value = [CHIP];
        expect(view.turnStoppable.value).toBe(false);

        send.submit();
        expect(chat.draft.value).toBe(``);
        expect(view.turnStoppable.value).toBe(true);
        view.stop();

        expect(drop).toHaveBeenCalledTimes(1);
        expect(chat.draft.value).toBe(`the invoice totals are off`);
        expect(chat.attachments.value.map(({ name, path }) => ({ name, path }))).toEqual([{ name: CHIP.name, path: CHIP.path }]);
        expect(chat.turn.back.calledBack.value).toMatchObject({ here: true });
        expect(view.turnStoppable.value).toBe(false);
        read();
        await Promise.resolve();
        expect(say).not.toHaveBeenCalled();
    });

    it(`rejects a pending plan with the words as its feedback, files as @-paths`, () => {
        const { chat, say, send } = composerOf();
        const rows: ChatMessage[] = [
            { id: 1, role: `user`, text: `plan it` },
            { id: 2, role: `assistant`, text: ``, plan: { requestId: `d1`, text: `the plan`, status: `pending` } },
        ];
        chat.transcript.adopt(rows);
        const reply = jest.spyOn(chat.requests, `reply`).mockResolvedValue(true);
        chat.draft.value = `not like that`;
        chat.attachments.value = [CHIP];

        send.submit();

        expect(reply.mock.calls).toEqual([[`d1`, { kind: `plan`, approve: false, feedback: `not like that\n@.intentic/a/shot.png` }]]);
        expect(say).not.toHaveBeenCalled();
        expect(chat.attachments.value).toEqual([]);
    });
});

// Typed replies like "Proceed…" read as approval to the person and as a rejection to the turn, which then sat 16 minutes
// in plan mode: the bar's Approve takes the notes with it, and Send (keep planning) says so on its face.
describe(`a plan waiting on an answer`, () => {
    const withPlan = () => {
        const composer = composerOf();
        composer.chat.transcript.adopt([
            { id: 1, role: `user`, text: `plan it` },
            { id: 2, role: `assistant`, text: ``, plan: { requestId: `d1`, text: `# Ship the importer`, status: `pending` } },
        ]);
        return composer;
    };

    it(`says typing keeps it planning`, () => {
        const { send } = withPlan();

        expect(send.intent.value).toBe(`plan`);
        expect(send.composerPlaceholder.value).toBe(`Write notes to keep planning, or approve above…`);
    });

    it(`approves with the notes and file paths carried in the approval`, async () => {
        const { chat, say, send } = withPlan();
        const reply = jest.spyOn(chat.requests, `reply`).mockResolvedValue(true);
        chat.draft.value = `use the v2 endpoint`;
        chat.attachments.value = [CHIP];

        await send.approvePlan();

        expect(reply.mock.calls).toEqual([[`d1`, { kind: `plan`, approve: true, feedback: `use the v2 endpoint\n@${CHIP.path}` }]]);
        expect(say.mock.calls).toEqual([]);
        expect(chat.draft.value).toBe(``);
        expect(chat.attachments.value).toEqual([]);
    });

    it(`approves alone with an empty box, and gives the notes back when the approval did not land`, async () => {
        const { chat, say, send } = withPlan();
        const reply = jest.spyOn(chat.requests, `reply`).mockResolvedValueOnce(true).mockResolvedValueOnce(false);

        await send.approvePlan();
        chat.draft.value = `use the v2 endpoint`;
        chat.attachments.value = [CHIP];
        await send.approvePlan();

        expect(reply.mock.calls).toEqual([
            [`d1`, { kind: `plan`, approve: true }],
            [`d1`, { kind: `plan`, approve: true, feedback: `use the v2 endpoint\n@${CHIP.path}` }],
        ]);
        expect(say).not.toHaveBeenCalled();
        expect(chat.draft.value).toBe(`use the v2 endpoint`);
        expect(chat.attachments.value).toEqual([CHIP]);
    });

    it(`keeps planning with the box's notes as feedback, or a bare no when the box is empty`, () => {
        const { chat, send } = withPlan();
        const reply = jest.spyOn(chat.requests, `reply`).mockResolvedValue(true);

        send.keepPlanning();
        chat.draft.value = `smaller steps`;
        send.keepPlanning();

        expect(reply.mock.calls).toEqual([
            [`d1`, { kind: `plan`, approve: false }],
            [`d1`, { kind: `plan`, approve: false, feedback: `smaller steps` }],
        ]);
    });
});

// Words typed while a question or a page waits answer it now, in the reader's own words, and the turn goes on with them:
// they used to wait behind the card until a pick (2026-11-03), so "neither of these" could only be said by picking one.
describe(`a question or page waiting on an answer`, () => {
    const QUESTION = { question: `Which style?`, header: `Style`, multiSelect: false, options: [{ label: `A`, description: `a` }] };
    const asking = (row: Partial<ChatMessage>) => {
        const composer = composerOf();
        composer.chat.transcript.adopt([
            { id: 1, role: `user`, text: `mock it up` },
            { id: 2, role: `assistant`, text: ``, ...row },
        ]);
        return composer;
    };

    it(`takes the words as the question's answer, with the chips, and spends the box`, async () => {
        const { chat, say, send, host } = asking({ question: { requestId: `q1`, questions: [QUESTION], status: `pending` } });
        const reply = jest.spyOn(chat.requests, `reply`).mockResolvedValue(true);

        expect(send.intent.value).toBe(`answer`);
        expect(send.composerPlaceholder.value).toBe(`Pick above, or answer in your own words…`);
        chat.draft.value = `neither, why not both?`;
        chat.attachments.value = [CHIP];
        send.submit();
        await nextTick();

        expect(reply.mock.calls).toEqual([
            [`q1`, { kind: `question`, answers: { "Which style?": [`neither, why not both?`] }, attachments: { "Which style?": [CHIP.path] } }],
        ]);
        expect(say).not.toHaveBeenCalled();
        expect(chat.draft.value).toBe(``);
        expect(chat.attachments.value).toEqual([]);
        expect(host.pin).toHaveBeenCalledTimes(1);
    });

    it(`answers a page with the words, and gives them back when the answer did not land`, async () => {
        // path-literals: content, a page's stored path as the event carries it
        const page = { id: `p1`, title: `Pick a style`, path: `.intentic/records/artifacts/pages/c/p1.r0.html` };
        const { chat, say, send } = asking({ pageAsk: { requestId: `p1`, page, status: `pending` } });
        const reply = jest.spyOn(chat.requests, `reply`).mockResolvedValue(false);
        chat.draft.value = `none of them`;

        send.submit();
        await nextTick();

        expect(reply.mock.calls).toEqual([[`p1`, { kind: `page_ask`, value: `"none of them"` }]]);
        expect(say).not.toHaveBeenCalled();
        expect(chat.draft.value).toBe(`none of them`);
    });

    it(`does nothing on an empty press`, () => {
        const { chat, say, send } = asking({ question: { requestId: `q1`, questions: [QUESTION], status: `pending` } });
        const reply = jest.spyOn(chat.requests, `reply`).mockResolvedValue(true);

        send.submit();

        expect(send.canSend.value).toBe(false);
        expect(reply).not.toHaveBeenCalled();
        expect(say).not.toHaveBeenCalled();
    });
});

describe(`what intercepts a press`, () => {
    it(`places the words as the agent's when the voice is armed, and keeps them when the place is refused`, async () => {
        const { chat, host, say, send } = composerOf();
        const place = jest.spyOn(chat.transcript, `placeAsAgent`).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        host.voiceAgent.value = true;
        chat.draft.value = `I checked the tests.`;

        send.submit();
        await Promise.resolve();
        expect(chat.draft.value).toBe(`I checked the tests.`);
        expect(host.voiceAgent.value).toBe(true);

        send.submit();
        await Promise.resolve();
        await Promise.resolve();
        expect(place.mock.calls).toEqual([[`I checked the tests.`], [`I checked the tests.`]]);
        expect(chat.draft.value).toBe(``);
        // Speaking as the agent is a deliberate act each time.
        expect(host.voiceAgent.value).toBe(false);
        expect(say).not.toHaveBeenCalled();
    });

    it(`spends an armed edit in place of a message`, () => {
        const { chat, say, send } = composerOf();
        const rows: ChatMessage[] = [{ id: 1, role: `user`, text: `first`, rewindIndex: 0 }];
        chat.transcript.adopt(rows);
        chat.transcript.beginEdit(chat.transcript.messages.value[0]!);
        const submitEdit = jest.spyOn(chat.transcript, `submitEdit`).mockResolvedValue(true);
        chat.draft.value = `first, better`;

        send.submit();

        expect(submitEdit.mock.calls).toEqual([[`first, better`, [], undefined, undefined]]);
        expect(say).not.toHaveBeenCalled();
    });

    it(`lets a run-through badge take the press, and sends nothing of its own`, () => {
        const { chat, host, say, send } = composerOf();
        host.runThrough.claimSend.mockReturnValueOnce(true);
        chat.draft.value = `ship it`;

        send.submit();

        expect(host.runThrough.clearFailures).toHaveBeenCalledTimes(1);
        expect(say).not.toHaveBeenCalled();
        expect(chat.draft.value).toBe(`ship it`);
    });

    // Send sends, or it is disabled and says why: with nothing to send with, it no longer opens the model list (a fourth
    // door to it) but points at the account notice's one way on, keeping the words for the model once there is one.
    it(`sends nothing and opens nothing when nothing could answer: the press is disabled, Enter nudges the way on`, () => {
        const { chat, host, say, send } = composerOf();
        providerAccounts.value = { ...providerAccounts.value, claude: [] };
        chat.draft.value = `hello`;

        expect(send.canSend.value).toBe(false);
        expect(send.sendHint.value).toEqual({ title: `Connect a model`, note: `Your message waits here.` });
        send.submit();

        expect(host.nudgeConnect).toHaveBeenCalledTimes(1);
        expect(say).not.toHaveBeenCalled();
        expect(chat.draft.value).toBe(`hello`);
    });

    it(`does nothing while the sandbox can't be reached`, () => {
        const { chat, host, say, send } = composerOf();
        host.reachable.value = false;
        chat.draft.value = `hello`;

        send.submit();

        expect(say).not.toHaveBeenCalled();
        expect(chat.draft.value).toBe(`hello`);
        expect(send.sendHint.value).toEqual({ title: t(`chat.chatPane.sandboxBusy`), tone: `warning`, note: t(`chat.chatPane.keepTyping`) });
    });

    it(`continues a stopped turn when nothing is typed, leaving the recall ring alone`, async () => {
        const { chat, host, send } = composerOf();
        chat.recordedEnding.value = { reason: `stopped` };
        const continued = jest.spyOn(chat.turn, `continueTurn`).mockResolvedValue(undefined);
        const recalled = jest.spyOn(host.history.value, `record`);
        expect(send.continueStrip.value).toBe(true);
        expect(send.continueOffer.value).toBe(true);

        send.submit();
        await Promise.resolve();

        expect(continued).toHaveBeenCalledTimes(1);
        // Nothing was said, so Up has nothing new to bring back.
        expect(recalled).not.toHaveBeenCalled();
        expect(host.pin).toHaveBeenCalledTimes(1);
    });
});

describe(`what the composer says`, () => {
    it(`names Stop by what it will do to the turn`, () => {
        const { chat, host, send } = composerOf();
        runningTurn(chat.turn);
        expect(send.stopLabel.value).toBe(`Stop generating`);
        expect(send.stopHint.value).toEqual({ title: `Stop`, keys: `Esc` });
        host.mobile.value = true;
        expect(send.stopHint.value).toBe(`Stop`);

        chat.transcript.adopt([{ id: 1, role: `assistant`, text: ``, permission: { requestId: `p1`, toolName: `Bash`, status: `pending` } }]);
        expect(send.stopLabel.value).toBe(`Stop the turn`);
        expect(send.stopHint.value).toEqual({ title: `Stop turn`, note: `Discards request above` });
    });

    it(`keeps Send in the slot mid-turn only while the box holds something`, () => {
        const { chat, send } = composerOf();
        expect(send.sendShown.value).toBe(true);

        runningTurn(chat.turn);
        expect(send.sendShown.value).toBe(false);

        chat.draft.value = `and the footer`;
        expect(send.sendShown.value).toBe(true);
    });

    // A reader who cannot drive has no box (ChatPane's read-only line stands there); a press reaching the composer another
    // way (a key, the voice pause) sends nothing for them and leaves their words where they were.
    it(`sends nothing for a reader who cannot drive`, () => {
        const { chat, host, say, send } = composerOf();
        host.canDrive.value = false;
        chat.draft.value = `fix the footer`;

        send.submit();
        send.continueTurn();

        expect(say).not.toHaveBeenCalled();
        expect(chat.draft.value).toBe(`fix the footer`);
        host.canDrive.value = true;
        send.submit();
        expect(say).toHaveBeenCalledTimes(1);
    });
});

// These regressions start at the account stores: stubbing a reset on the view missed the subscription gap.
describe(`availability through the real selection`, () => {
    const SUBSCRIPTION_PAIRS: readonly (readonly [AgentProvider, AgentHarness])[] = [
        [`codex`, `native`], [`codex`, `claude-code`], [`codex`, `opencode`], [`gemini`, `native`],
        [`kimi`, `native`], [`kimi`, `codex`], [`kimi`, `opencode`], [`grok`, `claude-code`], [`grok`, `codex`],
    ];
    const pick = (chat: Conversation, provider: AgentProvider, harness: AgentHarness): void => {
        advertisedLoops.value = Object.fromEntries([`codex`, `gemini`, `kimi`, `grok`].map((id) => [id, loopsOf(id)]));
        chat.selection.apply({ kind: `set`, picks: { provider, harness, model: `test-model` } });
    };

    it.each(SUBSCRIPTION_PAIRS)(`books exhausted %s / %s on its subscription pool`, (provider, harness) => {
        const { chat, send, say, view } = composerOf();
        const at = Math.floor(Date.now() / 1000) + 3600;
        translatorAccounts.value = { ...translatorAccounts.value, [provider]: [{ name: `sub`, label: `Subscription`, usage: allowance(100, at) }] };
        // Native credentials with the opposite verdict must never lend their allowance to the subscription.
        providerAccounts.value = { ...providerAccounts.value, [provider]: [{ id: `native`, label: `Native`, connectedAt: 1, usage: allowance(0) }] };
        pick(chat, provider, harness);
        chat.draft.value = `follow up`;
        chat.attachments.value = [CHIP];
        const schedule = jest.spyOn(chat.turn, `schedule`).mockResolvedValue(undefined);
        expect(view.connected.value).toBe(true);
        expect(view.servingState.value).toEqual({ kind: `spent`, reopensAt: at });
        expect(send.intent.value).toBe(`scheduled`);
        send.submit();
        expect(schedule.mock.calls).toEqual([[`follow up`, { sendAt: at * 1000, sendAtReopen: true }, [{ name: CHIP.name, path: CHIP.path }], undefined]]);
        expect(say).not.toHaveBeenCalled();
    });

    it(`keeps a pool usable with any healthy subscription and books the earliest reset when all are spent`, () => {
        const { chat, send, say, view } = composerOf();
        const at = Math.floor(Date.now() / 1000) + 3600;
        const spent = { name: `spent`, label: `Spent`, usage: allowance(100, at) };
        translatorAccounts.value = { ...translatorAccounts.value, codex: [spent, { name: `ready`, label: `Ready`, usage: allowance(20) }] };
        pick(chat, `codex`, `native`);
        // A leftover native account/session pick does not pin translator balancing.
        chat.selection.state.value = { ...chat.selection.state.value, pickedAccount: `unrelated-native` };
        chat.draft.value = `first`;
        expect(view.servingState.value).toEqual({ kind: `ready`, room: 80 });
        expect(send.intent.value).toBe(`idle`);
        send.submit();
        expect(say.mock.calls).toEqual([[`first`, [], undefined]]);
        translatorAccounts.value = { ...translatorAccounts.value, codex: [spent, { name: `sooner`, label: `Sooner`, usage: allowance(100, at - 900) }] };
        expect(view.spentReopensAt.value).toBe(at - 900);
        translatorAccounts.value = { ...translatorAccounts.value, codex: [{ name: `no-clock`, label: `Unknown reset`, usage: allowance(100) }, spent] };
        expect(view.spentReopensAt.value).toBe(at);
        translatorAccounts.value = { ...translatorAccounts.value, codex: [spent, { name: `unmeasured`, label: `Unmeasured` }] };
        expect(view.servingState.value).toEqual({ kind: `unknown` });
        expect(send.intent.value).toBe(`idle`);
    });

    it(`ignores exhausted native credentials on a healthy subscription and follows loop switches`, () => {
        const { chat, send, view } = composerOf();
        const at = Math.floor(Date.now() / 1000) + 3600;
        providerAccounts.value = { ...providerAccounts.value, kimi: [{ id: `cli`, label: `CLI`, connectedAt: 1, variant: `kimi-cli`, usage: allowance(100, at) }] };
        translatorAccounts.value = { ...translatorAccounts.value, kimi: [{ name: `sub`, label: `Sub`, usage: allowance(10) }] };
        pick(chat, `kimi`, `codex`);
        chat.draft.value = `keep this draft`;
        expect(send.intent.value).toBe(`idle`);
        expect(view.servingState.value).toEqual({ kind: `ready`, room: 90 });
        chat.selection.apply({ kind: `set`, picks: { harness: `vendor` } });
        expect(send.intent.value).toBe(`scheduled`);
        expect(view.spentReopensAt.value).toBe(at);
        chat.selection.apply({ kind: `set`, picks: { harness: `opencode` } });
        expect(send.intent.value).toBe(`idle`);
        expect(chat.draft.value).toBe(`keep this draft`);
    });

    it(`reads a model-specific subscription refusal without blocking another model`, () => {
        const { chat, send } = composerOf();
        const at = Math.floor(Date.now() / 1000) + 3600;
        translatorAccounts.value = { ...translatorAccounts.value, codex: [{ name: `sub`, label: `Sub`, usage: {
            measuredAt: Date.now(),
            groups: [
                {
                    id: `plan`,
                    gates: `all`,
                    windows: [
                        { id: `plan:test`, gates: { models: [`test-model`] }, utilization: 10 },
                        { id: `plan:other`, gates: { models: [`other-model`] }, utilization: 20 },
                    ],
                },
            ],
        } }] };
        pick(chat, `codex`, `native`);
        providerRefusals.value = { codex: [{ kind: `limit`, message: `Model pool spent`, account: `sub`, model: `test-model`, at: Date.now(), resetsAt: at }] };
        chat.draft.value = `keep this draft`;
        expect(send.intent.value).toBe(`scheduled`);
        chat.selection.apply({ kind: `set`, picks: { model: `other-model` } });
        expect(send.intent.value).toBe(`idle`);
    });

    // The bare Enter keeps its stricter offer over the reading; the strip's own press goes, a quiet Try now past it
    // (pressWay.ts), as the words do: a reading lags the provider, and a refused try costs nothing.
    it.each([`no-reset`, `reauth`, `admin`] as const)(`sends text and an edit anyway on %s, naming the account, refusing the bare continuation and queue but not the strip's try`, (kind) => {
        const { chat, send, say, view } = composerOf();
        const entry = { id: `a1`, label: `Claude`, connectedAt: 1 };
        providerAccounts.value = { ...providerAccounts.value, claude: [{ ...entry,
            ...(kind === `no-reset` ? { usage: allowance(100) } : kind === `reauth` ? { needsReauth: true } : {
                seatRefusal: `Seat removed`,
            }),
        }] };
        const continued = jest.spyOn(chat.turn, `continueTurn`).mockResolvedValue(undefined);
        expect(view.servingState.value?.kind).toBe(kind === `no-reset` ? `spent` : `blocked`);
        const told = jest.spyOn(chat.selection.teller, `tell`).mockImplementation(() => undefined);
        chat.draft.value = `keep my words`;
        chat.attachments.value = [CHIP];
        // A reading lags the provider (a seat taken away and given back): the words go anyway, and the press says so.
        expect(send.canSend.value).toBe(true);
        expect(send.anyway.value).toBe(true);
        expect(send.refusal.value).toBeUndefined();
        const reading = kind === `no-reset` ? `Allowance exhausted` : kind === `reauth` ? `Reconnect account` : `Account access blocked`;
        expect(send.statusBlock.value).toBe(`${reading}, by the last reading. Send tries this account anyway, in case that reading is out of date.`);
        expect(send.sendHint.value).toMatchObject({ title: `Send anyway`, tone: `warning`, rows: [{ value: reading }] });
        send.submit();
        // Named, so the daemon tries the account rather than holding the turn or moving it elsewhere.
        expect(chat.selection.state.value).toMatchObject({ pickedAccount: `a1` });
        expect(told).toHaveBeenCalledWith(`a1`);
        expect(say).toHaveBeenCalledTimes(1);
        expect(say.mock.calls[0]?.[0]).toBe(`keep my words`);
        expect(chat.draft.value).toBe(``);
        chat.recordedEnding.value = { reason: `stopped`, held: { ran: true } };
        expect(send.continueOffer.value).toBe(false);
        expect(send.pickUpPressable.value).toBe(true);
        send.submit();
        expect(continued).not.toHaveBeenCalled();
        send.continueTurn();
        expect(continued).toHaveBeenCalledTimes(1);
        chat.queue.value = { revision: 1, paused: `refused`, items: [{ id: `m1`, text: `held`, voice: `person`, queuedAt: 1, revision: 1 }] };
        expect(send.canSend.value).toBe(false);
        send.submit();
        // An armed edit goes past the reading as the words do: it used to be refused outright, leaving a reader who knew
        // better no way to send it (2026-12-07).
        chat.transcript.adopt([{ id: 1, role: `user`, text: `original`, rewindIndex: 0 }, { id: 2, role: `assistant`, text: `answer` }]);
        chat.transcript.beginEdit(chat.transcript.messages.value[0]!);
        chat.draft.value = `replacement`;
        const submitEdit = jest.spyOn(chat.transcript, `submitEdit`).mockResolvedValue(true);
        expect(send.intent.value).toBe(`edit`);
        expect(send.refusal.value).toBeUndefined();
        expect(send.anyway.value).toBe(true);
        expect(send.canSend.value).toBe(true);
        send.submit();
        expect(submitEdit.mock.calls).toEqual([[`replacement`, [], undefined, undefined]]);
        expect(say).toHaveBeenCalledTimes(1);
        expect(continued).toHaveBeenCalledTimes(1);
    });

    // A known reset makes an armed edit wait for it as a send does, rewinding at the press (the send is its confirmation)
    // and booking the replacement; a time of the reader's own outranks the reset; Send now sends it now, naming the spent
    // account. It used to be refused in all three, the draft stuck behind "Edit waits for allowance" (2026-12-07).
    it(`books an armed edit for a known reset or a picked time, and sends it now on request`, () => {
        const at = Math.floor(Date.now() / 1000) + 3600;
        const { chat, host, send, say } = composerOf(at);
        jest.spyOn(chat.selection.teller, `tell`).mockImplementation(() => undefined);
        chat.transcript.adopt([{ id: 1, role: `user`, text: `original`, rewindIndex: 0 }, { id: 2, role: `assistant`, text: `answer` }]);
        chat.transcript.beginEdit(chat.transcript.messages.value[0]!);
        const submitEdit = jest.spyOn(chat.transcript, `submitEdit`).mockResolvedValue(true);
        chat.draft.value = `replacement`;
        expect(send.intent.value).toBe(`edit`);
        expect(send.refusal.value).toBeUndefined();
        expect(send.canSend.value).toBe(true);
        expect(send.waits.value).toBe(true);
        expect(send.scheduledKind.value).toBe(`reopen`);
        expect(send.scheduledLabel.value).toEqual(expect.any(String));
        expect(send.sendHint.value).toMatchObject({ title: `Replace now, send at reset` });
        send.submit();
        expect(host.armLimitResend).toHaveBeenCalledTimes(1);
        expect(submitEdit.mock.calls.at(-1)).toEqual([`replacement`, [], undefined, { sendAt: at * 1000, sendAtReopen: true }]);

        chat.draft.value = `replacement`;
        chat.sendLater.value = { kind: `at`, at: at * 1000 + 60_000 };
        expect(send.scheduledKind.value).toBe(`picked`);
        expect(send.sendHint.value).toMatchObject({ title: `Replace now, send later` });
        send.submit();
        expect(submitEdit.mock.calls.at(-1)).toEqual([`replacement`, [], undefined, { sendAt: at * 1000 + 60_000 }]);
        expect(chat.sendLater.value).toBeUndefined();

        chat.draft.value = `replacement`;
        send.submit({ now: true });
        expect(submitEdit.mock.calls.at(-1)).toEqual([`replacement`, [], undefined, undefined]);
        expect(chat.selection.state.value).toMatchObject({ pickedAccount: `a1` });
        expect(host.armLimitResend).toHaveBeenCalledTimes(1);
        expect(say).not.toHaveBeenCalled();
    });

    it(`allows deliberate later bookings and live feedback while a fresh immediate turn is blocked`, () => {
        const { chat, send, say } = composerOf();
        providerAccounts.value = { ...providerAccounts.value, claude: [{ id: `a1`, label: `Claude`, connectedAt: 1, needsReauth: true }] };
        chat.draft.value = `send after I reconnect`;
        chat.sendLater.value = { kind: `at`, at: Date.now() + 3600000 };
        const schedule = jest.spyOn(chat.turn, `schedule`).mockResolvedValue(undefined);
        expect(send.canSend.value).toBe(true);
        send.submit();
        expect(schedule).toHaveBeenCalledTimes(1);
        expect(say).not.toHaveBeenCalled();
        runningTurn(chat.turn);
        chat.draft.value = `feedback for the live turn`;
        expect(send.canSend.value).toBe(true);
    });
});
