// jsdom, because this picker's whole job is what it says before the message goes: which machine gets the next
// send, what stops one that spends money each round, and that picking either is picking instead of the other.
import "@intentic/testing/dom";
import type { LoopDesign } from "@intentic/sandbox-contract/schemas/loops";
import type { Workflow } from "@intentic/sandbox-contract/schemas/workflows";
import { type App, createApp, h, ref } from "vue";
import { IconStub } from "@intentic/ui/testing";
import { installI18n } from "@intentic/ui/i18n";

// The kit's barrel reaches for matchMedia at import time (its device tracker), which jsdom does not have.

const loops = ref<LoopDesign[]>([]);
const workflows = ref<Workflow[]>([]);

jest.doMock(`../../../../models/fleet/useLoopDesigns`, () => ({ useLoopDesigns: () => ({ designs: loops }) }));
jest.doMock(`../../../../models/fleet/useWorkflowRuns`, () => ({ useWorkflowRuns: () => ({ designs: workflows }) }));

const { default: ChatRunThroughMenu } = await import("./ChatRunThroughMenu.vue");
const { extensionsLoaded, extensionStatuses } = await import("../../../../workbench/views/extensionStatuses");
const { registerView } = await import("../../../../workbench/views/registry");

let app: App | undefined;
const picked: { loop: (string | undefined)[]; workflow: (string | undefined)[]; manage: number } = { loop: [], workflow: [], manage: 0 };

const mount = (armed: { loop?: string; workflow?: string } = {}): HTMLElement => {
    const element = document.createElement(`div`);
    document.body.append(element);
    app = createApp({
        render: () =>
            h(ChatRunThroughMenu, {
                ...armed,
                onLoop: (design: LoopDesign | undefined) => picked.loop.push(design?.id),
                onWorkflow: (design: Workflow | undefined) => picked.workflow.push(design?.id),
                onManage: () => (picked.manage += 1),
            }),
    });
    // Icon is registered app-wide in the real app, and so is `<i18n-t>`, which the empty state's one sentence needs.
    app.component(`Icon`, IconStub);
    installI18n(app);
    app.mount(element);
    return element;
};

const text = (element: HTMLElement): string => element.textContent ?? ``;
const rowLabelled = (element: HTMLElement, label: string): HTMLButtonElement | undefined =>
    [...element.querySelectorAll(`button`)].find((button) => (button.textContent ?? ``).includes(label));

const aLoop = (over: Partial<LoopDesign> = {}): LoopDesign => ({
    id: `passing`,
    name: `Until it passes`,
    context: `fresh`,
    output: { kind: `none` },
    checks: [{ kind: `command`, command: `pnpm test` }],
    maxIterations: 8,
    maxSpendUsd: 5,
    stallLimit: 2,
    ...over,
});
const aWorkflow = (over: Partial<Workflow> = {}): Workflow =>
    ({ id: `duel`, name: `Two models`, steps: [{ id: `a`, needs: [], agent: `claude` }], ...over }) as Workflow;

beforeEach(() => {
    loops.value = [];
    workflows.value = [];
    picked.loop.length = 0;
    picked.workflow.length = 0;
    picked.manage = 0;
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    extensionsLoaded.value = false;
    extensionStatuses.value = [];
});

// Both kinds in one list, under headings that say what separates them: the reason the control stopped being
// two pills with no way to tell them apart.
it(`lists loops and chains of steps together, each under a heading that says what it does`, () => {
    const loop = aLoop();
    const workflow = aWorkflow();
    loops.value = [loop];
    workflows.value = [workflow];
    const body = text(mount());

    expect(body).toContain(loop.name);
    expect(body).toContain(workflow.name);
});

// A heading with nothing under it reads as broken; a workspace with only loops should look like a loop picker.
it(`hides the heading of a kind this workspace has none of`, () => {
    loops.value = [aLoop()];
    workflows.value = [];
    const body = text(mount());

    expect(body).toContain(aLoop().name);
    expect(body).not.toContain(aWorkflow().name);
});

