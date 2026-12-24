import { execFile } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { gitCheckout, gitClone, gitFullHead, gitHead } from "@intentic/base/git";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentTurn } from "@intentic/sandbox-contract/schemas/agent";
import type { ExtensionUpdate } from "@intentic/sandbox-contract/schemas/extension-updates";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { createApp } from "../app.js";
import { extensionDir, extensionsRoot } from "../capabilities/extension-dirs.js";
import { previousDir } from "../capabilities/git-checkout.js";
import { clientFor } from "../harness/route-client.testing.js";
import { fakeFiles } from "../workspace/workspace-slice.testing.js";
import { type ServiceOverrides, services } from "../harness/route-services.testing.js";
import { memoryCapabilitiesStore } from "../capabilities/capabilities-slice.testing.js";
import { makeWorkspaceDir, moveWorkspacePath, readWorkspaceFile, removeWorkspacePath } from "../workspace/files/workspace-files.js";
import { workspacePaths } from "../workspace/workspace.js";
import type { Services } from "../composition.js";
import { readExtensionEnablement } from "../capabilities/extension-inventory/extension-enablement.js";
import { applyExtensionUpdate, checkExtensionUpdates, readExtensionUpdateState, resumeExtensionHealthWatches } from "./extension-updates.js";
import { readUpdatePolicies, writeUpdatePolicy } from "./extension-update-policy.js";

// Update lifecycle end-to-end (discover, preview, apply, revert), driven over the daemon's HTTP surface, browser-style.
// Against real git fixtures standing in for the author's repo and the registry.

const exec = promisify(execFile);
const git = (dir: string, ...args: string[]) => exec("git", ["-C", dir, ...args]);
const commit = async (dir: string): Promise<string> => {
    await git(dir, "add", "-A");
    await git(dir, "-c", "user.name=t", "-c", "user.email=t@t.dev", "commit", "-q", "-m", "release");
    return (await git(dir, "rev-parse", "HEAD")).stdout.trim();
};

const MANIFEST_V1 = {
    publisher: "acme",
    name: "demo",
    version: "1.0.0",
    engines: { intentic: "^2" },
    entry: "dist/extension.js",
    permissions: { sandbox: ["GET /panels"] },
};
// Grows the manifest by one declared route; that's the powers diff's whole subject.
const MANIFEST_V2 = { ...MANIFEST_V1, version: "1.1.0", permissions: { sandbox: ["GET /panels", "POST /panels/*/start"] } };

const authorRepo = async (): Promise<{ url: string; v1: string; v2: string }> => {
    const dir = mkdtempSync(join(tmpdir(), "ext-author-"));
    await git(dir, "init", "-q");
    await mkdir(join(dir, "dist"), { recursive: true });
    await writeFile(join(dir, "dist", "extension.js"), "export default { activate() {} };");
    await writeFile(join(dir, "intentic-extension.json"), JSON.stringify(MANIFEST_V1));
    const v1 = await commit(dir);
    await writeFile(join(dir, "intentic-extension.json"), JSON.stringify(MANIFEST_V2));
    const v2 = await commit(dir);
    return { url: dir, v1, v2 };
};

// A release after v1 that asks for exactly what v1 did: the kind the automatic answer takes by itself.
const samePowersRelease = async (author: { url: string }): Promise<string> => {
    await writeFile(join(author.url, "intentic-extension.json"), JSON.stringify({ ...MANIFEST_V1, version: "1.0.1" }));
    return commit(author.url);
};

// Registry repo with one row pointing at the author's repo; `entry` overrides let a test bless or block the listing.
const registryRepo = async (author: { url: string }, sha: string, entry: object = {}): Promise<string> => {
    const dir = mkdtempSync(join(tmpdir(), "ext-registry-"));
    await git(dir, "init", "-q");
    await mkdir(join(dir, ".claude-plugin"), { recursive: true });
    await writeFile(
        join(dir, ".claude-plugin", "marketplace.json"),
        JSON.stringify({
            name: "test-registry",
            plugins: [{ name: "acme.demo", kind: "extension", version: "1.1.0", source: { source: "url", url: author.url, sha }, ...entry }],
        }),
    );
    await commit(dir);
    return dir;
};

