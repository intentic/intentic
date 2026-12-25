import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";

import { createApp } from "../app.js";

import { clientFor, errorCode, proven, rejectForbidden } from "../harness/route-client.testing.js";
import { services } from "../harness/route-services.testing.js";
import { memoryCapabilitiesStore } from "../capabilities/capabilities-slice.testing.js";
import { fakeDevices, fakeKeyring, pointerOf } from "./device/keyring.testing.js";
import { secretsSliceFake, SUITE_MARK_KEY } from "./secrets-slice.testing.js";
import { markerFor } from "./marks/secret-marks.js";

// Drives the secrets routes over the daemon's HTTP surface the way the browser does; fakes and the client are shared
// from route-services.testing.ts and its siblings.

// Two secrets a person set, kept in the sandbox's own store the way the Secrets view's set keeps them.
const seeded = async (overrides: Parameters<typeof services>[0] = {}): Promise<ReturnType<typeof services>> => {
    const svc = services(overrides);
    await svc.sandboxSecrets.set("HOST_SSH_KEY", "pem-body-0001aa");
    await svc.sandboxSecrets.set("EXTRA_TOKEN", "extra-token-0002bb");
    return svc;
};

test("set / list / reveal / remove use the sandbox's own store", async () => {
    const client = clientFor(createApp(services()));
    expect(await client.secrets.set({ key: "CLOUDFLARE_API_TOKEN", value: "x" })).toEqual({ ok: true });
    expect(await client.secrets.list()).toEqual({ keys: ["CLOUDFLARE_API_TOKEN"] });
    expect(await client.secrets.reveal({ key: "CLOUDFLARE_API_TOKEN" })).toEqual({ value: "x" });
    expect(await client.secrets.remove({ key: "CLOUDFLARE_API_TOKEN" })).toEqual({ ok: true });
    expect(await client.secrets.list()).toEqual({ keys: [] });
    expect(await errorCode(client.secrets.remove({ key: "CLOUDFLARE_API_TOKEN" }))).toBe("NOT_FOUND");
    expect(await errorCode(client.secrets.reveal({ key: "CLOUDFLARE_API_TOKEN" }))).toBe("NOT_FOUND");
});

test("secrets.generate stores a random value under a new name and answers its length, never the value", async () => {
    const client = clientFor(createApp(services()));
    const made = await client.secrets.generate({ key: "SESSION_SECRET", bytes: 32, format: "hex" });
    expect(made).toEqual({ key: "SESSION_SECRET", length: 64, stored: "sandbox" });
    const { value } = await client.secrets.reveal({ key: "SESSION_SECRET" });
    expect(value).toMatch(/^[0-9a-f]{64}$/u);
    expect(JSON.stringify(made)).not.toContain(value);
    // Defaults: 32 bytes of hex, the shape most readers accept.
    expect(await client.secrets.generate({ key: "WEBHOOK_SECRET" })).toEqual({ key: "WEBHOOK_SECRET", length: 64, stored: "sandbox" });
});

// A value that must never appear in an answer: found there, it leaked.
const MARKED = "marked-value-0003cc";

test("secrets.marks answers a keyed mark of each name this sandbox's own store holds, none for the rest, and never a value", async () => {
    const client = clientFor(createApp(services()));
    await client.secrets.set({ key: "DB_PASSWORD", value: MARKED });
    const first = await client.secrets.marks({ names: ["DB_PASSWORD", "NOWHERE", "DB_PASSWORD"] });
    expect(first).toEqual({ marks: { DB_PASSWORD: markerFor(SUITE_MARK_KEY)("DB_PASSWORD", MARKED) } });
    expect(JSON.stringify(first)).not.toContain(MARKED);
    // The same value marks the same; a changed one marks differently.
    expect(await client.secrets.marks({ names: ["DB_PASSWORD"] })).toEqual(first);
    await client.secrets.set({ key: "DB_PASSWORD", value: `${MARKED}-rotated` });
    expect((await client.secrets.marks({ names: ["DB_PASSWORD"] })).marks["DB_PASSWORD"]).toBe(markerFor(SUITE_MARK_KEY)("DB_PASSWORD", `${MARKED}-rotated`));
});

test("secrets.generate refuses a name something already holds, rather than breaking whatever reads it", async () => {
    const client = clientFor(createApp(services()));
    await client.secrets.set({ key: "SESSION_SECRET", value: "the-one-in-use" });
    expect(await errorCode(client.secrets.generate({ key: "SESSION_SECRET" }))).toBe("CONFLICT");
    expect(await client.secrets.reveal({ key: "SESSION_SECRET" })).toEqual({ value: "the-one-in-use" });
});

