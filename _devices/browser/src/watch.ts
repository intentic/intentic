import type { CdpParams } from "./cdp.js";

// WHAT THE PAGE IS WAITING ON THE AGENT FOR, HEARD FROM ITS OWN EVENTS (2026-11-30). A JavaScript dialog (alert, confirm,
// prompt, the leave-this-page question) stops the page's main thread until it is answered: every script run in the page
// meanwhile, a snapshot included, hangs until its 30 s timeout. A file input's chooser, intercepted rather than shown,
// waits for files. Both are told by Page events once the Page domain is enabled, kept here per attached tab, and each
// action races the dialog event so it answers when one opens instead of hanging behind it. One-shot waiters let a
// navigation wait for the main frame to commit rather than reading the document it is leaving.

export type DialogType = "alert" | "confirm" | "prompt" | "beforeunload";

export interface PageDialog {
    readonly type: DialogType;
    readonly message: string;
    // What a prompt's field holds before anyone types.
    readonly defaultPrompt: string;
}

export interface FileChooser {
    // The file input that asked, by the browser's own node id: what DOM.setFileInputFiles answers it through.
    readonly backendNodeId: number;
    readonly multiple: boolean;
}

const DIALOG_TYPES: readonly DialogType[] = ["alert", "confirm", "prompt", "beforeunload"];

// The events read here, in the protocol's own shapes; every field is read as optional.
interface DialogOpening {
    readonly type?: string;
    readonly message?: string;
    readonly defaultPrompt?: string;
}
interface ChooserOpened {
    readonly backendNodeId?: number;
    readonly mode?: string;
}
interface FrameNavigated {
    readonly frame?: { readonly parentId?: string };
}

const dialogOf = (opening: DialogOpening): PageDialog => ({
    type: DIALOG_TYPES.find((type) => type === opening.type) ?? "alert",
    message: opening.message ?? "",
    defaultPrompt: opening.defaultPrompt ?? "",
});

// The main frame's navigation committing: a new document, a page from the back-forward cache, or a same-document one.
export const mainFrameNavigated = (method: string, params: CdpParams): boolean =>
    // SAFETY: the protocol's own shape for this event, every field optional.
    method === "Page.navigatedWithinDocument" || (method === "Page.frameNavigated" && (params as FrameNavigated).frame?.parentId === undefined);

type Match = (method: string, params: CdpParams) => boolean;

export interface Pending {
    // Resolves true once a matching event arrives, false at the deadline (never, without one).
    readonly promise: Promise<boolean>;
    readonly cancel: () => void;
}

export class PageWatch {
    #dialog: PageDialog | undefined;
    #chooser: FileChooser | undefined;
    readonly #waiters = new Set<{ readonly match: Match; readonly settle: (heard: boolean) => void }>();

    get dialog(): PageDialog | undefined {
        return this.#dialog;
    }

    get chooser(): FileChooser | undefined {
        return this.#chooser;
    }

    // The dialog was answered: its closing event follows, and until it lands the page would still read as held.
    dialogAnswered(): void {
        this.#dialog = undefined;
    }

    // Hands over the chooser and forgets it: it is answered once.
    takeChooser(): FileChooser | undefined {
        const chooser = this.#chooser;
        this.#chooser = undefined;
        return chooser;
    }

    take(method: string, params: CdpParams): void {
        if (method === "Page.javascriptDialogOpening") {
            // SAFETY: the protocol's own shape for this event, every field optional.
            this.#dialog = dialogOf(params as DialogOpening);
        } else if (method === "Page.javascriptDialogClosed") {
            this.#dialog = undefined;
        } else if (method === "Page.fileChooserOpened") {
            // SAFETY: as above.
            const opened = params as ChooserOpened;
            this.#chooser = opened.backendNodeId === undefined ? undefined : { backendNodeId: opened.backendNodeId, multiple: opened.mode === "selectMultiple" };
        } else if (method === "Page.frameNavigated" && mainFrameNavigated(method, params)) {
            // The input that asked went with the document it was in.
            this.#chooser = undefined;
        }
        for (const waiter of this.#waiters) {
            if (waiter.match(method, params)) {
                waiter.settle(true);
            }
        }
    }

    next(match: Match, timeoutMs?: number): Pending {
        let settle: (heard: boolean) => void = () => undefined;
        const promise = new Promise<boolean>((resolve) => {
            const timer = timeoutMs === undefined ? undefined : setTimeout(() => settle(false), timeoutMs);
            const waiter = {
                match,
                settle: (heard: boolean): void => {
                    clearTimeout(timer);
                    this.#waiters.delete(waiter);
                    resolve(heard);
                },
            };
            settle = waiter.settle;
            this.#waiters.add(waiter);
        });
        return { promise, cancel: () => settle(false) };
    }
}
