import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import type { Fence } from "@intentic/sandbox-contract/policy/fence-paths";
import type { NoticeModel } from "@intentic/ui/async";
import { unstubbed } from "@intentic/testing";
import { mock } from "bun:test";
import { computed, effectScope, ref, shallowRef } from "vue";
import type { DownloadTarget } from "../features/workspace/files/downloadEntries";
import type { DeleteBatch } from "../models/workspace/tree/deleteUndo";
import { fenceWrites, writesSomewhere } from "../models/workspace/tree/editScope";
import { barrenChainOf, barrenChildren, barrenRoots } from "../features/workspace/explorer/emptyDirs";
import type { RowAction } from "../features/workspace/explorer/rowActions";
import type { DroppedFile } from "../models/workspace/tree/dropEntries";
import { indexEntries } from "../features/workspace/explorer/tree/treeRows";
import { createFileVerbs, type FileVerbSeams } from "../features/workspace/explorer/tree/fileVerbs";
import type { TreeMenuHost } from "../features/workspace/explorer/tree/useTreeMenu";
import { useTreeRows } from "../features/workspace/explorer/tree/useTreeRows";
import type { ConflictChoice } from "../features/workspace/explorer/transfer/moveConflicts";

// A file surface built as WorkspaceTree.vue builds it (createFileVerbs), over fakes of its two seams: the store's daemon calls, empty folders.

const nameOf = (path: string): string => path.slice(path.lastIndexOf(`/`) + 1);
const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf(`/`)));
export const dir = (path: string, children?: WorkspaceTreeEntry[]): WorkspaceTreeEntry => ({
    name: nameOf(path),
    path,
    type: `dir`,
    ...(children === undefined ? {} : { children }),
});
export const file = (path: string): WorkspaceTreeEntry => ({ name: nameOf(path), path, type: `file` });

// The listing with `entry` placed in its parent (or at the root), and with `gone` taken out wherever it was.
const relisted = (nodes: readonly WorkspaceTreeEntry[], entry: WorkspaceTreeEntry | undefined, gone?: string): WorkspaceTreeEntry[] => {
    const at = entry === undefined ? undefined : parentOf(entry.path);
    const kept = nodes
        .filter((node) => node.path !== gone)
        .map((node) =>
            node.children === undefined ? node : { ...node, children: relisted(node.children, node.path === at ? undefined : entry, gone) },
        );
    const home = entry !== undefined && at !== `` && kept.find((node) => node.path === at);
    if (home) {
        return kept.map((node) => (node === home ? { ...node, children: [...(node.children ?? []), entry] } : node));
    }
    return entry !== undefined && at === `` ? [...kept, entry] : kept;
};

// The settled empty-folder list (useEmptyDirs, minus its settle clock).
export const emptyDirsOver = (barren: readonly string[]) => {
    const settled = shallowRef(barren);
    return {
        settled,
        emptyDirs: {
            isBarren: (path: string) => settled.value.includes(path),
            roots: computed(() => barrenRoots(settled.value, new Set(settled.value))),
            chainOf: (path: string) => barrenChainOf(path, barrenChildren(settled.value)),
        },
    };
};

export interface StoreOptions {
    readonly canWrite?: boolean;
    // Where the member may change files (editScope.ts): everywhere by default, as an owner.
    readonly editFence?: Fence;
    // Park every daemon answer until `release()`, so a test can read the surface while a write is in flight.
    readonly park?: boolean;
    // Paths the daemon will not write: the call answers, and the listing never gains them.
    readonly refused?: ReadonlySet<string>;
}

// useWorkspaceTree's writes and listings: a write answers after `park`, and a create or a rename relists the tree.
export const fakeTreeStore = (listing: readonly WorkspaceTreeEntry[], { canWrite = true, editFence, park = false, refused = new Set() }: StoreOptions = {}) => {
    const calls: string[] = [];
    let release = (): void => undefined;
    const answered = park
        ? new Promise<void>((resolve) => {
              release = resolve;
          })
        : Promise.resolve();
    const tree = shallowRef<readonly WorkspaceTreeEntry[]>(listing);
    const lazyChildren = shallowRef(new Map<string, readonly WorkspaceTreeEntry[]>());
    const land = async (what: string, path: string, entry?: WorkspaceTreeEntry, gone?: string): Promise<void> => {
        await answered;
        calls.push(what);
        if (!refused.has(path)) {
            tree.value = relisted(tree.value, entry, gone);
        }
    };
    const actionError = ref<NoticeModel | undefined>(undefined);
    const entriesByPath = computed(() => indexEntries(tree.value, (entry) => entry.children ?? lazyChildren.value.get(entry.path) ?? []));
    const store = {
        tree,
        barren: shallowRef<readonly string[]>([]),
        entriesByPath,
        entry: (path: string | undefined): WorkspaceTreeEntry | undefined => (path === undefined ? undefined : entriesByPath.value.get(path)),
        listingOf: (at: string): readonly WorkspaceTreeEntry[] | undefined =>
            at === `` ? tree.value : (entriesByPath.value.get(at)?.children ?? lazyChildren.value.get(at)),
        lazyChildren,
        lazyHidden: shallowRef(new Map<string, number>()),
        expanded: shallowRef<ReadonlySet<string>>(new Set()),
        clipboard: shallowRef<{ readonly mode: "copy" | "cut"; readonly paths: readonly string[] } | undefined>(undefined),
        actionError,
        canEditFiles: computed(() => canWrite && writesSomewhere(editFence)),
        canWriteAt: (path: string): boolean => canWrite && fenceWrites(editFence, path),
        run: mock(async (task: () => Promise<void>, wrote: string): Promise<void> => {
            calls.push(`run: ${wrote}`);
            await task();
        }),
        moveEntry: mock((from: string, to: string): Promise<void> => land(`move ${from} → ${to}`, to, file(to), from)),
        createFile: mock((path: string): Promise<void> => land(`write ${path}`, path, file(path))),
        createDir: mock((path: string): Promise<void> => land(`mkdir ${path}`, path, dir(path, []))),
        // Each path goes to the trash under an id named after it, so a test can tell which batch a receipt's Undo holds.
        removeEntries: mock(async (paths: readonly string[]): Promise<DeleteBatch> => {
            await answered;
            calls.push(`delete ${paths.join(`, `)}`);
            return { entries: paths.map((path) => ({ path, type: `file`, trashed: `trash:${path}` })) };
        }),
        copyEntries: mock(async (pairs: readonly { from: string; to: string }[]): Promise<void> => {
            await answered;
            calls.push(`copy ${pairs.map((pair) => `${pair.from} → ${pair.to}`).join(`, `)}`);
        }),
        moveIntoMany: mock(async (sources: readonly string[], into: string, names?: ReadonlyMap<string, string>): Promise<void> => {
            await answered;
            const renamed = [...(names ?? new Map<string, string>())].map(([from, name]) => ` (${from} as ${name})`).join(``);
            calls.push(`move ${sources.join(`, `)} into ${into}${renamed}`);
        }),
        extractEntry: mock(async (path: string): Promise<string> => {
            await answered;
            calls.push(`extract ${path}`);
            return `docs/bundle`;
        }),
        // A folder the walk skipped holds one `main.ts` once asked.
        loadChildren: mock(async (path: string): Promise<void> => {
            calls.push(`list ${path}`);
            lazyChildren.value = new Map([...lazyChildren.value, [path, [file(`${path}/main.ts`)]]]);
        }),
        collapseAll: mock((): void => {
            store.expanded.value = new Set();
        }),
    };
    return { store, calls, release: () => release() };
};

