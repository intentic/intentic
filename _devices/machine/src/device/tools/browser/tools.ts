import type { Browser } from "@intentic/browser";
import { isRecord } from "@intentic/base/escape";
import type { DeviceScopes } from "@intentic/sandbox-contract/schemas/capabilities";
import { type McpTool, textResult, tool } from "@intentic/sandbox-contract/peer-mcp-server";
import { z } from "zod";
import {
    answerDialog,
    clickElement,
    DEFAULT_CONSOLE_LIMIT,
    DEFAULT_FRAMES,
    DEFAULT_FRAMES_WAIT_MS,
    dialogAware,
    evaluateInPage,
    fillElement,
    goBack,
    hoverElement,
    listTabs,
    MAX_WAIT_S,
    measurePageFrames,
    navigatePage,
    openPage,
    pressKey,
    readConsole,
    readPage,
    screenshotPage,
    selectOptions,
    selectTab,
    snapshotPage,
    uploadFiles,
    waitForPage,
} from "./browser.js";

// The browser tools as the device serves them: their schemas and the descriptions that carry the judgement calls; what
// each is allowed to do is browser.ts's. `web` hands over the process's one browser handle, refused before sign-in.
// ONE VOCABULARY WITH THE SANDBOX'S BROWSER (2026-11-30): an action the sandbox's browser tools (@playwright/mcp) also
// have goes by their name and their parameters here, so a model that learned one drives the other: browser_navigate,
// browser_navigate_back, browser_type, browser_press_key, browser_hover, browser_select_option, browser_file_upload,
// browser_wait_for, browser_handle_dialog, each element named by `target`. browser_fill and browser_key were this
// device's names for browser_type and browser_press_key, and `ref` its name for `target`, which is still read.

const NO_ARGS = z.object({});
const required = z.string().min(1);

// An element as the sandbox's browser tools name one.
const target = required.describe("The element: an [e…] reference from the last snapshot, or a CSS selector that matches exactly one element.");
const element = z.string().optional().describe('What the element is, in words ("the Save button"); said back in the answer.');

// Arguments that name an element, read with `ref` as `target` too: the name this device gave it before.
const naming = <Fields extends z.ZodObject>(fields: Fields) =>
    z.preprocess((args) => (isRecord(args) && args["target"] === undefined && args["ref"] !== undefined ? { ...args, target: args["ref"] } : args), fields);

// What a page tool answers, a dialog that holds the page said with the tool that answers it.
const answer = async (work: Promise<string>): Promise<ReturnType<typeof textResult>> => textResult(await dialogAware(work));

const HOVER_WHY = "Requires the 'Use the mouse and keyboard' permission.";

