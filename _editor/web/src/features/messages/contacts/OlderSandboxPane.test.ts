// AN OLDER SANDBOX'S PANE on the Messages page: a link minted here, from a sandbox on a build from before contacts. Its
// waiting task is answered where it waits, and what it may do here is a contact's grants, the three a link carries, each
// switch written at once as the link's terms; revoking asks first.
import type { InboundLinkSummary, InboundLinkTermsUpdate } from "@intentic/sandbox-contract/schemas/links";
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { IconStub } from "@intentic/ui/testing";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { type App, createApp, h } from "vue";
import { queryClient } from "../../../lib/queryPersistence";
import { olderSandboxes } from "../../../models/messages/olderSandboxes";
import { OLDER_LINKS_API, type OlderLinksApi } from "../../../models/messages/useOlderSandboxes";
import { forgetOperations } from "../../../workbench/operations/operations";
import OlderSandboxPane from "./OlderSandboxPane.vue";

// What the pane asked the daemon for, in order.
const calls: { what: string; link: string; input?: InboundLinkTermsUpdate; request?: string; approve?: boolean }[] = [];
const api: OlderLinksApi = {
    terms: async (link, input) => {
        calls.push({ what: `terms`, link, input });
    },
    decide: async (link, request, approve) => {
        calls.push({ what: `decide`, link, request, approve });
    },
    revoke: async (link) => {
        calls.push({ what: `revoke`, link });
    },
    removeCard: async (card) => {
        calls.push({ what: `removeCard`, link: card });
    },
};

const LINK: InboundLinkSummary = {
    id: `lnk_support`,
    label: `support-desk`,
    terms: { actsAs: `maya`, approve: true, turnsPerHour: 20, tasks: true, records: false, operate: false },
    createdAt: 1,
    conversations: 4,
    requests: [{ id: `req_1`, conversationId: `c1`, task: `Draft the refund macro for damaged parcels`, askedAt: Date.now() - 60_000 }],
};

let app: App | undefined;
const mount = (): void => {
    const [older] = olderSandboxes([], [LINK]);
    if (older === undefined) {
        throw new Error(`the link reads as no older sandbox`);
    }
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(OlderSandboxPane, { older }) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(PrimeVue);
    app.use(VueQueryPlugin, { queryClient });
    app.provide(OLDER_LINKS_API, api);
    app.mount(el);
};
const switchOf = (kind: string): HTMLInputElement | null => {
    const holder = document.body.querySelector(`[data-grant="${kind}"]`);
    return holder instanceof HTMLInputElement ? holder : (holder?.querySelector(`input`) ?? null);
};
const button = (label: string, within = `body`): HTMLButtonElement | undefined =>
    [...document.body.querySelectorAll<HTMLButtonElement>(`${within} button`)].find((each) => each.textContent?.trim() === label);

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    calls.length = 0;
    forgetOperations();
});

it(`answers a waiting task where it waits, and writes a grant flipped as the link's terms`, async () => {
    mount();
    expect(document.body.textContent).toContain(`support-desk`);
    expect(document.body.textContent).toContain(`Hands tasks here`);
    expect(document.body.textContent).toContain(`Draft the refund macro`);
    // Only what a link carries: no messages, reports, wake or files.
    expect([`message`, `report`, `wake`, `files`].map((kind) => switchOf(kind))).toEqual([null, null, null, null]);
    expect(switchOf(`task`)?.checked).toBe(true);

    switchOf(`records`)?.click();
    await waitFor(() => expect(calls.map((call) => call.what)).toContain(`terms`));
    expect(calls.find((call) => call.what === `terms`)).toEqual({ what: `terms`, link: `lnk_support`, input: { records: true } });

    // The switch's run ends once the lists are read again; until then the pane holds its other answers.
    await waitFor(() => expect(button(`Allow`)?.disabled).toBe(false));
    button(`Allow`)?.click();
    await waitFor(() => expect(calls.map((call) => call.what)).toContain(`decide`));
    expect(calls.find((call) => call.what === `decide`)).toEqual({ what: `decide`, link: `lnk_support`, request: `req_1`, approve: true });
});

it(`revokes the link only once the confirmation is pressed`, async () => {
    mount();
    document.body.querySelector<HTMLButtonElement>(`[data-older-end]`)?.click();
    await waitFor(() => expect(document.body.textContent).toContain(`Revoke support-desk's link?`));
    expect(calls).toEqual([]);

    button(`Revoke`, `.ui-dialog-confirm`)?.click();
    await waitFor(() => expect(calls).toEqual([{ what: `revoke`, link: `lnk_support` }]));
});
