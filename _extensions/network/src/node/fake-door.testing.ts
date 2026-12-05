import type { PublicRouteHandler, PublicRouteVerification } from "@intentic/extension-api";
import { publicRouteFor } from "@intentic/extension-manifest";
import { resolveAddress } from "@intentic/sandbox-contract/s2s";
import { z } from "zod";
import { manifest } from "../manifest.js";
import type { testIdentity } from "../server/identity.testing.js";
import { type NodeNet, type PostAnswer, retryAfterOf } from "./node-net.js";

/* A FAKE INTERNET FOR NODES IN ONE PROCESS: each host answers through its real public doors, behind a door that lets
   through only the routes the manifest declares, as the sandbox's door does, and serves its identity at /s2s/identity.
   A host can be taken down (`down`) or have a door answer for it (`override`), so a suite can make a holder withhold or
   refuse. The multi-node suites (node.integration.test.ts, follow/follow.integration.test.ts) stand on it. */

export type Json = z.core.util.JSONType;
const asJson = <T>(value: T): Json => z.json().parse(JSON.parse(JSON.stringify(value)));
export const DOOR = `/door/intentic.network`;

export interface Host {
    readonly identity: ReturnType<typeof testIdentity>;
    readonly handler: PublicRouteHandler;
}

// Answers a suite puts in front of a host's own: undefined lets the request through.
export type Override = (request: Request) => Promise<Response | undefined> | Response | undefined;

export interface FakeInternet {
    readonly net: NodeNet;
    readonly down: Set<string>;
    readonly overrides: Map<string, Override>;
}

// One declared route handed to the host's handler, with what the door verified.
const through = async (target: Host, host: string, url: URL, init: RequestInit, override: Override | undefined): Promise<PostAnswer> => {
    const segments = url.pathname.slice(DOOR.length + 1).split(`/`);
    const route = url.pathname.startsWith(`${DOOR}/`) ? publicRouteFor(manifest.contributes?.publicRoutes ?? [], init.method ?? `GET`, segments) : undefined;
    if (route === undefined) {
        return { status: 404, body: { error: `no such door` } };
    }
    const verified: PublicRouteVerification = { route: route.path, at: Date.now(), proofOfWork: undefined };
    const request = new Request(`https://${host}/${segments.join(`/`)}${url.search}`, init);
    const response = (await override?.(request.clone())) ?? (await target.handler(request, verified));
    if (response === undefined) {
        return { status: 404, body: undefined };
    }
    const text = await response.text();
    return { status: response.status, body: text === `` ? undefined : z.json().parse(JSON.parse(text)), retryAfterMs: retryAfterOf(response.headers.get(`retry-after`), Date.now()) };
};

export const fakeInternet = (hosts: ReadonlyMap<string, Host>): FakeInternet => {
    const down = new Set<string>();
    const overrides = new Map<string, Override>();
    const door = async (host: string, path: string, init: RequestInit): Promise<PostAnswer> => {
        const target = hosts.get(host);
        if (target === undefined || down.has(host)) {
            throw new Error(`${host} did not answer`);
        }
        const url = new URL(`https://${host}${path}`);
        // allow(contract-paths): this fake plays the other sandbox's daemon and serves its identity, no client calls it here
        if (url.pathname === `/s2s/identity`) {
            return { status: 200, body: asJson(target.identity.current()) };
        }
        return through(target, host, url, init, overrides.get(host));
    };
    const net: NodeNet = {
        resolve: (address) =>
            resolveAddress(address, {
                resolveTxt: async () => ({ kind: `missing` }),
                fetchIdentity: async (host) => {
                    const found = hosts.get(host);
                    return found === undefined || down.has(host) ? { ok: false, error: `unreachable` } : { ok: true, body: asJson(found.identity.current()) };
                },
            }),
        get: (host, path) => door(host, path, { method: `GET` }),
        post: (host, path, body) => door(host, path, { method: `POST`, headers: { "content-type": `application/json` }, body: JSON.stringify(body) }),
    };
    return { net, down, overrides };
};