// Opening a page, moving through it and reading it.
const navigationTools = (web: () => Browser): McpTool<DeviceScopes>[] => [
    tool({
        name: "browser_open",
        description:
            "Open a page in a NEW TAB of a browser on this device and answer with what is on it: the page's title, its URL, and every element you can click or type into, each with a reference like [e12]. THIS IS THE RIGHT WAY TO USE A WEBSITE, act on elements by reference, never by clicking pixels, because references survive scrolling, resizing and re-rendering. The browser is a separate instance with its own profile, so the user's own tabs and session are untouched; the first time it opens they may need to sign in. browser_navigate goes to a page in the tab already open instead. Requires the 'Run commands' permission.",
        effect: "write",
        input: z.object({ url: required.describe("The page to open. A bare host like example.com is fine.") }),
        run: async ({ url }, scopes) => await answer(openPage(web(), url, scopes)),
    }),
    tool({
        name: "browser_navigate",
        description:
            "Go to a URL in the tab these tools are acting on (opening the browser first if none is open), and answer with the page as browser_open does, each element with an [e…] reference. The page you leave stays in the tab's history for browser_navigate_back. Requires the 'Run commands' permission, since it may start the browser.",
        effect: "write",
        input: z.object({ url: required.describe("The URL to navigate to. A bare host like example.com is fine.") }),
        run: async ({ url }, scopes) => await answer(navigatePage(web(), url, scopes)),
    }),
    tool({
        name: "browser_navigate_back",
        description:
            "Go back to the previous page in the tab's history, as the browser's Back button does, and answer with that page. Requires the 'Use the mouse and keyboard' permission.",
        effect: "write",
        input: NO_ARGS,
        run: async (_args, scopes) => await answer(goBack(web(), scopes)),
    }),
    tool({
        name: "browser_snapshot",
        description:
            "What the current page shows right now, with fresh [e…] references. Take one after anything that might have changed the page: references from an older snapshot are refused rather than clicking the wrong thing. Requires the 'See the screen' permission.",
        effect: "read",
        input: NO_ARGS,
        run: async (_args, scopes) => await answer(snapshotPage(web(), scopes)),
    }),
    tool({
        name: "browser_read",
        description:
            "The current page as readable text: what a person would get by selecting all of it. Use this to ANSWER QUESTIONS about a page; use browser_snapshot when you intend to act on it. Requires the 'See the screen' permission.",
        effect: "read",
        input: NO_ARGS,
        run: async (_args, scopes) => await answer(readPage(web(), scopes)),
    }),
    tool({
        name: "browser_wait_for",
        description: `Wait for text to appear or disappear on the page, or for a time to pass, then answer with the page as it stands. The text is matched without case against what the page shows. ${"Requires the 'See the screen' permission."}`,
        effect: "read",
        input: z.object({
            text: required.optional().describe("The text to wait for."),
            textGone: required.optional().describe("The text to wait for to disappear."),
            time: z
                .number()
                .positive()
                .optional()
                .describe(
                    `The time to wait in seconds, at most ${MAX_WAIT_S}. Alone, a pause that long. With text or textGone, the most to wait for it (default ${MAX_WAIT_S}): the call returns as soon as the text appears (or goes).`,
                ),
        }),
        run: async (asked, scopes) => {
            const { said, met } = await dialogAware(waitForPage(web(), { text: asked.text, textGone: asked.textGone, time: asked.time }, scopes));
            return textResult(said, !met);
        },
    }),
    tool({
        name: "browser_tabs",
        description:
            "Every tab open in that browser, and which one these tools are acting on. Pass an id to `select` to switch. Reading the list needs 'See the screen'; switching needs 'Use the mouse and keyboard'.",
        // Listing reads, but `select` switches the tab every other browser tool acts on.
        effect: "write",
        input: z.object({ select: required.optional().describe("The id of the tab to switch to. Omit to just list them.") }),
        run: async ({ select }, scopes) => await answer(select === undefined ? listTabs(web(), scopes) : selectTab(web(), select, scopes)),
    }),
];

