import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";

import { tmpdir } from "node:os";
import { join } from "node:path";

import { RESERVED_MCP_SERVER_NAMES } from "@intentic/sandbox-contract/policy/reserved-servers";
import { CapabilitySchema, deviceScopesOn, stashedMarker } from "@intentic/sandbox-contract/schemas/capabilities";
import { VAULTED } from "@intentic/sandbox-contract/policy/capability-secrets";
import { gitFullHead, gitHead } from "@intentic/base/git";

import { createApp } from "../../app.js";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { hasSession, markConnected, sessionDir } from "../../browser/sessions/session-store.js";

import { clientFor, collect, errorCode } from "../../harness/route-client.testing.js";
import { tempWorkspace } from "../../harness/route-fakes.testing.js";
import { makeWorkspaceDir, moveWorkspacePath, readWorkspaceFile, removeWorkspacePath } from "../../workspace/files/workspace-files.js";
import { fakeFiles } from "../../workspace/workspace-slice.testing.js";
import { services } from "../../harness/route-services.testing.js";
import { memoryRolesStore } from "../../harness/route-stores.testing.js";
import { testConfig } from "../../env.config.testing.js";
import { commitDocumentWrites } from "../../seams/config-commits/config-write-commits.js";
import { memoryCapabilitiesStore, memoryDismissalsStore } from "../capabilities-slice.testing.js";
import { capabilitiesDocument, fileCapabilitiesStore } from "../capabilities-store.js";
import { publicKeyOf } from "../credentials/ssh-keys.js";
import { fileSshKeyStore } from "../ssh-key-store.js";

// Capabilities routes, driven over the HTTP surface exactly as the browser does; split from app.integration.test.ts.
// Fakes and the client are shared (route-services.testing.ts and its siblings); what lives here is what these routes
// do.

// Workspace files held in memory, by path.
const memoryDisk = () => {
    const disk = new Map<string, string>();
    const files = fakeFiles({
        read: async (path) => disk.get(path),
        write: async (path, content) => void disk.set(path, String(content)),
        remove: async (path) => void disk.delete(path),
    });
    return { disk, files };
};

// What `add` fails with, if it does: it streams, so its refusal arrives on the iteration rather than on the call.
type Client = ReturnType<typeof clientFor>;
const addFailureOf = (client: Client, input: Parameters<Client["capabilities"]["add"]>[0]): Promise<string | undefined> =>
    errorCode((async () => collect(await client.capabilities.add(input)))());

test("capabilities.list reports each capability with its status; a kind with no teardown can't be removed, unknown is NOT_FOUND", async () => {
    // Isolated workspace so recommendations depend on this test's tree, not whatever's checked out under /work.
    const docker = CapabilitySchema.parse({ id: "docker", kind: "docker", config: {} });
    const client = clientFor(createApp(services({ workspace: tempWorkspace([]), capabilities: memoryCapabilitiesStore([docker]) })));
    const listed = await client.capabilities.list();
    expect(listed.recommendations).toEqual([]);
    // `secrets` names the credential keys an edit form must not treat as empty: Docker holds none.
    expect(listed.capabilities).toEqual([expect.objectContaining({ id: "docker", kind: "docker", status: expect.objectContaining({ state: expect.any(String) }), secrets: [] })]);
    // Docker has no teardown (de-privileging live engine state is too destructive): CONFLICT; an unknown id is NOT_FOUND.
    expect(await errorCode(client.capabilities.remove({ id: "docker" }))).toBe("CONFLICT");
    expect(await errorCode(client.capabilities.remove({ id: "ghost" }))).toBe("NOT_FOUND");
});

