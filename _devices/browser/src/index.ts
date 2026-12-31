import { sleep } from "@intentic/base/async";
import { clickScript, describeScript, fileInputScript, fillScript, type HoverPoint, hoverPointScript, type Selected, selectScript, type TextWait, textWaitScript } from "./actions.js";
import type { CdpSession } from "./cdp.js";
import { framesScript } from "./frames.js";
import { KEY_NAMES_HINT, keyPress } from "./keys.js";
import { captureScreenshot, evaluateWithin, measureFrames } from "./measure.js";
import type { PageState } from "./page.js";
import { DIALOG_HELD, type PageAnswer, settleAfterAction, settleAfterOpen } from "./settle.js";
import { type BrowserOptions, DIALOG, evaluateIn, Tab } from "./tab.js";
import { type Browser, BrowserError, DialogOpenError } from "./types.js";
import { mainFrameNavigated } from "./watch.js";

export { browserCandidates, ensureBrowser, ownEndpoint, profileDir } from "./launch.js";
export { renderPage, refIndex, toPageState, type RawSnapshot, type PageElement, type PageState } from "./page.js";
export { BrowserError, BrowserTimeoutError, DialogOpenError, type Browser, type PageShot } from "./types.js";
export { CONSOLE_CAP, consoleEntryOf, type ConsoleEntry, type ConsoleLevel, type ConsoleRead } from "./console.js";
export { frameStats, STALL_MS, type FramesOptions, type FrameStats, type GpuInfo, type RawFrames } from "./frames.js";
export { keyPress, KEY_NAMES_HINT, type KeyPress } from "./keys.js";
export { intenticBrowser, type AskedDeed, type IntenticBrowser, type IntenticShell, type PersonAsked } from "./intentic-browser.js";
export type { BrowserOptions } from "./tab.js";
export type { HoverPoint, TextWait } from "./actions.js";
export type { DialogType, FileChooser, PageDialog } from "./watch.js";

// Browser as one object a caller holds, over one tab and its session (tab.ts). Actions go through the page (real
// click/focus+input events), not synthesized mouse coordinates, since only that survives scrolling between snapshot and
// click. Hover is the one pointer event: CSS :hover answers only to the browser's own mouse, so it moves that mouse to
// the element's centre. Keys go through CDP too: a page won't believe a synthetic KeyboardEvent it didn't get from the
// browser.

// The most of a page's text `text()` answers with; beyond it the answer says how much it left out.
const MAX_TEXT = 20_000;
// How long a navigation (navigate, back) is given to commit before the page is read as it stands.
const NAVIGATE_MS = 30_000;
// What a text wait's call is allowed past its own deadline before the browser is given up on.
const WAIT_MARGIN_MS = 5_000;
// Between tries of a text wait whose document went away mid-wait (a navigation).
const WAIT_RETRY_MS = 100;

// Until the main frame has committed what `start` set off, then until its document has parsed.
const navigation = async (tab: Tab, live: CdpSession, start: () => Promise<void>): Promise<void> => {
    const committed = tab.watch.next(mainFrameNavigated, NAVIGATE_MS);
    try {
        await start();
        if ((await tab.raced(committed.promise)) === DIALOG) {
            return;
        }
    } finally {
        committed.cancel();
    }
    await settleAfterOpen(async (script) => {
        const answer = await tab.raced(evaluateIn<PageAnswer>(live, script));
        return answer === DIALOG ? DIALOG_HELD : answer?.value;
    }, undefined);
};