// Acting on the page: an element, a key, a dialog or a file chooser it is waiting on.
const actionTools = (web: () => Browser): McpTool<DeviceScopes>[] => [
    tool({
        name: "browser_click",
        description:
            "Click an element (an [e…] reference from the last snapshot, or a CSS selector matching one element). Answers with the page as it stands afterwards, so you see the result without asking; a dialog or a file chooser the click opened is said first. One left click, run in the page, so it survives scrolling: there is no right or double click here. Requires the 'Use the mouse and keyboard' permission.",
        // A click can buy, send or delete on any site the owner signed into in that browser.
        effect: "destructive",
        input: naming(z.object({ target, element })),
        run: async (args, scopes) => await answer(clickElement(web(), args.target, scopes, args.element)),
    }),
    tool({
        name: "browser_type",
        description:
            "Type text into an editable element: replaces what is there, and fires the events a page's own JavaScript listens for (setting a value without them is how a filled form submits empty). Set submit to submit its form afterwards. The text is put in whole; there is no typing one key at a time (browser_press_key presses single keys). Requires the 'Use the mouse and keyboard' permission.",
        // Replaces what the field held, and `submit` sends the form.
        effect: "destructive",
        input: naming(
            z.object({
                target,
                element,
                text: z.string().describe("Text to type into the element."),
                submit: z.boolean().default(false).describe("Whether to submit the entered text (its form, as Enter would). Default false."),
            }),
        ),
        run: async (args, scopes) => await answer(fillElement(web(), args.target, args.text, args.submit, scopes, args.element)),
    }),
    tool({
        name: "browser_press_key",
        description:
            'Press a key on the page, as the keyboard would, to whatever has focus (click a field first to type into it): a key name like "Enter", "Escape", "Tab", "ArrowLeft", or a single character like "a", with modifiers joined by "+" ("Control+a", "Shift+Tab"). For typing whole text use browser_type. Requires the \'Use the mouse and keyboard\' permission.',
        // Enter submits and Delete deletes, whatever has focus.
        effect: "destructive",
        input: z.object({ key: required.describe("Name of the key to press or a character to generate, such as `ArrowLeft` or `a`.") }),
        run: async ({ key }, scopes) => await answer(pressKey(web(), key, scopes)),
    }),
    tool({
        name: "browser_hover",
        description: `Move the mouse over an element, as a person's pointer would: menus that open on hover open, tooltips show, :hover styles apply. Answers with the page afterwards, so what appeared has references. ${HOVER_WHY}`,
        // The pointer over the page changes what it shows, nothing it keeps.
        effect: "write",
        input: z.object({ target, element }),
        run: async (args, scopes) => await answer(hoverElement(web(), args.target, scopes, args.element)),
    }),
    tool({
        name: "browser_select_option",
        description:
            "Select options in a dropdown (a <select> element), by each option's value or its visible label, and fire the change a page listens for. Several values only for a dropdown that takes several; an empty list clears it. A dropdown a site drew itself (not a <select>) is opened with browser_click and its option clicked. Requires the 'Use the mouse and keyboard' permission.",
        // Picking an option can submit or navigate, as a page's change handler decides.
        effect: "destructive",
        input: z.object({
            target,
            element,
            values: z.array(z.string()).describe("Array of values to select in the dropdown. This can be a single value or multiple values."),
        }),
        run: async (args, scopes) => await answer(selectOptions(web(), args.target, args.values, scopes, args.element)),
    }),
    tool({
        name: "browser_file_upload",
        description:
            "Upload files from THIS computer to the page. Click the page's upload button first: its answer says when the page asks for a file, and this answers that chooser. Or name the file input itself as `target`. Paths are full paths on this computer, inside the folders this device allows and outside the places it keeps agents out of (SSH keys, credentials, browser profiles). With no paths, the waiting chooser is cancelled. Requires the 'Use the mouse and keyboard' permission.",
        // The file's bytes go to whatever site the page belongs to.
        effect: "destructive",
        input: z.object({
            paths: z
                .array(required)
                .optional()
                .describe("The absolute paths to the files to upload. Can be single file or multiple files. If omitted, file chooser is cancelled."),
            target: required.optional().describe("A file input to give the files to directly (an [e…] reference or a CSS selector), instead of the chooser a click opened."),
            element,
        }),
        run: async (args, scopes) => await answer(uploadFiles(web(), args.target, args.paths ?? [], scopes, args.element)),
    }),
    tool({
        name: "browser_handle_dialog",
        description:
            "Answer the JavaScript dialog the page opened (an alert, a confirm, a prompt, or the question before leaving a page): the page can do nothing until it is answered, and the action that opened it said so. accept true is OK, false is Cancel. Requires the 'Use the mouse and keyboard' permission.",
        // OK on "Delete 3 files?" deletes them.
        effect: "destructive",
        input: z.object({
            accept: z.boolean().describe("Whether to accept the dialog."),
            promptText: z.string().optional().describe("The text of the prompt in case of a prompt dialog."),
        }),
        run: async ({ accept, promptText }, scopes) => textResult(await answerDialog(web(), accept, promptText, scopes)),
    }),
];

