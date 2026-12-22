import { stat } from "node:fs/promises";
import { basename, isAbsolute } from "node:path";
import { sleep } from "@intentic/base/async";
import { errnoCode } from "@intentic/base/errors";
import {
    type Browser,
    BrowserError,
    type ConsoleEntry,
    DialogOpenError,
    type FileChooser,
    frameStats,
    type GpuInfo,
    type PageDialog,
    type RawFrames,
    renderPage,
    STALL_MS,
} from "@intentic/browser";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { assertPath, assertScope } from "../../policy.js";

// The browser, driven by what is on the page rather than where it is on screen: snapshot it, act on an element
// by reference, so the same instruction works at any window size or re-render. Scopes follow the apps.ts rule
// (look -> `screen`, change -> `control`, open -> `shell`). The browser is a separate instance with its own
// profile, never the user's own, so a misfired click never touches their session. An element is a `target`, as the
// sandbox's browser tools name one: an [e…] reference from the last snapshot, or a CSS selector matching one element.

// A bare host is what people type; a browser needs the scheme, and refusing over a missing "https://" would be pedantry
// rather than safety.
const withScheme = (url: string): string => (/^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`);

export const openPage = async (web: Browser, url: string, scopes: DeviceScopes): Promise<string> => {
    // Opening may start a browser process, which is what the shell switch governs.
    assertScope(scopes, "shell");
    if (url === "") {
        throw new BrowserError(`"url" is required: the page to open.`);
    }
    return renderPage(await web.open(withScheme(url)));
};

export const snapshotPage = async (web: Browser, scopes: DeviceScopes): Promise<string> => {
    assertScope(scopes, "screen");
    return renderPage(await web.snapshot());
};

export const readPage = async (web: Browser, scopes: DeviceScopes): Promise<string> => {
    assertScope(scopes, "screen");
    const text = await web.text();
    return text.trim() === "" ? "That page has no readable text, it may still be loading, or it may be a canvas or a PDF." : text;
};

// A JavaScript dialog stops the page until it is answered; the agent is told which tool answers it.
const dialogNote = (dialog: PageDialog): string => {
    const said = dialog.message.length > 0 ? `: "${dialog.message}"` : "";
    const typed = dialog.type === "prompt" ? `, with promptText for what to type into it${dialog.defaultPrompt.length > 0 ? ` (it holds "${dialog.defaultPrompt}")` : ""}` : "";
    const answers = dialog.type === "alert" ? "browser_handle_dialog { accept: true } closes it" : `browser_handle_dialog { accept: true } for OK${typed}, { accept: false } for Cancel`;
    return `The page opened a ${dialog.type} dialog${said}. It can do nothing until the dialog is answered: ${answers}.`;
};

const chooserNote = (chooser: FileChooser): string =>
    `The page is asking for ${chooser.multiple ? "files" : "a file"}: browser_file_upload { paths: [${chooser.multiple ? `"/full/path/one", "/full/path/two"` : `"/full/path/to/file"`}] } gives ${chooser.multiple ? "them" : "it"}, with full paths on this computer; with no paths it cancels.`;

// A call refused because a dialog holds the page, said with the tool that answers it.
export const dialogAware = async <T>(work: Promise<T>): Promise<T> => {
    try {
        return await work;
    } catch (error) {
        if (error instanceof DialogOpenError) {
            throw new BrowserError(`${error.message} Answer it with browser_handle_dialog first: accept true for OK, false for Cancel.`);
        }
        throw error;
    }
};

// Every action answers with the page as it stands afterwards: the page after a click is a different page, and an agent
// that has to ask what happened will forget to, or spend a round trip finding out. A dialog or a file chooser the action
// opened is said first, since the page is waiting on it.
const pageAfter = async (web: Browser, said: string): Promise<string> => {
    await web.settleAfterAction();
    const dialog = web.dialog();
    if (dialog !== undefined) {
        return `${said}\n\n${dialogNote(dialog)}`;
    }
    try {
        const page = renderPage(await web.snapshot());
        const chooser = web.fileChooser();
        return [said, ...(chooser === undefined ? [] : [chooserNote(chooser)]), page].join("\n\n");
    } catch (error) {
        if (error instanceof DialogOpenError) {
            return `${said}\n\n${dialogNote(error.dialog)}`;
        }
        throw error;
    }
};

const named = (target: string, element: string | undefined): string => (element === undefined || element.trim() === "" ? target : `${target} (${element.trim()})`);

const requireTarget = (target: string): void => {
    if (target.trim() === "") {
        throw new BrowserError(`"target" is required: take a snapshot and use one of the [e…] references from it, or a CSS selector.`);
    }
};

export const clickElement = async (web: Browser, target: string, scopes: DeviceScopes, element?: string): Promise<string> => {
    assertScope(scopes, "control");
    requireTarget(target);
    await web.click(target);
    return await pageAfter(web, `Clicked ${named(target, element)}.`);
};

export const fillElement = async (web: Browser, target: string, text: string, submit: boolean, scopes: DeviceScopes, element?: string): Promise<string> => {
    assertScope(scopes, "control");
    requireTarget(target);
    const note = await web.fill(target, text, submit);
    // Counted, never echoed: a filled field is as likely to hold a password as anything typed on the keyboard.
    return await pageAfter(web, `Typed ${text.length} characters into ${named(target, element)}${submit ? " and submitted" : ""}${note === undefined ? "" : ` (${note})`}.`);
};

export const pressKey = async (web: Browser, combo: string, scopes: DeviceScopes): Promise<string> => {
    assertScope(scopes, "control");
    const key = combo === "" ? "Enter" : combo;
    await web.press(key);
    return await pageAfter(web, `Pressed ${key}.`);
};

// A hover is the mouse moving over the page, an input like a click, so it rides the same switch; it changes nothing a
// page keeps, only what it shows (a menu, a tooltip).
export const hoverElement = async (web: Browser, target: string, scopes: DeviceScopes, element?: string): Promise<string> => {
    assertScope(scopes, "control");
    requireTarget(target);
    const { covered } = await web.hover(target);
    const under = covered === undefined ? "" : ` Something else is on top of it there (${covered}), and the hover went to that.`;
    return await pageAfter(web, `Hovered over ${named(target, element)}.${under}`);
};

export const selectOptions = async (web: Browser, target: string, values: readonly string[], scopes: DeviceScopes, element?: string): Promise<string> => {
    assertScope(scopes, "control");
    requireTarget(target);
    const picked = await web.selectOption(target, values);
    return await pageAfter(web, picked.length === 0 ? `Cleared the selection in ${named(target, element)}.` : `Selected ${picked.map((label) => `"${label}"`).join(", ")} in ${named(target, element)}.`);
};

// One file to upload, where it really is and how big: refused outside the folders this device allows and inside the
// places it keeps its agents out of (protected-places.ts), as read_file is, since uploading hands its bytes to a site.
const uploadable = async (path: string, scopes: DeviceScopes): Promise<{ readonly real: string; readonly said: string }> => {
    if (!isAbsolute(path)) {
        throw new BrowserError(`"${path}" is not a full path: give each file's absolute path on this computer.`);
    }
    const real = await assertPath(path, scopes, "upload");
    let found: Awaited<ReturnType<typeof stat>>;
    try {
        found = await stat(real);
    } catch (error) {
        if (errnoCode(error) === "ENOENT" || errnoCode(error) === "ENOTDIR") {
            throw new BrowserError(`There is no file at "${path}".`);
        }
        throw error;
    }
    if (!found.isFile()) {
        throw new BrowserError(`"${path}" is a folder, not a file: upload the files inside it.`);
    }
    return { real, said: `${basename(path)} (${found.size} bytes)` };
};