// Opening, moving through history, reading, and switching tabs.
const pages = (tab: Tab): Pick<Browser, "open" | "navigate" | "back" | "snapshot" | "text" | "current" | "tabs" | "selectTab"> => {
    const open = async (url?: string): Promise<PageState> => {
        // Fresh tab rather than navigating what's in front: the agent's page and the user's page must differ.
        const opened = await tab.reach.open(url);
        if (opened !== undefined) {
            await tab.switchTo(opened);
            await settleAfterOpen(tab.inPage, url);
        }
        return await tab.snapshot();
    };
    return {
        open,
        navigate: async (url) => {
            const current = await tab.current();
            if (current === undefined || current.theirs === true) {
                await open(url);
                return;
            }
            const live = await tab.page();
            await navigation(tab, live, async () => {
                const answer = await tab.raced(live.send<{ errorText?: string }>("Page.navigate", { url }, NAVIGATE_MS));
                if (answer !== DIALOG && answer.errorText !== undefined && answer.errorText !== "") {
                    throw new BrowserError(`The browser could not load ${url}: ${answer.errorText}.`);
                }
            });
        },
        back: async () => {
            const live = await tab.page();
            const history = await live.send<{ currentIndex: number; entries: readonly { readonly id: number }[] }>("Page.getNavigationHistory");
            const previous = history.entries[history.currentIndex - 1];
            if (previous === undefined) {
                return false;
            }
            await navigation(tab, live, async () => {
                await tab.raced(live.send("Page.navigateToHistoryEntry", { entryId: previous.id }));
            });
            return true;
        },
        snapshot: async () => await tab.snapshot(),
        text: async () => {
            const body = ((await tab.ask<string>("document.body ? document.body.innerText : ''")) ?? "").replace(/\n{3,}/g, "\n\n");
            // A page's innerText can be enormous; what a caller wants is the readable part, not a novel, and told so.
            return body.length <= MAX_TEXT ? body : `${body.slice(0, MAX_TEXT)}\n\n(Cut here: the page's text goes on for ${body.length - MAX_TEXT} more characters.)`;
        },
        current: async () => {
            const target = await tab.current();
            return target === undefined ? undefined : { id: target.id, url: target.url, chosen: tab.targetId !== undefined };
        },
        tabs: async () =>
            (await tab.targets()).map((target) => ({
                id: target.id,
                title: target.title,
                url: target.url,
                active: target.id === tab.targetId,
                ...(target.theirs === undefined ? {} : { theirs: target.theirs }),
            })),
        selectTab: async (id) => {
            const live = await tab.connect(id);
            if (live.among === undefined) {
                // Bring it to the front too: the user watching should see what the agent is working on. Their own browser is
                // left as they have it for as long as a page is only read.
                // a tab the browser will not raise is still the one acted on
                await live.send("Page.bringToFront").catch(() => undefined);
            }
            return await tab.snapshot();
        },
    };
};

const press = async (tab: Tab, combo: string): Promise<void> => {
    const key = keyPress(combo);
    if (key === undefined) {
        throw new BrowserError(`"${combo}" is not a key this browser knows how to press. Press ${KEY_NAMES_HINT}.`);
    }
    const live = await tab.page();
    await tab.interceptChoosers(true);
    const which = { modifiers: key.modifiers, key: key.key, code: key.code, windowsVirtualKeyCode: key.keyCode };
    // A key that types is sent with its text, which is what fires keypress and inserts it (and has Enter submit).
    const down = key.text === "" ? { type: "rawKeyDown", ...which } : { type: "keyDown", ...which, text: key.text, unmodifiedText: key.text };
    if ((await tab.raced(live.send("Input.dispatchKeyEvent", down))) !== DIALOG) {
        await tab.raced(live.send("Input.dispatchKeyEvent", { type: "keyUp", ...which }));
    }
};

const setFiles = async (tab: Tab, target: string | undefined, paths: readonly string[]): Promise<void> => {
    const live = await tab.page();
    if (target !== undefined) {
        const input = await tab.answered(evaluateIn(live, fileInputScript(target, paths.length), { byReference: true }));
        if (input?.objectId === undefined) {
            throw new BrowserError(`The page did not hand over ${target}.`);
        }
        await live.send("DOM.setFileInputFiles", { files: [...paths], objectId: input.objectId });
        // the handle is let go to spare the page's memory; one that stays is collected with the document
        await live.send("Runtime.releaseObject", { objectId: input.objectId }).catch(() => undefined);
        return;
    }
    const chooser = tab.watch.chooser;
    if (chooser === undefined) {
        throw new BrowserError("No file chooser is open on this page.");
    }
    if (!chooser.multiple && paths.length > 1) {
        throw new BrowserError(`The page asked for one file, not ${paths.length}.`);
    }
    await live.send("DOM.setFileInputFiles", { files: [...paths], backendNodeId: chooser.backendNodeId });
    tab.watch.takeChooser();
};

