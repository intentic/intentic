import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { IntenticApi } from "@intentic/extension-api";
import { type Settings, SettingsSchema, type Snapshot } from "./wire";

// The settings page against a fake host. What a tab saves is written by the page: a tab left before the answer used to
// drop its word that it had saved, and the page went on showing what stood before.

Object.defineProperty(window, `matchMedia`, {
    value: (query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }),
    configurable: true,
});

await import("@intentic/testing/bun-vue");
const { createApp, h, ref } = await import("vue");
const { QueryClient, VueQueryPlugin } = await import("@tanstack/vue-query");
const { default: PrimeVue } = await import("primevue/config");
const { Icon } = await import("@intentic/extension-ui");
const { registerExtensionMessages } = await import("@intentic/extension-ui/i18n");
const { extensionIdOf } = await import("@intentic/extension-manifest");
const { manifest } = await import("./manifest.js");
const { messages } = await import("./i18n.js");
await registerExtensionMessages(extensionIdOf(manifest), messages);
const { bindHost } = await import("./host");
const { default: NetworkSettingsView } = await import("./NetworkSettingsView.vue");

const snapshotOf = (settings: Settings): Snapshot => ({
    sources: [],
    counts: { total: 0, unread: 0, saved: 0, sources: {} } as unknown as Snapshot[`counts`],
    settings,
    canWrite: true,
    uncurated: 0,
    publishing: { waiting: [] } as unknown as Snapshot[`publishing`],
    peers: [],
    roles: {} as Snapshot[`roles`],
    reading: false,
});

const fakeHost = () => {
    const query = ref<Readonly<Record<string, string>>>({ section: `curation` });
    const writes: { readonly key: string; readonly value: unknown; readonly answer: () => void; readonly refuse: (why: Error) => void }[] = [];
    let stands = SettingsSchema.parse({ curationRules: `Before` });
    const reads: string[] = [];
    const api = {
        sandbox: { key: (...parts: string[]) => parts },
        links: { sandboxSettings: (page: string) => page },
        href: (page: string) => page,
        navigate: () => undefined,
        route: { query: () => query.value, setQuery: (next: Record<string, string | undefined>) => (query.value = Object.fromEntries(Object.entries(next).flatMap(([key, value]) => (value === undefined ? [] : [[key, value]])))) },
        settings: {
            set: (key: string, value: unknown) =>
                new Promise<void>((resolve, reject) => {
                    writes.push({
                        key,
                        value,
                        answer: () => {
                            stands = { ...stands, [key]: value };
                            resolve();
                        },
                        refuse: reject,
                    });
                }),
        },
        backend: {
            json: async (path: string) => {
                reads.push(path);
                return snapshotOf(stands);
            },
        },
    };
    return { api: api as unknown as IntenticApi, query, writes, reads };
};

let unmount: (() => void) | undefined;
afterEach(() => unmount?.());

const mount = (api: IntenticApi): HTMLElement => {
    bindHost(api);
    const el = document.createElement(`div`);
    document.body.append(el);
    const app = createApp({ render: () => h(NetworkSettingsView) });
    app.use(PrimeVue);
    app.use(VueQueryPlugin, { queryClient: new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } }) });
    app.component(`Icon`, Icon);
    app.directive(`tooltip`, {});
    app.mount(el);
    unmount = () => {
        app.unmount();
        el.remove();
    };
    return el;
};

const press = (el: HTMLElement, text: string): void => [...el.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === text)?.click();
const rules = (el: HTMLElement): HTMLTextAreaElement => el.querySelector(`textarea`)!;

const savedFrom = async (host: ReturnType<typeof fakeHost>, el: HTMLElement): Promise<void> => {
    await waitFor(() => expect(rules(el).value).toBe(`Before`));
    rules(el).value = `After`;
    rules(el).dispatchEvent(new Event(`input`));
    press(el, `Save`);
    await waitFor(() => expect(host.writes).toHaveLength(1));
    host.query.value = { section: `peers` };
    await waitFor(() => expect(el.querySelector(`textarea`)).toBeNull());
};

test(`a tab left while its save is out shows what was saved when the reader comes back to it`, async () => {
    const host = fakeHost();
    const el = mount(host.api);
    await savedFrom(host, el);

    host.writes[0]?.answer();
    await waitFor(() => expect(host.reads).toHaveLength(2));
    expect(host.writes.map(({ key }) => key)).toEqual([`curationRules`]);
    host.query.value = { section: `curation` };
    await waitFor(() => expect(rules(el).value).toBe(`After`));
});

test(`a save refused after the reader left its tab says so, and the page reads what stands`, async () => {
    const host = fakeHost();
    const el = mount(host.api);
    await savedFrom(host, el);

    host.writes[0]?.refuse(new Error(`only a maintainer may change this`));
    await waitFor(() => expect(el.textContent).toContain(`only a maintainer may change this`));
    expect(host.writes).toHaveLength(1);
    await waitFor(() => expect(host.reads).toHaveLength(2));
});