// Uploading sends a file of this device to the page's site, so it acts (`control`) on files the roots allow. With no
// paths it lets go of the chooser the page opened, as a person's Cancel would.
export const uploadFiles = async (web: Browser, target: string | undefined, paths: readonly string[], scopes: DeviceScopes, element?: string): Promise<string> => {
    assertScope(scopes, "control");
    const into = target === undefined || target.trim() === "" ? undefined : target;
    if (paths.length === 0) {
        return web.cancelFileChooser() ? await pageAfter(web, "Cancelled the file chooser: the page got no file.") : "No file chooser was open, so there was nothing to cancel.";
    }
    if (into === undefined && web.fileChooser() === undefined) {
        throw new BrowserError(
            "No file chooser is open on this page. Click the page's upload button first (the answer says when the page asks for a file), or pass the file input itself as target.",
        );
    }
    const files = await Promise.all(paths.map(async (path) => await uploadable(path, scopes)));
    await web.setFiles(
        into,
        files.map((file) => file.real),
    );
    return await pageAfter(web, `Gave ${into === undefined ? "the page's file chooser" : named(into, element)} ${files.length === 1 ? "1 file" : `${files.length} files`}: ${files.map((file) => file.said).join(", ")}.`);
};

// Going back is navigating the agent's own tab, an action on the page like a click.
export const goBack = async (web: Browser, scopes: DeviceScopes): Promise<string> => {
    assertScope(scopes, "control");
    if (!(await web.back())) {
        return `There is no earlier page in this tab's history.\n\n${renderPage(await web.snapshot())}`;
    }
    return await pageAfter(web, "Went back.");
};