// What the page looks like and how fast it draws on this device's own GPU (2026-11-03): see browser.ts.
const renderTools = (web: () => Browser): McpTool<DeviceScopes>[] => [
    tool({
        name: "browser_screenshot",
        description:
            "A picture of the current page in that browser, or of one element of it (`selector`, e.g. \"canvas\"), as this device's GPU drew it: captured from the browser's own compositor, so a WebGL or WebGPU canvas shows what it really rendered (a black square on this GPU is a black square here). Only the agent's own tab, never the rest of the desktop; the tab is brought to the front first. Shrunk to what you read whole; a selector looks closer. Requires the 'See the screen' permission.",
        effect: "read",
        input: z.object({ selector: required.optional().describe('A CSS selector for one element to capture, e.g. "canvas" or "#game". Omit for the visible page.') }),
        run: async ({ selector }, scopes) => {
            const { said, png } = await screenshotPage(web(), selector, scopes);
            return { content: [{ type: "text", text: said }, { type: "image", data: png.toString("base64"), mimeType: "image/png" }], isError: false };
        },
    }),
    tool({
        name: "browser_console",
        description:
            "What the current page logged (console.*), threw (uncaught errors and rejections, with stacks) and had the browser log about it (failed requests, WebGL and WebGPU warnings), since these tools attached to its tab, oldest first. Where a page that renders wrong usually says why. Requires the 'See the screen' permission.",
        effect: "read",
        input: z.object({
            limit: z.number().int().min(1).max(1000).default(DEFAULT_CONSOLE_LIMIT).describe(`The newest this many messages. Default ${DEFAULT_CONSOLE_LIMIT}.`),
            errorsOnly: z.boolean().default(false).describe("Only errors and warnings. Default false."),
        }),
        run: async ({ limit, errorsOnly }, scopes) => textResult(await readConsole(web(), limit, errorsOnly, scopes)),
    }),
    tool({
        name: "browser_evaluate",
        description:
            "Run a JavaScript expression in the current page and get its value back as JSON; a promise is awaited. Stopped at `timeoutMs`. A DOM node or a function does not serialise: return the properties you need instead. For reading what a page's own state says (a game's scene, its loaded flag, a WebGPU device's limits); it can do anything the page can, so it needs the 'Use the mouse and keyboard' permission.",
        // Any script in a page the owner may be signed into: it can click, submit and send as they would.
        effect: "destructive",
        input: z.object({
            expression: required.describe('A JavaScript expression, e.g. "document.title" or "(async () => (await navigator.gpu.requestAdapter()).limits.maxTextureDimension2D)()".'),
            timeoutMs: z.number().int().min(1000).max(120_000).default(10_000).describe("How long it may run. Default 10000, at most 120000."),
        }),
        run: async ({ expression, timeoutMs }, scopes) => textResult(await evaluateInPage(web(), expression, timeoutMs, scopes)),
    }),
    tool({
        name: "browser_frames",
        description:
            "Measure how the current page really renders on this device's GPU: time `count` animation frames and answer the median, p95 and worst frame times with their fps, the hitches, and which GPU drew them (the WebGPU adapter and the WebGL renderer, so a software fallback shows). `until` waits for a condition first (\"window.game?.ready\"), polled once a frame for up to `waitMs`. The tab is brought to the front: a hidden tab draws nothing. Requires 'See the screen', and 'Use the mouse and keyboard' too when you pass `until`, which runs your expression in the page.",
        // Brings the tab to the front, and `until` is the agent's own script in the page.
        effect: "write",
        input: z.object({
            count: z.number().int().min(10).max(1000).default(DEFAULT_FRAMES).describe(`Frames to time. Default ${DEFAULT_FRAMES}; the timing stops after a minute regardless.`),
            until: required.optional().describe("A JavaScript expression that is true once the page is ready to measure. Omit to measure at once."),
            waitMs: z.number().int().min(0).max(120_000).default(DEFAULT_FRAMES_WAIT_MS).describe(`How long \`until\` may take to come true. Default ${DEFAULT_FRAMES_WAIT_MS}, at most 120000.`),
        }),
        run: async ({ count, until, waitMs }, scopes) => textResult(await measurePageFrames(web(), { count, until, waitMs }, scopes)),
    }),
];

export const browserTools = (web: () => Browser): McpTool<DeviceScopes>[] => [...navigationTools(web), ...actionTools(web), ...renderTools(web)];
