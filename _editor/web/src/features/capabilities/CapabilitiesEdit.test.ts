// Mounts the vpn tile over a live tunnel: its settings open in its own row, filled from the connection not the tile, a
// credential never shown survives a save untouched, and a second tunnel is added in a new row at the top.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { createApp, defineComponent, h, nextTick, ref } from "vue";
import type { AddCapabilityInput } from "@intentic/capability-catalog";
import { VAULTED } from "@intentic/sandbox-contract/policy/capability-secrets";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { IconStub } from "@intentic/ui/testing";
import * as actualVueRouter from "vue-router";
import type { PageRoute } from "./capabilityRoute";

// The page as the shell routes it: inside a sandbox, so each move the page makes lands on an address inside it.
const BOX = `a1b2c3d4e5f6`;
const CAPABILITIES_ROUTE = { frame: `inside`, page: `capabilities` } as const;

// Import-time globals a mounted view needs: ui's useDevice reads matchMedia, environment.ts reads window.env.

// Which row is open lives in the URL (`edit`, or `new` for the new one), mirroring how the page reads the tile off the path.
let query: PageRoute[`query`] = {};
const replace = jest.fn();
jest.doMock(`vue-router`, () => ({
    ...actualVueRouter,
    useRoute: () => ({ meta: CAPABILITIES_ROUTE, params: { sandbox: BOX, entry: `vpn` }, query }) as never,
    // `resolve` as well as `push`: a row's menu carries the address of what it opens.
    useRouter: () => ({ push: jest.fn(), replace, resolve: (to: string) => ({ href: to }) }) as never,
}));

// `secrets: ['config']` marks the WireGuard key as stored but withheld, distinguishing a real secret from an empty
// box.
const capabilities = ref<CapabilitySummary[]>([]);
const office = (): CapabilitySummary => ({
    id: `office`,
    kind: `vpn`,
    status: { state: `active` },
    config: { provider: `wireguard`, autoConnect: `on` },
    secrets: [`config`],
});

const add = jest.fn<(input: AddCapabilityInput) => Promise<void>>(async () => {});
jest.doMock(`../../models/capabilities/useCapabilities`, () => ({
    useCapabilities: () => ({
        recommendationFor: () => undefined,
        capabilities,
        loaded: ref({ state: `ready`, data: {}, refreshing: false, refreshError: undefined }),
        error: ref(undefined),
        add: (input: AddCapabilityInput) => add(input),
        remove: { mutateAsync: jest.fn(), isPending: ref(false) },
        rename: { mutateAsync: jest.fn(), isPending: ref(false) },
        refetch: jest.fn(),
        dismissRecommendation: { mutateAsync: jest.fn(), isPending: ref(false) },
    }),
    browseMarketplace: jest.fn(),
    // The connect forms read these at link time though no case here opens one; a mock missing a name anything in
    // the graph imports is refused.
    readRemoteRefs: jest.fn(async () => ({ refs: [] })),
    probeCapability: jest.fn(),
}));
jest.doMock(`../../models/extensions/useExtensions`, () => ({
    useExtensions: () => ({ contributionOf: () => undefined, enabled: ref([]), extensions: ref([]), loaded: ref({ state: `ready`, data: {}, refreshing: false, refreshError: undefined }) }),
}));
jest.doMock(`../extensions/useRegistry`, () => ({ useRegistry: () => ({ entries: ref([]) }) }));
jest.doMock(`../../models/terminal/useBackgroundProcesses`, () => ({
    useBackgroundProcesses: () => ({ rows: ref([]), busy: ref(undefined), start: jest.fn(), stop: jest.fn() }),
    viewProcessLogs: jest.fn(),
}));
// LiveLinkRows opens as well as lists, so `error` must be present or the render throws.
jest.doMock(`../../models/sandbox/devices/useLiveLinks`, () => ({
    importForticlient: jest.fn(),
    useLiveLinks: () => ({ links: ref([]), error: ref(undefined), open: jest.fn(), close: jest.fn() }),
}));
jest.doMock(`./connect/BrowserProfileDialog.vue`, () => ({ default: defineComponent({ render: () => null }) }));
jest.doMock(`./connect/hosts/HostConnectDialog.vue`, () => ({ default: defineComponent({ render: () => null }) }));

const { default: Capabilities } = await import("./Capabilities.vue");

