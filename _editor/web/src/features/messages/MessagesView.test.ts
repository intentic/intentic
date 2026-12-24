// OPENING THE PAGE before the contacts are read: the threads come first (the rail counts them on every page), so a
// conversation is drawn from its thread alone for a moment. Nothing in it may say its contact is no contact until the
// contacts themselves say so, and what is written meanwhile must survive their coming.
import type { S2sContact, S2sThreadSummary } from "@intentic/sandbox-contract/schemas/s2s";
import { S2sGrantsSchema } from "@intentic/sandbox-contract/schemas/s2s";
import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { IconStub } from "@intentic/ui/testing";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick } from "vue";
import { createMemoryHistory, createRouter, RouterView } from "vue-router";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { signalConnection, useSandbox } from "../../client/sandbox/useSandbox";
import { queryClient } from "../../lib/queryPersistence";
import { page, readRoutesOf, toInside } from "../../lib/routes/links";
import { MESSAGES_API, type MessagesApi } from "../../models/messages/messagesApi";
import { useMessagesBadges } from "../../models/messages/useMessages";
import { inSetup, provided } from "../../testing/inSetup";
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
const fake = (threads: S2sThreadSummary[] = [THREAD]) => {
    const { promise, resolve } = Promise.withResolvers<{ contacts: S2sContact[] }>();
    const reads = { contacts: 0 };
    const api = unstubbed<MessagesApi>(`messages`, {
        threads: async () => ({ threads, requests: 0 }),
        thread: async () => ({
            thread: THREAD,
            messages: [{ id: `m1`, thread: `t1`, contact: `c-desk`, direction: `in`, kind: `message`, text: `The clip is ready.`, attachments: [], sentAt: NOW, receivedAt: NOW, read: true }],
        }),
        tasks: async () => ({ tasks: [] }),
        typing: async () => ({ contacts: [] }),
        tellTyping: async () => undefined,
        contacts: () => {
            reads.contacts += 1;
            return promise;
        },
    });
    return { api, reads, answer: (contacts: S2sContact[]) => resolve({ contacts }) };
};

let app: App | undefined;
const mount = async (api: MessagesApi, info = false): Promise<void> => {
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [
            { path: `/s/:sandbox/messages/:contact?`, meta: { frame: `inside` }, component: MessagesView },
            { path: `/s/:sandbox/:rest(.*)*`, meta: { frame: `inside` }, component: { render: () => null } },
        ],
    });
    readRoutesOf(router);
    await router.push(toInside(`s1`, page.messages(`c-desk`, info ? { query: { info: `1` } } : {})));
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(RouterView) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.directive(`longpress`, {});
    app.use(PrimeVue);
    app.use(router);
    app.use(VueQueryPlugin, { queryClient });
    app.provide(MESSAGES_API, api);
    app.mount(el);
};
const find = <E extends HTMLElement>(selector: string): E | null => document.body.querySelector<E>(selector);
const conversationDrawn = () => waitFor(() => expect(find(`[data-message="m1"]`)).not.toBeNull());

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    queryClient.clear();
    signalConnection({ kind: `disconnect` });
    activeSandboxId.value = undefined;
});

it(`opens a conversation ready to write in while the contacts are unread, and keeps its composer when they come`, async () => {
    const { api, answer } = fake();
    await mount(api);
    await conversationDrawn();
    expect(find(`[data-barred]`)).toBeNull();
    // The list beside it settles once, so no row moves under the pointer as the contacts come.
    expect(find(`[data-partner]`)).toBeNull();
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

it(`says only the name over a conversation, and the rest of who it is in Info, a press on the name away`, async () => {
    const { api, answer } = fake();
    answer([{ ...DESK, scope: { kind: `person`, person: `sam@example.com` }, lastSeenAt: NOW }]);
    await mount(api);
    await conversationDrawn();
    await waitFor(() => expect(find(`[data-partner="c-desk"]`)).not.toBeNull());
    // The name over the plain disc's initials, and nothing beside it.
    expect(find(`[data-conversation-who] > :last-child`)?.textContent?.trim()).toBe(`desk`);
    expect(find(`[data-conversation-bar]`)?.textContent).not.toContain(`desk.example.com`);
    expect(find(`[data-contact]`)).toBeNull();

    find(`[data-conversation-who]`)?.click();
    await waitFor(() => expect(find(`[data-contact-address]`)?.textContent).toBe(`desk.example.com`));
    expect(find(`[data-contact-standing]`)?.textContent).toContain(`for sam@example.com`);

    find(`[data-close-info]`)?.click();
    await waitFor(() => expect(find(`[data-contact]`)).toBeNull());
});

it(`says nothing can be sent once the contacts are read without it, and not before`, async () => {
    const { api, answer } = fake();
    await mount(api, true);
    await conversationDrawn();
    expect(document.body.textContent).not.toContain(`Not a contact any more`);

    answer([]);
    await waitFor(() => expect(find(`[data-barred]`)?.getAttribute(`data-barred`)).toBe(`gone`));
    expect(find(`[data-composer]`)).toBeNull();
    expect(document.body.textContent).toContain(`Not a contact any more`);
});

describe(`the rail's badge`, () => {
    let stop = (): void => undefined;
    const badge = (api: MessagesApi): void => {
        ({ stop } = inSetup(() => useMessagesBadges(), { provides: [provided(MESSAGES_API, api)], plugins: [(host) => host.use(VueQueryPlugin, { queryClient })] }));
    };
    afterEach(() => stop());

    it(`has the contacts read before the page opens, once there is a conversation to open`, async () => {
        const { api, reads } = fake();
        badge(api);
        await waitFor(() => expect(reads.contacts).toBe(1));
    });

    it(`asks for none where nothing was ever said`, async () => {
        const threads = jest.fn(async () => ({ threads: [], requests: 0 }));
        const { api, reads } = fake();
        badge({ ...api, threads, tasks: api.tasks });
        await waitFor(() => expect(threads).toHaveBeenCalledTimes(1));
        await nextTick();
        expect(reads.contacts).toBe(0);
    });
});