// Navigating may start a browser process when none runs, like opening one: the shell switch.
export const navigatePage = async (web: Browser, url: string, scopes: DeviceScopes): Promise<string> => {
    assertScope(scopes, "shell");
    if (url === "") {
        throw new BrowserError(`"url" is required: the page to go to.`);
    }
    await web.navigate(withScheme(url));
    return await pageAfter(web, `Went to ${withScheme(url)}.`);
};

// The sandbox's own ceiling on browser_wait_for's `time`, which is also how long a text is waited for when no time is
// given (its backend's action timeout).
export const MAX_WAIT_S = 30;

export interface WaitAsked {
    readonly text: string | undefined;
    readonly textGone: string | undefined;
    readonly time: number | undefined;
}

const quoted = (text: string): string => `"${text}"`;

const waitOutcome = (asked: WaitAsked, found: Awaited<ReturnType<Browser["waitForText"]>>, limitS: number): string => {
    const took = `${(found.waitedMs / 1000).toFixed(1)} s`;
    const conditions = [...(asked.text === undefined ? [] : [`${quoted(asked.text)} to appear`]), ...(asked.textGone === undefined ? [] : [`${quoted(asked.textGone)} to go`])].join(" and ");
    if (found.met) {
        return `Waited ${took} for ${conditions}: it did.`;
    }
    const still = [
        ...(found.textShown === false && asked.text !== undefined ? [`${quoted(asked.text)} is not on the page`] : []),
        ...(found.textGoneShown === true && asked.textGone !== undefined ? [`${quoted(asked.textGone)} is still on the page`] : []),
    ].join(", and ");
    return `Waited ${limitS} s for ${conditions}, and it did not happen: ${still}.`;
};

// Waiting reads the page, nothing more: `screen`. A text is waited for up to `time` (at most MAX_WAIT_S); `time` alone is
// a pause. Answers with the page as it then stands, and whether what was asked for came.
export const waitForPage = async (web: Browser, asked: WaitAsked, scopes: DeviceScopes): Promise<{ readonly said: string; readonly met: boolean }> => {
    assertScope(scopes, "screen");
    const limitS = Math.min(asked.time ?? MAX_WAIT_S, MAX_WAIT_S);
    if (asked.text === undefined && asked.textGone === undefined) {
        if (asked.time === undefined) {
            throw new BrowserError("Say what to wait for: text to appear, textGone to go, or time in seconds.");
        }
        await sleep(limitS * 1000);
        return { said: await pageAfter(web, `Waited ${limitS} s.`), met: true };
    }
    const found = await web.waitForText(asked.text, asked.textGone, limitS * 1000);
    return { said: await pageAfter(web, waitOutcome(asked, found, limitS)), met: found.met };
};

// Answering a dialog is acting on the page (OK can delete, buy or send), as a click is.
export const answerDialog = async (web: Browser, accept: boolean, promptText: string | undefined, scopes: DeviceScopes): Promise<string> => {
    assertScope(scopes, "control");
    if (web.dialog() === undefined) {
        // A dialog only shows once something in the page opened it, and these tools hear it as it opens.
        throw new BrowserError("No dialog is open on this page: an action that opens one says so in its answer.");
    }
    const dialog = await web.handleDialog(accept, promptText);
    const typed = promptText !== undefined && dialog.type === "prompt" ? `, typing ${promptText.length} characters into it` : "";
    return await pageAfter(web, `${accept ? "Accepted" : "Dismissed"} the ${dialog.type} dialog${dialog.message.length > 0 ? ` "${dialog.message}"` : ""}${typed}.`);
};

