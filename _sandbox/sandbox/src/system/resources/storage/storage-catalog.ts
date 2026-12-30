import { dirname, relative, sep } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import { ATTACHMENTS_DIR, WORKSPACE_STATE_FILES } from "@intentic/sandbox-contract/state/workspace-state";
import { HISTORY_STATE_FILES } from "../../../store/evolution/history-state.js";
import { LOOP_DIR } from "@intentic/sandbox-contract/schemas/loops";
import { STORAGE_CLEANABILITY, type StorageCategoryId } from "@intentic/sandbox-contract/schemas/metrics";
import { stateFileFor } from "@intentic/sandbox-contract/state/state-portability";
import { SHOWN_DIR } from "@intentic/sandbox-contract/text/files/artifacts-dir";
import { FLY_VOLUME_LAYOUT, FLY_VOLUME_PATH } from "@intentic/sandbox-run/fly";
import { REFERENCE_DIR } from "@intentic/workspace-ignore";
import { stateRelPath } from "../../../state-paths.js";

// Which category every byte on the sandbox's volumes belongs to, and how a clean removes one the contract's
// STORAGE_CLEANABILITY lets go. Pure: the scan sizes by it, the planner decides by it, and the cleaner asks it again
// right before each removal, so the three cannot disagree about what a path is.

// The volumes a scan walks, as real paths; `volume` is the hosted machine's one volume, holding the other two. `tmp` is the
// container's own /tmp, which is no volume and yet fills the same disk on a local engine: only the scan names it, so no
// clean ever reaches in (idle-scratch.ts is what empties it).
export interface StorageRoots {
    readonly workspace: string;
    readonly history: string;
    readonly volume?: string;
    readonly tmp?: string;
}
export type StorageRootKind = keyof StorageRoots;

// How a clean removes what a cleanable category holds. `unit` is an entry directly below one of its folders, a single
// file, a whole store handed to the tool that owns it, or build output found inside conversation checkouts, which no
// path rule can name and the build-output reaper removes by its own rules (conversations/worktrees/build-outputs/build-outputs.ts).
// `compact` keeps each entry and hands it to git, which drops what its remote holds (reference-shelf/reference-clones.ts); `engine`
// hands the whole category to the sandbox's Docker, whose own prunes decide (capabilities/handlers/docker-storage.ts).
export interface StorageRemoval {
    readonly unit: "entry" | "file" | "prune" | "reap" | "compact" | "engine";
    // Anything changed more recently than this stays: today's logs, a turn's scratch, a capture it may still read back.
    readonly keepRecentMs?: number;
    // Only folders are units: the files beside them are account state their owner keeps (a connection's passkeys).
    readonly foldersOnly?: true;
}

// Every category the contract lets a clean take; a `none` one has no removal to look up, by type.
type CleanableCategory = { [K in StorageCategoryId]: (typeof STORAGE_CLEANABILITY)[K] extends "none" ? never : K }[StorageCategoryId];

const DAY_MS = 24 * 60 * 60 * 1000;

const REMOVALS: Readonly<Record<CleanableCategory, StorageRemoval>> = {
    // Nothing reads the trash again, so nothing in it is too recent; the confirm names what it costs.
    trash: { unit: "entry" },
    backups: { unit: "entry" },
    exports: { unit: "entry" },
    artifacts: { unit: "entry", keepRecentMs: DAY_MS },
    browserCaptures: { unit: "entry", keepRecentMs: DAY_MS },
    browserProfiles: { unit: "entry", keepRecentMs: DAY_MS, foldersOnly: true },
    modelWeights: { unit: "entry", keepRecentMs: DAY_MS },
    // A whole tool's folder: one a running program stands in or names (its Python, its server) is busy and stays.
    toolCaches: { unit: "entry", keepRecentMs: DAY_MS },
    logs: { unit: "file", keepRecentMs: DAY_MS },
    scratch: { unit: "entry", keepRecentMs: DAY_MS },
    // pnpm's own `store prune` decides, by its definition of what no project references.
    packageStores: { unit: "prune" },
    buildCaches: { unit: "file", keepRecentMs: DAY_MS },
    // Only checkouts whose conversation has nothing running; the reaper asks, not the age of the files.
    buildOutputs: { unit: "reap" },
    // A clone made or fetched in the last day may still be mid-transfer, or about to be read for the first time.
    references: { unit: "compact", keepRecentMs: DAY_MS },
    // What no container uses, as docker decides; never a running container or anything it uses.
    docker: { unit: "engine" },
};

