// Pins which groups render in which category, how the `section` query param picks one, and that old links are forwarded:
// `connect` to Sandbox ▸ Models, where accounts live now, and the Safety category to Sandbox ▸ Guardrails.
// jsdom: mounts the component tree and reads rendered DOM.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { type App, createApp, defineComponent, h, ref } from "vue";
import { createMemoryHistory, createRouter, type Router } from "vue-router";
import { IconStub } from "@intentic/ui/testing";

// Settings already loaded and sandbox reachable, so the blocked notice never renders.
jest.doMock(`../../../client/sandbox/useSandbox`, () => ({ useSandbox: () => ({ reachable: ref(true) }) }));
jest.doMock(`../../../models/sandbox/useSandboxSettings`, () => ({
    useSandboxSettings: () => ({
        settings: ref({}),
        loaded: ref({ state: `ready`, data: {} }),
        error: ref(undefined),
        dropped: ref(undefined),
        patch: async () => undefined,
    }),
}));

// A mock.module specifier must be a literal string, so the group list cannot be looped over.
const stub = (name: string) => ({ default: defineComponent({ render: () => h(`section`, { "data-group": name }) }) });
jest.doMock(`../agent-settings/models/AgentModels.vue`, () => stub(`Jobs`));
jest.doMock(`../agent-settings/skills/AgentInstructions.vue`, () => stub(`Instructions`));
jest.doMock(`../agent-settings/skills/AgentSkills.vue`, () => stub(`Skills`));
jest.doMock(`../agent-settings/memory/AgentMemory.vue`, () => stub(`Memory`));
jest.doMock(`../agent-settings/behaviour/AgentChatPages.vue`, () => stub(`Chat pages`));
jest.doMock(`../agent-settings/behaviour/AgentVoice.vue`, () => stub(`Voice`));
jest.doMock(`../agent-settings/behaviour/AgentDocumentSearch.vue`, () => stub(`Document search`));
jest.doMock(`../agent-settings/behaviour/AgentClock.vue`, () => stub(`Clock`));
// allow(editor-module-mock): a group is this page's own child and has a suite of its own; what is pinned here is only which tab holds it.
jest.doMock(`../agent-settings/behaviour/AgentWhenAway.vue`, () => stub(`When away`));
// It reads the guardrails' own route, which this suite does not serve, and is no category's group.
jest.doMock(`../agent-settings/behaviour/AgentProceed.vue`, () => ({ default: defineComponent({ render: () => null }) }));
jest.doMock(`../agent-settings/behaviour/AgentCodeSearch.vue`, () => stub(`Code search`));
jest.doMock(`../agent-settings/behaviour/AgentRepoChecks.vue`, () => stub(`Checks after edits`));
jest.doMock(`../agent-settings/behaviour/AgentCommandOutput.vue`, () => stub(`Command output`));
jest.doMock(`../agent-settings/behaviour/offload/AgentOffload.vue`, () => stub(`Where heavy work runs`));
jest.doMock(`../agent-settings/behaviour/AgentRecovery.vue`, () => stub(`When a turn breaks`));
jest.doMock(`../agent-settings/behaviour/AgentFinishedWork.vue`, () => stub(`Finished work`));
jest.doMock(`../agent-settings/commits/AgentCommitAuthor.vue`, () => stub(`Commit author`));
jest.doMock(`../agent-settings/behaviour/AgentChangelog.vue`, () => stub(`Changelog`));
// The Simple side, what the answers decide; it reads the guardrails' route, pinned in its own place.
jest.doMock(`../agent-settings/AgentFromAnswers.vue`, () => stub(`From your answers`));

// Categories the strip offers; the coverage test walks this array instead of a hand-copied list.
const EVERY_SECTION = [`jobs`, `instructions`, `tools`, `finishing`];

