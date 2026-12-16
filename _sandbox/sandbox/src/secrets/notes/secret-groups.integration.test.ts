import { type Capability, deviceScopesOn } from "@intentic/sandbox-contract/schemas/capabilities";
import type { SecretInventoryEntry } from "@intentic/sandbox-contract/schemas/secrets";
import { z } from "zod";
import { unstubbed } from "@intentic/testing";
import { createApp } from "../../app.js";
import { grantsOf } from "../../auth/grants.js";
import type { ControlTokens } from "../../auth/tokens/control-tokens.js";
import { memoryCapabilitiesStore } from "../../capabilities/capabilities-slice.testing.js";
import { clientFor, errorCode } from "../../harness/route-client.testing.js";
import { services } from "../../harness/route-services.testing.js";
import { provenTurnHeaders } from "../../seams/workload-stamp.testing.js";
import { memorySecretNotes } from "./secret-notes.js";

// The Secrets page's groups over the daemon's HTTP surface (secret-groups.routes.ts): each inventory entry carries the group
// worked out for it and what was said of it as it was stored, a person files an entry under a group of their naming, an
// agent's CLI files only what no person has, and an unreadable notes file costs its facts, never the inventory.

const GITHUB: Capability = { id: "github", kind: "cli", config: { provider: "github", token: "gh-token" } };
const ROG: Capability = { id: "rog", kind: "device", config: { ...deviceScopesOn(["shell"]), platform: "linux" } };

// What the agent's CLI sends: its token's header and its turn, proven.
const AGENT = { "x-intentic-agent": "agent-token", ...provenTurnHeaders("conv-7"), "content-type": "application/json" };

const RefusalSchema = z.object({ message: z.string() });

const agentPost = async (app: ReturnType<typeof createApp>, path: string, body: unknown): Promise<{ readonly status: number; readonly message: string }> => {
    const response = await app.request(path, { method: "POST", headers: AGENT, body: JSON.stringify(body) });
    const text = await response.text();
    if (response.status === 200) {
        return { status: 200, message: "" };
    }
    return { status: response.status, message: RefusalSchema.safeParse(JSON.parse(text)).data?.message ?? text };
};

const byKey = (entries: readonly SecretInventoryEntry[]): Map<string, SecretInventoryEntry> => new Map(entries.map((entry) => [entry.key, entry]));

test("each entry carries the group worked out for it: a stack's grant, a paired computer's name, a shared prefix, else other", async () => {
    const svc = services({ capabilities: memoryCapabilitiesStore([GITHUB, ROG]) });
    for (const name of ["STRIPE__LIVE_KEY", "STRIPE__TEST_KEY", "ROG_SSH_KEY", "DB_URL", "LONELY_TOKEN"]) {
        await svc.sandboxSecrets.set(name, `value-of-${name.toLowerCase()}`);
    }
    await svc.stackGrants.add({ repo: "shop", stack: "web", device: "rog" }, ["DB_URL"], undefined);
    const rows = byKey((await clientFor(createApp(svc)).secrets.inventory()).entries);
    expect(Object.fromEntries([...rows].map(([key, entry]) => [key, entry.group]))).toEqual({
        "STRIPE__LIVE_KEY": { key: "#stripe", by: "name", name: "STRIPE" },
        "STRIPE__TEST_KEY": { key: "#stripe", by: "name", name: "STRIPE" },
        "ROG_SSH_KEY": { key: "@computers", by: "computers" },
        "DB_URL": { key: "#web", by: "stack", name: "web" },
        "LONELY_TOKEN": { key: "@other", by: "other" },
        "github": { key: "@connections", by: "connections" },
        "claude:default": { key: "@connections", by: "connections" },
    });
    expect([...rows.values()].some((entry) => entry.about !== undefined)).toBe(false);
});

test("an agent's generate and import keep its conversation and the group it named, and a person's set says it was set here", async () => {
    const svc = services();
    const app = createApp(svc);
    expect((await agentPost(app, "/secrets/generate", { key: "SESSION_SECRET", group: "auth" })).status).toBe(200);
    expect((await agentPost(app, "/secrets/import", { key: "KOMODO_DB_PASSWORD", value: "moved-from-komodo-42", group: "komodo" })).status).toBe(200);
    const client = clientFor(app);
    await client.secrets.set({ key: "SENTRY_DSN", value: "https://sentry.example" });
    // A value set again later is not where the secret came from.
    await client.secrets.set({ key: "KOMODO_DB_PASSWORD", value: "rotated-on-the-page" });

    const rows = byKey((await client.secrets.inventory()).entries);
    expect(rows.get("SESSION_SECRET")).toMatchObject({
        group: { key: "#auth", by: "agent", name: "auth" },
        about: { how: "generated", at: expect.any(Number), conversation: "conv-7" },
    });
    expect(rows.get("KOMODO_DB_PASSWORD")).toMatchObject({
        group: { key: "#komodo", by: "agent", name: "komodo" },
        about: { how: "imported", at: expect.any(Number), conversation: "conv-7" },
    });
    expect(rows.get("SENTRY_DSN")?.about).toEqual({ how: "set", at: expect.any(Number) });
    expect(JSON.stringify([...rows.values()])).not.toContain("moved-from-komodo-42");
});