// Evidence is recorded daemon-side, not client-supplied, so the record matches what was actually on screen.
test("capabilities.dismiss takes a recommendation off the catalog and records what it was declined against", async () => {
    const workspace = tempWorkspace([{ name: "app" }]);
    writeFileSync(join(workspace.root, "app", "docker-compose.yml"), "");
    const dismissals = memoryDismissalsStore();
    const client = clientFor(createApp(services({ workspace, capabilities: memoryCapabilitiesStore([]), capabilityDismissals: dismissals })));
    expect(await client.capabilities.dismiss({ entry: "docker" })).toEqual({ ok: true });
    expect(await dismissals.list()).toEqual([{ entry: "docker", evidence: "app/docker-compose.yml" }]);
    expect((await client.capabilities.list()).recommendations).toEqual([]);
    // Nothing is being suggested for a entry nobody was offered: there is no claim to record a "no" against.
    expect(await errorCode(client.capabilities.dismiss({ entry: "github" }))).toBe("NOT_FOUND");
});

// Preserve the browser profile and its accounts across capability renames.
test("capabilities.rename carries the browser profile and repoints everything that named the old id", async () => {
    const workspace = tempWorkspace([]);
    const roles = memoryRolesStore([{ id: "front", capabilities: ["me", "reddit"] }]);
    const client = clientFor(
        createApp(
            services({
                workspace,
                roles,
                capabilities: memoryCapabilitiesStore([
                    { id: "me", kind: "identity", config: { email: "ada@example.com", openAccounts: "off" } },
                    { id: "reddit", kind: "browser", config: { platform: "reddit", identity: "me" } },
                ]),
            }),
        ),
    );
    // The finished sign-in, the thing worth carrying: a marker beside a profile directory.
    await markConnected(workspace.root, "me");
    mkdirSync(sessionDir(workspace.root, "me"), { recursive: true });

    expect(await client.capabilities.rename({ id: "me", to: "ada" })).toEqual({ ok: true });

    const { capabilities } = await client.capabilities.list();
    expect(capabilities.map((capability) => capability.id).toSorted()).toEqual(["ada", "reddit"]);
    // The account still lives in that identity's browser, and the role still speaks through both.
    expect(capabilities.find((capability) => capability.id === "reddit")?.config["identity"]).toBe("ada");
    expect((await roles.get("front"))?.capabilities).toEqual(["ada", "reddit"]);
    // Still signed in, under the new name: profile and marker both followed.
    expect(await hasSession(workspace.root, "ada")).toBe(true);
    expect(await hasSession(workspace.root, "me")).toBe(false);
    expect(existsSync(sessionDir(workspace.root, "ada"))).toBe(true);
});

test("capabilities.rename refuses a name already in use, an unknown connection, and a kind whose name isn't its own", async () => {
    const client = clientFor(
        createApp(
            services({
                workspace: tempWorkspace([]),
                capabilities: memoryCapabilitiesStore([
                    { id: "docker", kind: "docker", config: { gpu: "off" } },
                    { id: "notes", kind: "mcp", config: { url: "https://notes.example.com/mcp" } },
                    { id: "tasks", kind: "mcp", config: { url: "https://tasks.example.com/mcp" } },
                ]),
            }),
        ),
    );
    expect(await errorCode(client.capabilities.rename({ id: "notes", to: "tasks" }))).toBe("CONFLICT");
    expect(await errorCode(client.capabilities.rename({ id: "ghost", to: "spirit" }))).toBe("NOT_FOUND");
    // The engine is part of the sandbox rather than a connection somebody named: its handler says so.
    expect(await errorCode(client.capabilities.rename({ id: "docker", to: "containers" }))).toBe("CONFLICT");
    // A name the add form would refuse never reaches a handler: the wire schema is the same rule.
    expect(await errorCode(client.capabilities.rename({ id: "notes", to: "-nope" }))).toBe("BAD_REQUEST");
});

