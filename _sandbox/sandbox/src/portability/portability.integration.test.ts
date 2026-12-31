import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathExists } from "@intentic/base/fs";
import { defaultGit } from "@intentic/base/git";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { AT_REST_KEY_FILE_ENV } from "@intentic/sandbox-contract/schemas/data-protection";
import { uuidv7 } from "@intentic/sandbox-contract/s2s";
import { unstubbed } from "@intentic/testing";
import { stubEnv, unstubAllEnvs } from "@intentic/testing/bun";
import { memoryCapabilitiesStore } from "../capabilities/capabilities-slice.testing.js";
import { isolatedAgent } from "../conversations/registry/agents-store.testing.js";
import { sqliteAgentsStore } from "../conversations/registry/agents-store.js";
import { testConfig } from "../env.config.testing.js";
import { sqliteThreadsStore } from "../s2s/messages/threads-store.js";
import type { S2s } from "../s2s/s2s-service.js";
import { adoptS2sSnapshot, openS2sDb, s2sDbPath } from "../s2s/store/s2s-db.js";
import { transcriptFile } from "../sessions/transcript-record.js";
import { conversationsDbPath, openConversationsDb } from "../store/conversations-db.js";
import { loadAtRestSealer } from "../store/encryption/at-rest.js";
import { sqliteTurnCheckpoints } from "../store/journals/turn-checkpoints.js";
import type { PresentationMirror } from "../system/presentation/presentation-mirror.js";
import { applyBundle, bundleItems, dropSpool, spoolBundle } from "./bundle-arrival.js";
import { BUNDLE_LIMIT, bundleOf, fill, makeRoots, removeRoots, type Volumes } from "./portability.testing.js";

// Exports a sandbox's two volumes into empty ones and checks the result, including deliberate omissions. Arrival is
// spool->items->apply; a secret needs both the exporter's choice and the receiver's includeSecrets.

afterEach(async () => {
    unstubAllEnvs();
    await removeRoots();
});

// Spools a bundle, applies its ticked rows, drops the spool; `pick` narrows rows for the test that declines something.
const arrive = async (
    bundle: ReadableStream<Uint8Array>,
    target: Volumes,
    options: { includeSecrets?: boolean; pick?: (id: string) => boolean } = {},
) => {
    const held = await spoolBundle(bundle, target.history, BUNDLE_LIMIT);
    const plan = bundleItems(held.index).map((item) => item.id);
    const report = await applyBundle(
        held,
        { workspaceRoot: target.work, historyRoot: target.history },
        { items: plan.filter(options.pick ?? (() => true)), includeSecrets: options.includeSecrets ?? true },
        BUNDLE_LIMIT,
        async (snapshot) => {
            await openConversationsDb(conversationsDbPath(target.history)).adopt(snapshot);
        },
        async (snapshot) => {
            adoptS2sSnapshot(openS2sDb(target.history), await loadAtRestSealer(), snapshot);
        },
    );
    await dropSpool(held.spool);
    return { plan, report, excluded: held.index.manifest.excluded };
};

test("a workspace round-trips: content, nesting, modes and symlinks all survive", async () => {
    const source = await makeRoots();
    await fill(source.work, { "repo/src/main.ts": "export const x = 1;\n", "repo/run.sh": "#!/bin/sh\necho hi\n" });
    await chmod(join(source.work, "repo/run.sh"), 0o755);
    await symlink("src/main.ts", join(source.work, "repo/link.ts"));
    await mkdir(join(source.work, "empty-on-purpose"));

    const target = await makeRoots();
    const { report } = await arrive(bundleOf(source, false), target);

    expect((await stat(join(target.work, "repo/run.sh"))).mode & 0o777).toBe(0o755);
    expect(await readFile(join(target.work, "repo/link.ts"), "utf8")).toBe("export const x = 1;\n");
    expect((await stat(join(target.work, "empty-on-purpose"))).isDirectory()).toBe(true);
    // No .git here, so this whole tree lands as the single bundle:files row.
    expect(report.applied.map((entry) => entry.id)).toEqual(["bundle:files"]);
    expect(report.refused).toEqual([]);
});

