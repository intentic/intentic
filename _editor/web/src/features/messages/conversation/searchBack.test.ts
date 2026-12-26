// A PHONE'S BACK ENDS THE SEARCH BEFORE IT LEAVES THE CONVERSATION: searching for words, and rewording a message, take the
// composer's place, and back used to take the whole conversation away with them (2026-12-26).
import "@intentic/testing/dom";
import type { S2sThreadSummary } from "@intentic/sandbox-contract/schemas/s2s";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import * as actualUi from "@intentic/ui";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { ref } from "vue";
import { createMemoryHistory, createRouter, RouterView } from "vue-router";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { queryClient } from "../../../lib/queryPersistence";
import { page, readRoutesOf, toInside } from "../../../lib/routes/links";
import { MESSAGES_API, type MessagesApi } from "../../../models/messages/messagesApi";
import { provided } from "../../../testing/inSetup";
import { mounting } from "../../../testing/mounting";
import { sandboxSummary } from "../../../testing/sandboxSummary";

const realUi = { ...actualUi };
jest.doMock("@intentic/ui", () => ({ ...realUi, useDevice: () => ({ ...realUi.useDevice(), mobile: ref(true) }) }));
const { signalConnection, useSandbox } = await import("../../../client/sandbox/useSandbox");
const { default: MessagesView } = await import("../MessagesView.vue");

const NOW = Date.now();
const THREAD: S2sThreadSummary = {
    id: `t1`,
    contact: `desk`,
    contactName: `desk`,
    scope: { kind: `sandbox` },
    last: { at: NOW, direction: `in`, preview: `The clip is ready.` },
    unread: 0,
    messages: 1,
    undelivered: 0,
};
const api = unstubbed<MessagesApi>(`messages`, {
    threads: async () => ({ threads: [THREAD], requests: 0 }),
    thread: async () => ({
        thread: THREAD,
        messages: [{ id: `m1`, thread: `t1`, contact: `desk`, direction: `in`, kind: `message`, text: `The clip is ready.`, attachments: [], sentAt: NOW, receivedAt: NOW, read: true }],
    }),
    tasks: async () => ({ tasks: [] }),
    typing: async () => ({ contacts: [] }),
    tellTyping: async () => undefined,
    contacts: () => new Promise(() => undefined),
});
const mountPane = mounting();
const button = (label: string): HTMLElement | null => document.querySelector<HTMLElement>(`button[aria-label="${label}"]`);

it(`closes the search on back and keeps the conversation`, async () => {
    Element.prototype.scrollTo = () => undefined;
    useSandbox().sandboxes.value = [sandboxSummary({ id: `s1`, daemonUrl: `https://s1.intentic.app` })];
    activeSandboxId.value = `s1`;
    signalConnection({ kind: `frame`, at: NOW });
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [{ path: `/s/:sandbox/messages/:contact?`, meta: { frame: `inside` }, component: MessagesView }],
    });
    readRoutesOf(router);
    await router.push(toInside(`s1`, page.messages(`desk`)));
    mountPane(RouterView, {}, {
        provides: [provided(MESSAGES_API, api)],
        plugins: [(app) => app.directive(`longpress`, {}).use(PrimeVue).use(router).use(VueQueryPlugin, { queryClient })],
    });
    await waitFor(() => expect(button(`Search conversation`)).not.toBeNull());
    history.replaceState({ position: 4 }, ``);

    button(`Search conversation`)!.click();
    await waitFor(() => expect(button(`Search conversation`)).toBeNull());
    history.back();
    await waitFor(() => expect(button(`Search conversation`)).not.toBeNull());
    expect(history.state).toEqual({ position: 4 });
    expect(document.querySelector(`[data-message="m1"]`)).not.toBeNull();
});
