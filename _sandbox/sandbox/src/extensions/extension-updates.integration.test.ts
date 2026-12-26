import { execFile } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { gitCheckout, gitClone, gitFullHead, gitHead } from "@intentic/base/git";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentTurn } from "@intentic/sandbox-contract/schemas/agent";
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
import { writeExtension } from "./extensions-slice.testing.js";
import { EARLY_PROBE_MS } from "./extension-health.js";
import { applyExtensionUpdate, checkExtensionUpdates, extensionUpdatesDocument, previousVersionOf, readExtensionUpdateState, resumeExtensionHealthWatches } from "./extension-updates.js";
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

const manifestOf = (version: string, extra: object = {}): string =>
    JSON.stringify({
        publisher: "acme",
        name: "demo",
        version,
        engines: { intentic: "^2" },
        entry: "dist/extension.js",
        permissions: { sandbox: ["GET /panels"] },
        ...extra,
    });

// The author's repository, one for every test: v1, a release asking for one more route (the powers diff's whole
// subject), one asking for exactly what v1 did (the kind the automatic answer takes by itself), and one declaring a
// process that starts on boot, which the fake service supervisor never runs, so it always comes up broken.
interface Author {
    readonly url: string;
    readonly v1: string;
    readonly grown: string;
    readonly same: string;
    readonly broken: string;
}
let author: Author;
beforeAll(async () => {
    const url = mkdtempSync(join(tmpdir(), "ext-author-"));
    await git(url, "init", "-q");
    await mkdir(join(url, "dist"), { recursive: true });
    await writeFile(join(url, "dist", "extension.js"), "export default { activate() {} };");
    const release = async (manifest: string): Promise<string> => {
        await writeFile(join(url, "intentic-extension.json"), manifest);
        return commit(url);
    };
    author = {
        url,
        v1: await release(manifestOf("1.0.0")),
        grown: await release(manifestOf("1.1.0", { permissions: { sandbox: ["GET /panels", "POST /panels/*/start"] } })),
        same: await release(manifestOf("1.0.1")),
        broken: await release(manifestOf("1.2.0", { contributes: { processes: [{ name: "worker", command: "node worker.js", autoStart: true }] } })),
    };
});

