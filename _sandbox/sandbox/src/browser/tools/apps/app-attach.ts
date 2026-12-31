import { join } from "node:path";
import { z } from "zod";
import { errorMessage } from "@intentic/base/errors";
import { readTextIfExists } from "@intentic/base/fs";
import type { RpcMessage } from "../../../agent/tools/turn-mounts.js";
import { scanListeningPorts } from "../../../ports/port-scan.js";
import { parentPid } from "../../../system/resources/proc-stat.js";
import { OWNER_WINDOW_FLAG } from "../../sessions/owner-browser.js";
import type { Prepared } from "../backend/browser-backend.js";
import type { McpToolSchema } from "../browser-router.js";
import { DEFAULT_SCREEN_PROFILES, type GatedBrowser, onScreenBrowserOf, openScreenBrowser, type ScreenBrowserGate } from "./screen-browser-gate.js";

// A Chromium-based app running in this sandbox (an Electron app an agent builds or runs on the sandbox's desktop, a
// Chromium it started itself), driven through the `browser` server's own tools: `browser_connect` brings up one more
// @playwright/mcp backend, attached with --cdp-endpoint to the app's DevTools port, and every browser_* call naming no
// `account` (the calls the credential-free `web` browser would take) goes to it until `browser_disconnect`, a
// `browser_close`, or the turn's end; a call naming a signed-in account still reaches that account. So the agent reads the app as an
// accessibility snapshot and acts on it by ref, as on a page, instead of by desktop pixels.
// Detaching ends the backend's process and nothing else: an attached @playwright/mcp only disconnects from a browser it
// did not launch (its ownership "attached"; a CDP browser's close closes the socket), and the app keeps running.
// Only this sandbox's loopback is accepted, and never a port of the sandbox's own browsers: a signed-in profile's
// Chromium listens on loopback too, and the credential-free server attached to it would act as an account no grant gave
// this turn. That is a rule about what may be named, not a network boundary: whatever the agent forwards to a loopback
// port is its own doing.
// (2026-12-08) The sandbox's browser on the owner's screen, which bin/on-screen starts with a `_on-screen-` profile, is
// attached only through the site filter (screen-browser-gate.ts): off until the owner allows a site, then those sites'
// pages and the blank pages the agent opens, with a marker on each page it holds. A consent gate on these tools, not a
// containment boundary: the agent runs as root beside that profile.

const CONNECT_TOOL = "browser_connect";
const DISCONNECT_TOOL = "browser_disconnect";

/** The two tools an attachment answers itself; they take no `account`, attaching the default browser's calls. */
export const APP_TOOLS: ReadonlySet<string> = new Set([CONNECT_TOOL, DISCONNECT_TOOL]);

// The conversations whose turn has an app attached right now. Their `web` calls (naming no `account`) drive the app, so
// the browser session view, which opens the `web` window on any such call and waits 45 s on its port for a Chromium, is kept from
// showing a window that never comes (browser-session-hooks.ts, codex-browser-sessions.ts).
const attachedConversations = new Set<string>();

/** Whether a `web` tool call of this conversation's turn attaches, detaches or drives an app rather than the `web`
 * browser's own window. */
export const drivesApp = (conversationId: string | undefined, tool: string): boolean =>
    tool.endsWith(CONNECT_TOOL) || tool.endsWith(DISCONNECT_TOOL) || (conversationId !== undefined && attachedConversations.has(conversationId));

const CONNECT_SCHEMA: McpToolSchema = {
    name: CONNECT_TOOL,
    title: "Connect to an app",
    description:
        "Point this server's calls that name no `account` at a Chromium-based app running in this sandbox, through its " +
        "DevTools port: an Electron app you build or run on the sandbox's desktop, a Chromium you started, or this " +
        "sandbox's browser shown on the owner's screen (`on-screen --devtools` prints its port). browser_snapshot, browser_click and " +
        "the rest then act on its windows by ref, and browser_tabs lists them, until browser_disconnect or the end of the " +
        "turn; detaching never closes the app. Start the app with `--remote-debugging-port=<port>` (one already running " +
        "must be started again with it; as root Electron also needs `--no-sandbox`). Only this sandbox's loopback is " +
        "accepted. Answers with a snapshot of the app's current window. That browser on their screen is off until they allow " +
        "sites for agents (Sandbox ▸ Access ▸ Allowed): you then reach only its tabs on those sites and the blank tabs you " +
        "open, and the owner sees a marker on each page you hold.",
    inputSchema: {
        type: "object",
        properties: {
            endpoint: {
                type: "string",
                description:
                    'The app\'s DevTools port ("9222"), or its loopback URL ("http://127.0.0.1:9222", or the ' +
                    "ws://127.0.0.1:9222/devtools/browser/… it printed).",
            },
        },
        required: ["endpoint"],
    },
};

