import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, type ConsoleEntry, DialogOpenError, type FileChooser, type FramesOptions, type PageDialog, type PageState, type RawFrames, type TextWait } from "@intentic/browser";
import { homeDir } from "@intentic/local-agent";
import { ScopeError } from "../../policy.js";
import {
    answerDialog,
    clickElement,
    dialogAware,
    evaluateInPage,
    fillElement,
    goBack,
    hoverElement,
    listTabs,
    measurePageFrames,
    navigatePage,
    openPage,
    pressKey,
    readConsole,
    readPage,
    screenshotPage,
    selectOptions,
    snapshotPage,
    uploadFiles,
    waitForPage,
} from "./browser.js";
import { browserTools } from "./tools.js";
import { grantWith } from "../../device-testing.js";

// Browser control at the layer that decides what is allowed and what comes back. Same scope split as the other
// tools: reading is `screen`, clicking/typing is `control`, opening is `shell`. Every action answers with the
// page after it, so a sequence of calls is one step each.

const page = (overrides: Partial<PageState> = {}): PageState => ({
    url: "https://example.com/",
    title: "Example",
    elements: [{ ref: "e0", role: "button", name: "Send" }],
    ...overrides,
});

const entry = (overrides: Partial<ConsoleEntry> = {}): ConsoleEntry => ({
    at: Date.UTC(2026, 10, 3, 12, 0, 1, 250),
    level: "log",
    source: "console",
    text: "frame",
    where: undefined,
    ...overrides,
});

const ANGLE = "ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Laptop GPU Direct3D11 vs_5_0 ps_5_0, D3D11)";

const rawFrames = (overrides: Partial<RawFrames> = {}): RawFrames => ({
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
        webgl: { found: true, vendor: "Google Inc. (NVIDIA)", renderer: ANGLE },
    },
    ...overrides,
});

// What the fake page is waiting on, and what a text wait finds; a test stages them.
interface Staged {
    console?: readonly ConsoleEntry[];
    frames?: RawFrames;
    dialog?: PageDialog;
    chooser?: FileChooser;
    history?: boolean;
    found?: TextWait;
    covered?: string;
    // A dialog the next click opens, as a page's confirm() would.
    clickOpens?: PageDialog;
}

const fakeBrowser = (seen: Staged = {}) => {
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
            return seen.history === true;
        },
        snapshot: async () => {
            held();
            return current;
        },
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
        console: async () => ({ entries: seen.console ?? [], dropped: 0 }),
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

test("opening a page may start a browser, so it rides the shell grant", async () => {
    const { web, calls } = fakeBrowser();
    await expect(openPage(web, "example.com", grantWith("agent", { shell: "off" }))).rejects.toThrow(/Run commands/);
    expect(calls).toEqual([]);
    await openPage(web, "example.com", grantWith("agent"));
    // A bare host is what people type; refusing over a missing scheme would be pedantry rather than safety.
    expect(calls).toEqual(["open https://example.com"]);
});

test("a URL that already has a scheme is left alone", async () => {
    const { web, calls } = fakeBrowser();
    await openPage(web, "http://localhost:3000/admin", grantWith("agent"));
    expect(calls).toEqual(["open http://localhost:3000/admin"]);
});

test("reading a page is looking, so it needs the screen grant", async () => {
    const { web } = fakeBrowser();
    await expect(snapshotPage(web, grantWith("agent", { screen: "off" }))).rejects.toThrow(ScopeError);
    await expect(readPage(web, grantWith("agent", { screen: "off" }))).rejects.toThrow(ScopeError);
    expect(await readPage(web, grantWith("agent"))).toContain("readable text");
});

test("acting on a page needs the control grant, not the screen one", async () => {
    const { web, calls } = fakeBrowser();
    await expect(clickElement(web, "e0", grantWith("agent", { control: "off" }))).rejects.toThrow(/mouse and keyboard/);
    expect(calls).toEqual([]);
    await clickElement(web, "e0", grantWith("agent", { screen: "off" }));
    expect(calls).toEqual(["click e0", "settle"]);
});

