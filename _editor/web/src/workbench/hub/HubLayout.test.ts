//
// WHAT A HUB ROW SAYS ABOUT A RUN THE READER WALKED AWAY FROM. A hub mounts one section at a time, so a rebuild
// started on Environment leaves nothing on screen once Devices is open; the row's mark is the whole of what is
// left. Rendered rather than reasoned about, because both halves are render-time: the mark rides `#meta`, a slot
// Row draws only when it is filled, and the section reports itself through an inject that has to survive being
// passed down a slot.
import "@intentic/testing/dom";
import type { Glyph } from "@intentic/ui/glyph";
import { ICONS, type IconName } from "@intentic/ui/icons";
import { IconStub } from "@intentic/ui/testing";
import { type App, computed, createApp, defineComponent, h, nextTick } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { homePath, insidePath, type LinkQuery, page } from "@intentic/sandbox-contract/app-routes";
import { forgetOperations, holdOperation, useOperation } from "../operations/operations";
import { hubWorkKey } from "../operations/hubSection";
import { useHubHead } from "./hubHead";
import { hubWorkRunning } from "./hubWork";
import HubLayout from "./HubLayout.vue";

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

// Stands in for a section with controls for the whole page (its Simple | Advanced switch), handed up to the hub's head.
const Controlled = defineComponent({
    name: `Controlled`,
    setup() {
        useHubHead(() => h(`span`, { "data-controls": `` }));
        return () => null;
    },
});

let app: App | undefined;

// A row standing for two sections, as Privacy & safety stands for its pages: one row in the index, the sections as tabs.
const PRIVACY = {
    slug: `privacy`,
    label: `Privacy & safety`,
    icon: `lock` as const,
    parts: [
        { slug: `data-protection`, label: `Data protection`, icon: `lock` as const },
        { slug: `retention`, label: `Retention`, icon: `history` as const },
    ],
};

// `listed` is the index as it stands this render — a hub whose sections arrive with a read has fewer of them for as
// long as the read takes, which is what `ready` is about. `tabbed` adds the row above as a group of its own; `controlled`
// names the one section that has controls for the page's head.
const mount = async (
    path: string,
    index: {
        ready?: boolean;
        listed?: readonly string[];
        tabbed?: boolean;
        withheld?: readonly string[];
        sectionIcons?: boolean;
        controlled?: string;
    } = {},
): Promise<HTMLElement> => {
    await router.push(path);
    await router.isReady();
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({
        setup() {
            // Built the way the sandbox hub builds it: the count is the row's own, the phrase comes from the ledger.
            const groups = computed(() => {
                const running = hubWorkRunning(DEVICES);
                const items = [
                    { slug: `overview`, label: `Overview`, icon: `info-circle` as const },
                    {
                        slug: `devices`,
                        label: `Devices`,
                        icon: `desktop` as const,
                        badge: { count: 1, tone: `info` as const, ...(running === undefined ? {} : { running }) },
                    },
                ];
                const box = { key: `box`, items: items.filter((item) => index.listed?.includes(item.slug) ?? true) };
                return index.tabbed === true ? [box, { key: `oversight`, items: [PRIVACY] }] : [box];
            });
            return () =>
                h(
                    HubLayout,
                    {
                        title: `Sandbox`,
                        routeName: `sandbox`,
                        defaultSlug: `overview`,
                        groups: groups.value,
                        ready: index.ready ?? true,
                        withheld: index.withheld ?? [],
                        sectionIcons: index.sectionIcons ?? false,
                    },
                    // The marker carries the slug the hub handed its body, which is the section on screen.
                    {
                        default: ({ slug }: { slug: string }) => [
                            h(`p`, { "data-section": slug }),
                            h(Section),
                            slug === index.controlled ? h(Controlled) : null,
                        ],
                    },
                );
        },
    });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(router);
    app.mount(el);
    await nextTick();
    return el;
};

// Whether a row leads with this glyph, told by what it draws: Row imports the real Icon rather than the registered stub, so its svg carries
// no name, only the glyph's paths.
const rowDraws = (el: HTMLElement, name: IconName): boolean => {
    const { outline, solid }: Glyph = ICONS[name];
    const drawn = [outline, solid].filter((d): d is string => d !== undefined && d !== ``);
    return [...el.querySelectorAll(`[data-row-icon]`)].some((icon) => {
        const paths = [...icon.querySelectorAll(`path`)].map((path) => path.getAttribute(`d`));
        return paths.length === drawn.length && drawn.every((d) => paths.includes(d));
    });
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
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    await router.push(`/`);
});

it(`draws no mark on a row whose only news is a count`, async () => {
    const el = await mount(at());
    expect(el.textContent).toContain(`Devices`);
    expect(spinners(el)).toHaveLength(0);
});

it(`marks the row a run belongs to, and says what it is where a 14rem row cannot`, async () => {
    const el = await mount(at());
    holdOperation(`devices/rog/update`, { what: `Updating a container` }, { hub: DEVICES });
    await nextTick();
    expect(spinners(el)).toHaveLength(1);
    expect(el.textContent).toContain(`Updating a container`);
    // The count keeps its chip: a run is not an errand, and the two are separate facts about one section.
    expect(el.textContent).toContain(`1`);
});

// A deep link arriving while the index it has to be found in is still being read. This is the address Stripe sends
// a payer back to: `/settings/billing?plan=welcome`, where Billing is a row the plan read has not answered for yet.
// Trading it for the default costs the section AND the query the page's post-checkout wait runs off.
it(`holds a section the index has not listed yet, address and query intact`, async () => {
    const el = await mount(at(`devices`, { plan: `welcome` }), { ready: false, listed: [`overview`] });
    await settle();
    expect(section(el)).toBe(`devices`);
    expect(router.currentRoute.value.fullPath).toBe(at(`devices`, { plan: `welcome` }));
});

