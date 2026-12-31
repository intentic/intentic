import { type Browser, DialogOpenError, type FileChooser, type FramesOptions, type PageDialog, type PageState, type RawFrames, type TextWait } from "@intentic/browser";

// A browser for the tests of the tools that drive one: it says what was asked of its page, and answers as it is staged.

const page = (overrides: Partial<PageState> = {}): PageState => ({
    url: "https://example.com/",
    title: "Example",
    elements: [{ ref: "e0", role: "button", name: "Send" }],
    ...overrides,
});

export const rawFrames = (overrides: Partial<RawFrames> = {}): RawFrames => ({
    intervals: [16, 16, 17, 16, 50],
    ready: true,
    waitedMs: 0,
    stalled: false,
    visibility: "visible",
    focused: true,
    devicePixelRatio: 1.5,
    viewport: [1280, 720],
    gpu: {
        webgpu: { found: true, vendor: "nvidia", architecture: "lovelace", device: "", description: "", fallback: false },
        webgl: { found: true, vendor: "Google Inc. (NVIDIA)", renderer: "ANGLE (NVIDIA, NVIDIA GeForce RTX 4070)" },
    },
    ...overrides,
});

// What the fake page is waiting on, and what a text wait finds; a test stages them.
export interface Staged {
    frames?: RawFrames;
    dialog?: PageDialog;
    chooser?: FileChooser;
    found?: TextWait;
    covered?: string;
    // A dialog the next click opens, as a page's confirm() would.
    clickOpens?: PageDialog;
    // What acting on anything here is about, looked at again each time.
    about?: () => { readonly name: string; readonly sensitive: boolean };
    // The tab nobody chose yet.
    unchosen?: true;
}

export const fakeBrowser = (seen: Staged = {}) => {
    const calls: string[] = [];
    const framesAsked: FramesOptions[] = [];
    let current = page();
    let dialog = seen.dialog;
    let chooser = seen.chooser;
    // The fake page refuses to be read while a dialog holds it, as the driver does.
    const held = (): void => {
        if (dialog !== undefined) {
            throw new DialogOpenError(dialog);
        }
    };
    const web: Browser = {
        open: async (url) => {
            calls.push(`open ${url ?? ""}`);
            current = page({ url: url ?? current.url });
            return current;
        },
        navigate: async (url) => {
            calls.push(`navigate ${url}`);
            current = page({ url });
        },
        back: async () => {
            calls.push("back");
            return true;
        },
        snapshot: async () => {
            held();
            return current;
        },
        describe: async (target) => seen.about?.() ?? { name: target, sensitive: false },
        current: async () => ({ id: "T1", url: current.url, chosen: seen.unchosen !== true }),
        click: async (target) => {
            calls.push(`click ${target}`);
            dialog = seen.clickOpens ?? dialog;
        },
        fill: async (target, text, submit) => void calls.push(`fill ${target} ${text}${submit === true ? " submit" : ""}`),
        press: async (combo) => void calls.push(`press ${combo}`),
        hover: async (target) => {
            calls.push(`hover ${target}`);
            return { x: 10, y: 20, covered: seen.covered };
        },
        selectOption: async (target, values) => {
            calls.push(`select ${target} ${values.join(",")}`);
            return values.map((value) => value.toUpperCase());
        },
        setFiles: async (target, paths) => {
            calls.push(`files ${target ?? "chooser"} ${paths.join(",")}`);
            chooser = undefined;
        },
        cancelFileChooser: () => {
            const had = chooser !== undefined;
            chooser = undefined;
            return had;
        },
        waitForText: async (text, textGone, timeoutMs) => {
            calls.push(`wait ${text ?? "-"} ${textGone ?? "-"} ${timeoutMs}`);
            return { ...(seen.found ?? { met: true, textShown: text === undefined ? null : true, textGoneShown: textGone === undefined ? null : false }), waitedMs: 1200 };
        },
        dialog: () => dialog,
        fileChooser: () => chooser,
        handleDialog: async (accept, promptText) => {
            const answered = dialog;
            if (answered === undefined) {
                throw new Error("no dialog");
            }
            calls.push(`dialog ${accept ? "accept" : "dismiss"}${promptText === undefined ? "" : ` ${promptText}`}`);
            dialog = undefined;
            return answered;
        },
        text: async () => "The readable text of the page.",
        screenshot: async (selector) => {
            calls.push(`screenshot ${selector ?? "page"}`);
            return { png: Buffer.from("png"), width: 1429, height: 804, what: selector === undefined ? "the visible page" : "canvas#game", cssWidth: 1920, cssHeight: 1080, devicePixelRatio: 1.5 };
        },
        console: async () => ({ entries: [], dropped: 0 }),
        evaluate: async (expression, timeoutMs) => {
            calls.push(`evaluate ${expression} ${timeoutMs}`);
            return "true";
        },
        frames: async (options) => {
            framesAsked.push(options);
            return seen.frames ?? rawFrames();
        },
        tabs: async () => [
            { id: "T1", title: "Example", url: "https://example.com/", active: true },
            { id: "T2", title: "Docs", url: "https://docs.example.com/", active: false },
        ],
        selectTab: async (id) => {
            calls.push(`select ${id}`);
            return current;
        },
        settleAfterAction: async () => void calls.push("settle"),
        disconnect: async () => void calls.push("disconnect"),
    };
    return { web, calls, framesAsked };
};
