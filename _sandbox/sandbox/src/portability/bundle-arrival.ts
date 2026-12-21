import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, lstat, mkdir, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, join, posix } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import { pathExists } from "@intentic/base/fs";
import type { ArrivalItem, ArrivalReport } from "@intentic/sandbox-contract/state/arrival";
import { BundleManifestSchema, type BundleManifest } from "@intentic/sandbox-contract/state/definition";
import type { NeedsAction } from "@intentic/sandbox-contract/policy/needs-action";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { extract, type Header } from "tar-stream";
import { convertDocument, fold, isJsonObject, nested, retype } from "../store/evolution/conversions.js";
import { defineDocument } from "../store/evolution/documents.js";
import { s2sDbPath } from "../s2s/store/s2s-db.js";
import { conversationsDbPath } from "../store/conversations-db.js";
import { repoGitDir } from "../workspace/layout/git-layout.js";
import { isUnder, realPathOf, resolveWithin } from "../workspace/files/workspace-files-paths.js";
import { writeStreamCounted } from "../workspace/files/workspace-files-upload.js";
import { setWorkspaceMtime } from "../workspace/files/workspace-files.js";
import { ArrivalFormatError } from "../arrival-error.js";
import { drain, extractAll, memberPath } from "../store/tar-extract.js";
import { BUNDLE_MANIFEST_ENTRY } from "./bundle.js";
import { definitionDocument } from "../definition/definition.js";
import { carries, historyMayContain, historyPortability, workspaceMayContain, workspacePortability } from "./classify.js";
import { undefinedIfMissing } from "@intentic/base/errors";
import { sizeLabel } from "@intentic/base/format";
import { nodeStream } from "@intentic/base/web-stream";

// Bundle arrival: this sandbox's own export format, taken in as a preview-first plan instead of the old write-on-pick
// restore. Spooled to /history, never memory, since a bundle can be tens of gigabytes; one pass writes the spool and
// indexes it together. Every entry is re-derived from classify.ts, never trusted from what the bundle claims.

export class BundleFormatError extends ArrivalFormatError {}

// Beside `exports/`, same volume for the same reasons; never under /work.
export const arrivalsDir = (historyRoot: string): string => join(historyRoot, "arrivals");

// Three rows the owner ticks; the repo row is why a bundle plan is worth having, since a repository is a unit somebody
// may decline.
// - bundle:files: /work minus its repositories, plus the workspace repo's own git dir
// - repo:<id>: one repository's working tree and its real git dir, which move together
// - bundle:history: transcripts, checkpoints, ledgers — nothing a definition can reference
const FILES_ITEM = "bundle:files";
const HISTORY_ITEM = "bundle:history";
const repoItem = (id: string): string => `repo:${id}`;

interface Placed {
    readonly item: string;
    readonly root: "workspace" | "history";
    readonly relPath: string;
}

const repoIdsOf = (definition: unknown): string[] => {
    const repositories = isJsonObject(definition) ? definition["repositories"] : undefined;
    return Array.isArray(repositories) ? [...new Set(repositories.flatMap((repo) => (isJsonObject(repo) && typeof repo["id"] === "string" ? [repo["id"]] : [])))] : [];
};

// A bundle is read through the conversions its format has had, the embedded definition through a definition's own. A
// version 2 bundle (2026-08-25 to 09-02) named no `repos`: the ones its definition lists stand in, and a repository with
// no remote, which only the tar's entries could name, is refused by name like any entry the manifest does not list.
export const bundleManifestDocument = defineDocument({
    path: BUNDLE_MANIFEST_ENTRY,
    schema: BundleManifestSchema,
    boot: false,
    // Version 1 carried an environment block no definition can be rebuilt from; unreadableManifest says to re-export.
    horizon: "v1.232.0",
    history: [
        // compat(state<1.233.0): a v1.232.0 bundle wrote format 2; format 3 is the first supported floor release
        // that writes its replacement, so the two format-2 transforms retire together.
        fold("lists the repositories a version 2 bundle carries, from its definition", {
            from: [],
            into: "repos",
            applies: (manifest) => manifest["version"] === 2 && !Object.hasOwn(manifest, "repos"),
            convert: (_fields, whole) => repoIdsOf(whole["definition"]),
        }),
        retype("version", (value): value is 2 => value === 2, () => 3 as const, "reads a version 2 bundle as version 3"),
        ...nested("definition", definitionDocument.history),
    ],
});

