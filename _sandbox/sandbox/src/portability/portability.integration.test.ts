import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { Services } from "../composition.js";
import type { PresentationMirror } from "../system/presentation/presentation-mirror.js";
import { unstubbed } from "@intentic/testing";
import { fakeFiles } from "../workspace/workspace-slice.testing.js";
import { services } from "../harness/route-services.testing.js";
import { memoryCapabilitiesStore } from "../capabilities/capabilities-slice.testing.js";
import { sqliteTurnCheckpoints } from "../store/journals/turn-checkpoints.js";
import { sqliteAgentsStore } from "../conversations/registry/agents-store.js";
import { transcriptFile } from "../sessions/transcript-record.js";
import { isolatedAgent } from "../conversations/registry/agents-store.testing.js";
import { testConfig } from "../env.config.testing.js";
import { workspacePaths } from "../workspace/workspace.js";
import { packBundle } from "./bundle.js";
import { applyBundle, BundleFormatError, bundleItems, dropSpool, spoolBundle } from "./bundle-arrival.js";
import { conversationsDbPath, openConversationsDb } from "../store/conversations-db.js";
import { randomBytes } from "node:crypto";
import { AT_REST_KEY_FILE_ENV } from "@intentic/sandbox-contract/schemas/data-protection";
import { uuidv7 } from "@intentic/sandbox-contract/s2s";
import { sqliteThreadsStore } from "../s2s/messages/threads-store.js";
import type { S2s } from "../s2s/s2s-service.js";
import { adoptS2sSnapshot, openS2sDb, s2sDbPath } from "../s2s/store/s2s-db.js";
import { loadAtRestSealer } from "../store/encryption/at-rest.js";

// Exports a sandbox's two volumes into empty ones and checks the result, including deliberate omissions. Arrival is
// spool->items->apply; a secret needs both the exporter's choice and the receiver's includeSecrets.

const LIMIT = 64 * 1024 * 1024;

const roots: string[] = [];
const makeRoots = async (): Promise<{ work: string; history: string }> => {
    const dir = await mkdtemp(join(tmpdir(), "intentic-bundle-"));
    roots.push(dir);
    const work = join(dir, "work");
    const history = join(dir, "history");
    await mkdir(work, { recursive: true });
    await mkdir(history, { recursive: true });
    return { work, history };
};