// Workspace with v1 installed the way the capability handler leaves it: a checkout pinned at the sha. `configRef`
// stands for a capabilities.json whose ref was edited by hand, which moves no checkout.
const installedWorkspace = async (
    author: { url: string; v1: string },
    registry: string,
    configRef: string = author.v1,
    extra: ServiceOverrides = {},
) => {
    const workspace = workspacePaths(mkdtempSync(join(tmpdir(), "ext-updates-")));
    await mkdir(extensionsRoot(workspace.root), { recursive: true });
    await exec("git", ["clone", "-q", author.url, extensionDir(workspace.root, "demo")]);
    await git(extensionDir(workspace.root, "demo"), "checkout", "--detach", "-q", author.v1);
    const svc = services({
        workspace,
        capabilities: memoryCapabilitiesStore([{ id: "demo", kind: "extension", config: { url: author.url, ref: configRef, registry } }]),
        // Real git/files verbs, not stubs: this suite is about clones, swaps and heads against the fixtures above.
        git: { clone: gitClone, checkout: gitCheckout, head: gitHead, fullHead: gitFullHead },
        files: fakeFiles({ read: readWorkspaceFile, mkdir: makeWorkspaceDir, remove: removeWorkspacePath, move: moveWorkspacePath }),
        ...extra,
    });
    return { workspace, svc, client: clientFor(createApp(svc)) };
};

const installedVersion = async (root: string): Promise<string> =>
    (JSON.parse(await readFile(join(extensionDir(root, "demo"), "intentic-extension.json"), "utf8")) as { version: string }).version;

test("discover → preview → apply → revert: the whole update lifecycle over the wire", async () => {
    const author = await authorRepo();
    const registry = await registryRepo(author, author.v2, { securityFix: true });
    const { workspace, svc, client } = await installedWorkspace(author, registry);

    await checkExtensionUpdates(svc);
    const state = await readExtensionUpdateState(workspace.root);
    expect(state.extensions["acme.demo"]?.update).toMatchObject({ ref: author.v2, version: "1.1.0", trust: "listed", securityFix: true });

    const listed = await client.extensions.list();
    const row = listed.extensions.find((extension) => extension.id === "demo");
    // Unabbreviated, so Browse's equality with the registry's pinned ref can hold at all.
    expect(row?.commit).toBe(author.v1);
    expect(row?.update?.ref).toBe(author.v2);
    // Nothing written: automatic, the sandbox's default, which this extension follows rather than answering for itself.
    expect(row?.updatePolicy).toEqual({ updates: "auto", advisories: "auto-disable" });
    expect(row?.updatePolicyOwn).toBe(false);
    expect(listed.updateDefaults).toEqual({ updates: "auto", advisories: "auto-disable" });
    // v2 asks for a new route, so automatic leaves it to a person and says why.
    expect(row?.update?.needsReview).toContain("POST /panels/*/start");
    expect(listed.updatesCheckedAt).toEqual(expect.any(String));

    const preview = await client.extensions.updatePreview({ id: "demo" });
    expect(preview).toMatchObject({ ref: author.v2, version: "1.1.0", installedVersion: "1.0.0", compatible: true });
    expect(preview.powers.added).toEqual(["its UI calls the sandbox route POST /panels/*/start"]);
    expect(preview.powers.removed).toEqual([]);
    // It starts no agent runs, so there are no jobs to place before the update lands.
    expect(preview.modelRoles).toEqual([]);

    const applied = await client.extensions.applyUpdate({ id: "demo" });
    expect(applied.ref).toBe(author.v2);
    expect(await installedVersion(workspace.root)).toBe("1.1.0");
    expect((await svc.capabilities.get("demo"))?.config).toMatchObject({ ref: author.v2 });
    const kept = JSON.parse(await readFile(join(previousDir(extensionsRoot(workspace.root), "demo"), "intentic-extension.json"), "utf8")) as {
        version: string;
    };
    expect(kept.version).toBe("1.0.0");
    expect((await client.extensions.list()).extensions.find((extension) => extension.id === "demo")?.commit).toBe(author.v2);
    const afterApply = await readExtensionUpdateState(workspace.root);
    expect(afterApply.extensions["acme.demo"]?.update).toBeUndefined();
    expect(afterApply.extensions["acme.demo"]?.health?.state).toBe("watching");

    const reverted = await client.extensions.revert({ id: "demo" });
    expect(reverted.ref).toBe(author.v1);
    expect(await installedVersion(workspace.root)).toBe("1.0.0");
    expect((await svc.capabilities.get("demo"))?.config).toMatchObject({ ref: author.v1 });
});

