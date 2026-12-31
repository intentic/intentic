import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    type DeviceKey,
    DeviceKeySchema,
    SESSION_PROOF_HEADER,
    SESSION_PROOF_REFUSED,
    sessionProofHeader,
    sessionProofMessage,
} from "@intentic/sandbox-contract/policy/session-proof";
import { newSoftwareDeviceKey, signWithSoftwareKey } from "@intentic/sandbox-contract/policy/software-device-key";
import { type DaemonSession, DaemonSessionSchema } from "@intentic/sandbox-contract/schemas/system";
import { decodeJwt } from "jose";
import { createApp } from "../app.js";
import { testConfig } from "../env.config.testing.js";
import { services } from "../harness/route-services.testing.js";
import { createAuthorizer } from "./auth.js";
import { createSessionProofs } from "./proofs/session-proof.js";
import { createAuthConnections } from "./connections.js";
import { isOwnerBearer } from "./owner-gates.js";
import { createSessions } from "./session.js";

// A session bound to a device, over the daemon's own HTTP surface: what the browser that asked for it can do with it, and
// what somebody who copied the token out of that browser cannot.

const OWNER = "ada@example.com";
const DAY_MS = 24 * 60 * 60 * 1000;

const daemon = async () => {
    const sessions = createSessions(join(await mkdtemp(join(tmpdir(), "binding-")), "session-secret"));
    const sessionProofs = createSessionProofs();
    const authorizer = createAuthorizer({
        verify: async (token) => {
            if (token !== "google-token") {
                throw new Error("not a Google token");
            }
            return { email: OWNER };
        },
        session: sessions.verify,
        sessionProofs,
        owner: { read: async () => OWNER, write: async () => {} },
        members: { list: async () => [], add: async () => {}, remove: async () => {} },
    });
    const app = createApp(
        services({
            config: { ...testConfig, connectToken: "tok" },
            auth: { ...authorizer, mintSession: sessions.mint, rotateSessions: sessions.rotate },
        }),
    );
    const call = (method: string, path: string, bearer: string, proof?: string, body?: object): Promise<Response> =>
        Promise.resolve(
            app.request(path, {
                method,
                headers: {
                    authorization: `Bearer ${bearer}`,
                    ...(proof === undefined ? {} : { [SESSION_PROOF_HEADER]: proof }),
                    ...(body === undefined ? {} : { "content-type": "application/json" }),
                },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            }),
        );
    const session = async (bearer: string, body?: object, proof?: string): Promise<DaemonSession> => {
        const answer = await call("POST", "/system/session", bearer, proof, body);
        expect(answer.status).toBe(200);
        return DaemonSessionSchema.parse(await answer.json());
    };
    return { sessions, sessionProofs, authorizer, call, session };
};

const browser = async () => {
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const key: DeviceKey = DeviceKeySchema.parse(await crypto.subtle.exportKey("jwk", pair.publicKey));
    const prove = async (token: string, at = Date.now()): Promise<string> => {
        const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url");
        const message = new TextEncoder().encode(sessionProofMessage(token, at, nonce));
        const signature = Buffer.from(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, message)).toString("base64url");
        return sessionProofHeader({ at, nonce, signature });
    };
    return { key, prove };
};

test("a session asked for with a key opens nothing for whoever copied it, and everything for the device that signs", async () => {
    const { call, session } = await daemon();
    const { key, prove } = await browser();
    const held = await session("google-token", { key });
    expect(held).toMatchObject({ bound: true, email: OWNER });

    const copied = await call("GET", "/system/terminals", held.token);
    expect(copied.status).toBe(401);
    expect(await copied.json()).toEqual({ error: "unauthorized", reason: SESSION_PROOF_REFUSED, now: expect.any(Number) });

    const proof = await prove(held.token);
    expect((await call("GET", "/system/terminals", held.token, proof)).status).toBe(200);
    // The proof is spent: a copy of the whole request opens nothing either.
    expect((await call("GET", "/system/terminals", held.token, proof)).status).toBe(401);
    // Somebody with a key of their own is not this device.
    expect((await call("GET", "/system/terminals", held.token, await (await browser()).prove(held.token))).status).toBe(401);
});