// What a manifest this daemon cannot take in is told, by the version it names.
export const unreadableManifest = (raw: unknown): string => {
    const stated = isJsonObject(raw) ? raw["version"] : undefined;
    if (stated === 1) {
        return "this bundle was exported before 2026-08-25, in a format that did not carry the sandbox's definition; export it again from its source";
    }
    if (typeof stated === "number" && stated > 3) {
        return `this bundle was exported by a newer intentic (format ${stated}); update this sandbox to take it in`;
    }
    return "the bundle manifest is not readable by this daemon";
};

// Maps an entry to its row and destination; undefined means it's not part of this format (caller refuses it by name).
// `root` isn't its own repo row: /work's git dir is as much part of the workspace as its files.
const place = (name: string, repos: ReadonlySet<string>): Placed | undefined => {
    if (name.startsWith("workspace/")) {
        const relPath = name.slice("workspace/".length);
        // Longest match wins, so a nested id ("clients/foo") claims its own files over a shorter prefix id.
        const owner = [...repos]
            .filter((id) => relPath === id || relPath.startsWith(`${id}/`))
            .toSorted((left, right) => right.length - left.length)[0];
        return { item: owner === undefined ? FILES_ITEM : repoItem(owner), root: "workspace", relPath };
    }
    if (!name.startsWith("history/")) {
        return undefined;
    }
    const relPath = name.slice("history/".length);
    if (!relPath.startsWith("gits/")) {
        return { item: HISTORY_ITEM, root: "history", relPath };
    }
    const encoded = relPath.slice("gits/".length).split("/")[0] ?? "";
    let id: string;
    try {
        id = decodeURIComponent(encoded);
    } catch {
        return undefined;
    }
    if (id === "root") {
        return { item: FILES_ITEM, root: "history", relPath };
    }
    // A git dir for an undeclared repository is exactly the tamper case re-derivation exists to catch.
    return repos.has(id) ? { item: repoItem(id), root: "history", relPath } : undefined;
};

// Whether this daemon would write the entry at all, at its most permissive: the index describes what the bundle offers,
// and the owner's credential choice narrows it later, at apply.
const allowed = (placed: Placed, isDirectory: boolean, secrets: boolean): boolean => {
    const relPath = isDirectory ? placed.relPath.replace(/\/$/, "") : placed.relPath;
    if (isDirectory) {
        return placed.root === "workspace" ? workspaceMayContain(relPath, secrets) : historyMayContain(relPath, secrets);
    }
    return carries(placed.root === "workspace" ? workspacePortability(relPath) : historyPortability(relPath), secrets);
};

// Every proper ancestor of a member path, nearest first.
const ancestorsOf = (path: string): string[] => {
    const ancestors: string[] = [];
    for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) {
        ancestors.push(path.slice(0, at));
    }
    return ancestors;
};

// Whether a symlink at `relPath` names something inside the root it lands in, judged on its text alone: an absolute
// target names the source machine's tree (or /etc), and a relative one may not climb above the root. A target that
// passes this can still escape through another link on disk; the apply pass checks every real destination for that.
const linkStaysInside = (relPath: string, linkname: string | undefined): boolean => {
    if (linkname === undefined || linkname === "" || posix.isAbsolute(linkname)) {
        return false;
    }
    const target = posix.normalize(posix.join(posix.dirname(relPath), linkname));
    return target !== ".." && !target.startsWith("../");
};

// What one row would land, counted by the index pass rather than estimated.
interface Tally {
    files: number;
    bytes: number;
}