// An mcp capability's id becomes its `mcp__<id>__` server name, so it must not be one a daemon server already owns, or
// a same-named external server would shadow it. Discovered from the contract's reserved list rather than enumerated.
test("capabilities.add and rename refuse an id that collides with a daemon server, for a kind whose id becomes a server", async () => {
    const client = clientFor(
        createApp(
            services({
                workspace: tempWorkspace([]),
                capabilities: memoryCapabilitiesStore([{ id: "notes", kind: "mcp", config: { url: "https://notes.example.com/mcp" } }]),
            }),
        ),
    );
    const addFailure = (id: string) => addFailureOf(client, { id, kind: "mcp", config: { url: "https://x.example.com/mcp" } });
    for (const reserved of RESERVED_MCP_SERVER_NAMES) {
        expect(await addFailure(reserved), `add ${reserved}`).toBe("CONFLICT");
        expect(await errorCode(client.capabilities.rename({ id: "notes", to: reserved })), `rename to ${reserved}`).toBe("CONFLICT");
    }
    // An ordinary id for the same kind is not refused by this rule: the add streams and records it.
    expect(await addFailure("komodo")).toBeUndefined();
});

// Ids are one namespace across every tile and add is an upsert: a Windows PC added under a Linux PC's name used to be
// saved over it, re-platforming the machine, and a device added under an SSH connection's name replaced its kind.
test("capabilities.add refuses an id another tile's connection holds, and still saves an edit of a connection's own", async () => {
    const scopes = deviceScopesOn(["shell", "write", "screen"]);
    const linux = { id: "z440", kind: "device", config: { ...scopes, platform: "linux" } } as const;
    const capabilities = memoryCapabilitiesStore([linux, { id: "notes", kind: "mcp", config: { url: "https://notes.example.com/mcp" } }]);
    const client = clientFor(createApp(services({ workspace: tempWorkspace([]), capabilities })));
    // Another card of the same kind, and another kind altogether: both a different connection under a taken name.
    expect(await addFailureOf(client, { id: "z440", kind: "device", config: { ...scopes, platform: "windows" } })).toBe("CONFLICT");
    expect(await addFailureOf(client, { id: "z440", kind: "mcp", config: { url: "https://x.example.com/mcp" } })).toBe("CONFLICT");
    expect(await capabilities.get("z440")).toEqual(linux);

    // An edit is the same kind on the same card, and saves as it always did.
    expect(await addFailureOf(client, { id: "notes", kind: "mcp", config: { url: "https://notes.example.org/mcp" } })).toBeUndefined();
    expect((await capabilities.get("notes"))?.config).toEqual({ url: "https://notes.example.org/mcp" });
});

test("of two adds of one id sent together, one is saved and the other refused", async () => {
    const client = clientFor(createApp(services({ workspace: tempWorkspace([]), capabilities: memoryCapabilitiesStore([]), files: memoryDisk().files })));
    const add = (url: string) => addFailureOf(client, { id: "notes", kind: "mcp", config: { url } });
    const answers = await Promise.all([add("https://one.example.com/mcp"), add("https://two.example.com/mcp")]);
    expect(answers.filter((failure) => failure === "CONFLICT")).toHaveLength(1);
    expect((await client.capabilities.list()).capabilities).toHaveLength(1);
});

test("an account's edit keeps why and when it was opened, which its form never shows", async () => {
    const opened = { platform: "x", purpose: "launch replies", openedAt: "2026-12-01" };
    const store = memoryCapabilitiesStore([{ id: "x-scout", kind: "browser", config: opened }]);
    const client = clientFor(createApp(services({ workspace: tempWorkspace([]), files: memoryDisk().files, capabilities: store })));
    await collect(await client.capabilities.add({ id: "x-scout", kind: "browser", config: { platform: "x", longPosts: "on" } }));
    expect((await store.get("x-scout"))?.config).toEqual({ ...opened, longPosts: "on" });
});