test("a ref bumped by hand with the checkout left behind is still offered, and updating moves the checkout", async () => {
    const author = await authorRepo();
    const registry = await registryRepo(author, author.v2);
    // The config already names v2; the code on disk, which is what runs, is v1.
    const { workspace, svc, client } = await installedWorkspace(author, registry, author.v2);

    await checkExtensionUpdates(svc);
    expect((await readExtensionUpdateState(workspace.root)).extensions["acme.demo"]?.update?.ref).toBe(author.v2);

    const applied = await client.extensions.applyUpdate({ id: "demo", ref: author.v2 });
    expect(applied.ref).toBe(author.v2);
    expect(await installedVersion(workspace.root)).toBe("1.1.0");
    expect((await client.extensions.list()).extensions.find((extension) => extension.id === "demo")?.commit).toBe(author.v2);
    expect((await readExtensionUpdateState(workspace.root)).extensions["acme.demo"]?.health).toMatchObject({ state: "watching", fromRef: author.v1 });
});

test("a blocked listing raises an advisory and pulls the switch: the fail-safe direction", async () => {
    const author = await authorRepo();
    const registry = await registryRepo(author, author.v2, { trust: "blocked", trustReason: "exfiltrates the panel token" });
    const { workspace, svc, client } = await installedWorkspace(author, registry);

    await checkExtensionUpdates(svc);

    const state = await readExtensionUpdateState(workspace.root);
    expect(state.extensions["acme.demo"]?.advisory).toMatchObject({ reason: "exfiltrates the panel token", autoDisabled: true });
    expect((await readExtensionEnablement(workspace.root))["acme.demo"]).toBe(false);
    const row = (await client.extensions.list()).extensions.find((extension) => extension.id === "demo");
    expect(row?.enabled).toBe(false);
    expect(row?.advisory?.reason).toContain("exfiltrates");
    expect(row?.update).toBeUndefined();
});

test("a listed release asking for nothing new takes itself by default, health-watched and marked as unattended", async () => {
    const author = await authorRepo();
    const same = await samePowersRelease(author);
    const registry = await registryRepo(author, same);
    const { workspace, svc } = await installedWorkspace(author, registry);

    await checkExtensionUpdates(svc);

    expect(await installedVersion(workspace.root)).toBe("1.0.1");
    const record = (await readExtensionUpdateState(workspace.root)).extensions["acme.demo"];
    expect(record?.update).toBeUndefined();
    expect(record?.health).toMatchObject({ state: "watching", fromRef: author.v1, automatic: true });
    expect(record?.healthWatch).toEqual({ id: "demo", autoRevert: true });
});