const DISCONNECT_SCHEMA: McpToolSchema = {
    name: DISCONNECT_TOOL,
    title: "Disconnect from the app",
    description:
        "Stop driving the app browser_connect attached to. The app keeps running; calls naming no `account` act in this " +
        "server's own browser again.",
    inputSchema: { type: "object", properties: {} },
};

const CLOSE_NOTE = "While browser_connect has an app attached, this call naming no `account` detaches from the app instead and leaves it running.";

const DescribedSchema = z.looseObject({ description: z.string().min(1) });

const withCloseNote = (tool: McpToolSchema): McpToolSchema => {
    const upstream = DescribedSchema.safeParse(tool).data?.description;
    return { ...tool, description: upstream === undefined ? CLOSE_NOTE : `${upstream}\n\n${CLOSE_NOTE}` };
};

// 127/8, localhost and ::1 as URL.hostname spells them; anchored, so `127.0.0.1.example.com` is not one.
const LOOPBACK_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/i;
const SCHEME = /^[a-z][a-z\d+.-]*:\/\//i;

/** Where an app's DevTools answers: a loopback host and the port it was started with. */
export interface AppEndpoint {
    readonly host: string;
    readonly port: number;
}

type Refusal = { readonly refusal: string };

/** The endpoint a `browser_connect` names (a port, `host:port`, or an http or ws URL), or why it is not one this sandbox
 * may connect. `localhost` is dialled as 127.0.0.1, where Chromium binds its DevTools port. */
export const appEndpointOf = (asked: string): AppEndpoint | Refusal => {
    const text = asked.trim();
    if (text === "") {
        return { refusal: `name the app's DevTools port in \`endpoint\` ("9222"), the one it was started with as --remote-debugging-port=9222` };
    }
    const spelled = /^\d+$/.test(text) ? `http://127.0.0.1:${text}` : SCHEME.test(text) ? text : `http://${text}`;
    if (!URL.canParse(spelled)) {
        return { refusal: `${text}: not a port or a URL; name the app's DevTools port ("9222") or http://127.0.0.1:9222` };
    }
    const url = new URL(spelled);
    if (url.protocol !== "http:" && url.protocol !== "ws:") {
        return { refusal: `${text}: a DevTools port speaks plain http and ws; name it as http://127.0.0.1:<port> or just the port` };
    }
    if (!LOOPBACK_HOST.test(url.hostname)) {
        return {
            refusal:
                `${text}: only an app running in this sandbox can be connected, at 127.0.0.1 or localhost; ${url.hostname} is not ` +
                `this sandbox's loopback. Start the app here with --remote-debugging-port=<port> and connect to that port.`,
        };
    }
    const port = Number(url.port);
    if (url.port === "" || !Number.isInteger(port) || port < 1 || port > 65_535) {
        return { refusal: `${text}: name the port the app was started with (--remote-debugging-port=<port>)` };
    }
    return { host: url.hostname.toLowerCase() === "localhost" ? "127.0.0.1" : url.hostname, port };
};

// Matches the CLI of every @playwright/mcp or blood-cdp-mcp backend, under pnpm's layout, npm's, or a custom binary path.
const PLAYWRIGHT_MCP = /[/\\]@playwright[/\\]mcp[/\\]/;
const BLOOD_CDP_MCP = /(?:^|[/\\])blood-cdp-mcp(?:\s|$)/;

const isAgentBrowserBackend = (command: string): boolean => {
    if (PLAYWRIGHT_MCP.test(command) || BLOOD_CDP_MCP.test(command)) {
        return true;
    }
    const configured = process.env["INTENTIC_BLOOD_MCP_BIN"]?.trim();
    return configured !== undefined && configured !== "" && (command === configured || command.startsWith(`${configured} `));
};

