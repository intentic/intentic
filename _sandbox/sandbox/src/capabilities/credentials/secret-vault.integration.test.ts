import { mkdtempSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import { redactText, secretReference, secretValues } from "@intentic/output-cleaners/cleaners";
import { type Capability, CapabilitySchema } from "@intentic/sandbox-contract/schemas/capabilities";
import { VAULTED } from "@intentic/sandbox-contract/policy/capability-secrets";
import { maskDeep, maskTargets } from "../../agent/tools/agent-redaction.js";
import { secretRegistryOf } from "../../secrets/secret-registry.js";
import {
    type CapabilitiesStore,
    type ExposedCredential,
    fileCapabilitiesStore,
    vaultManifestSecrets,
    withSecretVault,
} from "../capabilities-store.js";
import { capabilitySecretsDocument, fileSecretVault } from "./secret-vault.js";

// Pins the split: the manifest on disk holds a connection's shape but never its credential, while every store reader
// still gets a whole Capability.

const vaulted = (): { store: CapabilitiesStore; manifest: string; vaultPath: string } => {
    const root = mkdtempSync(join(tmpdir(), "vault-"));
    const manifest = join(root, STATE_DIR, "config", "capabilities.json");
    const vaultPath = join(root, "auth", "capability-secrets.json");
    const inner = fileCapabilitiesStore(manifest);
    return { store: withSecretVault(inner, fileSecretVault(capabilitySecretsDocument, vaultPath), async () => new Map()), manifest, vaultPath };
};

const onDisk = async (path: string): Promise<string> => readFile(path, "utf8").catch(() => "");

const mcp = (id: string, token: string): Capability => ({ id, kind: "mcp", config: { url: "https://a/mcp", token } });
const browser = (id: string, password: string): Capability => ({ id, kind: "browser", config: { platform: "reddit", password } });

test("the manifest on disk carries a marker, never the credential", async () => {
    const { store, manifest, vaultPath } = vaulted();
    await store.upsert(mcp("linear", "mcp_tok_9f2b1c7e4a0d"));
    const written = await onDisk(manifest);
    expect(written).not.toContain("mcp_tok_9f2b1c7e4a0d");
    expect(written).toContain(VAULTED);
    expect(written).toContain("https://a/mcp");
    expect(await onDisk(vaultPath)).toContain("mcp_tok_9f2b1c7e4a0d");
});

test("reads rehydrate, so every existing caller still gets a whole capability", async () => {
    const { store } = vaulted();
    await store.upsert(mcp("linear", "mcp_tok_9f2b1c7e4a0d"));
    await store.upsert(mcp("sentry", "mcp_tok_0011223344ff"));
    expect(await store.get("linear")).toEqual({ id: "linear", kind: "mcp", config: { url: "https://a/mcp", token: "mcp_tok_9f2b1c7e4a0d" } });
    expect((await store.list()).map((entry) => (entry.config as { token: string }).token)).toEqual(["mcp_tok_9f2b1c7e4a0d", "mcp_tok_0011223344ff"]);
});

test("re-upserting a capability read WITHOUT rehydration keeps the stored value instead of vaulting the marker", async () => {
    const { store, vaultPath } = vaulted();
    await store.upsert(mcp("linear", "mcp_tok_9f2b1c7e4a0d"));
    await store.upsert(mcp("linear", VAULTED));
    expect((await store.get("linear"))?.config).toMatchObject({ token: "mcp_tok_9f2b1c7e4a0d" });
    expect(await onDisk(vaultPath)).toContain("mcp_tok_9f2b1c7e4a0d");
});

test("removing a capability takes its credential with it", async () => {
    const { store, vaultPath } = vaulted();
    await store.upsert(mcp("linear", "mcp_tok_9f2b1c7e4a0d"));
    expect(await store.remove("linear")).toBe(true);
    expect(await onDisk(vaultPath)).not.toContain("mcp_tok_9f2b1c7e4a0d");
    expect(await store.get("linear")).toBeUndefined();
});

test("editing a capability to drop a credential drops it from the vault too", async () => {
    const { store, vaultPath } = vaulted();
    await store.upsert(browser("reddit", "Xk4!mQ2pRt7@wZ9aBc1_"));
    await store.upsert({ id: "reddit", kind: "browser", config: { platform: "reddit" } });
    expect(await onDisk(vaultPath)).not.toContain("Xk4!mQ2pRt7@wZ9aBc1_");
});

// upsert only vaults what it saves; a service connected before the split, hand-edited, or restored keeps its credential
// in the readable file until swept.

const swept = () => {
    const root = mkdtempSync(join(tmpdir(), "sweep-"));
    const manifest = join(root, STATE_DIR, "config", "capabilities.json");
    const auth = join(root, "auth");
    const inner = fileCapabilitiesStore(manifest);
    const vault = fileSecretVault(capabilitySecretsDocument, join(auth, "capability-secrets.json"));
    const told: ExposedCredential[] = [];
    const sweepOver = (store: CapabilitiesStore): Promise<readonly string[]> =>
        vaultManifestSecrets(store, vault, async () => new Map(), { onExposed: async (exposed) => void told.push(exposed) });
    return {
        inner,
        vault,
        manifest,
        auth,
        told,
        sweepOver,
        sweep: () => sweepOver(inner),
        store: withSecretVault(inner, vault, async () => new Map()),
    };
};

test("every credential sitting in the manifest is moved into the vault and named in the answer, once", async () => {
    const { inner, vault, manifest, sweep } = swept();
    // Written through the raw store, the shape a pre-split save or hand-edit leaves behind.
    const [first, second] = ["mcp_tok_9f2b1c7e4a0d", "Xk4!mQ2pRt7@wZ9aBc1_"];
    await inner.upsert(mcp("linear", first));
    await inner.upsert(browser("reddit", second));
    expect(await onDisk(manifest)).toContain(first);

    expect((await sweep()).toSorted()).toEqual(["linear", "reddit"]);
    const written = await onDisk(manifest);
    expect(written).not.toContain(first);
    expect(written).not.toContain(second);
    // A rehydrating read still hands back the whole capability afterward.
    expect((await withSecretVault(inner, vault, async () => new Map()).get("linear"))?.config).toEqual({ url: "https://a/mcp", token: first });
    // A second boot moves nothing.
    expect(await sweep()).toEqual([]);
    expect(await onDisk(manifest)).toBe(written);
});

test("a value in BOTH places keeps the vault's, the one a working service authenticates with", async () => {
    const { inner, vault, sweep } = swept();
    await inner.upsert(mcp("linear", "mcp_tok_stale00000000"));
    await vault.set("linear", { token: "mcp_tok_9f2b1c7e4a0d" });

    expect(await sweep()).toEqual(["linear"]);
    expect(await vault.get("linear")).toEqual({ token: "mcp_tok_9f2b1c7e4a0d" });
});

test("the vault reports every value it holds: what the output filter masks by value", async () => {
    const root = mkdtempSync(join(tmpdir(), "vault-"));
    const vault = fileSecretVault(capabilitySecretsDocument, join(root, "capability-secrets.json"));
    await vault.set("reddit", { password: "Xk4!mQ2pRt7@wZ9aBc1_" });
    await vault.set("vpnbox", { presharedKey: "K7mNp2qR8tVw3xYz5aBc", config: "conf-body-aaaa" });
    expect((await vault.values()).toSorted()).toEqual(["K7mNp2qR8tVw3xYz5aBc", "Xk4!mQ2pRt7@wZ9aBc1_", "conf-body-aaaa"]);
    await vault.remove("vpnbox");
    expect(await vault.values()).toEqual(["Xk4!mQ2pRt7@wZ9aBc1_"]);
});

// An unreadable vault reads as empty, so a save on top of it would write the other connections' credentials out of
// existence and, for an unrehydrated re-save, vault the marker itself as the value.
test("a vault that cannot be read refuses every save and is left exactly as it was", async () => {
    const { store, vaultPath } = vaulted();
    await store.upsert(mcp("linear", "mcp_tok_9f2b1c7e4a0d"));
    const garbled = `{"linear": {"token": "mcp_tok_9f2b1c7e4a0d"`;
    await writeFile(vaultPath, garbled, "utf8");
    await expect(store.upsert(mcp("sentry", "mcp_tok_0011223344ff"))).rejects.toThrow("capability-secrets.json could not be read by this build");
    await expect(store.upsert(mcp("linear", VAULTED))).rejects.toThrow("capability-secrets.json could not be read by this build");
    expect(await onDisk(vaultPath)).toBe(garbled);
});

/* A credential typed among what is no secret: an endpoint's extra headers, a server's own address. Every one invented. */

const HEADER_TOKEN = "hdr-Zk8Wq3Lm9Tn5Vc2";
const LOOSE_LINE = "loose-Pq4Rs7Uv1Xy6";
const URL_KEY = "adr-7Hd2Kf9Lp4Vs8Gj";
const URL_PASSWORD = "pwd-Rt6Yb1Nc8Xe3Mw5";
const TYPED = [HEADER_TOKEN, LOOSE_LINE, URL_KEY, URL_PASSWORD];

const HEADERS = `Content-Type: application/json\nAuthorization: Bearer ${HEADER_TOKEN}\n# ${LOOSE_LINE}`;
const gateway: Capability = {
    id: "gw",
    kind: "endpoint",
    config: { baseUrl: `https://acme:${URL_PASSWORD}@llm.example.com/v1`, protocol: "openai", headers: HEADERS },
};
const search: Capability = { id: "search", kind: "mcp", config: { url: `https://mcp.example.com/mcp?tools=web&key=${URL_KEY}` } };

test("an endpoint's headers and the key in an address leave the manifest, and every reader still gets them", async () => {
    const { store, manifest, vaultPath } = vaulted();
    await store.upsert(gateway);
    await store.upsert(search);
    const written = await onDisk(manifest);
    for (const value of TYPED) {
        expect(written).not.toContain(value);
        expect(await onDisk(vaultPath)).toContain(value);
    }
    expect(await fileCapabilitiesStore(manifest).list()).toEqual([
        { id: "gw", kind: "endpoint", config: { baseUrl: "https://llm.example.com/v1", protocol: "openai", headers: VAULTED } },
        { id: "search", kind: "mcp", config: { url: "https://mcp.example.com/mcp?tools=web" } },
    ]);
    expect(await store.list()).toEqual([gateway, search]);
    expect(await store.get("search")).toEqual(search);
});

test("the sweep moves headers and address keys once, telling of each credential by its connection and its place, never by its value", async () => {
    const { inner, manifest, told, sweep, store } = swept();
    const routing: Capability = {
        id: "routing",
        kind: "endpoint",
        config: { baseUrl: "https://llm.example.com/v1", protocol: "openai", headers: "X-Title: Acme" },
    };
    for (const entry of [gateway, search, routing]) {
        await inner.upsert(entry);
    }
    expect((await sweep()).toSorted()).toEqual(["gw", "routing", "search"]);
    expect(await store.list()).toEqual([gateway, search, routing]);
    // A header that says nothing secret is moved with the rest and is nothing to replace.
    expect(told).toEqual([
        { id: "gw", held: ["the sign-in or key in its address", "its extra headers Authorization"] },
        { id: "search", held: ["the sign-in or key in its address"] },
    ]);
    const written = await onDisk(manifest);
    for (const value of TYPED) {
        expect(written).not.toContain(value);
        expect(JSON.stringify(told)).not.toContain(value);
    }
    expect(await sweep()).toEqual([]);
    expect(told).toHaveLength(2);
    expect(await onDisk(manifest)).toBe(written);
});

test("a sweep cut between the vault and the manifest has lost nothing, and the next one finishes it", async () => {
    const { inner, manifest, vault, sweep, sweepOver, store } = swept();
    await inner.upsert(gateway);
    const before = await onDisk(manifest);
    const cut: CapabilitiesStore = {
        ...inner,
        upsert: async () => {
            throw new Error("the disk went away");
        },
    };
    await expect(sweepOver(cut)).rejects.toThrow("the disk went away");
    expect(await onDisk(manifest)).toBe(before);
    expect((await vault.get("gw"))["headers"]).toBe(HEADERS);
    expect(await store.list()).toEqual([gateway]);
    expect(await sweep()).toEqual(["gw"]);
    expect(await store.list()).toEqual([gateway]);
});

// A build from before the split lays the vault's values over the manifest's by key, whatever they are.
test("an older build started over the new files reads the same connections", async () => {
    const { inner, vault, store } = swept();
    await store.upsert(gateway);
    await store.upsert(search);
    const older = await Promise.all(
        (await inner.list()).map(async (entry) => CapabilitySchema.parse({ ...entry, config: { ...entry.config, ...(await vault.get(entry.id)) } })),
    );
    expect(older).toEqual([gateway, search]);
});

test("an address changed in the manifest by hand keeps its key on the same server, and takes it to no other", async () => {
    const { inner, store } = swept();
    await store.upsert(search);
    const at = async (url: string): Promise<unknown> => {
        await inner.upsert({ id: "search", kind: "mcp", config: { url } });
        return (await store.get("search"))?.config;
    };
    expect(await at("https://mcp.example.com/v2/mcp")).toEqual({ url: `https://mcp.example.com/v2/mcp?key=${URL_KEY}` });
    expect(await at("https://mcp.example.com:8443/mcp")).toEqual({ url: "https://mcp.example.com:8443/mcp" });
    expect(await at("https://mcp.elsewhere.example/mcp")).toEqual({ url: "https://mcp.elsewhere.example/mcp" });
    expect(await at("https://mcp.example.com/mcp?key=adr-replaced-0001")).toEqual({ url: "https://mcp.example.com/mcp?key=adr-replaced-0001" });
});

test("each header value and address key masks by its own reference, in the tools and in the terminal alike", async () => {
    const { store, vault, auth } = swept();
    await store.upsert(gateway);
    await store.upsert(search);
    const printed = (bearer: string, password: string, loose: string, key: string): string =>
        [
            `curl -H 'Content-Type: application/json' -H 'X-Sent: ${bearer}' https://acme:${password}@llm.example.com/v1`,
            `note ${loose}`,
            `https://mcp.example.com/mcp?tools=web&key=${key}`,
        ].join("\n");
    const raw = printed(HEADER_TOKEN, URL_PASSWORD, LOOSE_LINE, URL_KEY);
    const [bearer, password, loose, key] = ["gw/headers/Authorization", "gw/baseUrl/password", "gw/headers/line-3", "search/url/key"].map(
        secretReference,
    );
    const masked = printed(bearer ?? "", password ?? "", loose ?? "", key ?? "");
    expect(maskDeep(raw, maskTargets(await secretRegistryOf(vault, { all: async () => ({}) })()))).toBe(masked);
    expect(redactText(raw, secretValues({ AGENT_AUTH_DIR: auth }))).toBe(masked);
});