// The manifest carries the definition sandbox.toml is written from, so what that leaves out this does too.
test("the definition inside a bundle holds no token from a repository's remote or a connection's address", async () => {
    const source = await makeRoots();
    const repo = join(source.work, "app");
    await mkdir(repo);
    await defaultGit(repo, ["init", "-b", "main"]);
    await defaultGit(repo, ["remote", "add", "origin", "https://deploy:leak-remote@github.com/acme/app.git"]);
    const search: Capability = { id: "search", kind: "mcp", config: { url: "https://mcp.example.com/mcp?apiKey=leak-query" } };
    const held = await spoolBundle(bundleOf(source, false, { capabilities: memoryCapabilitiesStore([search]) }), source.history, BUNDLE_LIMIT);
    await dropSpool(held.spool);
    const { definition } = held.index.manifest;
    expect(definition.repositories.map(({ remote }) => remote)).toEqual(["https://github.com/acme/app.git"]);
    expect(definition.capabilities).toEqual([{ id: "search", kind: "mcp", config: { url: "https://mcp.example.com/mcp" } }]);
    expect(JSON.stringify(held.index.manifest)).not.toMatch(/leak-/);
});

// One sandbox holding a file of every class, and which exports each travels in.
const WORK_FILES = {
    always: [
        "keep.md",
        ".intentic/config/settings.json",
        // The overlay's source and a pending draft of it; the composed file is the target's to make again.
        ".intentic/config/environment.custom.Dockerfile",
        ".intentic/config/environment.d/rust.Dockerfile",
        ".intentic/records/sessions/claude/projects/-history-gits-root/memory/MEMORY.md",
        ".intentic/records/artifacts/attachments/u1/shot.png",
        ".intentic/records/artifacts/browser/viewport.png",
        // The owner's gate goes even without secrets: a secret stored again on the target must not arrive ungated.
        ".intentic/secrets/auth/credential-gates.json",
    ],
    "with secrets": [
        ".intentic/secrets/ci.json",
        ".intentic/secrets/auth/sandbox-secrets.json",
        ".intentic/secrets/auth/claude/default.json",
        ".intentic/secrets/auth/codex/auth.json",
        ".intentic/secrets/auth/opencode/auth.json",
        ".intentic/secrets/auth/cliproxy/config.yaml",
    ],
    never: [
        // This sandbox's own identity, and the yeses its owner gave here.
        ".intentic/identity/owner.json",
        ".intentic/secrets/auth/keyring-keys.json",
        ".intentic/secrets/auth/owner-grants.json",
        // Derived: fetched, composed or built again on the target.
        ".intentic/secrets/auth/claude/models.json",
        ".intentic/local/environment.approved.Dockerfile",
        ".intentic/local/cache/iq/index.bin",
        ".intentic/local/browser/chromium/Cookies",
        ".intentic/local/runtime/extensions/whatsapp/gateway.url",
        "repo/node_modules/pkg/index.js",
        // The reference shelf, and what the workspace root's own .gitignore names.
        "refs/vscode/README.md",
        ".playwright-mcp/page.yml",
        "scratch.log",
    ],
};
const HISTORY_FILES = {
    always: ["gits/root/HEAD"],
    "with secrets": [],
    // Undeclared state stays rather than travelling on a guess, and so does a tool's cache inside a carried folder.
    never: ["session-secret", "worktrees/abc/repo/file.ts", "some-future-store.json", "gits/.turbo/cache/abc.tar.zst"],
};

test("each class of file travels as declared: secrets by the exporter's choice and the receiver's, identity and derived state never", async () => {
    const source = await makeRoots();
    const filesOf = (paths: typeof WORK_FILES | typeof HISTORY_FILES) => Object.fromEntries(Object.values(paths).flat().map((path) => [path, `${path}\n`]));
    await fill(source.work, { ...filesOf(WORK_FILES), ".gitignore": ".playwright-mcp/\nscratch.log\n" });
    await fill(source.history, filesOf(HISTORY_FILES));
    const docker = { capabilities: memoryCapabilitiesStore([{ id: "docker", kind: "cli", config: { provider: "docker" } } as Capability]) };

    for (const [packed, taken] of [
        [false, true],
        [true, false],
        [true, true],
    ] as const) {
        const target = await makeRoots();
        const { report } = await arrive(bundleOf(source, packed, docker), target, { includeSecrets: taken });
        for (const [root, files] of [
            [target.work, WORK_FILES],
            [target.history, HISTORY_FILES],
        ] as const) {
            for (const [when, paths] of Object.entries(files)) {
                const travels = when === "always" || (when === "with secrets" && packed && taken);
                for (const path of paths) {
                    expect([path, await pathExists(join(root, path))]).toEqual([path, travels]);
                }
            }
        }
        expect(report.refused).toEqual([]);
        const told = Object.fromEntries(report.needsAction.map((action) => [action.subject, action.detail]));
        expect(told["Rebuild the environment image"]).toBeString();
        // What going without credentials cost is said by name, and whether the file still holds them.
        expect(told["Reconnect capabilities"]?.includes("docker (cli)")).toBe(packed && taken ? undefined : true);
        expect("Credentials stayed in the file" in told).toBe(packed && !taken);
    }
});

