import "@intentic/testing/dom";
import type { IntenticApi } from "@intentic/extension-api";
import { waitFor } from "@intentic/testing/bun";

// The page against a fake host with nothing standing and one automation on offer, as a phone or a full list has it: the
// offers are under everything else, screens below the place where the draft opens.

Object.defineProperty(window, `matchMedia`, {
    value: (query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }),
    configurable: true,
});

await import("@intentic/testing/bun-vue");
const { createApp, h, ref } = await import("vue");
const { QueryClient, VueQueryPlugin } = await import("@tanstack/vue-query");
const { Icon } = await import("@intentic/extension-ui");
const { bindHost } = await import("./host");
const { default: AutomationsView } = await import("./AutomationsView.vue");

const ANSWERS: Readonly<Record<string, unknown>> = {
    "automations.list": { automations: [] },
    "automations.catalog": {
        sources: [],
        templates: [
            { id: `review-agent-work`, title: `Review agent work`, requires: [], trigger: { kind: `schedule`, cron: `0 3 * * *` }, prompt: `Review it.`, offer: `create` },
        ],
    },
    "blocks.list": { blocks: [] },
};

const fakeHost = (): IntenticApi =>
    ({
        sandbox: {
            readKey: (name: string) => [name],
            origin: () => undefined,
            role: () => `owner`,
            rpc: {},
            query: ({ queryKey, select }: { queryKey: unknown; select?: (answer: unknown) => unknown }) => {
                const key = (Array.isArray(queryKey) ? queryKey : ((queryKey as { value?: unknown[] }).value ?? []))[0] as string;
                const answer = ANSWERS[key];
                const value = answer === undefined ? undefined : (select?.(answer) ?? answer);
                return { query: { data: ref(value) }, loaded: ref({ state: `ready`, value, refreshError: undefined }), error: ref(undefined) };
            },
        },
        workspace: { capabilities: () => [], repos: () => [] },
        models: { rungs: () => [], describe: () => undefined },
        route: { query: () => ({}), setQuery: () => undefined },
    }) as unknown as IntenticApi;

let unmount: (() => void) | undefined;
afterEach(() => unmount?.());

it(`shows the draft a press at the foot of the list opened, from its top`, async () => {
    localStorage.setItem(`intentic.automations.lens`, `list`);
    const shown: { readonly text: string; readonly block: unknown }[] = [];
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement, how?: boolean | ScrollIntoViewOptions): void {
        shown.push({ text: this.textContent ?? ``, block: typeof how === `object` ? how.block : how });
    };
    bindHost(fakeHost());
    const el = document.createElement(`div`);
    document.body.append(el);
    const app = createApp({ render: () => h(AutomationsView) });
    app.use(VueQueryPlugin, { queryClient: new QueryClient() });
    app.component(`Icon`, Icon);
    app.directive(`tooltip`, {});
    app.mount(el);
    unmount = () => {
        app.unmount();
        el.remove();
    };
    const offer = await waitFor(() => {
        const found = [...el.querySelectorAll(`button`)].filter((button) => button.textContent?.includes(`Review agent work`) === true);
        expect(found).toHaveLength(1);
        return found[0]!;
    });
    offer.click();
    await waitFor(() => expect(shown).toHaveLength(1));
    expect(shown[0]!.block).toBe(`start`);
    expect(shown[0]!.text).toContain(`Review it.`);
});
