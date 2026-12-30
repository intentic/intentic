// The docked chat panel, mounted whole over a sandbox that answers and a roster holding at most one card, for the suites
// that read what a press in it does. Import it before anything that reaches the panel, so its mocks stand first.
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import type { WorkflowRun } from "@intentic/sandbox-contract/schemas/workflows";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { type Component, computed, nextTick, ref } from "vue";
import { activeSandboxId as openedLast } from "../app/storage/activeSandbox";
import * as useSandboxOriginal from "../client/sandbox/useSandbox";
import { queryClient } from "../lib/queryPersistence";
import { draftConversation, reveal } from "../models/conversations/panel/useChat-reveal";
import type { Conversation } from "../models/conversations/session/conversation";
import type { FleetAgent } from "../models/fleet/useAgents-fleet";
import * as useWorkflowRunsOriginal from "../models/fleet/useWorkflowRuns";
import { providerAccounts } from "../models/providers/providerAccounts";
import { router } from "../router";
import { mounting } from "./mounting";
import { useLayout } from "../workbench/window/useLayout";
import ChatPanel from "../features/chat/panel/ChatPanel.vue";

// What a mounted chat surface reaches for that jsdom lacks.
globalThis.IntersectionObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
} as unknown as typeof globalThis.IntersectionObserver;
globalThis.Element.prototype.scrollIntoView = function scrollIntoView(): void {};

/** The one card on the board, whatever a case sets. */
export const card = ref<FleetAgent | undefined>();
/** The board's writer of a conversation's answer to how it goes on. */
export const setBreakPolicy = jest.fn<(id: string, ending: string, policy: string | null) => Promise<void>>();
jest.doMock(`../models/fleet/useAgents`, () => ({
    useAgents: () => ({
        fleet: computed(() => (card.value === undefined ? [] : [card.value])),
        agentById: (id: string) => (card.value?.id === id ? card.value : undefined),
        archived: ref([]),
        loadArchived: () => {},
        restore: () => {},
        busyIds: ref([]),
        setBreakPolicy,
        setAsideLeftOpen: () => Promise.resolve(),
    }),
}));

/** The workflow ledger as the panel sees it. */
export const runs = ref<WorkflowRun[]>([]);
jest.doMock(`../models/fleet/useWorkflowRuns`, () => ({
    ...useWorkflowRunsOriginal,
    useWorkflowRuns: () => ({ runs, designs: ref([]), start: () => undefined, stop: () => undefined }),
}));

jest.doMock(`../client/sandbox/useSandbox`, () => {
    const sandboxes = ref([{ id: `sandbox-1`, name: `test` }]);
    const nothing = (): void => {};
    return {
        ...useSandboxOriginal,
        useSandbox: () => ({
            sandboxes,
            activeSandboxId: ref<string | undefined>(`sandbox-1`),
            active: computed(() => sandboxes.value[0]),
            daemonUrl: computed(() => `http://localhost`),
            connection: ref({
                phase: `online`,
                failure: undefined,
                attempt: 0,
                retryDelayMs: 0,
                everOnline: true,
                unavailableSince: undefined,
                generation: 0,
            }),
            reachable: ref(true),
            list: { isPending: ref(false) },
            refresh: nothing,
            select: nothing,
            create: nothing,
            update: nothing,
            attach: nothing,
            remove: nothing,
        }),
    };
});

export const settle = async (): Promise<void> => {
    for (let tick = 0; tick < 3; tick += 1) {
        await nextTick();
    }
};

const mount = mounting();
export const mountInChat = async (component: Component, props?: Record<string, unknown>): Promise<void> => {
    mount(component, props, { plugins: [(app) => app.use(router), (app) => app.use(VueQueryPlugin, { queryClient })] });
    await settle();
};
export const mountPanel = (props?: Record<string, unknown>): Promise<void> => mountInChat(ChatPanel, props);

/** A clean window on one connected Claude account, before every case. */
export const useMountedPanel = (): void => {
    beforeEach(async () => {
        card.value = undefined;
        runs.value = [];
        // Both: a window's tabs live in sessionStorage, seeded from localStorage.
        localStorage.clear();
        sessionStorage.clear();
        resetSandboxScope();
        openedLast.value = `sandbox-1`;
        // `connected` gates the composer: with no provider account the box is inert.
        providerAccounts.value = { ...providerAccounts.value, claude: [{ id: `acc-1`, label: `Claude`, email: `a@b.c`, connectedAt: 1 }] };
        // Wide enough for the docked panel to draw its whole pane set.
        useLayout().setChatWidth(2000);
        await nextTick();
    });
    afterEach(() => void (providerAccounts.value = { ...providerAccounts.value, claude: [] }));
};

/** A new chat shown in place of the one on screen, as "New agent" does it. */
export const newChat = (): Conversation => {
    const conversation = draftConversation();
    reveal({ verb: `show`, entries: [conversation], focus: conversation.conversationId, caret: false });
    return conversation;
};

/** A button by the start of its visible text. */
export const button = (label: string): HTMLButtonElement | undefined =>
    [...document.querySelectorAll<HTMLButtonElement>(`button`)].find((element) => element.textContent?.trim().startsWith(label));
export const paneText = (): string => document.querySelector(`.chat-pane`)?.textContent ?? ``;
export const composer = (): HTMLTextAreaElement => document.querySelector<HTMLTextAreaElement>(`.chat-pane textarea`)!;
export const pressKey = async (key: string): Promise<void> => {
    composer().dispatchEvent(new KeyboardEvent(`keydown`, { key, bubbles: true }));
    await settle();
};
