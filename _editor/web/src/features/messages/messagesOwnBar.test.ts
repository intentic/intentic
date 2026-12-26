// ONE BAR OVER A CONVERSATION IN THE ANDROID APP: a pane folded to one column heads itself, way back included, so the app
// is told to take its own bar down, and to put it back over the list. Two arrows stood over each other until 2026-12-26.
import "@intentic/testing/dom";
import { S2sGrantsSchema, type S2sContact } from "@intentic/sandbox-contract/schemas/s2s";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { createMemoryHistory, createRouter, RouterView } from "vue-router";
import type { NativeMessage } from "../../app/environments/nativeApp";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { queryClient } from "../../lib/queryPersistence";
import { page, readRoutesOf, toInside } from "../../lib/routes/links";
import { MESSAGES_API, type MessagesApi } from "../../models/messages/messagesApi";
import { provided } from "../../testing/inSetup";
import { mounting } from "../../testing/mounting";
import { sandboxSummary } from "../../testing/sandboxSummary";

// The page is the app's from the first read of the flags on, so the tab says so before the module is loaded.
for (const [key, value] of [[``, `native`], [`.back`, `app`], [`.bar`, `1`]] as const) {
    sessionStorage.setItem(`intentic.embed${key}`, value);
}
const { installNativeBar } = await import(`../../app/environments/nativeBar`);
const { signalConnection, useSandbox } = await import(`../../client/sandbox/useSandbox`);
const { default: MessagesView } = await import(`./MessagesView.vue`);

const contact = (id: string, state: S2sContact[`state`]): S2sContact => ({
    id,
    address: `${id}.example.com`,
    name: id,
    host: `${id}.example.com`,
    domains: [],
    fingerprint: `isk1:${`abcd`.repeat(13)}`,
    scope: { kind: `sandbox` },
    state,
    grants: S2sGrantsSchema.parse({}),
    holdsWake: false,
    notices: [],
    origin: `request`,
    createdAt: 0,
    updatedAt: 0,
});
const api = unstubbed<MessagesApi>(`messages`, {
    threads: async () => ({ threads: [], requests: 1 }),
    tasks: async () => ({ tasks: [] }),
    typing: async () => ({ contacts: [] }),
    tellTyping: async () => undefined,
    contacts: async () => ({ contacts: [contact(`desk`, `accepted`), contact(`asker`, `pending-in`)] }),
});

const heads: NativeMessage[] = [];
beforeAll(() => {
    // A pane as wide as a phone, which jsdom would otherwise not lay out at all.
    jest.spyOn(HTMLElement.prototype, `getBoundingClientRect`).mockReturnValue(new DOMRect(0, 0, 384, 800));
    Element.prototype.scrollTo = () => undefined;
    window.intenticNative = { head: (title, own) => void heads.push({ kind: `head`, title, own }) };
    installNativeBar();
    useSandbox().sandboxes.value = [sandboxSummary({ id: `s1`, daemonUrl: `https://s1.intentic.app` })];
    activeSandboxId.value = `s1`;
    signalConnection({ kind: `frame`, at: Date.now() });
});
const mountPane = mounting();

it(`takes the app's bar down over a conversation, a request and Add contact, and puts it back over the list`, async () => {
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [{ path: `/s/:sandbox/messages/:contact?`, meta: { frame: `inside` }, component: MessagesView }],
    });
    readRoutesOf(router);
    await router.push(toInside(`s1`, page.messages()));
    mountPane(RouterView, {}, {
        provides: [provided(MESSAGES_API, api)],
        plugins: [(app) => app.directive(`longpress`, {}).use(PrimeVue).use(router).use(VueQueryPlugin, { queryClient })],
    });
    for (const link of [page.messages(`desk`), page.messages(`asker`), page.messages(undefined, { query: { add: `1` } })]) {
        await router.push(toInside(`s1`, link));
        await waitFor(() => expect(heads.at(-1)).toMatchObject({ kind: `head`, own: true }));
        await router.push(toInside(`s1`, page.messages()));
        await waitFor(() => expect(heads.at(-1)).toMatchObject({ kind: `head`, own: false }));
    }
});
