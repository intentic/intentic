import { mkdirSync, mkdtempSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { unstubbed } from "@intentic/testing";
import { serve, type ServerType } from "@hono/node-server";
import type { Guardrails } from "@intentic/sandbox-contract/schemas/guardrails";
import type { RawRouteKey } from "@intentic/sandbox-contract/protocol/raw/raw-routes";
import type { TxtAnswer } from "@intentic/sandbox-contract/s2s";
import type { S2sPublicKeysV2, SandboxIdentity } from "@intentic/sandbox-contract/schemas/s2s";
import type { AnyRouter } from "@orpc/server";
import { type Handler, Hono } from "hono";
import type { AppEnv } from "../app-env.js";
import type { Caller } from "../auth/auth.js";
import { createMediaTickets } from "../auth/tokens/media-tickets.js";
import type { Services } from "../composition.js";
import { serveRawRoutes } from "../http/raw-route-server.js";
import { opt } from "../opt.js";
import { nobodyToAsk } from "../guard/person-gate.testing.js";
import { createOutwardGate } from "../guard/outbound-guard.js";
import { guardrailsAt } from "../guardrails/guardrails.testing.js";
import { serveProcedures } from "../harness/route-client.testing.js";
import type { ContactTasks } from "../links/contacts/contact-tasks.routes.js";
import type { AskerDeps } from "./askers.js";
import type { ChatDoors } from "./chats/chat-doors.js";
import { callsRoutesOf } from "./calls/calls.routes.js";
import { createContactsRoutes } from "./contacts/contacts.routes.js";
import type { S2sHeard } from "./heard.js";
import { createIdentityRoutes, s2sIdentityRawRoutes } from "./identity/identity.routes.js";
import { createS2sIdentity, type S2sIdentity } from "./identity/s2s-identity.js";
import { createLiveRoutes } from "./live/live.routes.js";
import { createMessagesRoutes, messageDoorsOf, type MessagesRouteDeps } from "./messages/messages.routes.js";
import { sendAsk } from "./messages/send-guard.js";
import type { S2sFetch } from "./messages/outbox.js";
import { createS2s, type S2s, type S2sDeps } from "./s2s-service.js";
import { hostUrl, identityFetcher } from "./s2s-wiring.js";
import { personActor } from "../auth/actor.js";

// A WHOLE SANDBOX'S S2S SIDE ON A PORT, for suites that make two or three of them talk over HTTP as two daemons do: its
// identity (real keys on disk), its contacts, admission, inbox and outbox, its calls door (whose methods a suite
// serves itself) and its attestations, served on 127.0.0.1 under the very route tables the daemon serves. A request names its person with `x-test-as` (the bearer middleware's place); the roster is
// the suite's. Every outgoing request goes through `intercept` first, so a suite can stand in for the edge (a 503 while
// a sandbox wakes) or watch the `?wake=` an attempt carried. The identity can be swapped for a fresh one (`loseKeys`), as
// a sandbox whose volume was lost, or the whole of it moved to another address (`move`), as one started on another host
// from the same volumes. Integration suites only: it opens a port and temp directories.

// A pinned document's s2s/2 keys, which a suite seals or opens a session to by hand; an s2s/1 one has none to give.
export const keysV2Of = (document: SandboxIdentity): S2sPublicKeysV2 => {
    if (document.v !== 2) {
        throw new Error(`${document.host}'s document is s2s/1: nothing is sealed to it`);
    }
    return document.keys;
};

// What a request carries: anything JSON.stringify takes, typed by the schema each suite builds it from.
export type RequestBody = Parameters<typeof JSON.stringify>[0];

const quietLogger = { info: () => undefined, warn: () => undefined };

type Intercept = (url: string) => Response | Promise<Response> | undefined;

export interface S2sDaemon {
    readonly name: string;
    // Where it answers now.
    readonly host: string;
    readonly s2s: S2s;
    readonly identity: () => S2sIdentity;
    readonly heard: S2sHeard[];
    // Every outgoing request's URL, in order.
    readonly sent: string[];
    // How many times it said what the Contacts page shows moved (the daemon pushes each as the `messages` domain).
    readonly changes: number;
    // Answers an outgoing request instead of the network when it returns a response.
    intercept: Intercept | undefined;
    // The owner's guardrails an agent's send is held to: Comfort until a suite sets its own.
    guardrails: Partial<Guardrails>;
    // A request to this daemon as the person named (or nobody), JSON both ways.
    readonly http: (as: string | undefined, method: string, path: string, body?: RequestBody, headers?: Record<string, string>) => Promise<{ status: number; body: unknown }>;
    // Its own temp tree: `auth/`, `history/`, `workspace/`.
    readonly root: string;
    // The roster's owner.
    readonly owner: string;
    // A brand-new identity in place of the old, with no vouch: what losing the volume with the keys looks like.
    readonly loseKeys: () => void;
    // The same volumes answering at another address, under another sandbox id when one is given, and nothing at the old one
    // any more. Nobody is told: the daemon's boot does that (s2s.announceMove).
    readonly move: (sandbox?: string) => Promise<void>;
    readonly close: () => Promise<void>;
}

export interface S2sDaemonOptions {
    readonly about?: S2sDeps["about"];
    readonly roster: Readonly<Record<string, Caller>>;
    // The conversations a proven turn acts for, by id; empty acts for the owner.
    readonly people?: Readonly<Record<string, readonly string[]>>;
    // The identity document's sandbox id; absent, `<name>-sandbox`.
    readonly sandbox?: string;
    // More routes served beside the contacts' and the messages', built over this daemon's s2s.
    readonly routes?: (s2s: S2s) => Partial<Readonly<Record<RawRouteKey, Handler<AppEnv>>>>;
    // More procedures, by contract group.
    readonly procedures?: () => Readonly<Record<string, AnyRouter>>;
    // The contact's task a turn's conversation works on, which its sends are bound to (links/contacts/task-of-turn.ts).
    readonly taskOf?: MessagesRouteDeps["taskOf"];
    // The chats here a contact's message is said into (chats/chat-doors.ts); absent, none is, and one naming a chat is refused.
    readonly chats?: ChatDoors;
    // The DNS this daemon's TXT lookups see, both its own domain checks and the addresses it resolves (one fake shared by
    // the suite's daemons, as one internet is); absent, no name has a record.
    readonly txt?: (name: string) => Promise<TxtAnswer>;
    // The addresses the platform's directory holds for a key; absent, it holds none.
    readonly listedAt?: (fingerprint: string) => Promise<readonly string[]>;
    // The port to answer on, for one that takes over another's old address; absent, any free one.
    readonly port?: number;
}

const closed = async (server: ServerType): Promise<void> =>
    new Promise<void>((resolve) => {
        server.close(() => resolve());
        // A kept-alive connection would hold the close open until it idles out.
        if ("closeAllConnections" in server) {
            server.closeAllConnections();
        }
    });

const listening = async (app: Hono<AppEnv>, at = 0): Promise<{ server: ServerType; port: number }> => {
    const server = serve({ fetch: app.fetch, port: at, hostname: "127.0.0.1" });
    await new Promise((resolve) => server.once("listening", resolve));
    // SAFETY: a server listening on a TCP host and port answers its address as AddressInfo, never as a pipe's name.
    return { server, port: (server.address() as AddressInfo).port };
};

const askersFor = (options: S2sDaemonOptions): AskerDeps => {
    const owner = Object.values(options.roster).find((caller) => caller.tier === "owner")?.email;
    return {
        peopleOf: (conversationId) => options.people?.[conversationId] ?? [],
        ownerEmail: async () => owner,
        tierOf: async (email) => options.roster[email.toLowerCase()]?.tier,
    };
};

// What a suite steers from outside: the requests going out, and the owner's guardrails; and what it counts.
interface Hooks {
    intercept: Intercept | undefined;
    guardrails: Partial<Guardrails>;
    readonly sent: string[];
    changes: number;
    host: string;
}

const request =
    (host: string) =>
    async (as: string | undefined, method: string, path: string, body?: RequestBody, headers: Record<string, string> = {}): Promise<{ status: number; body: unknown }> => {
        const named = new Headers({ "content-type": "application/json", ...headers });
        if (as !== undefined) {
            named.set("x-test-as", as);
        }
        const init: RequestInit = { method, headers: named };
        if (body !== undefined) {
            init.body = JSON.stringify(body);
        }
        const response = await fetch(`http://${host}${path}`, init);
        const text = await response.text();
        return { status: response.status, body: text === "" ? undefined : JSON.parse(text) };
    };

// Where taking files writes: the suite's own temp workspace, every folder open.
const takeInto = (root: string) => ({
    workspace: unstubbed<Services["workspace"]>("workspace", { root }),
    files: unstubbed<Services["files"]>("files", {
        write: async (path: string, bytes: string | Uint8Array) => {
            await mkdir(dirname(path), { recursive: true });
            await writeFile(path, bytes);
        },
    }),
});

export const s2sDaemon = async (name: string, options: S2sDaemonOptions): Promise<S2sDaemon> => {
    const root = mkdtempSync(join(tmpdir(), `s2s-${name}-`));
    mkdirSync(join(root, "workspace"), { recursive: true });
    const app = new Hono<AppEnv>();
    let { server, port } = await listening(app, options.port);
    let sandbox = options.sandbox ?? `${name}-sandbox`;
    const hooks: Hooks = { intercept: undefined, guardrails: {}, sent: [], changes: 0, host: `127.0.0.1:${port}` };
    let keysAt = 0;
    const identityFor = (): S2sIdentity =>
        createS2sIdentity({
            keysPath: join(root, "auth", `sandbox-identity-${keysAt}.json`),
            domainsPath: join(root, "history", "s2s", "identity-domains.json"),
            attestationsPath: join(root, "history", "s2s", "identity-attestations.json"),
            self: () => ({ sandbox, name, host: hooks.host }),
            resolveTxt: options.txt ?? (async () => ({ kind: "missing" })),
            now: Date.now,
        });
    let identity = identityFor();
    // Told of a rotation as the daemon's own boot wires it (s2s-slice.ts startS2s): every contact hears of the new key.
    const announced = (): void => {
        identity.onRotated(() => {
            void s2s.announceRotation();
        });
    };
    const outgoing: S2sFetch = async (url, init) => {
        hooks.sent.push(url);
        return hooks.intercept?.(url) ?? fetch(url, init);
    };
    const s2s = createS2s({
        about: options.about ?? (async () => ({ projects: [] })),
        historyRoot: join(root, "history"),
        authRoot: join(root, "auth"),
        identity: () => identity,
        addressIo: { resolveTxt: options.txt ?? (async () => ({ kind: "missing" })), fetchIdentity: identityFetcher(outgoing, hostUrl) },
        urlOf: hostUrl,
        fetch: outgoing,
        // The private-hosts switch, on: the suite's daemons are 127.0.0.1 ports.
        hostProblem: () => undefined,
        roster: async () => ({ callerOf: (email) => options.roster[email.toLowerCase()] }),
        now: Date.now,
        logger: quietLogger,
        changed: () => {
            hooks.changes += 1;
        },
        chats: options.chats,
        listedAt: options.listedAt,
    });
    announced();
    const heard: S2sHeard[] = [];
    s2s.onHeard(async (event) => {
        heard.push(event);
    });
    app.use(async (c, next) => {
        const caller = options.roster[c.req.header("x-test-as") ?? ""];
        if (caller !== undefined) {
            c.set("actor", personActor({ ...caller, methods: ["google"] }));
        }
        await next();
    });
    const askers = askersFor(options);
    const mediaTickets = createMediaTickets();
    const outward = createOutwardGate({ asks: nobodyToAsk, guardrails: { rule: (useCase, query) => guardrailsAt(hooks.guardrails).rule(useCase, query) } });
    // Over whichever identity is current when asked.
    const services = {
        s2s,
        get s2sIdentity(): S2sIdentity {
            return identity;
        },
    };
    serveProcedures(app, {
        identity: createIdentityRoutes(services),
        contacts: createContactsRoutes(services, askers, unstubbed<ContactTasks>("contact tasks", {})),
        liveCalls: createLiveRoutes(services, { askers }),
        messages: createMessagesRoutes(services, {
            askers,
            guard: {
                // Comfort, with no card to raise: a rule that holds is the approvals queue, one that denies a refusal.
                refusal: async (conversationId, contact, message, toOrigin) => {
                    const answer = await outward.check(sendAsk(conversationId, contact, message, toOrigin));
                    return answer.allow ? undefined : answer.reason;
                },
                record: () => undefined,
            },
            take: takeInto(join(root, "workspace")),
            mediaTickets,
            ...opt("taskOf", options.taskOf),
        }),
        ...options.procedures?.(),
    });
    serveRawRoutes(app, {
        ...s2sIdentityRawRoutes(services),
        ...callsRoutesOf(s2s.calls.door),
        ...messageDoorsOf(s2s, askers, mediaTickets),
        ...options.routes?.(s2s),
    });
    return Object.assign(hooks, {
        name,
        owner: Object.values(options.roster).find((caller) => caller.tier === "owner")?.email ?? "",
        root,
        s2s,
        identity: () => identity,
        heard,
        http: async (as: string | undefined, method: string, path: string, body?: RequestBody, headers?: Record<string, string>) => request(hooks.host)(as, method, path, body, headers),
        loseKeys: () => {
            keysAt += 1;
            identity = identityFor();
            announced();
        },
        move: async (as?: string) => {
            const before = server;
            ({ server, port } = await listening(app));
            hooks.host = `127.0.0.1:${port}`;
            sandbox = as ?? sandbox;
            await closed(before);
        },
        close: async () => closed(server),
    });
};

/** Waits for a condition the daemons reach on their own (an outbox attempt landing), failing with what it waited for. */
export const until = async (what: string, check: () => boolean | Promise<boolean>, ms = 10_000): Promise<void> => {
    const deadline = Date.now() + ms;
    while (!(await check())) {
        if (Date.now() > deadline) {
            throw new Error(`never: ${what}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
};
