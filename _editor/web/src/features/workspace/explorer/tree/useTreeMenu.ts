import { holdsLockedWorkspacePath } from "@intentic/sandbox-contract/state/locked-folders";
import { isLockedWorkspacePath } from "@intentic/sandbox-contract/state/workspace-state";
import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import { parentDir } from "@intentic/ui/path";
import type { MenuItem } from "primevue/menuitem";
import { useDevice } from "@intentic/ui";
import { isApplePlatform } from "@intentic/ui/keys";
import { computed, ref } from "vue";
import type { WorkspaceFile, WorkspaceSend } from "../../../../models/send-to/workspaceFiles";
import { type EntryMenuInput, type EntryVerbs, entryKeys, entryMenuItems } from "../entryMenu";
import type { RowAction } from "../rowActions";
import type { useWorkspaceTree } from "../../../../models/workspace/tree/useWorkspaceTree";
import type { useTreeRules } from "./useTreeRules";
import type { MultiSelect } from "../../../../lib/multiSelect";
import { inBrowserTab } from "../../../../app/environments/local";
import { supportsRoute } from "../../../../client/sandbox/useDaemonRoutes";
import { newTabRows } from "../newTabRows";

// The right-click menu (entryMenu.ts) of a file surface: on a selected entry it acts on the whole selection.

export interface TreeMenuHost {
    // Where a right-click on empty space acts: the tree's own root, the open project when one is.
    readonly rootDir: () => string;
    // A directory's own actions, none when the surface supplied no source.
    readonly rowActions: (dir: string) => readonly RowAction[];
    readonly isBarren: (path: string) => boolean;
    readonly rules: Pick<ReturnType<typeof useTreeRules>, "archiveDir" | "unlockedOnly" | "writable">;
    readonly selecting: Pick<MultiSelect, "selection" | "selectSingle">;
    readonly store: Pick<ReturnType<typeof useWorkspaceTree>, "clipboard">;
    // The surface's own rows around the verbs: the home's Open first, the tree's narrowing to a project beside a
    // folder's own actions, its Collapse Folders last.
    readonly frame: (target: WorkspaceTreeEntry | undefined, multi: boolean) => Pick<EntryMenuInput, "head" | "lead" | "tail">;
    readonly beginCreate: (dir: string, type: "file" | "dir") => void;
    readonly beginRename: (path: string) => void;
    readonly keepFolder: (path: string) => Promise<void>;
    readonly requestDelete: () => void;
    readonly stage: (mode: "copy" | "cut", system: "async" | "event") => readonly string[];
    // `move` moves what was copied instead (Move Here).
    readonly paste: (dir: string, as?: `move`) => Promise<void>;
    readonly duplicate: () => Promise<void>;
    // What the surface may not have, each left out of the menu when absent (EntryVerbs).
    readonly extract?: (path: string) => Promise<void>;
    // `dir` is workspace-relative.
    readonly openTerminal?: (dir: string) => void;
    // Saves these workspace paths onto this computer.
    readonly download?: (paths: readonly string[]) => void;
    // Asks an agent about this file.
    readonly ask?: (path: string) => void;
    // What installs the app this file is the installer of; undefined for any other file.
    readonly install?: (path: string) => (() => void) | undefined;
    // Puts these workspace paths on the clipboard as text.
    readonly copyPaths?: (paths: readonly string[]) => void;
    // What an entry is, for one of a selection that is not the row pressed.
    readonly entryAt: (path: string) => WorkspaceTreeEntry | undefined;
    // What sends these entries elsewhere, as a link too where `linked`.
    readonly send?: (entries: readonly WorkspaceFile[], linked: boolean) => WorkspaceSend | undefined;
}

// Where a menu opened on `target` acts. A right-click on empty space acts in the tree's OWN root: `` would aim every verb
// at /work from inside a project.
const dirOf = (target: WorkspaceTreeEntry | undefined, rootDir: () => string): string => {
    if (target === undefined) {
        return rootDir();
    }
    return target.type === `dir` ? target.path : parentDir(target.path);
};

// The write verbs are offered only where the member may change the folder they act in and every entry they name;
// anywhere else the menu is the read-only one, which says why once.
const editsHere = (rules: TreeMenuHost[`rules`], dir: string, named: readonly string[]): boolean =>
    rules.writable(dir) && rules.unlockedOnly([...named]).every(rules.writable);

// The verbs that need an entry to act on, each undefined where the surface lacks it or the menu has no target. `selected`
// is the selection the menu was opened in, when it was opened on one.
type EntryOnlyVerbs = Pick<EntryVerbs, "extract" | "download" | "ask" | "install" | "copyPath" | "send">;
const entryVerbsFor = (
    host: TreeMenuHost,
    target: WorkspaceTreeEntry | undefined,
    selected: readonly string[] | undefined,
    editable: boolean,
): EntryOnlyVerbs => {
    const { extract, download, ask, install, copyPaths, send } = host;
    if (target === undefined) {
        return {};
    }
    const fileOf = (path: string): WorkspaceFile => {
        const entry = path === target.path ? target : host.entryAt(path);
        return { path, type: entry?.type === `dir` ? `dir` : `file`, size: entry?.size };
    };
    return {
        extract: extract === undefined ? undefined : () => void extract(target.path),
        // The selection it was opened in, the private entries left out as every bulk verb leaves them; else the one row.
        download: download === undefined ? undefined : () => download(selected === undefined ? [target.path] : host.rules.unlockedOnly([...selected])),
        ask: ask === undefined ? undefined : () => ask(target.path),
        install: target.type === `file` ? install?.(target.path) : undefined,
        copyPath: copyPaths === undefined ? undefined : () => copyPaths(selected ?? [target.path]),
        // A link opens the file to whoever holds it, so it is a writer's to make; sending it is a reader's too.
        send: send?.((selected === undefined ? [target.path] : host.rules.unlockedOnly([...selected])).map(fileOf), editable),
    };
};

