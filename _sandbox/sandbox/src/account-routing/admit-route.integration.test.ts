import { generateKeyPairSync } from "node:crypto";
import { hybridSigningKeyOf, newHybridSigningKey } from "@intentic/sandbox-contract/policy/platform-tokens/hybrid-token";
import { mintSandboxPass, mintSandboxPassPq, SANDBOX_PASS_HEADER } from "@intentic/sandbox-contract/sandbox-pass";
import { Hono } from "hono";
import type { AppEnv } from "../app-env.js";
import { opt } from "../opt.js";
import { createRouteAdmission, INTRODUCTIONS_PER_MINUTE } from "./admit-route.js";

// Admission at the introduction's door: only a report pass the platform signed for this sandbox, still in its minutes, and
// each sender only so often.

const { privateKey, publicKey } = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const hybrid = hybridSigningKeyOf(newHybridSigningKey());
const SELF = "dddddddddddd";
const OPS = "aaaaaaaaaaaa";
const PROJECT = "github.com/acme/app";

type Claims = Parameters<typeof mintSandboxPass>[1];
const claims = (over: Partial<Claims> = {}): Claims => ({ from: OPS, fromName: "ops", to: SELF, scope: "report", project: PROJECT, issuedAtMs: Date.now(), ...over });
const pass = (over: Partial<Claims> = {}): string => mintSandboxPass(privateKey, claims(over));

// `pinned` stands for an announce having handed this daemon the platform's hybrid key (platform-hybrid-key.ts); no `key`
// for one that has not announced yet.
const setup = ({ pinned = false, key = publicKey }: { readonly pinned?: boolean; readonly key?: string | null } = {}) => {
    const admit = createRouteAdmission({
        identityKey: async () => key ?? undefined,
        identityKeyPq: async () => (key === null ? undefined : hybrid.public),
        refusesClassical: () => pinned,
        self: SELF,
    });
    const app = new Hono<AppEnv>().post("/door", async (c) => {
        const admitted = await admit(c);
        return admitted instanceof Response ? admitted : c.json({ from: admitted.from });
    });
    return async (token: string | undefined) => {
        const res = await app.request("/door", { method: "POST", ...opt("headers", token === undefined ? undefined : { [SANDBOX_PASS_HEADER]: token }) });
        const body: { error?: string; code?: string; from?: string } = await res.json();
        return { status: res.status, ...body };
    };
};

test("a report pass for this sandbox is admitted as its sender, a person it names or none", async () => {
    const post = setup();
    expect(await post(pass())).toEqual({ status: 200, from: OPS });
    expect(await post(pass({ person: "eve@elsewhere.test" }))).toEqual({ status: 200, from: OPS });
});

// (2026-12-01) The hybrid pass beside the classical one, and rule 5: once pinned, sp1 is no pass at all.
test("an sp2 pass is admitted as sp1 is, and sp1 is refused as a pass once the hybrid key is pinned", async () => {
    const hybridPass = mintSandboxPassPq(hybrid, claims());
    expect(await setup()(hybridPass)).toMatchObject({ status: 200, from: OPS });
    const pinned = setup({ pinned: true });
    expect(await pinned(hybridPass)).toMatchObject({ status: 200, from: OPS });
    expect(await pinned(pass())).toMatchObject({ status: 401, code: "pass" });
    // Signed by a hybrid key that is not the platform's.
    expect(await pinned(mintSandboxPassPq(hybridSigningKeyOf(newHybridSigningKey()), claims()))).toMatchObject({ status: 401, code: "pass" });
});

test("no pass, another sandbox's, another scope's, another key's and an expired one are all refused as the pass", async () => {
    const post = setup();
    const stranger = generateKeyPairSync("ed25519", { privateKeyEncoding: { type: "pkcs8", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
    const refused = [
        undefined,
        pass({ to: "cccccccccccc" }),
        pass({ scope: "drop", project: undefined, person: "ada@acme.test" }),
        mintSandboxPass(stranger.privateKey, claims()),
        pass({ issuedAtMs: Date.now() - 11 * 60_000 }),
    ];
    for (const token of refused) {
        expect(await post(token)).toMatchObject({ status: 401, code: "pass" });
    }
});

test("a sandbox that has not heard the platform's key asks the sender to try again", async () => {
    expect(await setup({ key: null })(pass())).toMatchObject({ status: 503, code: "unready" });
});

test("each sender has a minute of its own", async () => {
    const post = setup();
    for (let sent = 0; sent < INTRODUCTIONS_PER_MINUTE; sent += 1) {
        expect((await post(pass())).status).toBe(200);
    }
    expect(await post(pass())).toMatchObject({ status: 429, code: "rate" });
    expect(await post(pass({ from: "bbbbbbbbbbbb", fromName: "other" }))).toMatchObject({ status: 200 });
});