/** Why a listener whose command line is `commands[0]`, and its ancestors' after it, is one of the sandbox's own browsers
 * rather than an app; undefined for anything else. */
export const ownBrowserReason = (commands: readonly string[]): string | undefined => {
    if (commands[0]?.includes(OWNER_WINDOW_FLAG) === true) {
        return "it is the owner's own browser window, not an app";
    }
    if (commands.some(isAgentBrowserBackend)) {
        return (
            "it is one of this sandbox's own agent browsers (a turn's `web` browser or a signed-in account's), not an app. " +
            "A signed-in account is driven through the `browser` server's calls with its `account`"
        );
    }
    return undefined;
};

// Deep enough for an app started through a launcher (npx electron → node → electron).
const ANCESTRY_HOPS = 8;

/** The command line of whatever listens on `port`, then each of its ancestors'; empty when the scan cannot attribute the
 * port (nothing listens there, or it is outside this PID namespace). A process gone mid-walk ends it; any other read
 * failure throws, and the caller refuses the port. */
const listenerCommands = async (port: number, procRoot = "/proc"): Promise<readonly string[]> => {
    const listener = (await scanListeningPorts(procRoot)).find((entry) => entry.port === port);
    const commands: string[] = [];
    let pid = listener?.pid;
    for (let hop = 0; pid !== undefined && hop < ANCESTRY_HOPS; hop++) {
        const [cmdline, stat] = await Promise.all([
            readTextIfExists(join(procRoot, String(pid), "cmdline")),
            readTextIfExists(join(procRoot, String(pid), "stat")),
        ]);
        if (cmdline === undefined || stat === undefined) {
            break;
        }
        commands.push(cmdline.split("\0").filter(Boolean).join(" "));
        pid = parentPid(stat);
    }
    return commands;
};

const VersionSchema = z.looseObject({
    "Browser": z.string().optional(),
    "User-Agent": z.string().optional(),
    "webSocketDebuggerUrl": z.string().min(1),
});
const TargetsSchema = z.array(z.looseObject({ type: z.string() }));

/** What a DevTools endpoint said of itself: the browser socket a backend attaches to, the product, its windows. */
export interface ProbedApp {
    readonly socket: string;
    readonly product: string;
    readonly windows: number;
}

// Long enough for a busy container, short enough that a wrong port is said at once rather than after @playwright/mcp's
// own 30 s connect timeout.
const PROBE_TIMEOUT_MS = 3_000;

