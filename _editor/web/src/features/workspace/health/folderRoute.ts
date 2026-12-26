import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { isLockedWorkspacePath } from "@intentic/sandbox-contract/state/workspace-state";
import { basename, parentDir } from "@intentic/ui/path";
import { nextTick, type Ref, ref, watch } from "vue";
import { useHome } from "../../../models/workspace/home/useHome";
import { useWorkspaceTabs } from "../../../models/workspace/tabs/useWorkspaceTabs";
import { paneOf } from "../../../models/workspace/tabs/workspaceTabs";
import { useNotifications } from "../../../workbench/notifications/notifications";
import { t } from "@intentic/ui/i18n";

// What the route reads of the tree store (useWorkspaceTree) to tell a folder's address from a file's.
export interface RouteTree {
    readonly entry: (path: string) => WorkspaceTreeEntry | undefined;
    readonly listingOf: (dir: string) => readonly WorkspaceTreeEntry[] | undefined;
    readonly hiddenIn: (dir: string) => number;
    readonly hasSnapshot: Readonly<Ref<boolean>>;
    readonly loadChildren: (dir: string) => Promise<void>;
    readonly lazyLoading: Readonly<Ref<ReadonlySet<string>>>;
}

// The address as the route holds it: what it names, the file on screen, and how either is written or reached.
export interface RouteAddress {
    readonly urlPath: Readonly<Ref<string>>;
    readonly activeFilePath: Readonly<Ref<string>>;
    readonly write: (path: string, how: `push` | `replace`) => void;
    // Widens the project scope to a path outside it; true when it did.
    readonly reach: (path: string) => boolean;
}

type PathKind = `file` | `dir` | `missing`;

// What an address's path names, as far as the tree has listed the folder holding it; undefined until it has.
const kindIn = (tree: RouteTree, path: string): PathKind | undefined => {
    // A locked folder opens its explanation, as a file does (the tree's own rule).
    if (isLockedWorkspacePath(path)) {
        return `file`;
    }
    const parent = parentDir(path);
    const listing = parent === `` && !tree.hasSnapshot.value ? undefined : tree.listingOf(parent);
    const found = tree.entry(path) ?? listing?.find((entry) => entry.path === path);
    if (found !== undefined) {
        return found.type;
    }
    if (listing === undefined) {
        return undefined;
    }
    // A listing the daemon's entry budget cut may hold it among what it left out: it stays the file it was opened as.
    return tree.hiddenIn(parent) > 0 ? `file` : `missing`;
};

// What a path settles as once the tree can say, asking for the listing of the folder holding it: once the snapshot is
// in, again when a read of it ends without one, and as the file it opened as when that read fails for good.
const watchKind = (tree: RouteTree, pending: Ref<string | undefined>, settle: (path: string, kind: PathKind) => void): void => {
    const learn = (path: string): void => {
        const parent = parentDir(path);
        if (!tree.hasSnapshot.value || parent === `` || tree.lazyLoading.value.has(parent)) {
            return;
        }
        void tree.loadChildren(parent).then(() => {
            if (pending.value === path && kindIn(tree, path) === undefined && !tree.lazyLoading.value.has(parent)) {
                settle(path, `file`);
            }
        });
    };
    watch(
        () => {
            const path = pending.value;
            return path === undefined ? undefined : ([path, kindIn(tree, path), tree.lazyLoading.value.has(parentDir(path))] as const);
        },
        (asked) => {
            if (asked !== undefined) {
                const [path, kind] = asked;
                if (kind === undefined) {
                    learn(path);
                } else {
                    settle(path, kind);
                }
            }
        },
    );
};

/* AN ADDRESS NAMING A FOLDER. One once opened as a file tab, which closed as soon as its read found nothing, and that close
   pushed the bare address over it: every Back landed on the folder and was pushed forward again. Given the tree (the
   desktop), a folder's address shows the folder the way a click on it in the tree does, the home opening on it and the
   tree marking it, over any open tab, and stays the address. Without the tree (the phone) every path opens as a file. */
