import type { IntenticOsDriveEntry, IntenticOsDriveFiles } from "@intentic/sandbox-contract/schemas/intentic-os";
import type { IconName } from "@intentic/ui";
import { computed, ref, type ComputedRef, type Ref } from "vue";
import { osDriveFiles } from "../../../osSettings";

// WHAT IS ON A DRIVE, one folder at a time (src-tauri/src/os_settings.rs runs `ic os drives files`, which opens the drive
// read-only the first time; DriveFiles.vue draws it under the drive's row on the Drives card): where the reader is on the
// drive, the way back up, the entries a file manager would show, and the folder or file a copy would take. Paths are
// the drive's own, from its top (`DCIM/100CANON`), never the place it is open at on this computer.

/** A path on the drive from its top: `""` is the top. */
export type DrivePath = string;

/** One step of the way to a folder: its name (the drive's own name at the top) and the path it opens. */
export interface Crumb {
    readonly name: string;
    readonly path: DrivePath;
}

/** `name` inside `folder`, on the drive. */
export const childOf = (folder: DrivePath, name: string): DrivePath => (folder === `` ? name : `${folder}/${name}`);

/** The folder above `path`; undefined at the top. */
export const parentOf = (path: DrivePath): DrivePath | undefined => {
    if (path === ``) {
        return undefined;
    }
    const cut = path.lastIndexOf(`/`);
    return cut < 0 ? `` : path.slice(0, cut);
};

/** A path's last part; the drive's name at the top. */
export const lastPartOf = (path: DrivePath, driveName: string): string => (path === `` ? driveName : (path.split(`/`).at(-1) ?? path));

/** The way from the drive's top to `path`, each step one press away. */
export const crumbsOf = (path: DrivePath, driveName: string): readonly Crumb[] => {
    const crumbs: Crumb[] = [{ name: driveName, path: `` }];
    let walked = ``;
    for (const part of path === `` ? [] : path.split(`/`)) {
        walked = childOf(walked, part);
        crumbs.push({ name: part, path: walked });
    }
    return crumbs;
};

/** The entries shown: the hidden ones only when asked for. ic has put them in order already. */
export const shownEntries = (entries: readonly IntenticOsDriveEntry[], showHidden: boolean): readonly IntenticOsDriveEntry[] =>
    showHidden ? entries : entries.filter((entry) => !entry.hidden);

/** How many entries are hidden. */
export const hiddenCount = (entries: readonly IntenticOsDriveEntry[]): number => entries.filter((entry) => entry.hidden).length;

/** What can be copied off on its own: a folder or a file. A link is never followed, so never copied through. */
export const copyable = (entry: IntenticOsDriveEntry): boolean => entry.kind === `folder` || entry.kind === `file`;

export const entryIconOf = (entry: IntenticOsDriveEntry): IconName => {
    switch (entry.kind) {
        case `folder`:
            return `folder`;
        case `link`:
            return `link`;
        default:
            return `file`;
    }
};

/** One drive being looked through: the folder shown, the read under way, and why the last one failed. */
export interface DriveBrowser {
    readonly listing: Ref<IntenticOsDriveFiles | undefined>;
    /** A read is under way: the first one opens the drive, which takes a moment. */
    readonly loading: Ref<boolean>;
    /** Why the last read failed, in ic's words; the folder shown before stays. */
    readonly trouble: Ref<string | undefined>;
    readonly showHidden: Ref<boolean>;
    readonly entries: ComputedRef<readonly IntenticOsDriveEntry[]>;
    /** Show the folder at `path` on the drive. Whether it is shown now. */
    readonly go: (path: DrivePath) => Promise<boolean>;
}

/** Look through the drive at `device`, starting nowhere: `go("")` opens its top. */
export const driveBrowser = (device: string): DriveBrowser => {
    const listing = ref<IntenticOsDriveFiles | undefined>(undefined);
    const loading = ref(false);
    const trouble = ref<string | undefined>(undefined);
    const showHidden = ref(false);
    const entries = computed(() => shownEntries(listing.value?.entries ?? [], showHidden.value));
    // Only the newest read lands: a folder answering late must not replace the one the reader has moved on to.
    let reads = 0;
    const go = async (path: DrivePath): Promise<boolean> => {
        reads += 1;
        const read = reads;
        loading.value = true;
        try {
            const next = await osDriveFiles(device, path === `` ? undefined : path);
            if (read !== reads) {
                return false;
            }
            listing.value = next;
            trouble.value = undefined;
            return true;
        } catch (error) {
            if (read === reads) {
                trouble.value = String(error);
            }
            return false;
        } finally {
            if (read === reads) {
                loading.value = false;
            }
        }
    };
    return { listing, loading, trouble, showHidden, entries, go };
};
