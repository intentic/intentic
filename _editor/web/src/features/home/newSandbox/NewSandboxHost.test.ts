import "@intentic/testing/dom";
import type { SandboxSummary, SetupCode } from "@intentic/api-contract";
import { unstubbed } from "@intentic/testing";
import { installI18n } from "@intentic/ui/i18n";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { type App, computed, createApp, defineComponent, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { SANDBOX_LIST_KEY, useSandbox } from "../../../client/sandbox/useSandbox";
import { queryClient } from "../../../lib/queryPersistence";
import { askNewSandbox, closeNewSandbox, newSandboxAsked } from "../../../models/sandbox/addSandbox";
import { sandboxSummary } from "../../../testing/sandboxSummary";
import { useNotifications } from "../../../workbench/notifications/notifications";
import { ATTACH, COMMAND, useAddSandbox } from "../../setup/add/useAddSandbox";
import { ADD_SANDBOX_HERE, type AddSandboxHere, type AddSandboxHereOptions } from "../../setup/add/useAddSandboxHere";
import { newSandbox, newSandboxBusy, newSandboxGeneration, readySandboxes } from "./newSandbox";
import NewSandboxHost from "./NewSandboxHost.vue";

// CONNECTING A SANDBOX BY ITS ADDRESS REPORTS IN ON THE PRESS ITSELF, with the dialog that asked for it still up. The run
// then ended before the ask was answered, so the shell mounted the next host onto the same ask and a fresh "New sandbox"
// form stood over the sandbox just connected (the owner, 2026-12-21 and 2026-12-24). The form, the press and the lane that
// connects are the app's own here; only the platform and the sandbox at the address are the suite's.

const SEEN = `2026-12-24T00:00:00Z`;
const live = sandboxSummary({ id: `live`, name: `workspace`, daemonUrl: `https://live.example.com`, lastSeenAt: SEEN });
const list = (rows: readonly SandboxSummary[]): void => void queryClient.setQueryData(SANDBOX_LIST_KEY, rows);
const change = (id: string, over: Partial<SandboxSummary>): void =>
    list(useSandbox().sandboxes.value.map((row) => (row.id === id ? { ...row, ...over } : row)));

type Host = Parameters<typeof useAddSandbox>[0];
let asked: AddSandboxHereOptions;
// The run as this window wires it (useAddSandboxHere.ts), over a platform that makes one row and an address that lets the
// reader in.
const runHere = (options: AddSandboxHereOptions): AddSandboxHere => {
    asked = options;
    const add = useAddSandbox({
        sandbox: unstubbed<Host[`sandbox`]>(`sandbox`, {
            sandboxes: useSandbox().sandboxes,
            create: async (name: string) => {
                const made = sandboxSummary({ id: `made`, name });
                list([live, made]);
                return made;
            },
            attach: async (id: string, daemonUrl: string) => change(id, { daemonUrl, lastSeenAt: SEEN }),
            select: () => undefined,
            refresh: async () => useSandbox().sandboxes.value,
        }),
        platform: unstubbed<Host[`platform`]>(`platform`, {
            hostedOffer: async () => ({ enabled: false, remaining: 0 }),
            addressOffer: async () => ({ enabled: true }),
            setupCode: async (): Promise<SetupCode> => ({ code: `code`, hostname: `sandbox-abc.sbx.test`, expiresAt: `2099-01-01T00:00:00Z` }),
        }),
        inApp: () => false,
        machines: () => false,
        buildsFromCheckout: false,
        platformUrl: undefined,
        mobile: ref(false),
        openDesktopLink: () => undefined,
        warmCredential: async () => undefined,
        getIdToken: async () => `id-token`,
        probe: async () => ({ kind: `ok` }),
        listHere: () => undefined,
        enter: async () => options.reportedIn(`made`),
    });
    return { add, desktop: unstubbed<AddSandboxHere[`desktop`]>(`desktop`, {}), desktopReport: computed(() => undefined) };
};

// The shell's own rule for the host: up while asked for or busy, and a fresh one once a run has ended (WorkspaceShell.vue).
const Shell = defineComponent({
    render: () => (newSandboxAsked.value || newSandboxBusy.value ? h(NewSandboxHost, { key: newSandboxGeneration.value }) : h(`i`)),
});

let app: App;
let router: Router;
const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 10));
    await nextTick();
};
const forms = (): number => document.querySelectorAll(`[data-add-sandbox]`).length;
const { receipt, dismissReceipt } = useNotifications();

beforeEach(async () => {
    list([live]);
    router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:path(.*)*`, component: defineComponent({ render: () => null }) }] });
    await router.push(`/s/live/settings`);
    app = createApp(Shell);
    installI18n(app);
    app.use(router).use(PrimeVue).use(VueQueryPlugin, { queryClient: new QueryClient() });
    app.component(`Icon`, defineComponent({ render: () => null }));
    app.provide(ADD_SANDBOX_HERE, runHere);
    app.mount(document.createElement(`div`));
    askNewSandbox();
    await settle();
});
afterEach(() => {
    app.unmount();
    closeNewSandbox();
    newSandboxBusy.value = false;
    readySandboxes.value = new Set();
    dismissReceipt();
});

it(`takes its reader into a sandbox connected by its address, with no form left over it and nothing said of it being ready`, async () => {
    expect(forms()).toBe(1);
    const add = newSandbox.value!.here.add;
    add.pick.value = ATTACH;
    add.name.value = `intentic`;
    add.attach.domain.value = `elsewhere.example.com`;
    await newSandbox.value!.create();
    await settle();

    expect(useSandbox().sandboxes.value.map((row) => row.daemonUrl)).toEqual([`https://live.example.com`, `https://elsewhere.example.com`]);
    expect({ forms: forms(), asked: newSandboxAsked.value, busy: newSandboxBusy.value }).toEqual({ forms: 0, asked: false, busy: false });
    expect(router.currentRoute.value.path).toMatch(/^\/s\/[^/]*made\/agents$/);
    expect([receipt.value, readySandboxes.value.size]).toEqual([undefined, 0]);
});

it(`leaves its reader where they are while one is set up elsewhere, and says once that it is ready`, async () => {
    newSandbox.value!.here.add.pick.value = COMMAND;
    await newSandbox.value!.create();
    await settle();
    expect({ forms: forms(), asked: newSandboxAsked.value, busy: newSandboxBusy.value }).toEqual({ forms: 0, asked: false, busy: true });

    asked.reportedIn(`made`);
    await settle();
    expect({ forms: forms(), busy: newSandboxBusy.value, path: router.currentRoute.value.path }).toEqual({ forms: 0, busy: false, path: `/s/live/settings` });
    expect([receipt.value?.tone, [...readySandboxes.value]]).toEqual([`done`, [`made`]]);
});
