import "@intentic/testing/dom";
import type { LoopDesign } from "@intentic/sandbox-contract/schemas/loops";
import type { Workflow } from "@intentic/sandbox-contract/schemas/workflows";
import { ref } from "vue";
import { installI18n } from "@intentic/ui/i18n";
import { mounting } from "../../../../testing/mounting";

const loops = ref<LoopDesign[]>([]);
const workflows = ref<Workflow[]>([]);

jest.doMock(`../../../../models/fleet/useLoopDesigns`, () => ({ useLoopDesigns: () => ({ designs: loops }) }));
jest.doMock(`../../../../models/fleet/useWorkflowRuns`, () => ({ useWorkflowRuns: () => ({ designs: workflows }) }));

const { default: ChatRunThroughMenu } = await import("./ChatRunThroughMenu.vue");
const { extensionsLoaded, extensionStatuses } = await import("../../../../workbench/views/extensionStatuses");

const mount = mounting();
const picks: [kind: string, id?: string | undefined][] = [];
const menu = (armed: { loop?: string; workflow?: string } = {}): HTMLElement =>
    mount(
        ChatRunThroughMenu,
        {
            ...armed,
            onLoop: (design: LoopDesign | undefined) => picks.push([`loop`, design?.id]),
            onWorkflow: (design: Workflow | undefined) => picks.push([`workflow`, design?.id]),
            onManage: () => picks.push([`manage`]),
        },
        // `<i18n-t>`, which the empty state's one sentence needs.
        { plugins: [installI18n] },
    );
const has = (element: HTMLElement, label: string): boolean => row(element, label) !== undefined;
const row = (element: HTMLElement, label: string): HTMLButtonElement | undefined =>
    [...element.querySelectorAll(`button`)].find((button) => button.textContent?.includes(label));

beforeEach(() => {
    loops.value = [
        {
            id: `passing`,
            name: `Until it passes`,
            context: `fresh`,
            output: { kind: `none` },
            checks: [{ kind: `command`, command: `pnpm test` }],
            maxIterations: 8,
            maxSpendUsd: 5,
            stallLimit: 2,
        },
    ];
    const step = { handoff: `fresh` as const, context: `fresh` as const, output: { kind: `none` as const }, checks: [] };
    const steps: Workflow[`steps`] = [
        { ...step, id: `a`, title: `Draft`, needs: [], agent: `claude` },
        { ...step, id: `b`, title: `Check`, needs: [`a`], agent: `codex` },
    ];
    workflows.value = [{ id: `duel`, name: `Two models`, steps, maxParallel: 1 }];
    picks.length = 0;
});

afterEach(() => {
    extensionsLoaded.value = false;
    extensionStatuses.value = [];
});

// Paid work says what ends it and how far it may go at the moment of choosing.
it(`says what a loop and a workflow would run, and picks either`, () => {
    const element = menu();
    expect(row(element, `Until it passes`)!.textContent).toContain(`pnpm test · 8 rounds · $5`);
    expect(row(element, `Two models`)!.textContent).toContain(`2 steps in a line`);
    expect(row(element, `Two models`)!.textContent).toContain(`on claude · codex`);
    row(element, `Until it passes`)!.click();
    row(element, `Two models`)!.click();
    expect(picks).toEqual([[`loop`, `passing`], [`workflow`, `duel`]]);
});

it(`offers a way back to an ordinary message only while something is armed, and it clears both kinds`, () => {
    expect(has(menu(), `Just this chat`)).toBe(false);
    row(menu({ workflow: `duel` }), `Just this chat`)!.click();
    expect(picks).toEqual([[`loop`, undefined], [`workflow`, undefined]]);
});

// The page that makes designs is the Workflows extension's: without it a sandbox still runs what is saved.
it(`leads to the page that makes designs, or to installing or switching on the extension that has it`, () => {
    expect(has(menu(), `Manage loops and chains of steps`)).toBe(true);
    extensionsLoaded.value = true;
    expect(has(menu(), `Install Workflows`)).toBe(true);
    extensionStatuses.value = [{ id: `workflows`, extensionId: `intentic.workflows`, state: `disabled` }];
    expect(has(menu(), `Turn Workflows on`)).toBe(true);

    extensionsLoaded.value = false;
    loops.value = [];
    workflows.value = [];
    row(menu(), `Set one up`)!.click();
    expect(picks).toEqual([[`manage`]]);
});