export interface SurfaceOptions extends StoreOptions {
    // The folder `listing` is the contents of.
    readonly rootDir?: string;
    readonly barren?: readonly string[];
    readonly rowActions?: (dir: string) => readonly RowAction[];
    readonly frame?: TreeMenuHost[`frame`];
    // Whether package.json folds its sibling files (the explorer's file-nesting preference).
    readonly nesting?: boolean;
    // Whether a landed rename is said by name, as the phone's surface asks.
    readonly sayRenamed?: boolean;
    // How the reader answers a move into a folder that holds its names (moveConflicts.ts); `cancel` answers nothing.
    readonly conflictAnswer?: ConflictChoice | `cancel`;
}

// The tree's composables over one listing, the way WorkspaceTree.vue builds them; the surface's element is in the DOM.
export const treeSurface = (
    listing: readonly WorkspaceTreeEntry[],
    {
        rootDir = ``,
        barren = [],
        rowActions = () => [],
        frame = () => ({}),
        nesting = false,
        sayRenamed = false,
        conflictAnswer = `keep`,
        ...options
    }: SurfaceOptions = {},
) => {
    const { store, calls, release } = fakeTreeStore(listing, options);
    const { settled, emptyDirs } = emptyDirsOver(barren);
    const el = document.createElement(`div`);
    document.body.append(el);
    const uploads = {
        enqueue: mock((at: string, dropped: readonly DroppedFile[]): Promise<void> => Promise.resolve()),
        enqueueFromDataTransfer: mock((at: string, transfer: DataTransfer): void => undefined),
    };
    const say = mock((message: string, undo?: () => void | Promise<void>) => [message, undo]);
    // A delete's receipt, recorded with the batch its Undo would take back.
    const sayDeleted = mock((receipt: string, batch: DeleteBatch) => [receipt, batch]);
    // What was handed to the browser's download manager; a selection answers as the ZIP it would arrive as.
    const download = mock((targets: readonly DownloadTarget[]): Promise<string | undefined> =>
        Promise.resolve(targets.length === 1 && targets[0]?.type === `file` ? undefined : `selection.zip`),
    );
    // The question a move asked, and the reader's answer to it.
    const askConflict = mock(
        (into: string, names: readonly string[], others: boolean): Promise<ConflictChoice | undefined> =>
            Promise.resolve(conflictAnswer === `cancel` ? undefined : conflictAnswer),
    );
    const surface = effectScope().run(() => {
        const rows = useTreeRows({
            tree: () => store.tree.value,
            rootDir: () => rootDir,
            rootHidden: () => 0,
            filter: () => ``,
            filters: ref({ showIgnored: true, hideTests: false, hideTechnical: false }),
            nesting: ref(nesting),
            foldersOnly: () => false,
            store,
            emptyDirs,
        });
        const verbs = createFileVerbs({
            seams: unstubbed<FileVerbSeams>(`fileVerbSeams`, { store, uploads, say, sayDeleted, download, askConflict, share: undefined }),
            byPath: rows.byPath,
            order: rows.orderedPaths,
            rootDir: () => rootDir,
            tree: () => store.tree.value,
            childrenOf: rows.childrenOf,
            targetDir: rows.targetDir,
            reveal: { openLanding: rows.openLanding, openNest: rows.openNest },
            el: ref(el),
            emptyDirs,
            focusLead: async () => {
                calls.push(`focus`);
            },
            openCreated: (path) => calls.push(`opened ${path}`),
            rowActions,
            frame,
            sayRenamed,
        });
        return { rows, ...verbs };
    })!;
    // Marks `paths` selected, the last leading, as a run of Ctrl-clicks would.
    const select = (...paths: string[]): void => {
        surface.selecting.selection.value = new Set(paths);
        surface.selecting.lead.value = paths.at(-1) ?? null;
    };
    return { ...surface, store, calls, release, settled, uploads, say, sayDeleted, download, askConflict, el, select };
};