export const useTreeMenu = (host: TreeMenuHost) => {
    const { selection, selectSingle } = host.selecting;
    // The keys beside the verbs, where there is a keyboard to press them on.
    const { coarse } = useDevice();
    const isMac = isApplePlatform();
    const menu = ref<{ show: (event: Event) => void } | undefined>(undefined);
    const menuEntry = ref<WorkspaceTreeEntry | undefined>(undefined);

    // Selects the row before running its action, so the highlight follows what was just opened.
    const runAction = (entry: WorkspaceTreeEntry, action: RowAction): void => {
        selectSingle(entry.path);
        action.run();
    };
    // Text rows for a directory's hover-only icons, unreachable by touch or keyboard otherwise: the one non-pointer route to
    // its document and its management panel. Read-only, so they stay in the read-only menu too.
    const dirActionItems = (target: WorkspaceTreeEntry | undefined, multi: boolean): MenuItem[] =>
        target?.type === `dir` && !multi
            ? host.rowActions(target.path).map((action) => ({ label: action.tooltip, icon: action.icon, command: () => runAction(target, action) }))
            : [];
    // The verbs of a menu opened on `target` (undefined for the background), acting in `dir`. The ones the surface may lack
    // are undefined without it, which drops their rows (EntryVerbs).
    const verbsFor = (target: WorkspaceTreeEntry | undefined, dir: string, multi: boolean, editable: boolean): EntryVerbs => {
        const { openTerminal } = host;
        return {
            newFile: () => host.beginCreate(dir, `file`),
            newFolder: () => host.beginCreate(dir, `dir`),
            rename: () => {
                if (target !== undefined) {
                    host.beginRename(target.path);
                }
            },
            keepFolder: () => {
                if (target !== undefined) {
                    void host.keepFolder(target.path);
                }
            },
            remove: host.requestDelete,
            cut: () => {
                host.stage(`cut`, `async`);
            },
            copy: () => {
                host.stage(`copy`, `async`);
            },
            paste: () => void host.paste(dir),
            duplicate: () => void host.duplicate(),
            // Finder's Move Item Here, a Mac's alone: elsewhere Cut is how a file moves.
            moveHere: isMac ? () => void host.paste(dir, `move`) : undefined,
            openTerminal: openTerminal === undefined ? undefined : () => openTerminal(dir),
            ...entryVerbsFor(host, target, multi ? [...selection.value] : undefined, editable),
        };
    };
    const menuItems = computed<MenuItem[]>(() => {
        const target = menuEntry.value;
        const multi = target !== undefined && selection.value.size > 1 && selection.value.has(target.path);
        const dir = dirOf(target, host.rootDir);
        const editable = editsHere(host.rules, dir, multi ? [...selection.value] : target === undefined ? [] : [target.path]);
        const archived = host.rules.archiveDir(dir);
        const { lead = [], ...around } = host.frame(target, multi);
        return entryMenuItems({
            target,
            locked: target !== undefined && isLockedWorkspacePath(target.path),
            kept: target !== undefined && (multi ? [...selection.value] : [target.path]).some(holdsLockedWorkspacePath),
            canEdit: editable,
            plain: inBrowserTab(),
            // The folder the verbs would act in decides it: the archive's own row keeps its verbs, a row inside it does not.
            archived,
            multi,
            count: host.rules.unlockedOnly([...selection.value]).length,
            barren: target?.type === `dir` && host.isBarren(target.path),
            clipboardFull: host.store.clipboard.value !== undefined,
            clipboardCopied: host.store.clipboard.value?.mode === `copy`,
            keys: coarse.value ? undefined : entryKeys(isMac),
            lead: [...lead, ...dirActionItems(target, multi), ...(target?.type === `dir` && !multi ? newTabRows(target.path) : [])],
            ...around,
            verbs: verbsFor(target, dir, multi, editable && !archived),
            // Read inside the computed, so a hello that arrives later redraws the menu.
            serves: supportsRoute,
        });
    });
    // Right-clicking outside the current selection collapses it to that one row; inside a multi-selection keeps it.
    const openMenu = (event: MouseEvent, entry: WorkspaceTreeEntry | undefined): void => {
        event.preventDefault();
        menuEntry.value = entry;
        if (entry !== undefined && !selection.value.has(entry.path)) {
            selectSingle(entry.path);
        }
        if (menuItems.value.length > 0) {
            menu.value?.show(event);
        }
    };

    return { menu, menuItems, openMenu, runAction };
};