test("an extension's own Notify outranks the sandbox's automatic default", async () => {
    const author = await authorRepo();
    const same = await samePowersRelease(author);
    const registry = await registryRepo(author, same);
    const { workspace, svc, client } = await installedWorkspace(author, registry);
    await client.extensions.setUpdatePolicy({ id: "demo", updates: "notify" });

    await checkExtensionUpdates(svc);

    expect(await installedVersion(workspace.root)).toBe("1.0.0");
    const row = (await client.extensions.list()).extensions.find((extension) => extension.id === "demo");
    expect(row?.update).toMatchObject({ ref: same });
    expect(row?.update?.needsReview).toBeUndefined();
    expect(row).toMatchObject({ updatePolicy: { updates: "notify" }, updatePolicyOwn: true });

    // `default` drops its own answer: it follows the sandbox again, and the record that held only that answer goes.
    await client.extensions.setUpdatePolicy({ id: "demo", updates: "default" });
    expect((await readUpdatePolicies(workspace.root))["acme.demo"]).toBeUndefined();
    await waitFor(async () => expect(await installedVersion(workspace.root)).toBe("1.0.1"), SETTLES);
});

test("the sandbox's switch holds every extension without an answer of its own, and turning it back on takes what waits", async () => {
    const author = await authorRepo();
    const same = await samePowersRelease(author);
    const registry = await registryRepo(author, same);
    const { workspace, svc, client } = await installedWorkspace(author, registry);
    await client.extensions.setUpdateDefaults({ updates: "notify" });

    await checkExtensionUpdates(svc);

    expect(await installedVersion(workspace.root)).toBe("1.0.0");
    const listed = await client.extensions.list();
    expect(listed.updateDefaults).toEqual({ updates: "notify", advisories: "auto-disable" });
    expect(listed.extensions.find((extension) => extension.id === "demo")).toMatchObject({ updatePolicy: { updates: "notify" }, updatePolicyOwn: false });

    // Not at the next check: the switch itself looks at the update already waiting.
    await client.extensions.setUpdateDefaults({ updates: "auto" });
    // The background update swaps the checkout before it writes the health record.
    await waitFor(async () => {
        expect((await readExtensionUpdateState(workspace.root)).extensions["acme.demo"]?.health?.automatic).toBe(true);
    }, SETTLES);
    expect(await installedVersion(workspace.root)).toBe("1.0.1");
});

test("a release held for its powers stays held pass after pass; one that failed to take is tried again", async () => {
    const author = await authorRepo();
    const held = await registryRepo(author, author.v2);
    const { workspace, svc } = await installedWorkspace(author, held);
    await checkExtensionUpdates(svc);
    await checkExtensionUpdates(svc);
    expect(await installedVersion(workspace.root)).toBe("1.0.0");
    expect((await readExtensionUpdateState(workspace.root)).extensions["acme.demo"]).toMatchObject({ autoHeld: "review" });

    const other = await authorRepo();
    const same = await samePowersRelease(other);
    const registry = await registryRepo(other, same);
    const second = await installedWorkspace(other, registry);
    // The author's repository is unreachable for the first pass, so taking the release fails.
    const away = `${other.url}-away`;
    await exec("mv", [other.url, away]);
    await checkExtensionUpdates(second.svc);
    const failed = (await readExtensionUpdateState(second.workspace.root)).extensions["acme.demo"];
    expect(failed).toMatchObject({ autoHeld: "failed" });
    expect(failed?.update?.needsReview).toContain("auto-update failed");

    await exec("mv", [away, other.url]);
    await checkExtensionUpdates(second.svc);
    expect(await installedVersion(second.workspace.root)).toBe("1.0.1");
    expect((await readExtensionUpdateState(second.workspace.root)).extensions["acme.demo"]?.autoHeld).toBeUndefined();
});

