// UNDOING WHAT A CONVERSATION LANDED, FROM THE QUESTION TO THE SANDBOX. The press takes work out of everybody's files, so
// what is pinned is that it names what goes, sends exactly that, and says why when nothing went.
import "@intentic/testing/dom";
import type { AgentUndoResult, LandedUpdate, LandedUpdates } from "@intentic/sandbox-contract/schemas/agent-undo";
import { t } from "@intentic/ui/i18n";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { nextTick } from "vue";
import * as actualSandboxRpc from "../../../client/sandbox/sandboxRpc";
import type { ProcedureInput } from "../../../client/sandbox/sandboxRpc";
import { queryClient } from "../../../lib/queryPersistence";
import { fleetAgent } from "../../../testing/fleetAgent";
import { mounting } from "../../../testing/mounting";
import { sandboxIs } from "../../../testing/sandboxAnswering";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";
import { forgetOperations } from "../../../workbench/operations/operations";

const landedUpdates = jest.fn<(input: ProcedureInput<`agents.landedUpdates`>) => Promise<LandedUpdates>>();
const undo = jest.fn<(input: ProcedureInput<`agents.undo`>) => Promise<AgentUndoResult>>();
const realSandboxRpc = { ...actualSandboxRpc };
jest.doMock(`../../../client/sandbox/sandboxRpc`, () => ({ ...realSandboxRpc, sandboxRpc: fakeSandboxRpc({ agents: { landedUpdates, undo } }) }));

const { askUndoLanded, closeUndoLanded, undoLandedAsk } = await import("../../../models/fleet/presses/undoLanded");
const { default: UndoLandedHost } = await import("./UndoLandedHost.vue");
const mount = mounting();

const NOW = Date.UTC(2026, 11, 31, 12);
const update = (key: string, over: Partial<LandedUpdate> = {}): LandedUpdate => ({ key, title: `feat: ${key} change`, at: NOW, files: 2, repos: [`shop`], committed: true, ...over });
const LATER = update(`later`);
const FIRST = update(`first`, { files: 5, with: [{ id: `b`, title: `Search box` }] });

const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 12; turn += 1) {
        await new Promise((done) => setTimeout(done, 0));
        await nextTick();
    }
};
const question = (): string => document.querySelector(`[role="dialog"]`)?.textContent ?? ``;
const press = async (words: string): Promise<void> => {
    const found = [...document.querySelectorAll<HTMLElement>(`[role="dialog"] button, [role="dialog"] [role="radio"]`)].findLast((element) => element.textContent?.trim() === words);
    if (found === undefined) {
        throw new Error(`nothing says ${words}: ${question()}`);
    }
    found.click();
    await settle();
};
const UNDO = t(`ui.action.undo`);
const ALL = t(`agents.undoLanded.all`, { count: 2 });

const askAbout = async (updates: readonly LandedUpdate[]): Promise<void> => {
    landedUpdates.mockResolvedValue({ updates: [...updates] });
    mount(UndoLandedHost, {}, { plugins: [(app) => app.use(PrimeVue).use(VueQueryPlugin, { queryClient })] });
    askUndoLanded(fleetAgent(`a1`, { title: `Exports`, status: `landed`, undoable: true }));
    await settle();
};

beforeEach(() => {
    sandboxIs(`online`);
    forgetOperations();
    queryClient.clear();
    closeUndoLanded();
    undo.mockReset();
    undo.mockResolvedValue({ undone: true });
});
afterAll(() => sandboxIs(`idle`));

test(`undoes the newest update alone unless every one is asked for, and closes once it is out`, async () => {
    await askAbout([LATER, FIRST]);
    expect(question()).toContain(`Later change`);
    expect(question()).not.toContain(`First change`);
    expect(undo).not.toHaveBeenCalled();

    await press(UNDO);
    expect(undo.mock.calls.map(([input]) => input)).toEqual([{ id: `a1`, updates: [`later`] }]);
    expect(undoLandedAsk.value).toBeUndefined();
});

test(`names everything that goes with all of them, another conversation's work in the same commit too`, async () => {
    await askAbout([LATER, FIRST]);
    expect(question()).not.toContain(`Search box`);
    await press(ALL);
    expect(question()).toContain(`First change`);
    expect(question()).toContain(t(`agents.undoLanded.shared`, { others: `Search box` }));

    await press(UNDO);
    expect(undo.mock.calls.map(([input]) => input.updates)).toEqual([[`later`, `first`]]);
});

test(`stays open on what stood in the way, and offers nothing where nothing is left`, async () => {
    undo.mockResolvedValueOnce({ undone: false, conflicts: [{ repo: `shop`, clean: 0, paths: [{ path: `cart.ts`, reason: `diverged` }] }] });
    await askAbout([LATER]);
    landedUpdates.mockResolvedValue({ updates: [] });
    await press(UNDO);
    expect(question()).toContain(t(`agents.undoLanded.builtOn`, { files: `shop/cart.ts` }));
    expect(question()).toContain(t(`agents.undoLanded.nothing`));

    await press(UNDO);
    expect(undo).toHaveBeenCalledTimes(1);
});