test("a route that asks again who is calling takes the proof the request already gave", async () => {
    const { sessions, sessionProofs, authorizer, call, session } = await daemon();
    const { key, prove } = await browser();
    const held = await session("google-token", { key });
    // Signing everyone out asks for the operating tier itself, behind the bearer gate.
    expect((await call("POST", "/system/sessions/revoke", held.token)).status).toBe(401);
    // One that refuses nobody and only turns on who it is reads the same proof, and only one already given.
    const proof = await prove(held.token);
    const headers = new Headers({ authorization: `Bearer ${held.token}`, [SESSION_PROOF_HEADER]: proof });
    const auth = { ...authorizer, mintSession: sessions.mint, rotateSessions: sessions.rotate, disableBrowserAccess: async () => {}, connections: createAuthConnections(), sessionProofs };
    expect(await isOwnerBearer({ auth }, headers)).toBe(false);
    expect((await call("GET", "/system/terminals", held.token, proof)).status).toBe(200);
    expect(await isOwnerBearer({ auth }, headers)).toBe(true);
    expect((await call("POST", "/system/sessions/revoke", held.token, await prove(held.token))).status).toBe(200);
    await expect(sessions.verify(held.token)).rejects.toThrow();
});

test("a bound session is renewed by its device alone, stays bound, and may be moved to another key", async () => {
    const { call, session } = await daemon();
    const { key, prove } = await browser();
    const held = await session("google-token", { key });
    expect((await call("POST", "/system/session", held.token, undefined, { key })).status).toBe(401);
    const renewed = await session(held.token, undefined, await prove(held.token));
    expect(renewed.bound).toBe(true);
    expect((await call("GET", "/system/terminals", renewed.token)).status).toBe(401);
    const next = await browser();
    const moved = await session(held.token, { key: next.key }, await prove(held.token));
    expect((await call("GET", "/system/terminals", moved.token, await prove(moved.token))).status).toBe(401);
    expect((await call("GET", "/system/terminals", moved.token, await next.prove(moved.token))).status).toBe(200);
});

test("a session without a key works for its month, is traded for a bound one, and never renews itself", async () => {
    const { call, session } = await daemon();
    const plain = await session("google-token");
    expect(plain.bound).toBeUndefined();
    expect((await call("GET", "/system/terminals", plain.token)).status).toBe(200);
    expect((await call("POST", "/system/session", plain.token)).status).toBe(401);
    expect((await session(plain.token, { key: (await browser()).key })).bound).toBe(true);
});

test("a session to hand over is short, bound to nothing, and bound where it lands", async () => {
    const { call, session } = await daemon();
    const { key, prove } = await browser();
    const held = await session("google-token", { key });
    const handed = await session(held.token, { handover: true }, await prove(held.token));
    expect(handed.bound).toBeUndefined();
    expect(handed.expiresAt - Date.now()).toBeLessThan(DAY_MS / 12);
    expect((await call("GET", "/system/terminals", handed.token)).status).toBe(200);
    const there = await browser();
    const landed = await session(handed.token, { key: there.key });
    expect(landed.expiresAt - Date.now()).toBeGreaterThan(29 * DAY_MS);
    expect((await call("GET", "/system/terminals", landed.token, await there.prove(landed.token))).status).toBe(200);
});

test("a page without WebCrypto signs with the library's key, which the daemon takes as any other", async () => {
    const { call, session } = await daemon();
    const { key, d } = newSoftwareDeviceKey();
    const held = await session("google-token", { key: { ...key, d } });
    // The private half a careless client sent is not in what it was given back.
    expect(JSON.stringify(decodeJwt(held.token))).not.toContain(d);
    const nonce = "A".repeat(22);
    const at = Date.now();
    const signature = signWithSoftwareKey(d, sessionProofMessage(held.token, at, nonce));
    expect((await call("GET", "/system/terminals", held.token, sessionProofHeader({ at, nonce, signature }))).status).toBe(200);
});
