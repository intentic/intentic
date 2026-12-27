// What a hub does with an address its index does not offer, and which row a run started inside a section is marked on.
import "@intentic/testing/dom";
import { defineComponent, h, nextTick } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { insidePath, type LinkQuery, page } from "@intentic/sandbox-contract/app-routes";
import { mounting } from "../../testing/mounting";
import { forgetOperations, useOperation } from "../operations/operations";
import { hubWorkKey } from "../operations/hubSection";
import { hubWorkRunning } from "./hubWork";
import HubLayout from "./HubLayout.vue";

const mount = mounting();
const DEVICES = hubWorkKey(`sandbox`, `devices`);

// The hub's own routes, in both frames, not the app's whole table: the real router sends a signed-out test to the
// platform gate, which leaves `:tab` empty and every section looking like the default one.
const router = createRouter({
    history: createMemoryHistory(),
    routes: [
        { path: `/`, name: `home`, component: { render: () => undefined } },
        { path: `/s/:sandbox/settings/:tab?`, name: `inside:sandboxSettings`, component: { render: () => undefined } },
        { path: `/home/:sandbox/settings/:tab?`, name: `home:sandboxSettings`, component: { render: () => undefined } },
    ],
});

const SANDBOX = `a1b2c3d4e5f6`;
// A section's address inside the sandbox, as the app's links make it.
const at = (tab?: string, query?: LinkQuery): string => insidePath(SANDBOX, page.sandboxSettings(tab, { query }));

// Stands in for a section: it starts work the way a card does, through the inject the hub provides.
const Section = defineComponent({
    name: `Section`,
    setup() {
        const work = useOperation(`devices/rog/update`);
        const start = () => void work.run({ what: `Updating a container`, failed: `No`, task: () => new Promise(() => undefined) });
        return () => h(`button`, { type: `button`, onClick: start }, `Start`);
    },
});

// `listed` is the index as it stands this render: a hub whose sections arrive with a read has fewer of them until it answers,
// which is what `ready` is about.
const mountHub = async (
    path: string,
    index: { ready?: boolean; listed?: readonly string[]; withheld?: readonly string[] } = {},
): Promise<HTMLElement> => {
    await router.push(path);
    await router.isReady();
    const el = mount(
        () => {
            const running = hubWorkRunning(DEVICES);
            const badge = { count: 1, tone: `info` as const, ...(running === undefined ? {} : { running }) };
            const items = [
                { slug: `overview`, label: `Overview`, icon: `info-circle` as const },
                {
                    slug: `devices`,
                    label: `Devices`,
                    icon: `desktop` as const,
                    badge,
                    pages: [{ slug: `pairing`, label: `Pair a computer`, icon: `link` as const }],
                },
            ];
            return h(
                HubLayout,
                {
                    title: `Sandbox`,
                    routeName: `sandbox`,
                    defaultSlug: `overview`,
                    groups: [{ key: `box`, items: items.filter((item) => index.listed?.includes(item.slug) ?? true) }],
                    ready: index.ready ?? true,
                    withheld: index.withheld ?? [],
                },
                // The marker carries the slug the hub handed its body, which is the section on screen.
                { default: ({ slug }: { slug: string }) => [h(`p`, { "data-section": slug }), h(Section)] },
            );
        },
        {},
        { plugins: [(app) => app.use(router)] },
    );
    await nextTick();
    return el;
};

const spinners = (el: HTMLElement): Element[] => [...el.querySelectorAll(`[data-icon="spinner"][data-spin]`)];

const section = (el: HTMLElement): string | null | undefined => el.querySelector(`[data-section]`)?.getAttribute(`data-section`);

// The unknown-slug redirect is a navigation, so it lands a turn of the router's own after the render that decided it.
const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
};

afterEach(async () => {
    forgetOperations();
    await router.push(`/`);
});

// A deep link arriving while the index it has to be found in is still being read. This is the address Stripe sends
// a payer back to: `/settings/billing?plan=welcome`, where Billing is a row the plan read has not answered for yet.
// Trading it for the default costs the section AND the query the page's post-checkout wait runs off.
it(`holds a section the index has not listed yet, address and query intact`, async () => {
    const el = await mountHub(at(`devices`, { plan: `welcome` }), { ready: false, listed: [`overview`] });
    await settle();
    expect(section(el)).toBe(`devices`);
    expect(router.currentRoute.value.fullPath).toBe(at(`devices`, { plan: `welcome` }));
});

it(`cleans a slug that is still unknown once the index is in`, async () => {
    const el = await mountHub(at(`nonsense`), { ready: true });
    await settle();
    expect(router.currentRoute.value.path).toBe(at());
    expect(section(el)).toBe(`overview`);
});

// A section this reader may not open is no row, but a link to it still lands on it, so the hub can say whose it is
// there rather than swap it for the default without a word.
it(`keeps the address of a withheld section, which the index does not offer`, async () => {
    const el = await mountHub(at(`devices`), { listed: [`overview`], withheld: [`devices`] });
    await settle();
    expect(router.currentRoute.value.path).toBe(at(`devices`));
    expect(section(el)).toBe(`devices`);
    expect(el.querySelector(`a[href="${at(`devices`)}"]`)).toBeNull();
});

// The load-bearing half: a card deep inside the section's body reports its work without being told which row it
// lives on, and the answer is the section it was started from.
it(`attributes a section's own work to the row it was started from`, async () => {
    const el = await mountHub(at(`devices`));
    expect(hubWorkRunning(DEVICES)).toBeUndefined();

    // By its words: a narrow pane's section switcher is a button too, and it sits above the section's body.
    [...el.querySelectorAll(`button`)].find((button) => button.textContent === `Start`)!.click();
    await nextTick();

    expect(hubWorkRunning(DEVICES)).toBe(`Updating a container`);
    expect(spinners(el)).toHaveLength(1);
});

// A page opened from inside a section has no row to be found by, so the hub says where it is and leads back.
it(`names a page opened from a section after it, with the way back, and no row of its own`, async () => {
    const el = await mountHub(at(`pairing`));
    await settle();
    expect(section(el)).toBe(`pairing`);
    expect(router.currentRoute.value.path).toBe(at(`pairing`));

    const trail = el.querySelector(`[data-hub-trail]`)!;
    expect(trail.querySelector(`[aria-current="page"]`)?.textContent).toBe(`Pair a computer`);
    expect(trail.querySelector(`a`)?.getAttribute(`href`)).toBe(at(`devices`));
    expect(el.querySelector(`a[href="${at(`pairing`)}"]`)).toBeNull();
});

it(`draws no way back over a section that has a row`, async () => {
    const el = await mountHub(at(`devices`));
    expect(el.querySelector(`[data-hub-trail]`)).toBeNull();
});
