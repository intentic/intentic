import "@intentic/testing/dom";
import type { IntenticApi } from "@intentic/extension-api";
import { waitFor } from "@intentic/testing/bun";

// The page against a fake host whose sandbox refuses both of its reads, the feed and the status beside it.

Object.defineProperty(window, `matchMedia`, {
    value: (query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }),
    configurable: true,
});

await import("@intentic/testing/bun-vue");
const { createApp, h, ref } = await import("vue");
const { QueryClient, VueQueryPlugin } = await import("@tanstack/vue-query");
const { Icon } = await import("@intentic/extension-ui");
const { bindHost } = await import("./host");
const { default: ActivityView } = await import("./ActivityView.vue");

let unmount: (() => void) | undefined;
afterEach(() => unmount?.());

it(`says once that the sandbox refused, and asks again for both reads`, async () => {
    const feed = jest.fn(() => Promise.reject(new Error(`The sandbox did not answer.`)));
    const status = jest.fn();
    bindHost({
        sandbox: {
            key: (name: string) => [name],
            readKey: (name: string) => [name],
            reachable: () => true,
            rpc: { activity: { list: feed, status } },
            query: () => ({ query: { data: ref(undefined), refetch: status }, loaded: ref({ state: `waiting` }), error: ref(`The sandbox did not answer.`) }),
        },
        route: { query: () => ({}), setQuery: () => undefined },
    } as unknown as IntenticApi);
    const el = document.createElement(`div`);
    document.body.append(el);
    const app = createApp({ render: () => h(ActivityView) });
    app.use(VueQueryPlugin, { queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }) });
    app.component(`Icon`, Icon);
    app.directive(`tooltip`, {});
    app.mount(el);
    unmount = () => {
        app.unmount();
        el.remove();
    };

    const again = await waitFor(() => {
        const presses = [...el.querySelectorAll(`button`)].filter((each) => each.textContent?.includes(`Try again`));
        expect(presses).toHaveLength(1);
        return presses[0]!;
    });
    expect(el.textContent?.split(`The sandbox did not answer.`)).toHaveLength(2);

    again.click();
    expect(feed).toHaveBeenCalledTimes(2);
    expect(status).toHaveBeenCalledTimes(1);
});