// Registry repo with one row pointing at the author's repo; `entry` overrides let a test bless or block the listing.
const registryRepo = async (sha: string, entry: object = {}): Promise<string> => {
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

// Workspace with one release installed the way the capability handler leaves it: a checkout pinned at the sha.
// `configRef` stands for a capabilities.json whose ref was edited by hand, which moves no checkout.
const installed = async (registry: string, { at = author.v1, configRef = at, ...extra }: { at?: string; configRef?: string } & ServiceOverrides = {}) => {
    const workspace = workspacePaths(mkdtempSync(join(tmpdir(), "ext-updates-")));
    await mkdir(extensionsRoot(workspace.root), { recursive: true });
    await exec("git", ["clone", "-q", author.url, extensionDir(workspace.root, "demo")]);
    await git(extensionDir(workspace.root, "demo"), "checkout", "--detach", "-q", at);
    const svc = services({
        workspace,
        capabilities: memoryCapabilitiesStore([{ id: "demo", kind: "extension", config: { url: author.url, ref: configRef, registry } }]),
        // Real git/files verbs, not stubs: this suite is about clones, swaps and heads against the fixtures above.
        git: { clone: gitClone, checkout: gitCheckout, head: gitHead, fullHead: gitFullHead },
        files: fakeFiles({ read: readWorkspaceFile, mkdir: makeWorkspaceDir, remove: removeWorkspacePath, move: moveWorkspacePath }),
        ...extra,
    });
    const client = clientFor(createApp(svc));
    const versionIn = async (dir: string): Promise<string> =>
        (JSON.parse(await readFile(join(dir, "intentic-extension.json"), "utf8")) as { version: string }).version;
    return {
        workspace,
        svc,
        client,
        // What runs now, what is kept one step back, what the records hold, and the row a browser reads.
        version: async () => versionIn(extensionDir(workspace.root, "demo")),
        kept: async () => versionIn(previousDir(extensionsRoot(workspace.root), "demo")),
        record: async () => (await readExtensionUpdateState(workspace.root)).extensions["acme.demo"],
        row: async () => (await client.extensions.list()).extensions.find((extension) => extension.id === "demo"),
    };
};

test("discover → preview → apply → revert: the whole update lifecycle over the wire", async () => {
    // Verified by a person at this very commit, which is no answer to a power it did not have before.
    const securityReview = {
        sha: author.grown,
        url: author.url,
        policy: "team-policy",
        reviewer: "team-reviewer",
        reviewedAt: "2026-08-01T00:00:00.000Z",
        runId: "run-1",
        deterministic: { policy: "team-scan", scanner: "scanner", version: "1", runId: "scan-1" },
    };
    const registry = await registryRepo(author.grown, { securityFix: true, trust: "verified", trustReason: "read at this sha", securityReview });
    const { svc, client, version, kept, record, row } = await installed(registry);

    await checkExtensionUpdates(svc);
    expect((await record())?.update).toMatchObject({ ref: author.grown, version: "1.1.0", trust: "verified", securityFix: true });
    // Nothing written: automatic, the sandbox's default, which this extension follows rather than answering for itself.
    // v1.1 asks for a new route, so automatic leaves it to a person and says why.
    expect(await row()).toMatchObject({
        // Unabbreviated, so Browse's equality with the registry's pinned ref can hold at all.
        commit: author.v1,
        update: { ref: author.grown, needsReview: expect.stringContaining("POST /panels/*/start") },
        updatePolicy: { updates: "auto", advisories: "auto-disable" },
        updatePolicyOwn: false,
    });
    expect(await client.extensions.list()).toMatchObject({ updateDefaults: { updates: "auto", advisories: "auto-disable" }, updatesCheckedAt: expect.any(String) });

    expect(await client.extensions.updatePreview({ id: "demo" })).toMatchObject({
        ref: author.grown,
        version: "1.1.0",
        installedVersion: "1.0.0",
        compatible: true,
        powers: { added: ["its UI calls the sandbox route POST /panels/*/start"], removed: [] },
        // It starts no agent runs, so there are no jobs to place before the update lands.
        modelRoles: [],
    });

    expect((await client.extensions.applyUpdate({ id: "demo" })).ref).toBe(author.grown);
    expect([await version(), await kept()]).toEqual(["1.1.0", "1.0.0"]);
    expect((await svc.capabilities.get("demo"))?.config).toMatchObject({ ref: author.grown });
    expect(await row()).toMatchObject({ commit: author.grown, previous: { ref: author.v1, version: "1.0.0" } });
    const afterApply = await record();
    expect(afterApply?.update).toBeUndefined();
    expect(afterApply?.health?.state).toBe("watching");

    expect((await client.extensions.revert({ id: "demo" })).ref).toBe(author.v1);
    expect([await version(), await kept()]).toEqual(["1.0.0", "1.1.0"]);
    expect((await svc.capabilities.get("demo"))?.config).toMatchObject({ ref: author.v1 });
});

test("a ref bumped by hand with the checkout left behind is still offered, and updating moves the checkout", async () => {
    // The config already names the release; the code on disk, which is what runs, is v1.
    const { svc, client, version, record, row } = await installed(await registryRepo(author.grown), { configRef: author.grown });

    await checkExtensionUpdates(svc);
    expect((await record())?.update?.ref).toBe(author.grown);

    expect((await client.extensions.applyUpdate({ id: "demo", ref: author.grown })).ref).toBe(author.grown);
    expect(await version()).toBe("1.1.0");
    expect((await row())?.commit).toBe(author.grown);
    expect((await record())?.health).toMatchObject({ state: "watching", fromRef: author.v1 });
});

test("the version kept one back is found where the extension lives in its repository, a subfolder included", async () => {
    const workspace = workspacePaths(mkdtempSync(join(tmpdir(), "ext-subfolder-")));
    writeExtension(join(previousDir(extensionsRoot(workspace.root), "demo"), "packages/demo"), { name: "demo" });
    const config = { url: author.url, ref: author.same, path: "packages/demo" };
    const svc = services({ workspace, capabilities: memoryCapabilitiesStore([{ id: "demo", kind: "extension", config }]), git: { fullHead: async () => author.v1 } });
    expect(await previousVersionOf(svc, "demo")).toEqual({ ref: author.v1, version: "1.0.0" });
});

test("a blocked listing raises an advisory and pulls the switch: the fail-safe direction", async () => {
    const { workspace, svc, record, row } = await installed(await registryRepo(author.grown, { trust: "blocked", trustReason: "exfiltrates the panel token" }));

    await checkExtensionUpdates(svc);

    expect((await record())?.advisory).toMatchObject({ reason: "exfiltrates the panel token", autoDisabled: true });
    expect((await readExtensionEnablement(workspace.root))["acme.demo"]).toBe(false);
    const shown = await row();
    expect(shown).toMatchObject({ enabled: false, advisory: { reason: "exfiltrates the panel token" } });
    expect(shown?.update).toBeUndefined();
});

test("a listed release asking for nothing new takes itself by default, health-watched and marked as unattended, once", async () => {
    const { svc, client, version, record } = await installed(await registryRepo(author.same));

    await checkExtensionUpdates(svc);
    expect(await version()).toBe("1.0.1");
    const taken = await record();
    expect(taken?.update).toBeUndefined();
    expect(taken).toMatchObject({ health: { state: "watching", fromRef: author.v1, automatic: true }, healthWatch: { id: "demo", autoRevert: true } });

    // Taken back, it is offered again and left to a person: the next pass must not undo the revert.
    await client.extensions.revert({ id: "demo" });
    await checkExtensionUpdates(svc);
    expect(await version()).toBe("1.0.0");
    expect(await record()).toMatchObject({ autoHeld: "review", update: { ref: author.same, needsReview: expect.stringContaining("taken back") } });
});

test("an update pressed while a check is still reading the registry is not offered, or taken, a second time", async () => {
    const registry = await registryRepo(author.same);
    let press: (() => Promise<unknown>) | undefined;
    const clone: typeof gitClone = async (...args) => {
        const pressed = press;
        press = undefined;
        await pressed?.();
        return gitClone(...args);
    };
    const { svc, client, kept, record } = await installed(registry, { git: { clone, checkout: gitCheckout, head: gitHead, fullHead: gitFullHead } });
    press = () => client.extensions.applyUpdate({ id: "demo", ref: author.same });

    await checkExtensionUpdates(svc);
    expect((await record())?.update).toBeUndefined();
    // Taken again, the copy kept one back would be the same release, and the way back gone.
    expect(await kept()).toBe("1.0.0");
});

test("an extension's own Notify outranks the sandbox's automatic default", async () => {
    const { workspace, svc, client, version, row } = await installed(await registryRepo(author.same));
    await client.extensions.setUpdatePolicy({ id: "demo", updates: "notify" });

    await checkExtensionUpdates(svc);

    expect(await version()).toBe("1.0.0");
    const waiting = await row();
    expect(waiting).toMatchObject({ update: { ref: author.same }, updatePolicy: { updates: "notify" }, updatePolicyOwn: true });
    expect(waiting?.update?.needsReview).toBeUndefined();

    // `default` drops its own answer: it follows the sandbox again, and the record that held only that answer goes.
    await client.extensions.setUpdatePolicy({ id: "demo", updates: "default" });
    expect((await readUpdatePolicies(workspace.root))["acme.demo"]).toBeUndefined();
    await waitFor(async () => expect(await version()).toBe("1.0.1"), SETTLES);
});

test("the sandbox's switch holds every extension without an answer of its own, and turning it back on takes what waits", async () => {
    const { svc, client, version, record, row } = await installed(await registryRepo(author.same));
    await client.extensions.setUpdateDefaults({ updates: "notify" });

    await checkExtensionUpdates(svc);

    expect(await version()).toBe("1.0.0");
    expect((await client.extensions.list()).updateDefaults).toEqual({ updates: "notify", advisories: "auto-disable" });
    expect(await row()).toMatchObject({ updatePolicy: { updates: "notify" }, updatePolicyOwn: false });

    // Not at the next check: the switch itself looks at the update already waiting.
    await client.extensions.setUpdateDefaults({ updates: "auto" });
    // The background update swaps the checkout before it writes the health record.
    await waitFor(async () => expect((await record())?.health?.automatic).toBe(true), SETTLES);
    expect(await version()).toBe("1.0.1");
});

test("a release held for its powers stays held pass after pass; one that failed to take is tried again", async () => {
    const held = await installed(await registryRepo(author.grown));
    await checkExtensionUpdates(held.svc);
    await checkExtensionUpdates(held.svc);
    expect(await held.version()).toBe("1.0.0");
    expect(await held.record()).toMatchObject({ autoHeld: "review" });

    // The author's repository is at an address that answers nothing for the first pass, so taking the release fails.
    const address = join(mkdtempSync(join(tmpdir(), "ext-moved-")), "repo");
    const failing = await installed(await registryRepo(author.same, { source: { source: "url", url: address, sha: author.same } }));
    await checkExtensionUpdates(failing.svc);
    expect(await failing.record()).toMatchObject({ autoHeld: "failed", update: { needsReview: expect.stringContaining("auto-update failed") } });

    await symlink(author.url, address);
    await checkExtensionUpdates(failing.svc);
    expect(await failing.version()).toBe("1.0.1");
    expect((await failing.record())?.autoHeld).toBeUndefined();
});

test("an unreachable registry keeps the previous records: offline never reads as all-clear", async () => {
    const registry = await registryRepo(author.grown);
    const { svc, record } = await installed(registry);
    await checkExtensionUpdates(svc);
    expect((await record())?.update?.ref).toBe(author.grown);

    // Simulates the registry vanishing (deleted, or the network down); both read the same way.
    await rm(registry, { recursive: true });
    // The pass fails naming the registry, so an owner's "check now" can't answer as all-clear.
    await expect(checkExtensionUpdates(svc)).rejects.toThrow(`could not reach ${registry} (`);
    expect((await record())?.update?.ref).toBe(author.grown);
});

describe("under the agent answer", () => {
    // The review is a turn the daemon starts on its own, so it goes through the run door every such turn takes (routed by
    // its `extension-review` role, its transcript recorded) rather than a stream nobody reads.
    const reviewed = async (frames: readonly AgentEvent[] | Error, extra: ServiceOverrides = {}) => {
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
        const { workspace, svc, record } = await installed(await registryRepo(author.grown), { turns, ...extra });
        await writeUpdatePolicy(workspace.root, "acme.demo", { updates: "agent" });
        await checkExtensionUpdates(svc);
        return { started, update: async () => (await record())?.update };
    };

    test("an update waits for a person while the owner keeps the review job off the ladder", async () => {
        const { started, update } = await reviewed([{ kind: "done" }], { sandboxSettings: { get: async () => SandboxSettingsSchema.parse({ roleSetups: {} }) } });
        const waiting = await update();
        expect(waiting?.ref).toBe(author.grown);
        expect(waiting?.review).toBeUndefined();
        expect(started).toEqual([]);
    });

    test("an agent reads it on the extension-review role, and the card links the conversation that holds what it found", async () => {
        const { started, update } = await reviewed([{ kind: "delta", text: "Safe to take." }, { kind: "done" }]);
        await waitFor(async () => {
            const read = await update();
            expect(read?.review).toEqual({ conversationId: started[0]?.conversationId ?? "none", at: expect.any(String) });
            expect(read?.needsReview).toBeUndefined();
        }, SETTLES);
        expect(started).toEqual([
            expect.objectContaining({ runRole: "extension-review", unattended: true, isolated: true, conversationId: expect.stringMatching(/^upd-acme-demo-/u) }),
        ]);
    });

    test.each<[string, readonly AgentEvent[] | Error, string]>([
        ["ends in an error", [{ kind: "error", message: "No AI provider is connected to this sandbox." }, { kind: "done" }], "No AI provider is connected to this sandbox."],
        ["cannot even start", new Error("settings could not be read"), "settings could not be read"],
    ])("a review that %s hands the card back to its owner with the reason, and no link to a review that read nothing", async (_how, frames, why) => {
        const { update } = await reviewed(frames);
        await waitFor(async () => {
            const back = await update();
            expect(back?.needsReview).toBe(`an agent was asked to read this update and could not: ${why}`);
            expect(back?.review).toBeUndefined();
        }, SETTLES);
    });
});

describe("the health watch's minute", () => {
    beforeEach(() => {
        jest.useFakeTimers();
    });
    afterEach(() => {
        jest.useRealTimers();
    });

    // A restart inside it used to leave the record "watching" for good, its auto-revert never run: the watch lived only in
    // its two timers. Here the daemon dies after the apply (its timers are dropped), and the boot path rebuilds the watch
    // from the record alone, with the auto-revert decision the apply made.
    test.each<[string, "same" | "broken", string, object]>([
        ["ends healthy after both probes with nothing wrong", "same", "1.0.1", { state: "healthy" }],
        ["still auto-reverts a broken update", "broken", "1.0.0", { state: "unhealthy", autoReverted: true }],
    ])("cut by a restart, it is taken up at boot and %s", async (_ends, release, ending, health) => {
        const { svc, version, record } = await installed(await registryRepo(author[release]));
        await applyExtensionUpdate(svc, "demo", author[release], { autoRevert: true });
        // A check that comes round meanwhile leaves the watch on the record.
        await checkExtensionUpdates(svc);
        jest.clearAllTimers();
        expect(await record()).toMatchObject({ health: { state: "watching", fromRef: author.v1 }, healthWatch: { id: "demo", autoRevert: true } });

        jest.useRealTimers();
        // The boot path with its probes' minute shortened to milliseconds; the verdict logic is the live one.
        await resumeExtensionHealthWatches(svc, 1, 2);
        await waitFor(async () => expect((await record())?.health).toMatchObject({ ...health, fromRef: author.v1 }), SETTLES);
        expect(await version()).toBe(ending);
        expect((await record())?.healthWatch).toBeUndefined();
    });

    // (2026-12-25) A backend that failed only in the daemon that took the update came up fine from the next boot on, under
    // a warning nothing took back.
    test.each<[string, "same" | "broken", object]>([
        ["healthy once it comes up", "same", { state: "healthy" }],
        ["still broken, and left installed", "broken", { state: "unhealthy", detail: expect.stringContaining("worker") }],
    ])("a version left installed as broken is judged again at boot: %s", async (_found, release, health) => {
        const { workspace, svc, version, record } = await installed(await registryRepo(author[release]), { at: author[release] });
        const runs = await version();
        const broken = { state: "unhealthy", detail: "its backend failed to activate", fromRef: author.v1, at: "2026-12-25T00:11:41.237Z" };
        await mkdir(join(workspace.root, ".intentic/records"), { recursive: true });
        await writeFile(join(workspace.root, extensionUpdatesDocument.path), JSON.stringify({ extensions: { "acme.demo": { health: broken } } }));

        jest.useRealTimers();
        await resumeExtensionHealthWatches(svc, 1, 2);
        await waitFor(async () => expect((await record())?.health).toMatchObject({ ...health, fromRef: author.v1 }), SETTLES);
        expect((await record())?.health?.at).not.toBe(broken.at);
        expect(await version()).toBe(runs);
    });

    test("ends with a revert by hand: its probe judges nothing, and puts nothing back", async () => {
        // The version gone back to would look broken to it too.
        const { svc, client, version, record } = await installed(await registryRepo(author.same), { at: author.broken });
        await applyExtensionUpdate(svc, "demo", author.same, { autoRevert: true });
        await client.extensions.revert({ id: "demo" });
        jest.advanceTimersByTime(EARLY_PROBE_MS);
        jest.useRealTimers();

        await checkExtensionUpdates(svc);
        expect(await version()).toBe("1.2.0");
        expect((await record())?.health).toBeUndefined();
    });
});