export interface BundleIndex {
    readonly manifest: BundleManifest;
    readonly tallies: ReadonlyMap<string, Tally>;
    readonly refused: readonly string[];
}

export interface HeldBundle {
    readonly spool: string;
    readonly index: BundleIndex;
}

const countLabel = (tally: Tally | undefined): string =>
    tally === undefined ? "nothing" : `${tally.files.toLocaleString()} file${tally.files === 1 ? "" : "s"}, ${sizeLabel(tally.bytes)}`;

// Walks a bundle's entries for `visit`; both passes share this shape, so the plan can never describe a different bundle
// than the one applied — placement and the allow check happen here, not per caller.
const walkBundle = async (
    source: Readable,
    onManifest: (manifest: BundleManifest) => void,
    visit: (placed: Placed, header: Header, stream: Readable) => Promise<void>,
): Promise<void> => {
    const ex = extract();
    let manifest: BundleManifest | undefined;
    let repos: ReadonlySet<string> = new Set();

    const readEntry = (stream: Readable): Promise<Buffer> =>
        new Promise((resolve, reject) => {
            const chunks: Buffer[] = [];
            stream.on("data", (chunk: Buffer) => chunks.push(chunk));
            stream.on("end", () => resolve(Buffer.concat(chunks)));
            stream.on("error", reject);
        });

    const refused: string[] = [];
    const refuse = (name: string): void => void refused.push(name);
    // Every symlink the bundle declares, kept or refused: the packer stores a link as a leaf and never descends it, so
    // an entry beneath one is a crafted path through it, refused before anything is written.
    const links = new Set<string>();

    const handleEntry = async (header: Header, stream: Readable): Promise<void> => {
        if (header.name === BUNDLE_MANIFEST_ENTRY) {
            const raw: unknown = JSON.parse((await readEntry(stream)).toString("utf8"));
            const parsed = BundleManifestSchema.safeParse(convertDocument(bundleManifestDocument.history, "object", raw).value);
            if (!parsed.success) {
                throw new BundleFormatError(unreadableManifest(raw));
            }
            manifest = parsed.data;
            repos = new Set(parsed.data.repos);
            onManifest(parsed.data);
            return;
        }
        // Manifest must be the first entry written; anything else means this isn't the format, or was repacked.
        if (manifest === undefined) {
            throw new BundleFormatError(`expected ${BUNDLE_MANIFEST_ENTRY} first: this does not look like an intentic environment bundle`);
        }
        const name = memberPath(header.name);
        const placed = name === undefined ? undefined : place(name, repos);
        // The name itself too: a legit bundle never carries one path twice, so a second entry over a link is crafted.
        const throughLink = name !== undefined && [name, ...ancestorsOf(name)].some((path) => links.has(path));
        if (name !== undefined && header.type === "symlink") {
            links.add(name);
        }
        if (
            placed === undefined ||
            throughLink ||
            !allowed(placed, header.type === "directory", true) ||
            (header.type === "symlink" && !linkStaysInside(placed.relPath, header.linkname))
        ) {
            refuse(header.name);
            await drain(stream);
            return;
        }
        await visit(placed, header, stream);
    };

    // Decoder failures mean the upload isn't a bundle: a 400, not an unhandled 500. `handleEntry` failures propagate
    // unchanged, since a full disk or the size cap is this sandbox's problem, not the bundle's.
    await extractAll(
        source,
        ex,
        handleEntry,
        (error) => new BundleFormatError(`the archive could not be read: it is not a gzipped intentic environment bundle (${String(error)})`),
    );

    if (manifest === undefined) {
        throw new BundleFormatError("the archive carried no bundle manifest");
    }
    refusedOut.set(source, refused);
};

// The walk's refusals, kept off the signature via a WeakMap since callers read it at different moments.
const refusedOut = new WeakMap<Readable, string[]>();