export const listTabs = async (web: Browser, scopes: DeviceScopes): Promise<string> => {
    assertScope(scopes, "screen");
    const tabs = await web.tabs();
    if (tabs.length === 0) {
        return "The browser has no open tabs.";
    }
    return [
        `${tabs.length} tab${tabs.length === 1 ? "" : "s"} (* = the one these tools are acting on). Pass an id to switch.`,
        ...tabs.map((tab) => `${tab.active ? "* " : "  "}[${tab.id}] ${tab.title}, ${tab.url}`),
    ].join("\n");
};

export const selectTab = async (web: Browser, id: string, scopes: DeviceScopes): Promise<string> => {
    assertScope(scopes, "control");
    if (id === "") {
        throw new BrowserError(`"id" is required: list the tabs and pass one of the ids in brackets.`);
    }
    return renderPage(await web.selectTab(id));
};

// SEEING AND MEASURING A PAGE ON THIS DEVICE'S OWN GPU (2026-11-03). A sandbox renders WebGL and WebGPU in software, if
// at all: the shinobi sandbox's agents waited 176 s for a game to load and 6-11 s a frame, and a bug that showed only on
// the owner's NVIDIA card through Chrome's D3D12 backend could not be seen from there. These four answer from the page
// in this device's browser, drawn by its real GPU under Chrome's own GPU watchdog: a picture, its console, a script's
// value, and its frame timing with the GPU that drew it named.

// A picture of the page is looking at it: `screen`, like browser_snapshot. It is not a screen capture: it shows only the
// agent's own tab, captured from the browser's compositor, whatever else is on the owner's desktop.
export const screenshotPage = async (web: Browser, selector: string | undefined, scopes: DeviceScopes): Promise<{ readonly said: string; readonly png: Buffer }> => {
    assertScope(scopes, "screen");
    const shot = await web.screenshot(selector === "" ? undefined : selector);
    const shrunk = shot.width < Math.round(shot.cssWidth * shot.devicePixelRatio);
    return {
        said:
            `${shot.what === "the visible page" ? "The visible page" : shot.what}: ${shot.width}×${shot.height} pixels of ${shot.cssWidth}×${shot.cssHeight} CSS pixels ` +
            `at devicePixelRatio ${shot.devicePixelRatio}${shrunk ? ", shrunk to fit what you read whole; pass a selector to look closer at one part" : ""}. ` +
            "Captured from the GPU's own surface, so a WebGL or WebGPU canvas shows what it really drew.",
        png: shot.png,
    };
};

export const DEFAULT_CONSOLE_LIMIT = 100;

const consoleLine = (entry: ConsoleEntry): string =>
    `${new Date(entry.at).toISOString().slice(11, 23)} ${entry.level.padEnd(7)} ${entry.source === "console" ? "" : `[${entry.source}] `}${entry.text}${entry.where === undefined ? "" : `  (${entry.where})`}`;

// The page's console is read off the page: `screen`.
export const readConsole = async (web: Browser, limit: number, errorsOnly: boolean, scopes: DeviceScopes): Promise<string> => {
    assertScope(scopes, "screen");
    const { entries, dropped } = await web.console();
    const errors = entries.filter((entry) => entry.level === "error").length;
    const warnings = entries.filter((entry) => entry.level === "warning").length;
    const chosen = errorsOnly ? entries.filter((entry) => entry.level === "error" || entry.level === "warning") : entries;
    if (chosen.length === 0) {
        return entries.length === 0
            ? "The page's console is empty since these tools attached to this tab."
            : `No errors or warnings among the ${entries.length} console messages since these tools attached to this tab.`;
    }
    const shown = chosen.slice(-limit);
    return [
        `${entries.length} console message${entries.length === 1 ? "" : "s"} since these tools attached to this tab (${errors} error${errors === 1 ? "" : "s"}, ` +
            `${warnings} warning${warnings === 1 ? "" : "s"}); ${shown.length < chosen.length ? `the newest ${shown.length}` : "all"}${errorsOnly ? " errors and warnings" : ""} below, ` +
            `oldest first, times in UTC.${dropped > 0 ? ` ${dropped} older ones were let go.` : ""}`,
        ...shown.map(consoleLine),
    ].join("\n");
};

