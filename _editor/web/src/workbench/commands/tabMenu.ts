import { clipboardOf, type IconName, menuGroups } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { commandShortcut, countCommandRun } from "./useCommands";

// THE FILE-TAB RIGHT-CLICK, one menu wherever a file's tab stands: the Workspace's strip (either pane) and the side
// panel's (beside the chat, in the main window or a popped-out one). Same rows in the same order, each with its glyph
// and its surface's chord, so the habit learned on one strip holds on the other: what is done with this tab, then the
// closes from the narrowest to the widest, then bringing one back. A surface supplies only what it can do, and a close
// with nothing to close is left out: greyed, four of eleven rows did nothing on a strip of one tab.

// The strips that carry file tabs; their commands are `<surface>.closeTab` and the rest (builtinCommands.ts).
export type FileTabSurface = `side` | `workspace`;

// Where the tab can go from here: the Workspace's other pane, or the main area from beside the chat.
export interface TabMenuPlace {
    readonly label: string;
    readonly icon: IconName;
    readonly command: string;
    readonly run: () => void;
}

// The rows about the strip as a whole, which a right-click on its empty space shows on their own.
export interface TabStripActions {
    // Undefined with nothing open, and on a tab's own menu with that one alone.
    readonly closeAll?: () => void;
    // Undefined with nothing to bring back.
    readonly reopen?: () => void;
}

export interface TabMenuActions extends TabStripActions {
    // Only on the preview (italic) tab.
    readonly keep?: () => void;
    readonly place?: TabMenuPlace;
    readonly close: () => void;
    // Undefined when there is nothing for them to close.
    readonly closeOthers?: () => void;
    readonly closeToRight?: () => void;
    // Only tabs that name a path: the path, and the element of the window the menu is drawn in, whose clipboard it goes to
    // (clipboardOf; a popped-out window's own).
    readonly copyPath?: { readonly path: string; readonly root: () => Element | undefined };
}

// A row that does what a declared command does, to the tab it was opened on rather than the active one: counted as that
// command run from a menu (useCommands.ts `countCommandRun`), then done.
const counted =
    (command: string, run: () => void) =>
    (): void => {
        countCommandRun(`builtin`, command, `menu`);
        run();
    };

const writePath = ({ path, root }: NonNullable<TabMenuActions[`copyPath`]>): void => {
    // A clipboard the page may not write (no focus, permission refused) leaves nothing to recover.
    // the path is still on the tab's hover card, and a menu row has nowhere to say it failed.
    void clipboardOf(root()).writeText(path).catch(() => undefined);
};

const closeAllRow = (surface: FileTabSurface, { closeAll }: TabStripActions): MenuItem[] =>
    closeAll === undefined
        ? []
        : [
              {
                  label: t(`workspace.workspaceDesktop.closeAll`),
                  shortcut: commandShortcut(`${surface}.closeAllTabs`),
                  command: counted(`${surface}.closeAllTabs`, closeAll),
              },
          ];
const reopenRow = (surface: FileTabSurface, { reopen }: TabStripActions): MenuItem[] =>
    reopen === undefined
        ? []
        : [
              {
                  label: t(`workspace.workspaceDesktop.reopenClosedTab`),
                  icon: `undo`,
                  shortcut: commandShortcut(`${surface}.reopenClosedTab`),
                  command: counted(`${surface}.reopenClosedTab`, reopen),
              },
          ];

export const tabStripMenu = (surface: FileTabSurface, actions: TabStripActions): MenuItem[] => [...closeAllRow(surface, actions), ...reopenRow(surface, actions)];

export const fileTabMenu = (surface: FileTabSurface, actions: TabMenuActions): MenuItem[] => {
    const { keep, place, closeOthers, closeToRight, copyPath } = actions;
    return menuGroups(
        [
            // Promotes the preview tab, as the double-click does.
            ...(keep === undefined
                ? []
                : [{ label: t(`ui.action.keepOpen`), icon: `pin`, shortcut: commandShortcut(`${surface}.keepTab`), command: counted(`${surface}.keepTab`, keep) }]),
            ...(place === undefined
                ? []
                : [{ label: place.label, icon: place.icon, shortcut: commandShortcut(place.command), command: counted(place.command, place.run) }]),
            ...(copyPath === undefined ? [] : [{ label: t(`workspace.workspaceDesktop.copyPath`), icon: `copy`, command: () => writePath(copyPath) }]),
        ],
        [
            { label: t(`ui.action.close`), icon: `times`, shortcut: commandShortcut(`${surface}.closeTab`), command: counted(`${surface}.closeTab`, actions.close) },
            ...(closeOthers === undefined
                ? []
                : [
                      {
                          label: t(`workspace.workspaceDesktop.closeOthers`),
                          shortcut: commandShortcut(`${surface}.closeOtherTabs`),
                          command: counted(`${surface}.closeOtherTabs`, closeOthers),
                      },
                  ]),
            ...(closeToRight === undefined
                ? []
                : [
                      {
                          label: t(`ui.action.closeToRight`),
                          shortcut: commandShortcut(`${surface}.closeTabsToRight`),
                          command: counted(`${surface}.closeTabsToRight`, closeToRight),
                      },
                  ]),
            ...closeAllRow(surface, actions),
        ],
        reopenRow(surface, actions),
    );
};
