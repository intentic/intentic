import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { createApp, effectScope, nextTick, ref } from "vue";
import { projectScope, setProjectScope } from "../../../app/projectScope";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";

// What each door into a new sandbox scope starts over, read off the stores themselves rather than the primitive: a
// workspace replaced under the same sandbox id (the hello) and a switch to another sandbox (sandboxScope.ts). The
// sandboxes' own reads answer with nothing; the stores, the hello and the switch are the real ones.

jest.doMock("../../../router", () => ({ router: { push: jest.fn() } }));
jest.doMock("../../../app/analytics", () => ({ track: jest.fn(), replaySessionId: () => undefined, noteTurnCompleted: jest.fn() }));
const reachable = ref(false);
jest.doMock("../../../client/sandbox/useSandbox", () => ({ useSandbox: () => ({ activeSandboxId, reachable, active: ref(undefined) }) }));
jest.doMock("../../../client/sandbox/sandboxRpc", () => ({
    sandboxRpc: fakeSandboxRpc({
        agents: { list: async () => ({ agents: [], rev: 0, held: [] }), archived: async () => ({ agents: [], rev: 0, held: [] }) },
    }),
}));

const { queryClient } = await import("../../../lib/queryPersistence");
const { applySystemEvent } = await import("./systemEvents");
await import("../switching/sandboxScope");
const { useChat } = await import("../../../models/conversations/run/useChat");
const { useEditBuffers } = await import("../../../models/workspace/files/useEditBuffers");
const { useWorkspaceTree } = await import("../../../models/workspace/tree/useWorkspaceTree");
const { useWorkspaceTabs } = await import("../../../models/workspace/tabs/useWorkspaceTabs");
const { useHome } = await import("../../../models/workspace/home/useHome");
const { useLayout } = await import("../../../workbench/window/useLayout");
const { changeEpochOf, markWorkspaceChanged } = await import("../../../models/workspace/changes/useWorkspaceLive");
const { markBrowsersOpened, browsersOpened } = await import("../../../workbench/browsers/browsersSurface");
const { presenceOthers, setPresenceUsers } = await import("../../../workbench/presence/usePresence");
const { useAgents } = await import("../../../models/fleet/useAgents");
const { archived, setAgents } = await import("../../../models/fleet/useAgents-registry");

const SANDBOX = `sbx-1`;
const hello = (workspaceId: string): void => applySystemEvent({ kind: `hello`, workspaceId, build: `build-1` }, SANDBOX);

// The composables that read the query client, run where a mounted surface would run them.
const app = createApp({});
app.use(VueQueryPlugin, { queryClient });
const scope = effectScope();
const tree = app.runWithContext(() => scope.run(() => useWorkspaceTree())!);

const agent = (id: string): AgentSummary => ({
    id,
    status: `idle`,
    provider: `claude`,
    harness: `native`,
    updatedAt: 1_000,
    attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
});

// Every workspace store holding something of this sandbox's; the staged push is usePushFlow.test.ts's, whose seams it
// needs.
const fillWorkspace = (): void => {
    useChat().active.value.draft.value = `half a thought`;
    useEditBuffers().setBuffer(`src/app.ts`, `edited, unsaved`);
    tree.expanded.value = new Set([`src`]);
    tree.clipboard.value = { mode: `cut`, paths: [`src/app.ts`] };
    useWorkspaceTabs().openFile(`src/app.ts`);
    useHome().pick(`src`, `dir`);
    useLayout().setTerminalOpen(true);
    markWorkspaceChanged([`src/app.ts`]);
    markBrowsersOpened();
};

// What each of those stores reads as now, in the order filled.
const workspaceReading = () => ({
    draft: useChat().active.value.draft.value,
    buffer: useEditBuffers().bufferOf(`src/app.ts`),
    expanded: [...tree.expanded.value],
    clipboard: tree.clipboard.value,
    tabs: useWorkspaceTabs().tabs.value.map((tab) => tab.id),
    home: useHome().homeDir.value,
    terminalOpen: useLayout().terminalOpen.value,
    // Whether the file reads as changed: epochs are one counter every change shares, so its value says nothing here.
    changed: changeEpochOf(`src/app.ts`) > 0,
    browsers: browsersOpened.value,
});

beforeEach(async () => {
    activeSandboxId.value = SANDBOX;
    await nextTick();
    resetSandboxScope();
    localStorage.clear();
    hello(`workspace-1`);
});

afterEach(() => {
    activeSandboxId.value = undefined;
});

it(`starts every workspace store over when the workspace is replaced under the same sandbox id`, () => {
    fillWorkspace();
    const filled = workspaceReading();

    hello(`workspace-2`);

    expect(filled).toEqual({
        draft: `half a thought`,
        buffer: `edited, unsaved`,
        expanded: [`src`],
        clipboard: { mode: `cut`, paths: [`src/app.ts`] },
        tabs: [`src/app.ts`],
        home: `src`,
        terminalOpen: true,
        changed: true,
        browsers: true,
    });
    expect(workspaceReading()).toEqual({
        draft: ``,
        buffer: undefined,
        expanded: [],
        clipboard: undefined,
        tabs: [],
        home: ``,
        terminalOpen: false,
        changed: false,
        browsers: false,
    });
});

// The same workspace answering again is a reconnect, not a new machine: nothing in view is thrown away.
it(`keeps them through a hello from the same workspace`, () => {
    fillWorkspace();
    const filled = workspaceReading();

    hello(`workspace-1`);

    expect(workspaceReading()).toEqual(filled);
});

it(`starts presence, the fleet and the archive over on a switch`, async () => {
    setPresenceUsers([{ clientId: `c-2`, email: `maya@example.com`, name: `Maya`, tier: `writer`, idle: false }]);
    setAgents([agent(`a1`)], 1);
    archived.value = [{ ...agent(`old`), open: false, unread: false, unsent: false }];
    const filled = {
        present: presenceOthers.value.map((member) => member.email),
        fleet: useAgents()
            .fleet.value.filter((card) => card.status !== `draft`)
            .map((card) => card.id),
        archived: archived.value.map((card) => card.id),
    };

    activeSandboxId.value = `sbx-2`;
    await nextTick();

    expect(filled).toEqual({ present: [`maya@example.com`], fleet: [`a1`], archived: [`old`] });
    expect({
        present: presenceOthers.value.map((member) => member.email),
        fleet: useAgents()
            .fleet.value.filter((card) => card.status !== `draft`)
            .map((card) => card.id),
        archived: archived.value.map((card) => card.id),
    }).toEqual({ present: [], fleet: [], archived: [] });
});

// A project sandbox's hello names its folder on every connect: the workspace opens on it the first time, a reconnect
// leaves whatever the owner chose since, and a replaced workspace, whose remembered scope is swept, opens on it again.
it(`opens a project sandbox on its own folder once, and a replaced one on it again`, () => {
    const projectHello = (workspaceId: string): void =>
        applySystemEvent({ kind: `hello`, workspaceId, build: `build-1`, projectDir: `my-app` }, SANDBOX);

    projectHello(`workspace-1`);
    const opened = projectScope.value;
    setProjectScope(undefined);
    projectHello(`workspace-1`);
    const reconnected = projectScope.value;
    projectHello(`workspace-2`);

    expect({ opened, reconnected, replaced: projectScope.value }).toEqual({ opened: `my-app`, reconnected: undefined, replaced: `my-app` });
});