// The connection manifest is committed as it is written (seams/config-commits/config-write-commits.ts): left uncommitted,
// capabilities.json read as the owner's edits and a land touching it was refused.
test("a connection added or removed on its page is committed on its own, leaving nothing for the owner to save", async () => {
    const workspace = tempWorkspace([]);
    const git = (...args: string[]): string => execFileSync("git", args, { cwd: workspace.root, encoding: "utf8" }).trim();
    git("init", "-q");
    git("-c", "user.name=owner", "-c", "user.email=owner@example.com", "commit", "-q", "--allow-empty", "-m", "Initialize workspace");
    const agentWorktrees = { ...services().agentWorktrees, mainDir: () => workspace.root };
    const capabilities = fileCapabilitiesStore(join(workspace.root, capabilitiesDocument.path));
    const daemon = services({ workspace, capabilities, agentWorktrees });
    const client = clientFor(createApp(daemon));
    const stop = commitDocumentWrites(daemon);
    try {
        // The add's entry is stored while its answer streams, past the request: its commit follows on its own.
        await collect(await client.capabilities.add({ id: "notes", kind: "mcp", config: { url: "https://notes.example.com/mcp" } }));
        await waitFor(
            async () => expect(git("log", "-1", "--format=%s", "--name-only").split("\n")).toEqual(["Settings: notes in capabilities.json", "", capabilitiesDocument.path]),
            SETTLES,
        );

        await client.capabilities.remove({ id: "notes" });
        expect(git("log", "-1", "--format=%s")).toBe("Settings: notes removed in capabilities.json");
        expect(git("status", "--porcelain", "--", capabilitiesDocument.path)).toBe("");
    } finally {
        stop();
    }
});

test("capabilities.add composes the entry's image fragment into the overlay and nags for the rebuild; remove drops it", async () => {
    const { disk, files } = memoryDisk();
    // Its own workspace: an add also keeps the skills tree and git's excludes on the real disk, whatever `files` is.
    const workspace = tempWorkspace([]);
    const approved = join(workspace.root, ".intentic/local/environment.approved.Dockerfile");
    // vpn writes ~/.wireguard on the real fs; point HOME at a temp dir, as vpn.handler.integration.test.ts does.
    process.env["HOME"] = mkdtempSync(join(tmpdir(), "app-vpn-home-"));
    const client = clientFor(createApp(services({ workspace, files, capabilities: memoryCapabilitiesStore() })));

    const events = await collect(
        // Auto-connect on with no VPN tooling yet: apply must still land in the manifest and prompt the install
        // rebuild.
        await client.capabilities.add({
            id: "office",
            kind: "vpn",
            config: { provider: "wireguard", config: "[Interface]\nPrivateKey = P\n", autoConnect: "on" },
        }),
    );
    expect(events.some((event) => "message" in event && typeof event["message"] === "string" && event["message"].includes("rebuild"))).toBe(true);
    const approvedFile = disk.get(approved);
    expect(approvedFile).toContain("wireguard-tools");
    expect(approvedFile).toContain("# intentic:runtime --device=/dev/net/tun");

    // Removing the last fragment-bearing capability recomposes the overlay away (stock container, no custom).
    await client.capabilities.remove({ id: "office" });
    expect(disk.get(approved)).toBeUndefined();
});

// VAULTED lets an edit keep a credential the sender never saw: empty fails to dial, an absent key fails the schema.
// Refusing a marker with nothing behind it matters too: letting it through writes the literal marker into a conf file.
test("capabilities.add keeps a credential the sender never saw, and refuses to keep one that isn't there", async () => {
    process.env["HOME"] = mkdtempSync(join(tmpdir(), "app-vpn-edit-home-"));
    const { files } = memoryDisk();
    const store = memoryCapabilitiesStore();
    const client = clientFor(createApp(services({ workspace: tempWorkspace([]), files, capabilities: store })));
    const conf = "[Interface]\nPrivateKey = REAL\n";
    await collect(await client.capabilities.add({ id: "office", kind: "vpn", config: { provider: "wireguard", config: conf, autoConnect: "on" } }));
    // What a browser is told it holds: the shape and the names of its credentials, never the values.
    const [listed] = (await client.capabilities.list()).capabilities;
    expect(listed?.config).toEqual({ provider: "wireguard", autoConnect: "on" });
    expect(listed?.secrets).toEqual(["config"]);

    // The edit: one answer changed, the credential kept.
    await collect(
        await client.capabilities.add({ id: "office", kind: "vpn", config: { provider: "wireguard", config: VAULTED, autoConnect: "off" } }),
    );
    expect((await store.get("office"))?.config).toEqual({ provider: "wireguard", config: conf, autoConnect: "off" });

    // Nothing stored behind the marker: a fresh id has no credential to keep.
    expect(await addFailureOf(client, { id: "fresh", kind: "vpn", config: { provider: "wireguard", config: VAULTED } })).toBe("BAD_REQUEST");
});

