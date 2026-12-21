import { messageOr } from "@intentic/extension-ui";
import { shallowRef } from "vue";
import { t } from "../../i18n.js";
import type { BroughtIn, ExportOpened, PasswordsPort, PasswordStore } from "../port.js";

// ONE BROWSER'S EXPORT BROUGHT IN AT A TIME, for as long as the app is open rather than the view that started it: the
// person leaves Passwords for the browser, and may wander off the page while the browser exports, and the file is still
// taken in and deleted rather than left in Downloads in plain text. Cancel, or ten minutes with no file, ends the wait.
// A run belongs to the port that started it, so another app's view never shows it.

type BringIn = NonNullable<PasswordsPort[`bringIn`]>;

export type BringInStage =
    | { readonly kind: `waiting`; readonly store: PasswordStore; readonly copied: boolean; readonly opened?: ExportOpened | undefined }
    | { readonly kind: `importing`; readonly store: PasswordStore; readonly file: string }
    | { readonly kind: `done`; readonly store: PasswordStore; readonly brought: BroughtIn }
    | { readonly kind: `timeout`; readonly store: PasswordStore; readonly folders: readonly string[] }
    | { readonly kind: `failed`; readonly store: PasswordStore; readonly message: string };

export interface BringInRun {
    readonly bringIn: BringIn;
    readonly stage: BringInStage;
}

// The export is waited for this long after the press: the browser's own Windows Hello and save dialog come first.
const DEADLINE_MS = 10 * 60_000;
const CANCELLED = Symbol(`cancelled`);
const TIMED_OUT = Symbol(`timed out`);

/** The run under way, or what came of the last one. */
export const bringInRun = shallowRef<BringInRun | undefined>(undefined);
let controller: AbortController | undefined;
let deadline: ReturnType<typeof setTimeout> | undefined;

const stop = (reason: symbol): void => {
    clearTimeout(deadline);
    controller?.abort(reason);
};

/** Stops waiting for the export; nothing is imported and the run is forgotten. */
export const cancelBringIn = (): void => stop(CANCELLED);

/** The run of this port, if any: what one app's view shows. */
export const runOf = (bringIn: BringIn | undefined): BringInStage | undefined => {
    const run = bringInRun.value;
    return run !== undefined && run.bringIn === bringIn ? run.stage : undefined;
};

/** Brings `store` in through `bringIn`, ending any run before it. `copied` says whether its page's address is on the clipboard. */
export const startBringIn = async (bringIn: BringIn, store: PasswordStore, copied: boolean): Promise<void> => {
    stop(CANCELLED);
    const mine = new AbortController();
    controller = mine;
    // Only the newest run speaks: an older one ending late never paints over it.
    const show = (stage: BringInStage | undefined): void => {
        if (controller === mine) {
            bringInRun.value = stage === undefined ? undefined : { bringIn, stage };
        }
    };
    let opened: ExportOpened | undefined;
    // Read through a call: only the port's callback sets `opened`, which narrowing in this function cannot see.
    const openedFolders = (): readonly string[] => opened?.folders ?? [];
    show({ kind: `waiting`, store, copied });
    deadline = setTimeout(() => stop(TIMED_OUT), DEADLINE_MS);
    try {
        const brought = await bringIn(store.id, {
            signal: mine.signal,
            onOpened: (info) => {
                opened = info;
                show({ kind: `waiting`, store, copied, opened: info });
            },
            onFound: (file) => show({ kind: `importing`, store, file }),
        });
        show({ kind: `done`, store, brought });
    } catch (failure) {
        if (mine.signal.reason === CANCELLED) {
            show(undefined);
        } else if (mine.signal.reason === TIMED_OUT) {
            show({ kind: `timeout`, store, folders: openedFolders() });
        } else {
            show({ kind: `failed`, store, message: messageOr(failure, t(`app.error.act`)) });
        }
    } finally {
        if (controller === mine) {
            clearTimeout(deadline);
        }
    }
};