// The page after a click is a different page. Answering with it stops the agent either forgetting to look or
// spending a round trip finding out what its own action did.
test("every action answers with the page as it stands afterwards", async () => {
    const { web } = fakeBrowser();
    const clicked = await clickElement(web, "e0", grantWith("agent"));
    expect(clicked).toContain("Clicked e0");
    expect(clicked).toContain("Page: Example");
    expect(clicked).toContain("[e0] button");
});

// A password typed into a login form is a password; it is counted, never echoed back into the transcript.
test("filling reports a length, never the text", async () => {
    const { web } = fakeBrowser();
    const said = await fillElement(web, "e0", "hunter2", false, grantWith("agent"));
    expect(said).toContain("7 characters");
    expect(said).not.toContain("hunter2");
});

test("submitting is stated, because it is the step that sends the form", async () => {
    const { web, calls } = fakeBrowser();
    const said = await fillElement(web, "e0", "invoice", true, grantWith("agent"));
    expect(calls).toEqual(["fill e0 invoice submit", "settle"]);
    expect(said).toContain("and submitted");
});

test("acting without a reference says where references come from", async () => {
    const { web } = fakeBrowser();
    await expect(clickElement(web, "", grantWith("agent"))).rejects.toThrow(/take a snapshot/);
    await expect(fillElement(web, "", "text", false, grantWith("agent"))).rejects.toThrow(/\[e…\]/);
});

test("the tab list marks the one the tools are acting on", async () => {
    const { web } = fakeBrowser();
    const listed = await listTabs(web, grantWith("agent"));
    expect(listed).toContain("[T1] Example");
    expect(listed).toContain("[T2] Docs");
    expect(
        listed
            .split("\n")
            .find((line) => line.includes("[T1]"))
            ?.startsWith("*"),
    ).toBe(true);
});

// A picture of the agent's own tab is looking, like a snapshot; it is not a capture of the owner's desktop.
test("a page screenshot needs the screen grant and says what it shows and how it was shrunk", async () => {
    const { web, calls } = fakeBrowser();
    await expect(screenshotPage(web, "canvas", grantWith("agent", { screen: "off" }))).rejects.toThrow(ScopeError);
    expect(calls).toEqual([]);
    const shot = await screenshotPage(web, "canvas", grantWith("agent", { control: "off", shell: "off" }));
    expect(calls).toEqual(["screenshot canvas"]);
    expect(shot.said).toContain("canvas#game: 1429×804 pixels of 1920×1080 CSS pixels at devicePixelRatio 1.5, shrunk to fit");
    expect(shot.png.toString()).toBe("png");
    await screenshotPage(web, "", grantWith("agent"));
    expect(calls.at(-1)).toBe("screenshot page");
});

test("the console reads oldest first in UTC, counts errors, and can be narrowed to what went wrong", async () => {
    const { web } = fakeBrowser({
        console: [
            entry(),
            entry({ level: "error", source: "exception", text: "Uncaught RuntimeError: unreachable", where: "http://localhost:8080/game.js:1" }),
            entry({ level: "warning", source: "rendering", text: "WebGPU: device lost" }),
        ],
    });
    await expect(readConsole(web, 100, false, grantWith("agent", { screen: "off" }))).rejects.toThrow(ScopeError);
    const all = await readConsole(web, 100, false, grantWith("agent"));
    expect(all.split("\n")).toEqual([
        "3 console messages since these tools attached to this tab (1 error, 1 warning); all below, oldest first, times in UTC.",
        "12:00:01.250 log     frame",
        "12:00:01.250 error   [exception] Uncaught RuntimeError: unreachable  (http://localhost:8080/game.js:1)",
        "12:00:01.250 warning [rendering] WebGPU: device lost",
    ]);
    const bad = await readConsole(web, 1, true, grantWith("agent"));
    expect(bad.split("\n")).toEqual([
        "3 console messages since these tools attached to this tab (1 error, 1 warning); the newest 1 errors and warnings below, oldest first, times in UTC.",
        "12:00:01.250 warning [rendering] WebGPU: device lost",
    ]);
});