// (2026-12-29) Extra headers and an address were sent to the form whole, a key among them. The form now gets neither, so an
// edit says what it keeps, and what it does not say is not lost.
test("an endpoint's headers are kept unless the edit replaces or removes them, and a form that knows nothing of them loses none", async () => {
    const headers = "X-Tenant: acme\nAuthorization: Bearer hdr-Zk8Wq3Lm9Tn5";
    const config = { baseUrl: "https://acme:pwd-Rt6Yb1Nc8Xe3@llm.example.com/v1", protocol: "openai" as const };
    const store = memoryCapabilitiesStore([{ id: "gw", kind: "endpoint", config: { ...config, headers } }]);
    const endpointModels = { ...services().endpointModels, models: async () => ({ models: [], default: "" }) };
    const client = clientFor(createApp(services({ workspace: tempWorkspace([]), capabilities: store, endpointModels })));
    const listed = (await client.capabilities.list()).capabilities.find((entry) => entry.id === "gw");
    expect(listed?.config).toEqual({
        baseUrl: "https://llm.example.com/v1",
        protocol: "openai",
        hasSecret: false,
        hasHeaders: true,
        headerNames: "X-Tenant, Authorization",
    });
    expect(listed?.secrets.toSorted()).toEqual(["baseUrl", "headers"]);

    const edited = async (change: Record<string, string>): Promise<unknown> => {
        const typed = { baseUrl: "https://llm.example.com/v1", protocol: "openai" as const, ...change };
        await collect(await client.capabilities.add({ id: "gw", kind: "endpoint", config: typed }));
        return (await store.get("gw"))?.config;
    };
    expect(await edited({ headers: VAULTED, apiKey: "ollama" })).toEqual({ ...config, apiKey: "ollama", headers });
    // A page opened before the update sends what it was given: no headers, and none mentioned.
    expect(await edited({})).toEqual({ ...config, headers });
    expect(await edited({ headers: "X-Tenant: other" })).toEqual({ ...config, headers: "X-Tenant: other" });
    expect(await edited({ headers: "" })).toEqual(config);
});

test("a key in a server's address is kept while the edit stays on that server, and goes to no other", async () => {
    const url = "https://mcp.example.com/mcp?key=adr-7Hd2Kf9Lp4Vs";
    const store = memoryCapabilitiesStore([{ id: "search", kind: "mcp", config: { url } }]);
    const asked: string[] = [];
    const check = async (address: string) => {
        asked.push(address);
        return { auth: "open" as const };
    };
    const mcpSignIns = { ...services().mcpSignIns, check };
    const client = clientFor(createApp(services({ workspace: tempWorkspace([]), capabilities: store, mcpSignIns })));
    const edited = async (to: string): Promise<unknown> => {
        await collect(await client.capabilities.add({ id: "search", kind: "mcp", config: { url: to } }));
        return (await store.get("search"))?.config;
    };
    expect(await edited("https://mcp.example.com/mcp")).toEqual({ url });
    // The form asks what the server wants of the address it was shown, and is answered for the one that is stored.
    await client.capabilities.mcpAuth({ url: "https://mcp.example.com/mcp", keeping: "search" });
    expect(asked).toEqual([url, url]);
    expect(await edited("https://mcp.other.example/mcp")).toEqual({ url: "https://mcp.other.example/mcp" });
});

