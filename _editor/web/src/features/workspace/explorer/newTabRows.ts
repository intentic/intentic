import { isLockedWorkspacePath } from "@intentic/sandbox-contract/state/workspace-state";
import { t } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { desktopTakesFolders } from "../../../app/environments/presence/desktopFolders";
import { isOwnSandbox } from "../../../app/environments/presence/ownSandbox";
import { activeSandboxId } from "../../../app/storage/activeSandbox";
import { isShared, workspaceView } from "../../../app/workspaceScope";
import { pinFolder, pinnedFolders } from "../../../models/workspace/tree/pinnedFolders";

/** What a folder's menu has for a new tab of Intentic Browser's (places/ownFolders.ts): nothing but in the sandbox this PC came
 *  with, on that PC, and not in a conversation's copy of its files. */
export const newTabRows = (path: string): MenuItem[] => {
    const sandbox = activeSandboxId.value;
    if (sandbox === undefined || !isOwnSandbox(sandbox) || !desktopTakesFolders() || !isShared(workspaceView.value) || isLockedWorkspacePath(path)) {
        return [];
    }
    const isPinned = pinnedFolders(sandbox).includes(path);
    return [
        {
            label: isPinned ? t(`workspace.places.unpin`) : t(`workspace.places.pin`),
            icon: `pin`,
            command: () => pinFolder(sandbox, path, !isPinned),
        },
    ];
};