// Spools the upload and indexes it in one pass: `pipe()` to both the spool file and the tar walk shares one read of the
// network stream, instead of indexing then re-reading the whole bundle off disk.
export const spoolBundle = async (body: ReadableStream<Uint8Array>, historyRoot: string, limit: number): Promise<HeldBundle> => {
    await mkdir(arrivalsDir(historyRoot), { recursive: true });
    const spool = join(arrivalsDir(historyRoot), `${randomUUID()}.tar.gz`);

    const source = Readable.fromWeb(nodeStream(body));
    const gunzip = createGunzip();
    // Mode 0600 like every credential-bearing file this daemon writes; a bundle with secrets is exactly that.
    const toDisk = createWriteStream(spool, { mode: 0o600 });
    source.pipe(gunzip);
    const written = pipeline(source, toDisk);

    let manifest: BundleManifest | undefined;
    const tallies = new Map<string, Tally>();
    let remaining = limit;
    try {
        await walkBundle(
            gunzip,
            (parsed) => {
                manifest = parsed;
            },
            async (placed, header, stream) => {
                if (header.type === "file") {
                    const tally = tallies.get(placed.item) ?? { files: 0, bytes: 0 };
                    tally.files += 1;
                    tally.bytes += header.size ?? 0;
                    remaining -= header.size ?? 0;
                    tallies.set(placed.item, tally);
                }
                await new Promise<void>((resolve, reject) => {
                    stream.on("end", resolve);
                    stream.on("error", reject);
                    stream.resume();
                });
            },
        );
        await written;
    } catch (error) {
        await rm(spool, { force: true });
        throw error;
    }
    if (manifest === undefined || remaining < 0) {
        await rm(spool, { force: true });
        throw new BundleFormatError(
            manifest === undefined ? "the archive carried no bundle manifest" : "that bundle unpacks to more than this sandbox accepts in one upload",
        );
    }
    return { spool, index: { manifest, tallies, refused: refusedOut.get(gunzip) ?? [] } };
};

// Checklist rows in landing order: workspace tree first (a repo unpacked before it would land under files not there
// yet), then repositories, then history.
export const bundleItems = (index: BundleIndex): ArrivalItem[] => {
    const row = (id: string, group: ArrivalItem["group"], label: string, detail: string): ArrivalItem | undefined => {
        const tally = index.tallies.get(id);
        return tally === undefined
            ? undefined
            : { id, group, label, detail: `${detail} — ${countLabel(tally)}`, applicable: true, recommended: true, secrets: [] };
    };
    return [
        row(
            FILES_ITEM,
            "files",
            "Workspace files",
            "Everything in /work that is not one of the repositories below, and the workspace repo's own history",
        ),
        ...index.manifest.repos.toSorted().flatMap((id) => {
            const item = row(repoItem(id), "repo", `Repository ${id}`, "Its working tree and its full git history");
            return item === undefined ? [] : [item];
        }),
        row(HISTORY_ITEM, "history", "Sandbox history", "Transcripts, checkpoint timelines and ledgers, the part nothing else can reproduce"),
    ].filter((item): item is ArrivalItem => item !== undefined);
};

// What a bundle can't carry, plus what the export-time choice cost, ordered by what blocks the most: the image, then
// credentials, then identity.
export const bundleActions = (manifest: BundleManifest, includeSecrets: boolean): NeedsAction[] => {
    const actions: NeedsAction[] = [];
    if (manifest.definition.environment.dockerfile !== undefined) {
        actions.push({
            subject: "Rebuild the environment image",
            detail: "The overlay Dockerfile travels, but the IMAGE it describes is built outside the container. Open the Environment card and run the rebuild command it shows; until then this sandbox is on the stock image and none of the tools the overlay installs are present.",
        });
    }
    // Two distinct facts, same result: the bundle never held credentials, or the owner declined to take them.
    const withoutSecrets = !manifest.secrets || !includeSecrets;
    if (withoutSecrets && manifest.definition.capabilities.length > 0) {
        actions.push({
            subject: "Reconnect capabilities",
            detail: `${manifest.secrets ? "Taken in without credentials" : "Exported without secrets"}, so each connection arrived listed but unauthenticated. Open these on the Connections page and re-enter the credential each one asks for: ${manifest.definition.capabilities.map((capability) => `${capability.id} (${capability.kind})`).join(", ")}.`,
        });
    }
    if (withoutSecrets && manifest.definition.secrets.length > 0) {
        actions.push({
            subject: "Enter secret values",
            detail: `Secret names travel, values did not. Store values for: ${manifest.definition.secrets.join(", ")}.`,
        });
    }
    for (const entry of manifest.excluded) {
        if (entry.note !== undefined) {
            actions.push({ subject: entry.path, detail: entry.note });
        }
    }
    return actions;
};