const cleanable = (category: StorageCategoryId): category is CleanableCategory => STORAGE_CLEANABILITY[category] !== "none";

// How a clean removes the category's contents, or undefined for one no clean may touch.
export const removalOf = (category: StorageCategoryId): StorageRemoval | undefined => (cleanable(category) ? REMOVALS[category] : undefined);

interface StoragePathRule {
    readonly root: StorageRootKind;
    // Root-relative with forward slashes; a folder keeps its trailing slash so it cannot prefix-match a sibling file.
    readonly prefix: string;
    readonly category: StorageCategoryId;
    // Segments below the prefix that name one item: what sizes are listed by, and what an entry clean removes whole.
    readonly depth: number;
    // Nothing at or below the prefix is ever removed, whichever rule classifies it: credentials, conversation records, live checkouts.
    readonly protected?: true;
    // An item here may be a shelf: a folder someone keeps adding runs to, whose runs (the folders right below it) are aged
    // and removed one by one once it holds SHELF_BYTES.
    readonly shelves?: true;
}

// SHELVES (2026-12-22). An entry is aged by the newest file anywhere in it, which is right for a page with its images and
// wrong for a folder every run adds to: one sandbox's `artifacts/motion` held 78 GB of capture runs, 67 GB of it older than a
// week, and `artifacts/subagents` 63 GB, all of it, and neither could go while one new run a day kept the folder young. A
// folder under this size is one thing (a page and its images are a few hundred MB at most) and still goes whole or stays.
export const SHELF_BYTES = 1024 ** 3;

// A folder as a rule spells one: root-relative, with the trailing slash that keeps it off a sibling file's name.
const folder = (path: string): string => `${path}/`;

// The nested Docker's data root on the hosted volume, as the entrypoint lays it out.
const VOLUME_DOCKER = folder(relative(FLY_VOLUME_PATH, FLY_VOLUME_LAYOUT.docker));

// Every runtime's session store, the transcripts a conversation resumes from.
const SESSIONS = folder(dirname(stateRelPath(".intentic/records/sessions/claude/")));

// What the daemon itself keeps in the workspace's cache folder, each a name directly below it; a file's name covers the
// SQLite `-wal` and `-shm` beside it. Everything else there is a tool's (2026-11-12: on shinobi, 228 GB of ComfyUI and
// Hugging Face weights, Python environments and uv downloads, which Storage called the sandbox's own indexes and offered
// no way to clean).
const DAEMON_CACHES: readonly string[] = [
    // The freshness marks fileq keeps.
    "freshness/",
    "code-counts.db",
    // fileq's markdown shadows and page renders, the derived blobs, and the editor's previews.
    "derived/",
    "derived-blobs/",
    "rendered/",
    "thumbnails/",
    "playable/",
    // What a speech model from before 2026-10 left, and the local models' digests (every model's weights are modelWeights).
    "whisper/",
    "model-digests/",
    // Extensions' caches (extensionCacheDir), and the two that kept one here before it existed.
    "extensions/",
    "onlyoffice/",
    "prawo/",
];

const DAEMON_CACHE_RULES: readonly StoragePathRule[] = DAEMON_CACHES.map((name) => ({
    root: "workspace",
    prefix: `${stateRelPath(".intentic/local/cache/")}/${name}`,
    category: "indexes",
    depth: 0,
}));

