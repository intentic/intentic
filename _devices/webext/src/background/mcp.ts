import { errorMessage } from "@intentic/base/errors";
import { SOURCE_LIMIT } from "@intentic/browser/user-scripts";
import { createMcpServer, type McpTool, textResult, tool } from "@intentic/sandbox-contract/peer-mcp-server";
import { WEBEXT_TICKET_TOOL } from "@intentic/sandbox-contract/webext";
// Named imports rather than the `z` namespace: the namespace keeps zod's 60 locales (~250 kB) in this store-shipped
// bundle, which the bundler can otherwise drop. _devices/webext/scripts/size-budget.mjs holds the ceiling.
import { array, boolean, enum as zEnum, number, object, string } from "zod";
import { record } from "./audit.js";
import { KIT_TOOLS } from "./kits/index.js";
import { RefusedError } from "./policy.js";
import type { SandboxKey } from "./store.js";
import { askAccess, describeAccess } from "./tools/access.js";
import { click, fill, MAX_WAIT_SECONDS, openUrl, pressKey, readable, screenshot, scroll, selectOption, snapshot, waitFor } from "./tools/page.js";
import { lendSite } from "./tools/lend.js";
import { connectSite } from "./tools/session.js";
import { listTabs, selectTab } from "./tools/tabs.js";
import { describeScripts, installScript, removeScript, scriptLogs, toggleScript, tryScript, updateScript } from "./tools/scripts.js";
import { typeTicket } from "./tools/ticket.js";
import { MEDIA_TOOLS } from "./tools/media-tools.js";

/* The peer MCP server dispatches the connected browser's tool surface. */