// Every group name, used to check each lands in exactly one category.
const EVERY_GROUP = [
    `Jobs`,
    `Instructions`,
    `Skills`,
    `Memory`,
    `Chat pages`,
    `Voice`,
    `Document search`,
    `Code search`,
    `Checks after edits`,
    `Command output`,
    `Where heavy work runs`,
    `When a turn breaks`,
    `Finished work`,
    `Commit author`,
    `Changelog`,
    `Clock`,
    `When away`,
];

// The categories are the page's Advanced side; the level is read once, as its module loads, so it is set before the import.
const { storeJson } = await import("@intentic/ui/storage");
storeJson(`intentic:agent-tools-detail`, { "page:agent": `advanced` });
const { activeSandboxId } = await import("../../../app/storage/activeSandbox");
const { default: SandboxAgent } = await import("./SandboxAgent.vue");
const { storedDetail } = await import("../../../parts/sandbox/detailLevel");

// Bare route with no auth guards, so a redirect can't be mistaken for a default category. The page's own address in a
// sandbox beside its old one, where the old sign-in link is forwarded.
const routerFor = async (query: Record<string, string>): Promise<Router> => {
    activeSandboxId.value = `sbx-1`;
    const router = createRouter({
        history: createMemoryHistory(),
        routes: [
            { path: `/sandbox/:tab?`, name: `sandbox`, component: defineComponent({ render: () => h(`div`) }) },
            { path: `/s/:sandbox/settings/:tab?`, meta: { frame: `inside`, page: `sandboxSettings` }, component: defineComponent({ render: () => h(`div`) }) },
        ],
    });
    await router.push({ name: `sandbox`, params: { tab: `agent` }, query });
    await router.isReady();
    return router;
};

let app: App | undefined;
const mount = async (query: Record<string, string> = {}): Promise<{ el: HTMLElement; router: Router }> => {
    const router = await routerFor(query);
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(SandboxAgent) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(router);
    app.mount(el);
    // Each category is a chunk of its own (lazySection.ts): the mount is done once the open one has drawn.
    await waitFor(() => expect(el.querySelector(`[data-group]`)).not.toBeNull());
    return { el, router };
};

const shown = (el: HTMLElement): string[] => [...el.querySelectorAll(`[data-group]`)].map((node) => node.getAttribute(`data-group`)!);
const pill = (el: HTMLElement, label: string): HTMLButtonElement =>
    [...el.querySelectorAll<HTMLButtonElement>(`button[role="tab"]`)].find((button) => button.textContent?.trim() === label)!;

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

it(`opens on the jobs category alone, and holds no accounts`, async () => {
    const { el } = await mount();
    expect(shown(el)).toEqual([`Jobs`]);
    // The way to what the jobs choose among is the setups' own header link (agentModels.test.ts), not a line over the tab.
    expect(el.querySelector(`a[href$="/settings/models"]`)).toBeNull();
});

it(`puts each group in exactly one category`, async () => {
    const seen: string[] = [];
    for (const section of EVERY_SECTION) {
        const { el } = await mount({ section });
        seen.push(...shown(el));
        app?.unmount();
        app = undefined;
        document.body.innerHTML = ``;
    }
    expect(seen).toEqual([...new Set(seen)]);
    expect(seen.toSorted()).toEqual(EVERY_GROUP.toSorted());
});

it(`opens the category a link named`, async () => {
    const { el } = await mount({ section: `tools` });
    expect(shown(el)).toContain(`Code search`);
    expect(shown(el)).not.toContain(`Jobs`);
});

it(`falls back to jobs when the address names a category that does not exist`, async () => {
    const { el } = await mount({ section: `nonsense` });
    expect(shown(el)).toEqual([`Jobs`]);
});

// Links written before the category was named for what it holds.
it(`opens jobs for the category's old name`, async () => {
    const { el } = await mount({ section: `models` });
    expect(shown(el)).toEqual([`Jobs`]);
});