test("secrets.importValue stores a value under a new name, answers its length and never the value, and never replaces one", async () => {
    const client = clientFor(createApp(services()));
    const made = await client.secrets.importValue({ key: "KOMODO_DB_PASSWORD", value: "moved-from-komodo-42" });
    expect(made).toEqual({ key: "KOMODO_DB_PASSWORD", length: 20, stored: "sandbox" });
    expect(await client.secrets.reveal({ key: "KOMODO_DB_PASSWORD" })).toEqual({ value: "moved-from-komodo-42" });
    expect(await errorCode(client.secrets.importValue({ key: "KOMODO_DB_PASSWORD", value: "a-replacement-value" }))).toBe("CONFLICT");
    expect(await client.secrets.reveal({ key: "KOMODO_DB_PASSWORD" })).toEqual({ value: "moved-from-komodo-42" });
});

test("a value too short to mask is flagged on its inventory row, and regenerate replaces only one a person set", async () => {
    const client = clientFor(createApp(services()));
    await client.secrets.set({ key: "ROOT_PASSWORD", value: "hunter2" });
    const row = async () => (await client.secrets.inventory()).entries.find((entry) => entry.key === "ROOT_PASSWORD");
    expect((await row())?.tooShort).toEqual(["ROOT_PASSWORD"]);
    const made = await client.secrets.regenerate({ key: "ROOT_PASSWORD" });
    expect(made).toEqual({ key: "ROOT_PASSWORD", length: 43, stored: "sandbox" });
    expect((await client.secrets.reveal({ key: "ROOT_PASSWORD" })).value).toMatch(/^[A-Za-z0-9]{43}$/u);
    expect((await row())?.tooShort).toBeUndefined();
    // Nothing a person set under that name: a connection's password changes on its site, not here.
    expect(await errorCode(client.secrets.regenerate({ key: "NOBODY_SET_THIS" }))).toBe("NOT_FOUND");
});

test("secrets.inventory merges the secrets a person set, credentialed capabilities, and provider accounts", async () => {
    const github: Capability = { id: "github", kind: "cli", config: { provider: "github", token: "gh-token" } };
    const client = clientFor(createApp(await seeded({ capabilities: memoryCapabilitiesStore([github]) })));
    const { entries } = await client.secrets.inventory();
    expect(entries.map(({ key, kind, status, revealable }) => ({ key, kind, status, revealable }))).toEqual([
        { key: "HOST_SSH_KEY", kind: "env", status: "set", revealable: true },
        { key: "EXTRA_TOKEN", kind: "env", status: "set", revealable: true },
        { key: "github", kind: "capability", status: "connected", revealable: true },
        { key: "claude:default", kind: "provider", status: "connected", revealable: false },
    ]);
});

test("secrets.inventory joins the use ledger: env keys by name, a capability by any of its fields", async () => {
    const github: Capability = { id: "github", kind: "cli", config: { provider: "github", token: "gh-token" } };
    const svc = await seeded({ capabilities: memoryCapabilitiesStore([github]) });
    await svc.secretUses.record({ name: "EXTRA_TOKEN", lane: "shell", detail: "curl https://api", at: 10 });
    await svc.secretUses.record({ name: "github/token", lane: "shell", detail: "gh api /user", at: 20 });
    const { entries } = await clientFor(createApp(svc)).secrets.inventory();
    const byKey = new Map(entries.map((entry) => [entry.key, entry]));
    expect(byKey.get("EXTRA_TOKEN")?.lastUse).toEqual({ at: 10, lane: "shell", detail: "curl https://api" });
    expect(byKey.get("github")?.lastUse).toEqual({ at: 20, lane: "shell", detail: "gh api /user" });
    expect(byKey.get("HOST_SSH_KEY")?.lastUse).toBeUndefined();
});

test("secrets.inventory lists what a computer's keyring shares as device rows, and joins each sandbox secret's program list", async () => {
    const rog = fakeKeyring([
        pointerOf("VPN_PASSWORD", { mode: "each-use", programs: ["FortiClient.exe"], packages: ["com.fortinet.forticlient"], hosts: ["vpn.example.com"] }),
        pointerOf("KEPT_HERE"),
    ]);
    const slice = secretsSliceFake(fakeDevices({ rog }));
    await slice.keyringLink.refresh();
    const svc = services({ ...slice });
    const client = clientFor(createApp(svc));
    // A sandbox secret of the same name as a keyring's entry is the sandbox's: one row, its own.
    await client.secrets.set({ key: "KEPT_HERE", value: "kept-in-the-sandbox" });
    await svc.secretProgramGuards.set("KEPT_HERE", { programs: ["mstsc.exe"], packages: [], anyField: false });
    await svc.secretUses.record({ name: "VPN_PASSWORD", lane: "device", detail: "rog · FortiClient.exe", at: 30 });
    const { entries } = await client.secrets.inventory();
    const byKey = new Map(entries.map((entry) => [entry.key, entry]));
    expect(byKey.get("VPN_PASSWORD")).toEqual({
        key: "VPN_PASSWORD",
        kind: "device",
        status: "set",
        storedAt: "in the keyring on rog",
        revealable: false,
        device: { machine: "rog", mode: "each-use", online: true, locked: false, source: "keyring" },
        hosts: { guard: true, list: ["vpn.example.com"], source: "keyring" },
        programs: { programs: ["FortiClient.exe"], packages: ["com.fortinet.forticlient"], anyField: false, source: "keyring" },
        lastUse: { at: 30, lane: "device", detail: "rog · FortiClient.exe" },
        group: { key: "@computers", by: "computers" },
    });
    expect([byKey.get("KEPT_HERE")?.kind, byKey.get("KEPT_HERE")?.programs]).toEqual(["env", { programs: ["mstsc.exe"], packages: [], anyField: false, source: "owner" }]);
    expect(entries.filter((entry) => entry.key === "KEPT_HERE")).toHaveLength(1);
    // Nothing of it is here to show, and the refusal says where it lives.
    await expect(client.secrets.reveal({ key: "VPN_PASSWORD" })).rejects.toThrow('"VPN_PASSWORD" is kept in the keyring on rog');
    expect(await errorCode(client.secrets.reveal({ key: "VPN_PASSWORD" }))).toBe("FORBIDDEN");
    expect(await errorCode(client.secrets.generate({ key: "VPN_PASSWORD" }))).toBe("CONFLICT");
});