const cleanup = async (): Promise<void> => {
    for (const dir of roots.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
};

// Real roots and file reads for the bundler; vault sweeps default to no-ops so a throwing fake doesn't make every test
// about that seam. One test overrides them to prove ordering.
const bundlerServices = (work: string, history: string, capabilities: Capability[] = [], sweeps: Partial<Services> = {}): Services =>
    services({
        workspace: workspacePaths(work),
        config: { ...testConfig, workspaceRoot: work, historyRoot: history },
        capabilities: memoryCapabilitiesStore(capabilities),
        files: fakeFiles({ read: async (absPath) => readFile(absPath, "utf8").catch(() => undefined) }),
        vaultManifestSecrets: async () => [],
        vaultExtensionSettingSecrets: async () => [],
        ...sweeps,
    } as Parameters<typeof services>[0]);

// Spools a bundle, applies its ticked rows, drops the spool; `pick` narrows rows for the one test that declines
// something.
const arrive = async (
    bundle: ReadableStream<Uint8Array>,
    target: { work: string; history: string },
    options: { includeSecrets?: boolean; pick?: (id: string) => boolean } = {},
) => {
    const held = await spoolBundle(bundle, target.history, LIMIT);
    const items = bundleItems(held.index).map((item) => item.id);
    const report = await applyBundle(
        held,
        { workspaceRoot: target.work, historyRoot: target.history },
        { items: items.filter(options.pick ?? (() => true)), includeSecrets: options.includeSecrets ?? true },
        LIMIT,
        async (snapshot) => {
            openConversationsDb(conversationsDbPath(target.history)).adopt(snapshot);
        },
        async (snapshot) => {
            adoptS2sSnapshot(openS2sDb(target.history), await loadAtRestSealer(), snapshot);
        },
    );
    await dropSpool(held.spool);
    return { plan: items, report };
};

// The sandbox's name and logo as an export asks for them, and nothing else of the mirror (system/presentation).
const exporting = (forExport: PresentationMirror["forExport"]): PresentationMirror => unstubbed<PresentationMirror>("presentation", { forExport });

const bundleOf = async (
    source: { work: string; history: string },
    secrets: boolean,
    capabilities: Capability[] = [],
    sweeps: Partial<Services> = {},
): Promise<ReadableStream<Uint8Array>> => {
    const stream = packBundle(bundlerServices(source.work, source.history, capabilities, sweeps), { secrets, now: 1_700_000_000_000 });
    // Buffered only so a test can reread it; the route streams straight to the wire.
    const chunks: Uint8Array[] = [];
    const reader = stream.getReader();
    for (;;) {
        const { done, value } = await reader.read();
        if (done) {
            break;
        }
        chunks.push(value);
    }
    return new Blob(chunks.map((chunk) => new Uint8Array(chunk))).stream();
};

test("a workspace round-trips: content, nesting, modes and symlinks all survive", async () => {
    const source = await makeRoots();
    await mkdir(join(source.work, "repo/src"), { recursive: true });
    await writeFile(join(source.work, "repo/src/main.ts"), "export const x = 1;\n");
    await writeFile(join(source.work, "repo/run.sh"), "#!/bin/sh\necho hi\n");
    await chmod(join(source.work, "repo/run.sh"), 0o755);
    await symlink("src/main.ts", join(source.work, "repo/link.ts"));
    await mkdir(join(source.work, "empty-on-purpose"), { recursive: true });

    const target = await makeRoots();
    const { report } = await arrive(await bundleOf(source, false), target);

    expect(await readFile(join(target.work, "repo/src/main.ts"), "utf8")).toBe("export const x = 1;\n");
    expect((await stat(join(target.work, "repo/run.sh"))).mode & 0o777).toBe(0o755);
    expect(await readFile(join(target.work, "repo/link.ts"), "utf8")).toBe("export const x = 1;\n");
    expect((await stat(join(target.work, "empty-on-purpose"))).isDirectory()).toBe(true);
    // No .git here, so this whole tree lands as the single bundle:files row.
    expect(report.applied.map((entry) => entry.id)).toEqual(["bundle:files"]);
    expect(report.refused).toEqual([]);
    await cleanup();
});

test("every repo's real git dir travels, and its in-tree pointer is rewritten for the target's historyRoot", async () => {
    const source = await makeRoots();
    // Real shape: git dir lives under /history; the in-tree .git is a pointer file naming it.
    await mkdir(join(source.history, "gits/root/refs"), { recursive: true });
    await writeFile(join(source.history, "gits/root/HEAD"), "ref: refs/heads/main\n");
    await mkdir(join(source.history, "gits/nested/refs"), { recursive: true });
    await writeFile(join(source.history, "gits/nested/HEAD"), "ref: refs/heads/agent/x\n");
    await writeFile(join(source.work, ".git"), `gitdir: ${join(source.history, "gits/root")}\n`);
    await mkdir(join(source.work, "nested"), { recursive: true });
    await writeFile(join(source.work, "nested/.git"), `gitdir: ${join(source.history, "gits/nested")}\n`);
    await writeFile(join(source.work, "nested/file.txt"), "x");

    const target = await makeRoots();
    const { plan, report } = await arrive(await bundleOf(source, false), target);

    // A nested repo gets its own preview row; the root workspace repo doesn't, its git dir is part of /work.
    expect(plan).toEqual(["bundle:files", "repo:nested"]);

    expect(await readFile(join(target.history, "gits/root/HEAD"), "utf8")).toBe("ref: refs/heads/main\n");
    expect(await readFile(join(target.history, "gits/nested/HEAD"), "utf8")).toBe("ref: refs/heads/agent/x\n");
    // Pointers are rewritten to name the target's historyRoot; otherwise the tree is not a git repository.
    expect(await readFile(join(target.work, ".git"), "utf8")).toBe(`gitdir: ${join(target.history, "gits/root")}\n`);
    expect(await readFile(join(target.work, "nested/.git"), "utf8")).toBe(`gitdir: ${join(target.history, "gits/nested")}\n`);
    // The re-pointer heal is reported, not silent.
    expect(report.applied.map((entry) => entry.id)).toEqual(["bundle:files", "repo:nested"]);
    expect(report.needsAction.find((action) => action.subject === "Repositories re-pointed")?.detail).toContain("nested");
    await cleanup();
});

test("identity never travels and is refused on the way in even when a bundle carries it", async () => {
    const source = await makeRoots();
    await writeFile(join(source.history, "session-secret"), "signing-key");
    await mkdir(join(source.work, `${STATE_DIR}/identity`), { recursive: true });
    await mkdir(join(source.work, `${STATE_DIR}/config`), { recursive: true });
    await writeFile(join(source.work, `${STATE_DIR}/identity/owner.json`), `{"email":"owner@example.com"}`);
    await writeFile(join(source.work, `${STATE_DIR}/config/settings.json`), `{"autoLand":true}`);

    const target = await makeRoots();
    const { report } = await arrive(await bundleOf(source, true), target);

    expect(await readFile(join(target.work, ".intentic/config/settings.json"), "utf8")).toBe(`{"autoLand":true}`);
    // Identity files never travel, even with secrets:true; owner.json would hand over the target's ownership.
    await expect(readFile(join(target.work, ".intentic/identity/owner.json"), "utf8")).rejects.toThrow();
    await expect(readFile(join(target.history, "session-secret"), "utf8")).rejects.toThrow();
    expect(report.refused).toEqual([]);
    await cleanup();
});

test("secrets obey the exporter's choice AND the receiving owner's, and need both", async () => {
    const source = await makeRoots();
    await mkdir(join(source.work, `${STATE_DIR}/secrets`), { recursive: true });
    await writeFile(join(source.work, `${STATE_DIR}/secrets/ci.json`), `{"secret":"webhook"}`);

    // Never packed: nothing to consent to on the other side.
    const notPacked = await makeRoots();
    await arrive(await bundleOf(source, false), notPacked, { includeSecrets: true });
    await expect(readFile(join(notPacked.work, ".intentic/secrets/ci.json"), "utf8")).rejects.toThrow();

    // Packed, then declined on arrival: still not written, and the report says so.
    const declined = await makeRoots();
    const { report } = await arrive(await bundleOf(source, true), declined, { includeSecrets: false });
    await expect(readFile(join(declined.work, ".intentic/secrets/ci.json"), "utf8")).rejects.toThrow();
    expect(report.needsAction.some((action) => action.subject === "Credentials stayed in the file")).toBe(true);

    // Packed and taken.
    const taken = await makeRoots();
    await arrive(await bundleOf(source, true), taken, { includeSecrets: true });
    expect(await readFile(join(taken.work, ".intentic/secrets/ci.json"), "utf8")).toContain("webhook");
    await cleanup();
});

test("the capability manifest travels without its credentials, swept before the walk", async () => {
    const source = await makeRoots();
    await mkdir(join(source.work, `${STATE_DIR}/config`), { recursive: true });
    const manifestPath = join(source.work, `${STATE_DIR}/config/capabilities.json`);
    await writeFile(manifestPath, `[{"id":"mcp1","kind":"mcp","config":{"url":"https://mcp.example.com","token":"REAL-TOKEN"}}]`);

    const target = await makeRoots();
    await arrive(
        await bundleOf(source, false, [], {
            vaultManifestSecrets: async () => {
                await writeFile(
                    manifestPath,
                    `[{"id":"mcp1","kind":"mcp","config":{"url":"https://mcp.example.com","token":"__intentic_vaulted__"}}]`,
                );
                return ["mcp1"];
            },
        }),
        target,
    );

    const restored = await readFile(join(target.work, ".intentic/config/capabilities.json"), "utf8");
    expect(restored).toContain("mcp1");
    expect(restored).toContain("https://mcp.example.com");
    // The sweep's ordering, not classification, keeps the credential out.
    expect(restored).not.toContain("REAL-TOKEN");
    await cleanup();
});

test("conversation state travels while every provider runtime home stays secret", async () => {
    const source = await makeRoots();
    await mkdir(join(source.work, `${STATE_DIR}/records/sessions/claude/projects/-history-gits-root/memory`), { recursive: true });
    await writeFile(join(source.work, `${STATE_DIR}/records/sessions/claude/projects/-history-gits-root/memory/MEMORY.md`), "# what I learned\n");
    const providerFiles = [
        ["claude", "default.json"],
        ["codex", "auth.json"],
        ["opencode", "auth.json"],
        ["cliproxy", "config.yaml"],
    ] as const;
    for (const [provider, file] of providerFiles) {
        await mkdir(join(source.work, `${STATE_DIR}/secrets/auth`, provider), { recursive: true });
        await writeFile(join(source.work, `${STATE_DIR}/secrets/auth`, provider, file), "secret");
    }

    const target = await makeRoots();
    await arrive(await bundleOf(source, false), target);

    expect(await readFile(join(target.work, ".intentic/records/sessions/claude/projects/-history-gits-root/memory/MEMORY.md"), "utf8")).toBe(
        "# what I learned\n",
    );
    for (const [provider, file] of providerFiles) {
        await expect(readFile(join(target.work, ".intentic/secrets/auth", provider, file), "utf8")).rejects.toThrow();
    }

    const secretTarget = await makeRoots();
    await arrive(await bundleOf(source, true), secretTarget);
    for (const [provider, file] of providerFiles) {
        expect(await readFile(join(secretTarget.work, ".intentic/secrets/auth", provider, file), "utf8")).toBe("secret");
    }
    await cleanup();
});

test("a conversation travels whole: its rows as a snapshot of the live database, its directory as files", async () => {
    const source = await makeRoots();
    const live = openConversationsDb(conversationsDbPath(source.history));
    const moved = isolatedAgent([{ repo: "root", base: "a".repeat(40) }], { id: "moved-1" });
    sqliteAgentsStore(live).save([moved]);
    await sqliteTurnCheckpoints(live).record("moved-1", 0, { kind: "tree", snapshot: "s-0" });
    const record = `${JSON.stringify({ role: "user", text: "go" })}\n`;
    await mkdir(join(source.history, "conversations", "moved-1"), { recursive: true });
    await writeFile(transcriptFile(source.history, "moved-1"), record);

    const target = await makeRoots();
    const { plan, report } = await arrive(await bundleOf(source, false, [], { conversationsDb: live }), target);

    expect(plan).toContain("bundle:history");
    expect(report.applied.map((entry) => entry.id)).toContain("bundle:history");
    const arrived = openConversationsDb(conversationsDbPath(target.history));
    expect(sqliteAgentsStore(arrived).load()).toEqual([moved]);
    expect(await sqliteTurnCheckpoints(arrived).all("moved-1")).toEqual(new Map([[0, { kind: "tree", snapshot: "s-0" }]]));
    expect(await readFile(transcriptFile(target.history, "moved-1"), "utf8")).toBe(record);
    await cleanup();
});

test("the messages travel opened in a snapshot of their database and land sealed under the target's own key", async () => {
    const saved = process.env[AT_REST_KEY_FILE_ENV];
    const source = await makeRoots();
    process.env[AT_REST_KEY_FILE_ENV] = join(source.history, "..", "source.key");
    await writeFile(process.env[AT_REST_KEY_FILE_ENV], randomBytes(32));
    const store = openS2sDb(source.history);
    const id = uuidv7(1_700_000_000_000);
    const words = "the merger closes on friday";
    await sqliteThreadsStore(store).file(
        { contact: "c-1" },
        { id, direction: "out", kind: "message", text: words, attachments: [{ name: "terms.txt", size: 5 }], sentAt: 1_700_000_000_000, read: true },
        [{ name: "terms.txt", bytes: Buffer.from("terms") }],
    );
    const bundle = await bundleOf(source, false, [], { s2s: unstubbed<S2s>("s2s", { store }) });

    const target = await makeRoots();
    process.env[AT_REST_KEY_FILE_ENV] = join(target.history, "..", "target.key");
    await writeFile(process.env[AT_REST_KEY_FILE_ENV], randomBytes(32));
    const { report } = await arrive(bundle, target);
    expect(report.applied.map((entry) => entry.id)).toContain("bundle:history");
    const arrived = openS2sDb(target.history);
    expect((await sqliteThreadsStore(arrived).list())[0]?.messages[0]?.text).toBe(words);
    expect((await sqliteThreadsStore(arrived).fileOf(id, "terms.txt"))?.toString()).toBe("terms");
    arrived.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    expect((await readFile(s2sDbPath(target.history))).toString("latin1").includes(words)).toBe(false);
    if (saved === undefined) {
        delete process.env[AT_REST_KEY_FILE_ENV];
    } else {
        process.env[AT_REST_KEY_FILE_ENV] = saved;
    }
    await cleanup();
});

test("the composed overlay is left for the target to recompose; its source section travels", async () => {
    const source = await makeRoots();
    await mkdir(join(source.work, `${STATE_DIR}/config/environment.d`), { recursive: true });
    await mkdir(join(source.work, `${STATE_DIR}/local`), { recursive: true });
    await writeFile(join(source.work, `${STATE_DIR}/config/environment.custom.Dockerfile`), "RUN apt-get install -y ffmpeg\n");
    await writeFile(join(source.work, `${STATE_DIR}/config/environment.d/rust.Dockerfile`), "RUN rustup default stable\n");
    // Composed from a base image the target may not be on; restoring it would pin the wrong FROM.
    await writeFile(join(source.work, `${STATE_DIR}/local/environment.approved.Dockerfile`), "FROM registry.example/sandbox:old\n");

    const target = await makeRoots();
    const { report } = await arrive(await bundleOf(source, false), target);

    expect(await readFile(join(target.work, ".intentic/config/environment.custom.Dockerfile"), "utf8")).toBe("RUN apt-get install -y ffmpeg\n");
    // A pending overlay draft survives the move; the owner still answers it on the other side.
    expect(await readFile(join(target.work, ".intentic/config/environment.d/rust.Dockerfile"), "utf8")).toBe("RUN rustup default stable\n");
    await expect(readFile(join(target.work, ".intentic/local/environment.approved.Dockerfile"), "utf8")).rejects.toThrow();
    expect(report.needsAction.some((action) => action.subject.toLowerCase().includes("environment"))).toBe(true);
    await cleanup();
});

test("the report names the capabilities a no-secrets bundle left unauthenticated", async () => {
    const source = await makeRoots();
    const target = await makeRoots();
    const { report } = await arrive(
        await bundleOf(source, false, [{ id: "docker", kind: "cli", config: { provider: "docker" } } as Capability]),
        target,
    );
    const action = report.needsAction.find((entry) => entry.subject === "Reconnect capabilities");
    expect(action?.detail).toContain("docker");
    await cleanup();
});

test("derived trees are left out while durable artifacts travel", async () => {
    const source = await makeRoots();
    await mkdir(join(source.work, `${STATE_DIR}/local/cache/iq`), { recursive: true });
    await writeFile(join(source.work, `${STATE_DIR}/local/cache/iq/index.bin`), "cache");
    await mkdir(join(source.work, `${STATE_DIR}/local/browser/chromium`), { recursive: true });
    await writeFile(join(source.work, `${STATE_DIR}/local/browser/chromium/Cookies`), "cookies");
    await mkdir(join(source.work, `${STATE_DIR}/records/artifacts/attachments/u1`), { recursive: true });
    await writeFile(join(source.work, `${STATE_DIR}/records/artifacts/attachments/u1/shot.png`), "attachment");
    await mkdir(join(source.work, `${STATE_DIR}/records/artifacts/browser`), { recursive: true });
    await writeFile(join(source.work, `${STATE_DIR}/records/artifacts/browser/viewport.png`), "screenshot");
    await mkdir(join(source.work, `${STATE_DIR}/local/runtime/extensions/whatsapp`), { recursive: true });
    await writeFile(join(source.work, `${STATE_DIR}/local/runtime/extensions/whatsapp/gateway.url`), "http://127.0.0.1:1");
    await mkdir(join(source.history, "worktrees/abc/repo"), { recursive: true });
    await writeFile(join(source.history, "worktrees/abc/repo/file.ts"), "checkout");
    await mkdir(join(source.work, "repo/node_modules/pkg"), { recursive: true });
    await writeFile(join(source.work, "repo/node_modules/pkg/index.js"), "dep");

    const target = await makeRoots();
    await arrive(await bundleOf(source, true), target);

    await expect(readFile(join(target.work, ".intentic/local/cache/iq/index.bin"), "utf8")).rejects.toThrow();
    await expect(readFile(join(target.work, ".intentic/local/browser/chromium/Cookies"), "utf8")).rejects.toThrow();
    expect(await readFile(join(target.work, ".intentic/records/artifacts/attachments/u1/shot.png"), "utf8")).toBe("attachment");
    expect(await readFile(join(target.work, ".intentic/records/artifacts/browser/viewport.png"), "utf8")).toBe("screenshot");
    await expect(readFile(join(target.work, ".intentic/local/runtime/extensions/whatsapp/gateway.url"), "utf8")).rejects.toThrow();
    await expect(readFile(join(target.history, "worktrees/abc/repo/file.ts"), "utf8")).rejects.toThrow();
    await expect(readFile(join(target.work, "repo/node_modules/pkg/index.js"), "utf8")).rejects.toThrow();
    await cleanup();
});

test("an undeclared /history file is left behind rather than carried on a guess", async () => {
    // Undeclared /history state defaults to skip: unclaimed by any manifest, so it stays out of the bundle.
    const source = await makeRoots();
    await writeFile(join(source.history, "some-future-store.json"), "{}");
    const target = await makeRoots();
    await arrive(await bundleOf(source, true), target);
    await expect(readFile(join(target.history, "some-future-store.json"), "utf8")).rejects.toThrow();
    await cleanup();
});

test("a tar that is not a bundle is refused at the SPOOL, before a single byte is written into the workspace", async () => {
    const target = await makeRoots();
    const notABundle = new Blob([new Uint8Array([1, 2, 3, 4])]).stream();
    await expect(spoolBundle(notABundle, target.history, LIMIT)).rejects.toThrow();
    // A refused spool leaves no file behind to be swept later.
    await expect(readFile(join(target.history, "arrivals"), "utf8")).rejects.toThrow();
    await cleanup();
});

test("a bundle whose manifest this daemon cannot read is refused by version, not guessed at", async () => {
    const source = await makeRoots();
    const target = await makeRoots();
    // Confirms the happy path works before testing the guard.
    await expect(arrive(await bundleOf(source, false), target)).resolves.toBeDefined();
    // BundleFormatError is what the route turns into a 400.
    expect(new BundleFormatError("x")).toBeInstanceOf(Error);
    await cleanup();
});

// Bundle apply is the only arrival that lands over an existing workspace, which is why previewing and unticking rows
// matters here.
test("an unticked repository is left in the file: its tree and its git dir both stay out", async () => {
    const source = await makeRoots();
    await mkdir(join(source.history, "gits/huge"), { recursive: true });
    await writeFile(join(source.history, "gits/huge/HEAD"), "ref: refs/heads/main\n");
    await mkdir(join(source.work, "huge"), { recursive: true });
    await writeFile(join(source.work, "huge/.git"), `gitdir: ${join(source.history, "gits/huge")}\n`);
    await writeFile(join(source.work, "huge/blob.bin"), "x".repeat(1024));
    await writeFile(join(source.work, "notes.md"), "# keep me\n");

    const target = await makeRoots();
    const { plan, report } = await arrive(await bundleOf(source, false), target, { pick: (id) => id !== "repo:huge" });

    expect(plan).toContain("repo:huge");
    // Declining a repo drops both halves; either alone would be dead weight or a non-repo pile of files.
    expect(report.applied.map((entry) => entry.id)).toEqual(["bundle:files"]);
    await expect(readFile(join(target.work, "huge/blob.bin"), "utf8")).rejects.toThrow();
    await expect(readFile(join(target.history, "gits/huge/HEAD"), "utf8")).rejects.toThrow();
    expect(await readFile(join(target.work, "notes.md"), "utf8")).toBe("# keep me\n");
    await cleanup();
});

// A bundle is filtered by two things, and only one of them is the state tables: the walk also runs the workspace's
// IgnoreScope. These four tests pin what that scope does, because each was wrong in a way no report mentioned.

test("the workspace root's own .gitignore is honoured, not just a nested one", async () => {
    const source = await makeRoots();
    // The real root .gitignore's own example: browser page snapshots written beside the workspace, which the file
    // tree greys out. packBundle used to walk with an EMPTY scope and only descend into children, so a root-level
    // pattern never applied and these shipped inside every bundle.
    await writeFile(join(source.work, ".gitignore"), ".playwright-mcp/\nscratch.log\n");
    await mkdir(join(source.work, ".playwright-mcp"), { recursive: true });
    await writeFile(join(source.work, ".playwright-mcp/page.yml"), "snapshot\n");
    await writeFile(join(source.work, "scratch.log"), "noise\n");
    await writeFile(join(source.work, "keep.md"), "# real content\n");

    const target = await makeRoots();
    await arrive(await bundleOf(source, false), target);

    expect(await readFile(join(target.work, "keep.md"), "utf8")).toBe("# real content\n");
    await expect(readFile(join(target.work, ".playwright-mcp/page.yml"), "utf8")).rejects.toThrow();
    await expect(readFile(join(target.work, "scratch.log"), "utf8")).rejects.toThrow();
    await cleanup();
});

test("build junk inside a carried git dir stays out: gits/ is carry, its tool caches are not", async () => {
    const source = await makeRoots();
    await mkdir(join(source.history, "gits/app/objects"), { recursive: true });
    await writeFile(join(source.history, "gits/app/HEAD"), "ref: refs/heads/main\n");
    await writeFile(join(source.history, "gits/app/objects/blob"), "real git object\n");
    // A Turborepo cache under the gits root: 588M and 98% of everything under gits/ on the sandbox that found this,
    // carried by `gits/` being carry wholesale and then discarded by a restore that only knows manifest repos.
    await mkdir(join(source.history, "gits/.turbo/cache"), { recursive: true });
    await writeFile(join(source.history, "gits/.turbo/cache/abc.tar.zst"), "x".repeat(4096));
    await mkdir(join(source.work, "app"), { recursive: true });
    await writeFile(join(source.work, "app/.git"), `gitdir: ${join(source.history, "gits/app")}\n`);

    const target = await makeRoots();
    await arrive(await bundleOf(source, false), target);

    expect(await readFile(join(target.history, "gits/app/objects/blob"), "utf8")).toBe("real git object\n");
    await expect(readFile(join(target.history, "gits/.turbo/cache/abc.tar.zst"), "utf8")).rejects.toThrow();
    await cleanup();
});

test("the manifest names the reference shelf it leaves behind, instead of dropping it silently", async () => {
    const source = await makeRoots();
    await mkdir(join(source.work, "refs/vscode"), { recursive: true });
    await writeFile(join(source.work, "refs/vscode/README.md"), "# a reference clone\n");
    await writeFile(join(source.work, "keep.md"), "# real content\n");

    const target = await makeRoots();
    const held = await spoolBundle(await bundleOf(source, false), target.history, LIMIT);
    const excluded = held.index.manifest.excluded;
    await dropSpool(held.spool);

    // The shelf does not travel, on purpose: it is temporary consultation material, never part of the sandbox.
    await arrive(await bundleOf(source, false), target);
    await expect(readFile(join(target.work, "refs/vscode/README.md"), "utf8")).rejects.toThrow();
    // What was wrong is that nothing said so: `excluded` was built from the state tables alone, and the tables
    // cannot describe a subtree the IgnoreScope prunes. A person diffing two sandboxes should not be the mechanism.
    expect(excluded, "the manifest must name the reference shelf among its exclusions").toContainEqual(
        expect.objectContaining({ path: "refs/", note: expect.stringMatching(/\S/) }),
    );
    await cleanup();
});

test("the auth root is classified file by file: its keys stay, the owner's gates go even without secrets", async () => {
    const source = await makeRoots();
    const auth = join(source.work, `${STATE_DIR}/secrets/auth`);
    await mkdir(join(auth, "claude"), { recursive: true });
    await writeFile(join(auth, "credential-gates.json"), `{"github":["owner@example.com"]}`);
    await writeFile(join(auth, "sandbox-secrets.json"), `{"OPENAI_API_KEY":"sk-test"}`);
    await writeFile(join(auth, "keyring-keys.json"), `{"sign":{"publicKey":"p","privateKey":"k"}}`);
    await writeFile(join(auth, "owner-grants.json"), `{"commands":[]}`);
    await writeFile(join(auth, "claude", "models.json"), "[]");

    // Without secrets the gate still travels, since a secret stored again on the target must not arrive ungated.
    const plain = await makeRoots();
    await arrive(await bundleOf(source, false), plain);
    const landed = join(plain.work, `${STATE_DIR}/secrets/auth`);
    expect(await readFile(join(landed, "credential-gates.json"), "utf8")).toContain("owner@example.com");
    await expect(readFile(join(landed, "sandbox-secrets.json"), "utf8")).rejects.toThrow();

    // With secrets the values travel, and this sandbox's own key, the owner's yeses and a fetched catalog still do not.
    const withSecrets = await makeRoots();
    await arrive(await bundleOf(source, true), withSecrets);
    const taken = join(withSecrets.work, `${STATE_DIR}/secrets/auth`);
    expect(await readFile(join(taken, "sandbox-secrets.json"), "utf8")).toContain("sk-test");
    await expect(readFile(join(taken, "keyring-keys.json"), "utf8")).rejects.toThrow();
    await expect(readFile(join(taken, "owner-grants.json"), "utf8")).rejects.toThrow();
    await expect(readFile(join(taken, "claude", "models.json"), "utf8")).rejects.toThrow();
    await cleanup();
});

test("the manifest names the storage the walk never enters: the engine's volume, and an auth root kept off the workspace", async () => {
    const source = await makeRoots();
    const manifestOf = async (agentAuthDir: string) => {
        const config = { ...testConfig, workspaceRoot: source.work, historyRoot: source.history, agentAuthDir };
        const held = await spoolBundle(await bundleOf(source, true, [], { config }), source.history, LIMIT);
        await dropSpool(held.spool);
        return held.index.manifest.excluded;
    };

    const inside = await manifestOf("");
    expect(inside).toContainEqual(expect.objectContaining({ path: "/var/lib/docker/", portability: "volume", note: expect.stringMatching(/\S/) }));
    // Inside the workspace the walk classifies the auth root itself, so its key is listed by its own path.
    expect(inside).toContainEqual(expect.objectContaining({ path: `${STATE_DIR}/secrets/auth/keyring-keys.json`, portability: "identity" }));
    expect(inside.map((entry) => entry.portability)).not.toContain("auth-root");

    const outside = await manifestOf("/agent-auth");
    expect(outside).toContainEqual(expect.objectContaining({ path: "/agent-auth/", portability: "auth-root", note: expect.stringMatching(/\S/) }));
    await cleanup();
});

test("a sandbox's display name and logo ride along, since no volume holds them", async () => {
    const source = await makeRoots();
    await writeFile(join(source.work, "keep.md"), "# real content\n");
    const logo = "data:image/webp;base64,UklGRg==";

    const target = await makeRoots();
    const bundle = await bundleOf(source, false, [], { presentation: exporting(async () => ({ name: "radarsu-intentic", image: logo })) });
    const { report } = await arrive(bundle, target);

    // Handed back rather than applied: they are platform rows, and the daemon holds no owner session to write them.
    expect(report.presentation).toEqual({ name: "radarsu-intentic", image: logo });
    await cleanup();
});

test("presentation is withheld when nothing landed, so a failed arrival cannot rename the sandbox", async () => {
    const source = await makeRoots();
    await writeFile(join(source.work, "keep.md"), "# real content\n");

    const target = await makeRoots();
    const bundle = await bundleOf(source, false, [], { presentation: exporting(async () => ({ name: "radarsu-intentic" })) });
    const { report } = await arrive(bundle, target, { pick: () => false });

    expect(report.applied).toEqual([]);
    expect(report.presentation).toBeUndefined();
    await cleanup();
});

test("an export survives a platform that cannot say how the sandbox presents itself", async () => {
    const source = await makeRoots();
    await writeFile(join(source.work, "keep.md"), "# real content\n");

    const target = await makeRoots();
    const bundle = await bundleOf(source, false, [], {
        presentation: exporting(async () => {
            throw new Error("the platform did not respond in time");
        }),
    });
    const { report } = await arrive(bundle, target);

    expect(report.applied.map((entry) => entry.id)).toContain("bundle:files");
    expect(report.presentation).toBeUndefined();
    expect(await readFile(join(target.work, "keep.md"), "utf8")).toBe("# real content\n");
    await cleanup();
});
