import type { WorkspaceTreeEntry } from "@intentic/sandbox-contract/schemas/workspace/workspace-tree";
import type { ActionItem, IconName } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import type { WorkspaceSend } from "../../../../models/send-to/workspaceFiles";

// What a phone offers to do with one file or folder: the rows of the sheet behind a row's ⋯ (or a long press on it) and
// behind the open file's. A thumb-sized selection of the desktop's menu (explorer/entryMenu.ts), not all of it: what sends
// the file somewhere comes first, since that is what a phone is picked up for, and Delete last. Cut, Paste and Duplicate
// stay on the desktop. Pure, no framework code.

export interface PhoneFileVerbs {
    // Each is left out where it cannot be done from here, and its row with it.
    readonly ask?: (() => void) | undefined;
    readonly send?: WorkspaceSend | undefined;
    readonly install?: (() => void) | undefined;
    readonly download: () => void;
    // The open file's own: its text on the clipboard, and what the page around it can do with it.
    readonly copyContents?: (() => void) | undefined;
    readonly print?: (() => void) | undefined;
    /** What the file says, beside what it looks like (its derived text). */
    readonly asText?: (() => void) | undefined;
    readonly comments?: { readonly hidden: boolean; readonly toggle: () => void } | undefined;
    // For a file met away from its folder: opened, or found by name.
    readonly showInFolder?: (() => void) | undefined;
    readonly extract?: (() => void) | undefined;
    readonly rename: () => void;
    readonly copyPath: () => void;
    readonly remove: () => void;
}

export interface PhoneFileInput {
    readonly entry: Pick<WorkspaceTreeEntry, `type`>;
    /** Kept private by the sandbox: every verb but copying its path would be refused. */
    readonly locked: boolean;
    /** Whether Rename and Delete are the reader's to make here (their access, an archive's insides, a kept folder). */
    readonly changeable: boolean;
    readonly verbs: PhoneFileVerbs;
}

const row = (id: string, label: string, icon: IconName, run: (() => void) | undefined, danger = false): ActionItem[] =>
    run === undefined ? [] : [{ id, label, icon, run: () => run(), ...(danger ? { danger } : {}) }];

export const phoneFileActions = ({ entry, locked, changeable, verbs }: PhoneFileInput): readonly ActionItem[] => {
    const copyPath = row(`copyPath`, t(`workspace.workspaceMobile.copyPath`), `link`, verbs.copyPath);
    const showInFolder = row(`showInFolder`, t(`workspace.workspaceMobile.showInFolder`), `folder-open`, verbs.showInFolder);
    if (locked) {
        return [...showInFolder, ...copyPath];
    }
    const { comments } = verbs;
    return [
        ...row(`install`, t(`run.apps.install`), `apps`, verbs.install),
        ...row(`ask`, t(`local.entryMenu.askAgent`), `robot`, entry.type === `file` ? verbs.ask : undefined),
        ...(verbs.send === undefined ? [] : row(`send`, verbs.send.label, `send`, () => verbs.send?.run())),
        ...row(`download`, entry.type === `dir` ? t(`workspace.entryMenu.downloadZip`) : t(`ui.action.download`), `download`, verbs.download),
        ...row(`print`, t(`workspace.results.print`), `print`, verbs.print),
        ...row(`asText`, t(`workspace.fileViewer.readAsText`), `align-left`, verbs.asText),
        ...row(`copyContents`, t(`workspace.fileViewer.copyFileContent`), `copy`, verbs.copyContents),
        ...copyPath,
        ...showInFolder,
        ...(comments === undefined
            ? []
            : row(
                  `comments`,
                  comments.hidden ? t(`workspace.fileViewer.showComments`) : t(`workspace.fileViewer.hideComments`),
                  comments.hidden ? `eye` : `eye-slash`,
                  comments.toggle,
              )),
        ...row(`extract`, t(`workspace.entryMenu.extract`), `box`, changeable ? verbs.extract : undefined),
        ...row(`rename`, t(`ui.action.rename`), `pencil`, changeable ? verbs.rename : undefined),
        ...row(`delete`, t(`ui.action.delete`), `trash`, changeable ? verbs.remove : undefined, true),
    ];
};