// The judge, the shield and their records were a Safety category here until 2026-10-16; they are Privacy & safety's pages.
it(`sends an old Safety link to Guardrails`, async () => {
    const { router } = await mount({ section: `safety` });
    await waitFor(() => expect(router.currentRoute.value.path).toBe(`/s/sbx-1/settings/guardrails`));
    expect(router.currentRoute.value.query).toEqual({});
    expect(pill(document.body, `Safety`)).toBeUndefined();
    // The categories' tabs; the page's own Simple | Advanced switch stands apart from them, drawn here with no hub.
    const tabs = [...document.body.querySelectorAll(`button[role="tab"]`)].filter((button) => button.closest(`[data-detail-switch]`) === null);
    expect(tabs.map((button) => button.textContent?.trim())).toEqual([
        `Jobs`,
        `Instructions`,
        `Tools`,
        `Finishing`,
    ]);
});

it(`holds the agent's tools under tools`, async () => {
    const { el } = await mount({ section: `tools` });
    expect(shown(el)).toEqual([
        `Chat pages`,
        `Voice`,
        `Document search`,
        `Code search`,
        `Command output`,
            `Checks after edits`,
            `Where heavy work runs`,
    ]);
});

// Nothing stands between the groups: the archive row names Retention itself (agentFinishedWork.test.ts).
it(`puts no line of its own between finished work and the commit author`, async () => {
    const { el } = await mount({ section: `finishing` });
    const finished = el.querySelector(`[data-group="Finished work"]`);
    expect(finished?.nextElementSibling?.getAttribute(`data-group`)).toBe(`Commit author`);
    expect(el.querySelector(`a[href="/s/sbx-1/settings/retention"]`)).toBeNull();
});

// `?connect=` opened a provider's accounts here when they lived on this tab; a link from then lands on them now.
it(`forwards an old sign-in link to Sandbox ▸ Models, naming the same provider`, async () => {
    const { router } = await mount({ section: `finishing`, connect: `claude` });
    await waitFor(() => expect(router.currentRoute.value.path).toBe(`/s/sbx-1/settings/models`));
    expect(router.currentRoute.value.query).toEqual({ provider: `claude` });
});

// Waits for the navigation, not a render tick, since the strip reads its category back off the address.
it(`writes the picked category to the address, and the default writes no param`, async () => {
    const { el, router } = await mount();
    pill(el, `Finishing`).click();
    await waitFor(() => expect(router.currentRoute.value.query[`section`]).toBe(`finishing`));
    await waitFor(() => expect(shown(el)).toEqual([
        `Finished work`,
        `Commit author`,
        `Changelog`,
        `When a turn breaks`,
        `Clock`,
        `When away`,
    ]));

    pill(el, `Jobs`).click();
    await waitFor(() => expect(router.currentRoute.value.query[`section`]).toBeUndefined());
    await waitFor(() => expect(shown(el)).toEqual([`Jobs`]));
});

// SIMPLE IS WHAT THE ANSWERS DECIDE (2026-12-19): no categories, the one group read off the Overview's answers, and the
// page's own switch where no hub draws it; a link naming a category opens Advanced for that visit without storing it.
describe(`the Simple side`, () => {
    const setLevel = (level: `simple` | `advanced`): void => {
        const holder = createApp({ render: () => null });
        holder.runWithContext(() => {
            storedDetail(`page:agent`).level.value = level;
        });
    };
    afterEach(() => setLevel(`advanced`));

    it(`draws the answers' group alone, with no categories to pick`, async () => {
        setLevel(`simple`);
        const { el } = await mount();
        expect(shown(el)).toEqual([`From your answers`]);
        expect(pill(el, `Jobs`)).toBeUndefined();
        expect(el.querySelector(`[data-detail-switch="page"]`)).not.toBeNull();
    });

    it(`opens Advanced for a link that names a category`, async () => {
        setLevel(`simple`);
        const { el } = await mount({ section: `tools` });
        expect(shown(el)).toContain(`Code search`);
    });
});
