import { join } from "node:path";
import { EXTENSION_SIGN_PER_MINUTE, ExtensionIdentitySignedSchema } from "@intentic/sandbox-contract/extension-protocol";
import { EXTENSION_SIGN_PAYLOAD_MAX_BYTES, SIGN_DOMAINS, verifyExtensionPayload, verifyIdentity } from "@intentic/sandbox-contract/s2s";
import { SandboxIdentitySchema } from "@intentic/sandbox-contract/schemas/s2s";
import { Hono } from "hono";
import { createS2sIdentity } from "../../s2s/identity/s2s-identity.js";
import { as, ownDaemon } from "./own-doors.testing.js";
import { createExtensionIdentityDoors } from "./own-identity.js";

// (2026-11-28) The identity doors an extension's own code reaches (own-identity.ts), over a baked extensions tree of two:
// one declaring `permissions.identity: ["sign"]`, one declaring nothing. The identity is the daemon's own service on
// temp files, so what is signed is checked against the document it publishes.

const setup = () => {
    const { root, services } = ownDaemon({ network: { engines: { intentic: "^2.60.0" }, permissions: { identity: ["sign"] } }, plain: {} });
    const clock = { now: 1_764_288_000_000 };
    const s2sIdentity = createS2sIdentity({
        keysPath: join(root, "auth", "sandbox-identity.json"),
        domainsPath: join(root, "history", "s2s-domains.json"),
        attestationsPath: join(root, "history", "s2s", "identity-attestations.json"),
        self: () => ({ sandbox: "sbx-1", name: "Ops", host: "sbx-1.intentic.app" }),
        resolveTxt: async () => ({ kind: "missing" }),
        now: () => clock.now,
    });
    const doors = createExtensionIdentityDoors({ ...services, s2sIdentity }, () => clock.now);
    const app = new Hono().get("/extension/identity", doors.document).post("/extension/identity/sign", doors.sign);
    return { app, s2sIdentity, clock, sign: (body: object, token = "network-token") => app.request("/extension/identity/sign", as(token, body)) };
};

const RECORD = { "@context": "https://schema.org", "@type": "Article", headline: "Hello", datePublished: "2026-11-28" };

const ASKED = { purpose: "log.entry", payload: RECORD };

test("any installed extension reads the sandbox's public document, signed, and nobody without a token", async () => {
    const { app, s2sIdentity } = setup();
    const document = SandboxIdentitySchema.parse(await (await app.request("/extension/identity", as("plain-token"))).json());
    expect(document).toEqual(await s2sIdentity.document());
    expect(verifyIdentity(document)).toEqual({ ok: true });
    expect((await app.request("/extension/identity")).status).toBe(403);
});

test("a declared extension's record is signed as this sandbox, verifiable with the document's keys and nothing else, also after a rotation", async () => {
    const { s2sIdentity, sign } = setup();
    const refused = await sign(ASKED, "plain-token");
    expect([refused.status, await refused.json()]).toEqual([
        403,
        { error: `extension "acme.plain" did not declare permissions.identity ["sign"], so it signs nothing as this sandbox` },
    ]);
    const signed = ExtensionIdentitySignedSchema.parse(await (await sign(ASKED)).json());
    expect(signed.domain).toBe("ext:acme.network/log.entry");
    expect(SIGN_DOMAINS).not.toContain(signed.domain);
    expect(signed.fingerprint).toBe(signed.document.fingerprint);
    expect(verifyIdentity(signed.document)).toEqual({ ok: true });
    // The extension is the one its token names, never one it could claim, and the purpose is part of what is signed.
    const { sig, document } = signed;
    expect(
        [
            verifyExtensionPayload("acme.network", "log.entry", RECORD, sig, document.keys),
            verifyExtensionPayload("acme.plain", "log.entry", RECORD, sig, document.keys),
            verifyExtensionPayload("acme.network", "log.other", RECORD, sig, document.keys),
            verifyExtensionPayload("acme.network", "log.entry", { ...RECORD, headline: "Hullo" }, sig, document.keys),
        ],
    ).toEqual([true, false, false, false]);

    await s2sIdentity.rotate();
    const after = ExtensionIdentitySignedSchema.parse(await (await sign(ASKED)).json());
    expect(after.fingerprint).not.toBe(signed.fingerprint);
    expect(verifyExtensionPayload("acme.network", "log.entry", RECORD, after.sig, after.document.keys)).toBe(true);
});

test("a body that is no record, a purpose outside its pattern and a record past the cap of canonical bytes are refused", async () => {
    const { app, sign } = setup();
    const notJson = await app.request("/extension/identity/sign", { ...as("network-token", {}), body: "{ purpose: log.entry, payload: [1, 2" });
    expect([notJson.status, await notJson.json()]).toEqual([400, { error: "not a record to sign: the body is { purpose, payload }, the payload any JSON value" }]);
    expect((await sign({ purpose: "log.entry" })).status).toBe(400);
    const purpose = await sign({ ...ASKED, purpose: "Log/Entry" });
    expect([purpose.status, await purpose.json()]).toEqual([
        400,
        { error: `"Log/Entry" is not a signing purpose: a lowercase word of up to 64 characters, dots and dashes inside` },
    ]);
    const blob = (bytes: number) => sign({ ...ASKED, payload: { blob: "x".repeat(bytes) } });
    expect((await blob(EXTENSION_SIGN_PAYLOAD_MAX_BYTES)).status).toBe(413);
    expect((await blob(EXTENSION_SIGN_PAYLOAD_MAX_BYTES - 20)).status).toBe(200);
});

test("past the minute's count it answers 429 with Retry-After, and signs again in the next minute", async () => {
    const { s2sIdentity, clock, sign } = setup();
    // The count is the door's; signing itself is the identity service's, so the minute is filled without paying for it.
    const real = s2sIdentity.sign;
    Object.assign(s2sIdentity, { sign: async () => ({ ed25519: "", mldsa65: "" }) });
    const filled = await Promise.all(Array.from({ length: EXTENSION_SIGN_PER_MINUTE }, async () => (await sign(ASKED)).status));
    expect(new Set(filled)).toEqual(new Set([200]));
    clock.now += 15_000;
    const refused = await sign(ASKED);
    expect([refused.status, refused.headers.get("retry-after")]).toEqual([429, "45"]);
    Object.assign(s2sIdentity, { sign: real });
    clock.now += 45_000;
    expect((await sign(ASKED)).status).toBe(200);
});