test("a person files an entry under a group of their own, and an agent's CLI can neither move it nor send it back", async () => {
    const svc = services({ capabilities: memoryCapabilitiesStore([GITHUB]) });
    await svc.sandboxSecrets.set("STRIPE_KEY", "sk_live_value");
    await svc.sandboxSecrets.set("WEBHOOK_SECRET", "whsec_value");
    const app = createApp(svc);
    const client = clientFor(app);
    const groupOf = async (key: string) => byKey((await client.secrets.inventory()).entries).get(key)?.group;

    expect(await client.secrets.group({ key: "STRIPE_KEY", group: "Billing" })).toEqual({ ok: true });
    expect(await client.secrets.group({ key: "github", group: "Billing" })).toEqual({ ok: true });
    expect(await groupOf("STRIPE_KEY")).toEqual({ key: "#billing", by: "owner", name: "Billing" });
    expect(await groupOf("github")).toEqual({ key: "#billing", by: "owner", name: "Billing" });

    const moved = await agentPost(app, "/secrets/group", { key: "STRIPE_KEY", group: "payments" });
    expect(moved).toEqual({
        status: 403,
        message: 'A person filed "STRIPE_KEY" under "Billing" on the Secrets page, and only a person moves it from there. Leave it where it is.',
    });
    expect((await agentPost(app, "/secrets/group", { key: "STRIPE_KEY" })).status).toBe(403);
    expect(await groupOf("STRIPE_KEY")).toEqual({ key: "#billing", by: "owner", name: "Billing" });

    // What no person filed is the agent's to file and to send back.
    expect((await agentPost(app, "/secrets/group", { key: "WEBHOOK_SECRET", group: "Billing" })).status).toBe(200);
    expect(await groupOf("WEBHOOK_SECRET")).toEqual({ key: "#billing", by: "agent", name: "Billing" });
    expect((await agentPost(app, "/secrets/group", { key: "WEBHOOK_SECRET" })).status).toBe(200);
    expect(await groupOf("WEBHOOK_SECRET")).toEqual({ key: "@other", by: "other" });

    // A person moves their own pick back under the group the sandbox works out.
    expect(await client.secrets.group({ key: "STRIPE_KEY" })).toEqual({ ok: true });
    expect(await groupOf("STRIPE_KEY")).toEqual({ key: "@other", by: "other" });
});

test("the agent token reaches the group route, and never the inventory it is listed in", async () => {
    const agent = grantsOf({
        panelToken: "panel",
        agentToken: "agent",
        controlTokens: unstubbed<ControlTokens>("controlTokens", {}),
        verifySync: async () => ({ kind: "enrolled", id: "laptop", card: "laptop" }),
        verifyExtension: () => undefined,
    }).find((grant) => grant.header === "x-intentic-agent");
    const reaches = async (method: string, path: string): Promise<string | undefined> => (await agent?.authorize("agent", method, path))?.verdict;
    expect({ group: await reaches("POST", "/secrets/group"), inventory: await reaches("GET", "/secrets/inventory") }).toEqual({ group: "ok", inventory: "out-of-scope" });
});

test("a group is only for an entry the inventory lists, and a removed secret's group and story go with it", async () => {
    const svc = services();
    const client = clientFor(createApp(svc));
    expect(await errorCode(client.secrets.group({ key: "NOBODY_STORED_THIS", group: "Billing" }))).toBe("NOT_FOUND");
    expect(await svc.secretNotes.all()).toEqual({});

    await client.secrets.set({ key: "STRIPE_KEY", value: "sk_live_value" });
    await client.secrets.group({ key: "STRIPE_KEY", group: "Billing" });
    await client.secrets.remove({ key: "STRIPE_KEY" });
    expect(await svc.secretNotes.all()).toEqual({});
    await client.secrets.set({ key: "STRIPE_KEY", value: "sk_live_again" });
    expect(byKey((await client.secrets.inventory()).entries).get("STRIPE_KEY")?.group).toEqual({ key: "@other", by: "other" });
});

test("notes that cannot be read cost only the picks and the stories: the inventory still answers, grouped from the rest", async () => {
    const notes = memorySecretNotes({ STRIPE_KEY: { group: { name: "Billing", by: "owner" } } });
    const svc = services({
        secretNotes: {
            ...notes,
            all: async () => {
                throw new Error("the secret notes could not be read");
            },
        },
        stackGrants: {
            list: async () => {
                throw new Error("the stack grants could not be read");
            },
            forStack: async () => undefined,
            add: async () => {
                throw new Error("not in this suite");
            },
            revoke: async () => false,
        },
    });
    await svc.sandboxSecrets.set("STRIPE_KEY", "sk_live_value");
    const { entries } = await clientFor(createApp(svc)).secrets.inventory();
    expect(byKey(entries).get("STRIPE_KEY")).toMatchObject({ kind: "env", group: { key: "@other", by: "other" } });
});
