import "@intentic/testing/dom";
import { STATE_DIR } from "@intentic/constants";
import type { ConversationQueue, QueuedMessage } from "@intentic/sandbox-contract/schemas/agent";
import { IconStub } from "@intentic/ui/testing";
import { type App, computed, createApp, type Directive, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { modelsHref } from "../../../../lib/routes/modelsPath";
import { NO_ATTENTION } from "../../../../models/agent-status/agentStatus-lanes";
import type { AgentStanding } from "../../../../models/agent-status/agentStatus-standing";
import { conversationView, PANE_VIEW } from "../../../../models/conversations/panel/useChat-view";
import { Conversation } from "../../../../models/conversations/session/conversation";
import type { ChatMessage } from "../../../../models/conversations/transcript/transcript";
import * as useSandboxOriginal from "../../../../client/sandbox/useSandbox";
import { resetSandboxScope } from "@intentic/extension-api";
import { providerAccounts, translatorAccounts } from "../../../../models/providers/providerAccounts";

// A message the sandbox held is drawn where the reader looks for what they just sent: their own prompt, with its
// picture, over ONE line that says it did not go out, why, and the one press that sends it. The notice, the bar and
// the card that each said a part of this are gone, so what is under test is that exactly one of each is on screen.

const SHOT = `${STATE_DIR}/records/artifacts/attachments/7f1c/image.png`;
const NOTES = `notes/plan.md`;

// Pictures resolve the way a sent prompt's do; a file that is not one has no picture to draw.
jest.doMock("../../drafts/attachmentPreviews", () => ({
    attachmentPreview: (path: string) => (path.endsWith(`.png`) ? `blob:${path}` : undefined),
    attachmentKind: (path: string) => (path.endsWith(`.png`) ? `image` : undefined),
    attachmentAudio: () => undefined,
}));
jest.doMock("../../drafts/attachmentQuickLooks", () => ({ attachmentQuickLook: () => undefined }));

// A 16 GiB box a connected device can reshape, on a 64 GiB engine: room for the raise's 4 GiB step.
jest.doMock("../../../../models/sandbox/devices/useSelfResources", () => ({
    useSelfResources: () => ({
        slug: computed(() => `box`),
        current: computed(() => ({ memoryBytes: 16 * 1024 ** 3 })),
        engine: computed(() => ({ memoryBytes: 64 * 1024 ** 3, cpus: 8 })),
        reshapable: computed(() => true),
        applying: ref(false),
        failure: ref(undefined),
        apply: async () => undefined,
    }),
}));

// This conversation's own answer to the memory wall, as the roster carries it, and the writer its question calls. The
// sandbox's settings are not loaded, so the wall's own default answers for it (turnBreak.ts).
const memoryOverride = ref<`wait` | `resend` | undefined>();
const setBreakPolicy = jest.fn(async () => undefined);
jest.doMock("../../../../models/fleet/useAgents", () => ({
    useAgents: () => ({
        agentById: () => (memoryOverride.value === undefined ? undefined : { memoryPolicy: memoryOverride.value }),
        setBreakPolicy,
        // No other agent to wait for: the send-later panel lists none.
        fleet: computed(() => []),
    }),
}));
jest.doMock("../../../../models/sandbox/useSandboxSettings", () => ({ useSandboxSettings: () => ({ settings: computed(() => undefined) }) }));
// Reachable, so the question can be answered: the state the press and the answer are both about.
const realUseSandbox = useSandboxOriginal.useSandbox;
jest.doMock("../../../../client/sandbox/useSandbox", () => ({
    ...useSandboxOriginal,
    useSandbox: () => ({ ...realUseSandbox(), reachable: computed(() => true) }),
}));

const { default: ChatHeldMessages } = await import("./ChatHeldMessages.vue");

// What the sandbox writes when it turns a person's message away for memory (transcript-fold's heldRow).
const MEMORY_TEXT =
    `Sandbox memory is low: 12.4 GiB resident + 3.6 GiB swapped, against 18.0 GiB, and 1.0 GiB held for work that just started. ` +
    `Starting another agent now can slow the running ones down, and if memory runs out, the system kills processes to free it. ` +
    `Your message is held: send it again to start anyway.`;
const memoryRow = (noticeAction: `sendAnyway` | `sandboxMemory` = `sandboxMemory`): ChatMessage => ({
    id: 3,
    role: `notice`,
    text: MEMORY_TEXT,
    noticeAction,
});
const SENT: ChatMessage[] = [
    { id: 1, role: `user`, text: `Give the sweep a summary card` },
    { id: 2, role: `assistant`, text: `Added the card.` },
];
const held = (overrides: Partial<QueuedMessage> = {}): QueuedMessage => ({
    id: `m1`,
    text: `We should be consistent and always use the same icon for "attention".`,
    attachments: [SHOT],
    voice: `person`,
    queuedAt: 1_000,
    revision: 2,
    ...overrides,
});

// The reason's hover for MEMORY_TEXT: the sandbox's figures, as a card, not its sentence.
const READING_TIP = {
    title: `Memory low`,
    tone: `warning`,
    rows: [
        { label: `In RAM`, value: `12.4 GiB` },
        { label: `Swapped`, value: `3.6 GiB` },
        { label: `Limit`, value: `18.0 GiB` },
        { label: `Reserved`, value: `1.0 GiB` },
    ],
};

// Every hover label a mount asks for, by the element it hangs on: what a reader gets without pressing anything.
const tips = new WeakMap<Element, unknown>();
const tooltip: Directive = {
    mounted: (element, binding) => void tips.set(element, binding.value),
    updated: (element, binding) => void tips.set(element, binding.value),
};

let app: App | undefined;
// The board's card for the chat, where a test says what it reports about the last turn.
// `spentReopensAt` stands for the account the chat runs on reading spent, with that reopen (epoch s).
const mount = (
    chat: Conversation,
    props: Record<string, unknown> = {},
    card?: Pick<AgentStanding, `failureCode` | `failure`>,
    spentReopensAt?: number,
): HTMLElement => {
    const element = document.createElement(`div`);
    document.body.append(element);
    app = createApp({ render: () => h(ChatHeldMessages, props) });
    const view = conversationView(
        computed(() => chat),
        card === undefined ? undefined : () => ({ status: `error`, attention: NO_ATTENTION, ...card }),
    );
    app.provide(PANE_VIEW, spentReopensAt === undefined ? view : { ...view, spentReopensAt: computed(() => spentReopensAt) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, tooltip);
    app.mount(element);
    return element;
};

const chatHolding = (queue: Omit<ConversationQueue, `revision`>, rows: ChatMessage[] = [...SENT, memoryRow()]): Conversation => {
    const chat = new Conversation(`c1`);
    chat.transcript.adopt(rows);
    chat.queue.value = { revision: 2, ...queue };
    return chat;
};

const buttons = (element: HTMLElement): HTMLButtonElement[] => [...element.querySelectorAll<HTMLButtonElement>(`button`)];
const pressNamed = (element: HTMLElement, text: string): HTMLButtonElement[] =>
    buttons(element).filter((button) => button.textContent?.trim() === text);
// The line as it reads: its parts stand apart by the row's gap, not by spaces in the text.
const statusLine = (element: HTMLElement): string =>
    [...(element.querySelector(`[role="status"]`)?.children ?? [])].map((part) => part.textContent?.trim() ?? ``).join(` `);
// A press that awaits the daemon settles a tick after it lands, and the row redraws on the one after.
const settled = async (): Promise<void> => {
    await Promise.resolve();
    await nextTick();
};

afterEach(() => {
    memoryOverride.value = undefined;
    setBreakPolicy.mockClear();
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

describe(`a message the sandbox held for low memory`, () => {
    it(`stands as the prompt it was, picture and all, over one line saying it did not go out and why`, async () => {
        const element = mount(chatHolding({ items: [held()], paused: `refused` }));
        await nextTick();

        expect(element.querySelector(`.chat-surface-held`)?.textContent?.trim()).toBe(
            `We should be consistent and always use the same icon for "attention".`,
        );
        expect(element.querySelector<HTMLImageElement>(`img`)?.getAttribute(`src`)).toBe(`blob:${SHOT}`);
        expect(element.querySelector(`img`)?.getAttribute(`alt`)).toBe(`image.png`);
        expect(statusLine(element)).toBe(`Not sent · Low memory`);
    });

    it(`offers one press to send it, which lets the queue go and asks nothing else`, async () => {
        const chat = chatHolding({ items: [held()], paused: `refused` });
        const resume = jest.spyOn(chat.turn, `resume`).mockResolvedValue(undefined);
        const element = mount(chat);
        await nextTick();

        expect(pressNamed(element, `Send anyway`)).toHaveLength(1);
        expect(pressNamed(element, `Resume`)).toHaveLength(0);
        pressNamed(element, `Send anyway`)[0]!.click();

        expect(resume).toHaveBeenCalledTimes(1);
    });

    // The numbers and the stakes are still there, a hover away, on the words each belongs to.
    it(`keeps the sandbox's figures on the reason and the stakes on the press`, async () => {
        const element = mount(chatHolding({ items: [held()], paused: `refused` }));
        await nextTick();

        const reason = [...element.querySelectorAll(`[role="status"] span`)].find((span) => span.textContent?.trim() === `Low memory`)!;
        expect(tips.get(reason)).toEqual(READING_TIP);
        expect(tips.get(pressNamed(element, `Send anyway`)[0]!)).toEqual({
            title: `Starts now`,
            tone: `warning`,
            note: `Risk: slowdown, killed processes`,
        });
    });

    // 2026-10-17: a message held for memory on an account spent until 05:00 offered only Send anyway, which the allowance
    // could only refuse. Whatever held it, a spent account's reopen ahead makes booking it the solid press, and Send
    // anyway steps back to a quiet one that keeps its own stakes on hover.
    it(`books it for a spent account's reopen, Send anyway stepping back to a quiet press`, async () => {
        const reopensAt = Math.round(Date.now() / 1_000) + 8 * 3_600;
        const chat = chatHolding({ items: [held()], paused: `refused` });
        const reschedule = jest.spyOn(chat.turn, `reschedule`).mockResolvedValue(true);
        const resume = jest.spyOn(chat.turn, `resume`).mockResolvedValue(undefined);
        const element = mount(chat, {}, undefined, reopensAt);
        await nextTick();

        expect(statusLine(element)).toBe(`Not sent · Low memory`);
        const later = buttons(element).find((button) => button.textContent?.trim().startsWith(`Send at`) === true);
        expect(later?.textContent?.trim()).toMatch(/^Send at \S/u);
        const anyway = pressNamed(element, `Send anyway`)[0]!;
        expect(tips.get(anyway)).toEqual({ title: `Starts now`, tone: `warning`, note: `Risk: slowdown, killed processes` });

        later!.click();
        await settled();
        expect(reschedule.mock.calls).toEqual([[{ sendAt: reopensAt * 1_000, sendAtReopen: true }, [`m1`]]]);
        expect(resume).not.toHaveBeenCalled();
    });

    it(`offers the raise beside the send only on a hold that named its ceiling`, async () => {
        const named = mount(chatHolding({ items: [held()], paused: `refused` }));
        await nextTick();
        // 16 GiB now plus the 4 GiB step, well under the engine's 64.
        expect(pressNamed(named, `Raise to 20 GiB`)).toHaveLength(1);
        app?.unmount();

        const unnamed = mount(chatHolding({ items: [held()], paused: `refused` }, [...SENT, memoryRow(`sendAnyway`)]));
        await nextTick();
        expect(buttons(unnamed).some((button) => button.textContent?.startsWith(`Raise to`) === true)).toBe(false);
        expect(pressNamed(unnamed, `Send anyway`)).toHaveLength(1);
    });

    // Editing happens in the composer, never in a second box here: the one door takes the message out of the queue, and
    // TurnClient.takenBack puts its words, files and booking back where they were written.
    it(`gives each held message one door, Edit, which takes it back into the composer`, async () => {
        const chat = chatHolding({ items: [held()], paused: `refused` });
        const unqueue = jest.spyOn(chat.turn, `unqueue`).mockResolvedValue(true);
        const element = mount(chat);
        await nextTick();

        expect(element.querySelector(`button[aria-label="Take back waiting message"]`)).toBeNull();
        element.querySelector<HTMLButtonElement>(`button[aria-label="Edit waiting message"]`)!.click();
        await settled();
        expect(unqueue.mock.calls).toEqual([[held()]]);
        expect(element.querySelector(`textarea`)).toBeNull();
    });

    // The refusal's row lasts a minute (a turn that ran nothing is never recorded): opened later, the chat still says
    // why, from the board's card, and still offers the one press. The raise needs the row's ceiling, so it waits for one.
    it(`still says it was memory when the chat is opened after the refusal's row is gone`, async () => {
        const chat = chatHolding({ items: [held()], paused: `refused` }, SENT);
        const resume = jest.spyOn(chat.turn, `resume`).mockResolvedValue(undefined);
        const element = mount(chat, {}, { failureCode: `sandbox-memory-low`, failure: MEMORY_TEXT });
        await nextTick();

        expect(statusLine(element)).toBe(`Not sent · Low memory`);
        const reason = [...element.querySelectorAll(`[role="status"] span`)].find((span) => span.textContent?.trim() === `Low memory`)!;
        expect(tips.get(reason)).toEqual(READING_TIP);
        expect(buttons(element).some((button) => button.textContent?.startsWith(`Raise to`) === true)).toBe(false);
        pressNamed(element, `Send anyway`)[0]!.click();
        expect(resume).toHaveBeenCalledTimes(1);
    });

    it(`names a file that is not a picture by its name, on the quick bar's one-line row`, async () => {
        const element = mount(chatHolding({ items: [held({ attachments: [SHOT, NOTES] })], paused: `refused` }), { compact: true });
        await nextTick();

        expect(element.querySelectorAll(`img`)).toHaveLength(1);
        expect(element.textContent).toContain(`plan.md`);
        expect(statusLine(element)).toBe(`Not sent · Low memory`);
    });
});

// The answers to the memory wall, as the segmented control draws them: role="tab", one selected at a time.
const answerPills = (element: HTMLElement): HTMLButtonElement[] => [...element.querySelectorAll<HTMLButtonElement>(`button[role="tab"]`)];
const armedAnswer = (element: HTMLElement): string | undefined =>
    answerPills(element)
        .find((pill) => pill.getAttribute(`aria-selected`) === `true`)
        ?.textContent?.trim();

// What happens next, asked as a spent allowance's card asks it (the same control, the same words), but on the held line
// itself, beside the press it is the other way to: as a row of its own, with "Next" and a sentence after it, it doubled
// the line.
describe(`what happens next to a message held for low memory`, () => {
    it(`asks it on the line, sending once memory frees up unless the chat said to wait`, async () => {
        const element = mount(chatHolding({ items: [held()], paused: `refused` }));
        await nextTick();

        const line = element.querySelector(`[data-held-press]`)!;
        expect(answerPills(element).every((pill) => line.contains(pill))).toBe(true);
        expect(line.contains(pressNamed(element, `Send anyway`)[0]!)).toBe(true);
        expect(answerPills(element).map((pill) => pill.textContent?.trim())).toEqual([`Wait for me`, `Send when memory frees`]);
        expect(armedAnswer(element)).toBe(`Send when memory frees`);
        expect(element.textContent).not.toContain(`Next`);
        expect(element.textContent).not.toContain(`Goes by itself`);
        app?.unmount();

        memoryOverride.value = `wait`;
        const waiting = mount(chatHolding({ items: [held()], paused: `refused` }));
        await nextTick();
        expect(armedAnswer(waiting)).toBe(`Wait for me`);
    });

    // The sandbox's own answer is no override: writing it clears the chat's, so the chat keeps following the sandbox.
    it(`writes this chat's own answer, and clears it when it is the sandbox's`, async () => {
        const element = mount(chatHolding({ items: [held()], paused: `refused` }));
        await nextTick();

        answerPills(element)
            .find((pill) => pill.textContent?.trim() === `Wait for me`)!
            .click();
        await settled();
        expect(setBreakPolicy).toHaveBeenLastCalledWith(`c1`, `memory`, `wait`);

        answerPills(element)
            .find((pill) => pill.textContent?.trim() === `Send when memory frees`)!
            .click();
        await settled();
        expect(setBreakPolicy).toHaveBeenLastCalledWith(`c1`, `memory`, null);
    });

    it(`asks nothing under a hold memory did not make`, async () => {
        const stopped = mount(
            chatHolding({ items: [held({ attachments: [] })], paused: `stopped` }, [...SENT, { id: 3, role: `notice`, text: `Stopped.` }]),
        );
        await nextTick();
        expect(answerPills(stopped)).toHaveLength(0);
    });
});

describe(`the other holds, drawn the same way`, () => {
    it(`says a stop held it, and sends it now`, async () => {
        const chat = chatHolding({ items: [held({ attachments: [] })], paused: `stopped` }, [...SENT, { id: 3, role: `notice`, text: `Stopped.` }]);
        const resume = jest.spyOn(chat.turn, `resume`).mockResolvedValue(undefined);
        const element = mount(chat);
        await nextTick();

        expect(statusLine(element)).toBe(`Not sent · The turn was stopped`);
        pressNamed(element, `Send now`)[0]!.click();
        expect(resume).toHaveBeenCalledTimes(1);
        expect(pressNamed(element, `Send anyway`)).toHaveLength(0);
    });

    // On a spent account, Send now is refused before anything runs: the line's solid press books what the stop held for
    // the reopen, and sending now stays a quiet press that says the allowance may refuse it.
    it(`books what a stop held for a spent account's reopen, keeping Send now as the quiet try`, async () => {
        const reopensAt = Math.round(Date.now() / 1_000) + 6 * 3_600;
        const chat = chatHolding({ items: [held({ attachments: [] })], paused: `stopped` }, [...SENT, { id: 3, role: `notice`, text: `Stopped.` }]);
        const reschedule = jest.spyOn(chat.turn, `reschedule`).mockResolvedValue(true);
        const resume = jest.spyOn(chat.turn, `resume`).mockResolvedValue(undefined);
        const element = mount(chat, {}, undefined, reopensAt);
        await nextTick();

        const later = buttons(element).find((button) => button.textContent?.trim().startsWith(`Send at`) === true);
        expect(later).toEqual(expect.any(Object));
        const now = pressNamed(element, `Send now`)[0]!;
        expect(tips.get(now)).toEqual({ title: `Send it now instead`, note: `The allowance may still be spent, and refuse it` });

        later!.click();
        await settled();
        expect(reschedule.mock.calls).toEqual([[{ sendAt: reopensAt * 1_000, sendAtReopen: true }, [`m1`]]]);
        expect(resume).not.toHaveBeenCalled();
    });

    // The refusal's own row stays above with its specific reason; the held message's line only says it did not go.
    it(`says another refusal held it, and sends it again`, async () => {
        const refusal: ChatMessage = {
            id: 3,
            role: `notice`,
            text: `Today's free trial allowance is spent. Your message was not delivered: it is held for you to send again.`,
        };
        const element = mount(chatHolding({ items: [held()], paused: `refused` }, [...SENT, refusal]));
        await nextTick();

        expect(statusLine(element)).toBe(`Not sent · Refused before it ran`);
        expect(pressNamed(element, `Send again`)).toHaveLength(1);
        expect(buttons(element).some((button) => button.textContent?.startsWith(`Raise to`) === true)).toBe(false);
    });

    // The free trial could not answer (busy past the sandbox's own retries, no model for the pick, or spent for today):
    // the words are kept, and connecting a model of the reader's own is the bright way to an answer.
    it.each([`trial-unavailable`, `trial-model-unavailable`, `trial-exhausted`])(
        `says the free trial could not answer (%s), keeps the words, and offers Connect a model first`,
        async (failureCode) => {
            const chat = chatHolding({ items: [held()], paused: `refused` }, SENT);
            const resume = jest.spyOn(chat.turn, `resume`).mockResolvedValue(undefined);
            const element = document.createElement(`div`);
            document.body.append(element);
            app = createApp({ render: () => h(ChatHeldMessages) });
            app.provide(
                PANE_VIEW,
                conversationView(
                    computed(() => chat),
                    () => ({ status: `error`, attention: NO_ATTENTION, failureCode, failure: `The free trial is busy.` }),
                ),
            );
            app.component(`Icon`, IconStub);
            app.directive(`tooltip`, tooltip);
            app.use(createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] }));
            app.mount(element);
            await nextTick();

            expect(statusLine(element)).toBe(`Not sent · The free trial couldn't answer. Your message is kept`);
            expect(element.textContent).toContain(`always use the same icon`);
            const connect = element.querySelector(`[data-held-connect-model]`);
            expect(connect?.textContent?.trim()).toBe(`Connect a model`);
            expect(connect?.getAttribute(`href`)).toBe(modelsHref());
            pressNamed(element, `Send again`)[0]!.click();
            expect(resume.mock.calls).toEqual([[[`m1`]]]);
        },
    );

    // The daemon says a short disk once per conversation, so the press goes past it rather than asking the same again.
    it(`offers to send past a short disk`, async () => {
        const refusal: ChatMessage = { id: 3, role: `notice`, text: `The sandbox's disk has 7.2 GB free.` };
        const element = mount(chatHolding({ items: [held()], paused: `refused` }, [...SENT, refusal]), {}, {
            failureCode: `sandbox-disk-low`,
            failure: refusal.text,
        });
        await nextTick();

        expect(statusLine(element)).toBe(`Not sent · Refused before it ran`);
        expect(pressNamed(element, `Send anyway`)).toHaveLength(1);
        expect(pressNamed(element, `Send again`)).toHaveLength(0);
    });

    it(`draws nothing while what waits will go by itself, or nothing waits`, async () => {
        const going = mount(chatHolding({ items: [held()] }));
        await nextTick();
        expect(going.textContent?.trim()).toBe(``);
        app?.unmount();

        const empty = mount(chatHolding({ items: [], paused: `refused` }));
        await nextTick();
        expect(empty.textContent?.trim()).toBe(``);
    });

    it(`marks a message nobody typed by who sent it, and offers it no edit, only its removal`, async () => {
        const element = mount(chatHolding({ items: [held({ voice: `agent`, attachments: [] })], paused: `stopped` }));
        await nextTick();

        expect(element.textContent).toContain(`From another agent`);
        expect(element.querySelector(`button[aria-label="Edit waiting message"]`)).toBeNull();
        expect(element.querySelector(`button[aria-label="Remove waiting message"]`)?.tagName).toBe(`BUTTON`);
    });
});

// The composer's scheduled send, booked for when a spent allowance reopens: the reader's own choice, so it reads as a
// booking with its time, not as a message that failed, and its one press sends it sooner. These queues are booked as a
// whole, the queue's `until` or `after` and none on the message, as a sandbox older than per-message bookings keeps them:
// drawn exactly as before, every message under the queue's one booking.
describe(`a scheduled send`, () => {
    // Booked for a spent account's reopen, then the chat moved to an account with room: nothing else on screen ties
    // "sends Wed 00:10" to the account that was spent, so the message sat out a day for an allowance nobody needed.
    describe(`booked for an allowance the chat no longer runs on`, () => {
        const reopens = Math.round(Date.now() / 1_000) + 26 * 3_600;
        const kept = providerAccounts.value;
        // A reading of the weekly pool at `percent`, reopening when the booking does.
        const weekly = (percent: number) => ({
            measuredAt: Date.now(),
            groups: [{ id: `plan`, gates: `all` as const, windows: [{ id: `plan:7d`, periodSeconds: 7 * 86_400, utilization: percent, resetsAt: reopens, gates: `all` as const }] }],
        });
        beforeEach(() => {
            providerAccounts.value = {
                ...kept,
                claude: [
                    { id: `pro`, label: `Claude Pro`, connectedAt: 0, usage: weekly(100) },
                    { id: `max`, label: `Claude Max`, connectedAt: 0, usage: weekly(50) },
                ],
            };
        });
        afterEach(() => {
            providerAccounts.value = kept;
        });
        // The sandbox keeps why it was booked (`reopenOf`); without it the booking is a time somebody chose.
        const PRO = { agent: `claude`, account: `pro` } as const;
        const bookedOn = (account: string, reopenOf: QueuedMessage[`reopenOf`] | null = PRO): Conversation => {
            const why = reopenOf === null ? {} : { reopenOf };
            const chat = chatHolding(
                { items: [held({ attachments: [], until: reopens * 1_000, ...why })], paused: `scheduled`, until: reopens * 1_000 },
                SENT,
            );
            chat.selection.apply({ kind: `set`, picks: { provider: `claude`, model: `claude-sonnet-5`, account } });
            return chat;
        };

        it(`says so with both names, beside its Send now`, async () => {
            const element = mount(bookedOn(`max`));
            await nextTick();

            expect(element.textContent).toContain(`Booked for when Claude Pro reopens, but Claude Max, which this chat runs on now, has room`);
            expect(pressNamed(element, `Send now`)).toHaveLength(1);
        });

        it(`says nothing while the chat still runs on the spent account`, async () => {
            const element = mount(bookedOn(`pro`));
            await nextTick();

            expect(element.textContent).not.toContain(`has room`);
        });

        // The bug this pins (2026-10-20): the reason was guessed from the instant, so a time the reader chose that fell
        // within a minute of a reopen read as an allowance's wait.
        it(`says nothing for a time somebody chose, however close it falls to a reopen`, async () => {
            const element = mount(bookedOn(`max`, null));
            await nextTick();

            expect(element.textContent).not.toContain(`Booked for when`);
        });

        it(`says the account it waited for has room again when it reopened early`, async () => {
            providerAccounts.value = { ...kept, claude: [{ id: `pro`, label: `Claude Pro`, connectedAt: 0, usage: weekly(20) }] };
            const element = mount(bookedOn(`pro`));
            await nextTick();

            expect(element.textContent).toContain(`Booked for when Claude Pro reopens, and it has room again: Send now sends it.`);
        });


    });

    // Words go by themselves on the pick they were sent under; a pick moves them, and where it did not (another window's
    // pick, a refused move) the line says where they go, with the press that moves them (2026-10-20).
    describe(`waiting to go somewhere the composer does not point`, () => {
        const waitingOn = (serves: QueuedMessage[`serves`]): Conversation => {
            const until = Date.now() + 3_600_000;
            const chat = chatHolding({ items: [held({ attachments: [], until, serves })], paused: `scheduled`, until }, SENT);
            chat.selection.apply({ kind: `set`, picks: { provider: `codex`, harness: `native`, model: `gpt-6` } });
            return chat;
        };

        it(`names where the words go and where the composer is, with the press that moves them`, async () => {
            const element = mount(waitingOn({ agent: `claude`, harness: `native`, model: `claude-opus-5` }));
            await nextTick();

            expect(element.textContent).toMatch(/Waiting to go on Claude Code · .+\. The composer is on Codex · .+\./u);
            expect(pressNamed(element, `Move it there`)).toHaveLength(1);
        });

        it(`says nothing where they already go where the composer points, or where the sandbox does not say`, async () => {
            const same = mount(waitingOn({ agent: `codex`, harness: `native`, model: `gpt-6` }));
            const unknown = mount(waitingOn(undefined));
            await nextTick();

            expect(same.textContent).not.toContain(`Waiting to go on`);
            expect(same.textContent).not.toContain(`Goes on`);
            expect(unknown.textContent).not.toContain(`Waiting to go on`);
        });

        // A booked first message has nothing above it to say which model answers it, and a switch there changed
        // nothing on screen but the pill.
        it(`says where they go on a chat with nothing in it yet, even where the composer agrees`, async () => {
            const until = Date.now() + 3_600_000;
            const chat = chatHolding({ items: [held({ attachments: [], until, serves: { agent: `codex`, harness: `native`, model: `gpt-6` } })], paused: `scheduled`, until }, []);
            chat.selection.apply({ kind: `set`, picks: { provider: `codex`, harness: `native`, model: `gpt-6` } });
            const element = mount(chat);
            await nextTick();

            expect(element.textContent).toMatch(/Goes on Codex · .+\./u);
        });
    });

    it(`reads as scheduled with the time it goes, with no warning and nothing about a refusal`, async () => {
        const until = Date.now() + 40 * 60 * 1_000 + 30_000;
        const element = mount(chatHolding({ items: [held({ attachments: [] })], paused: `scheduled`, until }, SENT));
        await nextTick();

        expect(element.querySelector(`.chat-surface-held`)?.textContent?.trim()).toBe(
            `We should be consistent and always use the same icon for "attention".`,
        );
        expect(statusLine(element)).toMatch(/^Scheduled · sends in about 4[01] min$/u);
        expect(element.querySelector(`.text-warning`)).toBeNull();
    });

    it(`draws every message of a queue booked as a whole under its one line, with one Change and one Send now`, async () => {
        const until = Date.now() + 40 * 60 * 1_000 + 30_000;
        const chat = chatHolding(
            { items: [held({ attachments: [] }), held({ id: `m2`, text: `and the docs`, attachments: [] })], paused: `scheduled`, until },
            SENT,
        );
        const resume = jest.spyOn(chat.turn, `resume`).mockResolvedValue(undefined);
        const element = mount(chat);
        await nextTick();

        expect(element.querySelectorAll(`.chat-surface-held`)).toHaveLength(2);
        expect(element.querySelectorAll(`[role="status"]`)).toHaveLength(1);
        expect(statusLine(element)).toMatch(/^Scheduled · sends in about 4[01] min$/u);
        expect(pressNamed(element, `Change`)).toHaveLength(1);
        pressNamed(element, `Send now`)[0]!.click();
        // Both named; the client sends an older sandbox no ids (turnClient.test.ts), and it lets its whole queue go.
        expect(resume.mock.calls).toEqual([[[`m1`, `m2`]]]);
    });

    it(`offers Send now, which lets it go before its time, saying the allowance may still refuse it`, async () => {
        const chat = chatHolding({ items: [held({ attachments: [] })], paused: `scheduled`, until: Date.now() + 60_000 }, SENT);
        const resume = jest.spyOn(chat.turn, `resume`).mockResolvedValue(undefined);
        const element = mount(chat, {}, undefined, Math.round(Date.now() / 1_000) + 60);
        await nextTick();

        const [press] = pressNamed(element, `Send now`);
        expect(tips.get(press!)).toEqual({ title: `Send it now instead`, note: `The allowance may still be spent, and refuse it` });
        press!.click();
        expect(resume).toHaveBeenCalledTimes(1);
    });

    // A time the reader picked rather than an allowance's reopen: going sooner costs nothing to say, and it can be re-timed.
    it(`offers Send now and Change for a time the reader picked, saying only that it goes now`, async () => {
        const element = mount(chatHolding({ items: [held({ attachments: [] })], paused: `scheduled`, until: Date.now() + 60_000 }, SENT));
        await nextTick();

        const [press] = pressNamed(element, `Send now`);
        expect(tips.get(press!)).toEqual({ title: `Send it now instead`, note: `It goes now rather than at its time.` });
        expect(pressNamed(element, `Change`)).toHaveLength(1);
    });

    it(`says it waits for another agent's land, and that it goes without that work if sent now`, async () => {
        const element = mount(chatHolding({ items: [held({ attachments: [] })], paused: `scheduled`, after: `gone-fox` }, SENT));
        await nextTick();

        // No card names that agent any more: it is gone, and nothing of it will land by itself.
        expect(statusLine(element)).toBe(`Scheduled · waits for an agent that is gone`);
        const [press] = pressNamed(element, `Send now`);
        expect(tips.get(press!)).toEqual({ title: `Send it now instead`, note: `It goes without waiting for that agent's work.` });
    });

    it(`says it is going once its time has come, while the sandbox lets it go`, async () => {
        const element = mount(chatHolding({ items: [held({ attachments: [] })], paused: `scheduled`, until: Date.now() - 1 }, SENT));
        await nextTick();

        expect(statusLine(element)).toBe(`Scheduled · sends in a moment`);
    });
});

// The free trial turned the words away as busy, and the sandbox books them to go again by itself (the daemon's
// trial-retry.ts): the line says so, with which try, and offers a model of the reader's own beside Send now.
describe(`words the busy free trial turned away, sent again by the sandbox`, () => {
    it(`says the trial is busy and when it retries, which try, with Connect a model and Send now`, async () => {
        const until = Date.now() + 40_500;
        const chat = chatHolding({ items: [held({ attachments: [], until, trialRetry: { made: 2, max: 3 } })], paused: `scheduled`, until }, SENT);
        const resume = jest.spyOn(chat.turn, `resume`).mockResolvedValue(undefined);
        const element = document.createElement(`div`);
        document.body.append(element);
        const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] });
        app = createApp({ render: () => h(ChatHeldMessages) });
        app.provide(PANE_VIEW, conversationView(computed(() => chat)));
        app.component(`Icon`, IconStub);
        app.directive(`tooltip`, tooltip);
        app.use(router);
        app.mount(element);
        await nextTick();

        expect(statusLine(element)).toMatch(/^Free trial busy · retrying in about 4[01]s \(try 2 of 3\)$/u);
        expect(element.querySelector(`a`)?.textContent?.trim()).toBe(`Connect a model`);
        pressNamed(element, `Send now`)[0]!.click();
        expect(resume.mock.calls).toEqual([[[`m1`]]]);
    });

    it(`says it retries in a moment once its time has come`, async () => {
        const until = Date.now() - 1;
        const element = document.createElement(`div`);
        document.body.append(element);
        const chat = chatHolding({ items: [held({ attachments: [], until, trialRetry: { made: 1, max: 3 } })], paused: `scheduled`, until }, SENT);
        app = createApp({ render: () => h(ChatHeldMessages) });
        app.provide(PANE_VIEW, conversationView(computed(() => chat)));
        app.component(`Icon`, IconStub);
        app.directive(`tooltip`, tooltip);
        app.use(createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] }));
        app.mount(element);
        await nextTick();

        expect(statusLine(element)).toBe(`Free trial busy · retrying in a moment (try 1 of 3)`);
    });
});

