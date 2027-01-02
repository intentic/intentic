import { createBackoff } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { dialPeer, PEER_LINK_BACKOFF, type PeerLink, peerLinkSilenceMs } from "@intentic/sandbox-contract/peer-dial";
import { createMcpServer } from "@intentic/sandbox-contract/peer-mcp-server";
import {
    redeemPairing,
    WEBEXT_HEARTBEAT_MS,
    webextConnectUrl,
    webextContract,
    webextGrantsChangedUrl,
    WebExtPresentationSchema,
    webextPresentationUrl,
    type WebExtScopes,
    WebExtScopesSchema,
} from "@intentic/sandbox-contract/webext";
import { implement } from "@orpc/server";
import { RPCHandler } from "@orpc/server/websocket";
import { appBrowser, appForSandboxes, type AskApp } from "./app.js";
import { Refused } from "./consent.js";
import { sandboxLeave } from "./sandbox-consent.js";
import { factsOf, type SandboxDesk, type SandboxTool, sandboxTools } from "./sandbox-tools.js";
import { BROWSER_SERVER, failureWords } from "./tools.js";

// THE SANDBOXES INTENTIC BROWSER IS PAIRED WITH. This process dials each one and answers it as the browser extension does
// (`_devices/webext`, background/link.ts), so a sandbox needs nothing new to have this browser among its owner's. The app
// keeps the pairings and hands over the whole list each time it changes; nothing of them is kept here. A socket serves its
// own sandbox only: the desk behind it holds that sandbox's switches and the tabs its agents opened.

export interface PairedSandbox {
    readonly url: string;
    readonly token: string;
    readonly name?: string | undefined;
}

export interface SandboxLinksOptions {
    readonly ask: AskApp;
    // The app's own version, `1.468.2`.
    readonly version: string;
    readonly log: (line: string) => void;
    // What its agents can do beside what this package holds: one site's whole job in a call.
    readonly tools?: readonly SandboxTool[] | undefined;
    // How long a dropped link waits between tries; a test's is shorter.
    readonly backoff?: Parameters<typeof createBackoff>[0] | undefined;
}

export interface SandboxLinks {
    // The whole list, as the app keeps it: a new one is dialled, one gone is let go, one with another token is dialled anew.
    readonly follow: (sandboxes: readonly PairedSandbox[]) => void;
    // Redeems a pairing code the person said yes to, and tells the app what came of it.
    readonly pair: (pairing: PairedSandbox) => Promise<void>;
    // What agents may do in the browser changed: every sandbox is told, so an agent waiting on a yes goes on at once.
    readonly changed: () => void;
    // The sandboxes' own origins, which no agent may work on.
    readonly origins: () => readonly string[];
    readonly close: () => void;
}

const SYSTEMS: Readonly<Record<string, string>> = { win32: `Windows`, darwin: `macOS`, linux: `Linux` };

/** What this browser is called, as a person says it: `Intentic app 1.468 on Windows`. */
const calledOn = (version: string, platform: string): string =>
    `Intentic app ${version.split(`.`).slice(0, 2).join(`.`)} on ${SYSTEMS[platform] ?? platform}`;

// How long telling a sandbox something, or reading its name, may take: both can go unanswered and nothing is lost.
const TELL_TIMEOUT_MS = 10_000;

const asBrowser = ({ token }: PairedSandbox): RequestInit => ({
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(TELL_TIMEOUT_MS),
});

// What the sandbox calls itself; undefined where it does not say.
const nameOf = async (sandbox: PairedSandbox): Promise<string | undefined> => {
    try {
        const response = await fetch(webextPresentationUrl(sandbox.url), asBrowser(sandbox));
        return response.ok ? (WebExtPresentationSchema.safeParse(await response.json()).data?.name ?? undefined) : undefined;
    } catch {
        // out of reach is the same as a sandbox too old to say: the name it was paired with stays
        return undefined;
    }
};

const sayChanged = (sandbox: PairedSandbox): void => {
    // best-effort; the sandbox reads this browser's sites again by itself anyway
    void fetch(webextGrantsChangedUrl(sandbox.url), { method: `POST`, ...asBrowser(sandbox) }).catch(() => undefined);
};

const respond = (version: string, log: (line: string) => void, more: readonly SandboxTool[]) =>
    createMcpServer<SandboxDesk>({
        serverInfo: () => ({ name: BROWSER_SERVER, version }),
        tools: sandboxTools(more, log),
        noSuchTool: (name) => `The Intentic app's browser has no tool "${name}".`,
        refused: (error) => error instanceof Refused,
        errorMessage: failureWords,
        audit: ({ tool, ok }) => log(`browser, for a sandbox: ${tool} ${ok ? `done` : `not done`}`),
    });

