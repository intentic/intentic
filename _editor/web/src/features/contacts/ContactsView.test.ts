// OPENING THE PAGE before the contacts are read: the threads come first (the rail counts them on every page), so a
// conversation is drawn from its thread alone for a moment. Nothing in it may say its contact is no contact until the
// contacts themselves say so, and what is written meanwhile must survive their coming. And REMOVING A CONTACT, which is
// over for the reader at the press, however long the daemon takes, and is heard of again only if it failed.
import type { S2sContact, S2sThreadSummary } from "@intentic/sandbox-contract/schemas/s2s";
import { S2sGrantsSchema } from "@intentic/sandbox-contract/schemas/s2s";
import type { ContactEntry } from "@intentic/extension-api";
import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { defineComponent, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter, RouterView } from "vue-router";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { SandboxHttpError } from "../../client/sandbox/sandboxHttpError";
import { signalConnection, useSandbox } from "../../client/sandbox/useSandbox";
import { queryClient } from "../../lib/queryPersistence";
import { page, readRoutesOf, toInside } from "../../lib/routes/links";
import { MESSAGES_API, type MessagesApi } from "../../models/contacts/messagesApi";
import { provided } from "../../testing/inSetup";
import { mounting } from "../../testing/mounting";
import { sandboxSummary } from "../../testing/sandboxSummary";
import { useNotifications } from "../../workbench/notifications/notifications";
import { forgetOperations } from "../../workbench/operations/operations";
import { contactsChanged } from "../../models/contacts/useMessages";
import { registerSideView } from "../../workbench/side/sideViews";
import ContactsView from "./ContactsView.vue";
import { registerContactSource } from "./sources/contactSources";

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
const mount = async (api: MessagesApi, query: Record<string, string> = {}, contact = `c-desk`) => {
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [{ path: `/s/:sandbox/contacts/:contact?`, meta: { frame: `inside` }, component: ContactsView }],
    });
    readRoutesOf(router);
    await router.push(toInside(`s1`, page.contacts(contact, { query })));
    mountPane(RouterView, {}, {
        provides: [provided(MESSAGES_API, api)],
        plugins: [(app) => app.directive(`longpress`, {}).use(PrimeVue).use(router).use(VueQueryPlugin, { queryClient })],
    });
    return router;
};
const find = <E extends HTMLElement>(selector: string): E | null => document.body.querySelector<E>(selector);
const conversationDrawn = () => waitFor(() => expect(find(`[data-message="m1"]`)).not.toBeNull());

afterEach(() => {
    forgetOperations();
    useNotifications().dismissReceipt();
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

// The daemon with `desk` and another contact, no word said with either, and the removal held until the test ends it.
const removable = () => {
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const held = { contacts: [DESK, { ...DESK, id: `c-lab`, name: `lab`, address: `lab.example.com` }] };
    const api = unstubbed<MessagesApi>(`messages`, {
        threads: async () => ({ threads: [], requests: 0 }),
        tasks: async () => ({ tasks: [] }),
        typing: async () => ({ contacts: [] }),
        tellTyping: async () => undefined,
        contacts: async () => ({ contacts: held.contacts }),
        removeContact: () => promise,
    });
    const gone = (): void => {
        held.contacts = held.contacts.filter((contact) => contact.id !== DESK.id);
    };
    return { api, gone, resolve, reject };
};
const removeDesk = async (api: MessagesApi) => {
    const router = await mount(api, { info: `1` });
    await waitFor(() => expect(find(`[data-remove-contact]`)).not.toBeNull());
    find(`[data-remove-contact]`)?.click();
    const confirm = () => find<HTMLButtonElement>(`.ui-dialog-confirm button[autofocus]`);
    await waitFor(() => expect(confirm()).not.toBeNull());
    confirm()?.click();
    await waitFor(() => expect(router.currentRoute.value.params[`contact`] ?? ``).toBe(``));
};
const { receipt } = useNotifications();

it(`leaves a removed contact at the press, keeps it out of a list read again meanwhile, and says nothing once it is done`, async () => {
    const { api, gone, resolve } = removable();
    await removeDesk(api);
    expect(find(`.ui-dialog-confirm`)).toBeNull();
    expect(find(`[data-partner="c-desk"]`)).toBeNull();
    expect(find(`[data-partner="c-lab"]`)).not.toBeNull();

    // What a push does, the daemon still holding the row.
    await contactsChanged();
    await nextTick();
    expect(find(`[data-partner="c-desk"]`)).toBeNull();

    gone();
    resolve();
    await new Promise((done) => setTimeout(done, 20));
    expect(find(`[data-partner="c-desk"]`)).toBeNull();
    expect(receipt.value).toBeUndefined();
});

it(`gives a contact back that could not be removed, marked as one, and says which and why wherever the reader is`, async () => {
    const { api, reject } = removable();
    await removeDesk(api);
    reject(new SandboxHttpError(500, `The disk is full`));
    await waitFor(() => expect(receipt.value).toMatchObject({ tone: `problem`, title: `Couldn't remove desk`, detail: `The disk is full` }));
    await waitFor(() => expect(find(`[data-partner="c-desk"]`)?.textContent).toContain(`Couldn't be removed`));
});

it(`takes a removal whose answer was lost for the removal it was`, async () => {
    const { api, gone, reject } = removable();
    await removeDesk(api);
    gone();
    reject(new TypeError(`Failed to fetch`));
    await new Promise((done) => setTimeout(done, 20));
    expect(find(`[data-partner="c-desk"]`)).toBeNull();
    expect(receipt.value).toBeUndefined();
});

it(`lists whoever an extension talks with, and opens the one a notification names with the extension's own view once it is read`, async () => {
    const VISITOR = `webchat:chat:4f1c`;
    const visitors = ref<readonly ContactEntry[]>();
    const Body = defineComponent({ props: { input: { type: Object, required: true } }, setup: (props) => () => h(`p`, { "data-body": `` }, String(props.input[`contact`])) });
    const handles = [
        registerSideView({ id: `intentic.visitor-chat/visitor`, owner: `intentic.visitor-chat`, label: `Visitor`, describe: () => ({ title: `Visitor`, icon: `comments` }), component: async () => Body }),
        registerContactSource(`intentic.visitor-chat`, { view: `visitor`, label: `Visitors`, contacts: () => visitors.value }),
    ];
    try {
        const { api, answer } = fake();
        await mount(api, {}, VISITOR);
        answer([DESK]);
        await waitFor(() => expect(find(`[data-partner="c-desk"]`)).not.toBeNull());
        // Not called gone while the extension has read nothing.
        expect(document.body.textContent).not.toContain(`isn't here any more`);

        visitors.value = [{ id: VISITOR, name: `Ann`, line: `Do you ship?`, at: NOW, waiting: 1, owed: true }];
        await waitFor(() => expect(find(`[data-body]`)?.textContent).toBe(VISITOR));
        expect(find(`[data-sourced="${VISITOR}"]`)?.textContent).toContain(`Do you ship?`);
        expect(find(`[data-sourced-contact] h2`)?.textContent).toContain(`Ann`);

        visitors.value = [];
        await waitFor(() => expect(document.body.textContent).toContain(`isn't here any more`));
    } finally {
        handles.forEach((handle) => handle.dispose());
    }
});
