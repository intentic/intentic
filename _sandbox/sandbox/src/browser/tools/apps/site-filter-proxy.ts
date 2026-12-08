import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer} from "ws";
import { z } from "zod";
import { CDP_MAX_PAYLOAD, type CdpLine, type CdpMessage, openCdpLine } from "./cdp-line.js";
import type { Json, SitePolicy } from "./cdp-site-rules.js";
import { createPageMarker, type PageMarker } from "./page-marker.js";
import { type ClientDeps, createClientLink, type ClientLink } from "./site-filter-client.js";
import { type KnownTarget, TargetInfoSchema } from "./site-filter-verdicts.js";

// A DevTools endpoint on this sandbox's loopback that stands in front of the owner's own browser (the one bin/on-screen
// shows on their screen, which holds whatever they sign into) for as long as an agent's browser_connect is attached to it
// (app-attach.ts). The agent's @playwright/mcp backend is pointed here instead of at the browser's own port, and sees and
// acts on only the pages of the sites the owner allowed (screen-browser-sites.ts) and the blank pages it opens itself.
// Each client gets a socket of its own to the browser, relayed message by message (site-filter-client.ts decides what
// passes); the proxy keeps one more, its control line, which watches every target's URL (so a page that moves to an
// allowed site can be offered, and one that leaves it taken away) and draws the marker on each page an agent holds
// (page-marker.ts).
//
// A consent gate on the agent's tools, not a containment boundary: the agent runs as root beside the profile and the
// browser's own port, and nothing here stops a process from dialling that port itself.

export interface SiteFilterOptions {
    // The browser's own socket, ws://127.0.0.1:<port>/devtools/browser/<id>.
    readonly upstream: string;
    // The owner's choice, read at every decision, so a change applies at once.
    readonly policy: () => SitePolicy;
    // What the agent reads when it is refused: a site (`host`) or everything (paused, `host` undefined).
    readonly refusal: (host: string | undefined) => string;
    // The marker's words on a page an agent holds.
    readonly marker: string;
    readonly log?: ((message: string) => void) | undefined;
}

export interface SiteFilterProxy {
    // Where a backend connects instead of the browser: ws://127.0.0.1:<port>/devtools/browser/<token>.
    readonly endpoint: string;
    // The owner's choice changed: pages it no longer allows are taken away, pages it now allows are offered.
    readonly recheck: () => void;
    // What the agent should be told since it was last asked: each page taken out of its reach, in a sentence.
    readonly notes: () => readonly string[];
    readonly close: () => Promise<void>;
}

/** Shared by every client of one proxy: the browser's targets as the control line last saw them, the blank pages the
 * agent opened, the marker, and the notes waiting for the agent. */
export interface ProxyState {
    readonly options: SiteFilterOptions;
    readonly targets: Map<string, KnownTarget>;
    readonly agentPages: Set<string>;
    readonly marker: PageMarker;
    readonly notes: string[];
}

const TargetEventSchema = z.looseObject({ targetInfo: z.custom<Json>() });
const DestroyedSchema = z.looseObject({ targetId: z.string() });
const TargetsSchema = z.looseObject({ targetInfos: z.array(z.custom<Json>()) });

// A target the browser described, read and kept as it said it; undefined for one that is not a target.
const knownTarget = (raw: Json): KnownTarget | undefined => {
    const info = TargetInfoSchema.safeParse(raw).data;
    return info === undefined ? undefined : { info, raw };
};

// The control line's view of every target, kept current, with each client told of each change.
const watchTargets = (line: CdpLine, state: ProxyState, links: () => Iterable<ClientLink>): void => {
    line.onEvent((event: CdpMessage) => {
        if (event.method === "Target.targetCreated" || event.method === "Target.targetInfoChanged") {
            const raw = TargetEventSchema.safeParse(event.params).data?.targetInfo;
            const known = raw === undefined ? undefined : knownTarget(raw);
            if (known === undefined) {
                return;
            }
            state.targets.set(known.info.targetId, known);
            for (const link of links()) {
                link.targetChanged(known.info, known.raw, event.method === "Target.targetCreated");
            }
            return;
        }
        if (event.method === "Target.targetDestroyed") {
            const targetId = DestroyedSchema.safeParse(event.params).data?.targetId;
            if (targetId === undefined) {
                return;
            }
            for (const link of links()) {
                link.targetDestroyed(targetId);
            }
            state.targets.delete(targetId);
            state.agentPages.delete(targetId);
        }
    });
};

// A path nobody else on loopback can name without asking this endpoint, as Chromium's own socket path is.
const socketPath = (): string => `/devtools/browser/${randomBytes(16).toString("hex")}`;

/** Starts the proxy in front of `options.upstream`: its control line opened and watching, its endpoint listening. Throws
 * when the browser's socket does not answer. */
export const startSiteFilterProxy = async (options: SiteFilterOptions): Promise<SiteFilterProxy> => {
    const log = options.log ?? (() => undefined);
    const control = await openCdpLine(options.upstream);
    const state: ProxyState = {
        options,
        targets: new Map(),
        agentPages: new Set(),
        marker: createPageMarker(control, options.marker, log),
        notes: [],
    };
    const links = new Set<ClientLink>();
    watchTargets(control, state, () => links);
    await control.send("Target.setDiscoverTargets", { discover: true });
    for (const raw of TargetsSchema.parse(await control.send("Target.getTargets")).targetInfos) {
        const known = knownTarget(raw);
        if (known !== undefined) {
            state.targets.set(known.info.targetId, known);
        }
    }

    const path = socketPath();
    const server = createServer((request, response) => {
        // Chromium's own HTTP door answers /json/version with its socket; this one answers with its own, so a client
        // handed the http address still lands on the filter.
        if (request.url?.startsWith("/json/version") === true) {
            response.setHeader("content-type", "application/json");
            response.end(JSON.stringify({ "Browser": "Intentic site filter", "webSocketDebuggerUrl": `ws://${request.headers.host ?? ""}${path}` }));
            return;
        }
        response.statusCode = 404;
        response.end();
    });
    const sockets = new WebSocketServer({ noServer: true, maxPayload: CDP_MAX_PAYLOAD, perMessageDeflate: false });
    server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
        if (request.url !== path) {
            socket.destroy();
            return;
        }
        sockets.handleUpgrade(request, socket, head, (client) => {
            const deps: ClientDeps = { state, upstream: options.upstream, gone: (link) => links.delete(link) };
            links.add(createClientLink(client, deps));
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = z.object({ port: z.number() }).parse(server.address()).port;
    // The control line closing means the browser went away: every client's own socket goes with it.
    control.onClose(() => {
        for (const link of links) {
            link.close();
        }
    });

    return {
        endpoint: `ws://127.0.0.1:${String(port)}${path}`,
        recheck: () => {
            for (const link of links) {
                link.recheck();
            }
        },
        notes: () => state.notes.splice(0),
        close: async () => {
            for (const link of links) {
                link.close();
            }
            links.clear();
            await state.marker.dispose();
            control.close();
            sockets.close();
            await new Promise<void>((resolve) => server.close(() => resolve()));
        },
    };
};