// Each message carries its own booking (2026-10-06): the queue once held one for all of them, so booking a second
// message re-timed the first and both bubbles said the second's time. Each booked message now reads its own time,
// with its own Change and Send now, and a Stop's hold beside them keeps its one line and its one press.
describe(`messages booked each on its own`, () => {
    const HOUR = 60 * 60 * 1_000;
    const lines = (element: HTMLElement): string[] =>
        [...element.querySelectorAll(`[role="status"]`)].map((line) => [...line.children].map((part) => part.textContent?.trim() ?? ``).join(` `));

    it(`reads each booked message's own time, with its own Change and Send now`, async () => {
        const soon = Date.now() + 40 * 60 * 1_000 + 30_000;
        const late = Date.now() + 24 * HOUR;
        const chat = chatHolding(
            {
                items: [
                    held({ id: `m1`, text: `do the thing`, attachments: [], until: soon }),
                    held({ id: `m2`, text: `second thing`, attachments: [], until: late }),
                ],
                paused: `scheduled`,
                until: soon,
            },
            SENT,
        );
        const resume = jest.spyOn(chat.turn, `resume`).mockResolvedValue(undefined);
        const element = mount(chat);
        await nextTick();

        const [first, second] = lines(element);
        expect(first).toMatch(/^Scheduled · sends in about 4[01] min$/u);
        expect(second).toMatch(/^Scheduled · sends .+$/u);
        expect(second).not.toBe(first);
        expect(pressNamed(element, `Change`)).toHaveLength(2);
        expect(pressNamed(element, `Send now`)).toHaveLength(2);
        pressNamed(element, `Send now`)[1]!.click();
        expect(resume.mock.calls).toEqual([[[`m2`]]]);
    });

    it(`holds a stopped message on its own line beside a booked one, and Resume lets only the stopped one go`, async () => {
        const chat = chatHolding(
            {
                items: [
                    held({ id: `m1`, text: `and the docs`, attachments: [] }),
                    held({ id: `m2`, text: `then tag it`, attachments: [], until: Date.now() + HOUR }),
                ],
                paused: `stopped`,
            },
            [...SENT, { id: 3, role: `notice`, text: `Stopped.` }],
        );
        const resume = jest.spyOn(chat.turn, `resume`).mockResolvedValue(undefined);
        const element = mount(chat);
        await nextTick();

        expect(lines(element)).toEqual([`Not sent · The turn was stopped`, expect.stringMatching(/^Scheduled · sends in about (59|60) min$/u)]);
        expect([...element.querySelectorAll(`.chat-surface-held`)].map((bubble) => bubble.textContent?.trim())).toEqual([
            `and the docs`,
            `then tag it`,
        ]);
        pressNamed(element, `Send now`)[0]!.click();
        expect(resume.mock.calls).toEqual([[[`m1`]]]);
    });
});

