import type { AddCapabilityInput } from "@intentic/capability-catalog";
import type { Loaded } from "@intentic/extension-api";
import type { CapabilityRecommendation, CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import type { RemoteRefs } from "@intentic/sandbox-contract/schemas/git/remote-refs";
import type { ForticlientConnection } from "@intentic/sandbox-contract/schemas/vpn";
import { type App, type Component, defineComponent, h, nextTick, ref } from "vue";
import * as actualVueRouter from "vue-router";
import { mounting } from "./mounting";
import type { PageRoute } from "../features/capabilities/capabilityRoute";

/** The sandbox the page stands inside, so each move it makes lands on an address inside it. */
export const BOX = `a1b2c3d4e5f6`;

const READY: Loaded<unknown> = { state: `ready`, data: {}, refreshing: false, refreshError: undefined };

const nothing = defineComponent({ render: () => null });

interface PageStandIns {
    /** Extensions whose contributed tiles join the static catalog. */
    readonly enabled?: readonly unknown[];
    /** The two dialogs that mint credentials against a daemon, drawn as nothing unless a suite reads them. */
    readonly browserDialog?: Component;
    readonly hostDialog?: Component;
    readonly plugins?: readonly ((app: App) => void)[];
}

/**
 * The Capabilities page over a sandbox that answered and holds nothing: call it once at the top of a suite, after the
 * suite's own mocks, then set what the sandbox holds, `open` a tile, and read the daemon calls off the spies.
 */
export const capabilitiesPage = async ({ enabled = [], browserDialog = nothing, hostDialog = nothing, plugins = [] }: PageStandIns = {}) => {
    const mount = mounting();
    const route: { entry: string; query: PageRoute[`query`] } = { entry: ``, query: {} };
    // The spies are handed only the arguments declared here: a signal or a progress callback is not theirs to pin.
    const page = {
        push: jest.fn(),
        replace: jest.fn(),
        capabilities: ref<CapabilitySummary[]>([]),
        loaded: ref<Loaded<unknown>>(READY),
        recommendations: ref<CapabilityRecommendation[]>([]),
        add: jest.fn<(input: AddCapabilityInput) => Promise<void>>(async () => {}),
        dismiss: jest.fn(async () => {}),
        readRemoteRefs: jest.fn<(url: string, token?: string, keeping?: string) => Promise<RemoteRefs>>(async () => ({ refs: [] })),
        importForticlient: jest.fn<(xml: string) => Promise<ForticlientConnection[]>>(),
    };
    const writes = () => ({ mutateAsync: jest.fn(), isPending: ref(false) });

    jest.doMock(`vue-router`, () => ({
        ...actualVueRouter,
        useRoute: () => ({ meta: { frame: `inside`, page: `capabilities` }, params: { sandbox: BOX, entry: route.entry }, query: route.query }),
        useRouter: () => ({ push: page.push, replace: page.replace, resolve: (to: string) => ({ href: to }) }),
    }));
    jest.doMock(`../models/capabilities/useCapabilities`, () => ({
        useCapabilities: () => ({
            recommendationFor: (id: string) => page.recommendations.value.find(({ entry }) => entry === id),
            capabilities: page.capabilities,
            loaded: page.loaded,
            error: ref(undefined),
            add: (input: AddCapabilityInput) => page.add(input),
            remove: writes(),
            rename: writes(),
            refetch: jest.fn(),
            dismissRecommendation: { ...writes(), mutateAsync: page.dismiss },
        }),
        browseMarketplace: jest.fn(),
        readRemoteRefs: (url: string, token?: string, keeping?: string) => page.readRemoteRefs(url, token, keeping),
        probeCapability: jest.fn(),
    }));
    jest.doMock(`../models/extensions/useExtensions`, () => ({
        useExtensions: () => ({ contributionOf: () => undefined, enabled: ref(enabled), extensions: ref(enabled), loaded: ref(READY) }),
    }));
    jest.doMock(`../features/extensions/useRegistry`, () => ({ useRegistry: () => ({ entries: ref([]) }) }));
    jest.doMock(`../models/terminal/useBackgroundProcesses`, () => ({
        useBackgroundProcesses: () => ({ rows: ref([]), busy: ref(undefined), start: jest.fn(), stop: jest.fn() }),
        viewProcessLogs: jest.fn(),
    }));
    jest.doMock(`../models/sandbox/devices/useLiveLinks`, () => ({
        importForticlient: page.importForticlient,
        useLiveLinks: () => ({ links: ref([]), error: ref(undefined), open: jest.fn(), close: jest.fn() }),
    }));
    jest.doMock(`../features/capabilities/connect/BrowserProfileDialog.vue`, () => ({ default: browserDialog }));
    jest.doMock(`../features/capabilities/connect/hosts/HostConnectDialog.vue`, () => ({ default: hostDialog }));

    const { default: Capabilities } = await import("../features/capabilities/Capabilities.vue");
    const link = defineComponent({
        props: { to: String },
        setup:
            (props, { slots }) =>
            () =>
                h(`a`, { href: props.to }, slots[`default`]?.()),
    });

    // The page reads which tile it is on, and which of its rows is open, once at setup.
    const open = (entry: string, query: PageRoute[`query`] = {}): HTMLElement => {
        Object.assign(route, { entry, query });
        return mount(Capabilities, {}, { plugins: [(app) => app.component(`RouterLink`, link), ...plugins] });
    };
    return { ...page, open };
};

/** A tile an extension contributes, as `enabled` takes it. */
export const contributing = (tile: { id: string; kind: string; name: string; category: string; fields?: readonly unknown[] }): unknown => ({
    id: `intentic.${tile.id}`,
    manifest: {
        contributes: {
            capabilities: [
                {
                    id: tile.id,
                    kind: tile.kind,
                    catalog: { name: tile.name, category: tile.category, description: `Lets the agent use ${tile.name}.` },
                    fields: tile.fields ?? [],
                },
            ],
        },
    },
});

export const type = async (box: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> => {
    box.value = value;
    box.dispatchEvent(new Event(`input`, { bubbles: true }));
    await nextTick();
};

export const buttonSaying = (el: ParentNode, words: string): HTMLButtonElement | undefined =>
    [...el.querySelectorAll(`button`)].find((button) => button.textContent?.includes(words));

/** Submits the way the button does: Add is a PrimeVue component that dispatches this event. */
export const submit = (el: HTMLElement): void => {
    el.querySelector(`form`)!.dispatchEvent(new Event(`submit`, { bubbles: true, cancelable: true }));
};
