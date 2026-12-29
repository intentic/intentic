import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { nextTick, ref } from "vue";
import type { DesktopFolder } from "../../../app/environments/presence/desktopFolders";
import { recentFilesKey, storeJson } from "../../../app/storage/browserStorage";
import { sandboxScopeOf } from "../../../client/sandbox/scope/sandboxScopeOf";
import { SANDBOX_LIST_KEY } from "../../../client/sandbox/useSandbox";
import { queryClient, UNPERSISTED } from "../../../lib/queryPersistence";
import { pinFolder } from "../../../models/workspace/tree/pinnedFolders";
import { inSetup } from "../../../testing/inSetup";
import { sandboxSummary } from "../../../testing/sandboxSummary";
import { dir } from "../../../testing/treeSurface";
import { followOwnFolders } from "./ownFolders";

// The folders of the sandbox an Intentic OS PC came with, as its new tab is told of them.

const say = (own: object | undefined): void => {
    Object.assign(window, { __INTENTIC_OWN_SANDBOX__: own });
    window.dispatchEvent(new Event(`intentic-own-sandbox`));
};
afterEach(() => {
    say(undefined);
    queryClient.clear();
    localStorage.clear();
});

const holds = (sandbox: string, ...tree: WorkspaceTreeEntry[]): void =>
    void queryClient.setQueryData(sandboxScopeOf(sandbox).key(`workspace.tree`, {}, UNPERSISTED), { root: `/work`, tree, hidden: 0, barren: [] });

it(`tells of that sandbox once it is made, and again as one is pinned, and of no other`, async () => {
    holds(`own1`, dir(`notes`, []), dir(`shop`, []));
    holds(`other`, dir(`secret`, []));
    storeJson(recentFilesKey(`own1`), [`shop/a.ts`, `shop/b.ts`]);
    queryClient.setQueryData(SANDBOX_LIST_KEY, [sandboxSummary({ id: `own1` }), sandboxSummary({ id: `other` })]);
    say({ id: `own1`, name: `Office PC`, making: { share: 0.5 } });
    const told: [string, readonly DesktopFolder[]][] = [];
    const { stop } = inSetup(() => followOwnFolders({ shown: ref(true), everyMs: 300_000 }, (id, folders) => void told.push([id, folders])));
    await nextTick();
    expect(told).toEqual([]);
    say({ id: `own1`, name: `Office PC` });
    await waitFor(() => expect(told).toEqual([[`own1`, [{ path: `shop`, often: true }, { path: `notes` }]]]));
    pinFolder(`own1`, `notes`, true);
    await waitFor(() =>
        expect(told.at(-1)).toEqual([
            `own1`,
            [
                { path: `notes`, pinned: true },
                { path: `shop`, often: true },
            ],
        ]),
    );
    stop();
});
