import "@intentic/testing/dom";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { resetSandboxScope } from "@intentic/extension-api";
import type { QueuedMessage } from "@intentic/sandbox-contract/schemas/agent";
import { computed, nextTick } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { conversationView, PANE_VIEW } from "../../../../../models/conversations/panel/useChat-view";
import { Conversation } from "../../../../../models/conversations/session/conversation";
import { provided } from "../../../../../testing/inSetup";
import { mounting } from "../../../../../testing/mounting";
import ChatPaneTurns from "../ChatPaneTurns.vue";

// The foot of a chat as the pane draws it: words no turn shows yet stand in the order they go, whatever holds each.

const mount = mounting();
const HOUR = 3_600_000;

const waiting = (id: string, text: string, over: Partial<QueuedMessage> = {}): QueuedMessage => ({ id, text, voice: `person`, queuedAt: 1_000, revision: 1, ...over });

const drawn = (chat: Conversation) => {
    const element = mount(
        ChatPaneTurns,
        {},
        {
            provides: [provided(PANE_VIEW, conversationView(computed(() => chat)))],
            plugins: [
                (app) => app.use(VueQueryPlugin, { queryClient: new QueryClient() }),
                (app) => app.use(createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] })),
            ],
        },
    );
    return (): string[] => [...element.querySelectorAll(`.chat-prompt-text`)].map((prompt) => prompt.textContent?.trim() ?? ``);
};

afterEach(() => resetSandboxScope());

// 2026-12-29: a message held for memory went out by itself beside one booked for 55 minutes later, and until its turn
// was read the booked one stood on top of it.
it(`keeps a held message that goes out above the one booked for later`, async () => {
    const chat = new Conversation(`c1`);
    const held = waiting(`m1`, `sent first`);
    const booked = waiting(`m2`, `for later`, { until: Date.now() + HOUR });
    chat.turn.hearQueue({ revision: 1, items: [held, booked], paused: `refused` }, false);
    const prompts = drawn(chat);
    await nextTick();
    expect(prompts()).toEqual([`sent first`, `for later`]);

    chat.turn.hearQueue({ revision: 2, items: [booked], paused: `scheduled`, until: booked.until }, true);
    await nextTick();
    expect(prompts()).toEqual([`sent first`, `for later`]);

    chat.transcript.adopt([{ id: 1, role: `user`, text: `sent first`, messageId: `m1` }]);
    await nextTick();
    expect(prompts()).toEqual([`sent first`, `for later`]);
});
