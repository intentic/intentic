import { mkdtemp, open, readdir, readlink, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pipeline, Readable } from "node:stream";
import { isInside } from "@intentic/base/contained";
import { undefinedIfMissing } from "@intentic/base/errors";
import type { BundleManifest } from "@intentic/sandbox-contract/state/definition";
import { HISTORY_STATE_FILES } from "../store/evolution/history-state.js";
import { WORKSPACE_STATE_FILES } from "@intentic/sandbox-contract/state/workspace-state";
import { createIgnoreScope, type IgnoreScope } from "@intentic/workspace-ignore";
import { pack, type Pack } from "tar-stream";
import { appHomesDir, leftOutOfBundle } from "../app-state/homes/home-folders.js";
import type { Services } from "../composition.js";
import type { SandboxPresentation } from "../system/platform-client.js";
import { s2sDbPath, snapshotS2sOpened } from "../s2s/store/s2s-db.js";
import { conversationsDbPath } from "../store/conversations-db.js";
import { discoverRepos } from "../workspace/layout/repo-discovery.js";
import { authRootOf } from "../state-paths.js";
import {
    carries,
    historyMayContain,
    historyPortability,
    IGNORE_SCOPE_EXCLUSIONS,
    storageExclusions,
    WORKSPACE_STATE_WITH_AUTH,
    workspaceMayContain,
    workspacePortability,
} from "./classify.js";
import { deriveDefinition, sweepVaults } from "../definition/definition.js";
import { bareGitFile, gitSignIns } from "./bundle-git.js";
import { levelledGzip } from "./bundle-gzip.js";
import { webStream } from "@intentic/base/web-stream";

// Packs a gzipped tar of the sandbox's two volumes (already-compressed files stored, the rest deflated: bundle-gzip.ts), driven by the state manifests so adding a store is what adds it to
// the bundle.
// - intentic-bundle.json: the manifest, written first so a reader knows the shape before the bytes
// - workspace/…: /work, minus ignored junk and minus what the manifests mark identity/derived/secret
// - history/…: the portable slice of /history, including every repo's real git dir (gits/…)
// Streamed file-by-file, one handle at a time; modes and symlinks are preserved, unlike /workspace/upload-archive.

export const BUNDLE_MANIFEST_ENTRY = "intentic-bundle.json";

// Pack one regular file from one open handle: the entry's size, mode and mtime are that handle's own, and exactly that
// many bytes are streamed from it. tar-stream fails an entry whose bytes differ from its size, and a file that grows
// while it is packed (the money ledger, a transcript, a git object an agent's commit is writing) would otherwise fail the
// whole export; this way it lands as the prefix it had when it was opened. Answers the bytes packed, or undefined when
// the path was gone, or no longer a regular file, by the time it was opened.
export const packFile = async (packer: Pack, name: string, absPath: string): Promise<number | undefined> => {
    const handle = await open(absPath, "r").catch(undefinedIfMissing);
    if (handle === undefined) {
        return undefined;
    }
    try {
        const stats = await handle.stat();
        if (!stats.isFile()) {
            return undefined;
        }
        await new Promise<void>((resolve, reject) => {
            const entry = packer.entry({ name, size: stats.size, mode: stats.mode & 0o7777, mtime: stats.mtime, type: "file" }, (error) =>
                error === null ? resolve() : reject(error),
            );
            // The entry's own failure (bytes short of its size, when a file shrank under the walk) rejects here instead
            // of escaping as an uncaught error.
            entry.on("error", reject);
            if (stats.size === 0) {
                entry.end(null);
                return;
            }
            handle.createReadStream({ start: 0, end: stats.size - 1, autoClose: false }).on("error", reject).pipe(entry);
        });
        return stats.size;
    } finally {
        await handle.close();
    }
};

// The same entry over bytes other than the file's own: its size is theirs, its mode and mtime the file's.
const packBytes = async (packer: Pack, name: string, absPath: string, bytes: Buffer): Promise<number | undefined> => {
    const stats = await stat(absPath).catch(undefinedIfMissing);
    if (stats === undefined) {
        return undefined;
    }
    await new Promise<void>((resolve, reject) => {
        packer.entry({ name, size: bytes.byteLength, mode: stats.mode & 0o7777, mtime: stats.mtime, type: "file" }, bytes, (error) =>
            error === null || error === undefined ? resolve() : reject(error),
        );
    });
    return bytes.byteLength;
};

