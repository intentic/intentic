import { t } from "@intentic/ui/i18n";
import { invoke } from "@tauri-apps/api/core";
import { ref } from "vue";
import { track } from "../../analytics";
import { agreed } from "./system";

// WHAT THE BROWSER KEEPS, PUT AWAY AND BROUGHT BACK (src-tauri/src/browser/engine/vault.rs): one file, among the downloads
// or on a drive, that only this PC's recovery key opens. Bringing one back and removing it all end with the app starting
// again, so nothing here hears how those went. On a computer that is not Intentic OS there is nothing here.

/** When the newest backup was made and the drive it went on (none: the downloads), whether what was there before the last
 *  restore is still kept, and the drives one can go on. */
export interface BrowserKept {
    readonly at: number | null;
    readonly drive: string | null;
    readonly before: boolean;
    /** There is a recovery key for the backups alone, since the disk has none. */
    readonly key: boolean;
    readonly drives: readonly { readonly device: string; readonly name: string }[];
}

/** A backup that was found, and the PC it was made on, by its model; empty where that has none. */
export interface BrowserBackup {
    readonly path: string;
    readonly from: string;
    readonly at: number;
    readonly drive: string | null;
}

export type BrowserBackupVerb = `backUp` | `restore` | `undo` | `remove`;

/** Why one did not work, as far as there is a sentence for it. */
const WHYS = [`busy`, `damaged`, `drive`, `full`, `key`, `newer`, `unsaved`, `working`] as const;
export type BrowserBackupWhy = (typeof WHYS)[number];

export interface BrowserBackupFailure {
    readonly verb: BrowserBackupVerb;
    readonly why: BrowserBackupWhy | undefined;
}

export const browserKept = ref<BrowserKept | undefined>(undefined);
export const browserDoing = ref<BrowserBackupVerb | undefined>(undefined);
export const browserFailed = ref<BrowserBackupFailure | undefined>(undefined);
/** One was made since this window opened. */
export const browserMade = ref(false);
/** The backups there are; undefined until they were looked for. */
export const browserBackups = ref<readonly BrowserBackup[] | undefined>(undefined);

const ask = async <Said>(asks: Record<string, unknown>): Promise<Said | undefined> =>
    (await invoke<Said | null>(`os_browser_backup`, { asks })) ?? undefined;

export const loadBrowserKept = async (): Promise<void> => {
    try {
        browserKept.value = await ask<BrowserKept>({ asks: `kept` });
    } catch (error) {
        console.error(`[device] the browser's backup could not be read:`, error);
    }
};

const run = async (verb: BrowserBackupVerb, asks: Record<string, unknown>): Promise<boolean> => {
    if (browserDoing.value !== undefined) {
        return false;
    }
    browserDoing.value = verb;
    browserFailed.value = undefined;
    let failure: BrowserBackupFailure | undefined;
    try {
        await ask({ ...asks, asks: verb });
    } catch (error) {
        failure = { verb, why: WHYS.find((why) => why === error) };
    } finally {
        browserDoing.value = undefined;
    }
    browserFailed.value = failure;
    track(`desktop_os_browser_backup`, { verb, outcome: failure === undefined ? `done` : (failure.why ?? `failed`) });
    return failure === undefined;
};

/** The moment as this computer's clock shows it, for a file's name. */
const momentOf = (now: Date): string => {
    const two = (value: number): string => String(value).padStart(2, `0`);
    return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}.${two(now.getMinutes())}`;
};

/** Onto a drive, by its device, or among the downloads. */
export const backUpBrowser = async (drive?: string): Promise<void> => {
    browserMade.value = (await run(`backUp`, { drive, when: momentOf(new Date()) })) || browserMade.value;
    await loadBrowserKept();
};

/** Look among the downloads and on every drive plugged in, which opens those. */
export const findBrowserBackups = async (): Promise<void> => {
    browserBackups.value = undefined;
    try {
        browserBackups.value = (await ask<readonly BrowserBackup[]>({ asks: `found` })) ?? [];
    } catch (error) {
        console.error(`[device] the browser's backups could not be looked for:`, error);
        browserBackups.value = [];
    }
};

const runAgreed = async (verb: Exclude<BrowserBackupVerb, `backUp`>, asks: Record<string, unknown> = {}): Promise<void> => {
    const question = {
        title: t(`desktop.os.browser.confirm.${verb}Title`),
        body: t(`desktop.os.browser.confirm.${verb}`),
        ok: t(`desktop.os.browser.confirm.${verb}Ok`),
        destructive: verb === `remove`,
    };
    if (await agreed(question)) {
        await run(verb, asks);
        await loadBrowserKept();
    }
};

/** On the system's own screen, as the disk's is. */
export const showBackupKey = async (): Promise<void> => {
    try {
        await ask({ asks: `key` });
    } catch (error) {
        console.error(`[device] the backups' key could not be shown:`, error);
    }
};

export const restoreBrowser = (backup: BrowserBackup): Promise<void> => runAgreed(`restore`, { path: backup.path });
/** What the browser had before the last restore, back again. */
export const undoBrowserRestore = (): Promise<void> => runAgreed(`undo`);
export const removeBrowserData = (): Promise<void> => runAgreed(`remove`);
