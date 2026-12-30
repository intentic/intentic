// What the strip remembers of a commit git took in one repository and refused in another, over the real commit run: the
// repository that has it is still owed its push, once the rest of the chat's files are out of the way.
import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { resetSandboxScope } from "@intentic/extension-api";
import { NO_ATTENTION } from "@intentic/sandbox-contract/models/agent-lanes";
import type { GitChanges, RepoChanges } from "@intentic/sandbox-contract/schemas/git/git";
import type { IndexRun } from "@intentic/sandbox-contract/schemas/git/index-run";
import { waitFor } from "@intentic/testing/bun";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { ref } from "vue";
import * as actualSandboxRpc from "../../../../client/sandbox/sandboxRpc";
import { signalConnection } from "../../../../client/sandbox/useSandbox";
import { queryClient } from "../../../../lib/queryPersistence";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { mounting } from "../../../../testing/mounting";
import { fakeSandboxRpc } from "../../../../testing/sandboxRpcFake";
import type { RecordDoors } from "../../../../workbench/operations/operationRecords";
import { forgetOperations, keepOperationRecords } from "../../../../workbench/operations/operations";

const ID = `brave-otter`;
const level = { remote: `origin`, upstream: `origin/main`, ahead: 0, behind: 0 };
const holding = (repo: string): RepoChanges => ({
    repo,
    conflicted: [],
    staged: [],
    unstaged: [{ path: `src/a.ts`, status: `modified` }],
    origins: { "src/a.ts": [ID] },
    remote: level,
});
const committed = (repo: string): RepoChanges => ({ repo, conflicted: [], staged: [], unstaged: [], origins: {}, remote: { ...level, ahead: 1 } });

const tree = new Map<string, RepoChanges>();
const refusing = new Set<string>();
const settled = (repo: string): IndexRun => {
    const run = { id: `run-${repo}`, repo, op: `commit` as const, command: `git commit`, output: `` };
    if (refusing.has(repo)) {
        return { ...run, status: `failed`, reason: `hook refused` };
    }
    const changes = committed(repo);
    tree.set(repo, changes);
    return { ...run, status: `passed`, result: { committed: true, changes } };
};
const realSandboxRpc = { ...actualSandboxRpc };
jest.doMock(`../../../../client/sandbox/sandboxRpc`, () => ({
    ...realSandboxRpc,
    sandboxRpc: fakeSandboxRpc({
        git: {
            changes: async (): Promise<GitChanges> => ({ repos: [...tree.values()] }),
            indexRunStart: async ({ repo, op }) => ({ status: `running`, id: `run-${repo}`, repo, op, phase: `waiting`, command: `git commit`, output: `` }),
            indexRunState: async ({ repo }) => settled(repo),
        },
    }),
}));
const askSync = jest.fn();
jest.doMock(`../../../../models/changes/usePushFlow`, () => ({
    usePushFlow: () => ({ running: ref(false), pending: ref(), pushed: ref(), question: ref(), held: ref(), askSync, reopen: jest.fn() }),
}));

const { default: ChatShipStrip } = await import("./ChatShipStrip.vue");

const mount = mounting();
const strip = () => {
    const agent: FleetAgent = {
        id: ID,
        title: `Ship from the chat`,
        status: `landed`,
        provider: `claude`,
        harness: `native`,
        updatedAt: 0,
        attention: NO_ATTENTION,
        open: true,
        unread: false,
        unsent: false,
        landedMessage: { subject: `Add the strip` },
    };
    signalConnection({ kind: `switched`, lastKnownOnline: true });
    const element = mount(ChatShipStrip, { agent }, { plugins: [(app) => app.use(VueQueryPlugin, { queryClient })] });
    const button = (label: string) => [...element.querySelectorAll(`button`)].find((control) => control.textContent?.includes(label));
    return {
        element,
        press: async (label: string): Promise<void> => {
            await waitFor(() => expect(button(label)?.disabled).toBe(false));
            button(label)!.click();
        },
    };
};

beforeEach(() => keepOperationRecords(unstubbed<RecordDoors>(`records`, { kept: () => false })));
afterEach(() => {
    mount.unmount();
    forgetOperations();
    resetSandboxScope();
    queryClient.clear();
    tree.clear();
    refusing.clear();
    askSync.mockClear();
});

it(`offers the push of every repository the chat committed in, the one committed beside a refusal included`, async () => {
    for (const repo of [`app`, `web`]) {
        tree.set(repo, holding(repo));
    }
    refusing.add(`web`);
    const { element, press } = strip();
    await press(`Commit`);
    await waitFor(() => expect(element.querySelector(`[role="alert"]`)?.textContent).toContain(`hook refused`));

    refusing.clear();
    await press(`Commit`);
    await press(`Push`);
    expect(askSync.mock.calls[0]?.[2]).toEqual([
        { repo: `app`, pull: false, push: true },
        { repo: `web`, pull: false, push: true },
    ]);
});