const packSymlink = (packer: Pack, name: string, linkname: string): Promise<void> =>
    new Promise((resolve, reject) => {
        packer.entry({ name, linkname, type: "symlink" }, (error) => (error === null ? resolve() : reject(error)));
    });

// Depth-first walk; `decide` gates every entry, and totals come back for the report. A directory is packed only when
// empty — one with files inside is implied by their paths, and the restorer creates parents anyway.
const packTree = async (
    packer: Pack,
    root: string,
    prefix: string,
    // Two questions, not one: `carry` decides a file, `enter` whether to look inside a directory. `packing` hears each
    // file's entry name before it is packed (the gzip's level follows it, bundle-gzip.ts).
    decide: {
        readonly carry: (relPath: string) => boolean;
        readonly enter: (relPath: string) => boolean;
        // Below this folder no ignore rule applies: what it holds is an app's, not a project's build output.
        readonly whole?: (relPath: string) => boolean;
        readonly packing: (name: string) => Promise<void>;
        // The bytes to pack in place of a file's own, or that it is left out; undefined packs it as it is.
        readonly instead?: (relPath: string, absPath: string) => Promise<Buffer | "left-out" | undefined>;
    },
    scope?: IgnoreScope,
): Promise<{ files: number; bytes: number }> => {
    let files = 0;
    let bytes = 0;

    // Only a path that vanished mid-walk is skipped; an unreadable one fails the export rather than packing it as empty.
    const walk = async (absDir: string, relDir: string, ignore: IgnoreScope | undefined): Promise<boolean> => {
        const entries = await readdir(absDir, { withFileTypes: true }).catch(undefinedIfMissing);
        if (entries === undefined) {
            return false;
        }
        let wrote = false;
        for (const entry of entries) {
            const relPath = relDir === "" ? entry.name : `${relDir}/${entry.name}`;
            const absPath = join(absDir, entry.name);
            const isDir = entry.isDirectory();
            if (ignore?.isIgnored(entry.name, relPath, isDir) === true) {
                continue;
            }
            if (!(isDir ? decide.enter(relPath) : decide.carry(relPath))) {
                continue;
            }
            if (entry.isSymbolicLink()) {
                await packSymlink(packer, `${prefix}${relPath}`, await readlink(absPath));
                files += 1;
                wrote = true;
                continue;
            }
            if (isDir) {
                const child = ignore === undefined || decide.whole?.(relPath) === true ? undefined : await ignore.descend(absPath, relPath);
                wrote = (await walk(absPath, relPath, child)) || wrote;
                continue;
            }
            if (!entry.isFile()) {
                // Sockets, fifos and device nodes have no meaning on the other side of a restore.
                continue;
            }
            const instead = await decide.instead?.(relPath, absPath);
            if (instead === "left-out") {
                continue;
            }
            const name = `${prefix}${relPath}`;
            await decide.packing(name);
            const packed = instead === undefined ? await packFile(packer, name, absPath) : await packBytes(packer, name, absPath, instead);
            if (packed === undefined) {
                continue;
            }
            files += 1;
            bytes += packed;
            wrote = true;
        }
        // An empty directory that survived every filter is content in its own right, and needs an explicit entry.
        if (!wrote && relDir !== "") {
            packer.entry({ name: `${prefix}${relDir}/`, type: "directory" }).end(null);
        }
        return wrote;
    };

    await walk(root, "", scope);
    return { files, bytes };
};

// A consistent copy of a database (the conversations', the messages'), packed as one file and gone from disk once
// packed; nothing at all for one that has never held a row, as a volume nothing has happened on carries no history.
const packSnapshot = async (packer: Pack, name: string, database: Pick<Services["conversationsDb"], "snapshot" | "empty">): Promise<void> => {
    if (database.empty()) {
        return;
    }
    const scratch = await mkdtemp(join(tmpdir(), "intentic-bundle-"));
    try {
        const snapshot = join(scratch, "snapshot.db");
        await database.snapshot(snapshot);
        if ((await packFile(packer, name, snapshot)) === undefined) {
            throw new Error(`the ${name} snapshot was gone before it could be packed`);
        }
    } finally {
        await rm(scratch, { recursive: true, force: true });
    }
};

