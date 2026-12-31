import type { CdpSession, CdpTarget, Reach } from "./cdp.js";
import { ConsoleLog, type ConsoleRead } from "./console.js";
import { collectPage } from "./in-page/index.js";
import { chromium } from "./launch.js";
import { type PageState, type RawSnapshot, toPageState } from "./page.js";
import { DIALOG_HELD, type PageAnswer, type RunInPage } from "./settle.js";
import { BrowserError, DialogOpenError, NO_BROWSER, OPEN_FIRST } from "./types.js";
import { PageWatch } from "./watch.js";

// The one tab a `browser()` acts on and its CDP session, re-attached on demand so failures surface at the request, not
// later as a stray socket error. Every call into the page goes through here: refused while a JavaScript dialog holds it
// (the page's main thread is stopped, so the call would hang until its timeout), and given up on, not waited out, when
// one opens before it answers.

export interface BrowserOptions {
    // The debugging port of the browser to drive, asked again whenever one is needed. Default: this package's own browser
    // (launch.ts), started by `open` when none runs. A test hands the one it started.
    readonly endpoint?: () => Promise<number | undefined>;
    // The browser to drive where it is reached another way (intentic-browser.ts).
    readonly reach?: Reach;
}

// Stands for "a dialog opened before the call answered" in a race against one.
export const DIALOG = Symbol("dialog");

// The subset of Runtime.evaluate's answer read here.
interface Evaluated<T> {
    readonly result?: { readonly value?: T; readonly objectId?: string };
    readonly exceptionDetails?: { readonly text?: string; readonly exception?: { readonly description?: string } };
}

// What a script threw, as its own sentence: Chrome's `text` is "Uncaught" alone, the exception's description carries the
// message (and its stack, cut here).
const thrownText = (details: NonNullable<Evaluated<unknown>["exceptionDetails"]>): string => {
    const described = details.exception?.description?.split("\n")[0]?.replace(/^\w*Error: /, "");
    return described === undefined || described === "" ? (details.text ?? "script error") : described;
};

export interface EvaluateOptions {
    // Run as if from a person's input: the transient activation a file chooser, a popup or fullscreen needs.
    readonly userGesture?: boolean;
    readonly timeoutMs?: number;
    // Answer a handle to the value (its object id) rather than the value.
    readonly byReference?: boolean;
}

export const evaluateIn = async <T>(session: CdpSession, expression: string, options: EvaluateOptions = {}): Promise<Evaluated<T>["result"]> => {
    const result = await session.send<Evaluated<T>>(
        "Runtime.evaluate",
        { expression, returnByValue: options.byReference !== true, awaitPromise: true, userGesture: options.userGesture === true },
        options.timeoutMs,
    );
    if (result.exceptionDetails !== undefined) {
        throw new BrowserError(thrownText(result.exceptionDetails));
    }
    return result.result;
};

export class Tab {
    readonly reach: Reach;
    #session: CdpSession | undefined;
    #targetId: string | undefined;
    // The console of the tab the session is attached to; a new session (another tab, a reconnect) starts a new one, and
    // Chrome's replay on Runtime.enable refills it with what that page logged before.
    #console = new ConsoleLog();
    // The dialog and file chooser the attached tab is waiting on (watch.ts), new with every session as the console is.
    #watch = new PageWatch();

    constructor(options: BrowserOptions) {
        this.reach = options.reach ?? chromium(options.endpoint);
    }

    get watch(): PageWatch {
        return this.#watch;
    }

    get targetId(): string | undefined {
        return this.#targetId;
    }

    // Found again whenever they are needed without a session: the browser may have been restarted on another port since,
    // and whatever else answers on some port is never driven (launch.ts).
    async targets(): Promise<readonly CdpTarget[]> {
        const targets = await this.reach.targets();
        if (targets === undefined) {
            throw new BrowserError(NO_BROWSER, OPEN_FIRST);
        }
        return targets;
    }

    // The tab these calls act on, or would; undefined where none is open.
    async current(): Promise<CdpTarget | undefined> {
        const targets = (await this.reach.targets()) ?? [];
        return this.#targetId === undefined ? targets[0] : targets.find((target) => target.id === this.#targetId);
    }