const mount = (): HTMLElement => {
    const el = document.createElement(`div`);
    document.body.append(el);
    const app = createApp({ render: () => h(Capabilities) });
    app.component(`Icon`, IconStub);
    app.component(
        `RouterLink`,
        defineComponent({
            props: { to: String },
            setup:
                (props, { slots }) =>
                () =>
                    h(`a`, { href: props.to }, slots["default"]?.()),
        }),
    );
    app.directive(`tooltip`, {});
    app.mount(el);
    return el;
};

const start = (editing: string | undefined, more: PageRoute[`query`] = {}): HTMLElement => {
    query = { ...more };
    if (editing !== undefined) {
        query[`edit`] = editing;
    }
    capabilities.value = [office()];
    add.mockClear();
    replace.mockClear();
    return mount();
};

// Submits the way the button does: Add is a PrimeVue component that dispatches this event.
const submitForm = async (el: HTMLElement): Promise<void> => {
    el.querySelector(`form`)!.dispatchEvent(new Event(`submit`, { bubbles: true, cancelable: true }));
    await waitFor(() => expect(add).toHaveBeenCalledTimes(1));
    await nextTick();
};

const nameBox = (el: HTMLElement): HTMLInputElement | null =>
    [...el.querySelectorAll(`label`)].find((label) => label.textContent?.startsWith(`Name`))?.querySelector(`input`) ?? null;
const wireguardBox = (el: HTMLElement): HTMLTextAreaElement => el.querySelector(`textarea`)!;

it(`opens a live connection's own settings in its row, and offers to save them once one changes`, async () => {
    const el = start(`office`);

    // The open row is the connection's own: its head names it, and pressing it again closes it.
    const open = [...el.querySelectorAll(`[aria-expanded="true"]`)];
    expect(open.map((head) => head.textContent?.includes(`office`))).toEqual([true]);
    // No name box: renaming is its own migration (see askRename), not a text field here.
    expect(nameBox(el)).toBeNull();
    // Nothing changed, so nothing to save: a working connection's open row asks nothing of the reader.
    expect(el.textContent).not.toContain(`Save changes`);

    // Blank because it was never sent; the placeholder says so where the eye already is.
    expect(wireguardBox(el).value).toBe(``);
    expect(wireguardBox(el).placeholder).toContain(`already set`);
    expect(wireguardBox(el).placeholder).toContain(`blank keeps it`);

    // The button's word is the first thing to check before saving over a live connection.
    wireguardBox(el).value = `[Interface]`;
    wireguardBox(el).dispatchEvent(new Event(`input`, { bubbles: true }));
    await nextTick();
    expect(el.textContent).toContain(`Save changes`);
});

it(`saves over the same connection and keeps the credential it was never shown`, async () => {
    const el = start(`office`);

    await submitForm(el);

    // Same id: an edit, not a second tunnel. VAULTED marks the kept key instead of an empty config.
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ id: `office`, kind: `vpn` }));
    expect(add.mock.calls[0]?.[0].config).toEqual({ provider: `wireguard`, config: VAULTED, autoConnect: `on` });
});

it(`replaces the credential when one is actually typed`, async () => {
    const el = start(`office`);

    const box = wireguardBox(el);
    box.value = `[Interface]\nPrivateKey = NEW\n`;
    box.dispatchEvent(new Event(`input`, { bubbles: true }));
    await nextTick();
    // A typed value is a value meant: the placeholder only covers a box left alone.
    expect(box.placeholder).not.toContain(`already set`);

    await submitForm(el);
    expect(add.mock.calls[0]?.[0].config[`config`]).toBe(`[Interface]\nPrivateKey = NEW`);
});

// With no row open the tile is its list, and Add opens a new row at its top; the name is pre-filled free (the tile's
// id) so submit makes a second tunnel.
it(`rests on its list with nothing open, and adds a second connection in a new row at the top`, () => {
    const resting = start(undefined);
    expect(resting.querySelector(`form`)).toBeNull();
    [...resting.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === `Add`)?.click();
    expect(String(replace.mock.calls.at(-1)?.[0])).toContain(`new=1`);

    const el = start(undefined, { new: `1` });
    expect(el.querySelector(`[data-capability-draft]`)?.textContent).toContain(`vpn`);
    expect(nameBox(el)?.value).toBe(`vpn`);
    // New name, nothing stored under it: the credential is a question again, not a promise.
    expect(wireguardBox(el).placeholder).not.toContain(`already set`);
});