// The message store as a bundle carries it: every sealed value opened, since the sandbox it lands in has neither this
// one's at-rest key nor its identity, and seals it again under its own (s2s/store/s2s-db.ts adoptS2sSnapshot).
const messagesSnapshot = async (s2s: Services["s2s"]): Promise<Pick<Services["conversationsDb"], "snapshot" | "empty">> => {
    const sealer = await s2s.store.sealer();
    const rows = (table: string): number => Number(s2s.store.db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.["n"] ?? 0);
    return {
        empty: () => rows("thread") + rows("outbox") + rows("seen") === 0,
        snapshot: async (target) => snapshotS2sOpened(s2s.store, sealer, target),
    };
};

// The auth root when AGENT_AUTH_DIR keeps it outside the workspace, where the walk never reaches it; undefined when it
// sits inside, where the walk classifies it file by file.
const authRootOutside = (services: Services): string | undefined => {
    const authRoot = authRootOf({ agentAuthDir: services.config.agentAuthDir, workspaceRoot: services.workspace.root });
    return isInside(services.workspace.root, authRoot) ? undefined : authRoot;
};

// The manifest's `excluded` list, derived from the same tables the walk consults, so it can never describe a different
// bundle than the one written — plus what the IgnoreScope prunes and the storage the walk never enters, which the
// tables cannot express and which were therefore being left out of the report entirely (classify.ts says which and why).
const excludedEntries = (secrets: boolean, authOutside: string | undefined): BundleManifest["excluded"] => {
    const declared: BundleManifest["excluded"] = [
        // Outside, the auth root's files are not under the workspace path its table is nested at: one entry says so.
        ...(authOutside === undefined ? WORKSPACE_STATE_WITH_AUTH : WORKSPACE_STATE_FILES).filter((file) => !carries(file.portability, secrets)),
        ...HISTORY_STATE_FILES.filter((file) => !carries(file.portability, secrets)),
    ]
        .map((file) =>
            file.note === undefined
                ? { path: file.path, portability: file.portability }
                : { path: file.path, portability: file.portability, note: file.note },
        )
        .toSorted((left, right) => left.path.localeCompare(right.path));
    // Appended rather than sorted in: the tables describe named state, these describe whole subtrees, and mixing them
    // alphabetically would bury the whole-subtree entries (the shelf, a volume) among single files.
    return [...declared, ...IGNORE_SCOPE_EXCLUSIONS, ...storageExclusions(authOutside)];
};

// The manifest's `sandbox` and `presentation` blocks. Two keys rather than one because they come from different
// places and either can be missing on its own: the container name is this process's own environment, the display
// name and logo are platform rows fetched over the wire. Each is emitted whole-or-nothing, so an empty object never
// lands in the JSON.
const sourceBlocks = (
    containerName: string,
    presentation: SandboxPresentation | undefined,
): Pick<BundleManifest, "sandbox" | "presentation"> => {
    const presented = {
        ...(presentation?.name === undefined ? {} : { name: presentation.name }),
        ...(presentation?.image === undefined ? {} : { image: presentation.image }),
    };
    return {
        ...(containerName === "" ? {} : { sandbox: { name: containerName } }),
        ...(Object.keys(presented).length === 0 ? {} : { presentation: presented }),
    };
};