it(`cleans a slug that is still unknown once the index is in`, async () => {
    const el = await mount(at(`nonsense`), { ready: true });
    await settle();
    expect(router.currentRoute.value.path).toBe(at());
    expect(section(el)).toBe(`overview`);
});

// A section this reader may not open is no row, but a link to it still lands on it, so the hub can say whose it is
// there rather than swap it for the default without a word.
it(`keeps the address of a withheld section, which the index does not offer`, async () => {
    const el = await mount(at(`devices`), { listed: [`overview`], withheld: [`devices`] });
    await settle();
    expect(router.currentRoute.value.path).toBe(at(`devices`));
    expect(section(el)).toBe(`devices`);
    expect(el.querySelector(`a[href="${at(`devices`)}"]`)).toBeNull();
});

// The load-bearing half: a card deep inside the section's body reports its work without being told which row it
// lives on, and the answer is the section it was started from.
it(`attributes a section's own work to the row it was started from`, async () => {
    const el = await mount(at(`devices`));
    expect(hubWorkRunning(DEVICES)).toBeUndefined();

    // By its words: a narrow pane's section switcher is a button too, and it sits above the section's body.
    [...el.querySelectorAll(`button`)].find((button) => button.textContent === `Start`)!.click();
    await nextTick();

    expect(hubWorkRunning(DEVICES)).toBe(`Updating a container`);
    expect(spinners(el)).toHaveLength(1);
});

const partTabs = (el: HTMLElement): HTMLButtonElement[] => [
    ...el.querySelectorAll<HTMLButtonElement>(`[role="tablist"][aria-label="Privacy & safety"] [role="tab"]`),
];
const current = (el: HTMLElement): string[] => [...el.querySelectorAll(`[aria-current="true"]`)].map((row) => row.textContent?.trim() ?? ``);

// THE ROW STANDS FOR ITS SECTIONS: one row in the index, current whichever of them is open, opening the first, and the
// sections themselves as tabs above the one on screen, each still at its own address.
it(`draws a row with parts once, current while any of them is open, with their tabs above it`, async () => {
    const el = await mount(at(`retention`), { tabbed: true });
    expect(section(el)).toBe(`retention`);
    expect(current(el)).toEqual([`Privacy & safety`]);
    expect(el.querySelector(`a[href="${at(`data-protection`)}"]`)?.textContent).toContain(`Privacy & safety`);
    expect(partTabs(el).map((tab) => tab.textContent?.trim())).toEqual([`Data protection`, `Retention`]);
    expect(
        partTabs(el)
            .find((tab) => tab.getAttribute(`aria-selected`) === `true`)
            ?.textContent?.trim(),
    ).toBe(`Retention`);
});

it(`moves between a row's sections by their tabs, at each section's own address`, async () => {
    const el = await mount(at(`retention`), { tabbed: true });
    partTabs(el)[0]?.click();
    await settle();
    expect(router.currentRoute.value.path).toBe(at(`data-protection`));
    expect(section(el)).toBe(`data-protection`);
});

it(`draws no tabs above a section that is a row of its own`, async () => {
    const el = await mount(at(`devices`), { tabbed: true });
    expect(section(el)).toBe(`devices`);
    expect(partTabs(el)).toHaveLength(0);
});

// EVERY SECTION STARTS AT ONE HEIGHT: the row a section's controls stand in is the page's, kept under a section that has
// none, so moving between sections never moves the page under the reader (2026-12-23).
it(`keeps the head row over a section with no controls of its own`, async () => {
    const el = await mount(at(`devices`), { controlled: `devices` });
    await settle();
    expect(el.querySelectorAll(`.ui-page-header`)).toHaveLength(1);
    expect(el.querySelector(`.ui-page-header [data-controls]`)).not.toBeNull();

    await router.push(at());
    await settle();
    expect(section(el)).toBe(`overview`);
    expect(el.querySelector(`[data-controls]`)).toBeNull();
    expect(el.querySelectorAll(`.ui-page-header`)).toHaveLength(1);
});

// `overview` is a view-section id the icon map knows (`th-large`); a hub whose slugs are its own — the settings
// hub's `access` and `projects` name view sections for other things — keeps the glyph its table chose.
it(`draws the icon a row carries when its slugs are not view sections`, async () => {
    const el = await mount(at());
    expect(rowDraws(el, `info-circle`)).toBe(true);
    expect(rowDraws(el, `th-large`)).toBe(false);
});

it(`draws the view-section glyph a row's slug names when asked`, async () => {
    const el = await mount(at(), { sectionIcons: true });
    expect(rowDraws(el, `th-large`)).toBe(true);
    expect(rowDraws(el, `info-circle`)).toBe(false);
});

it(`gives a row with parts no address of its own`, async () => {
    const el = await mount(at(`privacy`), { tabbed: true });
    await settle();
    expect(router.currentRoute.value.path).toBe(at());
    expect(section(el)).toBe(`overview`);
});

// The hub is drawn in either frame, and its rows lead to its sections in the frame and the sandbox it is drawn in.
it(`links its sections in Home's frame when it is drawn there`, async () => {
    const el = await mount(homePath(SANDBOX, page.sandboxSettings(`retention`)), { tabbed: true });
    expect(el.querySelector(`a[href="${homePath(SANDBOX, page.sandboxSettings(`data-protection`))}"]`)?.textContent).toContain(`Privacy & safety`);
    partTabs(el)[0]?.click();
    await settle();
    expect(router.currentRoute.value.path).toBe(homePath(SANDBOX, page.sandboxSettings(`data-protection`)));
});
