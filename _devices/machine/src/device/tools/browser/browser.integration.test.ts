import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, DialogOpenError, type FileChooser, type FramesOptions, type PageDialog, type PageState, type RawFrames, type TextWait } from "@intentic/browser";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { homeDir } from "@intentic/local-agent";
import { SWITCH_LABELS } from "../../policy.js";
import { browserTools } from "./tools.js";
import { grantWith, saidBy } from "../../device-testing.js";

// Browser control as the device serves it: which switch lets each tool act, what reaches the page, and what comes back.

const page = (overrides: Partial<PageState> = {}): PageState => ({
    url: "https://example.com/",
    title: "Example",
    elements: [{ ref: "e0", role: "button", name: "Send" }],
    ...overrides,
});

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
        webgl: { found: true, vendor: "Google Inc. (NVIDIA)", renderer: "ANGLE (NVIDIA, NVIDIA GeForce RTX 4070)" },
    },
    ...overrides,
});

// What the fake page is waiting on, and what a text wait finds; a test stages them.
interface Staged {
    frames?: RawFrames;
    dialog?: PageDialog;
    chooser?: FileChooser;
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
            return true;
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

// One tool called as the sandbox would, answered with what it said.
const asking =
    (web: Browser, scopes: DeviceScopes = grantWith("agent")) =>
    async (name: string, args: Record<string, unknown> = {}): Promise<string> => {
        const tool = browserTools(() => web).find((served) => served.name === name);
        if (tool === undefined) {
            throw new Error(`no tool ${name}`);
        }
        return saidBy(await tool.call(args, scopes));
    };

// Opening or navigating may start a browser, so it is `shell`; looking is `screen`; acting, and a script in the page, which
// can click, submit and send as the signed-in owner would, is `control`.
const GATED: readonly (readonly [string, Record<string, unknown>, "shell" | "screen" | "control", string[]])[] = [
    // A bare host is what people type; one with a scheme is left alone.
    ["browser_open", { url: "example.com" }, "shell", ["open https://example.com"]],
    ["browser_navigate", { url: "http://localhost:3000/a" }, "shell", ["navigate http://localhost:3000/a", "settle"]],
    ["browser_snapshot", {}, "screen", []],
    ["browser_read", {}, "screen", []],
    ["browser_console", {}, "screen", []],
    ["browser_frames", {}, "screen", []],
    ["browser_tabs", {}, "screen", []],
    ["browser_screenshot", { selector: "canvas" }, "screen", ["screenshot canvas"]],
    ["browser_wait_for", { text: "Saved", textGone: "Saving…", time: 120 }, "screen", ["wait Saved Saving… 30000", "settle"]],
    ["browser_tabs", { select: "T2" }, "control", ["select T2"]],
    ["browser_navigate_back", {}, "control", ["back", "settle"]],
    ["browser_click", { target: "e0" }, "control", ["click e0", "settle"]],
    ["browser_type", { target: "e0", text: "hi", submit: true }, "control", ["fill e0 hi submit", "settle"]],
    ["browser_press_key", { key: "Control+a" }, "control", ["press Control+a", "settle"]],
    ["browser_hover", { target: "e0" }, "control", ["hover e0", "settle"]],
    ["browser_select_option", { target: "e0", values: ["de"] }, "control", ["select e0 de", "settle"]],
    ["browser_evaluate", { expression: "document.title" }, "control", ["evaluate document.title 10000"]],
    // The condition is the agent's own expression, run in the page.
    ["browser_frames", { until: "game.ready" }, "control", []],
];

test("every tool is refused with its own switch off, before the page is touched, and reaches the page with it on", async () => {
    for (const [name, args, scope, reached] of GATED) {
        const { web, calls, framesAsked } = fakeBrowser();
        await expect(asking(web, grantWith("agent", { [scope]: "off" }))(name, args), name).rejects.toThrow(`"${SWITCH_LABELS[scope]}" is switched off`);
        expect([calls, framesAsked], name).toEqual([[], []]);
        await asking(web)(name, args);
        expect(calls, name).toEqual(reached);
    }
});

// The page after a click is a different page. Answering with it stops the agent either forgetting to look or spending a
// round trip finding out what its own action did. `ref` was this device's name for `target`, and is still read.
test("an action answers with the page as it stands afterwards, and an old `ref` still reaches its element", async () => {
    const { web, calls } = fakeBrowser();
    expect(await asking(web)("browser_click", { ref: "e0" })).toMatch(/^Clicked e0\.\n\nPage: Example[^]*\[e0\] button/);
    expect(calls).toEqual(["click e0", "settle"]);
    await expect(asking(web)("browser_click", { target: " " })).rejects.toThrow(/take a snapshot/);
});

// A password typed into a login form is a password; it is counted, never echoed back into the transcript.
test("what is typed into a field or a prompt is counted, never echoed", async () => {
    const typed = await asking(fakeBrowser().web)("browser_type", { target: "e0", text: "hunter22" });
    const answered = await asking(fakeBrowser({ dialog: { type: "prompt", message: "Password?", defaultPrompt: "" } }).web)("browser_handle_dialog", { accept: true, promptText: "hunter22" });
    for (const said of [typed, answered]) {
        expect(said).toContain("8 characters");
        expect(said).not.toContain("hunter22");
    }
});

test("frame timing names the GPU that drew them, and software rendering, a hidden tab and a condition that never came true are said plainly", async () => {
    expect(await asking(fakeBrowser().web)("browser_frames")).toContain("5 frames: median 16 ms (63 fps) · p95 50 ms (20 fps) · worst 50 ms (20 fps) · mean 43.5 fps · 1 hitch ");
    const { web } = fakeBrowser({
        frames: rawFrames({
            intervals: [],
            ready: false,
            waitedMs: 30_000,
            untilError: "ReferenceError: game is not defined",
            stalled: true,
            visibility: "hidden",
            gpu: {
                webgpu: { found: false, why: "no usable GPU adapter" },
                webgl: { found: true, vendor: "Google Inc. (Google)", renderer: "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)" },
            },
        }),
    });
    const said = await asking(web)("browser_frames", { until: "game.ready" });
    for (const part of ["No frames were timed.", "It last threw: ReferenceError", "the tab is hidden", "no usable GPU adapter", "← software rendering, not the GPU"]) {
        expect(said).toContain(part);
    }
});

describe("uploading a file of this computer", () => {
    let folder: string;
    let report: string;
    beforeEach(async () => {
        folder = await mkdtemp(join(tmpdir(), "browser-upload-test-"));
        report = join(folder, "report.pdf");
        await writeFile(report, "12345");
        await mkdir(join(folder, "photos"));
    });
    afterEach(async () => {
        await rm(folder, { recursive: true, force: true });
    });
    const chooser: FileChooser = { backendNodeId: 7, multiple: true };

    test("answers the chooser a click opened, or the file input named as target, and refuses when there is neither", async () => {
        const grant = grantWith("agent", { roots: folder });
        const chosen = fakeBrowser({ chooser });
        await asking(chosen.web, grant)("browser_file_upload", { paths: [report] });
        expect(chosen.calls).toEqual([`files chooser ${report}`, "settle"]);
        const named = fakeBrowser();
        await asking(named.web, grant)("browser_file_upload", { target: "e4", paths: [report] });
        expect(named.calls).toEqual([`files e4 ${report}`, "settle"]);
        await expect(asking(fakeBrowser().web, grant)("browser_file_upload", { paths: [report] })).rejects.toThrow(/No file chooser is open/);
        // With no paths, the chooser is let go of, as a person's Cancel would.
        const waiting = fakeBrowser({ chooser });
        await asking(waiting.web, grant)("browser_file_upload");
        expect(waiting.web.fileChooser()).toBeUndefined();
    });

    // Uploading hands the file's bytes to a site.
    test("needs the control grant, and keeps to the folders this device allows and out of the places it protects", async () => {
        const { web, calls } = fakeBrowser({ chooser });
        const upload = async (path: string, overrides: Partial<DeviceScopes> = { roots: folder }): Promise<string> =>
            await asking(web, grantWith("agent", overrides))("browser_file_upload", { paths: [path] });
        await expect(upload(report, { control: "off", roots: folder })).rejects.toThrow(/mouse and keyboard/);
        await expect(upload("/etc/hostname")).rejects.toThrow(/outside the folders this device allows/);
        // Inside the home folder, which an unnarrowed card allows.
        await expect(upload(join(homeDir(), ".ssh", "id_ed25519"), {})).rejects.toThrow(/holds SSH keys/);
        await expect(upload("report.pdf")).rejects.toThrow(/not a full path/);
        await expect(upload(join(folder, "missing.pdf"))).rejects.toThrow(/There is no file at/);
        await expect(upload(join(folder, "photos"))).rejects.toThrow(/is a folder, not a file/);
        expect(calls).toEqual([]);
    });
});

test("a wait whose text never came is an error, and a wait for nothing is refused", async () => {
    const { web } = fakeBrowser({ found: { met: false, textShown: false, textGoneShown: null } });
    const waitFor = browserTools(() => web).find((tool) => tool.name === "browser_wait_for");
    expect(await waitFor?.call({ text: "Saved", time: 5 }, grantWith("agent"))).toMatchObject({ isError: true });
    await expect(asking(web)("browser_wait_for")).rejects.toThrow(/Say what to wait for/);
});

// A dialog stops the page: the action that opened it says so with the tool that answers it, and every read until then is
// refused in the same words rather than hanging.
test("a click that opens a dialog answers with the dialog, and reading the page is refused until it is answered", async () => {
    const { web, calls } = fakeBrowser({ clickOpens: { type: "confirm", message: "Delete 3 files?", defaultPrompt: "" } });
    expect(await asking(web)("browser_click", { target: "e0" })).toMatch(/^Clicked e0\.\n\nThe page opened a confirm dialog: "Delete 3 files\?".*browser_handle_dialog/);
    await expect(asking(web)("browser_snapshot")).rejects.toThrow("Answer it with browser_handle_dialog first");
    // OK can delete, buy or send, so answering is acting.
    await expect(asking(web, grantWith("agent", { control: "off" }))("browser_handle_dialog", { accept: true })).rejects.toThrow(/mouse and keyboard/);
    expect(await asking(web)("browser_handle_dialog", { accept: false })).toContain("Page: Example");
    expect(calls).toEqual(["click e0", "settle", "dialog dismiss", "settle"]);
    await expect(asking(web)("browser_handle_dialog", { accept: true })).rejects.toThrow(/No dialog is open on this page/);
});
