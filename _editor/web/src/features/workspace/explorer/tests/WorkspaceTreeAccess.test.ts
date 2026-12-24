// jsdom: the subject is a keystroke and its answer. Tests what a member below the write tier sees in the explorer, not
// just the daemon's 403: a verb the menu does not offer them is not reachable by its key either, and says nothing.
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { type App, computed, createApp, h, nextTick } from "vue";
import { IconStub } from "@intentic/ui/testing";
import { ACTIVE_KEY, activeSandboxId } from "../../../../app/storage/activeSandbox";
import * as actualSandboxRpc from "../../../../client/sandbox/sandboxRpc";
import type { ProcedureName } from "../../../../client/sandbox/sandboxRpc";
import { fakeSandboxRpc } from "../../../../testing/sandboxRpcFake";

globalThis.Element.prototype.scrollIntoView = function scrollIntoView(): void {};

const SANDBOX = `sb-shared`;
localStorage.setItem(ACTIVE_KEY, SANDBOX);
// Written to the ref as well: it is read out of storage once, as its module is evaluated, which every
// static import below has already done by the time this line runs.
activeSandboxId.value = SANDBOX;

// Records daemon calls by procedure and input; a refused gesture must not reach the daemon at all, not just get a 403.
const daemon = { calls: [] as { procedure: ProcedureName; input: unknown }[] };
// Snapshotted before the mock replaces the module: a namespace is a live binding, so spreading it afterwards would
// spread the stand-in.
const realSandboxRpc = { ...actualSandboxRpc };
jest.doMock("../../../../client/sandbox/sandboxRpc", () => {
    return {
        ...realSandboxRpc,
        sandboxRpc: fakeSandboxRpc({
            workspace: {
                delete: async (input) => {
                    daemon.calls.push({ procedure: `workspace.delete`, input });
                    return { ok: true };
                },
            },
        }),
    };
});

// Signed-in member's tier, switched per test; mocked directly since the subject is what the explorer does with it.
// The tier that writes is `writer`, below the operating one: a collaborator is read-only in the tree.
const role = { canWrite: false };
jest.doMock("../../../../client/sandbox/useTier", () => {
    return {
        useTier: () => ({
            tier: computed(() => (role.canWrite ? `writer` : `collaborator`)),
            canDrive: computed(() => true),
            canWrite: computed(() => role.canWrite),
            canShip: computed(() => false),
            isOwner: computed(() => false),
        }),
    };
});

// The person's own access answer: a writer edits everything they see here, anyone else nothing.
const realMembers = { ...(await import("../../../../client/sandbox/useMembers")) };
jest.doMock("../../../../client/sandbox/useMembers", () => ({
    ...realMembers,
    selfMember: () =>
        computed(() => (role.canWrite ? { tier: `writer`, agents: `off`, edit: `all` } : { tier: `collaborator`, agents: `run`, edit: `none` })),
}));

const { default: WorkspaceTree } = await import("../WorkspaceTree.vue");
const { useWorkspaceTree } = await import("../../../../models/workspace/tree/useWorkspaceTree");
const { queryClient } = await import("../../../../lib/queryPersistence");

const file = (path: string): WorkspaceTreeEntry => ({ name: path.slice(path.lastIndexOf(`/`) + 1), path, type: `file` });
const TREE: WorkspaceTreeEntry[] = [file(`README.md`), file(`notes.txt`)];

let app: App | undefined;
// Captured inside setup(): vue-query's client is injected, so the composable can't be called from the test body.
let feedback: ReturnType<typeof useWorkspaceTree> | undefined;

const mount = async (): Promise<HTMLElement> => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({
        setup() {
            feedback = useWorkspaceTree();
            return () => h(WorkspaceTree, { tree: TREE });
        },
    });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(VueQueryPlugin, { queryClient });
    app.mount(el);
    await nextTick();
    await nextTick();
    return el;
};

const rowFor = (el: HTMLElement, name: string): HTMLElement =>
    [...el.querySelectorAll(`[role="treeitem"]`)].find((row) => row.textContent?.includes(name)) as HTMLElement;

beforeEach(() => {
    role.canWrite = false;
    daemon.calls.length = 0;
    sessionStorage.clear();
    resetSandboxScope();
});

afterEach(() => {
    app?.unmount();
    app = undefined;
});

// Selects a row and presses F2, or Delete, on it, answering whether the name field opened and what was deleted.
const reach = async (key: string): Promise<unknown[]> => {
    const el = await mount();
    const row = rowFor(el, `notes.txt`);
    row.click();
    await nextTick();
    row.dispatchEvent(new KeyboardEvent(`keydown`, { key, bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const reached = [el.querySelector(`input`) !== null, [...daemon.calls], feedback?.actionError.value];
    app?.unmount();
    return reached;
};

it(`answers a read-only member's rename and Delete keys with nothing, and asks the daemon nothing`, async () => {
    expect([await reach(`F2`), await reach(`Delete`)]).toEqual([
        [false, [], undefined],
        [false, [], undefined],
    ]);
});

it(`lets the writing tier through`, async () => {
    role.canWrite = true;
    const deleted = { procedure: `workspace.delete`, input: { path: `notes.txt`, view: {} } };
    expect([await reach(`F2`), await reach(`Delete`)]).toEqual([
        [true, [], undefined],
        [false, [deleted], undefined],
    ]);
});