test("an empty console, or one with nothing wrong, says so in words", async () => {
    expect(await readConsole(fakeBrowser().web, 100, false, grantWith("agent"))).toBe("The page's console is empty since these tools attached to this tab.");
    expect(await readConsole(fakeBrowser({ console: [entry()] }).web, 100, true, grantWith("agent"))).toBe(
        "No errors or warnings among the 1 console messages since these tools attached to this tab.",
    );
});

// A script in the page can click, submit and send as the signed-in owner would: it is control, not looking.
test("running a script in the page needs the control grant", async () => {
    const { web, calls } = fakeBrowser();
    await expect(evaluateInPage(web, "document.title", 5000, grantWith("agent", { control: "off" }))).rejects.toThrow(/mouse and keyboard/);
    await expect(evaluateInPage(web, " ", 5000, grantWith("agent"))).rejects.toThrow(/"expression" is required/);
    expect(calls).toEqual([]);
    expect(await evaluateInPage(web, "window.game.ready", 5000, grantWith("agent", { screen: "off" }))).toBe("true");
    expect(calls).toEqual(["evaluate window.game.ready 5000"]);
});

test("frame timing answers the percentiles and names the GPU that drew them", async () => {
    const { web, framesAsked } = fakeBrowser();
    const said = await measurePageFrames(web, { count: 5, until: undefined, waitMs: 30_000 }, grantWith("agent", { control: "off" }));
    expect(framesAsked).toEqual([{ count: 5, until: undefined, waitMs: 30_000, measureMs: 60_000 }]);
    expect(said.split("\n")).toEqual([
        "5 frames: median 16 ms (63 fps) · p95 50 ms (20 fps) · worst 50 ms (20 fps) · mean 43.5 fps · 1 hitch (frames over twice the median)",
        "Drawn by (the page's own adapter request may differ if it asks for another powerPreference):",
        "  WebGPU adapter: nvidia · lovelace",
        `  WebGL renderer: ${ANGLE} (Google Inc. (NVIDIA))`,
        "Tab visible and focused; viewport 1280×720 CSS pixels at devicePixelRatio 1.5.",
    ]);
});

// The condition is the agent's own expression, run in the page: the same grant as browser_evaluate.
test("waiting on a condition before measuring also needs the control grant", async () => {
    const { web, framesAsked } = fakeBrowser();
    await expect(measurePageFrames(web, { count: 5, until: "game.ready", waitMs: 1000 }, grantWith("agent", { control: "off" }))).rejects.toThrow(/mouse and keyboard/);
    await expect(measurePageFrames(web, { count: 5, until: undefined, waitMs: 1000 }, grantWith("agent", { screen: "off" }))).rejects.toThrow(ScopeError);
    expect(framesAsked).toEqual([]);
});

test("software rendering, a hidden tab and a condition that never came true are each said plainly", async () => {
    const { web } = fakeBrowser({
        frames: rawFrames({
            intervals: [],
            ready: false,
            waitedMs: 30_000,
            untilError: "ReferenceError: game is not defined",
            stalled: true,
            visibility: "hidden",
            focused: false,
            gpu: {
                webgpu: { found: false, why: "requestAdapter() answered null: no usable GPU adapter" },
                webgl: { found: true, vendor: "Google Inc. (Google)", renderer: "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)" },
            },
        }),
    });
    const said = await measurePageFrames(web, { count: 5, until: "game.ready", waitMs: 30_000 }, grantWith("agent"));
    expect(said).toContain("No frames were timed.");
    expect(said).toContain("`until` was still not true after 30.0 s, so nothing was measured. It last threw: ReferenceError: game is not defined");
    expect(said).toContain("No animation frame came for 5 s: the tab is hidden");
    expect(said).toContain("WebGPU adapter: requestAdapter() answered null: no usable GPU adapter");
    expect(said).toContain("← software rendering, not the GPU");
    expect(said).toContain("Tab hidden; viewport");
});

// THE ACTIONS THE SANDBOX'S BROWSER TOOLS ALSO HAVE (2026-11-30), under the same names and parameters there. Each is held
// to the same switches as the rest (moving through a page or acting on it is `control`, waiting on it is `screen`,
// navigating may start a browser so it is `shell`), and each answers with the page afterwards.

