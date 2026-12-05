import { createHash, randomBytes } from "node:crypto";
import type { PublicRouteHandler, PublicRouteVerification } from "@intentic/extension-api";
import { publicRouteFor } from "@intentic/extension-manifest";
import { resolveAddress } from "@intentic/sandbox-contract/s2s";
import { z } from "zod";
import { manifest } from "../manifest.js";
import type { PeerAnswer } from "../peers/net.js";
import type { testIdentity } from "../server/identity.testing.js";
import type { NodeNet } from "./node-net.js";

/* A FAKE INTERNET FOR NODES IN ONE PROCESS: each host answers through its real public doors, behind a door that lets
   through only the routes the manifest declares and a notify only with a solved proof of work, as the sandbox's door
   does, and serves its identity at /s2s/identity. The two-node suites (node.integration.test.ts,
   follow/follow.integration.test.ts) stand on it. */

export type Json = z.core.util.JSONType;
const asJson = <T>(value: T): Json => z.json().parse(JSON.parse(JSON.stringify(value)));
export const DOOR = `/door/intentic.network`;
const DIFFICULTY = 8;

export interface Host {
    readonly identity: ReturnType<typeof testIdentity>;
    readonly handler: PublicRouteHandler;
}

const leadingZeroBits = (digest: Uint8Array): number => {
    let bits = 0;
    for (const byte of digest) {
        if (byte !== 0) {
            return bits + Math.clz32(byte) - 24;
        }
        bits += 8;
    }
    return bits;
};

// The proof of work a caller sent, checked against a salt this door handed out.
const solvedBy = (headers: Headers, salts: ReadonlySet<string>): boolean => {
    const [salt = ``, nonce] = (headers.get(`x-intentic-pow`) ?? ``).split(`:`);
    return salts.has(salt) && nonce !== undefined && leadingZeroBits(createHash(`sha256`).update(`${salt}:${nonce}`).digest()) >= DIFFICULTY;
};

// One declared route handed to the host's handler, with what the door verified.
const through = async (target: Host, host: string, url: URL, init: RequestInit, salts: ReadonlySet<string>): Promise<PeerAnswer> => {
    const segments = url.pathname.slice(DOOR.length + 1).split(`/`);
    const route = url.pathname.startsWith(`${DOOR}/`) ? publicRouteFor(manifest.contributes?.publicRoutes ?? [], init.method ?? `GET`, segments) : undefined;
    if (route === undefined) {
        return { status: 404, body: { error: `no such door` } };
    }
    const headers = new Headers(init.headers);
    const solved = solvedBy(headers, salts);
    if (route.proofOfWork === true && !solved) {
        return { status: 403, body: { error: `bot check failed` } };
    }
    const caller = headers.get(`x-intentic-pow-caller`);
    const verified: PublicRouteVerification = { route: route.path, at: Date.now(), proofOfWork: solved && caller !== null ? { caller } : undefined };
    const response = await target.handler(new Request(`https://${host}/${segments.join(`/`)}${url.search}`, init), verified);
    if (response === undefined) {
        return { status: 404, body: undefined };
    }
    const text = await response.text();
    return { status: response.status, body: text === `` ? undefined : z.json().parse(JSON.parse(text)) };
};

// The sandbox's door, as far as these routes need it: declared routes only, and a proof of work where one is declared.
const doorOf = (hosts: ReadonlyMap<string, Host>, salts: Set<string>) => async (host: string, path: string, init: RequestInit): Promise<PeerAnswer> => {
    const target = hosts.get(host);
    if (target === undefined) {
        throw new Error(`${host} did not answer`);
    }
    const url = new URL(`https://${host}${path}`);
    // allow(contract-paths): this fake plays the other sandbox's daemon and serves its identity, no client calls it here
    if (url.pathname === `/s2s/identity`) {
        return { status: 200, body: asJson(target.identity.current()) };
    }
    if (url.pathname === `${DOOR}/~challenge`) {
        const salt = randomBytes(8).toString(`hex`);
        salts.add(salt);
        return { status: 200, body: { salt, difficulty: DIFFICULTY } };
    }
    return through(target, host, url, init, salts);
};

export const fakeNet = (hosts: ReadonlyMap<string, Host>): NodeNet => {
    const door = doorOf(hosts, new Set());
    return {
        resolve: (address) =>
            resolveAddress(address, {
                resolveTxt: async () => ({ kind: `missing` }),
                fetchIdentity: async (host) => {
                    const found = hosts.get(host);
                    return found === undefined ? { ok: false, error: `unreachable` } : { ok: true, body: asJson(found.identity.current()) };
                },
            }),
        get: (host, path) => door(host, path, { method: `GET` }),
        post: (host, path, body, headers) => door(host, path, { method: `POST`, headers: { ...headers, "content-type": `application/json` }, body: JSON.stringify(body) }),
    };
};