const twoRepos = async (): Promise<Volumes> => {
    const source = await makeRoots();
    // Real shape: git dir lives under /history; the in-tree .git is a pointer file naming it.
    await fill(source.history, { "gits/root/HEAD": "ref: refs/heads/main\n", "gits/nested/HEAD": "ref: refs/heads/agent/x\n" });
    await fill(source.work, {
        ".git": `gitdir: ${join(source.history, "gits/root")}\n`,
        "nested/.git": `gitdir: ${join(source.history, "gits/nested")}\n`,
        "nested/file.txt": "x",
        "notes.md": "# keep me\n",
    });
    return source;
};

test("every repo's real git dir travels, and its in-tree pointer is rewritten for the target's historyRoot", async () => {
    const target = await makeRoots();
    const { plan, report } = await arrive(bundleOf(await twoRepos(), false), target);

    // A nested repo gets its own preview row; the root workspace repo doesn't, its git dir is part of /work.
    expect(plan).toEqual(["bundle:files", "repo:nested"]);
    expect(report.applied.map((entry) => entry.id)).toEqual(plan);
    expect(await readFile(join(target.history, "gits/root/HEAD"), "utf8")).toBe("ref: refs/heads/main\n");
    expect(await readFile(join(target.history, "gits/nested/HEAD"), "utf8")).toBe("ref: refs/heads/agent/x\n");
    // Pointers are rewritten to name the target's historyRoot; otherwise the tree is not a git repository.
    expect(await readFile(join(target.work, ".git"), "utf8")).toBe(`gitdir: ${join(target.history, "gits/root")}\n`);
    expect(await readFile(join(target.work, "nested/.git"), "utf8")).toBe(`gitdir: ${join(target.history, "gits/nested")}\n`);
    // The re-pointer heal is reported, not silent.
    expect(report.needsAction.find((action) => action.subject === "Repositories re-pointed")?.detail).toContain("nested");
});

// Bundle apply is the only arrival that lands over an existing workspace, which is why unticking a row matters here.
test("an unticked repository is left in the file: its tree and its git dir both stay out", async () => {
    const target = await makeRoots();
    const { report } = await arrive(bundleOf(await twoRepos(), false), target, { pick: (id) => id !== "repo:nested" });
    expect(report.applied.map((entry) => entry.id)).toEqual(["bundle:files"]);
    expect(await pathExists(join(target.work, "nested"))).toBe(false);
    expect(await pathExists(join(target.history, "gits/nested"))).toBe(false);
    expect(await readFile(join(target.work, "notes.md"), "utf8")).toBe("# keep me\n");
});

test("the capability manifest travels without its credentials, swept before the walk", async () => {
    const source = await makeRoots();
    const path = ".intentic/config/capabilities.json";
    const manifest = (token: string) => `[{"id":"mcp1","kind":"mcp","config":{"url":"https://mcp.example.com","token":"${token}"}}]`;
    await fill(source.work, { [path]: manifest("REAL-TOKEN") });

    const target = await makeRoots();
    const vaultManifestSecrets = async () => {
        await fill(source.work, { [path]: manifest("__intentic_vaulted__") });
        return ["mcp1"];
    };
    await arrive(bundleOf(source, false, { vaultManifestSecrets }), target);
    // The sweep's ordering, not classification, keeps the credential out.
    expect(await readFile(join(target.work, path), "utf8")).toBe(manifest("__intentic_vaulted__"));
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
    const { report } = await arrive(bundleOf(source, false, { conversationsDb: live }), target);

    expect(report.applied.map((entry) => entry.id)).toEqual(["bundle:history"]);
    const arrived = openConversationsDb(conversationsDbPath(target.history));
    expect(sqliteAgentsStore(arrived).load()).toEqual([moved]);
    expect(await sqliteTurnCheckpoints(arrived).all("moved-1")).toEqual(new Map([[0, { kind: "tree", snapshot: "s-0" }]]));
    expect(await readFile(transcriptFile(target.history, "moved-1"), "utf8")).toBe(record);
});