const CONFIRM: PageDialog = { type: "confirm", message: "Delete 3 files?", defaultPrompt: "" };

test("navigating may start a browser, so it rides the shell grant, and answers with the page it went to", async () => {
    const { web, calls } = fakeBrowser();
    await expect(navigatePage(web, "example.com/docs", grantWith("agent", { shell: "off" }))).rejects.toThrow(/Run commands/);
    expect(calls).toEqual([]);
    const said = await navigatePage(web, "example.com/docs", grantWith("agent", { control: "off" }));
    expect(calls).toEqual(["navigate https://example.com/docs", "settle"]);
    expect(said).toContain("Went to https://example.com/docs.");
    expect(said).toContain("Page: Example\nhttps://example.com/docs");
});

test("going back acts on the page, and a tab with no earlier page says so instead of pretending", async () => {
    await expect(goBack(fakeBrowser({ history: true }).web, grantWith("agent", { control: "off" }))).rejects.toThrow(/mouse and keyboard/);
    const moved = fakeBrowser({ history: true });
    expect(await goBack(moved.web, grantWith("agent"))).toContain("Went back.\n\nPage: Example");
    expect(moved.calls).toEqual(["back", "settle"]);
    expect(await goBack(fakeBrowser({ history: false }).web, grantWith("agent"))).toContain("There is no earlier page in this tab's history.");
});

test("hovering is input like a click, and says when something else covers the element", async () => {
    const { web, calls } = fakeBrowser();
    await expect(hoverElement(web, "e0", grantWith("agent", { control: "off" }))).rejects.toThrow(/mouse and keyboard/);
    expect(calls).toEqual([]);
    expect(await hoverElement(web, "e0", grantWith("agent", { screen: "off" }), "the Account menu")).toContain("Hovered over e0 (the Account menu).");
    expect(calls).toEqual(["hover e0", "settle"]);
    const covered = await hoverElement(fakeBrowser({ covered: "div.cookie-banner" }).web, "#menu", grantWith("agent"));
    expect(covered).toContain("Something else is on top of it there (div.cookie-banner), and the hover went to that.");
});

test("selecting answers with what the dropdown shows for each option, and an empty list clears it", async () => {
    const { web, calls } = fakeBrowser();
    await expect(selectOptions(web, "e0", ["de"], grantWith("agent", { control: "off" }))).rejects.toThrow(/mouse and keyboard/);
    expect(await selectOptions(web, "e0", ["de", "fr"], grantWith("agent"))).toContain('Selected "DE", "FR" in e0.');
    expect(calls).toEqual(["select e0 de,fr", "settle"]);
    expect(await selectOptions(web, "#country", [], grantWith("agent"))).toContain("Cleared the selection in #country.");
    await expect(selectOptions(web, " ", ["de"], grantWith("agent"))).rejects.toThrow(/"target" is required/);
});

