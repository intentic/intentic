import { localFace } from "../../../../app/environments/local";
import { useNotifications } from "../../../../workbench/notifications/notifications";
import { useTerminalPanel } from "../../../../models/terminal/useTerminalPanel";
import { downloadEntries } from "../../files/downloadEntries";
import { useUploadQueue } from "../../files/upload/useUploadQueue";
import { useDeleteUndo } from "../undo/useDeleteUndo";
import { askMoveConflict } from "../transfer/moveConflicts";
import { useWorkspaceTree } from "../../../../models/workspace/tree/useWorkspaceTree";
import { workspaceInstall } from "../../../../models/install/installAsk";
import { workspaceSend } from "../../../../models/send-to/workspaceFiles";
import { isShared, workspaceScope } from "../../../../app/workspaceScope";
import type { FileVerbSeams } from "./fileVerbs";

// The daemon's store as a surface holds it: all of it, less unpacking where nothing unpacks.
type SurfaceStore = Omit<ReturnType<typeof useWorkspaceTree>, "extractEntry"> & Partial<Pick<ReturnType<typeof useWorkspaceTree>, "extractEntry">>;

// The app's own answers to what a file surface's verbs reach: kept apart from fileVerbs.ts so a suite that passes fakes
// never loads the terminal panel or the daemon's store. A folder on this computer (app/environments/local.ts) is handed
// only what its sidecar can answer: no archive route to unpack with, no shell, and no download onto the computer the
// files are already on, so none of those verbs is offered there.
export const fileVerbSeams = (): FileVerbSeams & { readonly store: SurfaceStore } => {
    const store = useWorkspaceTree();
    const shared = { uploads: useUploadQueue(), say: useNotifications().say, sayDeleted: useDeleteUndo().sayDeleted, askConflict: askMoveConflict };
    if (localFace() !== undefined) {
        // What an archive held is on this computer nowhere else.
        const saves = localFace()?.unpacked === true ? { download: downloadEntries } : {};
        return { ...shared, ...saves, store: { ...store, extractEntry: undefined } };
    }
    const terminalPanel = useTerminalPanel();
    return {
        ...shared,
        store,
        openTerminal: (dir) => terminalPanel.spawnShell(dir),
        download: downloadEntries,
        send: (entries, linked) => workspaceSend(entries, workspaceScope(), linked && isShared(workspaceScope())),
        install: (path) => workspaceInstall(path, workspaceScope()),
    };
};