// Built lazily on the first MCP message so waking the MV3 worker for popup opens, alarms, or passwords never pays
// for constructing ~25 zod schemas.
let cachedTools: readonly McpTool<SandboxKey>[] | undefined;
const tools = (): readonly McpTool<SandboxKey>[] => {
    if (cachedTools !== undefined) {
        return cachedTools;
    }
    const NO_ARGS = object({});
    const required = string().min(1);
    // Which tab to work in. Absent = the agent's own tab, in front in its window (agent-window.ts), or the tab in front of
    // the person when they chose to have it work there. An id comes from `tabs`, and naming one of the person's tabs is how
    // the agent works on a page they already have open, where it is, without bringing it forward.
    const tab = number().int().optional().describe("Which tab, from `tabs`. Omit for your own tab, the one `open` loaded.");
    // A user script's whole text, its `// ==UserScript==` header included: what the person reviews is what runs.
    const source = string()
        .min(1)
        .max(SOURCE_LIMIT)
        .describe("The script's whole text, `// ==UserScript==` header included, exactly as the file in your sandbox holds it.");
    const filePath = string().max(200).optional().describe("Where that file is in your sandbox, e.g. userscripts/pr-sizes.user.js. Shown to the person beside the code.");
    const scriptId = required.describe("The script's id, from `scripts`.");

    // Every tool runs for the sandbox whose socket the call came over (`from`, link.ts): with that sandbox's switches, in
    // that sandbox's agent window, and reporting to that sandbox only.
    cachedTools = [
    tool({
        name: "describe",
        description:
            "Which browser this is, how many tabs are open, and exactly which sites you are allowed to work on and whether each is read-only. This is the person's own browser: call it before your first action here, and only once you know the task needs their session. A site the sandbox holds its own signed-in account for goes through that account's browser instead.",
        effect: "read",
        input: NO_ARGS,
        run: async (_, from) => textResult(await describeAccess(from)),
    }),
    tool({
        name: "tabs",
        description:
            "Every tab open in this browser: yours, in your own window, and the person's, with the one in front of each window marked. Sites you have not been allowed on are listed without their address, which is the person's privacy rather than a fault. Pass `select` to switch between your own tabs; one of the person's is never brought forward, so name it with `tab` instead.",
        // Listing reads, but `select` brings a tab to the front.
        effect: "write",
        input: object({ select: number().int().optional().describe("A tab id to switch to. Omit to just list them.") }),
        run: async ({ select }, from) => textResult(select === undefined ? await listTabs(from) : await selectTab(select, from)),
    }),
    tool({
        name: "open",
        description:
            "Point your tab at a URL and answer with the page once it has loaded (read as it stands after 10s if it is still loading). Pages open in a window of your own, behind the person's, so what they are doing is never taken over (unless they chose to have you work in their tab). Anyone may open a tab; READING what lands there needs the site to be allowed, and the answer says so plainly when it is not.",
        effect: "write",
        input: object({
            url: required.describe("The page to open. A bare host like example.com is fine."),
            tab: zEnum(["current", "new"]).default("current").describe("Reuse your tab, or open another beside it."),
        }),
        run: async ({ url, tab: where }, from) => textResult(await openUrl(from, url, where)),
    }),
    tool({
        name: "snapshot",
        description:
            "What the page shows right now: every element you can click or type into, each with a reference like [e12]. Take one before acting. References die with the page — one from an older snapshot is refused rather than clicking whatever now sits in that slot.",
        effect: "read",
        input: object({ tab }),
        run: async ({ tab: id }, from) => textResult(await snapshot(from, id)),
    }),
    tool({
        name: "read",
        description:
            "The page as readable text — what a person would get by selecting all of it. Use this to ANSWER questions about a page; use snapshot when you intend to act on it.",
        effect: "read",
        input: object({ tab }),
        run: async ({ tab: id }, from) => textResult(await readable(from, id)),
    }),
    tool({
        name: "click",
        description:
            "Click an element by its [e…] reference. Answers with what happened and the page as it stands afterwards: if the page moved to another address or loaded a new one (a Send that opens a new conversation), it says so and earlier references are stale. An answer starting UNKNOWN means the page gave no sign either way: read the page it shows before clicking again, or you may do it twice. On a page that deals in passwords, money or deletion, the person is asked in their own browser first.",
        effect: "destructive",
        input: object({ ref: required, tab }),
        run: async ({ ref, tab: id }, from) => textResult(await click(from, ref, id)),
    }),
    tool({
        name: "fill",
        description:
            "Type into a field by its [e…] reference: replaces what is there, the way the page's own code hears typing or a paste, rich text editors included (a chat composer), then reads the field back. If the field does not hold the text afterwards it says so and nothing is submitted. `submit` presses Enter afterwards, which is the half that gets confirmed. Answers as click does, including UNKNOWN when the page gave no sign.",
        // Replaces what the field held, and `submit` sends the form.
        effect: "destructive",
        input: object({
            ref: required,
            text: string(),
            submit: boolean().default(false).describe("Submit the form after typing. Default false."),
            tab,
        }),
        run: async ({ ref, text, submit, tab: id }, from) => textResult(await fill(from, ref, text, submit, id)),
    }),
    tool({
        name: "select_option",
        description: "Choose in a dropdown by its [e…] reference. Values match either the option's value or the label you can see in the snapshot. Answers as click does when the choice moves the page.",
        // Another choice undoes it; nothing typed is lost, unlike fill.
        effect: "write",
        input: object({ ref: required, values: array(required).min(1), tab }),
        run: async ({ ref, values, tab: id }, from) => textResult(await selectOption(from, ref, values, id)),
    }),
    tool({
        name: "key",
        description: 'Press a key for the page as a whole: "Enter", "Escape", "PageDown". For typing into a field use fill. Answers as click does: whether the page moved, or UNKNOWN when it gave no sign.',
        // Enter submits and Delete deletes, whatever has focus.
        effect: "destructive",
        input: object({ key: required, tab }),
        run: async ({ key, tab: id }, from) => textResult(await pressKey(from, key, id)),
    }),
    tool({
        name: "scroll",
        description: "Scroll the page, when what you need has not been rendered into the snapshot yet. Counts as reading, not acting.",
        // Moves the person's own view and renders more of the page, so a snapshot beside it would race.
        effect: "write",
        input: object({
            direction: zEnum(["up", "down", "left", "right"]).default("down"),
            amount: number().int().min(1).max(10).default(1).describe("Roughly this many screens."),
            tab,
        }),
        run: async ({ direction, amount, tab: id }, from) => textResult(await scroll(from, direction, amount, id)),
    }),
    tool({
        name: "wait_for",
        description:
            "Wait, in one call, until the page is the way you expect, instead of guessing at a delay or polling. Give any of: `text` to appear, `textGone` to disappear, `quietFor` seconds of the page not changing at all; every one you give must hold at the same moment. After a submit that starts something slow (an image or a video being generated, a long answer, an export), wait with `quietFor` of about 20 (a generating preview can pause for several seconds mid-way) and a long `seconds` (up to 540): it answers as soon as the page settles. Then snapshot, and if it is still generating, wait again. When you know what the finished page says, `text` or `textGone` is sharper. A long `seconds` costs nothing, since the call returns the moment the conditions hold. Answers with which conditions held and after how long, then the page; a timeout is an answer too, saying what was still not so and what kept changing, with the page as it stands.",
        effect: "read",
        input: object({
            text: required.optional().describe("Wait until this text is on the page."),
            textGone: required.optional().describe("Wait until this text is no longer on the page."),
            quietFor: number()
                .int()
                .min(1)
                .max(60)
                .optional()
                .describe(
                    "Wait until the page has not changed for this many seconds: nothing added, removed, retyped or restyled. For a long job you have no text for. Your window sits behind the person's, so a page that changes only from animation frames looks still there: when the finished page has a marker, text or textGone is surer.",
                ),
            seconds: number()
                .int()
                .min(1)
                .max(MAX_WAIT_SECONDS)
                .default(15)
                .describe(`The most to wait, up to ${MAX_WAIT_SECONDS} (9 minutes). Default 15. A job that takes minutes needs minutes here.`),
            tab,
        })
            .refine((args) => args.text !== undefined || args.textGone !== undefined || args.quietFor !== undefined, {
                error: `Say what to wait for: "text" to appear, "textGone" to disappear, or "quietFor" seconds of the page not changing.`,
                path: ["text"],
            })
            .refine((args) => args.quietFor === undefined || args.quietFor < args.seconds, {
                error: `"quietFor" must be shorter than "seconds", or the page could never be still for long enough within the wait: raise "seconds" (up to ${MAX_WAIT_SECONDS}).`,
                path: ["quietFor"],
            }),
        run: async ({ text, textGone, quietFor, seconds, tab: id }, from) => textResult(await waitFor(from, { text, textGone, quietFor, seconds }, id)),
    }),
    tool({
        name: "screenshot",
        description:
            "The page as an image: your own tab, or `tab` when that tab is the one showing in its window (a screenshot is of what a window shows). For canvas apps, maps and PDF viewers, where the page's own structure says nothing. Needs its own switch on this browser's card, which is off unless the owner turned it on.",
        effect: "read",
        input: object({ tab }),
        run: async ({ tab: id }, from) => {
            const shot = await screenshot(from, id);
            return { content: [{ type: "image", data: shot.data, mimeType: shot.mimeType }], isError: false };
        },
    }),
    tool({
        name: "ask_access",
        description:
            "Ask the person to allow this browser's agent on a site. Their extension lights up with your reason; only they can grant it, because the browser refuses a permission that was not asked for by a person's own click. Call this and STOP — do not look for another way onto the site.",
        // Replaces whatever request was already pending: there is one at a time.
        effect: "write",
        input: object({
            origin: required.describe(`The site, as a host or an origin: "github.com" or "https://github.com".`),
            reason: required.describe("Why you need it, in one plain sentence. They read this."),
        }),
        run: async ({ origin, reason }, from) => textResult(await askAccess(from, origin, reason)),
    }),
    tool({
        name: "connect_site",
        description:
            "Hand THIS site's signed-in session to the sandbox's own browser, so work can carry on after this browser is closed. Needs the owner's click in their browser every time, and a switch on this card. You never see what moved. Say plainly what it means before offering it: the sandbox will be signed in as them, and some sites end a session that starts appearing from a second place.",
        effect: "destructive",
        input: object({
            account: required.describe("An existing connected-browser account in the sandbox, the one this session should land in."),
            tab,
        }),
        run: async ({ account, tab: id }, from) => textResult(await connectSite(from, account, id)),
    }),
    tool({
        name: "lend_site",
        description:
            "Borrow a sandbox account's sign-in for THIS site into this browser, so the owner can finish a step no remote browser can do: a passkey, a hardware security key, an SSO or a bank that checks the device. Needs the owner's click every time, and the same switch as connect_site. Reach for this when you are stuck on such a step, not as a shortcut — and tell them to hand the session back with connect_site when they are done, or the sandbox keeps the older one.",
        effect: "destructive",
        input: object({
            account: required.describe("The connected-browser account in the sandbox whose session should be borrowed."),
            tab,
        }),
        run: async ({ account, tab: id }, from) => textResult(await lendSite(from, account, id)),
    }),
    tool({
        name: "scripts",
        description:
            "The user scripts installed in this browser: yours with their ids, each running or why not, and any install still waiting for the person. Scripts are code you write that the person installs from their extension; they run on every visit to their sites, with you gone. Needs the card's scripts switch.",
        effect: "read",
        input: NO_ARGS,
        run: async (_, from) => textResult(await describeScripts(from)),
    }),
    tool({
        name: "script_try",
        description:
            "Run a script you are writing once, on a page, and read what it did: what it returned, what it threw, what it logged with intentic.log. Nothing is installed and nothing persists. Runs as an installed script would (its own world, reaching only that site and the hosts its @connect names), on a site in read-and-act mode. The person is asked first, once per site for a while unless they chose otherwise.",
        effect: "destructive",
        input: object({
            source,
            settle: number().min(0).max(10).default(0.5).describe("Seconds to keep collecting its log after it returns, for what it does later. Default 0.5."),
            tab,
        }),
        run: async ({ source: code, settle, tab: id }, from) => textResult(await tryScript(from, code, settle, id)),
    }),
    tool({
        name: "script_install",
        description:
            "Ask the person to install a user script: their extension shows its code, its sites and the hosts it may reach, and only their click installs it. It then runs on every page its @match names until they or you turn it off. Every @match must be a site you may click and type on. Answers once they decide, or after two minutes that it is still waiting for them.",
        effect: "write",
        input: object({ source, from: filePath }),
        run: async ({ source: code, from: path }, from) => textResult(await installScript(from, code, path)),
    }),
    tool({
        name: "script_update",
        description:
            "Replace one of your installed scripts' code. The person reviews the change like an install, as a diff, unless they let you update that script without asking and its sites and hosts stay within what they allowed.",
        effect: "write",
        input: object({ id: scriptId, source, from: filePath }),
        run: async ({ id, source: code, from: path }, from) => textResult(await updateScript(from, id, code, path)),
    }),
    tool({
        name: "script_toggle",
        description: "Turn one of your installed scripts off, or back on. One the person turned off stays off until they turn it on.",
        effect: "write",
        input: object({ id: scriptId, on: boolean() }),
        run: async ({ id, on }, from) => textResult(await toggleScript(from, id, on)),
    }),
    tool({
        name: "script_remove",
        description: "Remove one of your installed scripts from this browser, with its log and what it kept in intentic.storage.",
        effect: "destructive",
        input: object({ id: scriptId }),
        run: async ({ id }, from) => textResult(await removeScript(from, id)),
    }),
    tool({
        name: "script_logs",
        description:
            "What one of your installed scripts logged on the pages it ran on, newest first: every uncaught error, and every intentic.log, warn and error line. The way to see a script work, or fail, after you are gone.",
        effect: "read",
        input: object({ id: scriptId, clear: boolean().default(false).describe("Empty the log after reading it.") }),
        run: async ({ id, clear }, from) => textResult(await scriptLogs(from, id, clear)),
    }),
    tool({
        name: WEBEXT_TICKET_TOOL,
        description:
            "Type a stored secret the sandbox holds into the field in focus in your tab, for a ticket only the sandbox issues: the sandbox's own type_secret calls this, and an agent's mount of this browser never lists it. Answers where it typed, never the value.",
        // A typed secret reaches the page, and nothing takes it back.
        effect: "destructive",
        // The ticket and nothing else: the arguments are what the activity list records.
        input: object({ ticket: required }),
        run: async ({ ticket }, from) => {
            const typed = await typeTicket(from, ticket);
            return { ...textResult(`Typed the secret into the focused ${typed.field} field on ${typed.host}.`), structuredContent: { host: typed.host, field: typed.field } };
        },
    }),
    ...KIT_TOOLS,
    ...MEDIA_TOOLS,
    ];
    return cachedTools;
};

// One MCP server per sandbox, only so the activity list can say whose agent made each call: the audit hook is told the
// call, not who placed it. Built on a sandbox's first call and kept for the worker's life, which is short.
type McpHandler = ReturnType<typeof createMcpServer<SandboxKey>>;
const servers = new Map<SandboxKey, McpHandler>();
const serverFor = (from: SandboxKey): McpHandler => {
    const known = servers.get(from);
    if (known !== undefined) {
        return known;
    }
    const server = createMcpServer<SandboxKey>({
        serverInfo: () => ({ name: "intentic-webext", version: chrome.runtime.getManifest().version }),
        tools: tools(),
        noSuchTool: (name) => `This browser has no tool called "${name}".`,
        refused: (error) => error instanceof RefusedError,
        errorMessage,
        audit: ({ tool: name, args, ok, failure }) =>
            record(from, name, args, ok, failure === undefined ? undefined : `${failure.refused ? "refused" : "failed"}: ${failure.message}`),
    });
    servers.set(from, server);
    return server;
};

// Handle one JSON-RPC message from sandbox `from`. Nothing else rides beside the arguments: the grant lives in storage,
// read per call.
export const handleMcpMessage: McpHandler = async (message, from) => await serverFor(from)(message, from);