describe("uploading a file of this computer", () => {
    let folder: string;
    beforeEach(async () => {
        folder = await mkdtemp(join(tmpdir(), "browser-upload-test-"));
        await writeFile(join(folder, "report.pdf"), "12345");
        await mkdir(join(folder, "photos"));
    });
    afterEach(async () => {
        await rm(folder, { recursive: true, force: true });
    });
    const chooser: FileChooser = { backendNodeId: 7, multiple: true };

    test("answers the chooser a click opened with the file where it really is, and says its size", async () => {
        const { web, calls } = fakeBrowser({ chooser });
        const said = await uploadFiles(web, undefined, [join(folder, "report.pdf")], grantWith("agent", { roots: folder }));
        expect(calls).toEqual([`files chooser ${join(folder, "report.pdf")}`, "settle"]);
        expect(said).toContain("Gave the page's file chooser 1 file: report.pdf (5 bytes).");
        expect(web.fileChooser()).toBeUndefined();
    });

    test("can give the files to a file input named as target, without a chooser", async () => {
        const { web, calls } = fakeBrowser();
        expect(await uploadFiles(web, "e4", [join(folder, "report.pdf")], grantWith("agent", { roots: folder }), "the Avatar field")).toContain("Gave e4 (the Avatar field) 1 file");
        expect(calls[0]).toBe(`files e4 ${join(folder, "report.pdf")}`);
    });

    test("needs the control grant, and keeps to the folders this device allows", async () => {
        const { web, calls } = fakeBrowser({ chooser });
        await expect(uploadFiles(web, undefined, [join(folder, "report.pdf")], grantWith("agent", { control: "off", roots: folder }))).rejects.toThrow(/mouse and keyboard/);
        await expect(uploadFiles(web, undefined, ["/etc/hostname"], grantWith("agent", { roots: folder }))).rejects.toThrow(/outside the folders this device allows/);
        await expect(uploadFiles(web, undefined, ["report.pdf"], grantWith("agent", { roots: folder }))).rejects.toThrow(/not a full path/);
        await expect(uploadFiles(web, undefined, [join(folder, "missing.pdf")], grantWith("agent", { roots: folder }))).rejects.toThrow(/There is no file at/);
        await expect(uploadFiles(web, undefined, [join(folder, "photos")], grantWith("agent", { roots: folder }))).rejects.toThrow(/is a folder, not a file/);
        expect(calls).toEqual([]);
    });

    // An SSH key inside the home folder is still kept out, as read_file keeps it out (protected-places.ts).
    test("refuses a file in a place this device keeps its agents out of, even inside the allowed folders", async () => {
        const { web, calls } = fakeBrowser({ chooser });
        await expect(uploadFiles(web, undefined, [join(homeDir(), ".ssh", "id_ed25519")], grantWith("agent"))).rejects.toThrow(/holds SSH keys/);
        expect(calls).toEqual([]);
    });

    test("with no chooser and no target it says how to get one, and with no paths it cancels", async () => {
        await expect(uploadFiles(fakeBrowser().web, undefined, [join(folder, "report.pdf")], grantWith("agent", { roots: folder }))).rejects.toThrow(
            /No file chooser is open on this page. Click the page's upload button first/,
        );
        const waiting = fakeBrowser({ chooser });
        expect(await uploadFiles(waiting.web, undefined, [], grantWith("agent"))).toContain("Cancelled the file chooser: the page got no file.");
        expect(waiting.web.fileChooser()).toBeUndefined();
        expect(await uploadFiles(waiting.web, undefined, [], grantWith("agent"))).toBe("No file chooser was open, so there was nothing to cancel.");
    });
});

test("a click that opens a file chooser says so first, naming the tool that answers it", async () => {
    const said = await clickElement(fakeBrowser({ chooser: { backendNodeId: 3, multiple: false } }).web, "e0", grantWith("agent"));
    expect(said).toContain('Clicked e0.\n\nThe page is asking for a file: browser_file_upload { paths: ["/full/path/to/file"] } gives it');
    expect(said).toContain("Page: Example");
});

test("waiting reads the page: text is waited for up to its time, capped as the sandbox caps it, and a miss is an error", async () => {
    const { web, calls } = fakeBrowser();
    await expect(waitForPage(web, { text: "Saved", textGone: undefined, time: undefined }, grantWith("agent", { screen: "off" }))).rejects.toThrow(ScopeError);
    const saved = await waitForPage(web, { text: "Saved", textGone: "Saving…", time: 120 }, grantWith("agent", { control: "off", shell: "off" }));
    expect(calls).toEqual(["wait Saved Saving… 30000", "settle"]);
    expect(saved.met).toBe(true);
    expect(saved.said).toContain('Waited 1.2 s for "Saved" to appear and "Saving…" to go: it did.');
    expect(saved.said).toContain("Page: Example");
    const missed = await waitForPage(fakeBrowser({ found: { met: false, textShown: false, textGoneShown: null } }).web, { text: "Saved", textGone: undefined, time: 5 }, grantWith("agent"));
    expect(missed).toMatchObject({ met: false });
    expect(missed.said).toContain('Waited 5 s for "Saved" to appear, and it did not happen: "Saved" is not on the page.');
});

