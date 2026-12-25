// OPENING THE PAGE before the contacts are read: the threads come first (the rail counts them on every page), so a
// conversation is drawn from its thread alone for a moment. Nothing in it may say its contact is no contact until the
// contacts themselves say so, and what is written meanwhile must survive their coming.
import type { S2sContact, S2sThreadSummary } from "@intentic/sandbox-contract/schemas/s2s";
import { S2sGrantsSchema } from "@intentic/sandbox-contract/schemas/s2s";
import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { nextTick } from "vue";
import { createMemoryHistory, createRouter, RouterView } from "vue-router";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { signalConnection, useSandbox } from "../../client/sandbox/useSandbox";
import { queryClient } from "../../lib/queryPersistence";
import { page, readRoutesOf, toInside } from "../../lib/routes/links";
import { MESSAGES_API, type MessagesApi } from "../../models/messages/messagesApi";
import { provided } from "../../testing/inSetup";
import { mounting } from "../../testing/mounting";
import { sandboxSummary } from "../../testing/sandboxSummary";
import MessagesView from "./MessagesView.vue";

// jsdom lays nothing out, so it has no scrolling to offer; the timeline opens by scrolling to its newest.
const { scrollTo } = Element.prototype;
Element.prototype.scrollTo = () => undefined;
afterAll(() => {
    Element.prototype.scrollTo = scrollTo;
});

// The sandbox on screen, `s1`, the reader's own and answering.
beforeEach(() => {
    useSandbox().sandboxes.value = [sandboxSummary({ id: `s1`, daemonUrl: `https://s1.intentic.app` })];
    activeSandboxId.value = `s1`;
    signalConnection({ kind: `frame`, at: Date.now() });
});

const NOW = Date.now();
const DESK: S2sContact = {
    id: `c-desk`,
    address: `desk.example.com`,
    name: `desk`,
    host: `desk.example.com`,
    domains: [],
    fingerprint: `isk1:${`abcd`.repeat(13)}`,
    scope: { kind: `sandbox` },
    state: `accepted`,
    grants: S2sGrantsSchema.parse({}),
    holdsWake: false,
    notices: [],
    origin: `request`,
    createdAt: 0,
    updatedAt: 0,
};
const THREAD: S2sThreadSummary = {
    id: `t1`,
    contact: `c-desk`,
    contactName: `desk`,
    scope: { kind: `sandbox` },
    last: { at: NOW, direction: `in`, preview: `The clip is ready.` },
    unread: 0,
    messages: 1,
    undelivered: 0,
};

// The daemon with its threads answered and its contacts held back until the test lets them go.
const fake = () => {
    const { promise, resolve } = Promise.withResolvers<{ contacts: S2sContact[] }>();
    const api = unstubbed<MessagesApi>(`messages`, {
        threads: async () => ({ threads: [THREAD], requests: 0 }),
        thread: async () => ({
            thread: THREAD,
            messages: [{ id: `m1`, thread: `t1`, contact: `c-desk`, direction: `in`, kind: `message`, text: `The clip is ready.`, attachments: [], sentAt: NOW, receivedAt: NOW, read: true }],
        }),
        tasks: async () => ({ tasks: [] }),
        typing: async () => ({ contacts: [] }),
        tellTyping: async () => undefined,
        contacts: () => promise,
    });
    return { api, answer: (contacts: S2sContact[]) => resolve({ contacts }) };
};

const mountPane = mounting();
const mount = async (api: MessagesApi): Promise<void> => {
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [{ path: `/s/:sandbox/messages/:contact?`, meta: { frame: `inside` }, component: MessagesView }],
    });
    readRoutesOf(router);
    await router.push(toInside(`s1`, page.messages(`c-desk`)));
    mountPane(RouterView, {}, {
        provides: [provided(MESSAGES_API, api)],
        plugins: [(app) => app.directive(`longpress`, {}).use(PrimeVue).use(router).use(VueQueryPlugin, { queryClient })],
    });
};
const find = <E extends HTMLElement>(selector: string): E | null => document.body.querySelector<E>(selector);
const conversationDrawn = () => waitFor(() => expect(find(`[data-message="m1"]`)).not.toBeNull());

afterEach(() => {
    queryClient.clear();
    signalConnection({ kind: `disconnect` });
    activeSandboxId.value = undefined;
});

it(`opens a conversation ready to write in while the contacts are unread, and keeps its composer when they come`, async () => {
    const { api, answer } = fake();
    await mount(api);
    await conversationDrawn();
    expect(find(`[data-barred]`)).toBeNull();
    const field = find<HTMLTextAreaElement>(`[data-composer] textarea`);
    if (field === null) {
        throw new Error(`no composer: ${document.body.textContent}`);
    }
    field.value = `On it`;
    field.dispatchEvent(new Event(`input`));
    await nextTick();

    answer([DESK]);
    await waitFor(() => expect(find(`[data-partner="c-desk"]`)).not.toBeNull());
    // The very field, not one like it: its caret and focus are the reader's.
    expect(find(`[data-composer] textarea`)).toBe(field);
    expect(field.value).toBe(`On it`);
});

it(`says nothing can be sent once the contacts are read without it, and not before`, async () => {
    const { api, answer } = fake();
    await mount(api);
    await conversationDrawn();
    expect(find(`[data-barred]`)).toBeNull();

    answer([]);
    await waitFor(() => expect(find(`[data-barred]`)?.getAttribute(`data-barred`)).toBe(`gone`));
    expect(find(`[data-composer]`)).toBeNull();
});