// `secrets` is the owner's export-dialog choice, the only thing that varies what's packed; everything else follows the
// manifests. `now` is injected so the manifest is deterministic under test.
export const packBundle = (services: Services, options: { readonly secrets: boolean; readonly now: number }): ReadableStream<Uint8Array> => {
    const packer = pack();
    const { gzip, packing } = levelledGzip();
    // The error itself reaches the reader through gzip, which pipeline destroys with it.
    pipeline(packer, gzip, () => undefined);

    void (async () => {
        try {
            // Capability manifests and settings `carry` as bytes, and an agent session can write a credential into them
            // after boot: a secrets-off bundle is refused when the sweep fails; one with secrets carries every vault.
            await (options.secrets
                ? sweepVaults(services).catch((error: unknown) => services.logger.warn({ err: error }, "bundle: vault sweep failed"))
                : sweepVaults(services));
            // Manifest embeds the same definition GET /definition emits, so a bundle is definition + state. `repos` is
            // the same list the pack below is filtered by, so the manifest and the tar can never disagree about what's
            // inside.
            // Asked for, not derived: the display name and logo are platform rows the daemon holds no copy of, and
            // this is the one moment they can be captured into something portable. Best-effort — a platform that
            // does not answer costs the bundle its presentation, never the export.
            const presentation = await services.presentation.forExport().catch(() => undefined);
            const repos = (await discoverRepos(services.workspace.root)).toSorted();
            const manifest: BundleManifest = {
                version: 3,
                ...sourceBlocks(services.config.sandbox.name, presentation),
                createdAt: options.now,
                secrets: options.secrets,
                repos,
                definition: (await deriveDefinition(services)).definition,
                excluded: [
                    ...excludedEntries(options.secrets, authRootOutside(services)),
                    ...(options.secrets ? [] : await gitSignIns(services.config.historyRoot, ["root", ...repos])),
                ],
            };
            const body = Buffer.from(`${JSON.stringify(manifest, undefined, 2)}\n`);
            packer.entry({ name: BUNDLE_MANIFEST_ENTRY, size: body.byteLength, type: "file" }).end(body);

            // Workspace filtered first by the tree view's own ignore rules, then by the state manifests.
            //
            // `descend` at the root, not a bare `createIgnoreScope()`: a fresh scope holds NO layers, and packTree's
            // walk only descends into CHILD directories — so the workspace root's own .gitignore was never read and
            // none of its patterns applied. createIgnoreScope says as much ("a root-level .gitignore is read by the
            // first descend the walker makes"), and workspace-tree.ts makes that descend for its root job. The bundle
            // did not, so it packed exactly what the file tree grays out: `.playwright-mcp/` (174 files of browser
            // page snapshots the root .gitignore exists to exclude), `tmp/`, `.scratch/`. `.pnpm-store` escaped only
            // because IGNORED_DIRS names it independently.
            await packTree(
                packer,
                services.workspace.root,
                "workspace/",
                {
                    carry: (relPath) => carries(workspacePortability(relPath), options.secrets),
                    enter: (relPath) => workspaceMayContain(relPath, options.secrets),
                    packing,
                },
                await createIgnoreScope().descend(services.workspace.root, ""),
            );
            // History filtered by its manifest alone; `gits/` holds the .git dirs the workspace scope would skip.
            //
            // With a scope, not without one. The state table can name `gits/` but cannot enumerate what a tool decides
            // to drop INSIDE it: a Turborepo cache at `gits/.turbo/cache` rode along as 122,593 files / 588M — 98% of
            // everything under gits/ and roughly twice the size of the real git data — and the restore then discarded
            // all of it, because arrival restores repos it knows from the manifest. Pure cost: a slower pack, a bigger
            // file, and it counts against MAX_UPLOAD_BYTES. IGNORED_DIRS already names `.turbo`, so the junk denylist
            // is the right instrument. Nothing carried is at risk: every node_modules/dist under /history lives in
            // `engines/`, which is `derived` and never descended.
            // The live database and its WAL are a pair a file copy can tear mid-write; a snapshot taken for this bundle
            // stands in for both, under the database's own name.
            const database = basename(conversationsDbPath(services.config.historyRoot));
            const messages = basename(s2sDbPath(services.config.historyRoot));
            await packTree(
                packer,
                services.config.historyRoot,
                "history/",
                {
                    carry: (relPath) =>
                        !relPath.startsWith(database) &&
                        !relPath.startsWith(messages) &&
                        carries(historyPortability(relPath), options.secrets) &&
                        !leftOutOfBundle(relPath, false),
                    enter: (relPath) => historyMayContain(relPath, options.secrets) && !leftOutOfBundle(relPath, true),
                    whole: (relPath) => relPath === basename(appHomesDir(services.config.historyRoot)),
                    packing,
                    // A git dir is carried either way, and its config holds whatever sign-in its remotes were given.
                    ...(options.secrets ? {} : { instead: bareGitFile }),
                },
                await createIgnoreScope().descend(services.config.historyRoot, ""),
            );
            await packing(`history/${database}`);
            await packSnapshot(packer, `history/${database}`, services.conversationsDb);
            await packing(`history/${messages}`);
            await packSnapshot(packer, `history/${messages}`, await messagesSnapshot(services.s2s));
            packer.finalize();
        } catch (error) {
            packer.destroy(error instanceof Error ? error : new Error(String(error)));
        }
    })();

    return webStream<Uint8Array>(Readable.toWeb(gzip));
};
