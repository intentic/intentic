import { basename } from "@intentic/ui/path";
import { computed, shallowRef } from "vue";
import { localFace } from "../../app/environments/local";
import { isShared, type ViewScope } from "../../app/workspaceScope";
import { useTier } from "../../client/sandbox/useTier";
import { supportsRoute } from "../../client/sandbox/useDaemonRoutes";
import { isInstaller } from "./installers";

// THE APP'S ONE INSTALL SHEET (2026-12-31), asked for from wherever an installer is (Downloads, the note that one arrived, the
// file tree's menu, an open file, "Install from a file…", the PC's own browser through the address) and drawn once by the shell
// (features/run/apps/install/InstallHost.vue).

export interface InstallAsk {
    /** Its path in the workspace, or the id a file of the PC's is listed under. */
    readonly path: string;
    /** What it is called. */
    readonly name: string;
}

/** Whether the reader installs apps here, and this sandbox says what a file is: one from before 2026-12-31 does not. */
export const canInstall = computed(() => useTier().canShip.value && supportsRoute(`nativeApps.file`));

// the one sheet on screen
const asked = shallowRef<InstallAsk>();
export const installAsk = computed(() => asked.value);

export const askInstall = (ask: InstallAsk): void => {
    asked.value = ask;
};

export const closeInstall = (): void => {
    asked.value = undefined;
};

/** What installs this file of the workspace, or undefined where nothing does: it is no installer, it is read from a conversation's
 *  checkout or a branch, or it is in a folder of the reader's own computer, which installs it itself. */
export const workspaceInstall = (path: string, scope: ViewScope): (() => void) | undefined =>
    localFace() === undefined && isShared(scope) && isInstaller(path) && canInstall.value ? () => askInstall({ path, name: basename(path) }) : undefined;
