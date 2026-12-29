import "@intentic/testing/dom";
import type { AgentAttention, AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { ConversationQueue } from "@intentic/sandbox-contract/schemas/agent";
import type { ChatState } from "@intentic/sandbox-contract/schemas/chat-state";
import { NO_ATTENTION } from "../../../../../models/agent-status/agentStatus-lanes";
import { createApp, effectScope, nextTick, ref, shallowRef } from "vue";
import { registry } from "../../../../../models/fleet/useAgents-registry";
import * as sessionsOriginal from "../../../../../models/conversations/run/useChat-sessions";

// Pins what keeps a pane on the chat it shows: the typewriter runs in the focused pane alone, and a chat this pane is
// not streaming hydrates on the roster's transitions, never on the turn it streamed itself.

// The sandbox's roster, by conversation id; a status, the run it names and its queue are all a turn's standing is read
// from here, and every card carries its attention block, so a row here names only the waits it is about.
type Card = {
    readonly status: string;
    readonly run?: string;
    readonly queue?: ConversationQueue;
    readonly attention?: Partial<AgentAttention>;
    readonly chat?: ChatState;
};
const roster = (rows: Record<string, Card>): void => {
    registry.value = Object.entries(rows).map(([id, row]) => ({ id, ...row, attention: { ...NO_ATTENTION, ...row.attention } }) as AgentSummary);
};
// Whether this window's page is in view; the real one follows the document's visibilitychange.
const onScreen = ref(true);
const hydrateOnce = jest.fn();
const refreshAfterSleep = jest.fn();
jest.doMock("../../../../../models/conversations/run/useChat-sessions", () => ({ ...sessionsOriginal, hydrateOnce, refreshAfterSleep }));
jest.doMock("../../../../../workbench/window/onScreen", () => ({ onScreen }));

const { startChatQueues } = await import("../../../session/chatQueues");
const { usePaneAttach } = await import("../paneAttach");
const { Conversation } = await import("../../../../../models/conversations/session/conversation");
const { conversations } = await import("../../../../../models/conversations/tabs/useChat-tabs");
const { agentById } = await import("../../../../../models/fleet/useAgents-fleet");
type Chat = InstanceType<typeof Conversation>;

let unmount: () => void = () => {};
const attach = (first: Chat = new Conversation(`a`)) => {
    const conversation = shallowRef(first);
    const focused = ref(true);
    const streaming = ref(false);
    const app = createApp({
        setup: () => {
            usePaneAttach({ conversation: () => conversation.value, focused: () => focused.value, streaming });
            return () => undefined;
        },
    });
    app.mount(document.createElement(`div`));
    unmount = () => app.unmount();
    return { chat: first, conversation, focused, streaming };
};
/** The roster's next push, and how often the pane has asked for the chat since the case began. */
const card = async (a: Card): Promise<number> => {
    roster({ a });
    await nextTick();
    return hydrateOnce.mock.calls.length;
};
const shown = async (inView: boolean): Promise<void> => {
    onScreen.value = inView;
    await nextTick();
};
const hideAndShow = async (): Promise<void> => {
    await shown(false);
    await shown(true);
};

afterEach(() => {
    unmount();
    unmount = () => {};
    onScreen.value = true;
    roster({});
    hydrateOnce.mockClear();
    refreshAfterSleep.mockClear();
});

it(`runs the typewriter in the focused pane's chat alone, and stops it in a chat the pane leaves`, async () => {
    const { chat: a, conversation, focused } = attach();
    const b = new Conversation(`b`);
    const watched = async (): Promise<boolean[]> => {
        await nextTick();
        return [a.transcript.watched.value, b.transcript.watched.value];
    };
    b.transcript.watched.value = false;
    expect(await watched()).toEqual([true, false]);
    conversation.value = b;
    expect(await watched()).toEqual([false, true]);
    focused.value = false;
    expect(await watched()).toEqual([false, false]);
    focused.value = true;
    expect(await watched()).toEqual([false, true]);
    unmount();
    expect(await watched()).toEqual([false, false]);
});

describe(`hydration off the roster`, () => {
    it(`hydrates when the roster first carries the chat, and again when its turn settles`, async () => {
        const { chat } = attach();
        expect(await card({ status: `running` })).toBe(1);
        expect(chat.registered.value).toBe(true);
        expect(await card({ status: `idle` })).toBe(2);
        expect(hydrateOnce.mock.calls.every(([asked]) => asked === chat)).toBe(true);
    });

    // The board draws a card for a draft with words in it, which once counted as the chat being filed: its place and its
    // start locked at the first typed word.
    it(`leaves a new chat unsent while words are typed into it`, async () => {
        const { chat } = attach(conversations.value[0]);
        chat.draft.value = `Port the billing tests`;
        chat.unsent.value = true;
        await nextTick();
        expect(agentById(chat.conversationId)?.status).toBe(`draft`);
        expect([chat.registered.value, hydrateOnce.mock.calls.length]).toEqual([false, 0]);
    });

    it(`leaves a turn this pane streamed to its own stream, and reads the next one as news`, async () => {
        const { streaming } = attach();
        await card({ status: `running` });
        hydrateOnce.mockClear();
        streaming.value = true;
        await nextTick();
        streaming.value = false;
        expect(await card({ status: `idle` })).toBe(0);
        await card({ status: `running` });
        expect(await card({ status: `idle` })).toBe(2);
    });

    it(`follows the resume pass's re-run behind a booked resume, which read as in flight all along`, async () => {
        const { streaming } = attach();
        streaming.value = true;
        await card({ status: `running`, run: `r1` });
        streaming.value = false;
        expect(await card({ status: `resuming` })).toBe(0);
        expect(await card({ status: `running`, run: `r2` })).toBe(1);
    });

    // The queue starts the next turn the moment this one settles, and a roster read after both says running twice.
    it(`hydrates when the card names a new run even though it never read as settled in between`, async () => {
        attach();
        await card({ status: `running`, run: `r1` });
        expect(await card({ status: `running`, run: `r2` })).toBe(2);
    });

    it(`reads no transition while the pane streams, and follows the turn the card names once that stream is over`, async () => {
        const { chat, streaming } = attach();
        streaming.value = true;
        await nextTick();
        expect(await card({ status: `running`, run: `r2` })).toBe(0);
        expect(chat.registered.value).toBe(false);
        streaming.value = false;
        await nextTick();
        expect(hydrateOnce).toHaveBeenCalledTimes(1);
    });
});

describe(`the chat's queue`, () => {
    const queue = (revision: number, ...texts: string[]): ConversationQueue => ({
        items: texts.map((text, at) => ({ id: `m-${at}`, text, voice: `person`, queuedAt: 1_000, revision })),
        revision,
    });
    const follow = (...open: Chat[]): void => {
        const scope = effectScope();
        scope.run(() => startChatQueues(shallowRef(open)));
        unmount = () => scope.stop();
    };

    // Also for a tab no pane draws, and to the last message leaving.
    it(`is the card's own, whole, the one every window shows, taken once per revision`, async () => {
        const chat = new Conversation(`a`);
        follow(new Conversation(`other`), chat);
        // Each message carries its own booking (2026-10-06).
        const booked = queue(1, `do the thing`, `second thing`);
        booked.items[0]!.until = 9_000;
        await card({ status: `idle`, queue: { ...booked, paused: `scheduled`, until: 5_000 } });
        const first = chat.queue.value;
        expect(first).toEqual({ ...booked, paused: `scheduled`, until: 5_000 });
        await card({ status: `idle`, queue: queue(1, `do the thing`) });
        expect(chat.queue.value).toBe(first);
        await card({ status: `running`, queue: queue(2) });
        expect(chat.queue.value?.items).toEqual([]);
    });

    it(`never goes back to an older copy than the one a change here was answered with`, async () => {
        const chat = new Conversation(`a`);
        follow(chat);
        chat.queue.hear(queue(3, `and the docs, briefly`));
        await card({ status: `running`, queue: queue(2, `and the docs`) });
        expect(chat.queue.value).toEqual(queue(3, `and the docs, briefly`));
    });

    // 2026-12-28, peak-bknq: memory freed up and the sandbox sent the held message by itself.
    it.each<[string, Card, string[]]>([
        [`stands as sending once a turn this window does not follow has it`, { status: `running`, run: `r2`, queue: queue(2) }, [`do the thing`]],
        // Taken as the turn is claimed, which names no run until it begins (horse-2mps, 2026-12-29).
        [
            `stands as sending once a turn on its way has it`,
            { status: `resuming`, queue: queue(2), chat: { situation: `returning`, offers: [] } },
            [`do the thing`],
        ],
        [`is gone where it was taken back in another window`, { status: `idle`, queue: queue(2) }, []],
        [
            `is gone where it was taken back while the conversation waits out an outage`,
            {
                status: `resuming`,
                queue: queue(2),
                chat: { situation: `returning`, offers: [{ kind: `continue`, id: `r1` }], ending: { reason: `outage`, scheduled: true } },
            },
            [],
        ],
    ])(`a waiting message that leaves it %s`, async (_name, next, standing) => {
        const chat = new Conversation(`a`);
        follow(chat);
        await card({ status: `error`, queue: { ...queue(1, `do the thing`), paused: `refused` } });
        await card(next);
        expect(chat.queue.value?.items).toEqual([]);
        expect(chat.turn.inFlight.sent.value.map((words) => words.text)).toEqual(standing);
    });
});

// A tab open for hours whose attach stream is gone: the turn parked on a question, and nothing drew the card until a send
// forced a reattach (M1 waited 3 h 36 min). Showing the chat is what fetches it now.
describe(`a chat that waits on a person`, () => {
    it(`attaches when a pane opens on it, switches to it, or comes back into view with it`, async () => {
        roster({ a: { status: `awaiting`, attention: { question: true } }, b: { status: `idle` } });
        const { conversation } = attach(new Conversation(`b`));
        expect(hydrateOnce).not.toHaveBeenCalled();
        conversation.value = new Conversation(`a`);
        await nextTick();
        expect(hydrateOnce).toHaveBeenCalledTimes(1);
        await hideAndShow();
        expect(hydrateOnce).toHaveBeenCalledTimes(2);
        unmount();
        const { chat } = attach();
        expect([hydrateOnce.mock.calls.length, chat.registered.value]).toEqual([3, true]);
    });

    it(`fetches nothing while its stream is live or the card is already on screen`, async () => {
        const { chat, streaming } = attach();
        streaming.value = true;
        expect(await card({ status: `awaiting`, attention: { plan: true } })).toBe(0);
        streaming.value = false;
        chat.transcript.restoreMessages([{ role: `assistant`, text: ``, plan: { requestId: `r1`, text: `# Plan`, status: `pending` } }]);
        await hideAndShow();
        expect(hydrateOnce).not.toHaveBeenCalled();
    });
});

// A frozen page drops its streams: a phone woke on two running agents whose chats opened empty until the app was
// relaunched, and a PC woke on chats that would not open for minutes. Coming back into view is what asks again.
describe(`a page coming back into view`, () => {
    beforeEach(() => void jest.useFakeTimers().setSystemTime(1_000_000));
    afterEach(() => void jest.useRealTimers());
    const asked = () => [hydrateOnce.mock.calls.length, refreshAfterSleep.mock.calls.length];

    it.each<[string, string, boolean, number[]]>([
        [`attaches again to a turn the card says is running`, `running`, false, [1, 0]],
        [`leaves a settled chat alone`, `idle`, false, [0, 0]],
        [`leaves a chat whose own stream is live alone`, `running`, true, [0, 0]],
    ])(`after a short hide %s`, async (_name, status, live, expected) => {
        roster({ a: { status, run: `r1` } });
        const { streaming } = attach();
        streaming.value = live;
        await nextTick();
        hydrateOnce.mockClear();
        await hideAndShow();
        expect(asked()).toEqual(expected);
    });

    it(`asks for the whole chat again after a long sleep, whatever its card says`, async () => {
        roster({ a: { status: `idle` } });
        attach();
        await shown(false);
        jest.setSystemTime(Date.now() + 5 * 60_000);
        await shown(true);
        expect(asked()).toEqual([0, 1]);
    });

    // A PC left open overnight woke with the page on screen the whole time: no visibility change, only a clock that jumped.
    it(`asks again when its clock jumped while on screen, and not for time that passed awake`, () => {
        roster({ a: { status: `idle` } });
        attach();
        jest.advanceTimersByTime(10 * 60_000);
        expect(asked()).toEqual([0, 0]);
        jest.setSystemTime(Date.now() + 6 * 60_000);
        jest.advanceTimersByTime(30_000);
        expect(asked()).toEqual([0, 1]);
    });

    // The window's one wake rule (client/sandbox/pageWake.ts): a frozen page's streams are gone however long it was away.
    it(`counts a page the back-forward cache restored as waking, and a fresh page load as nothing`, () => {
        attach();
        for (const persisted of [false, true]) {
            window.dispatchEvent(Object.defineProperty(new Event(`pageshow`), `persisted`, { value: persisted }));
            expect(asked()).toEqual([0, persisted ? 1 : 0]);
        }
    });
});