// Stop condition and ceilings on the row, computed from the loop: paid work must say what ends it at the
// moment of choosing, not behind a hover.
it(`says what ends a loop and how far it may go, on the row`, () => {
    loops.value = [aLoop()];
    const row = rowLabelled(mount(), `Until it passes`)!;

    expect(text(row)).toContain(`pnpm test`);
    expect(text(row)).toContain(`8`);
    row.click();
    expect(picked.loop).toEqual([`passing`]);
});

// Why anyone keeps a workflow at all: its shape and the models it pins, neither of which survives in a name.
it(`says a workflow's shape and the models it pins`, () => {
    workflows.value = [aWorkflow({ steps: [{ id: `a`, needs: [], agent: `claude` } as never, { id: `b`, needs: [`a`], agent: `codex` } as never] })];
    const row = rowLabelled(mount(), `Two models`)!;

    expect(text(row)).toContain(`2 steps in a line`);
    expect(text(row)).toContain(`on claude · codex`);
    row.click();
    expect(picked.workflow).toEqual([`duel`]);
});

// One way back, not two: unpicking must clear both loop and workflow, or it depends on remembering which was armed.
it(`offers one way back to an ordinary message, and it clears both kinds`, () => {
    loops.value = [aLoop()];
    workflows.value = [aWorkflow()];
    const element = mount({ workflow: `duel` });

    const off = rowLabelled(element, `Just this chat`)!;
    expect(text(off)).toContain(`ordinary`);
    off.click();
    expect(picked.loop).toEqual([undefined]);
    expect(picked.workflow).toEqual([undefined]);
});

// Nothing armed is the ordinary state, and the row would then be an offer to un-pick nothing.
it(`keeps the way back out of the list while nothing is armed`, () => {
    loops.value = [aLoop()];
    expect(text(mount())).not.toContain(`Just this chat`);
});

// Nothing saved is the ordinary state of a new workspace: the empty picker must say what the two things are
// and offer one way to the page that makes them.
it(`explains the empty workspace and offers a single way in`, () => {
    const element = mount();

    expect(text(element)).toContain(`Nothing saved yet`);
    rowLabelled(element, `Set one up`)!.click();
    expect(picked.manage).toBe(1);
});

// The page that makes loops and chains of steps is the Workflows extension, listed rather than compiled in: a sandbox without
// it still runs what is saved, and the last row offers the install rather than a page that isn't there.
describe(`without the Workflows extension`, () => {
    it(`offers the install once the extensions have loaded and no workflows page registered`, () => {
        extensionsLoaded.value = true;
        loops.value = [aLoop()];
        const element = mount();

        expect(text(element)).toContain(`Until it passes`);
        expect(text(element)).not.toContain(`Manage loops and chains of steps`);
        rowLabelled(element, `Install Workflows`)!.click();
        expect(picked.manage).toBe(1);
    });

    it(`offers the switch instead when the extension is installed and off`, () => {
        extensionsLoaded.value = true;
        extensionStatuses.value = [{ id: `workflows`, extensionId: `intentic.workflows`, state: `disabled` }];
        const element = mount();

        expect(text(element)).not.toContain(`Install Workflows`);
        rowLabelled(element, `Turn Workflows on`)!.click();
        expect(picked.manage).toBe(1);
    });

    it(`keeps Manage while the extensions are still loading, and once the page registers`, () => {
        loops.value = [aLoop()];
        expect(text(mount())).toContain(`Manage loops and chains of steps`);
        app?.unmount();

        extensionsLoaded.value = true;
        const registration = registerView(`intentic.workflows`, { id: `workflows`, label: `Workflows`, surface: `rail`, detect: () => [], view: async () => ({}) });
        try {
            expect(text(mount())).toContain(`Manage loops and chains of steps`);
        } finally {
            registration.dispose();
        }
    });
});