const routerFor = (desk: SandboxDesk, scopes: { now: WebExtScopes }, mcp: ReturnType<typeof respond>) => {
    const os = implement(webextContract);
    return os.router({
        describe: os.describe.handler(() => factsOf(desk)),
        setScopes: os.setScopes.handler(({ input }) => {
            scopes.now = input;
            return { ok: true };
        }),
        ping: os.ping.handler(() => ({ ok: true })),
        mcp: os.mcp.handler(({ input }) => mcp(input, desk)),
        // Asked only of a browser whose facts list it, and these do not: a sign-in's landing is watched for by the machine
        // agent, where the person runs one.
        catchLoopback: os.catchLoopback.handler(async function* () {
            yield { type: `busy`, reason: `The Intentic app's browser does not watch for a sign-in's landing.` };
        }),
    });
};

interface Held {
    readonly token: string;
    readonly link: PeerLink;
}

export const createSandboxLinks = ({ ask, version, log, tools = [], backoff = PEER_LINK_BACKOFF }: SandboxLinksOptions): SandboxLinks => {
    const browser = appBrowser(ask);
    const app = appForSandboxes(ask);
    const mcp = respond(version, log, tools);
    const held = new Map<string, Held>();
    let paired: readonly PairedSandbox[] = [];
    let pairedOrigins: readonly string[] = [];
    const origins = (): readonly string[] => pairedOrigins;
    // What the app is told and did not take is only logged: it reads the whole state again when it asks for it.
    const tell = (said: Promise<void>): void => {
        void said.catch((error: Error) => log(`browser: the app was not told: ${errorMessage(error)}`));
    };

    const dial = (sandbox: PairedSandbox): Held => {
        const { url, token } = sandbox;
        const { host } = new URL(url);
        const scopes = { now: WebExtScopesSchema.parse({}) };
        const mine = new Set<number>();
        const named = { now: sandbox.name };
        const desk: SandboxDesk = {
            browser,
            app,
            sandbox: url,
            token,
            called: calledOn(version, process.platform),
            name: () => named.now ?? host,
            tries: new Map(),
            scopes: () => scopes.now,
            sandboxes: origins,
            consent: sandboxLeave({ sandbox: url, app, scopes: () => scopes.now, mine }),
            folder: undefined,
            mine,
            tab: undefined,
        };
        const handler = new RPCHandler(routerFor(desk, scopes, mcp));
        const isHeld = (): boolean => held.get(url)?.link === link;
        const link = dialPeer<WebSocket>({
            open: async () => {
                const socket = new WebSocket(webextConnectUrl(url));
                socket.addEventListener(`open`, () => {
                    tell(app.link({ url, state: `open` }));
                    void nameOf(sandbox).then((name) => {
                        named.now = name ?? named.now;
                        if (name !== undefined && isHeld()) {
                            tell(app.link({ url, state: `open`, name }));
                        }
                    });
                });
                socket.addEventListener(`close`, () => {
                    if (isHeld()) {
                        tell(app.link({ url, state: `connecting` }));
                    }
                });
                return { socket };
            },
            hello: () => ({ type: `hello`, token, version }),
            attach: (socket) => handler.upgrade(socket),
            backoff: createBackoff(backoff),
            silenceMs: peerLinkSilenceMs(WEBEXT_HEARTBEAT_MS),
            // The sandbox's host, never its token.
            log: (line) => log(`browser, ${host}: ${line}`),
            revoked: () => {
                if (isHeld()) {
                    held.delete(url);
                }
                log(`browser, ${host}: the sandbox let go of this browser`);
                tell(app.unpaired(url));
            },
        });
        return { token, link };
    };

    return {
        follow: (sandboxes) => {
            paired = sandboxes;
            pairedOrigins = sandboxes.map(({ url }) => new URL(url).origin);
            const wanted = new Map<string, string>();
            for (const sandbox of sandboxes) {
                wanted.set(sandbox.url, sandbox.token);
            }
            for (const [url, { token, link }] of held) {
                if (wanted.get(url) !== token) {
                    held.delete(url);
                    link.stop(`unpaired`);
                }
            }
            for (const sandbox of sandboxes) {
                if (!held.has(sandbox.url)) {
                    held.set(sandbox.url, dial(sandbox));
                }
            }
        },
        pair: async (pairing) => {
            const outcome = await redeemPairing(pairing);
            tell(outcome.kind === `enrolled` ? app.paired({ ...pairing, token: outcome.token }) : app.notPaired(pairing.url, outcome.kind));
        },
        changed: () => paired.forEach(sayChanged),
        origins,
        close: () => {
            for (const { link } of held.values()) {
                link.stop(`closing`);
            }
            held.clear();
        },
    };
};