test("a verified release whose powers grew still falls back to notify, naming the new power", async () => {
    const author = await authorRepo();
    const registry = await registryRepo(author, author.v2, {
        trust: "verified",
        trustReason: "read at this sha",
        securityReview: {
            sha: author.v2,
            url: author.url,
            policy: "team-policy",
            reviewer: "team-reviewer",
            reviewedAt: "2026-08-01T00:00:00.000Z",
            runId: "run-1",
            deterministic: { policy: "team-scan", scanner: "scanner", version: "1", runId: "scan-1" },
        },
    });
    const { workspace, svc } = await installedWorkspace(author, registry);
    await writeUpdatePolicy(workspace.root, "acme.demo", { updates: "auto" });

    await checkExtensionUpdates(svc);

    expect(await installedVersion(workspace.root)).toBe("1.0.0");
    const state = await readExtensionUpdateState(workspace.root);
    expect(state.extensions["acme.demo"]?.update?.needsReview).toContain("POST /panels/*/start");
});

test("an unreachable registry keeps the previous records: offline never reads as all-clear", async () => {
    const author = await authorRepo();
    const registry = await registryRepo(author, author.v2);
    const { workspace, svc } = await installedWorkspace(author, registry);

    await checkExtensionUpdates(svc);
    expect((await readExtensionUpdateState(workspace.root)).extensions["acme.demo"]?.update?.ref).toBe(author.v2);

    // Simulates the registry vanishing (deleted, or the network down); both read the same way.
    await exec("rm", ["-rf", registry]);
    // The pass fails naming the registry, so an owner's "check now" can't answer as all-clear.
    await expect(checkExtensionUpdates(svc)).rejects.toThrow(`could not reach ${registry} (`);
    expect((await readExtensionUpdateState(workspace.root)).extensions["acme.demo"]?.update?.ref).toBe(author.v2);
});

// The agent rung's review is a turn the daemon starts on its own, so it goes through the run door every such turn takes
// (routed by its `extension-review` role, its transcript recorded) rather than a stream nobody reads.
const reviewing = (frames: readonly AgentEvent[] | Error) => {
    const started: AgentTurn[] = [];
    const turns = unstubbed<Services["turns"]>("turns", {
        run: (turn: AgentTurn) => {
            started.push(turn);
            if (frames instanceof Error) {
                throw frames;
            }
            return { id: "run-review", async *frames () { yield* frames; } };
        },
    });
    return { turns, started };
};

test("the agent rung leaves an update to a person while the owner keeps the review job off the ladder", async () => {
    const { turns, started } = reviewing([{ kind: "done" }]);
    const author = await authorRepo();
    const registry = await registryRepo(author, author.v2);
    const { workspace, svc } = await installedWorkspace(author, registry, author.v1, {
        turns,
        sandboxSettings: { get: async () => SandboxSettingsSchema.parse({ roleSetups: {} }) },
    });
    await writeUpdatePolicy(workspace.root, "acme.demo", { updates: "agent" });
    await checkExtensionUpdates(svc);
    const update = (await readExtensionUpdateState(workspace.root)).extensions["acme.demo"]?.update;
    expect(update?.ref).toBe(author.v2);
    expect(update?.review).toBeUndefined();
    expect(started).toEqual([]);
});

const reviewedUpdate = async (turns: Services["turns"], settled: (update: ExtensionUpdate | undefined) => void): Promise<void> => {
    const author = await authorRepo();
    const registry = await registryRepo(author, author.v2);
    const { workspace, svc } = await installedWorkspace(author, registry, author.v1, { turns });
    await writeUpdatePolicy(workspace.root, "acme.demo", { updates: "agent" });
    await checkExtensionUpdates(svc);
    await waitFor(async () => settled((await readExtensionUpdateState(workspace.root)).extensions["acme.demo"]?.update), SETTLES);
};

test("the agent rung reads the update on the extension-review role and links the conversation that holds what it found", async () => {
    const { turns, started } = reviewing([{ kind: "delta", text: "Safe to take." }, { kind: "done" }]);
    await reviewedUpdate(turns, (update) => {
        expect(update?.review).toEqual({ conversationId: expect.stringMatching(/^upd-acme-demo-/u), at: expect.any(String) });
        expect(update?.review?.conversationId).toBe(started[0]?.conversationId);
        expect(update?.needsReview).toBeUndefined();
    });
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ runRole: "extension-review", unattended: true, isolated: true, conversationId: expect.stringMatching(/^upd-acme-demo-/u) });
});