    async connect(preferred: string | undefined = this.#targetId): Promise<CdpSession> {
        if (this.#session !== undefined && (preferred === undefined || preferred === this.#targetId)) {
            return this.#session;
        }
        const targets = await this.targets();
        const target = preferred === undefined ? targets[0] : targets.find((candidate) => candidate.id === preferred);
        if (target === undefined) {
            throw new BrowserError(preferred === undefined ? "The browser has no open page." : `There is no tab "${preferred}" any more.`);
        }
        this.#session?.close();
        const log = new ConsoleLog();
        const heard = new PageWatch();
        const session = await this.reach.attach(
            target,
            (method, params) => {
                log.take(method, params);
                heard.take(method, params);
            },
            () => {
                if (this.#watch === heard) {
                    this.#session = undefined;
                }
            },
        );
        this.#session = session;
        this.#console = log;
        this.#watch = heard;
        this.#targetId = target.id;
        if (session.among === undefined) {
            // without these the console stays empty and a dialog goes unheard, which browser_console and a hanging call then say; every other action still works
            await Promise.all([session.send("Runtime.enable"), session.send("Log.enable"), session.send("Page.enable")]).catch(() => undefined);
        }
        return session;
    }

    // In a person's own browser the console is read as it is asked for and let go of again: the browser says over what it
    // kept, each time, in the answer to these.
    async console(): Promise<ConsoleRead> {
        const session = await this.connect();
        if (session.among === undefined) {
            return this.#console.read();
        }
        this.#console.clear();
        await session.send("Console.enable");
        await session.send("Log.enable");
        const read = this.#console.read();
        await Promise.all([session.send("Console.disable"), session.send("Log.disable")]);
        return read;
    }

    // A tab just opened becomes the one acted on, attached afresh.
    async switchTo(targetId: string): Promise<CdpSession> {
        this.release();
        this.#targetId = targetId;
        return await this.connect(targetId);
    }

    release(): void {
        this.#session?.close();
        this.#session = undefined;
        this.#targetId = undefined;
    }

    // The attached tab, refused while a dialog holds it.
    async page(): Promise<CdpSession> {
        const live = await this.connect();
        const dialog = this.#watch.dialog;
        if (dialog !== undefined) {
            throw new DialogOpenError(dialog);
        }
        return live;
    }

    // A call into the page, given up on when a dialog opens before it answers; the call itself is left to finish whenever
    // the dialog is answered, its outcome unread.
    async raced<T>(call: Promise<T>): Promise<T | typeof DIALOG> {
        // a call that lost the race to a dialog fails or answers after nobody is listening
        call.catch(() => undefined);
        // One already open holds the call until it is answered, so nothing is waited for.
        if (this.#watch.dialog !== undefined) {
            return DIALOG;
        }
        const opened = this.#watch.next((method) => method === "Page.javascriptDialogOpening");
        try {
            return await Promise.race([call, opened.promise.then((): typeof DIALOG => DIALOG)]);
        } finally {
            opened.cancel();
        }
    }

    // A call whose answer the caller reads: a dialog opening instead is a failure, said as one.
    async answered<T>(call: Promise<T>): Promise<T> {
        const answer = await this.raced(call);
        if (answer === DIALOG) {
            throw new DialogOpenError(this.#watch.dialog ?? { type: "alert", message: "", defaultPrompt: "" });
        }
        return answer;
    }

    async ask<T>(expression: string, evaluate: EvaluateOptions = {}): Promise<T> {
        // SAFETY: each script this package runs answers the shape its caller names.
        return (await this.answered(evaluateIn<T>(await this.page(), expression, evaluate)))?.value as T;
    }

    // An action's script: a dialog it opens is what it did, read afterwards through the watch.
    async act(expression: string, evaluate: EvaluateOptions = {}): Promise<void> {
        await this.raced(evaluateIn(await this.page(), expression, evaluate));
    }

    // What settle.ts runs its waits through.
    readonly inPage: RunInPage = async (script) => {
        const answer = await this.raced(evaluateIn<PageAnswer>(await this.connect(), script));
        return answer === DIALOG ? DIALOG_HELD : answer?.value;
    };

    // A click or a key may open a file input's chooser; for its length it is intercepted and kept for setFiles, rather
    // than shown on the owner's screen with nobody there to answer it. Outside actions a person using this window gets
    // the browser's own chooser.
    async interceptChoosers(enabled: boolean): Promise<void> {
        const session = this.#session;
        if (session !== undefined) {
            // a browser without interception shows its own chooser, which the action's answer then lacks
            await this.raced(session.send("Page.setInterceptFileChooserDialog", { enabled }).catch(() => undefined));
        }
    }

    async snapshot(): Promise<PageState> {
        return toPageState((await this.ask<RawSnapshot>(`(${collectPage})()`)) ?? {});
    }
}