// A repo's `.git` points at its real dir on /history by absolute path — the source sandbox's path, rewritten here for
// the target. Includes `root`: /work/.git is a pointer too, and boot convergence can't heal a dangling one.
//
// Also prunes worktree registrations, because the bundle's two halves of a worktree disagree BY DESIGN: a git dir
// under `gits/` is `carry`, and it holds `worktrees/<name>` metadata for every checkout the source had — while
// `/history/worktrees/` itself is `derived` and deliberately does not travel ("each conversation re-attaches its
// checkout from its branch on its next turn"). So every registration arrives pointing at a directory that does not
// exist: 38 per repo on the first bundle this was measured on, all reported `prunable` by `git worktree list`, and
// each one would refuse a later `git worktree add` at the same path — which is exactly what re-attaching does. The
// branches are safe either way; they live in the git dir that did travel.
const healGitPointers = async (
    workspaceRoot: string,
    historyRoot: string,
    landed: ReadonlySet<string>,
    git: GitRunner = defaultGit,
): Promise<string[]> => {
    const healed: string[] = [];
    const gitsDir = join(historyRoot, "gits");
    // No gits/ means no git dir arrived; an unreadable one throws, since read as empty every repo would land pointerless.
    const arrived = (await readdir(gitsDir, { withFileTypes: true }).catch(undefinedIfMissing)) ?? [];
    const present = new Set(arrived.filter((e) => e.isDirectory()).map((e) => e.name));
    for (const repo of landed) {
        if (!present.has(encodeURIComponent(repo))) {
            continue;
        }
        const tree = repo === "root" ? workspaceRoot : join(workspaceRoot, repo);
        await writeFile(join(tree, ".git"), `gitdir: ${repoGitDir(historyRoot, repo)}\n`);
        // Best-effort and after the pointer is written, which is what makes the repo addressable at all. A prune that
        // fails must not fail an arrival that has already put every byte down.
        await git(tree, ["worktree", "prune"]).catch(() => undefined);
        healed.push(repo);
    }
    return healed;
};

// Where the databases a bundle carries as snapshots are spooled until they are adopted row by row.
interface ArrivedDatabases {
    readonly conversations: string;
    readonly messages: string;
}

// Where an entry lands: its path under the root it names, or, for a database (the conversations', the messages'), the
// spool it is adopted from. Undefined refuses it: outside its root, or a live database's sidecar, which nothing here
// would ever write.
const destinationOf = (
    placed: Placed,
    header: Header,
    roots: { readonly workspaceRoot: string; readonly historyRoot: string },
    arrived: ArrivedDatabases,
): string | undefined => {
    for (const [database, spool] of [
        [basename(conversationsDbPath(roots.historyRoot)), arrived.conversations],
        [basename(s2sDbPath(roots.historyRoot)), arrived.messages],
    ] as const) {
        if (placed.root === "history" && placed.relPath.startsWith(database)) {
            return placed.relPath === database && header.type === "file" ? spool : undefined;
        }
    }
    return resolveWithin(placed.root === "workspace" ? roots.workspaceRoot : roots.historyRoot, placed.relPath);
};