const waitForText = async (tab: Tab, text: string | undefined, textGone: string | undefined, timeoutMs: number): Promise<TextWait & { readonly waitedMs: number }> => {
    const started = Date.now();
    const deadline = started + timeoutMs;
    // allow(product-polling): the retry after the document went away mid-wait (a navigation), WAIT_RETRY_MS apart, bounded by the caller's timeout
    for (;;) {
        const remaining = Math.max(0, deadline - Date.now());
        try {
            const found = await tab.ask<TextWait>(textWaitScript(text, textGone, remaining), { timeoutMs: remaining + WAIT_MARGIN_MS });
            return { ...found, waitedMs: Date.now() - started };
        } catch (error) {
            if (error instanceof DialogOpenError || Date.now() >= deadline) {
                throw error;
            }
            // The document went away mid-wait (a navigation): its successor is asked, once it exists.
            await sleep(Math.min(WAIT_RETRY_MS, Math.max(0, deadline - Date.now())));
        }
    }
};

// Acting on one element, on a key, on a dialog or a file chooser the page is waiting on.
const actions = (tab: Tab): Pick<Browser, "describe" | "click" | "fill" | "press" | "hover" | "selectOption" | "setFiles" | "cancelFileChooser" | "waitForText" | "handleDialog" | "settleAfterAction"> => ({
    describe: async (target) => await tab.ask(describeScript(target)),
    click: async (target) => {
        await tab.page();
        await tab.interceptChoosers(true);
        // With a user gesture, as a person's click has: a page opens a file chooser or a popup only from one.
        await tab.act(clickScript(target), { userGesture: true });
    },
    fill: async (target, text, submit) => {
        const note = await tab.raced(evaluateIn<string>(await tab.page(), fillScript(target, text, submit === true)));
        return note === DIALOG ? undefined : note?.value;
    },
    press: async (combo) => await press(tab, combo),
    hover: async (target) => {
        const point = await tab.ask<HoverPoint>(hoverPointScript(target));
        await tab.raced((await tab.page()).send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y, button: "none", buttons: 0 }));
        return point;
    },
    selectOption: async (target, values) => (await tab.ask<Selected>(selectScript(target, values))).picked,
    setFiles: async (target, paths) => await setFiles(tab, target, paths),
    cancelFileChooser: () => tab.watch.takeChooser() !== undefined,
    waitForText: async (text, textGone, timeoutMs) => await waitForText(tab, text, textGone, timeoutMs),
    handleDialog: async (accept, promptText) => {
        const live = await tab.connect();
        const dialog = tab.watch.dialog;
        if (dialog === undefined) {
            throw new BrowserError("No dialog is open on this page.");
        }
        await live.send("Page.handleJavaScriptDialog", promptText === undefined ? { accept } : { accept, promptText });
        tab.watch.dialogAnswered();
        return dialog;
    },
    settleAfterAction: async () => {
        try {
            if (tab.watch.dialog === undefined) {
                await settleAfterAction(tab.inPage);
            }
        } finally {
            await tab.interceptChoosers(false);
        }
    },
});

// What the page looks like, logs and costs to draw (measure.ts).
const measuring = (tab: Tab): Pick<Browser, "screenshot" | "console" | "evaluate" | "frames"> => ({
    screenshot: async (selector) => await tab.answered(captureScreenshot(await tab.page(), selector)),
    console: async () => await tab.console(),
    evaluate: async (expression, timeoutMs) => {
        const live = await tab.page();
        return await tab.answered(evaluateWithin(live.among ?? live, expression, timeoutMs));
    },
    frames: async (frameOptions) => {
        const live = await tab.page();
        // A background tab gets no animation frames at all: the one being measured has to be the one in front.
        // a browser that will not bring it forward is measured as it stands, and the answer says it is hidden
        await live.send("Page.bringToFront").catch(() => undefined);
        return await tab.answered(measureFrames(frameOptions.until === undefined ? live : (live.among ?? live), framesScript(frameOptions), frameOptions));
    },
});

export const browser = (options: BrowserOptions = {}): Browser => {
    const tab = new Tab(options);
    return {
        ...pages(tab),
        ...actions(tab),
        ...measuring(tab),
        dialog: () => tab.watch.dialog,
        fileChooser: () => tab.watch.chooser,
        disconnect: async () => tab.release(),
    };
};