// The longest matching prefix wins, so a nested rule carves its folder out of the one around it.
const PATH_RULES: readonly StoragePathRule[] = [
    { root: "history", prefix: "trash/", category: "trash", depth: 1 },
    { root: "history", prefix: "exports/", category: "exports", depth: 1 },
    { root: "history", prefix: "logs/", category: "logs", depth: 1 },
    { root: "history", prefix: "gits/", category: "repositories", depth: 1 },
    // The rust-cache pack's sccache (image-packs/rust-cache.Dockerfile): compiled crates every checkout's build reuses.
    { root: "history", prefix: "cache/sccache/", category: "buildCaches", depth: 0 },
    // Turborepo drops its cache beside the git dirs it resolves a worktree's root through.
    { root: "history", prefix: "gits/.turbo/", category: "buildCaches", depth: 0 },
    { root: "history", prefix: "scopes/", category: "restorePoints", depth: 1, protected: true },
    { root: "history", prefix: "worktrees/", category: "checkouts", depth: 1, protected: true },
    { root: "history", prefix: "overlays/", category: "checkouts", depth: 1, protected: true },
    // Written ahead for the next conversation, an item for each repository; the daemon that made one is what removes it.
    { root: "history", prefix: "cache/spare-checkouts/", category: "checkouts", depth: 1, protected: true },
    { root: "history", prefix: "conversations.db", category: "conversations", depth: 0, protected: true },
    { root: "history", prefix: "conversations/", category: "conversations", depth: 0, protected: true },
    { root: "history", prefix: "blobs/", category: "conversations", depth: 0, protected: true },
    { root: "history", prefix: "backups/", category: "backups", depth: 1 },
    { root: "history", prefix: "said-index/", category: "indexes", depth: 0 },
    { root: "history", prefix: "engines/", category: "engines", depth: 1 },
    // pnpm keeps a store at the top of whichever mount an install runs on; worktree installs land here.
    { root: "history", prefix: ".pnpm-store/", category: "packageStores", depth: 0 },
    // Written by the image rather than the daemon, so the history table does not declare them.
    { root: "history", prefix: "ssh-host-keys/", category: "state", depth: 0, protected: true },
    { root: "history", prefix: "shell/", category: "state", depth: 0 },
    // Declared state the fallback already names; a rule of their own only to fence them.
    { root: "history", prefix: "session-secret", category: "state", depth: 0, protected: true },
    { root: "history", prefix: "preview-pass.key", category: "state", depth: 0, protected: true },
    { root: "history", prefix: "identity/", category: "state", depth: 0, protected: true },
    { root: "history", prefix: "ssh-hosts/", category: "state", depth: 0, protected: true },
    // The files apps were installed from, an item each, kept to install them again after an update.
    { root: "history", prefix: "app-installs/", category: "state", depth: 1, protected: true },
    // Each app's settings, data and sign-ins, an item each (app-state/homes/home-folders.ts).
    { root: "history", prefix: "app-homes/", category: "state", depth: 2, protected: true },
    { root: "history", prefix: "local-cert/", category: "state", depth: 0, protected: true },
    { root: "history", prefix: "translator/", category: "state", depth: 0, protected: true },
    { root: "history", prefix: "remote-keys/", category: "state", depth: 0, protected: true },
    { root: "history", prefix: "tailscale/", category: "state", depth: 0, protected: true },
    { root: "workspace", prefix: ".pnpm-store/", category: "packageStores", depth: 0 },
    // The reference shelf: outside codebases cloned to study, one item per clone (2026-12-13: 45 GB on the intentic
    // sandbox, 37 GB of it full git histories, which Storage counted as the owner's own work and offered no way to clean).
    { root: "workspace", prefix: folder(REFERENCE_DIR), category: "references", depth: 1 },
    { root: "workspace", prefix: folder(STATE_DIR), category: "state", depth: 1 },
    // Named by what the state table declares inside them, so a renamed folder is a type error here rather than a silent miss.
    { root: "workspace", prefix: folder(dirname(stateRelPath(".intentic/secrets/auth/"))), category: "state", depth: 0, protected: true },
    { root: "workspace", prefix: folder(dirname(stateRelPath(".intentic/identity/members.json"))), category: "state", depth: 0, protected: true },
    { root: "workspace", prefix: folder(dirname(stateRelPath(".intentic/config/settings.json"))), category: "state", depth: 0, protected: true },
    { root: "workspace", prefix: SESSIONS, category: "conversations", depth: 1, protected: true },
    { root: "workspace", prefix: folder(stateRelPath(".intentic/records/artifacts/")), category: "artifacts", depth: 1, shelves: true },
    { root: "workspace", prefix: folder(stateRelPath(".intentic/records/artifacts/", "imagegen")), category: "artifacts", depth: 1 },
    { root: "workspace", prefix: folder(stateRelPath(".intentic/records/artifacts/", "workflow-runs")), category: "artifacts", depth: 1 },
    // One folder per subagent (agent/subagents/starting/child-preamble.ts childArtifactsDir).
    { root: "workspace", prefix: folder(stateRelPath(".intentic/records/artifacts/", "subagents")), category: "artifacts", depth: 1 },
    // Pages drawn in a chat, which read back as long as their conversation does and are purged with it
    // (sessions/conversation-purge.ts), so they are never a leftover to age.
    { root: "workspace", prefix: folder(stateRelPath(".intentic/records/artifacts/", "pages")), category: "conversations", depth: 0, protected: true },
    { root: "workspace", prefix: folder(ATTACHMENTS_DIR), category: "conversations", depth: 0, protected: true },
    // A loop's memory between rounds, which a running loop reads back.
    { root: "workspace", prefix: folder(LOOP_DIR), category: "conversations", depth: 0, protected: true },
    { root: "workspace", prefix: folder(stateRelPath(".intentic/records/artifacts/", "browser")), category: "browserCaptures", depth: 1 },
    // The copies of the pictures a conversation's tools showed (agent/tools/shown-pictures.ts), one item per conversation.
    { root: "workspace", prefix: SHOWN_DIR, category: "browserCaptures", depth: 1 },
    { root: "workspace", prefix: folder(stateRelPath(".intentic/local/browser/")), category: "browserProfiles", depth: 1 },
    // Some of its own apps' settings and sign-ins, on their way to `app-homes/`: cleaning one would sign its owner out.
    { root: "workspace", prefix: folder(stateRelPath(".intentic/local/apps/")), category: "state", depth: 0, protected: true },
    { root: "workspace", prefix: folder(stateRelPath(".intentic/local/cache/")), category: "toolCaches", depth: 1 },
    ...DAEMON_CACHE_RULES,
    { root: "workspace", prefix: folder(stateRelPath(".intentic/local/cache/", "models")), category: "modelWeights", depth: 1 },
    // Speech and voice models the image does not bake, a folder each (@intentic/speech model-store.ts).
    { root: "workspace", prefix: folder(stateRelPath(".intentic/local/cache/", "speech")), category: "modelWeights", depth: 1 },
    { root: "workspace", prefix: folder(stateRelPath(".intentic/local/cache/", "voices")), category: "modelWeights", depth: 1 },
    { root: "workspace", prefix: folder(stateRelPath(".intentic/local/.pnpm-store/")), category: "packageStores", depth: 0 },
    { root: "workspace", prefix: folder(stateRelPath(".intentic/local/tmp/")), category: "scratch", depth: 1 },
    { root: "workspace", prefix: folder(stateRelPath(".intentic/local/trash/")), category: "scratch", depth: 1 },
    { root: "workspace", prefix: folder(stateRelPath(".intentic/local/extensions/")), category: "extensions", depth: 1 },
    { root: "workspace", prefix: folder(stateRelPath(".intentic/local/runtime/")), category: "extensions", depth: 1 },
    { root: "volume", prefix: ".pnpm-store/", category: "packageStores", depth: 0 },
    { root: "volume", prefix: VOLUME_DOCKER, category: "docker", depth: 0 },
    // What agents and their tools keep in /tmp, one item per entry (2026-12-28: 84 GB in one sandbox fifteen hours after its
    // container was made, which Storage had no line for).
    { root: "tmp", prefix: "", category: "scratch", depth: 1, protected: true },
];