// Both databases the bundle carried, each into this sandbox's own once every file is down; the messages only where an
// adopter was given.
const adoptArrivedDatabases = async (
    arrived: ArrivedDatabases,
    adoptConversations: (snapshot: string) => Promise<void>,
    adoptMessages: ((snapshot: string) => Promise<void>) | undefined,
): Promise<void> => {
    await adoptArrived(arrived.conversations, adoptConversations);
    await adoptArrived(arrived.messages, adoptMessages ?? (async () => {}));
};

// The conversations the bundle carried, into this sandbox's own database once every file of theirs is down.
const adoptArrived = async (arrived: string, adopt: (snapshot: string) => Promise<void>): Promise<void> => {
    if (!(await pathExists(arrived))) {
        return;
    }
    try {
        await adopt(arrived);
    } finally {
        await rm(arrived, { force: true });
    }
};

// Writes the ticked rows from the spooled bundle, re-applying every safety the index pass used, plus the one thing the
// index couldn't decide: whether the owner consented to this bundle's credential values.
// The conversations database arrives as a snapshot and lands row by row through `adoptConversations`, never as a file
// written over the live one, whose WAL a byte copy would tear; the message store's, opened, through `adoptMessages`,
// which seals it under this sandbox's at-rest key (none given refuses it).
export const applyBundle = async (
    held: HeldBundle,
    roots: { readonly workspaceRoot: string; readonly historyRoot: string },
    selection: { readonly items: readonly string[]; readonly includeSecrets: boolean },
    limit: number,
    adoptConversations: (snapshot: string) => Promise<void>,
    adoptMessages?: (snapshot: string) => Promise<void>,
): Promise<ArrivalReport> => {
    const wanted = new Set(selection.items);
    const arrivedDatabases: ArrivedDatabases = { conversations: `${held.spool}.db`, messages: `${held.spool}.s2s.db` };
    const applied: ArrivalReport["applied"] = [];
    const failed: ArrivalReport["failed"] = [];
    const refused: string[] = [...held.index.refused];
    // Rows that actually put bytes down, so the report counts landed rows, not ticked ones.
    const landed = new Set<string>();
    let remaining = limit;
    let withheld = 0;

    // The roots for real, resolved once: either may itself be a symlinked mount.
    const realRoots = { workspace: await realPathOf(roots.workspaceRoot), history: await realPathOf(roots.historyRoot) };
    // Whether the write really stays inside its root, judged on disk rather than on the path's text: a link already
    // there (one boot converged, one the owner made) would carry a write through it. A file or symlink entry is judged
    // by its directory, since a link standing at the path itself is replaced rather than followed (writeEntry).
    const landsInside = async (root: Placed["root"], target: string, header: Header): Promise<boolean> =>
        isUnder(realRoots[root], await realPathOf(header.type === "directory" ? target : dirname(target))) !== undefined;

    // One entry to one path, split out of the visitor so its three decisions (ticked? consented? inside the root?)
    // aren't buried beside the four write shapes.
    const writeEntry = async (target: string, header: Header, stream: Readable): Promise<void> => {
        if (header.type === "directory") {
            await mkdir(target, { recursive: true });
            return;
        }
        await mkdir(dirname(target), { recursive: true });
        if (header.type === "symlink") {
            // Boot has already converged some of these paths; replacing rather than failing keeps this idempotent.
            await rm(target, { force: true });
            await symlink(header.linkname ?? "", target);
            return;
        }
        // A link already at the path is replaced, never written through: it could name anything, dangling or not.
        if ((await lstat(target).catch(undefinedIfMissing))?.isSymbolicLink() === true) {
            await rm(target);
        }
        remaining -= await writeStreamCounted(stream, target, () => remaining);
        if (header.mtime !== undefined) {
            await setWorkspaceMtime(target, header.mtime.getTime());
        }
        // The mode a folder-drop would lose to its own default; best-effort, so a chmod failure can't fail the write.
        if (header.mode !== undefined) {
            await chmod(target, header.mode & 0o7777).catch(() => {});
        }
    };

    await walkBundle(
        createReadStream(held.spool).pipe(createGunzip()),
        () => {},
        async (placed, header, stream) => {
            const skip = (): Promise<void> =>
                new Promise((resolve, reject) => {
                    stream.on("end", resolve);
                    stream.on("error", reject);
                    stream.resume();
                });
            if (!wanted.has(placed.item)) {
                return skip();
            }
            // Second consent: writes a credential path only if the owner allowed it coming in, not whoever packed it.
            if (!allowed(placed, header.type === "directory", selection.includeSecrets)) {
                withheld += 1;
                return skip();
            }
            const target = destinationOf(placed, header, roots, arrivedDatabases);
            if (target === undefined || !(await landsInside(placed.root, target, header))) {
                if (!refused.includes(header.name)) {
                    refused.push(header.name);
                }
                return skip();
            }
            // Sockets, fifos and device nodes have no meaning on the other side of an arrival.
            if (header.type !== "directory" && header.type !== "symlink" && header.type !== "file") {
                return skip();
            }
            await writeEntry(target, header, stream);
            landed.add(placed.item);
        },
    );

    await adoptArrivedDatabases(arrivedDatabases, adoptConversations, adoptMessages);
    const repos = [...landed].flatMap((item) => (item.startsWith("repo:") ? [item.slice("repo:".length)] : []));
    // Workspace repo's pointer heals with the workspace files, the row its git dir travels under (see `place`).
    const healed = await healGitPointers(roots.workspaceRoot, roots.historyRoot, new Set(landed.has(FILES_ITEM) ? [...repos, "root"] : repos));
    for (const item of bundleItems(held.index)) {
        if (!wanted.has(item.id)) {
            continue;
        }
        if (landed.has(item.id)) {
            applied.push({ id: item.id, group: item.group, label: item.label });
        } else {
            failed.push({ id: item.id, label: item.label, error: "nothing in the bundle was writable under this heading" });
        }
    }
    const needsAction = bundleActions(held.index.manifest, selection.includeSecrets);
    if (withheld > 0) {
        needsAction.push({
            subject: "Credentials stayed in the file",
            detail: `Taken in without credentials, so ${withheld} credential-bearing entr${withheld === 1 ? "y" : "ies"} were skipped: provider logins, browser sessions and stored keys. Re-run the arrival with credentials on, or enter them by hand.`,
        });
    }
    if (healed.length > 0) {
        needsAction.push({
            subject: "Repositories re-pointed",
            detail: `Their real git directories arrived on this sandbox's own history volume and each working tree now points at it: ${healed.join(", ")}.`,
        });
    }
    const presentation = presentationOf(held, applied);
    return { applied, failed, refused, needsAction, ...(presentation === undefined ? {} : { presentation }) };
};

// The sandbox's name and logo, handed back rather than applied: these are platform rows, and this process holds no owner
// session to write them with. The manifest carries the report's own shape, so this is a pass-through, withheld when
// nothing landed — a preview-only or wholly-failed arrival must not rename the sandbox it was never allowed to touch —
// and when the key arrived empty, which this packer never writes but a hand-made manifest can.
const presentationOf = (held: HeldBundle, applied: ArrivalReport["applied"]): HeldBundle["index"]["manifest"]["presentation"] => {
    const source = held.index.manifest.presentation;
    return applied.length === 0 || source === undefined || (source.name === undefined && source.image === undefined) ? undefined : source;
};

// Called on apply, abandon and the boot sweep alike, so a crash mid-review leaves nothing boot can't clear.
export const dropSpool = (spool: string): Promise<void> => rm(spool, { force: true });

// Whatever a crash left behind: a spool never outlives its daemon, so everything in the directory on boot is abandoned
// by definition.
export const sweepArrivals = async (historyRoot: string): Promise<void> => {
    await rm(arrivalsDir(historyRoot), { recursive: true, force: true });
};
