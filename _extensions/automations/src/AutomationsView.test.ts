import "@intentic/testing/dom";
import type { IntenticApi } from "@intentic/extension-api";
import type { AutomationSummary } from "@intentic/sandbox-contract/schemas/automations";
import { waitFor } from "@intentic/testing/bun";

// The page against a fake host, its words their catalog keys.

Object.defineProperty(window, `matchMedia`, {
    value: (query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }),
    configurable: true,
});

await import("@intentic/testing/bun-vue");
const { createApp, h, ref } = await import("vue");
const { QueryClient, VueQueryPlugin } = await import("@tanstack/vue-query");
const { Icon } = await import("@intentic/extension-ui");
const { attentionBadge, automationsAttention } = await import("./attention");
const { bindHost } = await import("./host");
const { default: AutomationsView } = await import("./AutomationsView.vue");

const ANSWERS: Readonly<Record<string, unknown>> = {
    "automations.catalog": {
        sources: [],
        templates: [
            { id: `review-agent-work`, title: `Review agent work`, requires: [], trigger: { kind: `schedule`, cron: `0 3 * * *` }, prompt: `Review it.`, offer: `create` },
        ],
    },
    "blocks.list": { blocks: [] },
};

// The test DOM has no scrolling of an element, and the calendar opens on its first wake.
HTMLElement.prototype.scrollTo = () => undefined;

type Switch = { readonly id: string; readonly enabled: boolean };
const fakeHost = (automations: readonly AutomationSummary[], setEnabled: (press: Switch) => Promise<void>): IntenticApi =>
    ({
        sandbox: {
            readKey: (name: string) => [name],
            origin: () => undefined,
            role: () => `owner`,
            rpc: { automations: { setEnabled } },
            query: ({ queryKey, select }: { queryKey: unknown; select?: (answer: unknown) => unknown }) => {
                const key = (Array.isArray(queryKey) ? queryKey : ((queryKey as { value?: unknown[] }).value ?? []))[0] as string;
                const answer = key === `automations.list` ? { automations } : ANSWERS[key];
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

const open = (automations: readonly AutomationSummary[] = []): { readonly el: HTMLElement; readonly switched: readonly Switch[] } => {
    const switched: Switch[] = [];
    const queryClient = new QueryClient();
    const setEnabled = async (press: Switch): Promise<void> => {
        switched.push(press);
        queryClient.setQueryData([`automations.list`], {
            automations: automations.map((each) => (each.id === press.id ? { ...each, enabled: press.enabled } : each)),
        });
    };
    bindHost(fakeHost(automations, setEnabled));
    const el = document.createElement(`div`);
    document.body.append(el);
    const app = createApp({ render: () => h(AutomationsView) });
    app.use(VueQueryPlugin, { queryClient });
    app.component(`Icon`, Icon);
    app.directive(`tooltip`, {});
    app.mount(el);
    unmount = () => {
        app.unmount();
        el.remove();
    };
    return { el, switched };
};

// As a phone or a full list has it: the offers are under everything else, screens below the place where the draft opens.
it(`shows the draft a press at the foot of the list opened, from its top`, async () => {
    localStorage.setItem(`intentic.automations.lens`, `list`);
    const shown: { readonly text: string; readonly block: unknown }[] = [];
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement, how?: boolean | ScrollIntoViewOptions): void {
        shown.push({ text: this.textContent ?? ``, block: typeof how === `object` ? how.block : how });
    };
    const { el } = open();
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

const failed = { at: 1, outcome: `error` as const };
const job = (id: string, extra: Partial<AutomationSummary> = {}): AutomationSummary => ({
    id,
    trigger: { kind: `event` },
    prompt: `Do the thing.`,
    enabled: true,
    runs: [],
    group: `Growth`,
    ...extra,
});
const JOBS = [
    job(`answers-mentions`),
    job(`posts-changelog`, { enabled: false, runs: [failed], quarantined: { at: 2, failures: 3 } }),
    job(`triages`, { group: `Support`, runs: [failed] }),
    job(`off-by-hand`, { group: `Releases`, enabled: false }),
];
const chips = (el: Element): string[] => [...el.querySelectorAll(`[role="img"]`)].map((chip) => chip.textContent?.trim() ?? ``).filter((text) => text !== ``);

// What the rail's tile counts wakes on nothing, so the calendar has no place for it, and no filter may hide it either.
it.each([`calendar`, `list`])(`leads from the tile's number to what the sandbox switched off, on the %s`, async (lens) => {
    localStorage.setItem(`intentic.automations.lens`, lens);
    automationsAttention.state.value = JOBS;
    const { el, switched } = open(JOBS);
    const group = await waitFor(() => {
        const found = [...el.querySelectorAll(`section`)].filter((section) => section.textContent?.includes(`switchedOffForFailing`) === true);
        expect(found).toHaveLength(1);
        return found[0]!;
    });
    expect(chips(group)).toEqual([`1`]);
    expect(group.textContent).toContain(`posts-changelog`);
    expect(group.textContent).not.toContain(`triages`);
    expect(el.textContent?.split(`posts-changelog`)).toHaveLength(2);

    // The one shelf it is on wears the same number, one whose job only failed a point, and no shelf a tally.
    const shelf = (label: string): Element => [...el.querySelectorAll(`nav button`)].find((row) => row.textContent?.includes(label) === true)!;
    expect(chips(shelf(`Growth`))).toEqual([`1`]);
    expect(shelf(`Support`).querySelector(`[aria-label$="automationRail.failing"]`)).not.toBeNull();
    expect([...el.querySelectorAll(`nav button`)].map((row) => row.textContent?.trim().replace(/^.*\./u, ``))).toEqual([`all`, `Growth1`, `Releases`, `Support`]);

    // Switched back on, it leaves the tile with the answer the page itself reads, not at the tile's next turn to ask.
    expect(attentionBadge()?.count).toBe(1);
    group.querySelector<HTMLElement>(`[role="switch"]`)!.click();
    await waitFor(() => expect(attentionBadge()).toBeUndefined());
    expect(switched).toEqual([{ id: `posts-changelog`, enabled: true }]);
});

it(`keeps what the tile counts over the list whatever the filter, and says nothing matches only of the list`, async () => {
    localStorage.setItem(`intentic.automations.lens`, `list`);
    const { el } = open([...JOBS, job(`one-more`), job(`and-another`)]);
    const pick = async (tab: string): Promise<void> => {
        const button = await waitFor(() => {
            const found = [...el.querySelectorAll<HTMLElement>(`[role="tab"]`)].filter((each) => each.textContent?.trim().endsWith(`.${tab}`) === true);
            expect(found).toHaveLength(1);
            return found[0]!;
        });
        // A filter narrows and counts nothing.
        expect(button.textContent).not.toMatch(/\d/u);
        button.click();
    };
    await pick(`errors`);
    await waitFor(() => expect(el.textContent).not.toContain(`answers-mentions`));
    expect(el.textContent).toContain(`triages`);
    expect(el.textContent).toContain(`posts-changelog`);
    await pick(`on`);
    await waitFor(() => expect(el.textContent).toContain(`answers-mentions`));
    expect(el.textContent).toContain(`posts-changelog`);
    expect(el.textContent).not.toContain(`nothingMatchesFilter`);
});