// The folder agents keep machine-local things in, beside the state the table declares there.
const LOCAL = folder(dirname(stateRelPath(".intentic/local/cache/")));

// What an agent put there under a name of its own, one item each and nobody's: a build tree, a virtual machine's disks. As
// the sandbox's own state it was one line of 103 GB that named none of it (2026-12-28).
const UNDECLARED_LOCAL: StoragePathRule = { root: "workspace", prefix: LOCAL, category: "other", depth: 1 };

// A browser connection's marker, passkeys, fingerprint seed and stealth script, kept beside the profile folders.
const PROTECTED_NAMES: readonly RegExp[] = [/\.connected$/, /\.passkeys\.json$/, /\.stealth\.js$/, /^\.fingerprint-seed$/];

const under = (rel: string, prefix: string): boolean => rel === prefix || rel.startsWith(prefix) || `${rel}/` === prefix;

const segments = (path: string): string[] => path.split("/").filter((segment) => segment !== "");

// What no rule names: the workspace's own files, and on the history volume its declared state or else nobody's.
const fallback = (root: StorageRootKind, rel: string): StoragePathRule => {
    if (root === "workspace") {
        return { root, prefix: "", category: "workspace", depth: 1 };
    }
    if (root === "history" && stateFileFor(rel, HISTORY_STATE_FILES) !== undefined) {
        return { root, prefix: "", category: "state", depth: 1 };
    }
    return { root, prefix: "", category: "other", depth: 1 };
};