// The key the sandbox makes for an ssh form, over the wire: the answer is the public half and a token, never the private
// half; the add trades the token for the key once; the list shows the public half again and withholds the rest.
test("capabilities.sshKey answers a public key and a one-time token, which one add trades for the private half", async () => {
    process.env["HOME"] = mkdtempSync(join(tmpdir(), "app-ssh-key-home-"));
    const { files } = memoryDisk();
    const store = memoryCapabilitiesStore();
    const config = { ...testConfig, sandbox: { ...testConfig.sandbox, name: "Ada's box" } };
    // The key store sits in the auth root; the ssh card puts its private half there, never beside the alias.
    const sshKeys = fileSshKeyStore(join(mkdtempSync(join(tmpdir(), "app-ssh-key-auth-")), "ssh-keys"));
    const client = clientFor(createApp(services({ workspace: tempWorkspace([]), files, capabilities: store, config, sshKeys })));
    const key = await client.capabilities.sshKey();
    // Only what the browser may hold: the line to authorize, and the token standing in for the rest.
    expect(Object.keys(key).toSorted()).toEqual(["publicKey", "token"]);
    expect(key.publicKey).toMatch(/^ssh-ed25519 AAAAC3NzaC1lZDI1NTE5\S+ intentic-Ada-s-box$/);

    const form = { auth: "generated" as const, host: "box.example.com", port: 22, user: "deploy", privateKey: stashedMarker(key.token) };
    await collect(await client.capabilities.add({ id: "box", kind: "ssh", config: form }));

    // Stored is the key that public line belongs to, never the marker.
    const stored = await store.get("box");
    const storedKey = stored?.kind === "ssh" && stored.config.auth === "generated" ? stored.config.privateKey : "";
    expect(publicKeyOf(storedKey)).toBe(key.publicKey);
    expect(await sshKeys.get("box")).toBe(storedKey);
    const [listed] = (await client.capabilities.list()).capabilities;
    expect(listed?.config).toEqual({ host: "box.example.com", port: 22, user: "deploy", auth: "generated", publicKey: key.publicKey });
    expect(listed?.secrets).toEqual(["privateKey"]);

    // The token has done its one job: a second add naming it is refused, as is a token never issued.
    expect(await addFailureOf(client, { id: "again", kind: "ssh", config: form })).toBe("BAD_REQUEST");
    expect(await addFailureOf(client, { id: "forged", kind: "ssh", config: { ...form, privateKey: stashedMarker("never-issued") } })).toBe("BAD_REQUEST");
    expect(await store.get("again")).toBeUndefined();
});

// A plugin's hooks run inside the agent's session, so its install pins the commit its branch named then: the stored
// entry carries it, and only adding the plugin again moves it (plugin.handler.ts).
test("capabilities.add stores the commit a plugin installed at, resolved from the branch it was added at", async () => {
    const remote = mkdtempSync(join(tmpdir(), "plugin-route-remote-"));
    const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    git(remote, "init", "-q");
    writeFileSync(join(remote, "README.md"), "a plugin\n");
    git(remote, "add", "-A");
    git(remote, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "one");
    const head = git(remote, "rev-parse", "HEAD");
    const capabilities = memoryCapabilitiesStore([]);
    const client = clientFor(
        createApp(
            services({
                workspace: tempWorkspace([]),
                capabilities,
                files: fakeFiles({ read: readWorkspaceFile, mkdir: makeWorkspaceDir, remove: removeWorkspacePath, move: moveWorkspacePath }),
                git: { head: gitHead, fullHead: gitFullHead },
            }),
        ),
    );

    const url = `file://${remote}`;
    await collect(await client.capabilities.add({ id: "helper", kind: "plugin", config: { url, ref: "HEAD" } }));

    expect(await capabilities.get("helper")).toEqual({ id: "helper", kind: "plugin", config: { url, ref: "HEAD", commit: head } });
});
