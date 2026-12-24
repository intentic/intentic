import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { type App, defineComponent, h, nextTick, shallowRef } from "vue";
import { queryClient } from "../lib/queryPersistence";
import { NO_ATTENTION } from "../models/agent-status/agentStatus-lanes";
import type { Conversation } from "../models/conversations/session/conversation";
import { draftConversation, openAgentConversation, reveal } from "../models/conversations/panel/useChat-reveal";
import { useChat } from "../models/conversations/run/useChat";
import { router } from "../router/index";
import { mounting } from "./mounting";
import ChatTabList from "../features/chat/tabs/ChatTabList.vue";

// The chat list as its host mounts it, for the suites that press its rows: it emits verbs, and useChat performs them.

export const settle = async (): Promise<void> => {
    await nextTick();
    await nextTick();
    await nextTick();
};

/** One agent on the roster, working unless told otherwise. */
export const agent = (id: string, over: Partial<AgentSummary> = {}): AgentSummary => ({
    id,
    title: `agent ${id}`,
    status: `running`,
    provider: `claude`,
    harness: `native`,
    updatedAt: 1e3,
    attention: NO_ATTENTION,
    ...over,
});

/** What a board card's click opens. */
export const open = (id: string): Conversation => openAgentConversation({ id, provider: `claude`, harness: `native` });

/** This many chats with words in them (an untouched draft would be handed back instead of a second one), the last in focus. */
export const openDrafts = (count: number): string[] =>
    Array.from({ length: count }, (_, at) => {
        const conversation = at === 0 ? useChat().active.value : draftConversation();
        if (at > 0) {
            reveal({ verb: `show`, entries: [conversation], focus: conversation.conversationId, caret: false });
        }
        conversation.draft.value = `words ${at}`;
        return conversation.conversationId;
    });

/** Call once at the top of a suite: each test starts from one fresh chat. */
export const freshChat = (): void => {
    beforeEach(async () => {
        // jsdom has none, and every focus write scrolls the card into view.
        Element.prototype.scrollIntoView = () => undefined;
        localStorage.clear();
        resetSandboxScope();
        await nextTick();
    });
};

/** The same, and mounts the list by what this returns. */
export const chatList = () => {
    freshChat();
    const mount = mounting();
    return async (...plugins: ((app: App) => void)[]) => {
        const shown = shallowRef(true);
        const list = shallowRef<{ beginRename: (id: string) => void }>();
        const Host = defineComponent(() => () => {
            const chat = useChat();
            return shown.value ? h(ChatTabList, { ref: list, onSelect: chat.setActive, onClose: chat.closeTabs }) : null;
        });
        const el = mount(Host, {}, { plugins: [(app) => app.use(router).use(VueQueryPlugin, { queryClient }), ...plugins] });
        await settle();
        // `v-show` leaves a section in the page: only one that is displayed is a lane on screen.
        const lanes = (): HTMLElement[] => [...el.querySelectorAll(`section`)].filter((section) => section.style.display !== `none`);
        const nameOf = (lane: HTMLElement): string => lane.querySelector(`header span`)?.textContent?.trim() ?? ``;
        return {
            el,
            list,
            row: (id: string): HTMLElement | null => el.querySelector<HTMLElement>(`[data-chat-tab="${id}"]`),
            /** The chats on screen, by the lane each is drawn in. */
            drawn: (): Record<string, string[]> =>
                Object.fromEntries(
                    lanes().map((lane) => [
                        nameOf(lane),
                        [...lane.querySelectorAll<HTMLElement>(`[data-chat-tab]`)].map((card) => card.dataset[`chatTab`]!),
                    ]),
                ),
            /** A lane's own button, by its words. */
            button: (lane: string, words: RegExp): HTMLButtonElement | undefined =>
                [
                    ...(lanes()
                        .find((held) => nameOf(held) === lane)
                        ?.querySelectorAll(`button`) ?? []),
                ].find((button) => words.test(button.textContent?.trim() ?? ``)),
            hide: (): void => {
                shown.value = false;
            },
        };
    };
};