test("time alone is a pause, and a wait for nothing is refused", async () => {
    const { web, calls } = fakeBrowser();
    const paused = await waitForPage(web, { text: undefined, textGone: undefined, time: 0.01 }, grantWith("agent"));
    expect(paused.said).toContain("Waited 0.01 s.");
    expect(calls).toEqual(["settle"]);
    await expect(waitForPage(web, { text: undefined, textGone: undefined, time: undefined }, grantWith("agent"))).rejects.toThrow(/Say what to wait for/);
});

test("pressing a key takes the sandbox's key names, Enter when none is given", async () => {
    const { web, calls } = fakeBrowser();
    await expect(pressKey(web, "Control+a", grantWith("agent", { control: "off" }))).rejects.toThrow(/mouse and keyboard/);
    expect(await pressKey(web, "Control+a", grantWith("agent"))).toContain("Pressed Control+a.");
    await pressKey(web, "", grantWith("agent"));
    expect(calls).toEqual(["press Control+a", "settle", "press Enter", "settle"]);
});

// A dialog stops the page: the action that opened it says so with the tool that answers it, and every read until then is
// refused in the same words rather than hanging.
test("a click that opens a dialog answers with the dialog, and reading the page is refused until it is answered", async () => {
    const { web } = fakeBrowser({ clickOpens: CONFIRM });
    const said = await clickElement(web, "e0", grantWith("agent"));
    expect(said).toBe(
        'Clicked e0.\n\nThe page opened a confirm dialog: "Delete 3 files?". It can do nothing until the dialog is answered: browser_handle_dialog { accept: true } for OK, { accept: false } for Cancel.',
    );
    await expect(dialogAware(snapshotPage(web, grantWith("agent")))).rejects.toThrow(
        'A confirm dialog is open on this page ("Delete 3 files?"), and the page can do nothing until it is answered. Answer it with browser_handle_dialog first',
    );
});

test("answering a dialog acts on the page, counts a prompt's answer rather than echoing it, and needs a dialog", async () => {
    const { web, calls } = fakeBrowser({ dialog: CONFIRM });
    await expect(answerDialog(web, true, undefined, grantWith("agent", { control: "off" }))).rejects.toThrow(/mouse and keyboard/);
    expect(await answerDialog(web, false, undefined, grantWith("agent"))).toContain('Dismissed the confirm dialog "Delete 3 files?".\n\nPage: Example');
    expect(calls).toEqual(["dialog dismiss", "settle"]);
    await expect(answerDialog(web, true, undefined, grantWith("agent"))).rejects.toThrow(/No dialog is open on this page/);
    const prompted = fakeBrowser({ dialog: { type: "prompt", message: "Password?", defaultPrompt: "" } });
    const typed = await answerDialog(prompted.web, true, "hunter22", grantWith("agent"));
    expect(typed).toContain('Accepted the prompt dialog "Password?", typing 8 characters into it.');
    expect(typed).not.toContain("hunter22");
});

// The same call a model makes in the sandbox works here: `target` names the element, and `ref`, this device's name for it
// before, is still read.
test("the tools take the sandbox's parameter names, and an old `ref` still reaches its element", async () => {
    const { web, calls } = fakeBrowser();
    const tools = new Map(browserTools(() => web).map((served) => [served.name, served]));
    expect(tools.get("browser_click")?.inputSchema).toMatchObject({ properties: { target: { type: "string" }, element: { type: "string" } }, required: ["target"] });
    expect(tools.get("browser_select_option")?.inputSchema).toMatchObject({ required: ["target", "values"] });
    expect(tools.get("browser_handle_dialog")?.inputSchema).toMatchObject({ required: ["accept"] });
    expect(tools.get("browser_file_upload")?.inputSchema).toMatchObject({ properties: { paths: { type: "array" } } });
    await tools.get("browser_click")?.call({ target: "e0", element: "Send" }, grantWith("agent"));
    await tools.get("browser_click")?.call({ ref: "e0" }, grantWith("agent"));
    await tools.get("browser_type")?.call({ ref: "e0", text: "hi" }, grantWith("agent"));
    expect(calls).toEqual(["click e0", "settle", "click e0", "settle", "fill e0 hi", "settle"]);
});