const fetchParsed = async <T>(url: string, schema: z.ZodType<T>): Promise<T> => {
    const response = await fetch(url, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    if (!response.ok) {
        throw new Error(`it answered ${String(response.status)}`);
    }
    const parsed = schema.safeParse(await response.json());
    if (!parsed.success) {
        throw new Error("it is not a DevTools endpoint");
    }
    return parsed.data;
};

const productOf = (version: z.infer<typeof VersionSchema>): string => {
    const electron = /Electron\/([\d.]+)/.exec(version["User-Agent"] ?? "")?.[1];
    return electron === undefined ? (version.Browser ?? "a Chromium-based app") : `Electron ${electron}`;
};

/** Asks the endpoint's DevTools HTTP door what it is, before any backend is paid for: a closed port, something that is
 * not DevTools, a socket pointing off this sandbox, or an app with no window yet is refused with what to do. */
export const probeApp = async (endpoint: AppEndpoint): Promise<ProbedApp | Refusal> => {
    const base = `http://${endpoint.host}:${String(endpoint.port)}`;
    // an endpoint that will not list its targets still has its browser socket; overlap the list fetch with /json/version.
    const targetsPromise = fetchParsed(`${base}/json/list`, TargetsSchema).catch(() => undefined);
    let version: z.infer<typeof VersionSchema>;
    try {
        version = await fetchParsed(`${base}/json/version`, VersionSchema);
    } catch (error) {
        return {
            refusal:
                `${base}: no app's DevTools answered there (${errorMessage(error)}). Start the app with ` +
                `--remote-debugging-port=${String(endpoint.port)} (one already running must be quit and started again with it), ` +
                `give it a moment, then connect.`,
        };
    }
    const socket = version.webSocketDebuggerUrl;
    if (!URL.canParse(socket) || !LOOPBACK_HOST.test(new URL(socket).hostname)) {
        return { refusal: `${base}: its DevTools socket is ${socket}, which is not on this sandbox's loopback.` };
    }
    const targets = await targetsPromise;
    const windows = targets?.filter((target) => target.type === "page").length ?? 0;
    const product = productOf(version);
    if (targets !== undefined && windows === 0) {
        return { refusal: `${product} at ${base} has no window open yet: give it a moment to open one, then connect again.` };
    }
    return { socket, product, windows };
};

/** What an attachment needs of its router: a line to one backend, brought up if it is not; ending one backend's process;
 * and whether the turn's browsers are closed. */
export interface AttachRouter {
    readonly line: (
        owner: string,
        port: number,
        clientId: RpcMessage["id"],
        signal: AbortSignal | undefined,
    ) => Promise<{ readonly send: (params: NonNullable<RpcMessage["params"]>) => Promise<RpcMessage> } | Refusal>;
    readonly end: (owner: string) => void;
    readonly closed: () => boolean;
}

export interface AttachDeps {
    // The backend for one attached app's browser socket (browser-tools.ts prepareAttachedApp).
    readonly attach: (socket: string) => Promise<Prepared>;
    // The gate of the browser on the owner's screen (screen-browser-gate.ts); absent, that browser is refused.
    readonly screenBrowser?: ScreenBrowserGate | undefined;
    // Whatever listens on a port, then its ancestors' command lines (listenerCommands); tests stand one in.
    readonly commandsOf?: (port: number) => Promise<readonly string[]>;
    // The conversation whose turn holds the router, told apart while an app is attached (drivesApp).
    readonly conversationId?: string | undefined;
}

/** One router's attached app, if any: where its calls go, the backend it brings up, and the three tools it answers. */
export interface AppAttachment {
    // The backend key every browser_* call goes to while an app is attached; undefined while none is.
    readonly owner: () => string | undefined;
    // The attached backend's reservation, for the router's owner table; it reserves no port of its own.
    readonly reserved: (owner: string) => { readonly port: number } | undefined;
    // The attached backend's spec when `owner` is its key; undefined for every other owner.
    readonly prepare: (owner: string) => Promise<Prepared> | undefined;
    // Answers browser_connect, browser_disconnect, and browser_close while an app is attached, under the call's id;
    // undefined for any other call.
    readonly handle: (message: RpcMessage, router: AttachRouter, signal?: AbortSignal) => Promise<RpcMessage | undefined>;
    // A backend's answer with what the owner's browser's filter has to tell the agent put before it (a page taken out
    // of its reach); the answer as it came otherwise.
    readonly noted: (answer: RpcMessage) => RpcMessage;
    // The listed tools with browser_connect and browser_disconnect added and browser_close saying what it does here.
    readonly tools: (listed: readonly McpToolSchema[]) => McpToolSchema[];
    // The router closed with its turn: whatever was attached is no longer.
    readonly close: () => void;
}

const textAnswer = (text: string): RpcMessage => ({ jsonrpc: "2.0", result: { content: [{ type: "text", text }] } });

// A refusal is a tool result the model reads, as the router's own are.
const refusalAnswer = (text: string): RpcMessage => ({ jsonrpc: "2.0", result: { content: [{ type: "text", text }], isError: true } });

const AnswerSchema = z.looseObject({
    content: z.array(z.looseObject({ type: z.string(), text: z.string().optional() })),
    isError: z.boolean().optional(),
});

// The answer's text when it failed, undefined when it carries a result.
const failureOf = (answer: RpcMessage): string | undefined => {
    if (answer.error !== undefined) {
        return z.looseObject({ message: z.string() }).safeParse(answer.error).data?.message ?? JSON.stringify(answer.error);
    }
    const result = AnswerSchema.safeParse(answer.result);
    if (!result.success) {
        return "the backend answered nothing readable";
    }
    return result.data.isError === true ? result.data.content.map((block) => block.text ?? "").join("\n") : undefined;
};

// The answer with one text block before the backend's own.
const headed = (answer: RpcMessage, text: string): RpcMessage => {
    const result = AnswerSchema.parse(answer.result);
    return { ...answer, result: { ...result, content: [{ type: "text", text }, ...result.content] } };
};

// A port as a number or a string, read as the string appEndpointOf parses.
const ConnectArgsSchema = z.looseObject({ endpoint: z.union([z.string(), z.number().int().transform(String)]) });

interface Attached {
    readonly key: string;
    readonly endpoint: AppEndpoint;
    readonly socket: string;
    readonly product: string;
    // The browser on the owner's screen, behind its site filter; undefined for any other app.
    readonly gated: GatedBrowser | undefined;
}

const where = (endpoint: AppEndpoint): string => `${endpoint.host}:${String(endpoint.port)}`;

// Whether the port may be connected, and whether it is the sandbox's browser on the owner's screen (`onScreen`), or why it is
// not an app's (one of the sandbox's own browsers). A scan that fails refuses rather than letting an unvetted port
// through; a port it cannot attribute to a process here is none of the sandbox's own, which all run in this PID namespace.
const ownerVetted = async (
    endpoint: AppEndpoint,
    commandsOf: (port: number) => Promise<readonly string[]>,
    profilesDir: string,
): Promise<{ readonly onScreen: boolean } | Refusal> => {
    try {
        const commands = await commandsOf(endpoint.port);
        const own = ownBrowserReason(commands);
        if (own !== undefined) {
            return { refusal: `${where(endpoint)}: ${own}.` };
        }
        return { onScreen: onScreenBrowserOf(commands, profilesDir) !== undefined };
    } catch (error) {
        return { refusal: `${where(endpoint)}: could not tell what listens there (${errorMessage(error)}), so it was not connected.` };
    }
};

interface VettedApp {
    readonly endpoint: AppEndpoint;
    readonly probed: ProbedApp;
    readonly onScreen: boolean;
}

// The app a browser_connect names, vetted and probed, or why it goes nowhere: all of it before any backend is paid for.
const appOf = async (message: RpcMessage, commandsOf: (port: number) => Promise<readonly string[]>, profilesDir: string): Promise<VettedApp | Refusal> => {
    const endpoint = appEndpointOf(ConnectArgsSchema.safeParse(message.params?.["arguments"]).data?.endpoint ?? "");
    if ("refusal" in endpoint) {
        return endpoint;
    }
    const vetted = await ownerVetted(endpoint, commandsOf, profilesDir);
    if ("refusal" in vetted) {
        return vetted;
    }
    const probed = await probeApp(endpoint);
    return "refusal" in probed ? probed : { endpoint, probed, onScreen: vetted.onScreen };
};

const connectedNote = (probed: ProbedApp, endpoint: AppEndpoint, gated: GatedBrowser | undefined): string =>
    gated === undefined
        ? `### Connected\nThe browser_* calls on this server that name no \`account\` now drive ${probed.product} at ${where(endpoint)} ` +
          `(${probed.windows === 1 ? "1 window" : `${String(probed.windows)} windows`}), not this server's own browser, until ` +
          `browser_disconnect or the end of the turn; neither closes the app. browser_tabs lists and selects its windows. Its ` +
          `current window:`
        : `### Connected\nThe browser_* calls on this server that name no \`account\` now drive this sandbox's browser on the owner's screen (${probed.product}) at ` +
          `${where(endpoint)}, for the sites they let agents use: ${gated.sites.join(", ")}. You see only its tabs on those ` +
          `sites and the blank tabs you open; any other site is refused, a tab that leaves those sites is taken out of your ` +
          `reach, and the owner sees a marker on each page you hold. It keeps their sign-ins: act there only for what they ` +
          `asked. Until browser_disconnect or the end of the turn; neither closes the browser. Its current window:`;

const disconnectedAnswer = (was: Attached | undefined, verb: string): RpcMessage =>
    textAnswer(
        was === undefined
            ? `No app is connected; this server's calls naming no \`account\` act on its own browser.`
            : `### Disconnected\n${verb} ${was.product} at ${where(was.endpoint)}; the app keeps running. This server's ` +
                  `calls naming no \`account\` act on its own browser again.`,
    );

const withAppTools = (listed: readonly McpToolSchema[]): McpToolSchema[] => [
    ...listed.map((tool) => (tool.name === "browser_close" ? withCloseNote(tool) : tool)),
    ...(listed.some((tool) => tool.name === CONNECT_TOOL) ? [] : [CONNECT_SCHEMA, DISCONNECT_SCHEMA]),
];

export const createAppAttachment = (deps: AttachDeps): AppAttachment => {
    let current: Attached | undefined;
    const commandsOf = deps.commandsOf ?? ((port: number) => listenerCommands(port));

    const attachedAs = (attached: Attached | undefined): void => {
        // The owner's browser's filter lives as long as its attachment.
        if (current?.gated !== undefined && current.gated !== attached?.gated) {
            current.gated.close();
        }
        current = attached;
        if (deps.conversationId === undefined) {
            return;
        }
        if (attached === undefined) {
            attachedConversations.delete(deps.conversationId);
        } else {
            attachedConversations.add(deps.conversationId);
        }
    };

    const detach = (router: AttachRouter): Attached | undefined => {
        const was = current;
        attachedAs(undefined);
        if (was !== undefined) {
            router.end(was.key);
        }
        return was;
    };

    const connect = async (message: RpcMessage, router: AttachRouter, signal: AbortSignal | undefined): Promise<RpcMessage> => {
        if (router.closed()) {
            return refusalAnswer("this turn's browsers are already closed");
        }
        const app = await appOf(message, commandsOf, deps.screenBrowser?.profilesDir ?? DEFAULT_SCREEN_PROFILES);
        if ("refusal" in app) {
            return refusalAnswer(app.refusal);
        }
        const { endpoint, probed } = app;
        const key = `app@${where(endpoint)}`;
        // The owner's browser starts over on each connect, so a second one reads their list as it stands now.
        if (current?.key !== key || app.onScreen) {
            detach(router);
        }
        const gated = app.onScreen ? await openScreenBrowser(deps.screenBrowser, probed.socket) : undefined;
        if (gated !== undefined && "refusal" in gated) {
            return refusalAnswer(gated.refusal);
        }
        attachedAs({ key, endpoint, socket: gated?.socket ?? probed.socket, product: probed.product, gated });
        const line = await router.line(key, endpoint.port, message.id, signal);
        const answer = "refusal" in line ? refusalAnswer(line.refusal) : await line.send({ name: "browser_snapshot", arguments: {} });
        const failed = failureOf(answer);
        if (failed !== undefined) {
            detach(router);
            return refusalAnswer(`Could not attach to ${probed.product} at ${where(endpoint)}: ${failed}`);
        }
        return headed(answer, connectedNote(probed, endpoint, gated));
    };

    const answerOf = async (message: RpcMessage, router: AttachRouter, signal: AbortSignal | undefined): Promise<RpcMessage | undefined> => {
        switch (message.params?.["name"]) {
            case CONNECT_TOOL:
                return connect(message, router, signal);
            case DISCONNECT_TOOL:
                return disconnectedAnswer(detach(router), "Detached from");
            case "browser_close":
                return current === undefined ? undefined : disconnectedAnswer(detach(router), "browser_close detached from");
            default:
                return undefined;
        }
    };

    return {
        owner: () => current?.key,
        reserved: (owner) => (current?.key === owner ? { port: current.endpoint.port } : undefined),
        prepare: (owner) => (current?.key === owner ? deps.attach(current.socket) : undefined),
        handle: async (message, router, signal) => {
            const answer = await answerOf(message, router, signal);
            return answer === undefined ? undefined : { ...answer, id: message.id ?? null };
        },
        tools: withAppTools,
        noted: (answer) => {
            const notes = current?.gated?.notes() ?? [];
            return notes.length === 0 || !AnswerSchema.safeParse(answer.result).success ? answer : headed(answer, notes.join("\n"));
        },
        close: () => attachedAs(undefined),
    };
};

/** A router that offers no browser_connect, and a call no attached app stands in for: it routes nothing, answers
 * nothing, and lists the tools as they came. */
export const INERT_ATTACHMENT: AppAttachment = {
    owner: () => undefined,
    reserved: () => undefined,
    prepare: () => undefined,
    handle: async () => undefined,
    tools: (listed) => [...listed],
    noted: (answer) => answer,
    close: () => undefined,
};

/** The router's attachment: a live one where `attach` is given, an inert one otherwise, so the router asks it the same
 * questions either way. */
export const appAttachmentOf = (attach: AttachDeps["attach"] | undefined, conversationId?: string, screenBrowser?: ScreenBrowserGate): AppAttachment =>
    attach === undefined ? INERT_ATTACHMENT : createAppAttachment({ attach, conversationId, screenBrowser });