export const useFolderRoute = (tree: RouteTree | undefined, { urlPath, activeFilePath, write, reach }: RouteAddress) => {
    const { openFile, deselect, selectTab, strip, focusedPane } = useWorkspaceTabs();
    const { homeDir, selected, openDir, pick } = useHome();

    // What a folder was put over: a step back to the bare address shows that again.
    interface Covered {
        readonly tab: string | null;
        readonly dir: string;
        readonly selected: string | undefined;
    }
    const coverNow = (): Covered => ({ tab: strip.value.main.active, dir: homeDir.value, selected: selected.value });
    let shown: { readonly path: string; readonly covered: Covered } | undefined;
    // What the folder the address just left covered, for a folder it moves on to: stepping back past both finds it.
    let carried: Covered | undefined;
    const showFolder = (path: string, covered: Covered): void => {
        shown = { path, covered };
        // A widened scope re-roots the home when it lands (useHome), so the folder is picked after that.
        if (reach(path)) {
            void nextTick(() => pick(path, `dir`));
        } else {
            pick(path, `dir`);
        }
        focusedPane.value = `main`;
        deselect(`main`);
    };
    // Only while the home is still what the main pane shows, and only a tab the bare address stood for (not a file).
    const uncover = ({ tab, dir, selected: was }: Covered): void => {
        if (strip.value.main.active !== null) {
            return;
        }
        openDir(dir);
        selected.value = was;
        const covered = [...strip.value.main.tabs, ...strip.value.side.tabs].find((open) => open.id === tab);
        if (covered !== undefined && covered.kind !== `file`) {
            selectTab(covered.id);
        }
    };

    // The path an address last opened as a file. Its tab closing by itself, as FileViewer closes a path that reads as
    // nothing, leaves the address to what the path is: a folder is shown, a dead end is replaced rather than pushed over.
    // One the tree never listed is a link to nothing, which is said; one that was there closes as any deleted file's tab does.
    let followed: { readonly path: string; readonly covered: Covered; wasThere: boolean } | undefined;
    const vanished = ref<string>();
    if (tree !== undefined) {
        watch(
            () => urlPath.value !== `` && kindIn(tree, urlPath.value) === `file`,
            (there) => {
                if (there && followed?.path === urlPath.value) {
                    followed.wasThere = true;
                }
            },
        );
        watchKind(tree, vanished, (path, kind) => {
            const { covered, wasThere } = followed ?? { covered: coverNow(), wasThere: true };
            vanished.value = undefined;
            followed = undefined;
            if (path !== urlPath.value) {
                return;
            }
            if (kind === `missing` && !wasThere) {
                useNotifications().warn(t(`shell.sidePanel.gone`, { name: basename(path) }));
            }
            if (kind === `dir`) {
                showFolder(path, covered);
            } else if (activeFilePath.value !== path) {
                write(activeFilePath.value, kind === `missing` ? `replace` : `push`);
            }
        });
    }

    return {
        // Opens what an address names: its folder on the home, or the file.
        follow: (path: string): void => {
            const covered = carried ?? coverNow();
            carried = undefined;
            followed = undefined;
            if (tree !== undefined && kindIn(tree, path) === `dir`) {
                showFolder(path, covered);
                return;
            }
            reach(path);
            openFile(path);
            if (tree !== undefined) {
                followed = { path, covered, wasThere: kindIn(tree, path) === `file` };
            }
        },
        // Whether a change of the open file is not the route's to push: the folder's own, or its tab having vanished.
        absorbs: (path: string): boolean => {
            if (path === `` && shown?.path === urlPath.value) {
                return true;
            }
            if (followed?.path === urlPath.value && paneOf(strip.value, urlPath.value) === undefined) {
                vanished.value = urlPath.value;
                return true;
            }
            return false;
        },
        // The address moved: true when it stepped back from a folder to the bare address, which shows what it covered.
        leave: (path: string): boolean => {
            const was = shown;
            shown = undefined;
            carried = was?.covered;
            if (path === `` && was !== undefined) {
                uncover(was.covered);
                return true;
            }
            return false;
        },
    };
};