test("a review that ends in an error hands the card back to its owner with the reason, and no link to a review that read nothing", async () => {
    const { turns } = reviewing([{ kind: "error", message: "No AI provider is connected to this sandbox." }, { kind: "done" }]);
    await reviewedUpdate(turns, (update) => {
        expect(update?.needsReview).toBe("an agent was asked to read this update and could not: No AI provider is connected to this sandbox.");
        expect(update?.review).toBeUndefined();
    });
});

test("a review that cannot even start says why on the card the same way", async () => {
    const { turns } = reviewing(new Error("settings could not be read"));
    await reviewedUpdate(turns, (update) => {
        expect(update?.needsReview).toBe("an agent was asked to read this update and could not: settings could not be read");
        expect(update?.review).toBeUndefined();
    });
});

// A restart inside the health watch's minute used to leave the record "watching" for good, its auto-revert never run:
// the watch lived only in its two timers. Here the daemon dies after the apply (its timers are dropped), and the boot
// path rebuilds the watch from the record alone, with the auto-revert decision the apply made.
test("a health watch cut by a restart is probed again at boot, and still auto-reverts a broken update", async () => {
    jest.useFakeTimers();
    try {
        const author = await authorRepo();
        // v3 declares a process that starts on boot; the fake service supervisor never runs it, so the update is broken.
        await writeFile(
            join(author.url, "intentic-extension.json"),
            JSON.stringify({ ...MANIFEST_V2, version: "1.2.0", contributes: { processes: [{ name: "worker", command: "node worker.js", autoStart: true }] } }),
        );
        const v3 = await commit(author.url);
        const registry = await registryRepo(author, v3);
        const { workspace, svc } = await installedWorkspace(author, registry);
        await checkExtensionUpdates(svc);
        await applyExtensionUpdate(svc, "demo", v3, { autoRevert: true });
        expect(await installedVersion(workspace.root)).toBe("1.2.0");
        // The daemon dies: every timer it held is gone, and only the record on disk remains.
        jest.clearAllTimers();
        expect((await readExtensionUpdateState(workspace.root)).extensions["acme.demo"]).toMatchObject({
            health: { state: "watching", fromRef: author.v1 },
            healthWatch: { id: "demo", autoRevert: true },
        });

        jest.useRealTimers();
        // The boot path with its probes minutes shortened to milliseconds; the verdict logic is the live one.
        await resumeExtensionHealthWatches(svc, 1, 2);
        await waitFor(async () => {
            expect((await readExtensionUpdateState(workspace.root)).extensions["acme.demo"]?.health).toMatchObject({
                state: "unhealthy",
                autoReverted: true,
            });
        });
        expect(await installedVersion(workspace.root)).toBe("1.0.0");
        expect((await readExtensionUpdateState(workspace.root)).extensions["acme.demo"]?.healthWatch).toBeUndefined();
    } finally {
        jest.useRealTimers();
    }
});

test("a watch with nothing wrong is resumed at boot and ends healthy after both probes", async () => {
    jest.useFakeTimers();
    try {
        const author = await authorRepo();
        const registry = await registryRepo(author, author.v2);
        const { workspace, svc } = await installedWorkspace(author, registry);
        await checkExtensionUpdates(svc);
        await applyExtensionUpdate(svc, "demo", author.v2);
        jest.clearAllTimers();

        jest.useRealTimers();
        await resumeExtensionHealthWatches(svc, 1, 2);
        await waitFor(async () => {
            expect((await readExtensionUpdateState(workspace.root)).extensions["acme.demo"]?.health).toMatchObject({ state: "healthy", fromRef: author.v1 });
        });
        expect(await installedVersion(workspace.root)).toBe("1.1.0");
    } finally {
        jest.useRealTimers();
    }
});