// A script in the page can do anything the page can (click, submit, read what the signed-in site shows): `control`.
export const evaluateInPage = async (web: Browser, expression: string, timeoutMs: number, scopes: DeviceScopes): Promise<string> => {
    assertScope(scopes, "control");
    if (expression.trim() === "") {
        throw new BrowserError(`"expression" is required: the JavaScript to run in the page, e.g. "document.title".`);
    }
    return await web.evaluate(expression, timeoutMs);
};

export const DEFAULT_FRAMES = 120;
export const DEFAULT_FRAMES_WAIT_MS = 30_000;
// How long the timing itself may run, so a page at a few frames a second answers within a minute.
const FRAMES_MEASURE_MS = 60_000;

// What a renderer string says when no GPU drew the page.
const SOFTWARE = /swiftshader|llvmpipe|softpipe|basic render|microsoft basic|warp/i;

const fps = (ms: number): string => (ms <= 0 ? "∞" : String(Math.round(1000 / ms)));

const gpuLines = ({ webgpu, webgl }: GpuInfo): string[] => {
    const adapter = webgpu.found
        ? `${[webgpu.vendor, webgpu.architecture, webgpu.device, webgpu.description].filter((part) => part !== "").join(" · ") || "an adapter that names nothing"}${webgpu.fallback ? " (a FALLBACK adapter: software, not the GPU)" : ""}`
        : webgpu.why;
    const renderer = webgl.found ? `${webgl.renderer} (${webgl.vendor})${SOFTWARE.test(webgl.renderer) ? "  ← software rendering, not the GPU" : ""}` : webgl.why;
    return [`  WebGPU adapter: ${adapter}`, `  WebGL renderer: ${renderer}`];
};

const statsLine = (raw: RawFrames): string => {
    const stats = frameStats(raw.intervals);
    if (stats === undefined) {
        return "No frames were timed.";
    }
    return (
        `${stats.frames} frames: median ${stats.p50Ms} ms (${fps(stats.p50Ms)} fps) · p95 ${stats.p95Ms} ms (${fps(stats.p95Ms)} fps) · ` +
        `worst ${stats.maxMs} ms (${fps(stats.maxMs)} fps) · mean ${stats.meanFps} fps · ${stats.hitches} hitch${stats.hitches === 1 ? "" : "es"} (frames over twice the median)`
    );
};

const framesWarnings = (raw: RawFrames, waited: boolean): string[] => [
    ...(raw.ready ? [] : [`\`until\` was still not true after ${(raw.waitedMs / 1000).toFixed(1)} s, so nothing was measured.${raw.untilError === undefined ? "" : ` It last threw: ${raw.untilError}`}`]),
    ...(raw.stalled
        ? [`No animation frame came for ${STALL_MS / 1000} s: ${raw.visibility === "hidden" ? "the tab is hidden (minimised, or another tab is in front), and a hidden tab draws nothing" : "the page's main thread is stuck, or the GPU process stopped answering; read browser_console"}.`]
        : []),
    ...(raw.ready && waited ? [`Waited ${(raw.waitedMs / 1000).toFixed(1)} s for \`until\` first.`] : []),
];

// Timing frames is looking at the page (`screen`); a `until` condition is the agent's own script run in it, so it also
// needs what browser_evaluate needs (`control`).
export const measurePageFrames = async (
    web: Browser,
    options: { readonly count: number; readonly until: string | undefined; readonly waitMs: number },
    scopes: DeviceScopes,
): Promise<string> => {
    assertScope(scopes, "screen");
    const until = options.until?.trim() === "" ? undefined : options.until;
    if (until !== undefined) {
        assertScope(scopes, "control");
    }
    const raw = await web.frames({ count: options.count, until, waitMs: options.waitMs, measureMs: FRAMES_MEASURE_MS });
    return [
        statsLine(raw),
        ...framesWarnings(raw, until !== undefined),
        `Drawn by (the page's own adapter request may differ if it asks for another powerPreference):`,
        ...gpuLines(raw.gpu),
        `Tab ${raw.visibility}${raw.focused ? " and focused" : ""}; viewport ${raw.viewport[0]}×${raw.viewport[1]} CSS pixels at devicePixelRatio ${raw.devicePixelRatio}.`,
    ].join("\n");
};