const undeclaredLocal = (root: StorageRootKind, rel: string): boolean =>
    root === "workspace" && rel.startsWith(LOCAL) && stateFileFor(rel, WORKSPACE_STATE_FILES) === undefined;

const ruleFor = (root: StorageRootKind, rel: string): StoragePathRule =>
    (undeclaredLocal(root, rel) ? [...PATH_RULES, UNDECLARED_LOCAL] : PATH_RULES)
        .filter((rule) => rule.root === root && under(rel, rule.prefix))
        .reduce<StoragePathRule | undefined>((best, rule) => (best === undefined || rule.prefix.length > best.prefix.length ? rule : best), undefined) ??
    fallback(root, rel);

export interface StorageClassification {
    readonly category: StorageCategoryId;
    // Root-relative path of the item this counts toward: the rule's prefix plus `depth` more segments.
    readonly item: string;
    // Whether the path IS one item, the unit an entry clean removes, rather than a folder that holds several.
    readonly unit: boolean;
    // Where the item may be a shelf: the entry right below it that this path is or lies in, a run when it is a folder.
    readonly run?: string;
    // Whether every path below classifies the same, category and item both, so a walk can stop asking.
    readonly settled: boolean;
}

// Build output found inside a checkout: the folder itself is the item, and everything below it is the same.
export const buildOutputClassification = (rel: string): StorageClassification => ({ category: "buildOutputs", item: rel, unit: true, settled: true });

// Whether a history-relative path lies inside one conversation's checkout, deep enough to hold a build tool's output.
export const insideCheckout = (root: StorageRootKind, rel: string): boolean => root === "history" && rel.startsWith("worktrees/") && segments(rel).length > 2;

// One path's category, keyed by the root it sits in; `rel` is root-relative with forward slashes.
export const classifyStoragePath = (root: StorageRootKind, rel: string): StorageClassification => {
    const rule = ruleFor(root, rel);
    const depth = segments(rule.prefix).length + rule.depth;
    const path = segments(rel);
    const item = path.slice(0, Math.max(depth, segments(rule.prefix).length)).join("/");
    const nested = PATH_RULES.some((other) => other.root === root && other.prefix.startsWith(`${rel}/`));
    const run = rule.shelves === true && path.length > depth ? path.slice(0, depth + 1).join("/") : undefined;
    // An item that may be a shelf still tells its runs apart, so it settles one folder further down.
    const settledAt = depth + (rule.shelves === true ? 1 : 0);
    return {
        category: rule.category,
        item,
        unit: path.length === depth,
        settled: path.length >= settledAt && !nested,
        ...(run === undefined ? {} : { run }),
    };
};

export const isProtectedStoragePath = (root: StorageRootKind, rel: string): boolean =>
    rel === "" ||
    PATH_RULES.some((rule) => rule.protected === true && rule.root === root && under(rel, rule.prefix)) ||
    PROTECTED_NAMES.some((pattern) => pattern.test(segments(rel).at(-1) ?? ""));

// Every folder a category's rules name, root-relative: where a clean looks for what to remove.
export const categoryFolders = (category: StorageCategoryId): readonly StoragePathRule[] =>
    PATH_RULES.filter((rule) => rule.category === category && rule.prefix.endsWith("/"));

// The root a path lies in and its path relative to it; the innermost root wins, and undefined is outside every root.
export const locateStoragePath = (roots: StorageRoots, path: string): { readonly root: StorageRootKind; readonly rel: string } | undefined => {
    const candidates = (Object.entries(roots) as [StorageRootKind, string | undefined][]).flatMap(([root, base]) => {
        if (base === undefined) {
            return [];
        }
        const rel = relative(base, path);
        return rel === ".." || rel.startsWith(`..${sep}`) || rel.startsWith(sep) ? [] : [{ root, rel: rel.split(sep).join("/"), base }];
    });
    const innermost = candidates.reduce<(typeof candidates)[number] | undefined>(
        (best, candidate) => (best === undefined || candidate.base.length > best.base.length ? candidate : best),
        undefined,
    );
    return innermost === undefined ? undefined : { root: innermost.root, rel: innermost.rel };
};
