// jsdom because the subject is what the maker's list prints for a folder of thousands of build files, and what it does
// while the daemon says a discard is running. Only a render can tell the sentences apart.
import "@intentic/testing/dom";
import type { CommitResult, GitChanges } from "@intentic/sandbox-contract/schemas/git/git";
import type { IndexRun, IndexRunStart } from "@intentic/sandbox-contract/schemas/git/index-run";
import type { BackupStatus } from "@intentic/sandbox-contract/schemas/git/backup";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { nextTick } from "vue";
import { workspaceView } from "../../../../app/workspaceScope";
import { queryClient } from "../../../../lib/queryPersistence";
import { router } from "../../../../router";
import { signalConnection } from "../../../../client/sandbox/useSandbox";
import { registry } from "../../../../models/fleet/useAgents-registry";
import { useChanges } from "../../../../models/changes/useChanges";
import * as actualSandboxRpc from "../../../../client/sandbox/sandboxRpc";
import { mounting } from "../../../../testing/mounting";
import { fakeSandboxRpc } from "../../../../testing/sandboxRpcFake";

// `git.changes` is handed out a request at a time; every other procedure throws naming itself.
const held: ((response: GitChanges) => void)[] = [];
const changes = jest.fn(() => new Promise<GitChanges>((resolve) => held.push(resolve)));
const discard = jest.fn(() => Promise.resolve({ ok: true as const }));
// Whether the work is backed up: unknown (the read refused, as by a daemon without the route) unless a test answers it.
let backedUp: BackupStatus | undefined;
const backup = jest.fn(() => (backedUp === undefined ? Promise.reject(new Error(`no such route`)) : Promise.resolve(backedUp)));
const backupNow = jest.fn((_input: { readonly repo?: string }) => Promise.reject(new Error(`The sandbox is updating`)));
const commitRun = jest.fn((): Promise<CommitResult> => Promise.resolve({ committed: true }));
const indexRunStart = jest.fn(
    async ({ repo, op }: IndexRunStart): Promise<IndexRun> => ({ status: `running`, id: `run`, repo, op, phase: `waiting`, command: `git commit`, output: `` }),
);
const indexRunState = jest.fn(
    async ({ repo }: { repo: string }): Promise<IndexRun> => ({ status: `passed`, id: `run`, repo, op: `commit`, command: `git commit`, output: ``, result: await commitRun() }),
);
const realSandboxRpc = { ...actualSandboxRpc };
jest.doMock("../../../../client/sandbox/sandboxRpc", () => ({ ...realSandboxRpc, sandboxRpc: fakeSandboxRpc({ git: { changes, viewChanges: changes, discard, backup, backupNow, indexRunStart, indexRunState } }) }));

const { default: SavePanel } = await import("./SavePanel.vue");

const draw = mounting();
const mount = async (): Promise<HTMLElement> => {
    signalConnection({ kind: `switched`, lastKnownOnline: true });
    const el = draw(SavePanel, {}, { plugins: [(app) => app.use(PrimeVue), (app) => app.use(router), (app) => app.use(VueQueryPlugin, { queryClient })] });
    await nextTick();
    return el;
};

const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await nextTick();
};
const answer = async (response: GitChanges): Promise<void> => {
    held.shift()?.(response);
    await settle();
};

afterEach(() => {
    draw.unmount();
    queryClient.clear();
    held.length = 0;
    workspaceView.value = {};
    registry.value = [];
    discard.mockClear();
    backedUp = undefined;
});

const labelled = (label: string): HTMLButtonElement | undefined =>
    [...document.body.querySelectorAll<HTMLButtonElement>(`button`)].find((button) => button.getAttribute(`aria-label`) === label);

// 4,992 files under build/: one listed besides src/app.ts, the rest cut by the daemon's own budget.
const tree = (extra: Partial<GitChanges> = {}): GitChanges => ({
    repos: [
        {
            repo: `root`,
            branch: `main`,
            conflicted: [],
            staged: [],
            unstaged: [
                { path: `src/app.ts`, status: `modified` },
                { path: `build/a.wasm`, status: `added` },
            ],
            truncated: { staged: 0, unstaged: 4990 },
            scratch: [{ path: `build/`, reason: `bulk`, files: 4992, bytes: Math.round(1.2 * 1024 ** 3) }],
        },
    ],
    ...extra,
});

it(`asks with the folder's count and size, then deletes exactly its path`, async () => {
    await mount();
    await answer(tree());
    labelled(`Delete build/`)?.click();
    await settle();
    expect(document.body.textContent).toContain(`Delete 4,992 files (1.2 GB) in build/?`);
    // The card's own press, which carries no label of its own: the row's Delete is the one named for its folder.
    [...document.body.querySelectorAll<HTMLButtonElement>(`button:not([aria-label])`)].find((button) => button.textContent?.trim() === `Delete`)?.click();
    await settle();
    expect(discard).toHaveBeenCalledTimes(1);
    expect(discard).toHaveBeenCalledWith({ repo: `root`, paths: [`build/`] }, { context: { gitView: {} } });
});

it(`says a discard the daemon reports, after a reload, and holds Save and Delete`, async () => {
    const el = await mount();
    await answer(tree({ discarding: [`root`] }));
    expect(el.textContent).toContain(`Discarding… (taking a restore point first)`);
    expect(labelled(`Delete build/`)?.disabled).toBe(true);
    expect(labelled(`Save 1 change`)?.disabled).toBe(true);
    await useChanges().discardGroups([{ repo: `root`, paths: [`build/`] }]);
    expect(discard).not.toHaveBeenCalled();
});

// The name typed while a save runs is the next version's: the save used to clear the field whatever it held by then.
it(`clears the name a save was made with, and keeps one typed while it ran`, async () => {
    const el = await mount();
    await answer(tree());
    const field = el.querySelector(`textarea`)!;
    const type = async (name: string): Promise<void> => {
        field.value = name;
        field.dispatchEvent(new Event(`input`));
        await settle();
    };
    const save = async (): Promise<() => void> => {
        let finish!: () => void;
        commitRun.mockImplementationOnce(() => new Promise((resolve) => (finish = () => resolve({ committed: true, changes: tree().repos[0]! }))));
        labelled(`Save 1 change`)?.click();
        await settle();
        return finish;
    };
    await type(`First version`);
    const first = await save();
    await type(`Second version`);
    first();
    await settle();
    await settle();
    expect(field.value).toBe(`Second version`);
    (await save())();
    await settle();
    await settle();
    expect(field.value).toBe(``);
});

// The only repository's line does not name it, and its press still has to: sent for no repository, the daemon refused it,
// and the refusal was filed where the line did not look.
it(`presses for the one repository there is, and says why the sandbox did not take it`, async () => {
    const repo = { repo: `root`, branch: `main`, remote: `origin`, upstream: `origin/main`, ahead: 2, behind: 0, destination: `branch` } as const;
    backedUp = { automatic: true, repos: [{ ...repo, state: `problem`, problem: { kind: `unreachable`, reason: `Could not resolve host`, since: 1, at: 2 } }] };
    const el = await mount();
    await answer({ repos: [{ repo: `root`, branch: `main`, conflicted: [], staged: [], unstaged: [] }] });
    await settle();
    [...el.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === `Try again`)?.click();
    await settle();
    expect(backupNow.mock.calls).toEqual([[{ repo: `root` }]]);
    expect(el.textContent).toContain(`The sandbox is updating`);
});
