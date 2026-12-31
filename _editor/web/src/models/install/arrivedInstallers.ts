import type { DownloadedFile } from "@intentic/sandbox-contract/schemas/sends";
import { t } from "@intentic/ui/i18n";
import { type Ref, watch } from "vue";
import { useNotifications } from "../../workbench/notifications/notifications";
import { askInstall, canInstall } from "./installAsk";
import { isDownloadedInstaller } from "./installers";

// AN INSTALLER THAT JUST FINISHED DOWNLOADING says so with the press everybody makes next, as a browser's own list opens on it on
// one's own computer. Only of one this window saw arrive: what was here before it is in the list.

// told in this window already, whichever of its Downloads buttons saw it first
const told = new Set<string>();

/** The installers `now` lists that landed since `was`: new to it, with one that was on its way no longer so. A file has another
 *  id once it is here than while it came, and may have another name. Pure. */
export const arrivedInstallers = (now: readonly DownloadedFile[], was: readonly DownloadedFile[]): readonly DownloadedFile[] => {
    const still = new Set(now.filter(({ state }) => state === `arriving`).map(({ id }) => id));
    if (!was.some(({ id, state }) => state === `arriving` && !still.has(id))) {
        return [];
    }
    const known = new Set(was.map(({ id }) => id));
    return now.filter(({ id, state, path, name }) => state === `here` && path !== undefined && !known.has(id) && isDownloadedInstaller(name));
};

/** Raises a receipt for each as it lands, for as long as the caller is on screen. */
export const tellArrivedInstallers = (files: Ref<readonly DownloadedFile[]>): void => {
    watch(files, (now, was) => {
        for (const { id, name, path } of canInstall.value ? arrivedInstallers(now, was) : []) {
            if (path !== undefined && !told.has(id)) {
                told.add(id);
                useNotifications().queue({
                    tone: `done`,
                    title: t(`run.install.arrived`, { name }),
                    actions: [{ label: t(`run.apps.install`), tier: `accent`, run: () => askInstall({ path, name }) }],
                });
            }
        }
    });
};