// The account list and subscription list feed the real selection, rather than a reset stub on the view.
describe(`held messages on subscription allowances`, () => {
    afterEach(() => resetSandboxScope());
    it(`books a memory-held message by its own id when the Codex subscription is spent`, async () => {
        const at = Math.floor(Date.now() / 1000) + 3600;
        translatorAccounts.value = { ...translatorAccounts.value, codex: [{ name: `sub`, label: `ChatGPT`, usage: {
            measuredAt: Date.now(),
            groups: [{ id: `plan`, gates: `all`, windows: [{ id: `plan:5h`, periodSeconds: 18_000, utilization: 100, gates: `all`, resetsAt: at }] }],
        } }] };
        const chat = chatHolding({ items: [held()], paused: `refused` });
        chat.selection.apply({ kind: `set`, picks: { provider: `codex`, harness: `native` } });
        const reschedule = jest.spyOn(chat.turn, `reschedule`).mockResolvedValue(true);
        const resume = jest.spyOn(chat.turn, `resume`).mockResolvedValue(undefined);
        const element = mount(chat);
        await nextTick();
        const booked = buttons(element).find((button) => button.textContent?.trim().startsWith(`Send in `));
        expect(booked?.disabled).toBe(false);
        booked!.click();
        await settled();
        expect(reschedule.mock.calls).toEqual([[{ sendAt: at * 1000, sendAtReopen: true }, [held().id]]]);
        expect(resume).not.toHaveBeenCalled();
    });

    // A reading with no reopen is said, never obeyed: the press goes past it, as the composer's Send anyway does, since the
    // reading lags the provider (2026-12-07: it was greyed, so a reader who knew better had no way to send).
    it.each([`unknown-reset`, `verification`] as const)(`explains %s and still sends a memory-held message on the press`, async (kind) => {
        translatorAccounts.value = { ...translatorAccounts.value, gemini: [{ name: `google`, label: `Google`,
            ...(kind === `unknown-reset` ? { usage: { measuredAt: Date.now(), groups: [{ id: `plan`, gates: `all` as const, windows: [{ id: `plan:1d`, utilization: 100, gates: `all` as const }] }] } } : {
                cooling: { verify: `https://example.com/verify`, reason: `Confirm your account` },
            }),
        }] };
        const chat = chatHolding({ items: [held()], paused: `refused` });
        chat.selection.apply({ kind: `set`, picks: { provider: `gemini`, harness: `native` } });
        const resume = jest.spyOn(chat.turn, `resume`).mockResolvedValue(undefined);
        const element = mount(chat);
        await nextTick();
        expect(pressNamed(element, `Send anyway`)[0]!.disabled).toBe(false);
        expect(element.textContent).toContain(kind === `unknown-reset` ? `reset time is unknown` : `Verify this account`);
        pressNamed(element, `Send anyway`)[0]!.click();
        await settled();
        expect(resume.mock.calls).toEqual([[[held().id]]]);
    });

    // A held message can be booked for a time of the reader's own, whatever held it and whatever the account reads.
    it(`books a held message for a picked time from its own line`, async () => {
        const chat = chatHolding({ items: [held()], paused: `refused` });
        const reschedule = jest.spyOn(chat.turn, `reschedule`).mockResolvedValue(true);
        const element = mount(chat);
        await nextTick();
        const later = element.querySelector<HTMLButtonElement>(`[data-held-later]`);
        expect(later?.textContent?.trim()).toBe(`Send later`);
        later!.click();
        await nextTick();
        const hour = document.querySelector<HTMLButtonElement>(`[aria-pressed="false"]`);
        hour!.click();
        await settled();
        expect(reschedule.mock.calls).toEqual([[{ sendAt: expect.any(Number) }, [held().id]]]);
    });
});
