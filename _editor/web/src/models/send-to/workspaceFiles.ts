import { SEND_FILES_MAX } from "@intentic/sandbox-contract/schemas/sends";
import { basename } from "@intentic/ui/path";
import { t } from "@intentic/ui/i18n";
import { localFace } from "../../app/environments/local";
import { isShared, scopeFields, type ViewScope } from "../../app/workspaceScope";
import { askShareLink } from "../share-links/shareLinkAsk";
import { canSendTo } from "./sendFiles";
import { askSendTo, type SendToItem } from "./sendToAsk";

// "Send to…" for files of the workspace, wherever they are pressed. The one file or folder can also be made a link, unless
// it is read from a conversation's checkout or a branch: a link is taken from the path in the workspace's own copy.

export interface WorkspaceFile {
    readonly path: string;
    readonly type: "file" | "dir";
    readonly size?: number | undefined;
}

export interface WorkspaceSend {
    /** "Send to…", or "Share" where this sandbox carries no files and a link is all there is. */
    readonly label: string;
    readonly run: (from?: HTMLElement) => void;
}

// Files go each as itself. A folder, or more of them than one send holds, goes as one ZIP the sandbox writes.
const itemsOf = (files: readonly WorkspaceFile[], scope: ViewScope): SendToItem[] => {
    const source = (paths: string[]): SendToItem[`source`] => ({ kind: `workspace`, ...scopeFields(scope), paths });
    if (files.length <= SEND_FILES_MAX && files.every(({ type }) => type === `file`)) {
        return files.map(({ path, size }) => ({ source: source([path]), name: basename(path), size }));
    }
    const [only, ...more] = files;
    const name = only !== undefined && more.length === 0 ? basename(only.path) : t(`sendTo.files`, { count: files.length }, files.length);
    return [{ source: source(files.map(({ path }) => path)), name }];
};

/** What sends these files from here, or undefined where nothing can: a folder of this computer's, in its own window. */
export const workspaceSend = (files: readonly WorkspaceFile[], scope: ViewScope, linked = isShared(scope)): WorkspaceSend | undefined => {
    const [only, ...more] = files;
    if (only === undefined || localFace() !== undefined) {
        return undefined;
    }
    const share =
        linked && more.length === 0
            ? (from?: HTMLElement): void => void askShareLink({ source: { kind: only.type === `dir` ? `folder` : `file`, path: only.path } }, from)
            : undefined;
    if (!canSendTo.value) {
        return share === undefined ? undefined : { label: t(`workspace.entryMenu.share`), run: share };
    }
    return {
        label: t(`sendTo.title`),
        run: (anchor) => askSendTo(itemsOf(files, scope), { anchor, link: share === undefined ? undefined : () => share(anchor) }),
    };
};
