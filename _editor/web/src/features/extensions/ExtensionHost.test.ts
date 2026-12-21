// An extension's page while the shell is still finding out whether that view exists: extensions still loading, or the
// repos and capabilities they detect from not answered yet. It draws the wait (the page as it last looked) and never
// "Nothing here", which is a claim only a settled shell can make; once settled, a view nobody contributes says so. A read
// it detects from that failed is said as a failure with a retry: under failing reads the demo's Pipelines, Docs,
// Maintenance and Workflows pages all said "no longer in the workspace" about views nobody could look for. Arriving on a
// view that is settled as not there (a switch along the rail to a sandbox without it, a stale link) lands on the
// sandbox's Agents board instead; only a view that goes while on screen says "Nothing here" in place.
import "@intentic/testing/dom";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { Loaded } from "@intentic/extension-api";
import { type App, createApp, h, nextTick, ref, shallowRef } from "vue";
import * as actualVueRouter from "vue-router";

const loaded = shallowRef(false);
const READY: Loaded<unknown> = { state: `ready`, data: {}, refreshing: false, refreshError: undefined };
const panelsRead = ref<Loaded<unknown>>(READY);
const capabilitiesRead = ref<Loaded<unknown>>(READY);
const activations = shallowRef<unknown[]>([]);
const replace = jest.fn(async () => undefined);

jest.doMock(`vue-router`, () => ({
    ...actualVueRouter,
    // SAFETY: ExtensionHost reads only `params` and the frame off the route; nothing else of a resolved location is touched.
    useRoute: () => ({ params: { sandbox: `box`, ext: `deployments`, key: `komodo` }, query: {}, meta: { frame: `inside`, page: `extension` } }) as never,
    // SAFETY: ExtensionHost only calls `replace` on the router.
    useRouter: () => ({ replace }) as never,
}));
jest.doMock(`../../workbench/views/extensionStatuses`, () => ({ extensionsLoaded: loaded, extensionStatuses: shallowRef([]) }));
jest.doMock(`../../models/extensions/usePanels`, () => ({ usePanels: () => ({ panels: ref([]), loaded: panelsRead }) }));
jest.doMock(`../../models/capabilities/useCapabilities`, () => ({
    useCapabilities: () => ({ capabilities: ref([]), loaded: capabilitiesRead }),
}));
jest.doMock(`../../models/extensions/useExtensions`, () => ({ useExtensions: () => ({ extensions: ref([]) }) }));
// No extension contributes the view unless a test hands one: the page is either still waiting or, once settled, empty.
// The view ids and the path a view is linked at are read by modules the page imports (the Inbox's area among them), so the
// mock keeps them as the registry has them.
const { extensionPath, INBOX_VIEW_ID } = await import("../../workbench/views/registry");
jest.doMock(`../../workbench/views/registry`, () => ({ detectActivations: () => activations.value, registeredViews: () => [], extensionPath, INBOX_VIEW_ID }));
jest.doMock(`../../app/clientDiagnostics`, () => ({ describeError: () => ({ message: ``, fields: {} }), reportClient: () => undefined }));

const { default: ExtensionHost } = await import("./ExtensionHost.vue");
const { t } = await import("@intentic/ui/i18n");

const mounted: { app: App; el: HTMLElement }[] = [];
beforeEach(() => {
    jest.useFakeTimers();
    loaded.value = false;
    panelsRead.value = READY;
    capabilitiesRead.value = READY;
    activations.value = [];
    replace.mockClear();
});
afterEach(() => {
    for (const { app, el } of mounted.splice(0)) {
        app.unmount();
        el.remove();
    }
    jest.useRealTimers();
});

const mountHost = (): HTMLElement => {
    const el = document.createElement(`div`);
    document.body.append(el);
    const app = createApp({ render: () => h(ExtensionHost) });
    app.mount(el);
    mounted.push({ app, el });
    return el;
};

const nothingHere = (): string => t(`extensions.extensionHost.nothingHereViewsContent`);

it(`waits, never saying "nothing here", while the extensions are still loading`, async () => {
    const el = mountHost();
    await advanceTimersByTimeAsync(250);

    expect(el.textContent).not.toContain(nothingHere());
    expect(el.querySelector(`[aria-busy="true"]`)).not.toBeNull();
});

it(`waits on the capabilities a view detects from, even with every extension loaded`, async () => {
    loaded.value = true;
    capabilitiesRead.value = { state: `waiting`, since: Date.now(), retry: undefined };
    const el = mountHost();
    await advanceTimersByTimeAsync(250);

    expect(el.textContent).not.toContain(nothingHere());
    expect(el.querySelector(`[aria-busy="true"]`)).not.toBeNull();
});

it(`lands on the Agents board when it arrives on a view nobody contributes, never saying "nothing here"`, async () => {
    const el = mountHost();
    loaded.value = true;
    await nextTick();
    await advanceTimersByTimeAsync(250);

    expect(replace).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledWith(expect.stringMatching(/\/agents$/u));
    expect(el.textContent).not.toContain(nothingHere());
});

it(`says the view is gone in place when it goes while on screen`, async () => {
    loaded.value = true;
    activations.value = [{ extension: { id: `deployments` }, activation: { key: `komodo` } }];
    const el = mountHost();
    await advanceTimersByTimeAsync(250);
    activations.value = [];
    await nextTick();
    await advanceTimersByTimeAsync(250);

    expect(replace).not.toHaveBeenCalled();
    expect(el.textContent).toContain(nothingHere());
});

it(`says a failed read of what views are detected from as a failure with a retry, never "nothing here"`, async () => {
    const retry = jest.fn();
    loaded.value = true;
    panelsRead.value = { state: `failed`, error: `The sandbox said no.`, retry };
    const el = mountHost();
    await advanceTimersByTimeAsync(250);

    expect(el.textContent).not.toContain(nothingHere());
    expect(el.textContent).toContain(t(`extensions.extensionHost.couldntFindViews`));
    expect(el.textContent).toContain(`The sandbox said no.`);
    [...el.querySelectorAll(`button`)].find((button) => button.textContent?.includes(t(`ui.action.tryAgain`)))?.click();
    expect(retry).toHaveBeenCalledTimes(1);
});
