import "@intentic/testing/dom";
import { insidePath, page } from "@intentic/sandbox-contract/app-routes";
import { nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import type { ViewScope } from "../../../app/workspaceScope";
import type { FleetAgent } from "../../../models/fleet/useAgents-fleet";
import { fleetAgent } from "../../../testing/fleetAgent";
import { mounting } from "../../../testing/mounting";
import type { BranchChoice } from "./scopeChoices";

// The switcher a scope chip opens: what it lists is scopeChoices.test.ts's; here, where the reader is and what a press or
// a search picks.

const copy = (id: string, over: Partial<FleetAgent> = {}): FleetAgent => fleetAgent(id, { branch: `agent/${id}`, ...over });

const fleet = ref<FleetAgent[]>([]);
jest.doMock(`../../../models/fleet/useAgents`, () => ({
    useAgents: () => ({ fleet, agentById: (id: string) => fleet.value.find((agent) => agent.id === id) }),
}));

// Each repository's branches as the list reads them once it opens; none unless a test names some.
const branches = ref<BranchChoice[]>([]);
jest.doMock(`./useBranchChoices`, () => ({ useBranchChoices: () => ({ choices: branches, loading: ref(false) }) }));

const { default: WorkspaceScopePicker } = await import("./WorkspaceScopePicker.vue");

const mount = mounting();

const pickerAt = async (current: ViewScope, props: Record<string, unknown> = {}) => {
    const picked: ViewScope[] = [];
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/:rest(.*)*`, component: { render: () => null } }] });
    const el = mount(
        WorkspaceScopePicker,
        { current, onPick: (picks: ViewScope) => picked.push(picks), ...props },
        { plugins: [(app) => app.use(router)] },
    );
    await nextTick();
    await nextTick();
    const options = (): string[] => [...el.querySelectorAll(`[role=option]`)].map((row) => row.textContent?.trim() ?? ``);
    return {
        el,
        picked,
        options,
        chosen: () => el.querySelector(`[role=option][aria-selected=true]`)?.textContent,
        press: async (text: string): Promise<void> => {
            [...el.querySelectorAll(`button`)].find((button) => button.textContent?.includes(text))?.click();
            await nextTick();
        },
    };
};

// With no route of the shell's to read, a link is made inside the sandbox opened last (lib/routes/links.ts `here`).
const BOX = `a1b2c3d4e5f6`;

beforeAll(() => {
    Element.prototype.scrollIntoView = function scrollIntoView(): void {};
    activeSandboxId.value = BOX;
});

afterEach(() => {
    fleet.value = [];
    branches.value = [];
});

it(`marks the copy on screen with its review, and offers the shared tree first`, async () => {
    fleet.value = [copy(`a`), copy(`b`, { title: `Push button changes` })];
    const { el, options, chosen, press, picked } = await pickerAt({ agent: `b` });
    expect(options()[0]).toContain(`Shared workspace`);
    expect(chosen()).toContain(`Push button changes`);
    expect(el.querySelector(`a[href="${insidePath(BOX, page.agent(`b`))}"]`)).not.toBeNull();
    await press(`Shared workspace`);
    expect(picked).toEqual([{}]);
});

it(`unfolds a long lane, and a big family, each on its own press`, async () => {
    fleet.value = [
        ...Array.from({ length: 20 }, (_, i) => copy(`f${i}`, { updatedAt: 10_000 - i })),
        ...Array.from({ length: 5 }, (_, i) => copy(`c${i}`, { startedBy: `agent:f0`, updatedAt: 9_000 - i })),
    ];
    const { el, options, press } = await pickerAt({});
    // The shared row, the lane's latest six and the family's latest three.
    expect(options()).toHaveLength(10);
    el.querySelector<HTMLButtonElement>(`[data-family-more]`)?.click();
    await nextTick();
    expect(options()).toHaveLength(12);
    await press(`Show 14 more`);
    expect(options()).toHaveLength(26);
});

it(`finds a folded copy by typing, and Enter switches to it`, async () => {
    fleet.value = [...Array.from({ length: 20 }, (_, i) => copy(`f${i}`)), copy(`old`, { title: `Workspace changes view`, updatedAt: 1 })];
    const { el, options, picked } = await pickerAt({ agent: `f0` });
    const search = el.querySelector(`input`)!;
    search.value = `changes view`;
    search.dispatchEvent(new Event(`input`));
    await nextTick();
    expect(options()).toEqual([expect.stringContaining(`Workspace changes view`)]);
    search.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true }));
    expect(picked).toEqual([{ agent: `old` }]);
});

it(`views a repository's branch on a press, and marks the one on screen`, async () => {
    branches.value = [
        { repo: `root`, branch: `feature/login`, at: 9_000 },
        { repo: `root`, branch: `fix/typo`, at: 8_000, remote: `origin` },
    ];
    const { el, chosen, press, picked } = await pickerAt({ repo: `root`, branch: `fix/typo` }, { mainLine: `main` });
    expect(chosen()).toContain(`fix/typo`);
    // A branch has no card to review.
    expect(el.querySelector(`a[href*="/agents/"]`)).toBeNull();
    await press(`feature/login`);
    expect(picked).toEqual([{ repo: `root`, branch: `feature/login` }]);
});

it(`offers to start only from a copy a fresh session can be cut from`, async () => {
    fleet.value = [copy(`here`, { title: `Copy here` }), copy(`laptop`, { title: `On a runner`, runner: `laptop` })];
    const { el } = await pickerAt({}, { purpose: `start` });
    expect(el.textContent).toContain(`Copy here`);
    expect(el.textContent).not.toContain(`On a runner`);
});