test("secrets.reveal returns values to the operating tier and refuses lower roles", async () => {
    const client = clientFor(createApp(await seeded()));
    expect(await client.secrets.reveal({ key: "HOST_SSH_KEY" })).toEqual({ value: "pem-body-0001aa" });
    expect(await errorCode(client.secrets.reveal({ key: "GHOST" }))).toBe("NOT_FOUND");

    const maintainerClient = clientFor(
        createApp(
            await seeded({
                auth: { authorize: async () => proven("m@example.com", "maintainer"), authorizeOwner: rejectForbidden },
            }),
        ),
    );
    expect(await maintainerClient.secrets.reveal({ key: "HOST_SSH_KEY" })).toEqual({ value: "pem-body-0001aa" });

    const collaboratorClient = clientFor(
        createApp(
            await seeded({
                auth: { authorize: async () => proven("c@example.com", "collaborator"), authorizeOwner: rejectForbidden },
            }),
        ),
    );
    expect(await errorCode(collaboratorClient.secrets.reveal({ key: "HOST_SSH_KEY" }))).toBe("FORBIDDEN");
});

// `set` is read-modify-write: unserialized, one of two would erase the other's key, and one overlapping a `remove` would
// restore the removed key from a stale snapshot, leaving a credential the owner was told had been revoked.
test("overlapping sets all land, and none resurrects a key a remove took at the same time", async () => {
    const client = clientFor(createApp(await seeded()));
    await Promise.all([client.secrets.set({ key: "NEW_TOKEN", value: "added" }), client.secrets.remove({ key: "EXTRA_TOKEN" }), client.secrets.set({ key: "OTHER_TOKEN", value: "added-too" })]);
    expect((await client.secrets.list()).keys.toSorted()).toEqual(["HOST_SSH_KEY", "NEW_TOKEN", "OTHER_TOKEN"]);
});

// A gate names exactly who may release a credential, and the owner writes it alone because a maintainer is who it may
// be written about. Revealing the value is releasing it to a person, so the gate holds there too: the operating tier
// reads every ungated value, and a gated one only when it is among the approvers.
test("secrets.reveal holds a gated credential to its approvers, and inventory says who may", async () => {
    const as = (email: string, tier: "owner" | "maintainer") => {
        const svc = services({ auth: { authorize: async () => proven(email, tier), authorizeOwner: rejectForbidden } });
        return { svc, client: clientFor(createApp(svc), { bearer: email }) };
    };
    const seed = async (svc: ReturnType<typeof services>): Promise<void> => {
        await svc.sandboxSecrets.set("STRIPE_KEY", "sk_live_gated");
        await svc.sandboxSecrets.set("SENTRY_DSN", "https://ungated");
        await svc.credentialGates.set({ kind: "secret", subject: "STRIPE_KEY", approvers: ["ada@example.com"], scope: "use" });
    };
    const revealable = async (client: ReturnType<typeof clientFor>): Promise<Record<string, boolean>> =>
        Object.fromEntries((await client.secrets.inventory()).entries.filter((entry) => entry.kind === "env").map((entry) => [entry.key, entry.revealable]));

    const maintainer = as("max@example.com", "maintainer");
    await seed(maintainer.svc);
    expect(await errorCode(maintainer.client.secrets.reveal({ key: "STRIPE_KEY" }))).toBe("FORBIDDEN");
    expect(await maintainer.client.secrets.reveal({ key: "SENTRY_DSN" })).toEqual({ value: "https://ungated" });
    expect(await revealable(maintainer.client)).toEqual({ STRIPE_KEY: false, SENTRY_DSN: true });

    const approver = as("ADA@example.com", "owner");
    await seed(approver.svc);
    expect(await approver.client.secrets.reveal({ key: "STRIPE_KEY" })).toEqual({ value: "sk_live_gated" });
    expect(await revealable(approver.client)).toEqual({ STRIPE_KEY: true, SENTRY_DSN: true });
});