test("the messages travel opened in a snapshot of their database and land sealed under the target's own key", async () => {
    const source = await makeRoots();
    const useKeyOf = async ({ history }: Volumes): Promise<void> => {
        const path = join(history, "../at-rest.key");
        await writeFile(path, randomBytes(32));
        stubEnv(AT_REST_KEY_FILE_ENV, path);
    };
    await useKeyOf(source);
    const store = openS2sDb(source.history);
    const id = uuidv7(1_700_000_000_000);
    const words = "the merger closes on friday";
    await sqliteThreadsStore(store).file(
        { contact: "c-1" },
        { id, direction: "out", kind: "message", text: words, attachments: [{ name: "terms.txt", size: 5 }], sentAt: 1_700_000_000_000, read: true },
        [{ name: "terms.txt", bytes: Buffer.from("terms") }],
    );
    // Packed to the end under the source's key, before the target's stands in for it.
    const bundle = await new Response(bundleOf(source, false, { s2s: unstubbed<S2s>("s2s", { store }) })).blob();

    const target = await makeRoots();
    await useKeyOf(target);
    const { report } = await arrive(bundle.stream(), target);
    expect(report.applied.map((entry) => entry.id)).toContain("bundle:history");
    const arrived = openS2sDb(target.history);
    expect((await sqliteThreadsStore(arrived).list())[0]?.messages[0]?.text).toBe(words);
    expect((await sqliteThreadsStore(arrived).fileOf(id, "terms.txt"))?.toString()).toBe("terms");
    arrived.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    expect((await readFile(s2sDbPath(target.history))).toString("latin1").includes(words)).toBe(false);
});

// The state tables cannot describe a subtree the ignore rules prune, or storage the walk never enters; a person
// diffing two sandboxes should not be how those are found.
test("the manifest names what the walk never enters: the reference shelf, the engine's volume, an auth root kept off the workspace", async () => {
    const source = await makeRoots();
    const excludedWith = async (agentAuthDir: string) =>
        (await arrive(bundleOf(source, true, { config: { ...testConfig, workspaceRoot: source.work, historyRoot: source.history, agentAuthDir } }), await makeRoots())).excluded;
    const said = (path: string, portability: string) => expect.objectContaining({ path, portability, note: expect.stringMatching(/\S/) });

    const inside = await excludedWith("");
    expect(inside).toContainEqual(said("refs/", "shelf"));
    expect(inside).toContainEqual(said("/var/lib/docker/", "volume"));
    // Inside the workspace the walk classifies the auth root itself, so its key is listed by its own path.
    expect(inside).toContainEqual(expect.objectContaining({ path: ".intentic/secrets/auth/keyring-keys.json", portability: "identity" }));
    expect(inside.map((entry) => entry.portability)).not.toContain("auth-root");
    expect(await excludedWith("/agent-auth")).toContainEqual(said("/agent-auth/", "auth-root"));
});

// Platform rows no volume holds, so they are handed back for the owner's browser to write rather than applied here.
test("the sandbox's name and logo ride along, unless the platform cannot say or nothing landed", async () => {
    const source = await makeRoots();
    await fill(source.work, { "keep.md": "# real content\n" });
    const shown = { name: "radarsu-intentic", image: "data:image/webp;base64,UklGRg==" };
    const presentationAfter = async (forExport: PresentationMirror["forExport"], pick = true) => {
        const presentation = unstubbed<PresentationMirror>("presentation", { forExport });
        const { report } = await arrive(bundleOf(source, false, { presentation }), await makeRoots(), { pick: () => pick });
        expect(report.applied.map((entry) => entry.id)).toEqual(pick ? ["bundle:files"] : []);
        return report.presentation;
    };
    expect(await presentationAfter(async () => shown)).toEqual(shown);
    // A failed arrival cannot rename the sandbox.
    expect(await presentationAfter(async () => shown, false)).toBeUndefined();
    expect(await presentationAfter(() => Promise.reject(new Error("the platform did not respond in time")))).toBeUndefined();
});
